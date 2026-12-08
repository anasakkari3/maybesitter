/**
 * Busy time, from whichever calendar it came from (UC-3.2, #186).
 *
 * One module, because UC-3.3 (#187) and UC-3.4 (#188) add a *source* and not a
 * feature: a Google account and an ICS feed produce the same six fields as a
 * phone does, and the planner, the conflict hints and account deletion all have
 * to keep working without knowing which of the three a row came from.
 *
 * ── The six fields, and the ones that are not here ───────────────
 *
 * `blockId`, `sourceId`, `sourceKind`, `startAt`, `endAt`, `allDay`. There is
 * no title, no notes, no location and no attendee — not omitted from a wider
 * record, but never received. `parseBusyUpload` below *refuses* a body that
 * carries one rather than dropping it, and that distinction is the whole point:
 * a route that silently trimmed a title would be a route that had stopped being
 * able to tell anyone whether one had ever arrived.
 *
 * It matters more here than it did in UC-3.1 (#185). The Flutter bridge that
 * preceded this never let an event title cross into the app at all; the
 * `expo-calendar` read does, in JS memory, which means the guarantee moved from
 * "the platform cannot" to "this code does not". So it is written down, it is
 * enforced at the one boundary data crosses, and it is tested by asserting the
 * *key set* rather than the absence of one key somebody thought of.
 *
 * ── An upload is a source's whole state ──────────────────────────
 *
 * A phone re-sends its window: on connect, on manual refresh, when the app
 * comes back to the front, and after UC-3.1 writes an event. So an upload is
 * not a list of new facts — it is that source saying *this is everything I
 * have* — and `replaceBusyBlocks` deletes every row of that source which is not
 * in it, whatever the row's dates.
 *
 * Deleting on overlap with the declared window instead, which is what this did
 * first, is unbounded. The device's window is today's local midnight to +28
 * days, so it *moves* every night, and a row left behind when the date rolled
 * over was outside every later window and could never be a deletion candidate
 * again. One evening event a day left twenty-seven dead rows after twenty-eight
 * days. It compounds rather than merely wasting space, because `listBusyBlocks`
 * reads the whole collection and filters in memory — a design whose only
 * justification is a hard cap per source — and it runs on every daily-plan
 * composition, so building somebody's morning got slower the longer they had
 * the feature on.
 *
 * The whole-state rule closes three things at once: nothing survives a window
 * that moved, the per-source total is bounded by the upload cap because after a
 * sync a source holds exactly what it just sent, and a row dated 2099 — which
 * no honest future window would overlap — is prunable like any other.
 *
 * A source that wanted to sync *incrementally* would need a different function,
 * and would have to say so. None does: there is one window per source at a
 * time, and #187 and #188 both restate a whole feed.
 *
 * ── The block id is namespaced by its source ─────────────────────
 *
 * `blockId` is the document key and it is chosen entirely by the client. The
 * server cannot re-derive it, because the preimage contains the calendar's own
 * event id and that by design never leaves the phone — so "two sources cannot
 * collide" cannot be checked by arithmetic. It is made structural instead: the
 * path hashes the source in with the id, so a second source presenting the same
 * id writes a *different document*. Before that, it overwrote the first
 * source's row and re-filed it under its own name, after which the first
 * phone's "Disconnect and delete" answered `{deleted: 0}` and left the row.
 *
 * ── All-day is stored, and does not block ────────────────────────
 *
 * #186's decision. A birthday, a holiday or "Ramadan" is a day somebody is
 * still able to work in, and turning it into a twenty-four hour blocking event
 * empties the plan. `toFixedEvents` therefore leaves them out by default while
 * `listBusyBlocks` still returns them, so the conflict chip can mention one.
 *
 * ── Every write is announced (#611) ──────────────────────────────
 *
 * The replan tick reacts only to `PlanningStateChange` rows. So the two
 * functions here that write this collection, `replaceBusyBlocks` and
 * `deleteBusySource`, write a `source: 'calendar'` row for every block whose
 * planner-facing facts they change, in the same commit as the block
 * (`commitTransitions`). Every production writer — the phone's sync, ICS
 * feeds, accepted lecture sessions, disconnects — goes through one of the two,
 * and `tests/calendar/busyChangeRows.test.ts` holds the census that keeps it
 * that way. An unchanged block writes nothing, so a re-sync costs no rows.
 */
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FixedEvent, Instant, TimeInterval } from '../../src/contracts/v1/planningContracts';
import {
  PLANNING_STATE_CHANGE_SCHEMA_VERSION,
  type PlanningStateChange,
} from '../../src/contracts/v1/watcherContracts';
import { getStorage, type StorageAdapter, type StorageReader, type StoredDoc } from '../storage';
import type { StorageTransaction } from '../storage/storageAdapter';
import {
  BUSY_BLOCKS,
  BUSY_SOURCE_FENCES,
  CALENDAR_CHOICE,
  CALENDAR_SOURCES,
  REGISTERED_DEVICE_SOURCES,
  PLANNING_STATE_CHANGES,
  docIdForKey,
  userCol,
  userDoc,
  userSubDoc,
} from '../storage/paths';
import { resolveM5aCapabilities } from '../release/m5aControls';
import { icsConsentOf } from '../pilot/closedPilotControls';

export { BUSY_BLOCKS, CALENDAR_SOURCES };

/**
 * Where a busy block came from. #187 adds `google`, #188 adds `ics`, #191 adds
 * `manual`, and the weekly fixed blocks («ثابت أسبوعي») add `weekly`.
 */
export const BUSY_SOURCE_KINDS = ['device', 'google', 'ics', 'manual', 'weekly'] as const;
export type BusySourceKind = (typeof BUSY_SOURCE_KINDS)[number];

/**
 * One interval somebody is already spoken for.
 *
 * `allDay` is carried rather than inferred from the interval's length: a
 * twenty-four hour meeting and an all-day entry are different things, and only
 * the calendar knows which it is looking at.
 */
export interface BusyBlock {
  readonly blockId: string;
  readonly sourceId: string;
  readonly sourceKind: BusySourceKind;
  readonly startAt: Instant;
  /** Exclusive, like every other interval in the planning contracts. */
  readonly endAt: Instant;
  readonly allDay: boolean;
}

/** What the account knows about one connected calendar. */
export interface CalendarSource {
  readonly sourceId: string;
  readonly kind: BusySourceKind;
  /** `ios`, `android`, or null for a source that is not a phone. */
  readonly platform: string | null;
  readonly lastSyncedAt: string;
  readonly windowStart: Instant;
  readonly windowEnd: Instant;
  /** M5a lifecycle fields are server-owned and deliberately absent on legacy rows. */
  readonly status?: 'uploading' | 'active' | 'clearing' | 'retiring';
  readonly choiceGeneration?: number;
  readonly lastUploadAt?: string | null;
  readonly coverageStatus?: 'settled' | 'refreshing' | 'clearing' | 'stale';
  readonly upload?: { readonly owner: string; readonly leaseUntil: string; readonly selectionEpoch: number } | null;
  readonly m5Certificate?: {
    readonly v: 1;
    readonly choiceGeneration: number | null;
    readonly providerAccountId: string;
    readonly fenceGeneration: number;
    readonly refreshedAt: string;
  };
}

