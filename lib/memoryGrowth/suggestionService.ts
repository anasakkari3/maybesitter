/**
 * Suggestions on read, and what Keep and "Not right" do (UC-3.16, #202).
 *
 * ── Nothing persists without the user's say-so ───────────────────
 *
 * `listMemorySuggestions` reads and writes nothing. A suggestion is recomputed
 * on every read from the event log and exists only in the response. It becomes
 * a memory record only through `decideMemorySuggestion` with `keep`, and that
 * call recomputes the suggestion itself rather than trusting what the phone
 * sends back: the body names a fingerprint and a language, and everything that
 * is stored — the sentence, the confidence, the evidence, the source — comes
 * from the rule run again on the server. A fingerprint the server would no
 * longer suggest is refused as stale, so an old screen cannot keep a claim the
 * data stopped supporting.
 *
 * ── Consent ──────────────────────────────────────────────────────
 *
 * Growth is personalization, and it is off unless the user has answered
 * "notice patterns in when you finish things" with a yes — which means the
 * versioned answer on the account *and* the personalization consent store
 * agreeing, as `personalizationGrowthAllowed` requires (UC-3.16, #202). Both
 * halves fail closed: never asked, unreadable, answered to older words, or
 * enabled by the frozen web control centre alone all read as off, and no other
 * consent implies this one. Listing, editing and deleting memory are not
 * gated — they are how a person sees and removes what is held, and those must
 * work whatever they have agreed to.
 *
 * The planner's use of a kept window is gated on the same consent, in
 * `keptFocusWindow`: withdrawing consent stops behaviour-derived memory from
 * shaping the next plan without deleting what the user chose to keep.
 *
 * ── Already answered ─────────────────────────────────────────────
 *
 * A suggestion is not offered if its fingerprint was dismissed, or if any
 * active record already carries it — kept as-is, or kept and then rewritten
 * in the user's own words. Either way the user has answered that claim.
 */
import type {
  MemoryLanguage,
  RuntimeMemoryRecord,
  RuntimeMemoryStore,
} from '../../src/contracts/v1/memoryContracts';
import { personalizationGrowthAllowed } from '../consents/personalizationConsentService';
import { putAway } from '../intelligence/outcomeLearning';
import type { PersonalizationConsentStore } from '../personalizationControls/consentStore';
import { createStorageRuntimeMemoryStore, MemoryWriteRefusedError, runtimeMemoryRecordPath, runtimeMemoryRecordRetrievable } from '../runtimeMemory/runtimeMemoryStore';
import { planSettingsOf, type PlanSettingsBearingUser } from '../services/dailyPlan/planSettings';
import { listPlanEvents } from '../services/dailyPlan/planStore';
import { listEventsOfTypeInRange } from '../services/mobile/eventLog';
import { memoryToDto, type MemoryDto } from '../services/mobile/memoryService';
import { normalizeTimezone } from '../services/mobile/time';
import { getStorage, requireUserId, userDoc, type StorageAdapter } from '../storage';
import type { StorageTransaction } from '../storage/storageAdapter';
import { isMemoryGrowthRuleId, readDismissedFingerprint, recordDismissal } from './dismissals';
import {
  R1_FOCUS_WINDOW,
  R1_LOOKBACK_DAYS,
  R2_DEFER_DEFAULT,
  R2_LOOKBACK_DAYS,
  R3_PLAN_TIME,
  parseFocusWindowFingerprint,
  suggestDeferDefault,
  suggestFocusWindow,
  suggestPlanTime,
  type CompletionObservation,
  type DeferDefaultSuggestion,
  type DeferObservation,
  type FocusWindowSuggestion,
  type LocalWindow,
  type PlanOpenObservation,
  type PlanTimeSuggestion,
} from './rules';
import {
  KEPT_SUGGESTION_LANGUAGES,
  keptDeferDefaultContent,
  keptFocusWindowContent,
  keptPlanTimeContent,
  type KeptSuggestionLanguage,
} from './templates';

