/**
 * The purchase port: what the app needs from a store, whichever store it is
 * (payments lane, 2026-12-09).
 *
 * Three adapters today, and one planned:
 *
 *   - `fake`      in memory; jest, and `EXPO_PUBLIC_API_MODE=mock`;
 *   - `storekit`  the iOS simulator against the committed local StoreKit
 *                 configuration (`storeKitStore.ts`), development builds only;
 *   - `none`      every other build: nothing is for sale yet, and the app
 *                 shows no purchase surface at all;
 *   - `revenuecat` (later, with the store accounts) — the production adapter.
 *
 * `grantsVia` is the seam that lets RevenueCat plug in without rework. A local
 * store's purchases are reported to the server by the app itself
 * (`PUT /api/mobile/purchases/local-store`, development and staging only); a
 * RevenueCat purchase reaches the server through RevenueCat's webhook, so the
 * app only re-reads its features afterwards.
 */
export type StoreKind = 'fake' | 'storekit' | 'none';

export interface StoreProduct {
  readonly id: string;
  /** The store's own name for the product, already localized by the store. */
  readonly title: string;
  /** The store's own localized price, e.g. "$0.99" or "‏3.90 ₪". Shown as is. */
  readonly displayPrice: string;
}

export type PurchaseOutcome =
  /** Paid; `activeProductIds` is everything the store holds active now. */
  | { readonly kind: 'purchased'; readonly activeProductIds: readonly string[] }
  /** The person closed the store's sheet. Not an error, and nothing is said. */
  | { readonly kind: 'cancelled' }
  /**
   * Waiting on the store or on approval (Ask to Buy), or the store went quiet
   * past the purchase timeout. Nothing is granted; buying again or restoring
   * later picks up whatever the store did.
   */
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed' };

export interface PurchasePort {
  readonly kind: StoreKind;
  readonly grantsVia: 'local_report' | 'store_webhook';
  /** Whether `manage` opens the store's own subscription settings. */
  readonly canManage: boolean;
  /** Connects and loads these products. Throws `StoreUnavailableError` when the store cannot be reached. */
  products(ids: readonly string[]): Promise<StoreProduct[]>;
  purchase(productId: string): Promise<PurchaseOutcome>;
  /** Asks the store to re-sync, then answers what it holds active. */
  restore(): Promise<string[]>;
  /** What the store holds active now, without asking it to re-sync. */
  activeProductIds(): Promise<string[]>;
  /** The store's own subscription settings, where the person cancels. */
  manage(): Promise<void>;
  /**
   * Finishes the transactions this store is holding open. Called only after
   * the server has granted what they bought (or at once for a store whose
   * grants arrive by webhook), so a purchase the server never heard of stays
   * unfinished in the store and is delivered again, never lost.
   */
  acknowledge(): Promise<void>;
}

export class StoreUnavailableError extends Error {
  constructor() {
    super('store_unavailable');
    this.name = 'StoreUnavailableError';
  }
}
