import type { DomainEvent } from '../../src/domain/stateMachine';
import { getStorage, EVENTS, INTELLIGENCE_OBSERVATIONS, userCol, type StorageAdapter } from '../storage';
import { loadDomainState } from '../services/mobile/participantState';
import { putObservations, retractOutcomeObservations, type StoredObservation } from './observationStore';
import { personalizationGrowthAllowed } from '../consents/personalizationConsentService';
import { intelligenceEnabled } from './gate';
import { COMMITMENT_OUTCOME_EVENT_TYPES, learnReadds } from './readd';
import { resolveMemoryLearning } from '../release/m5bCapabilities';

const OUTCOME_TYPES = new Set<string>(Object.values(COMMITMENT_OUTCOME_EVENT_TYPES));

/**
 * A postpone of two weeks or more is «وضع القديم جانبًا» after an absence, or
 * something put away on purpose: a whole list moved by one press says nothing
 * about the person's habits, so it is not learned as putting things off.
 */
const PUT_AWAY_MS = 13 * 24 * 60 * 60_000;
export function putAway(event: Pick<DomainEvent, 'type' | 'at' | 'payload'>): boolean {
  const until = event.payload?.postponedUntil;
  return event.type === 'commitment_postponed' && typeof until === 'string'
    && Date.parse(until) - Date.parse(event.at) >= PUT_AWAY_MS;
}

/**
 * Records only what an action proves: completed, postponed, dropped or
 * deleted (CA2.3: a deletion is remembered and learned, owner decision).
 * Postponing is not proof of failure, and an email is never proof of completion.
 *
 * One event is one observation, ever. The observation id hashes the evidence,
 * and the evidence carries the commitment's title, so renaming a commitment
 * after it was completed used to mint a second "Completed" for the same event
 * on the next scan. The event id is the stable key: an event already recorded
 * under it is skipped, whatever its commitment is called now.
 */
export async function learnFromCommitmentEvents(
  uid: string,
  storage: StorageAdapter = getStorage(),
): Promise<StoredObservation[]> {
  if (!(await personalizationGrowthAllowed(uid, { storage }))) return [];
  const rows = await storage.list<DomainEvent>(userCol(uid, EVENTS), { orderBy: { field: 'at', direction: 'desc' }, limit: 100 });
  const scanned = rows.map(row => row.data).filter(event => event.id && Number.isFinite(Date.parse(event.at)));
  const considered = scanned.filter(event => OUTCOME_TYPES.has(event.type) && !putAway(event));
  if (considered.length === 0) return [];
  // What is already recorded, read only as far back as the oldest outcome in
  // this scan: an outcome observation is stamped with its event's time, so
  // nothing older can be one of these. One field, so no composite index, and
  // the read stays the size of the scan window rather than of the account.
  const oldest = considered.reduce((min, event) => event.at < min ? event.at : min, considered[0]!.at);
  const [state, recorded] = await Promise.all([
    loadDomainState(storage, uid),
    storage.list<StoredObservation>(userCol(uid, INTELLIGENCE_OBSERVATIONS), { where: [['observedAt', '>=', oldest]] }),
  ]);
  const seen = new Set(recorded.filter(row => row.data.source === 'behavior').map(row => row.data.sourceRef));
  const cancelled = cancelledByReopen(scanned, seen);
  const outcomes = considered.filter(event => !cancelled.has(event.id));
  const retract = recorded.map(row => row.data)
    .filter(row => row.source === 'behavior' && row.kind === 'outcome' && row.review === 'confirmed' && cancelled.has(row.sourceRef))
    .map(row => row.id);
  if (retract.length > 0) await retractOutcomeObservations(uid, retract, new Date().toISOString(), storage);
  const learned: StoredObservation[] = [];
  for (const event of outcomes) {
    if (seen.has(event.id)) continue;
    const commitment = state.commitments[event.aggregateId];
    if (!commitment) continue;
    const verb = event.type === 'commitment_completed' ? 'Completed'
      : event.type === 'commitment_postponed' ? 'Postponed'
        : event.type === 'commitment_deleted' ? 'Deleted' : 'Dropped';
    const evidence = `${verb}: ${commitment.title}`.slice(0, 240);
    learned.push(...await putObservations(uid, 'behavior', event.id, event.at, [{
      kind: 'outcome', evidence, confidence: 1,
    }], storage));
  }
  return learned;
}

/**
 * The completions and drops a `commitment_reopened` took back (review of
 * #904): the one of its kind, on its commitment, at the instant it names
 * (`closedAt`). «استرجاع» on a done says the done did not happen; the loop must
 * not keep learning it, and done again is a new outcome of its own.
 */
function cancelledByReopen(events: readonly DomainEvent[], recorded: ReadonlySet<string>): Set<string> {
  // One reopen takes back one event, even if two share its instant; then the
  // one already recorded goes first, so a done again in that same instant is
  // still learned and the one taken back is the one that was.
  const reopened = new Map<string, number>();
  for (const event of events) {
    if (event.type !== 'commitment_reopened') continue;
    const from = event.payload?.from;
    const closedAt = event.payload?.closedAt;
    const type = from === 'completed' ? 'commitment_completed' : from === 'dropped' ? 'commitment_dropped' : null;
    if (!type || typeof closedAt !== 'string') continue;
    const key = `${event.aggregateId}\0${type}\0${closedAt}`;
    reopened.set(key, (reopened.get(key) ?? 0) + 1);
  }
  const cancelled = new Set<string>();
  const candidates = [...events].sort((a, b) => Number(recorded.has(b.id)) - Number(recorded.has(a.id)));
  for (const event of candidates) {
    const key = `${event.aggregateId}\0${event.type}\0${event.at}`;
    const left = reopened.get(key) ?? 0;
    if (left === 0) continue;
    reopened.set(key, left - 1);
    cancelled.add(event.id);
  }
  return cancelled;
}

/**
 * Outcome learning wired to what the person actually does (review of
 * 2026-10-03, priority 2): called after a commitment is completed, postponed
 * or dropped, and when the inbox is read — never only from generation, which
 * nobody reached in production. No model call; the loop's own gate and the
 * personalization consent (inside `learnFromCommitmentEvents`) decide, and a
 * failure here never fails the action that triggered it.
 */
export async function learnOutcomesWhenEnabled(
  uid: string,
  storage: StorageAdapter = getStorage(),
): Promise<StoredObservation[]> {
  if (!intelligenceEnabled()) return [];
  try {
    const learned = await learnFromCommitmentEvents(uid, storage);
    if (resolveMemoryLearning()) await learnReadds(uid, storage);
    return learned;
  }
  catch { return []; }
}

/**
 * The same, waited for at most `ms`: a person's tap or an inbox read is never
 * held hostage by the scan. What does not finish in time keeps running and is
 * caught up by the next read; it cannot fail, since the call above cannot.
 */
export async function learnOutcomesWithin(
  uid: string,
  ms = 1_000,
  storage: StorageAdapter = getStorage(),
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      learnOutcomesWhenEnabled(uid, storage),
      new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