/**
 * How many events of one rule's input type a read may take (#443).
 *
 * Each rule reads only the event type it counts — R1 `commitment_completed`,
 * R2 `commitment_postponed` — inside its own lookback, so this bounds that
 * type, not the whole log. Before #443 it bounded every event in the window,
 * and an account busy with anything else (drafts, edits, confirms) filled it
 * and silently lost every suggestion.
 *
 * What a read that fills the bound yields is unchanged, and deliberate (#427,
 * decision 5): no suggestion from that rule, rather than a skewed one. The
 * read is ordered oldest first, so a truncated read drops the *newest* of the
 * rule's inputs and would describe an old habit as a current one. Reading
 * newest first instead would keep the habit current but quietly shorten the
 * lookback, while the evidence the phone shows still says "in the last 28
 * days" over counts that are not that. Computing it exactly would mean paging
 * the whole window, which is the unbounded read this bound exists to prevent.
 * The bound now binds only at 2,000 completions (or defers) in 28 days — more
 * than 70 a day, every day — which is not an account whose habit this rule
 * can describe, so declining there costs no real user a suggestion.
 *
 * A filled bound silences only the rule whose input filled it: a flood of
 * defers does not hide a focus window, and R3 reads the plan ledger, not this
 * log, so neither bound touches it.
 */
export const GROWTH_EVENT_READ_LIMIT = 2_000;

const MS_PER_DAY = 86_400_000;

/** A suggestion from any growth rule. The kinds share the contract and differ in what they claim. */
export type RuleSuggestion = FocusWindowSuggestion | DeferDefaultSuggestion | PlanTimeSuggestion;

interface SuggestionEvidenceDto {
  matchingCount: number;
  totalCount: number;
  lookbackDays: number;
}

/** What the phone receives. The evidence ids stay on the server. */
export type MemorySuggestionDto =
  | {
    ruleId: typeof R1_FOCUS_WINDOW;
    fingerprint: string;
    window: LocalWindow;
    confidence: number;
    evidence: SuggestionEvidenceDto;
  }
  | {
    ruleId: typeof R2_DEFER_DEFAULT;
    fingerprint: string;
    deferMinutes: number;
    confidence: number;
    evidence: SuggestionEvidenceDto;
  }
  | {
    ruleId: typeof R3_PLAN_TIME;
    fingerprint: string;
    /** `HH:MM` on the user's own clock face, on the hour or half-hour. */
    planTime: string;
    confidence: number;
    evidence: SuggestionEvidenceDto;
  };

export interface MemoryGrowthOptions {
  storage?: StorageAdapter;
  memory?: RuntimeMemoryStore;
  consent?: PersonalizationConsentStore;
}

export class MemorySuggestionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemorySuggestionValidationError';
  }
}

export class UnknownMemoryRuleError extends Error {
  constructor() {
    super('unknown memory rule');
    this.name = 'UnknownMemoryRuleError';
  }
}

export class MemorySuggestionConsentError extends Error {
  constructor() {
    super('personalization consent is required for suggestions');
    this.name = 'MemorySuggestionConsentError';
  }
}

export class MemorySuggestionStaleError extends Error {
  constructor() {
    super('that suggestion is no longer offered');
    this.name = 'MemorySuggestionStaleError';
  }
}

function storageOf(options: MemoryGrowthOptions): StorageAdapter {
  return options.storage ?? getStorage();
}

function memoryOf(options: MemoryGrowthOptions): RuntimeMemoryStore {
  return options.memory ?? createStorageRuntimeMemoryStore(undefined, options.storage);
}

async function consentGranted(uid: string, options: MemoryGrowthOptions): Promise<boolean> {
  return personalizationGrowthAllowed(uid, {
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.consent ? { consent: options.consent } : {}),
  });
}

