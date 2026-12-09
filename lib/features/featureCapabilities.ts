/**
 * What the app is told about the person's features
 * (`GET /api/mobile/capabilities/features`).
 *
 * Shares only what a screen needs: whether each feature is usable now, why
 * not, whether the person may switch it, and how much of this month's
 * allowance is used, as a percentage. Never cents, never prices, never the
 * entitlement projection: what the store charged is the store's to show.
 *
 * `mode` is passed through so the app can keep the whole «الميزات» section out
 * of sight while the gate is `off` — there is nothing to choose then, and a
 * switch that does nothing is worse than no switch.
 *
 * ── Only what this deployment can run ────────────────────────────
 *
 * A feature is listed only while the switch its routes answer to is on and not
 * killed (`featureAvailable`). Production keeps memory learning, memory
 * translation and search history off, and an "On" row whose route answers 404
 * is a promise the app cannot keep. Leaving the row out, rather than marking
 * it, also covers builds that already shipped: they draw what they are given.
 *
 * ── The first-month trial ────────────────────────────────────────
 *
 * This is one of the two places the trial starts (`firstMonthTrial.ts`); the
 * other is the gate's read on any add-on route (`featureLockedResponse`).
 * Once, for a sign-in with an email, and only while the gate is not `off` —
 * with the gate off nothing is locked, and a month that started then would run
 * out before anything needed it.
 *
 * `trial` (`{ active, endsAt, daysLeft }`, or `null` for an account that has
 * none) is in the body only for a build that says it can read it
 * (`X-MaybeSitter-Client-Features: trial`). Every installed build parses this
 * body strictly, and an unknown key would turn their whole «الميزات» screen
 * into an error.
 */
import { resolveMemoryLearning } from '../release/m5bCapabilities';
import { resolveMemoryTranslation, resolveSearchHistory } from '../release/m6Capabilities';
import { footballProviderConfigured } from '../football/footballWatchers';
import { readRuntimeControls, resolveModuleRuntime } from '../../src/contracts/v1/runtimeControls';
import { userDailyCapReached } from '../llm/usageGuard';
import { featureManifest, type FeatureId, type FeatureTier } from './catalog';
import { startFirstMonthTrial, trialStatus, type StoredTrial, type TrialStatus } from './firstMonthTrial';
import {
  gateMode,
  listFeatureDecisions,
  refuses,
  type FeatureDecisionReason,
  type EnvLike,
  type GateMode,
  type GateOptions,
} from './featureGate';

/**
 * Whether this deployment can run the feature at all, whoever asks: the same
 * switches its routes check before the add-on gate (read per call, so a kill
 * switch empties the row on the next request).
 *
 *   memory_learning     GET /memory/summary: resolveMemoryLearning + the memory module
 *   memory_translation  POST /memory/[id]/translation: resolveMemoryTranslation + the memory module
 *   search_history      POST /commitments/search: resolveSearchHistory
 *   football            nothing is ever fetched without the match-data key
 *   assistant, gmail_reading, meeting_prep, goal_plans: no deployment switch on
 *     the routes the app calls (Gmail scan, /meetings/prepare, /goals/[id]/execution/*).
 */
export function featureAvailable(id: FeatureId, env: EnvLike = process.env): boolean {
  const record = env as Record<string, string | undefined>;
  const memoryOn = () => resolveModuleRuntime('memory', readRuntimeControls(record)).mode === 'enabled';
  switch (id) {
    case 'memory_learning': return resolveMemoryLearning(record) && memoryOn();
    case 'memory_translation': return resolveMemoryTranslation(record) && memoryOn();
    case 'search_history': return resolveSearchHistory(record);
    case 'football': return footballProviderConfigured(record);
    case 'assistant':
    case 'gmail_reading':
    case 'meeting_prep':
    case 'goal_plans':
      return true;
  }
}

/**
 * The features whose model calls count against the person's daily limit
 * (`reserveCall` in `lib/llm/usageGuard.ts`). Gmail reading runs on its own
 * counters (email triage's daily actions, M5a's permits); football and search
 * history spend nothing.
 */
const DAILY_LIMITED: ReadonlySet<FeatureId> = new Set<FeatureId>([
  'assistant', 'meeting_prep', 'goal_plans', 'memory_learning', 'memory_translation',
]);

/**
 * Whether the person's daily model limit is reached. Unknown (storage could
 * not be read) is reported as not reached: the list then says what it said
 * before this check existed, and the call itself still meets the limit.
 */