export interface BusySourceReplacementFence {
  readonly generation: number;
  readonly replace?: { readonly owner: string; readonly version: number; readonly leaseUntil: string };
  /** Device-selection fields share this durable document and survive source deletion. */
  readonly currentEpoch?: number;
  readonly intentId?: string;
  readonly opId?: string;
  readonly operation?: 'upload' | 'clear' | 'retire';
  readonly selectionDigest?: string;
  readonly leaseUntil?: string;
  readonly jitTarget?: import('../integrations/google/googleCalendarBusy').GoogleBusyTarget;
  /** Account-wide backoff after repeated JIT fetch failures. */
  readonly jitSuppression?: {
    readonly providerAccountId: string;
    readonly fenceGeneration: number;
    readonly failureStartedAt: string;
    readonly until?: string;
  };
}

/** Durable cursor for a replacement that is deliberately spread over ticks. */
export interface ResumableBusyReplacement {
  readonly owner: string;
  readonly version: number;
  readonly generation: number;
  readonly phase: 'add' | 'remove';
  readonly addCursor: number;
  readonly syncId: string;
}

interface CalendarChoiceSnapshot {
  readonly v: 1;
  readonly generation: number;
  readonly state: 'purging' | 'active';
}

interface DeviceRegistrationSnapshot {
  readonly sourceId: string;
  readonly state: 'active' | 'retiring';
}

export interface PlanningBusyState {
  readonly blocks: readonly BusyBlock[];
  readonly sources: readonly CalendarSource[];
  readonly choice: CalendarChoiceSnapshot | null;
  readonly registrations: readonly DeviceRegistrationSnapshot[];
}

/** Bounded raw snapshot read for the M5a single-transaction clash loader. */
export function listBusyBlocksBounded(
  reader: StorageReader,
  uid: string,
  limit: number,
): Promise<Array<StoredDoc<BusyBlock>>> {
  return reader.list<BusyBlock>(userCol(uid, BUSY_BLOCKS), { limit });
}

export interface BusyBlockDeps {
  storage?: StorageAdapter;
  /** Re-read inside every chunk and metadata transaction for fenced writers. */
  transactionGuard?: (tx: StorageTransaction) => Promise<void>;
  /**
   * The account's calendar switches, already read (`busyKindCounts`), for a
   * caller holding the user document: a week's compose reads it once, not
   * once per day. Absent, the planning read reads them itself.
   */
  kindCounts?: (kind: BusySourceKind) => boolean;
}

function storageOf(deps: BusyBlockDeps): StorageAdapter {
  return deps.storage ?? getStorage();
}

/* ── Parsing what a phone sent ───────────────────────────────────── */

export class BusyUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BusyUploadError';
  }
}

/**
 * How many blocks one sync may carry.
 *
 * Twenty-eight days of a busy calendar is a few hundred. A thousand is loose
 * enough that nobody real hits it and tight enough that a broken client cannot
 * write a million rows into somebody's tree — and it is a refusal rather than a
 * truncation, because a silently truncated window would leave the tail of the
 * month looking free.
 */
export const BUSY_BLOCK_UPLOAD_LIMIT = 1000;

/**
 * The longest window one upload may declare.
 *
 * Blocks have to fall inside the window they are sent with, or a row dated 2099
 * arrives and nothing ever prunes it. That check is only worth anything if the
 * window itself is bounded: otherwise a client declares a thousand years and
 * every block is "inside" it.
 *
 * The phone sends twenty-eight days. A year and a bit leaves room for an ICS
 * feed (UC-3.4, #188) that publishes a whole academic year without making the
 * bound meaningless.
 */
export const MAX_BUSY_WINDOW_DAYS = 400;

/** The complete list of keys a block may carry. Anything else is an incident. */
export const BUSY_BLOCK_UPLOAD_KEYS = ['blockId', 'startAt', 'endAt', 'allDay'] as const;

/** The complete list of keys the envelope may carry. */
const UPLOAD_ENVELOPE_KEYS = ['sourceId', 'platform', 'windowStart', 'windowEnd', 'blocks'] as const;

export interface ParsedBusyUpload {
  readonly sourceId: string;
  readonly sourceKind: BusySourceKind;
  readonly platform: string | null;
  readonly window: TimeInterval;
  readonly blocks: readonly {
    readonly blockId: string;
    readonly startAt: Instant;
    readonly endAt: Instant;
    readonly allDay: boolean;
  }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Every key that is not on the allowlist, named.
 *
 * Named rather than counted, because the message is the incident report: "a
 * busy upload carried title" is the sentence somebody needs in a log, and
 * "invalid body" is the sentence that makes them go and read the client.
 */
function refuseUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new BusyUploadError(
      `${what} may only carry ${allowed.join(', ')}; this one also carried ${unknown.sort().join(', ')}`,
    );
  }
}