function toDto(suggestion: RuleSuggestion): MemorySuggestionDto {
  const evidence = {
    matchingCount: suggestion.matchingCount,
    totalCount: suggestion.totalCount,
    lookbackDays: suggestion.lookbackDays,
  };
  if (suggestion.ruleId === R2_DEFER_DEFAULT) {
    return {
      ruleId: suggestion.ruleId,
      fingerprint: suggestion.fingerprint,
      deferMinutes: suggestion.deferMinutes,
      confidence: suggestion.confidence,
      evidence,
    };
  }
  if (suggestion.ruleId === R3_PLAN_TIME) {
    return {
      ruleId: suggestion.ruleId,
      fingerprint: suggestion.fingerprint,
      planTime: suggestion.planTime,
      confidence: suggestion.confidence,
      evidence,
    };
  }
  return {
    ruleId: suggestion.ruleId,
    fingerprint: suggestion.fingerprint,
    window: { start: suggestion.window.start, end: suggestion.window.end },
    confidence: suggestion.confidence,
    evidence,
  };
}

/** Every suggestion the rules would make now, before consent and answers. */
async function computeRuleSuggestions(
  uid: string,
  now: string,
  storage: StorageAdapter,
): Promise<RuleSuggestion[]> {
  const user = await storage.get<PlanSettingsBearingUser>(userDoc(uid));
  const timezone = normalizeTimezone(user?.timezone);
  const nowMs = Date.parse(now);
  const since = (days: number) => new Date(nowMs - days * MS_PER_DAY).toISOString();
  // Only the types the rules count, each in its own lookback (#443). Anything
  // else in the log is neither read nor counted against the bound.
  const [completedEvents, postponedEvents] = await Promise.all([
    listEventsOfTypeInRange(uid, 'commitment_completed', since(R1_LOOKBACK_DAYS), now, GROWTH_EVENT_READ_LIMIT, storage),
    listEventsOfTypeInRange(uid, 'commitment_postponed', since(R2_LOOKBACK_DAYS), now, GROWTH_EVENT_READ_LIMIT, storage),
  ]);

  // A read that filled its bound may be missing the newest events of its
  // type, so its rule gets no input rather than a truncated one.
  const completions: CompletionObservation[] = [];
  if (completedEvents.length < GROWTH_EVENT_READ_LIMIT) {
    completedEvents.forEach((event) => {
      if (typeof event.aggregateId !== 'string' || event.aggregateId === '') return;
      completions.push({ id: event.id, at: event.at, commitmentId: event.aggregateId });
    });
  }
  const defers: DeferObservation[] = [];
  if (postponedEvents.length < GROWTH_EVENT_READ_LIMIT) {
    postponedEvents.forEach((event) => {
      const postponedUntil = event.payload?.postponedUntil;
      // Two weeks or more is put away (`outcomeLearning`), not a usual delay.
      if (typeof postponedUntil !== 'string' || putAway(event)) return;
      defers.push({ id: event.id, at: event.at, postponedUntil });
    });
  }

  // R3's input lives in the plan ledger, not the domain log: a plan is not an
  // aggregate the reducer owns, so #533's `plan_opened` is appended where
  // `plan_accepted` already is (planStore's header says why).
  const opens: PlanOpenObservation[] = [];
  for (const event of await listPlanEvents(uid, storage)) {
    if (event.type !== 'plan_opened') continue;
    opens.push({ id: event.id, at: event.at, planDate: event.date });
  }

  const suggestions: RuleSuggestion[] = [];
  const r1 = suggestFocusWindow(completions, timezone, now);
  if (r1) suggestions.push(r1);
  const r2 = suggestDeferDefault(defers, now);
  if (r2) suggestions.push(r2);
  const r3 = suggestPlanTime(opens, planSettingsOf(user, timezone).deliveryLocalTime, timezone, now);
  if (r3) suggestions.push(r3);
  return suggestions;
}

/** Suggestions still worth offering: consented, not dismissed, not already held. */
async function openSuggestions(
  uid: string,
  now: string,
  options: MemoryGrowthOptions,
): Promise<RuleSuggestion[]> {
  const storage = storageOf(options);
  const candidates = await computeRuleSuggestions(uid, now, storage);
  if (candidates.length === 0) return [];

  const held = new Set<string>();
  (await memoryOf(options).retrieve({ scopeId: uid, now })).forEach((record) => {
    if (record.provenance?.origin === 'behaviour_rule' && record.provenance.originRef) {
      held.add(record.provenance.originRef);
    }
  });

  const open: RuleSuggestion[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    if (held.has(candidate.fingerprint)) continue;
    if ((await readDismissedFingerprint(storage, uid, candidate.ruleId)) === candidate.fingerprint) continue;
    open.push(candidate);
  }
  return open;
}

