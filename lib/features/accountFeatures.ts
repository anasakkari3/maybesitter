/**
 * What a person bought, and which add-ons they switched off themselves.
 *
 * Two documents under `users/{uid}/features`:
 *   - `entitlements`: the store projection, written only by the server — by
 *     the RevenueCat webhook in production, or by the development/staging
 *     local-store grant path (`localStoreGrants.ts`). Raw receipts never land
 *     here — the policy in `lib/integrations/revenuecat/entitlements.ts` is
 *     projection-only. Which source the gate trusts is decided in
 *     `entitlementSource.ts`: production reads only the store's.
 *   - `preferences`: the add-ons the person turned off. Core features are not
 *     accepted here; the gate would ignore them anyway.
 *
 * A third document, `trial`, holds the start of the account's first-month
 * trial (`firstMonthTrial.ts`). It is read beside the other two: the account
 * holds a grant if a trusted purchase grants it OR an active trial covers it.
 * A read for a signed-in account (`options.account`, passed by every add-on
 * route) starts the trial first when it may.
 *
 * Firestore rules deny every client write, so no document here can be edited
 * from a device: a purchase cannot be self-granted, a trial cannot be started
 * or moved, and a preference only changes through
 * `/api/mobile/capabilities/features`.
 */
import { FEATURES, getStorage, userCol, type StorageAdapter } from '../storage';
import type { EntitlementProjection } from '../integrations/revenuecat/entitlements';
import { requireLiveAccount } from '../account/accountLiveness';
import { featureManifest, GRANT_IDS, isFeatureId, type FeatureId, type GrantId } from './catalog';
import { FIRST_MONTH_TRIAL_SOURCE, trustedEntitlementProviders, trustedEntitlementSources } from './entitlementSource';
import { startFirstMonthTrial, trialActive, trialGrants, trialPath, type StoredTrial } from './firstMonthTrial';

export interface StoredEntitlements {
  readonly v: 1;
  readonly projection: EntitlementProjection;
  readonly updatedAt: string;
}

export interface StoredFeaturePreferences {
  readonly v: 1;
  readonly disabled: readonly FeatureId[];
  readonly updatedAt: string;
}

export interface AccountFeatureState {
  /** Purchased grants and, while it runs, the first-month trial's, together. */
  readonly grants: ReadonlySet<GrantId>;
  readonly disabled: ReadonlySet<FeatureId>;
  /** Whether the first-month trial covers `now`. */
  readonly trialActive: boolean;
}

interface Options {
  readonly now?: Date;
  readonly storage?: StorageAdapter;
  /** Which entitlement sources are trusted (`trustedEntitlementProviders`); `process.env` when absent. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The signed-in account, from its verified token: starts the first-month trial (`readAccountFeatureState`). */
  readonly account?: { readonly hasEmail: boolean };
}

export function entitlementsPath(uid: string): string {
  return `${userCol(uid, FEATURES)}/entitlements`;
}

export function preferencesPath(uid: string): string {
  return `${userCol(uid, FEATURES)}/preferences`;
}

/**
 * The grants a projection holds at `now`. Active or in billing grace, and not
 * past its own expiry: a stored projection is not re-fetched on every read, so
 * an `active` row whose `expiresAt` has gone by is treated as lapsed rather
 * than trusted until the next webhook.
 */
export function activeGrants(projection: EntitlementProjection | null | undefined, now: Date): Set<GrantId> {
  const grants = new Set<GrantId>();
  if (!projection) return grants;
  for (const entitlement of projection.entitlements) {
    if (!(GRANT_IDS as readonly string[]).includes(entitlement.entitlementId)) continue;
    if (entitlement.status !== 'active' && entitlement.status !== 'grace_period') continue;
    const expires = entitlement.expiresAt ? Date.parse(entitlement.expiresAt) : null;
    if (expires !== null && (!Number.isFinite(expires) || expires <= now.getTime())) continue;
    grants.add(entitlement.entitlementId as GrantId);
  }
  return grants;
}

/**
 * The grants a stored projection holds at `now`, or none when its source is
 * not trusted here: a `local_store` projection in production grants nothing,
 * however it got there.
 */