function instantOrThrow(value: unknown, field: string): Instant {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BusyUploadError(`${field} must be an ISO-8601 instant`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new BusyUploadError(`${field} must be an ISO-8601 instant`);
  return new Date(ms).toISOString();
}

/**
 * The kind a source id declares, or a refusal.
 *
 * The prefix is the contract — `device:`, `google:`, `ics:` — so a client
 * cannot invent a fourth kind, and #187's rows are recognisable as Google's the
 * day they arrive without a migration.
 */
/** Kinds whose ids may also be written `<kind>-<id>` (`manual-<proposalId>`, `weekly-<blockId>`). */
const DASHED_SOURCE_KINDS: ReadonlySet<BusySourceKind> = new Set<BusySourceKind>(['manual', 'weekly']);

/** Kinds no client upload may write or restate. */
// `manual` too (review of QA wave B8): lecture times are written only by
// `POST /calendar/manual`, under its consent check and per-account limit.
const SERVER_OWNED_SOURCE_KINDS: ReadonlySet<BusySourceKind> = new Set<BusySourceKind>(['weekly', 'manual']);

export function sourceKindOf(sourceId: unknown): BusySourceKind {
  if (typeof sourceId !== 'string' || sourceId.length > 200) {
    throw new BusyUploadError('sourceId must be a string of at most 200 characters');
  }
  // Defence in depth, not the path check. `sourcePath` hashes this through
  // `docIdForKey`, so nothing here can escape a collection whatever it says —
  // but a newline in an id makes a log line ambiguous and `..` in one is a
  // sentence somebody wrote on purpose. Both are refused rather than hashed
  // into something harmless and forgotten about.
  if (/[\u0000-\u001f\u007f]/.test(sourceId)) {
    throw new BusyUploadError('sourceId must not contain control characters');
  }
  if (sourceId.includes('..')) {
    throw new BusyUploadError('sourceId must not contain ".."');
  }
  const kind = BUSY_SOURCE_KINDS.find((candidate) =>
    sourceId.startsWith(`${candidate}:`) || (DASHED_SOURCE_KINDS.has(candidate) && sourceId.startsWith(`${candidate}-`))
  );
  if (!kind) {
    throw new BusyUploadError(`sourceId must start with one of ${BUSY_SOURCE_KINDS.map((k) => `${k}:`).join(', ')}`);
  }
  const prefixLength = kind.length + 1;
  if (sourceId.length === prefixLength) throw new BusyUploadError('sourceId must name a source after its kind');
  return kind;
}

export function parseBusyUpload(body: unknown): ParsedBusyUpload {
  if (!isRecord(body)) throw new BusyUploadError('the request body must be an object');
  refuseUnknownKeys(body, UPLOAD_ENVELOPE_KEYS, 'a busy upload');

  const sourceKind = sourceKindOf(body.sourceId);
  // A weekly block's occurrences are the server's to write, from the block the
  // person confirmed (lib/weeklyBlocks). An upload that could restate them
  // could erase a standing Saturday with one empty list.
  if (SERVER_OWNED_SOURCE_KINDS.has(sourceKind)) {
    throw new BusyUploadError(`a ${sourceKind} source is written by the server only`);
  }
  const sourceId = body.sourceId as string;

  const platform = body.platform === undefined || body.platform === null ? null : body.platform;
  if (platform !== null && platform !== 'ios' && platform !== 'android') {
    throw new BusyUploadError('platform must be ios or android');
  }

  const windowStart = instantOrThrow(body.windowStart, 'windowStart');
  const windowEnd = instantOrThrow(body.windowEnd, 'windowEnd');
  if (Date.parse(windowEnd) <= Date.parse(windowStart)) {
    throw new BusyUploadError('windowEnd must be after windowStart');
  }
  const windowDays = (Date.parse(windowEnd) - Date.parse(windowStart)) / 86_400_000;
  if (windowDays > MAX_BUSY_WINDOW_DAYS) {
    throw new BusyUploadError(`a busy window may cover at most ${MAX_BUSY_WINDOW_DAYS} days`);
  }
  const window: TimeInterval = { startsAt: windowStart, endsAt: windowEnd };

  if (!Array.isArray(body.blocks)) throw new BusyUploadError('blocks must be an array');
  if (body.blocks.length > BUSY_BLOCK_UPLOAD_LIMIT) {
    throw new BusyUploadError(`a busy upload may carry at most ${BUSY_BLOCK_UPLOAD_LIMIT} blocks`);
  }

  const blocks = body.blocks.map((raw, index) => {
    if (!isRecord(raw)) throw new BusyUploadError(`block ${index} must be an object`);
    refuseUnknownKeys(raw, BUSY_BLOCK_UPLOAD_KEYS, `block ${index}`);
    if (typeof raw.blockId !== 'string' || !/^[0-9a-f]{64}$/.test(raw.blockId)) {
      throw new BusyUploadError(`block ${index}: blockId must be a sha-256 hex digest`);
    }
    if (typeof raw.allDay !== 'boolean') throw new BusyUploadError(`block ${index}: allDay must be a boolean`);
    const startAt = instantOrThrow(raw.startAt, `block ${index}: startAt`);
    const endAt = instantOrThrow(raw.endAt, `block ${index}: endAt`);
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      throw new BusyUploadError(`block ${index}: endAt must be after startAt`);
    }
    // Inside the window it was sent with — overlap, not containment, because an
    // event that began last night and runs into this morning is reported by the
    // device with its true start and is a legitimate part of today's window.
    // Without this a one-hour window could carry a block dated 2099, and since
    // no honest future window would ever hold it, nothing would prune it.
    if (!overlaps({ startAt, endAt }, window)) {
      throw new BusyUploadError(`block ${index}: does not fall inside the declared window`);
    }
    return { blockId: raw.blockId, startAt, endAt, allDay: raw.allDay };
  });

  // One id twice is not a calendar with two events in it; it is a client that
  // has lost track of what it is sending. Refused rather than deduplicated,
  // because the count that comes back would otherwise be a number nobody could
  // reconcile with what they sent.
  const ids = new Set(blocks.map((block) => block.blockId));
  if (ids.size !== blocks.length) {
    throw new BusyUploadError('a busy upload may not carry the same blockId twice');
  }

  return { sourceId, sourceKind, platform, window, blocks };
}

/**
 * The id a block gets, derived rather than minted.
 *
 * Deterministic in the source, the calendar's own id for the event and the
 * event's start, so re-uploading an unchanged calendar rewrites the same rows.
 * The native id is hashed with the rest and never stored: two devices on one
 * account do not learn each other's event ids from this collection.
 *
 * The phone computes the same digest in `mobile/src/features/calendar/
 * busySync.ts`, so the preimage has to be something two runtimes agree on
 * exactly. A JSON array is that: unambiguous whatever the three strings
 * contain, and with no control characters to be mangled on the way through a
 * native crypto bridge. A test on each side pins the same vector, which is the
 * only thing that can catch the two drifting apart.
 */
export function busyBlockId(sourceId: string, nativeId: string, startAt: Instant): string {
  return createHash('sha256').update(JSON.stringify([sourceId, nativeId, startAt])).digest('hex');
}

/* ── Storage ─────────────────────────────────────────────────────── */

function sourcePath(uid: string, sourceId: string): string {
  return userSubDoc(uid, CALENDAR_SOURCES, docIdForKey(sourceId));
}

function sourceFencePath(uid: string, sourceId: string): string {
  return userSubDoc(uid, BUSY_SOURCE_FENCES, docIdForKey(sourceId));
}

function calendarChoicePath(uid: string): string {
  return userSubDoc(uid, CALENDAR_CHOICE, 'state');
}

/**
 * The document one block lives at.
 *
 * The source is hashed in with the id rather than the id being used alone. See
 * the header: the id is the client's to choose and the server cannot re-derive
 * it, so two sources colliding has to be impossible to express rather than
 * something detected after one has overwritten the other.
 */
function blockPath(uid: string, sourceId: string, blockId: string): string {
  return userSubDoc(uid, BUSY_BLOCKS, docIdForKey(`${sourceId}\u001f${blockId}`));
}

function overlaps(block: { startAt: Instant; endAt: Instant }, window: TimeInterval): boolean {
  return Date.parse(block.startAt) < Date.parse(window.endsAt)
    && Date.parse(block.endAt) > Date.parse(window.startsAt);
}

function byStart(left: BusyBlock, right: BusyBlock): number {
  const delta = Date.parse(left.startAt) - Date.parse(right.startAt);
  if (delta !== 0) return delta;
  // A stable tiebreak, so two reads of an unchanged account are the same list.
  return left.blockId < right.blockId ? -1 : left.blockId > right.blockId ? 1 : 0;
}

