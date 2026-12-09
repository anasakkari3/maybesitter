/**
 * RevenueCat webhook → the entitlement projection the gate reads: the
 * production source (payments lane, 2026-12-09). A stub, off and inert.
 *
 * ── Why nothing calls it yet ─────────────────────────────────────
 *
 * The webhook needs a RevenueCat project, which needs the App Store and Play
 * accounts, and none exists. So there is no route: `applyRevenueCatWebhook`
 * is reachable only from tests, and even there it does nothing unless
 * `MAYBESITTER_REVENUECAT_WEBHOOK=on` and the shared authorization value
 * (`MAYBESITTER_REVENUECAT_WEBHOOK_AUTH`) are both set — no deploy script sets
 * either. Wiring it later is a route that checks the Authorization header
 * against that value, maps `app_user_id` to a uid (the app will log in to
 * RevenueCat with the Firebase uid) and calls this function.
 *
 * ── What it keeps ────────────────────────────────────────────────
 *
 * Projection only, as `REVENUECAT_ENTITLEMENT_POLICY` says: the event type,
 * its entitlement ids, the expiry and the store environment. Never the raw
 * event — it carries subscriber attributes (an e-mail address among them),
 * prices, country and transaction ids — and never a receipt.
 */
import { getStorage, type StorageAdapter } from '../../storage';
import { entitlementsPath, type StoredEntitlements } from '../../features/accountFeatures';
import { serverEnvironment } from '../../features/entitlementSource';
import { AccountUnavailableError, requireLiveAccount } from '../../account/accountLiveness';
import type { EntitlementStatus, NormalizedEntitlement } from './entitlements';

type EnvLike = Readonly<Record<string, string | undefined>>;

export const REVENUECAT_WEBHOOK_SWITCH = 'MAYBESITTER_REVENUECAT_WEBHOOK';
export const REVENUECAT_WEBHOOK_AUTH = 'MAYBESITTER_REVENUECAT_WEBHOOK_AUTH';

export function revenueCatWebhookEnabled(env: EnvLike = process.env): boolean {
  return (env[REVENUECAT_WEBHOOK_SWITCH] ?? '').trim().toLowerCase() === 'on'
    && (env[REVENUECAT_WEBHOOK_AUTH] ?? '').trim() !== '';
}

/** The fields this projection reads; everything else in the event is dropped unread. */
export interface RevenueCatWebhookProjection {
  readonly type: string;
  readonly appUserId: string;
  readonly entitlementIds: readonly string[];
  readonly expiresAt: string | null;
  readonly environment: 'SANDBOX' | 'PRODUCTION';
}

const UID = /^[A-Za-z0-9_-]{1,128}$/;

/** `null` when the body is not an event this projection understands. */
export function readRevenueCatWebhook(body: unknown): RevenueCatWebhookProjection | null {
  const event = (body as { event?: Record<string, unknown> } | null)?.event;
  if (!event || typeof event !== 'object') return null;
  const { type, app_user_id: appUserId, entitlement_ids: ids, expiration_at_ms: expiry, environment } = event;
  if (typeof type !== 'string' || typeof appUserId !== 'string' || !UID.test(appUserId)) return null;
  if (environment !== 'SANDBOX' && environment !== 'PRODUCTION') return null;
  if (ids !== null && ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return null;
  if (expiry !== null && expiry !== undefined && (typeof expiry !== 'number' || !Number.isFinite(expiry))) return null;
  return {
    type,
    appUserId,
    entitlementIds: (ids as string[] | null | undefined) ?? [],
    expiresAt: typeof expiry === 'number' ? new Date(expiry).toISOString() : null,
    environment,
  };
}

/** The status an event leaves its entitlements in; `null` for an event that changes none. */
export function statusForEvent(type: string): { status: EntitlementStatus; willRenew: boolean } | null {
  switch (type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
    case 'PRODUCT_CHANGE':
    case 'SUBSCRIPTION_EXTENDED':
    case 'NON_RENEWING_PURCHASE':
      return { status: 'active', willRenew: type !== 'NON_RENEWING_PURCHASE' };
    // Cancelled is still paid for until it expires; the expiry check in
    // `activeGrants` ends it then.
    case 'CANCELLATION': return { status: 'active', willRenew: false };
    case 'BILLING_ISSUE': return { status: 'grace_period', willRenew: true };
    case 'EXPIRATION': return { status: 'expired', willRenew: false };
    default: return null;
  }
}

export type WebhookOutcome =
  | 'applied'
  | 'source_disabled'
  | 'invalid_event'
  | 'ignored_event'
  | 'sandbox_in_production'
  | 'account_unavailable';

/**
 * Folds one event into the account's `revenuecat` projection: the event's
 * entitlements are replaced, the others kept. Off unless enabled; does not
 * read or write anything then.
 */
export async function applyRevenueCatWebhook(
  body: unknown,
  options: { env?: EnvLike; now?: Date; storage?: StorageAdapter } = {},
): Promise<WebhookOutcome> {
  const env = options.env ?? process.env;
  if (!revenueCatWebhookEnabled(env)) return 'source_disabled';
  const event = readRevenueCatWebhook(body);
  if (!event) return 'invalid_event';
  if (event.environment === 'SANDBOX' && serverEnvironment(env) === 'production') return 'sandbox_in_production';
  const change = statusForEvent(event.type);
  if (!change || event.entitlementIds.length === 0) return 'ignored_event';
  const storage = options.storage ?? getStorage();
  const now = options.now ?? new Date();
  const path = entitlementsPath(event.appUserId);
  try {
    await storage.runTransaction(async tx => {
      // The deletion fence every user-content writer keeps (#772).
      await requireLiveAccount(tx, event.appUserId);
      const current = await tx.get<StoredEntitlements>(path);
      // The real store replaces a local projection outright; it never merges into one.
      const kept = current?.projection.provider === 'revenuecat'
        ? current.projection.entitlements.filter(entry => !event.entitlementIds.includes(entry.entitlementId))
        : [];
      const changed: NormalizedEntitlement[] = event.entitlementIds.map(entitlementId => ({
        entitlementId, status: change.status, expiresAt: event.expiresAt, willRenew: change.willRenew,
      }));
      const entitlements = [...kept, ...changed].sort((a, b) => a.entitlementId.localeCompare(b.entitlementId));
      tx.set<StoredEntitlements>(path, {
        v: 1,
        projection: { provider: 'revenuecat', scopeId: event.appUserId, fetchedAt: now.toISOString(), entitlements },
        updatedAt: now.toISOString(),
      });
    });
  } catch (error) {
    if (error instanceof AccountUnavailableError) return 'account_unavailable';
    throw error;
  }
  return 'applied';
}