export function grantsFromStoredEntitlements(
  stored: StoredEntitlements | null | undefined,
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Set<GrantId> {
  const projection = stored?.projection;
  if (!projection) return new Set();
  if (!trustedEntitlementProviders(env).has(projection.provider)) {
    // Content-free: the source, never the account or what it held.
    console.warn(`[features/entitlements] untrusted_source provider=${String(projection.provider)}`);
    return new Set();
  }
  return activeGrants(projection, now);
}

/**
 * The trial, started first when this read is for a signed-in account
 * (`options.account`): the read every gated route makes is therefore where an
 * account's first month starts, whether or not it ever opened «الميزات». The
 * gate only reads this while it is not `off`, so the month never starts
 * while nothing is locked. `undefined` when the start could not be written:
 * the caller then reads the document like any other, and a failed start never
 * fails the request.
 */
async function startedTrial(uid: string, options: Options, storage: StorageAdapter, now: Date): Promise<StoredTrial | null | undefined> {
  if (!options.account) return undefined;
  try {
    return await startFirstMonthTrial(uid, options.account, { storage, now });
  } catch (error) {
    // Content-free: the error's class, never the account.
    console.warn(`[features/trial] start_failed error=${(error as Error)?.name ?? 'Error'}`);
    return undefined;
  }
}

/** Throws when storage cannot be read: the gate turns that into `gate_unavailable`. */
export async function readAccountFeatureState(uid: string, options: Options = {}): Promise<AccountFeatureState> {
  const storage = options.storage ?? getStorage();
  const now = options.now ?? new Date();
  const env = options.env ?? process.env;
  const started = await startedTrial(uid, options, storage, now);
  const [entitlements, preferences, trial] = await Promise.all([
    storage.get<StoredEntitlements>(entitlementsPath(uid)),
    storage.get<StoredFeaturePreferences>(preferencesPath(uid)),
    started !== undefined ? Promise.resolve(started) : storage.get<StoredTrial>(trialPath(uid)),
  ]);
  // Purchase OR trial: the union, so a trial that ends leaves what was bought.
  const grants = grantsFromStoredEntitlements(entitlements, now, env);
  const trialTrusted = trustedEntitlementSources(env).has(FIRST_MONTH_TRIAL_SOURCE);
  const trialRunning = trialTrusted && trialActive(trial, now);
  if (trialRunning) trialGrants(trial, now).forEach(grant => grants.add(grant));
  return {
    grants,
    trialActive: trialRunning,
    // An id the catalog no longer has is ignored, never fatal: one renamed
    // feature must not close every other one (review P2-10).
    disabled: new Set((preferences?.disabled ?? []).filter(id => isFeatureId(id) && featureManifest(id).userCanDisable)),
  };
}

export async function saveEntitlementProjection(
  uid: string,
  projection: EntitlementProjection,
  options: Options = {},
): Promise<void> {
  const storage = options.storage ?? getStorage();
  const now = options.now ?? new Date();
  await storage.set<StoredEntitlements>(entitlementsPath(uid), { v: 1, projection, updatedAt: now.toISOString() });
}

/** Refuses a core feature: the person cannot switch the core off. */
export async function setFeaturePreference(
  uid: string,
  feature: FeatureId,
  enabled: boolean,
  options: Options = {},
): Promise<readonly FeatureId[]> {
  if (!featureManifest(feature).userCanDisable) throw new Error(`core feature cannot be switched off: ${feature}`);
  const storage = options.storage ?? getStorage();
  const now = options.now ?? new Date();
  const path = preferencesPath(uid);
  return storage.runTransaction(async tx => {
    // The deletion fence every user-content writer keeps (#772): a switch in
    // flight while the account is deleted must not recreate the document.
    await requireLiveAccount(tx, uid);
    const current = await tx.get<StoredFeaturePreferences>(path);
    const disabled = new Set(current?.disabled ?? []);
    if (enabled) disabled.delete(feature); else disabled.add(feature);
    const next = Array.from(disabled).sort();
    tx.set<StoredFeaturePreferences>(path, { v: 1, disabled: next, updatedAt: now.toISOString() });
    return next;
  });
}
