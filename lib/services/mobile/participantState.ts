/**
 * One participant's domain state, on durable storage (UC-1.0b, #141).
 *
 * ── What this replaces, and why ──────────────────────────────────
 *
 * This module used to write `<data dir>/participants/<id>-state.json` and
 * serialise same-participant writes through an in-process `Map` of promise
 * queues. That lock is invisible to a second process: two Cloud Run instances
 * holding the same participant would each read, each apply, and each write the
 * whole file, and the later write would silently erase the earlier one. The
 * queue is gone; the mutual exclusion is now the storage transaction, which
 * every instance participates in.
 *
 * ── One document per entry ───────────────────────────────────────
 *
 * `users/{uid}/commitments/{id}` rather than one `DomainState` document,
 * because a single document tops out at 1 MiB and a person who keeps using the
 * product would eventually reach it. `writeDomainDiff` writes only the entries
 * that actually changed, so a transaction's write set is proportional to the
 * command, not to the size of the account.
 *
 * ── Transaction callbacks run more than once ─────────────────────
 *
 * Every callback below is re-run from the top when a transaction retries.
 * `applyDomainCommand` is pure, so re-running it is free. A caller passing a
 * `create` callback into `replayOrRecordParticipantDecision` must keep it pure
 * for the same reason — see the note on that function.
 */
import {
  applyCommand as applyDomainCommand,
  createEmptyDomainState,
  InvalidStateTransitionError,
  MissingEntityError,
  normalizeStoredCommitment,
  ValidationError,
  type Command,
  type Commitment,
  type DomainEvent,
  type DomainState,
  type EscalationState,
  type Reminder,
} from '../../../src/domain/stateMachine';
import {
  COMMITMENT_ACTION_RECEIPTS,
  EXTERNAL_TASK_ACTION_RECEIPTS,
  COMMITMENTS,
  docIdForKey,
  ESCALATION_STATES,
  EVENTS,
  getStorage,
  HARD_REMINDERS,
  PLAN_EVENTS,
  PLANS,
  RECOMMENDATION_ACTIONS,
  REMINDERS,
  requireDocId,
  requireUserId,
  SMALL_STEPS,
  STATS,
  UNHANDLED_MARKS,
  userCol,
  userDoc,
  type StorageReader,
  type StorageTransaction,
} from '../../storage';
import type { UserDocument } from '../../storage/userDocument';
import { assertLiveAccount } from '../../account/accountLiveness';
import { readActivityStats, recordActivityEvents } from '../activity/activityStats';
import { commitmentValidator } from './commitmentValidator';
import { removeClosedSmallSteps } from './smallStepStore';
import { referenceStateForContract } from '../captureChat/chatReferences';
import {
  HARD_REMINDER_RETENTION_MS,
  hardFireAtFor,
  hardReminderPath,
  isTooLate,
  writeHardReminderIndexDiff,
  type HardReminderEntry,
} from '../reminders/hardReminderIndex';
import { hardSettingsOfUser } from './reminderSettingsService';

export type ParticipantCommandResultType = 'applied' | 'noop' | 'rejected' | 'invalid_transition';

export interface ParticipantCommandResult {
  result: ParticipantCommandResultType;
  newState: DomainState;
  events: DomainEvent[];
}

/**
 * What the caller believed it was editing (UC-1.4, #148).
 *
 * The validator is what the client received as an `ETag` on the single
 * commitment read (see `commitmentValidator`). It is checked against the state
 * this transaction loaded, so the comparison and the write commit together: a
 * pre-read followed by a separate write would leave exactly the window this
 * exists to close.
 */
export interface CommitmentPrecondition {
  commitmentId: string;
  /** The opaque validator, from `commitmentValidator` — not a bare timestamp. */
  validator: string;
}

/**
 * The commitment moved since the caller read it.
 *
 * Carries the state that is actually current, because the client needs to show
 * it rather than simply be refused — two devices editing one commitment is the
 * normal case this feature exists for, not an error.
 */