async function dailyCapReached(uid: string, options: GateOptions): Promise<boolean> {
  try {
    return await userDailyCapReached(uid, { ...(options.now ? { now: options.now } : {}), ...(options.storage ? { storage: options.storage } : {}) });
  } catch {
    return false;
  }
}

/** A reason the gate does not decide: the daily model limit, which refuses in every gate mode. */
export type FeatureCapabilityReason = FeatureDecisionReason | 'daily_cap_reached';

export interface FeatureCapability {
  readonly id: FeatureId;
  readonly tier: FeatureTier;
  readonly enabled: boolean;
  readonly reason: FeatureCapabilityReason;
  readonly userCanDisable: boolean;
  /** This month's model allowance used, 0–100; `null` when the feature spends nothing or has no allowance. */
  readonly usedPercent: number | null;
}

export interface FeatureCapabilitiesBody {
  readonly success: true;
  readonly mode: GateMode;
  readonly features: readonly FeatureCapability[];
  /** Only for a build that reads it (`includeTrial`); `null` when the account has no trial. */
  readonly trial?: TrialStatus | null;
}

/** The client-features token a build sends when it can read `trial`. */
export const TRIAL_CLIENT_FEATURE = 'trial';

/** Whether the request's build reads `trial` (`X-MaybeSitter-Client-Features`). */
export function clientReadsTrial(request: Request): boolean {
  return (request.headers.get('X-MaybeSitter-Client-Features') ?? '')
    .split(',')
    .some(feature => feature.trim().toLowerCase() === TRIAL_CLIENT_FEATURE);
}

export interface FeatureCapabilitiesOptions extends GateOptions {
  /** Put `trial` in the body (the build says it reads it). */
  readonly includeTrial?: boolean;
}

/**
 * Starts the trial if this read may (`account` given, gate not `off`) and
 * returns the stored one. A storage failure here is not the request's failure:
 * the gate reads the same document again and answers for itself.
 */
async function trialForRead(uid: string, mode: GateMode, options: FeatureCapabilitiesOptions): Promise<StoredTrial | null> {
  if (mode === 'off' || !options.account) return null;
  try {
    return await startFirstMonthTrial(uid, options.account, {
      ...(options.now ? { now: options.now } : {}),
      ...(options.storage ? { storage: options.storage } : {}),
    });
  } catch (error) {
    // Content-free: the error's class, never the account.
    console.warn(`[features/trial] start_failed error=${(error as Error)?.name ?? 'Error'}`);
    return null;
  }
}

export async function featureCapabilities(uid: string, options: FeatureCapabilitiesOptions = {}): Promise<FeatureCapabilitiesBody> {
  const mode = gateMode(options.env);
  // Before the decisions, so the very first read already answers with the trial.
  const trial = await trialForRead(uid, mode, options);
  // Started (or not) just above; the gate's own read need not try again.
  const { account: _started, includeTrial: _body, ...gateOptions } = options;
  const decisions = await listFeatureDecisions(uid, gateOptions);
  // QA v3 V3-F34-02/06: past the daily limit every call is refused (captures
  // fall back to rules, goal plans answer 429 `daily_cap_reached`) whatever
  // the gate's mode, so the list says so instead of «شغّالة». The gate mode is
  // not touched; under `off` there is no list to show and nothing changes.
  const pausedToday = mode !== 'off' && await dailyCapReached(uid, options);
  return {
    success: true,
    mode,
    ...(options.includeTrial ? { trial: trialStatus(trial, options.now ?? new Date()) } : {}),
    features: decisions.filter(decision => featureAvailable(decision.featureId, options.env)).map(decision => {
      const manifest = featureManifest(decision.featureId);
      const budget = decision.monthlyBudgetCents;
      const usedPercent = manifest.purposes.length === 0 || decision.mode === 'off' || !budget
        ? null
        : Math.min(100, Math.round((decision.spentCents / budget) * 100));
      const usable = !refuses(decision);
      // A refusal the gate made keeps its own reason (the person's "off" first).
      const paused = usable && pausedToday && DAILY_LIMITED.has(decision.featureId);
      return {
        id: decision.featureId,
        tier: decision.tier,
        enabled: usable && !paused,
        reason: paused ? 'daily_cap_reached' : decision.reason,
        userCanDisable: manifest.userCanDisable,
        usedPercent,
      };
    }),
  };
}