/**
 * What MaybeSitter could suggest it noticed, right now. Writes nothing.
 *
 * Empty without personalization consent — checked first, so an account that
 * has not agreed does not even have its event log read for this.
 */
export async function listMemorySuggestions(
  uid: string,
  now: string,
  options: MemoryGrowthOptions = {},
): Promise<MemorySuggestionDto[]> {
  requireUserId(uid);
  if (!(await consentGranted(uid, options))) return [];
  return (await openSuggestions(uid, now, options)).map(toDto);
}

export interface MemorySuggestionDecisionInput {
  decision: unknown;
  fingerprint: unknown;
  language?: unknown;
}

export type MemorySuggestionDecision =
  | { decision: 'keep'; memory: MemoryDto }
  | { decision: 'dismiss' };

export async function decideMemorySuggestion(
  uid: string,
  ruleId: unknown,
  input: MemorySuggestionDecisionInput,
  now: string,
  options: MemoryGrowthOptions = {},
): Promise<MemorySuggestionDecision> {
  requireUserId(uid);
  if (!isMemoryGrowthRuleId(ruleId)) throw new UnknownMemoryRuleError();
  const decision = input.decision;
  if (decision !== 'keep' && decision !== 'dismiss') {
    throw new MemorySuggestionValidationError('decision must be keep or dismiss');
  }
  let language: KeptSuggestionLanguage | null = null;
  if (decision === 'keep') {
    if (typeof input.language !== 'string' || !(KEPT_SUGGESTION_LANGUAGES as readonly string[]).includes(input.language)) {
      throw new MemorySuggestionValidationError(`language must be one of ${KEPT_SUGGESTION_LANGUAGES.join(', ')}`);
    }
    language = input.language as KeptSuggestionLanguage;
  }
  if (!(await consentGranted(uid, options))) throw new MemorySuggestionConsentError();

  const current = (await openSuggestions(uid, now, options))
    .find((suggestion) => suggestion.ruleId === ruleId && suggestion.fingerprint === input.fingerprint);
  if (!current) throw new MemorySuggestionStaleError();

  if (decision === 'dismiss') {
    // Refused while a purge runs (M5B2A-R30-001): the suggestion is stale then.
    if (!(await recordDismissal(storageOf(options), uid, current.fingerprint, now))) throw new MemorySuggestionStaleError();
    return { decision: 'dismiss' };
  }
  // The fence as this keep began (M5B2A-R30-001, R31-001). Personalization
  // must be open — not purging, not mid-withdrawal — and the write below
  // happens only if it is still open at this same epoch, in its own
  // transaction, so neither a purge nor a withdrawal can slip in between.
  const fenceBefore = await fenceOf(storageOf(options), uid);
  if (fenceBefore.state === 'purging' || fenceBefore.state === 'withdrawing') throw new MemorySuggestionStaleError();
  const guard = {
    accepts: (user: unknown) => {
      const fence = (user as { personalizationPurge?: { state?: unknown; epoch?: unknown } } | null)?.personalizationPurge ?? {};
      return (fence.state === undefined || fence.state === 'active') && fence.epoch === fenceBefore.epoch;
    },
  };

  const store = memoryOf(options);
  const record = {
    scopeId: uid,
    kind: 'preference' as const,
    content: current.ruleId === R2_DEFER_DEFAULT
      ? keptDeferDefaultContent(current.deferMinutes, language!)
      : current.ruleId === R3_PLAN_TIME
        ? keptPlanTimeContent(current.planTime, language!)
        : keptFocusWindowContent(current.window, language!),
    language: language! as MemoryLanguage,
    source: 'deterministic_rule' as const,
    confidence: current.confidence,
    observedAt: now,
    evidenceIds: current.evidenceIds,
    exportPolicy: 'personal_never_export' as const,
    provenance: { origin: 'behaviour_rule' as const, originRef: current.fingerprint, confirmedByUserAt: now },
  };

  // One kept suggestion per rule. A new one the user keeps replaces the one
  // they kept before, as a supersession, so nothing ever has two to choose
  // from and the earlier claim stays in the chain a delete removes.
  const previous = (await activeRuleRecords(store, uid, now))
    .filter((existing) => existing.provenance?.originRef?.split(':')[0] === ruleId);
  let saved: RuntimeMemoryRecord;
  try {
    saved = previous.length > 0
      ? await store.supersede(previous[0]!.id, record, now, guard)
      : await store.put(record, now, guard);
  } catch (error) {
    if (error instanceof MemoryWriteRefusedError) throw new MemorySuggestionStaleError();
    throw error;
  }
  return { decision: 'keep', memory: memoryToDto(saved) };
}