/**
 * Every block this account holds, whatever its source.
 *
 * One list and a filter in memory rather than a ranged query, deliberately.
 * Firestore indexes a single field inside one collection automatically and a
 * *pair* only with a composite index, so "this source, and overlapping this
 * window" would be a second piece of deployment configuration to keep in step
 * with the code. The volume this saves nothing on, and that is now a property
 * rather than a hope: `replaceBusyBlocks` leaves a source holding exactly what
 * it last sent, so a source's total is bounded by `BUSY_BLOCK_UPLOAD_LIMIT` and
 * a person has one or two sources. It was *not* bounded when the delete half
 * worked on window overlap — see the header.
 */
async function allBlocks(uid: string, deps: BusyBlockDeps): Promise<BusyBlock[]> {
  const rows = await storageOf(deps).list<BusyBlock>(userCol(uid, BUSY_BLOCKS));
  return rows.map((row) => row.data);
}

function validChoice(value: CalendarChoiceSnapshot | null): CalendarChoiceSnapshot | null {
  return value?.v === 1
    && Number.isSafeInteger(value.generation)
    && value.generation >= 1
    && (value.state === 'active' || value.state === 'purging')
    ? value
    : null;
}

function visibleDeviceSource(
  source: CalendarSource | undefined,
  choice: CalendarChoiceSnapshot | null,
  registration: DeviceRegistrationSnapshot | undefined,
): boolean {
  if (!choice) return source?.status !== 'uploading' && source?.status !== 'retiring';
  if (choice.state === 'purging' || !source || registration?.state !== 'active') return false;
  if (source.status === 'uploading' || source.status === 'retiring') return false;
  return source.choiceGeneration === choice.generation;
}

/**
 * Which kinds of busy time the account's switches let count right now (owner
 * decision 2026-12-08, QA v3 V3-F17-02 / V3-F19-04): the phone calendar's
 * switch for the phone and Google, the links' own switch for the feeds. A
 * switch off stops its rows counting at once, whatever is still stored; the
 * times written by hand in the app and the weekly blocks are not a calendar
 * and always count.
 */
export function busyKindCounts(
  trust: { readonly calendarConsent?: unknown; readonly icsConsent?: unknown } | null | undefined,
): (kind: BusySourceKind) => boolean {
  const phone = trust?.calendarConsent === true;
  const links = icsConsentOf(trust);
  return (kind) => (kind === 'device' || kind === 'google' ? phone : kind === 'ics' ? links : true);
}

/** `busyKindCounts` for an account, from its user document. */
export async function readBusyKindCounts(reader: StorageReader, uid: string): Promise<(kind: BusySourceKind) => boolean> {
  const user = await reader.get<{ trust?: { calendarConsent?: unknown; icsConsent?: unknown } }>(userDoc(uid));
  return busyKindCounts(user?.trust ?? null);
}

/**
 * The canonical planning snapshot. Display readers intentionally keep using
 * `listBusyBlocks`; this reader removes only device rows that M5a has not made
 * visible yet (or has revoked), while preserving old rows during a settled
 * source's conservative refresh/clear — and every row whose switch is off
 * (`busyKindCounts`).
 */
export async function readPlanningBusyState(
  uid: string,
  window: TimeInterval | null,
  deps: BusyBlockDeps = {},
): Promise<PlanningBusyState> {
  const storage = storageOf(deps);
  const [blocks, sourceRows, rawChoice, registrationRows, counts] = await Promise.all([
    allBlocks(uid, deps),
    storage.list<CalendarSource>(userCol(uid, CALENDAR_SOURCES), { where: [['kind', '==', 'device']] }),
    storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid)),
    storage.list<DeviceRegistrationSnapshot>(userCol(uid, REGISTERED_DEVICE_SOURCES), { limit: 21 }),
    deps.kindCounts ?? readBusyKindCounts(storage, uid),
  ]);
  const choice = validChoice(rawChoice);
  const sources = sourceRows.map((row) => row.data);
  const sourceById = new Map(sources.map((source) => [source.sourceId, source] as const));
  const registrations = registrationRows.map((row) => row.data);
  const registrationBySource = new Map(registrations.map((row) => [row.sourceId, row] as const));
  return {
    blocks: blocks.filter((block) => (window === null || overlaps(block, window))
      && counts(block.sourceKind)
      && (block.sourceKind !== 'device'
        || visibleDeviceSource(sourceById.get(block.sourceId), choice, registrationBySource.get(block.sourceId)))),
    sources,
    choice,
    registrations,
  };
}

/**
 * The stored blocks carrying these ids, grouped by id (#605).
 *
 * The replan tick uses it to resolve what a calendar change now describes. It
 * reads the whole account, not a window, on purpose: a block announced by a
 * change may sit outside today's horizon, and the impact evaluator must see its
 * interval to judge it outside the horizon rather than as a block that vanished.
 * The cost is `allBlocks`'s, which is bounded for the reason given there.
 *
 * A block's id hashes its start (`busyBlockId`), so a meeting that moves is a
 * new id, not the old one relocated. Under the old id it reads as absent, which
 * is the same as deleted: the block was removed, or never reached this account.
 */
export async function readBusyBlocksById(
  uid: string,
  blockIds: readonly string[],
  deps: BusyBlockDeps = {},
): Promise<ReadonlyMap<string, readonly BusyBlock[]>> {
  const wanted = new Set(blockIds);
  const found = new Map<string, BusyBlock[]>();
  if (wanted.size === 0) return found;
  for (const block of (await readPlanningBusyState(uid, null, deps)).blocks) {
    if (!wanted.has(block.blockId)) continue;
    const list = found.get(block.blockId);
    if (list) list.push(block);
    else found.set(block.blockId, [block]);
  }
  return found;
}

/**
 * Every source id that holds a block, whether or not its source record was
 * written: an upload whose first chunk landed and whose metadata commit was
 * refused leaves blocks with no record (review 2 of B8). The disconnect uses
 * it so those are deleted too.
 */
export async function listBusyBlockSourceIds(uid: string, deps: BusyBlockDeps = {}): Promise<string[]> {
  return Array.from(new Set((await allBlocks(uid, deps)).map((block) => block.sourceId))).sort();
}

export async function listBusyBlocks(
  uid: string,
  window: TimeInterval,
  deps: BusyBlockDeps = {},
): Promise<BusyBlock[]> {
  const rows = await allBlocks(uid, deps);
  return rows.filter((block) => overlaps(block, window)).sort(byStart);
}

/** Every block one source holds, whatever its dates, in start order. */
export async function listBusyBlocksOfSource(
  uid: string,
  sourceId: string,
  deps: BusyBlockDeps = {},
): Promise<BusyBlock[]> {
  return (await allBlocks(uid, deps)).filter((block) => block.sourceId === sourceId).sort(byStart);
}

