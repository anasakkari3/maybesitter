/**
 * The one decision: may this person use this feature now, and how much of its
 * monthly budget is left (owner direction, 2026-11-10).
 *
 * Four places ask it — the model providers, the Gmail jobs, the add-on routes
 * and `/api/mobile/capabilities/features` — and none of them reads an
 * entitlement, a preference or the ledger itself.
 *
 * ── Rollout mode ─────────────────────────────────────────────────
 *
 * `MAYBESITTER_ADDON_GATE_MODE`, read on every call like the kill switches:
 *   - `off` (the default when unset): nothing is
 *     read and everything is allowed — the product behaves exactly as before.
 *   - `shadow`: the decision is computed and a denial is logged, never obeyed
 *     — except the person's own switch (`user_off`), which is obeyed: they can
 *     see the switch under shadow, and a switch that does nothing while the
 *     feature keeps spending is worse than no switch (C12.2, CXA12.1).
 *   - `enforce`: callers obey it.
 * A decision carries `enforced`; callers check that, never the mode string.
 *
 * ── Storage that cannot be read ──────────────────────────────────
 *
 * The same rule as `usageGuard.ts`: if the gate does not know what was bought
 * or spent, it does not permit spending. `gate_unavailable` refuses under
 * `enforce` only; under `shadow` it is logged and allowed.
 */
import type { LlmPurpose } from '../../src/extraction/llm/llmProvider';
import type { StorageAdapter } from '../storage';
import { readAccountFeatureState, type AccountFeatureState } from './accountFeatures';
import { startFirstMonthTrial, type StoredTrial } from './firstMonthTrial';
import {
  FEATURE_CATALOG,
  featureForPurpose,
  featureManifest,
  monthlyBudgetCents,
  type FeatureId,
  type FeatureTier,
} from './catalog';
import { centsToNanoUsd, nanoUsdToCents } from './pricing';
import {
  emptyMonth,
  heldSpend,
  heldSpendOver,
  readMonthSpend,
  reserveFeatureSpend,
  type MonthSpend,
  type SpendHold,
} from './spendLedger';

/** Any string map: `process.env` or a test's own object. */
export type EnvLike = Readonly<Record<string, string | undefined>>;

export type GateMode = 'off' | 'shadow' | 'enforce';

export type FeatureDecisionReason =
  | 'gate_off'
  | 'free_allowance'
  | 'entitled'
  | 'not_entitled'
  | 'user_off'
  | 'budget_spent'
  | 'free_cap_spent'
  | 'gate_unavailable';

export interface FeatureDecision {
  readonly featureId: FeatureId;
  readonly tier: FeatureTier;
  readonly mode: GateMode;
  readonly allowed: boolean;
  /** True when callers must obey `allowed`: `enforce` mode, and the person's own `user_off` in any mode that reads it. */
  readonly enforced: boolean;
  readonly reason: FeatureDecisionReason;
  /** `null` when the feature needs a purchase this person does not have. */
  readonly monthlyBudgetCents: number | null;
  readonly spentCents: number;
  readonly remainingNanoUsd: number;
}

export interface GateOptions {
  readonly now?: Date;
  readonly storage?: StorageAdapter;
  readonly env?: EnvLike;
  /**
   * The signed-in account this read is for, as its verified token describes
   * it. Given by the routes a person calls; absent for jobs and providers,
   * which never start a trial. Used only under `enforce`: it lets the read
   * start a missing first-month trial (`readAccountFeatureState`).
   */
  readonly account?: { readonly trialEligibleEmail: boolean };
}

/**
 * The options the account read gets: the signed-in account only under
 * `enforce`. `shadow` refuses nothing, so starting the month there would burn
 * it before anything is locked.
 */
function stateOptions(options: GateOptions, mode: Exclude<GateMode, 'off'>): GateOptions {
  if (mode === 'enforce') return options;
  const { account: _notUnderShadow, ...rest } = options;
  return rest;
}

/**
 * The first-month trial anchored to sign-up: called by `requireMobileUser` on
 * the request that created the account's trust record, with that moment.
 * Only under `enforce` and for an eligible sign-in. Best-effort by contract —
 * it never throws, so it can never refuse a sign-in; a start that could not be
 * written here is made later by the first feature read under `enforce`.
 */
export async function startTrialAtSignUp(
  uid: string,
  account: { readonly trialEligibleEmail: boolean },
  createdAt: Date,
  options: Pick<GateOptions, 'env' | 'storage'> = {},
): Promise<void> {
  if (gateMode(options.env) !== 'enforce' || !account.trialEligibleEmail) return;
  try {
    await startFirstMonthTrial(uid, account, { now: createdAt, ...(options.storage ? { storage: options.storage } : {}) });
  } catch (error) {
    // Content-free: the error's class, never the account.
    console.warn(`[features/trial] start_failed at=sign_up error=${(error as Error)?.name ?? 'Error'}`);
  }
}