export class StaleCommitmentError extends Error {
  constructor(readonly current: Commitment) {
    super('stale_commitment');
    this.name = 'StaleCommitmentError';
  }
}

interface RecommendationDecisionRecord {
  idempotencyKey: string;
  fingerprint: string;
  response: unknown;
  createdAt: string;
}

/** Every subcollection holding this participant's own data. Deletion walks it. */
const PARTICIPANT_COLLECTIONS = [
  COMMITMENTS,
  // The index of their Must reminders goes with the commitments it indexes (#198).
  HARD_REMINDERS,
  REMINDERS,
  ESCALATION_STATES,
  EVENTS,
  RECOMMENDATION_ACTIONS,
  // Which notification taps were already applied (#200). They name commitments.
  COMMITMENT_ACTION_RECEIPTS,
  EXTERNAL_TASK_ACTION_RECEIPTS,
  // The activity counters go with a wipe (UC-3.15, #201). A Moment survives
  // deleting the *item* it came from, which is what #201 asks for; it does not
  // survive the person deleting their data, which is a different request and
  // the one where leaving a count behind would be retention nobody asked for.
  STATS,
  // The daily plan and its ledger (#194). Activity reads the ledger back for
  // history, days with a plan and a legacy first-plan Moment (#201), so a wipe
  // that left it would resurrect all three on an account that asked to be
  // emptied.
  PLANS,
  PLAN_EVENTS,
  // «ما اتصرّفت فيها»'s answers (lane E2). They name commitments that a wipe removes.
  UNHANDLED_MARKS,
  // The small first actions (launch 2026-12-10). Wordings of those commitments.
  SMALL_STEPS,
] as const;

function cloneState(state: DomainState): DomainState {
  return JSON.parse(JSON.stringify(state)) as DomainState;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) =>
    Object.prototype.hasOwnProperty.call(b, key) &&
    deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/**
 * A domain entity's id as a document id. Entity ids are ours (uuids, and the
 * ids a capture assigns), but an id that is not a legal document id is hashed
 * rather than rejected: the entity carries its own id in a field, so nothing
 * downstream reads the document id back.
 */
function entityDocId(id: string): string {
  try {
    return requireDocId(id);
  } catch {
    return docIdForKey(id);
  }
}

function entryPath(uid: string, collection: string, id: string): string {
  return `${userCol(uid, collection)}/${entityDocId(id)}`;
}

/** Where one commitment is stored, for a reader that needs exactly one (#198). */
export function commitmentDocPath(uid: string, commitmentId: string): string {
  return entryPath(requireUserId(uid), COMMITMENTS, commitmentId);
}

/** The three domain subcollections, assembled back into a `DomainState`. */
export async function loadDomainState(reader: StorageReader, uid: string): Promise<DomainState> {
  requireUserId(uid);
  const [commitments, reminders, escalationStates] = await Promise.all([
    reader.list<Commitment>(userCol(uid, COMMITMENTS)),
    reader.list<Reminder>(userCol(uid, REMINDERS)),
    reader.list<EscalationState>(userCol(uid, ESCALATION_STATES)),
  ]);
  const state = createEmptyDomainState();
  // Completed, not copied (#185). A document written before a field existed is
  // missing it, and everything downstream — `commitmentToMobileDto` most of all
  // — passes `timeSpec` through verbatim. This is the one place a stored
  // commitment becomes a domain one, so it is the one place the repair belongs.
  for (const { data } of commitments) state.commitments[data.id] = normalizeStoredCommitment(data);
  for (const { data } of reminders) state.reminders[data.id] = data;
  for (const { data } of escalationStates) state.escalationStates[data.commitmentId] = data;
  return state;
}

type EntryMap = Record<string, { id?: string; commitmentId?: string }>;