/** The next orphan device source for the enrollment purge, without leaking collection ownership. */
export async function firstDeviceBusySourceId(
  uid: string,
  deps: BusyBlockDeps = {},
): Promise<string | null> {
  const rows = await storageOf(deps).list<BusyBlock>(userCol(uid, BUSY_BLOCKS), {
    where: [['sourceKind', '==', 'device']],
    limit: 1,
  });
  return rows[0]?.data.sourceId ?? null;
}

/** Distinct source ids represented by rows, including crash-orphaned sources. */
export async function listBusySourceIdsByKind(
  uid: string,
  kind: BusySourceKind,
  deps: BusyBlockDeps = {},
): Promise<string[]> {
  return Array.from(new Set((await allBlocks(uid, deps))
    .filter((block) => block.sourceKind === kind)
    .map((block) => block.sourceId))).sort();
}

export async function readCalendarSource(
  uid: string,
  sourceId: string,
  deps: BusyBlockDeps = {},
): Promise<CalendarSource | null> {
  return storageOf(deps).get<CalendarSource>(sourcePath(uid, sourceId));
}

export async function listCalendarSources(uid: string, deps: BusyBlockDeps = {}): Promise<CalendarSource[]> {
  const rows = await storageOf(deps).list<CalendarSource>(userCol(uid, CALENDAR_SOURCES));
  return rows.map((row) => row.data).sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
}

/* ── Announcing a change to the replan tick (#611) ───────────────── */

/**
 * The prefix of every change id this module writes, so a reader can tell a
 * calendar sync's row from a watcher's (`watcher:`) without reading its body.
 */
export const BUSY_CHANGE_ID_PREFIX = 'calendar:';

/**
 * What the planner reads of one block: its interval when it blocks, and
 * nothing when it does not.
 *
 * `toFixedEvents` is the rule, so this cannot disagree with the solver: an
 * all-day entry is nothing here, exactly as it is nothing to the planner, and
 * an absent block is nothing too. Two states with the same facts are the same
 * planner input, whatever else differs between them, and they announce nothing.
 */
function plannerFactsOf(block: BusyBlock | null): TimeInterval | null {
  if (block === null) return null;
  const [event] = toFixedEvents([block]);
  return event ? { startsAt: event.interval.startsAt, endsAt: event.interval.endsAt } : null;
}

/** A digest of what the planner reads, as `replanContracts` asks of every producer. */
function plannerFactsDigest(facts: TimeInterval | null): string {
  const normalized = facts === null ? null : [facts.startsAt, facts.endsAt];
  return createHash('sha256').update(JSON.stringify(['busy-block-facts-v1', normalized])).digest('hex');
}

/** The rows of one sync share a sync id and an instant, and nothing else. */
interface SyncStamp {
  readonly syncId: string;
  readonly occurredAt: Instant;
}

function newSyncStamp(now: Date): SyncStamp {
  return { syncId: randomUUID(), occurredAt: now.toISOString() };
}

/**
 * The change row for one block's transition, or null when the planner reads
 * the same thing before and after.
 *
 * Content-free by construction: the entity is the block's own id (already a
 * digest), the digests hash two instants, `beforeInterval` is the same two
 * instants in the clear, and the change id and provenance are built from a
 * random sync id. No source id, title or other calendar value is
 * in it. The source id is deliberately not hashed into the change id either:
 * one sync is one source, so the sync id already keeps two rows apart.
 *
 * A moved meeting is two of these, because its id hashes its start: the old
 * id (`interval → null`, which frees capacity) and the new one (`null →
 * interval`). A block whose id is stable while its end moves is one row.
 */
function changeRowFor(
  uid: string,
  blockId: string,
  before: BusyBlock | null,
  after: BusyBlock | null,
  stamp: SyncStamp,
): PlanningStateChange | null {
  const was = plannerFactsOf(before);
  const now = plannerFactsOf(after);
  if (isDeepStrictEqual(was, now)) return null;
  const changeId = `${BUSY_CHANGE_ID_PREFIX}${docIdForKey(JSON.stringify([stamp.syncId, blockId]))}`;
  const row: PlanningStateChange = {
    schemaVersion: PLANNING_STATE_CHANGE_SCHEMA_VERSION,
    changeId,
    scopeId: uid,
    source: 'calendar',
    entityId: blockId,
    occurredAt: stamp.occurredAt,
    // `PLANNER_INPUT_CHANGE_FIELDS` names: busy time appearing or going is the
    // interval and whether it blocks; busy time moving is the interval alone.
    changedFields: was === null || now === null ? ['interval', 'blocking'] : ['interval'],
    beforeDigest: before === null ? null : plannerFactsDigest(was),
    afterDigest: plannerFactsDigest(now),
    provenanceRef: `calendar-sync:${stamp.syncId}`,
  };
  // Where the planner saw this block before, so a removal can be judged by the
  // day it was on: once the block is deleted nothing else remembers (#645
  // review). Two instants, the same the digest hashes. Omitted, not null, when
  // the planner saw nothing: the key is optional in the contract.
  return was === null ? row : { ...row, beforeInterval: { startsAt: was.startsAt, endsAt: was.endsAt } };
}

function changeRowPath(uid: string, changeId: string): string {
  return userSubDoc(uid, PLANNING_STATE_CHANGES, docIdForKey(changeId));
}

/** The one thing read off the account document here: whether it is being deleted. */
interface AccountLiveness {
  readonly trust?: { readonly deletedAt?: string | null } | null;
}

function accountIsLive(account: AccountLiveness | null): boolean {
  return account !== null && !account.trust?.deletedAt;
}

/** One block as a sync means to leave it: `next` is the document, or null to delete it. */
interface BlockTransition {
  readonly blockId: string;
  readonly next: BusyBlock | null;
}

/**
 * How many blocks one commit carries. Each costs at most two writes (the block
 * and its change row) and Firestore allows 500 per commit.
 */
const TRANSITIONS_PER_COMMIT = 200;
export const REPLACEMENT_LEASE_MS = 120_000;
let replacementTestHook: ((context: { readonly uid: string; readonly sourceId: string }) => Promise<void>) | null = null;

/** Test-only pause after replacement-fence acquisition and before snapshot reads. */
export function setBusyReplacementTestHookForTests(
  hook: ((context: { readonly uid: string; readonly sourceId: string }) => Promise<void>) | null,
): void {
  replacementTestHook = hook;
}

async function replacementIsRequired(uid: string, storage: StorageAdapter): Promise<boolean> {
  if (await storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid))) return true;
  const resolved = await resolveM5aCapabilities({ storage });
  return resolved.calendarChoice || resolved.emailSources;
}