/** The free ceiling for everything a person who bought nothing may spend in a month. */
export const DEFAULT_FREE_MONTHLY_CENTS = 40;

export function gateMode(env: EnvLike = process.env): GateMode {
  const raw = (env.MAYBESITTER_ADDON_GATE_MODE ?? '').trim().toLowerCase();
  return raw === 'shadow' || raw === 'enforce' ? raw : 'off';
}

export function freeMonthlyCents(env: EnvLike = process.env): number {
  const parsed = Number.parseFloat(env.MAYBESITTER_FREE_MONTHLY_CENTS ?? '');
  // The owner's ceiling is 50¢: a misconfiguration may lower it, never raise it.
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, 50) : DEFAULT_FREE_MONTHLY_CENTS;
}

/** The features whose budget, for someone holding `grants`, is the free allowance. */
export function freeSourcedFeatures(grants: AccountFeatureState['grants']): FeatureId[] {
  return FEATURE_CATALOG.filter(manifest => {
    const budget = monthlyBudgetCents(manifest.id, grants);
    return manifest.purposes.length > 0 && budget !== null && budget === manifest.freeMonthlyCents;
  }).map(manifest => manifest.id);
}

/**
 * The free ceiling holds for everyone, paying or not, over the features they
 * use on a free allowance: buying one add-on raises that add-on's budget and
 * nothing else, so a purchase can never unlock more free spend elsewhere.
 */
function decide(
  featureId: FeatureId,
  mode: Exclude<GateMode, 'off'>,
  state: AccountFeatureState,
  month: MonthSpend,
  freeCapCents: number,
  now: Date,
): FeatureDecision {
  const manifest = featureManifest(featureId);
  const spentNano = heldSpend(month, featureId, now);
  const budget = monthlyBudgetCents(featureId, state.grants);
  const freeFeatures = freeSourcedFeatures(state.grants);
  const fromFree = freeFeatures.includes(featureId) || (budget !== null && budget === manifest.freeMonthlyCents);
  const remainingNanoUsd = budget === null ? 0 : Math.max(0, centsToNanoUsd(budget) - spentNano);
  const base = {
    featureId, tier: manifest.tier, mode, enforced: mode === 'enforce',
    monthlyBudgetCents: budget, spentCents: nanoUsdToCents(spentNano), remainingNanoUsd,
  };
  const spends = manifest.purposes.length > 0;
  let reason: FeatureDecisionReason;
  if (state.disabled.has(featureId)) reason = 'user_off';
  else if (budget === null) reason = 'not_entitled';
  else if (spends && remainingNanoUsd === 0) reason = 'budget_spent';
  else if (spends && fromFree && heldSpendOver(month, freeFeatures, now) >= centsToNanoUsd(freeCapCents)) reason = 'free_cap_spent';
  else reason = fromFree ? 'free_allowance' : 'entitled';
  // The person's own "off" is obeyed under shadow too (C12.2, CXA12.1): only
  // the rollout's own denials (not bought, budget spent) are shadowed.
  const decision = {
    ...base, reason, allowed: reason === 'free_allowance' || reason === 'entitled',
    enforced: base.enforced || reason === 'user_off',
  };
  if (mode === 'shadow' && !decision.allowed && !decision.enforced) {
    console.warn(`[features/gate] shadow_deny feature=${featureId} reason=${reason}`);
  }
  return decision;
}

function allowedOff(featureId: FeatureId): FeatureDecision {
  const manifest = featureManifest(featureId);
  return {
    featureId, tier: manifest.tier, mode: 'off', allowed: true, enforced: false, reason: 'gate_off',
    monthlyBudgetCents: manifest.freeMonthlyCents, spentCents: 0, remainingNanoUsd: Number.MAX_SAFE_INTEGER,
  };
}

function unavailable(featureId: FeatureId, mode: Exclude<GateMode, 'off'>, error: unknown): FeatureDecision {
  console.error(`[features/gate] state unavailable: ${(error as Error)?.name ?? 'Error'}`);
  const manifest = featureManifest(featureId);
  return {
    featureId, tier: manifest.tier, mode, allowed: mode === 'shadow', enforced: mode === 'enforce',
    reason: 'gate_unavailable', monthlyBudgetCents: null, spentCents: 0, remainingNanoUsd: 0,
  };
}