function diffCollection(
  tx: StorageTransaction,
  uid: string,
  collection: string,
  before: EntryMap,
  after: EntryMap,
): void {
  for (const [key, value] of Object.entries(after)) {
    if (!deepEqual(before[key], value)) tx.set(entryPath(uid, collection, key), value);
  }
  for (const key of Object.keys(before)) {
    if (!Object.prototype.hasOwnProperty.call(after, key)) tx.delete(entryPath(uid, collection, key));
  }
}

/**
 * The writes one committed domain transition implies: changed entries, removed
 * entries, the events it produced, and the user document's version.
 *
 * Must be called after every read the transaction needs, because Firestore
 * refuses a read issued after a write and both adapters enforce that.
 *
 * ── The account deletion fence (#772) ───────────────────────────
 *
 * `user` is the `users/{uid}` document this transaction read, so it is also
 * the fence: a document that is gone (the deletion swept the tree) or carries
 * `trust.deletedAt` throws `AccountUnavailableError` before anything is
 * written, and the throw aborts every write the caller queued before this
 * one. Without it, a request that authenticated before the deletion recreated
 * the account's commitments, events and user document after it. Every caller
 * already reads the user document in the same transaction, so the fence costs
 * no extra read here.
 */
export function writeDomainDiff(
  tx: StorageTransaction,
  uid: string,
  before: DomainState,
  after: DomainState,
  events: readonly DomainEvent[],
  user: UserDocument | null,
  at: string,
): void {
  requireUserId(uid);
  assertLiveAccount(user);
  diffCollection(tx, uid, COMMITMENTS, before.commitments, after.commitments);
  diffCollection(tx, uid, REMINDERS, before.reminders, after.reminders);
  diffCollection(tx, uid, ESCALATION_STATES, before.escalationStates, after.escalationStates);
  // The Must-reminder index (UC-3.12b, #198), in the same commit as the
  // commitment it describes — this is the one place every commitment write
  // passes through, so it is the one place the index cannot be forgotten.
  writeHardReminderIndexDiff(tx, uid, before.commitments, after.commitments, user, at);
  // And for the same reason the one place a closed commitment's small step
  // is taken away (launch 2026-12-10).
  removeClosedSmallSteps(tx, uid, before.commitments, after.commitments);

  for (const event of events) {
    // `create`, never `set`: the event log is append-only, and an id that
    // already exists is a defect worth a failed transaction.
    tx.create(entryPath(uid, EVENTS, event.id), { ...event, recordedAt: at });
  }

  // `user` exists: the fence above refused a missing document.
  tx.merge<UserDocument>(userDoc(uid), { domainVersion: (user?.domainVersion ?? 0) + 1, updatedAt: at });
}

function nowIso(): string {
  return new Date().toISOString();
}

export async function getParticipantStateSnapshot(participantId: string): Promise<DomainState> {
  return loadDomainState(getStorage(), participantId);
}

export async function readParticipantState(participantId: string): Promise<DomainState> {
  return getParticipantStateSnapshot(participantId);
}

export async function persistParticipantState(participantId: string, state: DomainState): Promise<DomainState> {
  requireUserId(participantId);
  const at = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const [user, before] = await Promise.all([
      tx.get<UserDocument>(userDoc(participantId)),
      loadDomainState(tx, participantId),
    ]);
    writeDomainDiff(tx, participantId, before, state, [], user, at);
    return cloneState(state);
  });
}

export async function applyParticipantCommands(
  participantId: string,
  commands: readonly Command[],
): Promise<{ state: DomainState }> {
  requireUserId(participantId);
  const at = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const [user, before, stats] = await Promise.all([
      tx.get<UserDocument>(userDoc(participantId)),
      loadDomainState(tx, participantId),
      readActivityStats(tx, participantId),
    ]);
    let candidate = before;
    const events: DomainEvent[] = [];
    for (const command of commands) {
      const transition = applyDomainCommand(candidate, command);
      candidate = transition.newState;
      events.push(...transition.events);
    }
    writeDomainDiff(tx, participantId, before, candidate, events, user, at);
    recordActivityEvents(tx, participantId, stats, events);
    return { state: cloneState(candidate) };
  });
}

