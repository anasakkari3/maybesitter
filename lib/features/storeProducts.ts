/**
 * The store products, one per grant (payments lane, 2026-12-09).
 *
 * A product id is what the App Store / Play / RevenueCat sell; a grant id is
 * what the feature catalog budgets (`catalog.ts`). This table is the only
 * place the two meet. The same ids are in the local StoreKit configuration the
 * iOS simulator buys from (`mobile/storekit/MaybeSitter.storekit`) and in the
 * app's own table (`mobile/src/purchases/products.ts`); `tests/features/
 * storeProducts.test.ts` holds the three together.
 *
 * ── Subscription groups ──────────────────────────────────────────
 *
 * The App Store lets a person hold one subscription per group. Each add-on is
 * its own group, so they can be held side by side (the subscription is a
 * bundle of feature subscriptions); Gmail light and Gmail full share one group,
 * so moving between them is an upgrade or a downgrade, never both at once —
 * and the catalog already takes the larger of the two if both were held.
 *
 * ── Prices ───────────────────────────────────────────────────────
 *
 * Final, approved by the owner on 2026-12-09: core (base) $2.99, Gmail light
 * $3.99, Gmail full $4.99, every other add-on $0.99.
 *
 * `listPriceUsdCents` is the price the local configuration sells at, recorded
 * here only so a test can hold each grant's budget below what the price nets
 * after VAT and the store fee. The app shows the store's own localized price,
 * never this number, and the server never sends it.
 */
import { GRANT_IDS, type GrantId } from './catalog';

export interface StoreProduct {
  readonly productId: string;
  readonly grantId: GrantId;
  /** The subscription group (App Store) the product belongs to. */
  readonly group: 'core' | 'gmail' | 'meeting_prep' | 'goal_plans' | 'memory_plus';
  readonly listPriceUsdCents: number;
}

const PREFIX = 'com.maybesitter.app.sub';

export const STORE_PRODUCTS: readonly StoreProduct[] = Object.freeze([
  { productId: `${PREFIX}.base.monthly`, grantId: 'base', group: 'core', listPriceUsdCents: 299 },
  { productId: `${PREFIX}.gmail_light.monthly`, grantId: 'gmail_light', group: 'gmail', listPriceUsdCents: 399 },
  { productId: `${PREFIX}.gmail_full.monthly`, grantId: 'gmail_full', group: 'gmail', listPriceUsdCents: 499 },
  { productId: `${PREFIX}.meeting_prep.monthly`, grantId: 'meeting_prep', group: 'meeting_prep', listPriceUsdCents: 99 },
  { productId: `${PREFIX}.goal_plans.monthly`, grantId: 'goal_plans', group: 'goal_plans', listPriceUsdCents: 99 },
  { productId: `${PREFIX}.memory_plus.monthly`, grantId: 'memory_plus', group: 'memory_plus', listPriceUsdCents: 99 },
] satisfies StoreProduct[]);

const BY_PRODUCT = new Map(STORE_PRODUCTS.map(product => [product.productId, product]));

/** The grant a product id buys, or `null` for an id this server does not sell. */
export function grantForProduct(productId: unknown): GrantId | null {
  if (typeof productId !== 'string') return null;
  return BY_PRODUCT.get(productId)?.grantId ?? null;
}

/** Every grant is sold by exactly one product (checked by the test, not at runtime). */
export function productsCoverGrants(): boolean {
  const sold = new Set(STORE_PRODUCTS.map(product => product.grantId));
  return GRANT_IDS.every(grant => sold.has(grant)) && sold.size === STORE_PRODUCTS.length;
}
