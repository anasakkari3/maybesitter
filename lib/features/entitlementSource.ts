/**
 * Where the gate's entitlements come from, and which sources this deployment
 * trusts (payments lane, 2026-12-09).
 *
 * Three sources grant add-ons. The third, `first_month_trial`
 * (`firstMonthTrial.ts`, owner decision 2026-12-09), is not a purchase and not
 * a client claim: the server starts it once per account that signed in with an
 * email and keeps it in its own document (`users/{uid}/features/trial`).
 * Because only the server writes it, every environment trusts it, production
 * included — see `trustedEntitlementSources`. Trusting it changes nothing
 * about `local_store`, which production still refuses below.
 *
 * Two sources write the one projection document the gate reads
 * (`users/{uid}/features/entitlements`, see `accountFeatures.ts`):
 *
 *   - `revenuecat` — production. The store, through RevenueCat's webhook
 *     (`lib/integrations/revenuecat/webhook.ts`). Off until the store accounts
 *     exist: no route mounts it and its switch is unset everywhere.
 *   - `local_store` — development and staging only. A purchase the app made
 *     against the local StoreKit configuration (iOS simulator) or the
 *     in-memory fake store (mock mode), reported by the app itself through
 *     `PUT /api/mobile/purchases/local-store` (`localStoreGrants.ts`).
 *
 * ── Why the local path is closed four ways ───────────────────────
 *
 * A local purchase is not verified by anyone: the app says what it bought and
 * the server believes it. That is only acceptable where nothing is for sale.
 * So, like the app's development sign-in override (`mobile/src/auth/
 * devBypass.ts`), the grant path needs every one of these at once, and each is
 * tested on its own:
 *
 *   1. `MAYBESITTER_LOCAL_STORE_GRANTS=on`, set by hand — no deploy script sets it;
 *   2. `MAYBESITTER_ENV` is `local`, `test` or `staging` (unset reads as
 *      `local`, as every other module reads it); `production` and any value
 *      this file does not know are refused;
 *   3. on Cloud Run (`K_SERVICE`), only `staging`: a hosted revision without
 *      an environment is misconfigured, not local;
 *   4. against real Firestore (not the emulator), never the `(default)`
 *      database, which is production's.
 *
 * And twice more, after the fact: a production revision refuses to boot with
 * the switch set (`lib/runtime/runtimeConfig.ts`), and in production the gate
 * ignores a `local_store` projection even if one is ever found
 * (`trustedEntitlementProviders`), so a stray document cannot unlock anything.
 */
import type { EntitlementProvider } from '../integrations/revenuecat/entitlements';
import type { EnvLike } from './featureGate';

export type ServerEnvironment = 'local' | 'test' | 'staging' | 'production' | 'unknown';

export const LOCAL_STORE_SWITCH = 'MAYBESITTER_LOCAL_STORE_GRANTS';

/** `MAYBESITTER_ENV`, read the way every other module reads it: unset is `local`. */
export function serverEnvironment(env: EnvLike = process.env): ServerEnvironment {
  const raw = (env.MAYBESITTER_ENV ?? '').trim().toLowerCase() || 'local';
  return raw === 'local' || raw === 'test' || raw === 'staging' || raw === 'production' ? raw : 'unknown';
}

/**
 * The sources whose projection the gate may grant from. Production — and an
 * environment this file cannot name — trusts the store alone.
 */
export function trustedEntitlementProviders(env: EnvLike = process.env): ReadonlySet<EntitlementProvider> {
  const environment = serverEnvironment(env);
  return environment === 'production' || environment === 'unknown'
    ? new Set<EntitlementProvider>(['revenuecat'])
    : new Set<EntitlementProvider>(['revenuecat', 'local_store']);
}

/** The server-owned first-month trial (`firstMonthTrial.ts`): never a projection's provider. */
export const FIRST_MONTH_TRIAL_SOURCE = 'first_month_trial';

export type EntitlementSource = EntitlementProvider | typeof FIRST_MONTH_TRIAL_SOURCE;

/**
 * Every source the gate may grant from here: the trusted store projections,
 * plus the first-month trial in every environment (the server alone writes
 * it). A projection document that names `first_month_trial` as its provider
 * is still refused — `grantsFromStoredEntitlements` checks the projection
 * against `trustedEntitlementProviders`, which never contains it.
 */
export function trustedEntitlementSources(env: EnvLike = process.env): ReadonlySet<EntitlementSource> {
  return new Set<EntitlementSource>([...Array.from(trustedEntitlementProviders(env)), FIRST_MONTH_TRIAL_SOURCE]);
}

export type LocalStoreRefusal =
  | 'switch_off'
  | 'production'
  | 'unknown_environment'
  | 'hosted_not_staging'
  | 'production_database';

/** `null` when a local purchase may be granted here; otherwise the first condition that fails. */
export function localStoreGrantRefusal(env: EnvLike = process.env): LocalStoreRefusal | null {
  if ((env[LOCAL_STORE_SWITCH] ?? '').trim().toLowerCase() !== 'on') return 'switch_off';
  const environment = serverEnvironment(env);
  if (environment === 'production') return 'production';
  if (environment === 'unknown') return 'unknown_environment';
  const hosted = (env.K_SERVICE ?? '').trim() !== '';
  if (hosted && environment !== 'staging') return 'hosted_not_staging';
  // The backend the way `lib/storage` picks it: Cloud Run means Firestore.
  const backend = (env.MAYBESITTER_STORAGE_BACKEND ?? '').trim() || (hosted ? 'firestore' : 'memory');
  const realFirestore = backend === 'firestore' && (env.FIRESTORE_EMULATOR_HOST ?? '').trim() === '';
  if (realFirestore) {
    const database = (env.MAYBESITTER_FIRESTORE_DATABASE_ID ?? '').trim() || '(default)';
    if (database === '(default)') return 'production_database';
  }
  return null;
}

export function localStoreGrantsAllowed(env: EnvLike = process.env): boolean {
  return localStoreGrantRefusal(env) === null;
}