function noopResult(state: DomainState, events: DomainEvent[] = []): ParticipantCommandResult {
  return { result: 'noop', newState: cloneState(state), events };
}

function rejectedResult(state: DomainState): ParticipantCommandResult {
  return { result: 'rejected', newState: cloneState(state), events: [] };
}

function invalidTransitionResult(state: DomainState): ParticipantCommandResult {
  return { result: 'invalid_transition', newState: cloneState(state), events: [] };
}

export async function applyParticipantCommand(
  participantId: string,
  command: Command,
  precondition?: CommitmentPrecondition,
): Promise<ParticipantCommandResult> {
  requireUserId(participantId);
  const at = nowIso();
  return getStorage().runTransaction((tx) => applyCommandInTransaction(tx, participantId, command, at, precondition));
}

export async function applyCommandInTransaction(
  tx: StorageTransaction,
  participantId: string,
  command: Command,
  at: string,
  precondition?: CommitmentPrecondition,
): Promise<ParticipantCommandResult> {
  // A tap on a reminder (#200) stands the server's backup push down (#198). The
  // row is read here, with the other reads, because a transaction may not read
  // after it has written.
  const acknowledging = command.type === 'MarkAware' && command.source === 'reminder';
  const [user, before, stats, hardRow] = await Promise.all([
    tx.get<UserDocument>(userDoc(participantId)),
    loadDomainState(tx, participantId),
    readActivityStats(tx, participantId),
    acknowledging
      ? tx.get<HardReminderEntry>(hardReminderPath(participantId, command.commitmentId))
      : Promise.resolve(null),
  ]);
  // The deletion fence (#772), before any outcome: a no-op still leaves a
  // receipt in `applyParticipantCommandOnce`, and that receipt is a document
  // under the deleted account too.
  assertLiveAccount(user);
  // Inside the transaction, against the state it just read. A commitment that
  // moves between this check and the commit moves the version the transaction
  // recorded, so the transaction retries and checks again.
  //
  // A commitment that is absent is left to the command: it fails as a missing
  // entity, which the route answers 404, and that is a truer answer than
  // "stale".
  if (precondition) {
    const current = before.commitments[precondition.commitmentId];
    if (current && commitmentValidator(current) !== precondition.validator) throw new StaleCommitmentError(current);
  }
  try {
    const transition = applyDomainCommand(before, command);
    if (!transition.didChange) return noopResult(before, transition.events);
    writeDomainDiff(tx, participantId, before, transition.newState, transition.events, user, at);
    recordActivityEvents(tx, participantId, stats, transition.events);
    if (acknowledging && transition.events.some((event) => event.type === 'reminder_acknowledged')) {
      suppressAcknowledgedHardReminder(tx, participantId, transition.newState.commitments[command.commitmentId], hardRow, user, at);
    }
    return {
      result: 'applied' as const,
      newState: cloneState(transition.newState),
      events: transition.events,
    };
  } catch (error) {
    // Distinguished from `noop`: completing an already-completed commitment
    // is a refusal the client should see, not a silent success. It used to
    // return the unchanged commitment with HTTP 200 (#148).
    if (error instanceof InvalidStateTransitionError) return invalidTransitionResult(before);
    if (error instanceof MissingEntityError || error instanceof ValidationError) return rejectedResult(before);
    throw error;
  }
}

/**
 * The person answered this cycle's reminder, so the server does not back it up
 * (#198's "acknowledged before fireAt → no push").
 *
 * Written after the index diff in the same transaction, which may just have
 * re-armed or created the row (acknowledging clears `postponedUntil`), so the
 * row is rebuilt for the fire time the commitment is owed now. A row already
 * decided for that fire time — sent, or suppressed for another reason — is left
 * as it is. No fire time owed means no row, and nothing is written.
 */