async function acquireReplacementFence(
  storage: StorageAdapter,
  uid: string,
  sourceId: string,
  kind: BusySourceKind,
  now: Date,
  callerGuard: ((tx: StorageTransaction) => Promise<void>) | undefined,
  initialDeviceChoice: CalendarChoiceSnapshot | null,
  force = false,
): Promise<{ readonly owner: string; readonly version: number; readonly generation: number } | null> {
  if (!force && !(await replacementIsRequired(uid, storage))) return null;
  const owner = randomUUID();
  return storage.runTransaction(async (tx) => {
    const [prior, source, currentChoice] = await Promise.all([
      tx.get<BusySourceReplacementFence>(sourceFencePath(uid, sourceId)),
      tx.get<CalendarSource>(sourcePath(uid, sourceId)),
      kind === 'device' ? tx.get<CalendarChoiceSnapshot>(calendarChoicePath(uid)) : Promise.resolve(null),
    ]);
    if (callerGuard) await callerGuard(tx);
    if (kind === 'device') {
      const current = validChoice(currentChoice);
      if ((initialDeviceChoice === null && current !== null)
        || (initialDeviceChoice !== null
          && (current?.state !== 'active' || current.generation !== initialDeviceChoice.generation))) {
        throw new BusyUploadError(current?.state === 'purging' ? 'calendar_choice_purging' : 'calendar_choice_required');
      }
    }
    const replacement = {
      owner,
      version: (prior?.replace?.version ?? 0) + 1,
      leaseUntil: new Date(now.getTime() + REPLACEMENT_LEASE_MS).toISOString(),
    };
    tx.set<BusySourceReplacementFence>(sourceFencePath(uid, sourceId), {
      ...(prior ?? { generation: 0 }),
      generation: prior?.generation ?? 0,
      replace: replacement,
    });
    if (source) tx.set<CalendarSource>(sourcePath(uid, sourceId), { ...source, coverageStatus: 'refreshing' });
    return { owner, version: replacement.version, generation: prior?.generation ?? 0 };
  });
}

async function guardReplacement(
  tx: StorageTransaction,
  uid: string,
  sourceId: string,
  kind: BusySourceKind,
  replacement: { readonly owner: string; readonly version: number; readonly generation: number } | null,
  callerGuard: ((tx: StorageTransaction) => Promise<void>) | undefined,
  initialDeviceChoice: CalendarChoiceSnapshot | null,
): Promise<void> {
  const [fence, currentChoice] = await Promise.all([
    replacement ? tx.get<BusySourceReplacementFence>(sourceFencePath(uid, sourceId)) : Promise.resolve(null),
    kind === 'device' ? tx.get<CalendarChoiceSnapshot>(calendarChoicePath(uid)) : Promise.resolve(null),
  ]);
  if (replacement && (fence?.replace?.owner !== replacement.owner
    || fence.replace.version !== replacement.version
    || fence.generation !== replacement.generation)) {
    throw new BusyUploadError('busy_source_replaced');
  }
  if (kind === 'device') {
    const current = validChoice(currentChoice);
    if ((initialDeviceChoice === null && current !== null)
      || (initialDeviceChoice !== null
        && (current?.state !== 'active' || current.generation !== initialDeviceChoice.generation))) {
      throw new BusyUploadError(current?.state === 'purging' ? 'calendar_choice_purging' : 'calendar_choice_required');
    }
  }
  if (callerGuard) await callerGuard(tx);
}

/**
 * The only place a busy block is written or deleted, and it writes the block's
 * change row in the same commit (#611).
 *
 * ── Why one commit per block, and not one per sync ─────────────────
 *
 * The replan tick resolves a row by reading its block (`resolveChangedEntity
 * Facts`), so a row must never be visible before its block is in the state the
 * row announces. A new meeting whose row landed first would read as deleted,
 * be judged `PLAN_STALE` and be drained, and the meeting would never be
 * replanned. Writing a block and its row together makes that impossible for
 * every row, at every instant, without making a whole sync one transaction —
 * which a thousand blocks would not fit.
 *
 * It also makes a crash harmless. Whatever committed carries its rows; whatever
 * did not is still different from what the stored source holds, so the next
 * sync of that source finds it in its diff and announces it then. There is no
 * window in which a block changed and its row was lost.
 *
 * Each block is re-read inside the commit, and the row is decided against
 * *that*: a block another sync already put in this state writes nothing, and a
 * row's before-state is the stored one, not the one this sync listed earlier.
 *
 * ── No row for an account that is going ────────────────────────────
 *
 * The account document is read in the same commit, and an account that is
 * gone or marked deleted gets no row. A row would be a document written into a
 * tree that account deletion has removed or is about to — the ICS refresh that
 * outlives a deletion undoes its busy blocks, and a row it left behind would be
 * the one thing that came back — and there is no plan left to replan. An
 * account with no document loses nothing either: the tick finds accounts by
 * listing `users`, so a row under a missing document could never be read.
 */
async function commitTransitions(
  storage: StorageAdapter,
  uid: string,
  sourceId: string,
  transitions: readonly BlockTransition[],
  stamp: SyncStamp,
  guard?: (tx: StorageTransaction) => Promise<void>,
): Promise<number> {
  let announced = 0;
  for (let start = 0; start < transitions.length; start += TRANSITIONS_PER_COMMIT) {
    const chunk = transitions.slice(start, start + TRANSITIONS_PER_COMMIT);
    announced += await storage.runTransaction(async (tx) => {
      const [account, stored] = await Promise.all([
        tx.get<AccountLiveness>(userDoc(uid)),
        Promise.all(chunk.map((transition) => tx.get<BusyBlock>(blockPath(uid, sourceId, transition.blockId)))),
      ]);
      if (guard) await guard(tx);
      const announces = accountIsLive(account);
      let rows = 0;
      chunk.forEach((transition, index) => {
        const before = stored[index] ?? null;
        if (isDeepStrictEqual(before, transition.next)) return;
        const path = blockPath(uid, sourceId, transition.blockId);
        if (transition.next === null) tx.delete(path);
        else tx.set<BusyBlock>(path, transition.next);
        const row = announces ? changeRowFor(uid, transition.blockId, before, transition.next, stamp) : null;
        if (row !== null) {
          tx.set<PlanningStateChange>(changeRowPath(uid, row.changeId), row);
          rows += 1;
        }
      });
      return rows;
    });
  }
  return announced;
}

/**
 * Acquires the ordinary busy-source replacement lease for a saved target.
 * The returned cursor is stored with that target by the caller; every later
 * chunk is fenced by the same owner/version/generation tuple.
 */
export async function startResumableBusyReplacement(
  uid: string,
  sourceId: string,
  deps: BusyBlockDeps & { now?: Date } = {},
): Promise<ResumableBusyReplacement> {
  const storage = storageOf(deps);
  const now = deps.now ?? new Date();
  const kind = sourceKindOf(sourceId);
  const initialDeviceChoice = kind === 'device'
    ? validChoice(await storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid))) : null;
  const replacement = await acquireReplacementFence(
    storage, uid, sourceId, kind, now, deps.transactionGuard, initialDeviceChoice, true,
  );
  if (!replacement) throw new BusyUploadError('busy_source_fence_required');
  return { ...replacement, phase: 'add', addCursor: 0, syncId: randomUUID() };
}

