import { PRODUCTS } from './products';
import { StoreUnavailableError, type PurchaseOutcome, type PurchasePort, type StoreProduct } from './port';

/**
 * The in-memory store: jest, and the app in `EXPO_PUBLIC_API_MODE=mock`.
 *
 * It sells every product in `products.ts` at fixed US prices, holds what was
 * bought for the life of the process, and lets a test decide what the next
 * purchase does (`nextOutcome`) or make the store unreachable (`available`).
 */
export interface FakeStore extends PurchasePort {
  readonly kind: 'fake';
  /** What the next `purchase` answers; reset to `purchased` after one use. */
  nextOutcome: PurchaseOutcome['kind'];
  /** `false` makes every call throw `StoreUnavailableError`, as an unreachable store does. */
  available: boolean;
  /** A subscription that lapsed or was cancelled in the store. */
  expire(productId: string): void;
  readonly manageCalls: number;
  /** Purchases bought and not yet acknowledged (finished), as a real store holds them. */
  readonly unfinished: readonly string[];
}

const FAKE_PRICES: Readonly<Record<string, string>> = {
  base: '$2.99', gmail_light: '$3.99', gmail_full: '$4.99', meeting_prep: '$0.99', goal_plans: '$0.99', memory_plus: '$0.99',
};
const FAKE_TITLES: Readonly<Record<string, string>> = {
  base: 'MaybeSitter Base', gmail_light: 'Gmail reading: Light', gmail_full: 'Gmail reading: Full',
  meeting_prep: 'Meeting prep', goal_plans: 'Goal plans', memory_plus: 'Learning and translation',
};

export function createFakeStore(options: { active?: readonly string[]; available?: boolean } = {}): FakeStore {
  const active = new Set(options.active ?? []);
  let manageCalls = 0;
  const unfinished = new Set<string>();
  const store: FakeStore = {
    kind: 'fake',
    grantsVia: 'local_report',
    canManage: true,
    nextOutcome: 'purchased',
    available: options.available ?? true,
    get manageCalls() { return manageCalls; },
    get unfinished() { return Array.from(unfinished).sort(); },
    async products(ids) {
      if (!store.available) throw new StoreUnavailableError();
      return PRODUCTS.filter(product => ids.includes(product.productId)).map((product): StoreProduct => ({
        id: product.productId, title: FAKE_TITLES[product.grantId]!, displayPrice: FAKE_PRICES[product.grantId]!,
      }));
    },
    async purchase(productId) {
      if (!store.available) throw new StoreUnavailableError();
      const outcome = store.nextOutcome;
      store.nextOutcome = 'purchased';
      if (outcome !== 'purchased') return { kind: outcome } as PurchaseOutcome;
      if (!PRODUCTS.some(product => product.productId === productId)) return { kind: 'failed' };
      // One subscription per group: Gmail light and full replace each other.
      if (productId.includes('.gmail_')) for (const id of Array.from(active)) if (id.includes('.gmail_')) active.delete(id);
      active.add(productId);
      unfinished.add(productId);
      return { kind: 'purchased', activeProductIds: Array.from(active).sort() };
    },
    async restore() {
      if (!store.available) throw new StoreUnavailableError();
      return Array.from(active).sort();
    },
    async activeProductIds() {
      if (!store.available) throw new StoreUnavailableError();
      return Array.from(active).sort();
    },
    async manage() { manageCalls += 1; },
    async acknowledge() { unfinished.clear(); },
    expire(productId) { active.delete(productId); },
  };
  return store;
}