function suppressAcknowledgedHardReminder(
  tx: StorageTransaction,
  uid: string,
  commitment: Commitment | undefined,
  previous: HardReminderEntry | null,
  user: unknown,
  at: string,
): void {
  if (!commitment) return;
  const fireAt = hardFireAtFor(commitment, hardSettingsOfUser(user));
  if (!fireAt || isTooLate(fireAt, Date.parse(at))) return;
  if (previous && previous.fireAt === fireAt && previous.status !== 'pending') return;
  tx.set<HardReminderEntry>(hardReminderPath(uid, commitment.id), {
    commitmentId: commitment.id,
    fireAt,
    startFingerprint: commitment.timeSpec.dueAt as string,
    status: 'suppressed',
    reason: 'acknowledged',
    updatedAt: at,
    expiresAt: new Date(Date.parse(fireAt) + HARD_REMINDER_RETENTION_MS),
  });
}

/** What a notification tap recorded (#200). No titles: ids, an action, times. */
export interface CommitmentActionReceipt {
  clientActionId: string;
  commitmentId: string;
  /** `action|postponedUntil`, so a reused id with a different meaning is caught. */
  fingerprint: string;
  result: 'applied' | 'noop';
  createdAt: string;
  /** A Date, not a string: the TTL policy only reads timestamps. */
  expiresAt: Date;
}

export const COMMITMENT_ACTION_RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export class ClientActionIdReusedError extends Error {
  constructor() {
    super('clientActionId was already used for a different action');
    this.name = 'ClientActionIdReusedError';
  }
}

export function commitmentActionReceiptPath(participantId: string, clientActionId: string): string {
  return `${userCol(participantId, COMMITMENT_ACTION_RECEIPTS)}/${requireDocId(clientActionId)}`;
}

/**
 * `applyParticipantCommand`, at most once per `clientActionId` (UC-3.14, #200).
 *
 * The receipt is read and created in the *same* transaction as the domain
 * write, so two deliveries of one tap cannot both apply it: whichever commits
 * second re-reads, finds the receipt, and replays. The replay check comes
 * before the precondition, like `findParticipantDecision`: a tap that landed
 * has changed the commitment, and answering its retry with "stale" would leave
 * the phone unable to tell that it landed.
 *
 * Only an applied or no-op command leaves a receipt. A refused one (404, 409)
 * wrote nothing, so there is nothing to replay and the same refusal is the
 * right answer to the retry.
 */
export async function applyParticipantCommandOnce(
  participantId: string,
  clientActionId: string,
  fingerprint: string,
  command: Command & { commitmentId: string },
  precondition?: CommitmentPrecondition,
): Promise<ParticipantCommandResult | { result: 'replayed'; receipt: CommitmentActionReceipt }> {
  requireUserId(participantId);
  const path = commitmentActionReceiptPath(participantId, clientActionId);
  const at = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const existing = await tx.get<CommitmentActionReceipt>(path);
    if (existing) {
      if (existing.fingerprint !== fingerprint || existing.commitmentId !== command.commitmentId) {
        throw new ClientActionIdReusedError();
      }
      return { result: 'replayed' as const, receipt: existing };
    }
    const outcome = await applyCommandInTransaction(tx, participantId, command, at, precondition);
    if (outcome.result === 'applied' || outcome.result === 'noop') {
      tx.create<CommitmentActionReceipt>(path, {
        clientActionId,
        commitmentId: command.commitmentId,
        fingerprint,
        result: outcome.result,
        createdAt: at,
        expiresAt: new Date(Date.parse(at) + COMMITMENT_ACTION_RECEIPT_TTL_MS),
      });
    }
    return outcome;
  });
}

/**
 * This participant's domain data, the event log and the recorded decisions.
 *
 * The `users/{uid}` document itself stays: it carries the trust record, and a
 * deletion that removed it would turn "this participant deleted their data"
 * back into "this participant has never been seen", which is the difference
 * between a refusal reading `deleted` and reading `consent_required`.
 */
