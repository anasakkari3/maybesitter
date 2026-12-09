/**
 * The development/staging grant path: the app bought something from a local
 * store and says so (payments lane, 2026-12-09).
 *
 * `PUT /api/mobile/purchases/local-store` carries the *whole* set of products
 * the local store says are active now — after a purchase, after «استعادة
 * المشتريات», and when the app starts — and this replaces the `local_store`
 * projection with exactly that set. One verb covers buying, restoring and a
 * subscription that lapsed or was cancelled in Xcode's transaction manager:
 * a product missing from the list is no longer granted.
 *
 * Nothing here is verified against a store, which is why it runs only where
 * `localStoreGrantRefusal` (entitlementSource.ts) answers `null`, and why it
 * never overwrites a projection the real store wrote.
 */
import { getStorage, type StorageAdapter } from '../storage';
import { requireLiveAccount } from '../account/accountLiveness';
import type { NormalizedEntitlement } from '../integrations/revenuecat/entitlements';
import { entitlementsPath, type StoredEntitlements } from './accountFeatures';
import type { GrantId } from './catalog';
import type { EnvLike } from './featureGate';
import { localStoreGrantRefusal, type LocalStoreRefusal } from './entitlementSource';
import { grantForProduct } from './storeProducts';

/**
 * How long a local grant lasts without another sync. The app syncs on start,
 * so a cancelled local subscription disappears at the next launch; a month is
 * the shortest real renewal period this catalog sells.
 */
export const LOCAL_STORE_GRANT_DAYS = 31;
/** More ids than the catalog sells is a malformed request, not a bigger purchase. */
export const MAX_LOCAL_STORE_PRODUCTS = 16;

export class LocalStoreGrantRefusedError extends Error {
  constructor(readonly reason: LocalStoreRefusal) {
    super(`local_store_refused:${reason}`);
    this.name = 'LocalStoreGrantRefusedError';
  }
}

export class UnknownStoreProductError extends Error {
  constructor() {
    super('unknown_store_product');
    this.name = 'UnknownStoreProductError';
  }
}

/** The account's projection came from the real store; a local purchase must not replace it. */
export class StoreSourceConflictError extends Error {
  constructor() {
    super('store_source_conflict');
    this.name = 'StoreSourceConflictError';
  }
}

interface Options {
  readonly env?: EnvLike;
  readonly now?: Date;
  readonly storage?: StorageAdapter;
}

/** The grants a list of product ids buys. Throws on an id this server does not sell. */
export function grantsForProducts(productIds: readonly unknown[]): GrantId[] {
  const grants = new Set<GrantId>();
  for (const productId of productIds) {
    const grant = grantForProduct(productId);
    if (grant === null) throw new UnknownStoreProductError();
    grants.add(grant);
  }
  return Array.from(grants).sort();
}

/**
 * Replaces the account's `local_store` projection with `productIds`. Returns
 * the grants now held from the local store.
 */
export async function syncLocalStoreGrants(
  uid: string,
  productIds: readonly unknown[],
  options: Options = {},
): Promise<GrantId[]> {
  // The refusal comes first, before any read: in production this path does
  // nothing at all, not even look.
  const refusal = localStoreGrantRefusal(options.env ?? process.env);
  if (refusal !== null) throw new LocalStoreGrantRefusedError(refusal);
  if (productIds.length > MAX_LOCAL_STORE_PRODUCTS) throw new UnknownStoreProductError();
  const grants = grantsForProducts(productIds);
  const storage = options.storage ?? getStorage();
  const now = options.now ?? new Date();
  const path = entitlementsPath(uid);
  const expiresAt = new Date(now.getTime() + LOCAL_STORE_GRANT_DAYS * 86_400_000).toISOString();
  await storage.runTransaction(async tx => {
    // The deletion fence every user-content writer keeps (#772).
    await requireLiveAccount(tx, uid);
    const current = await tx.get<StoredEntitlements>(path);
    if (current && current.projection.provider !== 'local_store') throw new StoreSourceConflictError();
    const entitlements: NormalizedEntitlement[] = grants.map(entitlementId => ({
      entitlementId, status: 'active', expiresAt, willRenew: true,
    }));
    tx.set<StoredEntitlements>(path, {
      v: 1,
      projection: { provider: 'local_store', scopeId: uid, fetchedAt: now.toISOString(), entitlements },
      updatedAt: now.toISOString(),
    });
  });
  // Content-free: how many grants, never which product or whose account.
  console.info(`[features/local-store] synced grants=${grants.length}`);
  return grants;
}
