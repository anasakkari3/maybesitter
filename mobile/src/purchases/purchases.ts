import { Platform } from 'react-native';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiMode, localStoreKitEnabled } from '../config/env';
import { useUid } from '../api/queries';
import { syncLocalStorePurchases } from '../api/endpoints/purchases';
import type { FeatureCapabilities } from '../api/schemas/features';
import { featuresKey } from '../features/settings/featureSettings';
import { createFakeStore } from './fakeStore';
import { PRODUCT_IDS } from './products';
import type { PurchaseOutcome, PurchasePort, StoreProduct } from './port';
import { createStoreKitStore } from './storeKitStore';

/**
 * Which store this build buys from, and the hooks «الميزات» buys through
 * (payments lane, 2026-12-09).
 *
 *   - mock mode (`EXPO_PUBLIC_API_MODE=mock`, development only): the fake store;
 *   - a development iOS build with `EXPO_PUBLIC_LOCAL_STOREKIT=true`: StoreKit
 *     against the local configuration;
 *   - anything else: no store (`null`). The app shows no purchase surface at
 *     all — nothing is for sale until the store accounts exist, and a
 *     production «الميزات» looks exactly as it did.
 */
let override: PurchasePort | null | undefined;
let resolved: PurchasePort | null | undefined;

export function purchaseStore(): PurchasePort | null {
  if (override !== undefined) return override;
  if (resolved === undefined) {
    if (apiMode() === 'mock') resolved = createFakeStore();
    else if (localStoreKitEnabled() && Platform.OS === 'ios') resolved = createStoreKitStore();
    else resolved = null;
  }
  return resolved;
}

/** `undefined` returns to the build's own choice. */
export function setPurchaseStoreForTests(store: PurchasePort | null | undefined): void {
  override = store;
  resolved = undefined;
}

export interface StoreState {
  readonly products: readonly StoreProduct[];
  readonly active: readonly string[];
}

export const storeKey = (uid: string) => ['user', uid, 'store'] as const;
const purchasesKey = (uid: string) => ['user', uid, 'purchases'] as const;

/**
 * Whether any purchase, restore or report is in flight, from any offer. Every
 * offer holds its own mutation, so its own `isPending` says nothing about the
 * row next to it; this is what keeps one store sheet on screen at a time.
 */
export function usePurchasesBusy(): boolean {
  const uid = useUid();
  return useIsMutating({ mutationKey: purchasesKey(uid) }) > 0;
}

/**
 * Reports what the local store holds to the server and puts the answer in the
 * features cache, then finishes the store's open transactions. `false` when
 * the report did not land (no grant path on this server, offline, refused):
 * the purchase is the store's and stands, its transaction stays open, and the
 * screen says the features could not be updated and offers a retry.
 */
async function report(
  store: PurchasePort,
  active: readonly string[],
  uid: string,
  save: (data: FeatureCapabilities) => void,
): Promise<boolean> {
  // A store with a webhook (RevenueCat) tells the server itself.
  if (store.grantsVia === 'local_report') {
    try {
      save(await syncLocalStorePurchases(active, { asUid: uid }));
    } catch {
      // Not granted: the store keeps the transactions open, so nothing is lost.
      return false;
    }
  }
  // Granted (or granted by webhook): only now are the transactions finished.
  await store.acknowledge().catch(() => undefined);
  return true;
}

/**
 * The store's products and what it holds active. Opening «الميزات» also
 * reports what is active, so a subscription that lapsed or was cancelled in the
 * store stops granting the next time the person looks.
 */
export function useStore() {
  const uid = useUid();
  const client = useQueryClient();
  const store = purchaseStore();
  return useQuery({
    queryKey: storeKey(uid),
    enabled: store !== null && uid !== 'signed-out',
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<StoreState> => {
      const [products, active] = await Promise.all([store!.products(PRODUCT_IDS), store!.activeProductIds()]);
      await report(store!, active, uid, data => client.setQueryData(featuresKey(uid), data));
      return { products, active };
    },
  });
}

export type PurchaseResult = { readonly outcome: PurchaseOutcome; readonly synced: boolean };

/** One purchase. All purchases and restores share one scope: never two sheets at once. */
export function usePurchase() {
  const uid = useUid();
  const client = useQueryClient();
  return useMutation({
    scope: { id: `purchases:${uid}` },
    mutationKey: purchasesKey(uid),
    mutationFn: async (productId: string): Promise<PurchaseResult> => {
      const store = purchaseStore();
      if (!store) return { outcome: { kind: 'failed' }, synced: false };
      const outcome = await store.purchase(productId);
      if (outcome.kind !== 'purchased') return { outcome, synced: true };
      client.setQueryData<StoreState>(storeKey(uid), current => current && { ...current, active: outcome.activeProductIds });
      const synced = await report(store, outcome.activeProductIds, uid, data => client.setQueryData(featuresKey(uid), data));
      return { outcome, synced };
    },
  });
}

export type RestoreResult = { readonly active: readonly string[]; readonly synced: boolean };

/** «استرجاع المشتريات»: the store re-syncs, then the server hears the result. */
export function useRestorePurchases() {
  const uid = useUid();
  const client = useQueryClient();
  return useMutation({
    scope: { id: `purchases:${uid}` },
    mutationKey: purchasesKey(uid),
    mutationFn: async (): Promise<RestoreResult> => {
      const store = purchaseStore();
      if (!store) return { active: [], synced: false };
      const active = await store.restore();
      client.setQueryData<StoreState>(storeKey(uid), current => current && { ...current, active });
      const synced = await report(store, active, uid, data => client.setQueryData(featuresKey(uid), data));
      return { active, synced };
    },
  });
}

/** The report again, after one that did not land. */
export function useRetryReport() {
  const uid = useUid();
  const client = useQueryClient();
  return useMutation({
    scope: { id: `purchases:${uid}` },
    mutationKey: purchasesKey(uid),
    mutationFn: async (): Promise<boolean> => {
      const store = purchaseStore();
      if (!store) return false;
      const active = await store.activeProductIds();
      return report(store, active, uid, data => client.setQueryData(featuresKey(uid), data));
    },
  });
}