export async function deleteParticipantDomainState(participantId: string): Promise<void> {
  requireUserId(participantId);
  const at = nowIso();
  await getStorage().runTransaction(async (tx) => {
    const user = await tx.get<UserDocument>(userDoc(participantId));
    const listings = await Promise.all(
      PARTICIPANT_COLLECTIONS.map((collection) => tx.list<unknown>(userCol(participantId, collection))),
    );
    PARTICIPANT_COLLECTIONS.forEach((collection, index) => {
      for (const { id } of listings[index]) tx.delete(`${userCol(participantId, collection)}/${id}`);
    });
    // Never re-creates the user document (#772): one that is gone was swept by
    // an account deletion, and writing a fresh one would bring the account back.
    if (user) tx.merge<UserDocument>(userDoc(participantId), { domainVersion: (user.domainVersion ?? 0) + 1, updatedAt: at });
  });
}

/**
 * Record a decision once, or replay the recorded one.
 *
 * **`create` must be pure.** It runs inside a storage transaction, and a
 * transaction retries: a callback that emits an analytics event or sends a
 * notification performs that effect once per attempt. Build the value here and
 * do the effect after this function returns, gated on `replayed === false`.
 */
/**
 * A capture confirmation's commands and its claim, committed together (#148).
 *
 * #252 made the proposal durable, so a confirm routed to a second instance can
 * find it. That is not yet exactly-once: two confirms of the same proposal
 * arriving together both read "not yet confirmed", both persist, and the second
 * write-back overwrites the first — two sets of commitments from one tap.
 *
 * The fix is that the claim *is* the write. The confirmed result is recorded on
 * the proposal in the same transaction that writes the commitments, so the two
 * cannot disagree: whichever transaction commits second reads the first one's
 * result and replays it instead of persisting again.
 *
 * `commands` must be pure to re-run, like every transaction callback here.
 */
