import { describe, expect, it, jest } from '@jest/globals';
import { createStoreKitStore, outcomeForError } from '../storeKitStore';
import { StoreUnavailableError } from '../port';

/**
 * The StoreKit adapter against a stand-in for `expo-iap`: the adapter's own
 * logic (listeners, finishing, outcomes), not StoreKit, which only the
 * simulator can run.
 */
const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';

type Listener<T> = (value: T) => void;

function fakeIap(options: { connects?: boolean; active?: string[] } = {}) {
  const updated: Listener<Record<string, unknown>>[] = [];
  const failed: Listener<Record<string, unknown>>[] = [];
  const iap = {
    initConnection: jest.fn(async () => options.connects ?? true),
    fetchProducts: jest.fn(async () => [{ id: GOAL, title: 'Goal plans (MaybeSitter)', displayName: 'Goal plans', displayPrice: '$0.99' }]),
    getActiveSubscriptions: jest.fn(async () => (options.active ?? []).map(productId => ({ productId, isActive: true }))),
    restorePurchases: jest.fn(async () => undefined),
    finishTransaction: jest.fn(async () => undefined),
    deepLinkToSubscriptions: jest.fn(async () => undefined),
    requestPurchase: jest.fn(async () => null),
    purchaseUpdatedListener: jest.fn((listener: Listener<Record<string, unknown>>) => {
      updated.push(listener);
      return { remove: jest.fn(() => { updated.splice(updated.indexOf(listener), 1); }) };
    }),
    purchaseErrorListener: jest.fn((listener: Listener<Record<string, unknown>>) => {
      failed.push(listener);
      return { remove: jest.fn(() => { failed.splice(failed.indexOf(listener), 1); }) };
    }),
  };
  return { iap, updated, failed };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the StoreKit adapter', () => {
  it('connects once, asks for the subscriptions, and shows the store’s own name and price', async () => {
    const { iap } = fakeIap();
    const store = createStoreKitStore(iap as never);
    expect(await store.products([GOAL])).toEqual([{ id: GOAL, title: 'Goal plans', displayPrice: '$0.99' }]);
    await store.products([GOAL]);
    expect(iap.initConnection).toHaveBeenCalledTimes(1);
    expect(iap.fetchProducts).toHaveBeenCalledWith({ skus: [GOAL], type: 'subs' });
  });

  it('is unavailable when the module is missing or the store refuses to connect, and retries the connection later', async () => {
    await expect(createStoreKitStore(null).products([GOAL])).rejects.toBeInstanceOf(StoreUnavailableError);
    const { iap } = fakeIap({ connects: false });
    const store = createStoreKitStore(iap as never);
    await expect(store.products([GOAL])).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.activeProductIds()).rejects.toBeInstanceOf(StoreUnavailableError);
    expect(iap.initConnection).toHaveBeenCalledTimes(2);
  });

  it('buys a subscription and answers what is active, then stops listening — without finishing it', async () => {
    const { iap, updated, failed } = fakeIap({ active: [GOAL] });
    const store = createStoreKitStore(iap as never);
    const pending = store.purchase(GOAL);
    await flush();
    expect(iap.requestPurchase).toHaveBeenCalledWith({ request: { apple: { sku: GOAL } }, type: 'subs' });
    // Another product's event is not this purchase.
    updated.forEach(listener => listener({ productId: 'other', purchaseState: 'purchased' }));
    updated.forEach(listener => listener({ productId: GOAL, purchaseState: 'purchased' }));
    expect(await pending).toEqual({ kind: 'purchased', activeProductIds: [GOAL] });
    expect([updated.length, failed.length]).toEqual([0, 0]);
    // Finished only once the server has granted it (`acknowledge`, after the report).
    expect(iap.finishTransaction).not.toHaveBeenCalled();
    await store.acknowledge();
    expect(iap.finishTransaction).toHaveBeenCalledWith({ purchase: { productId: GOAL, purchaseState: 'purchased' }, isConsumable: false });
    await store.acknowledge();
    expect(iap.finishTransaction).toHaveBeenCalledTimes(1);
  });

  it('keeps a transaction it could not finish, and finishes it on the next acknowledge', async () => {
    const { iap, updated } = fakeIap({ active: [GOAL] });
    iap.finishTransaction.mockRejectedValueOnce(new Error('busy'));
    const store = createStoreKitStore(iap as never);
    const pending = store.purchase(GOAL);
    await flush();
    updated.forEach(listener => listener({ productId: GOAL, purchaseState: 'purchased' }));
    await pending;
    await store.acknowledge();
    await store.acknowledge();
    expect(iap.finishTransaction).toHaveBeenCalledTimes(2);
  });

  it('settles as pending when the store never answers, and stops listening', async () => {
    const { iap, updated, failed } = fakeIap();
    const store = createStoreKitStore(iap as never, { timeoutMs: 20 });
    expect(await store.purchase(GOAL)).toEqual({ kind: 'pending' });
    expect([updated.length, failed.length]).toEqual([0, 0]);
    // A late answer changes nothing.
    expect(() => updated.forEach(listener => listener({ productId: GOAL, purchaseState: 'purchased' }))).not.toThrow();
  });

  it('says purchased with the product even when the follow-up read fails', async () => {
    const { iap, updated } = fakeIap();
    iap.getActiveSubscriptions.mockRejectedValueOnce(new Error('offline'));
    const store = createStoreKitStore(iap as never);
    const pending = store.purchase(GOAL);
    await flush();
    updated.forEach(listener => listener({ productId: GOAL, purchaseState: 'purchased' }));
    expect(await pending).toEqual({ kind: 'purchased', activeProductIds: [GOAL] });
  });

  it.each([
    ['user-cancelled', 'cancelled'],
    ['deferred-payment', 'pending'],
    ['pending', 'pending'],
    ['network-error', 'failed'],
  ])('reads the %s error as %s', async (code, kind) => {
    const { iap, failed } = fakeIap();
    const store = createStoreKitStore(iap as never);
    const pending = store.purchase(GOAL);
    await flush();
    failed.forEach(listener => listener({ code, productId: GOAL }));
    expect(await pending).toEqual({ kind });
  });

  it('reads a pending transaction (Ask to Buy) as pending, and a rejected request as its error', async () => {
    const { iap, updated } = fakeIap();
    const store = createStoreKitStore(iap as never);
    const waiting = store.purchase(GOAL);
    await flush();
    updated.forEach(listener => listener({ productId: GOAL, purchaseState: 'pending' }));
    expect(await waiting).toEqual({ kind: 'pending' });
    iap.requestPurchase.mockRejectedValueOnce({ code: 'user-cancelled' });
    expect(await store.purchase(GOAL)).toEqual({ kind: 'cancelled' });
  });

  it('restores by asking the store to re-sync, and manages through the store’s own settings', async () => {
    const { iap } = fakeIap({ active: [GOAL] });
    const store = createStoreKitStore(iap as never);
    expect(await store.restore()).toEqual([GOAL]);
    expect(iap.restorePurchases).toHaveBeenCalledTimes(1);
    await store.manage();
    expect(iap.deepLinkToSubscriptions).toHaveBeenCalledTimes(1);
    expect(outcomeForError(null)).toEqual({ kind: 'failed' });
  });
});