export interface ResumableBusyReplacementResult {
  readonly state: ResumableBusyReplacement;
  readonly complete: boolean;
  readonly transitions: number;
}

/**
 * Applies at most one 200-transition chunk. Additions always finish before any
 * removal, so an interrupted replacement remains conservatively over-busy.
 */
export async function applyResumableBusyReplacementChunk(
  uid: string,
  sourceId: string,
  blocks: readonly BusyBlock[],
  state: ResumableBusyReplacement,
  deps: BusyBlockDeps = {},
): Promise<ResumableBusyReplacementResult> {
  const storage = storageOf(deps);
  const kind = sourceKindOf(sourceId);
  const initialDeviceChoice = kind === 'device'
    ? validChoice(await storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid))) : null;
  const replacement = { owner: state.owner, version: state.version, generation: state.generation };
  const guard = (tx: StorageTransaction) =>
    guardReplacement(tx, uid, sourceId, kind, replacement, deps.transactionGuard, initialDeviceChoice);
  const normalized = blocks.map(block => ({
    blockId: block.blockId, sourceId, sourceKind: kind,
    startAt: block.startAt, endAt: block.endAt, allDay: block.allDay,
  } satisfies BusyBlock));
  let current = state;
  if (current.phase === 'add' && current.addCursor < normalized.length) {
    const chunk = normalized.slice(current.addCursor, current.addCursor + TRANSITIONS_PER_COMMIT)
      .map(next => ({ blockId: next.blockId, next }));
    await commitTransitions(storage, uid, sourceId, chunk,
      { syncId: current.syncId, occurredAt: new Date().toISOString() }, guard);
    const addCursor = current.addCursor + chunk.length;
    current = { ...current, addCursor,
      phase: addCursor >= normalized.length ? 'remove' : 'add' };
    if (current.phase === 'remove') {
      const wanted = new Set(normalized.map(block => block.blockId));
      const hasStale = (await allBlocks(uid, deps)).some(block => block.sourceId === sourceId && !wanted.has(block.blockId));
      if (!hasStale) return { state: current, complete: true, transitions: chunk.length };
    }
    return { state: current, complete: false, transitions: chunk.length };
  }
  if (current.phase === 'add') current = { ...current, phase: 'remove' };
  const wanted = new Set(normalized.map(block => block.blockId));
  const stale = (await allBlocks(uid, deps)).filter(block => block.sourceId === sourceId && !wanted.has(block.blockId));
  const chunk = stale.slice(0, TRANSITIONS_PER_COMMIT).map(block => ({ blockId: block.blockId, next: null }));
  if (chunk.length > 0) {
    await commitTransitions(storage, uid, sourceId, chunk,
      { syncId: current.syncId, occurredAt: new Date().toISOString() }, guard);
  } else {
    await storage.runTransaction(guard);
  }
  return { state: current, complete: stale.length <= TRANSITIONS_PER_COMMIT, transitions: chunk.length };
}

/** Runs a final metadata mutation under the exact resumable replacement lease. */
export async function finalizeResumableBusyReplacement(
  uid: string,
  sourceId: string,
  state: ResumableBusyReplacement,
  mutate: (tx: StorageTransaction, source: CalendarSource | null, fence: BusySourceReplacementFence) => void | Promise<void>,
  deps: BusyBlockDeps = {},
): Promise<void> {
  const storage = storageOf(deps);
  const kind = sourceKindOf(sourceId);
  const initialDeviceChoice = kind === 'device'
    ? validChoice(await storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid))) : null;
  const replacement = { owner: state.owner, version: state.version, generation: state.generation };
  await storage.runTransaction(async tx => {
    await guardReplacement(tx, uid, sourceId, kind, replacement, deps.transactionGuard, initialDeviceChoice);
    const [source, fence] = await Promise.all([
      tx.get<CalendarSource>(sourcePath(uid, sourceId)),
      tx.get<BusySourceReplacementFence>(sourceFencePath(uid, sourceId)),
    ]);
    if (!fence) throw new BusyUploadError('busy_source_replaced');
    await mutate(tx, source, fence);
  });
}

/* ── Writing a source ────────────────────────────────────────────── */

export interface ReplaceBusyBlocksDeps extends BusyBlockDeps {
  /** `ios` or `android` for a phone; null for a source that is not one. */
  platform?: string | null;
  now?: Date;
  /** Additional server-owned metadata written with the final source commit. */
  sourceMetadata?: (fence: { readonly owner: string; readonly version: number; readonly generation: number } | null) => Partial<CalendarSource>;
  /** Owner-checked lifecycle completion that shares the final metadata commit. */
  finalizeSource?: (
    tx: StorageTransaction,
    current: CalendarSource | null,
    next: CalendarSource,
  ) => Promise<Partial<CalendarSource>>;
}

/**
 * What this source holds now, in full.
 *
 * Every row of this source that is not in `blocks` is deleted, whatever its
 * dates, and every block in `blocks` is written. Not "every row overlapping the
 * window": the device's window moves a day every night, and a row it left
 * behind was outside every later window and survived for ever. The header has
 * the numbers.
 *
 * `window` is still validated and still recorded — a block must overlap it, and
 * it is what the Trust Center shows as the span this source covers — but it is
 * no longer what decides a deletion.
 *
 * ── What changed, and only that (#611) ─────────────────────────────
 *
 * The new set is compared with what the source holds. A block that is already
 * stored exactly as sent is not written again and announces nothing, so a
 * re-sync of an unchanged calendar costs the source document and no rows. A
 * block that is new, moved or changed is written, and removed blocks are
 * deleted, each with its `PlanningStateChange` row in the same commit
 * (`commitTransitions`). Rows are written only for what the planner reads
 * (`plannerFactsOf`): adding an all-day entry changes no plan and writes none.
 *
 * ── Never less busy than either end, mid-sync ─────────────────────
 *
 * Additions and changes commit before removals. A replan tick that runs while
 * a sync is in flight therefore reads a source that holds every block the old
 * state held or the new state holds, never fewer: a moved meeting sits at both
 * of its times for a moment, and never at neither. What the tick reads is at
 * worst busier than the truth, and every row it can see names a block already
 * in its final state. Removals' rows arrive after, and free the time then.
 *
 * Not one transaction for the whole source, and that is safe for a stated
 * reason: the only rows this touches are the ones whose document path hashes
 * *this* source, so two devices cannot reach each other's documents even by
 * presenting the same block id; and a crash halfway leaves a source that the
 * next sync — fifteen minutes away at most on a phone — restates in full,
 * announcing whatever this one did not get to.
 */
