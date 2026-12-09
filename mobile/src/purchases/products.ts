/**
 * What the app sells, one store product per grant (payments lane,
 * 2026-12-09).
 *
 * The server keeps the same table (`lib/features/storeProducts.ts`) and the
 * local StoreKit configuration sells the same ids (`mobile/storekit/
 * MaybeSitter.storekit`); a root test and `__tests__/products.test.ts` hold the
 * three together. A product id is what the store sells; `features` are the
 * ids in `/api/mobile/capabilities/features` whose budget it raises, so a row
 * on «الميزات» knows which offers to show.
 *
 * No price lives here. The app shows the store's own localized price, and the
 * fake store's prices are its own.
 */
export interface ProductInfo {
  readonly productId: string;
  readonly grantId: 'base' | 'gmail_light' | 'gmail_full' | 'meeting_prep' | 'goal_plans' | 'memory_plus';
  readonly features: readonly string[];
}

const PREFIX = 'com.maybesitter.app.sub';

export const PRODUCTS: readonly ProductInfo[] = Object.freeze([
  { productId: `${PREFIX}.base.monthly`, grantId: 'base', features: ['assistant'] },
  { productId: `${PREFIX}.gmail_light.monthly`, grantId: 'gmail_light', features: ['gmail_reading'] },
  { productId: `${PREFIX}.gmail_full.monthly`, grantId: 'gmail_full', features: ['gmail_reading'] },
  { productId: `${PREFIX}.meeting_prep.monthly`, grantId: 'meeting_prep', features: ['meeting_prep'] },
  { productId: `${PREFIX}.goal_plans.monthly`, grantId: 'goal_plans', features: ['goal_plans'] },
  { productId: `${PREFIX}.memory_plus.monthly`, grantId: 'memory_plus', features: ['memory_learning', 'memory_translation'] },
] satisfies ProductInfo[]);

export const PRODUCT_IDS: readonly string[] = PRODUCTS.map(product => product.productId);

/** The products that raise this feature's budget, in catalog order. */
export function productsForFeature(featureId: string): ProductInfo[] {
  return PRODUCTS.filter(product => product.features.includes(featureId));
}

export function isKnownProduct(productId: string): boolean {
  return PRODUCT_IDS.includes(productId);
}
