import { describe, expect, it } from '@jest/globals';
import { createFakeStore } from '../fakeStore';
import { PRODUCT_IDS } from '../products';
import { StoreUnavailableError } from '../port';

/** The in-memory store jest and mock mode buy from. */
const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';
const LIGHT = 'com.maybesitter.app.sub.gmail_light.monthly';
const FULL = 'com.maybesitter.app.sub.gmail_full.monthly';

describe('the fake store', () => {
  it('sells every product with a name and a price, and reports itself as a local store', async () => {
    const store = createFakeStore();
    const products = await store.products(PRODUCT_IDS);
    expect(products.map(product => product.id)).toEqual([...PRODUCT_IDS]);
    expect(products.every(product => product.title.length > 0 && /^\$\d+\.\d\d$/.test(product.displayPrice))).toBe(true);
    expect([store.kind, store.grantsVia, store.canManage]).toEqual(['fake', 'local_report', true]);
  });

  it('holds what was bought, and answers it on restore', async () => {
    const store = createFakeStore();
    expect(await store.purchase(GOAL)).toEqual({ kind: 'purchased', activeProductIds: [GOAL] });
    expect(await store.activeProductIds()).toEqual([GOAL]);
    expect(store.unfinished).toEqual([GOAL]);
    await store.acknowledge();
    expect(store.unfinished).toEqual([]);
    expect(await store.restore()).toEqual([GOAL]);
    store.expire(GOAL);
    expect(await store.restore()).toEqual([]);
  });

  it('lets Gmail light and full replace each other, as one subscription group does', async () => {
    const store = createFakeStore({ active: [GOAL, LIGHT] });
    expect(await store.purchase(FULL)).toEqual({ kind: 'purchased', activeProductIds: [FULL, GOAL] });
  });

  it('answers what a test asks for once, then buys again', async () => {
    const store = createFakeStore();
    for (const kind of ['cancelled', 'pending', 'failed'] as const) {
      store.nextOutcome = kind;
      expect(await store.purchase(GOAL)).toEqual({ kind });
      expect(await store.activeProductIds()).toEqual([]);
    }
    expect((await store.purchase(GOAL)).kind).toBe('purchased');
    expect(await store.purchase('com.example.other')).toEqual({ kind: 'failed' });
  });

  it('throws StoreUnavailableError from every call while unreachable', async () => {
    const store = createFakeStore({ available: false });
    await expect(store.products(PRODUCT_IDS)).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.purchase(GOAL)).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.restore()).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.activeProductIds()).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});