export async function replaceBusyBlocks(
  uid: string,
  sourceId: string,
  window: TimeInterval,
  blocks: readonly BusyBlock[],
  deps: ReplaceBusyBlocksDeps = {},
): Promise<{ written: number; removed: number }> {
  const storage = storageOf(deps);
  const kind = sourceKindOf(sourceId);
  const now = deps.now ?? new Date();
  const initialDeviceChoice = kind === 'device'
    ? validChoice(await storage.get<CalendarChoiceSnapshot>(calendarChoicePath(uid)))
    : null;
  const replacement = await acquireReplacementFence(
    storage, uid, sourceId, kind, now, deps.transactionGuard, initialDeviceChoice,
  );
  if (replacement && replacementTestHook) await replacementTestHook({ uid, sourceId });
  const transactionGuard = async (tx: StorageTransaction): Promise<void> => {
    await guardReplacement(tx, uid, sourceId, kind, replacement, deps.transactionGuard, initialDeviceChoice);
  };

  // Rebuilt field by field rather than spread: this is the last place a key
  // the client smuggled past `parseBusyUpload` could reach durable storage,
  // and "only these six" is a property of this literal rather than of every
  // caller's discipline.
  const next = new Map<string, BusyBlock>();
  for (const block of blocks) {
    next.set(block.blockId, {
      blockId: block.blockId,
      sourceId,
      sourceKind: kind,
      startAt: block.startAt,
      endAt: block.endAt,
      allDay: block.allDay,
    });
  }

  const held = (await allBlocks(uid, deps)).filter((block) => block.sourceId === sourceId);
  const heldById = new Map(held.map((block) => [block.blockId, block] as const));
  const stale = held.filter((block) => !next.has(block.blockId));
  const transitions: BlockTransition[] = [
    ...Array.from(next.values())
      .filter((block) => !isDeepStrictEqual(heldById.get(block.blockId) ?? null, block))
      .map((block) => ({ blockId: block.blockId, next: block })),
    ...stale.map((block) => ({ blockId: block.blockId, next: null })),
  ];
  await commitTransitions(storage, uid, sourceId, transitions, newSyncStamp(now), transactionGuard);

  const source: CalendarSource = {
    sourceId,
    kind,
    platform: deps.platform ?? null,
    lastSyncedAt: now.toISOString(),
    windowStart: window.startsAt,
    windowEnd: window.endsAt,
  };
  await storage.runTransaction(async (tx) => {
    const current = await tx.get<CalendarSource>(sourcePath(uid, sourceId));
    await transactionGuard(tx);
    const finalized = deps.finalizeSource ? await deps.finalizeSource(tx, current, source) : {};
    const lifecycleIsFinishedSeparately = current?.kind === 'device' && current.status !== undefined;
    // A certificate belongs only to the exact full Google snapshot that wrote
    // it. A legacy/partial writer must not carry it onto different metadata.
    const currentMetadata = current && kind === 'google'
      ? (({ m5Certificate: _certificate, ...rest }) => rest)(current)
      : (current ?? {});
    tx.set<CalendarSource>(sourcePath(uid, sourceId), {
      ...currentMetadata,
      ...source,
      ...(lifecycleIsFinishedSeparately
        ? (current?.coverageStatus ? { coverageStatus: current.coverageStatus } : {})
        : (replacement || current?.coverageStatus ? { coverageStatus: 'settled' as const } : {})),
      ...(deps.sourceMetadata?.(replacement) ?? {}),
      ...finalized,
    });
  });

  return { written: blocks.length, removed: stale.length };
}

/**
 * Disconnect: the source's record and every block it ever wrote.
 *
 * Not window-scoped. "Disconnect and delete" is the answer to "take it back
 * off your servers", and a deletion that left the blocks outside the last
 * synced window behind would be an answer that was not true.
 *
 * Every timed block it removes is announced like any other removal (#611): the
 * time is free now, and a pending plan offer that was built around it has to
 * be judged again rather than wait for the day to end.
 */
export async function deleteBusySource(
  uid: string,
  sourceId: string,
  deps: BusyBlockDeps & { now?: Date } = {},
): Promise<{ deleted: number }> {
  const storage = storageOf(deps);
  const mine = (await allBlocks(uid, deps)).filter((block) => block.sourceId === sourceId);
  await commitTransitions(
    storage,
    uid,
    sourceId,
    mine.map((block) => ({ blockId: block.blockId, next: null })),
    newSyncStamp(deps.now ?? new Date()),
    deps.transactionGuard,
  );
  if (deps.transactionGuard) {
    await storage.runTransaction(async (tx) => {
      await deps.transactionGuard!(tx);
      tx.delete(sourcePath(uid, sourceId));
    });
  } else {
    await storage.delete(sourcePath(uid, sourceId));
  }
  return { deleted: mine.length };
}

/* ── Into the planner ────────────────────────────────────────────── */

/**
 * Busy blocks as the planner's fixed events. All-day entries are left out.
 *
 * #186's decision: a birthday, a public holiday or a multi-day trip is still a
 * day somebody works in, and a planner that treated one as twenty-four hours of
 * unavailable time would answer "nothing fits" for a week in December. They are
 * still returned by `listBusyBlocks`, so the conflict hint can mention one.
 *
 * This took an `includeAllDay` option until review of #418 pointed out that
 * nothing ever passed `true` — the one production caller hard-coded `false` and
 * the chip reads `conflicts.ts` on the phone instead. An option with no caller
 * looks like a decision somebody can revisit and is really dead code, so the
 * rule is unconditional and the day #187 or #188 needs the other answer, it
 * adds a caller along with the parameter.
 */
export function toFixedEvents(blocks: readonly BusyBlock[]): FixedEvent[] {
  return blocks
    .filter((block) => !block.allDay)
    .map((block) => ({
      eventId: block.blockId,
      interval: { startsAt: block.startAt, endsAt: block.endAt },
      // Busy is busy: nothing else may be placed inside it. The user did not
      // tell us it was movable, and the planner is not entitled to assume it.
      sourceCommitmentId: null,
      blocking: true,
    }));
}

/**
 * The daily plan's reader (UC-3.10a, #194 step 6).
 *
 * #194 left `BusyBlockReader` as a seam defaulting to `NO_BUSY_BLOCKS` and said
 * in its own test file that "what this cannot prove is that a real calendar
 * reaches this function at all". This is that function. Its shape is #194's
 * three-field projection rather than `BusyBlock`, which is why the all-day rule
 * is applied *here*: by the time a block reaches the daily plan's mapping it is
 * a blocking interval, and there is nothing left in it to decide against.
 */
export async function readBusyBlocksForPlanning(
  uid: string,
  window: { readonly startsAt: Instant; readonly endsAt: Instant },
  deps: BusyBlockDeps = {},
): Promise<readonly { readonly blockId: string; readonly startsAt: Instant; readonly endsAt: Instant }[]> {
  const blocks = [...(await readPlanningBusyState(uid, window, deps)).blocks].sort(byStart);
  return toFixedEvents(blocks).map((event) => ({
    blockId: event.eventId,
    startsAt: event.interval.startsAt,
    endsAt: event.interval.endsAt,
  }));
}