async function fenceOf(storage: StorageAdapter, uid: string): Promise<{ state: unknown; epoch: unknown }> {
  const fence = ((await storage.get<{ personalizationPurge?: { state?: unknown; epoch?: unknown } }>(userDoc(uid)))
    ?.personalizationPurge) ?? {};
  return { state: fence.state, epoch: fence.epoch };
}

/** Active records a rule produced and the user kept unedited, newest first. */
async function activeRuleRecords(
  store: RuntimeMemoryStore,
  uid: string,
  now: string,
): Promise<RuntimeMemoryRecord[]> {
  return (await store.retrieve({ scopeId: uid, now }))
    .filter((record) => record.source === 'deterministic_rule' && record.provenance?.origin === 'behaviour_rule')
    .sort((left, right) => (
      Date.parse(right.createdAt) - Date.parse(left.createdAt)
      || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    ));
}

/**
 * The focus window the user kept from R1, for the daily plan — or null.
 *
 * Only an unedited, rule-produced record counts: once the user rewrites the
 * sentence it is theirs, and their words are not a window this code may parse.
 * Null without personalization consent, and null for a fingerprint this
 * version cannot read.
 */
export async function keptFocusWindow(
  uid: string,
  now: string,
  options: MemoryGrowthOptions = {},
): Promise<LocalWindow | null> {
  requireUserId(uid);
  if (!(await consentGranted(uid, options))) return null;
  const records = await activeRuleRecords(memoryOf(options), uid, now);
  for (let index = 0; index < records.length; index += 1) {
    const window = parseFocusWindowFingerprint(records[index]!.provenance?.originRef);
    if (window) return window;
  }
  return null;
}

/**
 * Whether the kept focus rule `id` still stands, inside the caller's
 * transaction, exactly as it was selected: active, fresh at `now`, still the
 * unedited rule, and still naming `window` (M5B2A-R24-003). An edit, a delete
 * or a replacement made after the selection makes this false.
 */
export async function keptFocusRecordStands(
  tx: StorageTransaction,
  uid: string,
  id: string,
  window: LocalWindow,
  now: string,
): Promise<boolean> {
  const record = await tx.get<unknown>(runtimeMemoryRecordPath(uid, id));
  if (!runtimeMemoryRecordRetrievable(record, uid, now)) return false;
  if (record.source !== 'deterministic_rule' || record.provenance?.origin !== 'behaviour_rule') return false;
  const named = parseFocusWindowFingerprint(record.provenance?.originRef);
  return named !== null && JSON.stringify(named) === JSON.stringify(window);
}

/** The kept focus rule and its identity, for provenance-aware plan reads. */
export async function keptFocusWindowRecord(
  uid: string,
  now: string,
  options: MemoryGrowthOptions = {},
): Promise<{ id: string; window: LocalWindow } | null> {
  requireUserId(uid);
  if (!(await consentGranted(uid, options))) return null;
  const records = await activeRuleRecords(memoryOf(options), uid, now);
  for (const record of records) {
    const window = parseFocusWindowFingerprint(record.provenance?.originRef);
    if (window) return { id: record.id, window };
  }
  return null;
}