export async function commitCaptureConfirmation<T>(
  participantId: string,
  proposalPath: string,
  commands: readonly Command[],
  idempotencyKey: string,
  expectedRevision: number,
  result: T,
  /**
   * The commands per item, recorded on the proposal in the same transaction
   * that writes the commitments (#480). Without it the proposal still holds
   * the empty command list a clarification item was stored with, and nothing
   * afterwards can resolve the commitment this confirm just created.
   */
  commandsByItemId?: ReadonlyMap<string, readonly Command[]>,
  /**
   * Other documents this confirm creates, written in the same transaction as
   * the claim — the weekly blocks an item was confirmed as («ثابت أسبوعي»).
   * A replay writes none of them, exactly as it writes no commitment.
   */
  createdDocuments: ReadonlyArray<{ path: string; data: object }> = [],
  confirmationFingerprint?: string,
  confirmationIntent?: object,
): Promise<{ replayed: boolean; result: T }> {
  requireUserId(participantId);
  const at = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const [proposal, user, before, stats] = await Promise.all([
      tx.get<{
        contract?: import('../../../src/contracts/v1/captureContracts').CaptureProposalContract;
        confirmedResult?: T;
        idempotencyKey?: string;
        confirmationFingerprint?: string;
        confirmationIntent?: object;
        chatRefs?: Record<string, string>;
        nextChatItemRef?: number;
        nextChatSeedRef?: number;
        lockedChatRefs?: string[];
      }>(proposalPath),
      tx.get<UserDocument>(userDoc(participantId)),
      loadDomainState(tx, participantId),
      readActivityStats(tx, participantId),
    ]);
    // The deletion fence (#772), before the replay and revision checks: a
    // swept account has no proposal either, and the revision check would fail
    // on that with a TypeError before `writeDomainDiff` could refuse cleanly.
    assertLiveAccount(user);

    // Already confirmed, by an earlier request or by one that committed while
    // this transaction was reading. Either way the commitments exist and this
    // must not create a second set.
    if (proposal?.confirmedResult !== undefined) {
      if (proposal.idempotencyKey === idempotencyKey) {
        if (confirmationFingerprint !== undefined && proposal.confirmationFingerprint !== undefined
          && proposal.confirmationFingerprint !== confirmationFingerprint) {
          const error = new Error('confirmation key reused for a different intent');
          error.name = 'ConfirmationKeyReusedError';
          throw error;
        }
        return { replayed: true, result: proposal.confirmedResult };
      }
      const { ProposalChangedError } = await import('../captureBoundary/proposalProtocol');
      throw new ProposalChangedError(proposal.contract!, 'confirmed', proposal.confirmedResult as never);
    }
    const currentRevision = proposal?.contract?.revision ?? 0;
    if (currentRevision !== expectedRevision) {
      const { ProposalChangedError } = await import('../captureBoundary/proposalProtocol');
      throw new ProposalChangedError(proposal!.contract!, 'open');
    }

    let candidate = before;
    const events: DomainEvent[] = [];
    for (const command of commands) {
      const transition = applyDomainCommand(candidate, command);
      candidate = transition.newState;
      events.push(...transition.events);
    }
    writeDomainDiff(tx, participantId, before, candidate, events, user, at);
    recordActivityEvents(tx, participantId, stats, events);
    for (const document of createdDocuments) tx.set(document.path, document.data);
    const confirmedIds = Array.isArray((result as { persistedItemIds?: unknown }).persistedItemIds)
      ? ((result as { persistedItemIds: unknown[] }).persistedItemIds.filter((id): id is string => typeof id === 'string'))
      : [];
    const refState = referenceStateForContract(
      proposal!.contract!,
      proposal?.chatRefs,
      proposal?.nextChatItemRef,
      proposal?.nextChatSeedRef,
    );
    const confirmedRefs = confirmedIds.flatMap((id) => refState.refs[id] ? [refState.refs[id]!] : []);
    tx.merge<{
      contract: import('../../../src/contracts/v1/captureContracts').CaptureProposalContract;
      confirmedResult: T;
      idempotencyKey: string;
      confirmationFingerprint?: string;
      confirmationIntent?: object;
      commands?: Record<string, Command[]>;
      lockedChatRefs?: string[];
      chatRefs: Record<string, string>;
      nextChatItemRef: number;
      nextChatSeedRef: number;
    }>(proposalPath, {
      contract: { ...proposal!.contract!, revision: currentRevision + 1 },
      confirmedResult: result,
      idempotencyKey,
      ...(confirmationFingerprint === undefined ? {} : { confirmationFingerprint }),
      ...(confirmationIntent === undefined ? {} : { confirmationIntent }),
      ...(confirmedRefs.length > 0
        ? { lockedChatRefs: Array.from(new Set([...(proposal?.lockedChatRefs ?? []), ...confirmedRefs])) }
        : {}),
      chatRefs: refState.refs,
      nextChatItemRef: refState.nextItem,
      nextChatSeedRef: refState.nextSeed,
      // `commands` is the field `proposalStore` serialises the map into; the
      // whole map is rewritten, so a merge cannot leave half of it stale.
      ...(commandsByItemId
        ? { commands: Object.fromEntries(Array.from(commandsByItemId, ([itemId, list]) => [itemId, [...list]])) }
        : {}),
    });
    return { replayed: false, result };
  });
}

/**
 * Domain commands and a claim on some other document, committed together
 * (UC-3.4, #188).
 *
 * The same shape as `commitCaptureConfirmation`, for a claim that is not a
 * capture proposal: accepting a calendar-feed deadline writes the commitment
 * and marks the feed item accepted in one transaction, so two taps — or a tap
 * racing the refresh job's auto-accept — create one commitment, not two.
 *
 * `decide` reads the claim document inside the transaction and answers either
 * `null` — already done: nothing is written and the caller replays — or the
 * commands to apply and the patch to merge. The commands are built *from the
 * claim it was handed*, not from a copy the caller read a moment earlier, so a
 * row that changed in between cannot produce a commitment made from the old
 * one. It must be pure: the callback re-runs on every transaction retry, so
 * anything random (an id) is generated by the caller and closed over.
 */