/**
 * Every feature at once, from one read of the person's state, with the trial
 * document that read found (or started): the feature list tells the app about
 * the trial without reading it a second time. `null` under `off` (nothing is
 * read) and when the state could not be read.
 */
export async function listFeatureDecisionsWithTrial(
  uid: string,
  options: GateOptions = {},
): Promise<{ decisions: FeatureDecision[]; trial: StoredTrial | null }> {
  const mode = gateMode(options.env);
  if (mode === 'off') return { decisions: FEATURE_CATALOG.map(manifest => allowedOff(manifest.id)), trial: null };
  try {
    const [state, month] = await Promise.all([
      readAccountFeatureState(uid, stateOptions(options, mode)), readMonthSpend(uid, options),
    ]);
    const cap = freeMonthlyCents(options.env);
    return {
      decisions: FEATURE_CATALOG.map(manifest => decide(manifest.id, mode, state, month, cap, options.now ?? new Date())),
      trial: state.trial,
    };
  } catch (error) {
    return { decisions: FEATURE_CATALOG.map(manifest => unavailable(manifest.id, mode, error)), trial: null };
  }
}

/** Every feature at once, from one read of the person's state. */
export async function listFeatureDecisions(uid: string, options: GateOptions = {}): Promise<FeatureDecision[]> {
  return (await listFeatureDecisionsWithTrial(uid, options)).decisions;
}

export async function decideFeature(uid: string, featureId: FeatureId, options: GateOptions = {}): Promise<FeatureDecision> {
  const mode = gateMode(options.env);
  if (mode === 'off') return allowedOff(featureId);
  try {
    const [state, month] = await Promise.all([
      readAccountFeatureState(uid, stateOptions(options, mode)), readMonthSpend(uid, options),
    ]);
    return decide(featureId, mode, state, month, freeMonthlyCents(options.env), options.now ?? new Date());
  } catch (error) {
    return unavailable(featureId, mode, error);
  }
}

/** The decision for the feature a model purpose is charged to. */
export async function decideFeatureForPurpose(
  uid: string,
  purpose: LlmPurpose,
  context: { source?: 'gmail' } = {},
  options: GateOptions = {},
): Promise<FeatureDecision> {
  return decideFeature(uid, featureForPurpose(purpose, context), options);
}

/** Whether a caller must refuse: denied and enforced. */
export function refuses(decision: FeatureDecision): boolean {
  return decision.enforced && !decision.allowed;
}

/**
 * The decision, and under `enforce` a hold of `estimateNanoUsd` taken in the
 * same transaction that checks the budget. Under `shadow` nothing is held (the
 * caller charges the real cost afterwards); under `off` nothing is read.
 */
export async function holdFeatureSpend(
  uid: string,
  featureId: FeatureId,
  estimateNanoUsd: number,
  options: GateOptions = {},
): Promise<{ decision: FeatureDecision; hold: SpendHold | null }> {
  const mode = gateMode(options.env);
  if (mode !== 'enforce') return { decision: await decideFeature(uid, featureId, options), hold: null };
  const now = options.now ?? new Date();
  let state: AccountFeatureState;
  try {
    state = await readAccountFeatureState(uid, stateOptions(options, mode));
  } catch (error) {
    return { decision: unavailable(featureId, mode, error), hold: null };
  }
  const freeCap = freeMonthlyCents(options.env);
  const manifest = featureManifest(featureId);
  const budget = monthlyBudgetCents(featureId, state.grants);
  // Access is decided from the state alone; only money needs the ledger.
  if (state.disabled.has(featureId) || budget === null || manifest.purposes.length === 0) {
    return { decision: decide(featureId, mode, state, emptyMonth(now), freeCap, now), hold: null };
  }
  const freeFeatures = freeSourcedFeatures(state.grants);
  const fromFree = freeFeatures.includes(featureId);
  const held = await reserveFeatureSpend(uid, featureId, estimateNanoUsd, {
    budgetNanoUsd: centsToNanoUsd(budget),
    freeCap: fromFree ? { nanoUsd: centsToNanoUsd(freeCap), features: freeFeatures } : null,
  }, options);
  if (held.outcome === 'unavailable') return { decision: unavailable(featureId, mode, new Error('hold')), hold: null };
  const reason: FeatureDecisionReason = held.outcome === 'ok' ? (fromFree ? 'free_allowance' : 'entitled') : held.outcome;
  return {
    decision: {
      featureId, tier: manifest.tier, mode, enforced: true, reason, allowed: held.outcome === 'ok',
      monthlyBudgetCents: budget, spentCents: 0, remainingNanoUsd: held.outcome === 'ok' ? 1 : 0,
    },
    hold: held.outcome === 'ok' ? held.hold : null,
  };
}