export async function commitCommandsWithClaim<D extends object, O = never>(
  participantId: string,
  claimPath: string,
  decide: (
    claim: D | null,
    context: { user: UserDocument | null; guards: readonly unknown[]; tx: StorageTransaction },
  ) => { commands: readonly Command[]; patch: Partial<D> } | { outcome: O } | null
    | Promise<{ commands: readonly Command[]; patch: Partial<D> } | { outcome: O } | null>,
  /**
   * Documents read in the same transaction and handed to `decide`, so it can
   * refuse when something the claim depends on is gone — a calendar feed that
   * was unsubscribed while this was on its way (#188).
   */
  guardPaths: readonly string[] = [],
): Promise<{ replayed: boolean; outcome?: never } | { replayed: false; outcome: O }> {
  requireUserId(participantId);
  const at = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const [claim, user, before, stats, guards] = await Promise.all([
      tx.get<D>(claimPath),
      tx.get<UserDocument>(userDoc(participantId)),
      loadDomainState(tx, participantId),
      readActivityStats(tx, participantId),
      Promise.all(guardPaths.map((path) => tx.get<unknown>(path))),
    ]);
    const decided = await decide(claim, { user, guards, tx });
    if (decided === null) return { replayed: true };
    if ('outcome' in decided) return { replayed: false, outcome: decided.outcome };

    let candidate = before;
    const events: DomainEvent[] = [];
    for (const command of decided.commands) {
      const transition = applyDomainCommand(candidate, command);
      candidate = transition.newState;
      events.push(...transition.events);
    }
    writeDomainDiff(tx, participantId, before, candidate, events, user, at);
    recordActivityEvents(tx, participantId, stats, events);
    tx.merge<D>(claimPath, decided.patch);
    return { replayed: false };
  });
}

/**
 * A decision already recorded under this key, if there is one.
 *
 * Read separately from `replayOrRecordParticipantDecision` because the caller
 * has to answer the replay *before* it re-validates the proposal. A decision
 * with effects changes the world — `done` completes the commitment — so the
 * proposal it was made against is legitimately stale the moment it succeeds.
 * Checking staleness first would answer a network retry with 409, leaving the
 * client unable to tell whether its decision landed.
 */
export async function findParticipantDecision<T>(
  participantId: string,
  idempotencyKey: string,
  fingerprint: string,
): Promise<T | null> {
  requireUserId(participantId);
  const path = `${userCol(participantId, RECOMMENDATION_ACTIONS)}/${docIdForKey(idempotencyKey)}`;
  const existing = await getStorage().get<RecommendationDecisionRecord>(path);
  if (!existing) return null;
  if (existing.fingerprint !== fingerprint) throw new Error('idempotencyKey body mismatch');
  return existing.response as T;
}

export async function replayOrRecordParticipantDecision<T>(
  participantId: string,
  idempotencyKey: string,
  fingerprint: string,
  create: () => T,
): Promise<{ replayed: boolean; response: T }> {
  requireUserId(participantId);
  const path = `${userCol(participantId, RECOMMENDATION_ACTIONS)}/${docIdForKey(idempotencyKey)}`;
  const createdAt = nowIso();
  return getStorage().runTransaction(async (tx) => {
    const existing = await tx.get<RecommendationDecisionRecord>(path);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new Error('idempotencyKey body mismatch');
      return { replayed: true, response: existing.response as T };
    }
    const response = create();
    tx.create<RecommendationDecisionRecord>(path, { idempotencyKey, fingerprint, response, createdAt });
    return { replayed: false, response };
  });
}
