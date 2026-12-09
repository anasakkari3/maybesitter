import { StoreUnavailableError, type PurchaseOutcome, type PurchasePort, type StoreProduct } from './port';

/**
 * The iOS simulator's store: StoreKit 2 through `expo-iap`, answering from the
 * local StoreKit configuration the development scheme points at
 * (`mobile/storekit/MaybeSitter.storekit`, wired by
 * `plugins/withLocalStoreKit.js`). Nothing is charged and no Apple account is
 * used: Xcode's local store signs the transactions itself.
 *
 * Development builds only (`selectStore.ts`), and the native module is
 * required lazily, so jest and Android — where `expo-iap` is not linked
 * (`package.json` `expo.autolinking.android.exclude`) — never load it.
 *
 * ── One purchase at a time ───────────────────────────────────────
 *
 * StoreKit answers a purchase through listeners, not through the promise
 * `requestPurchase` returns. `purchase` subscribes for that one product, asks,
 * and settles on the first matching answer. A transaction is finished after
 * the purchase is read; the server learns of it from the app's report
 * (`grantsVia: 'local_report'`), which is all a local store can offer.
 */
type ExpoIap = typeof import('expo-iap');
type Purchase = import('expo-iap').Purchase;
/** The listener's error shape: only the code and the product are read. */
type PurchaseError = { readonly code?: unknown; readonly productId?: string | null | undefined };

export function loadExpoIap(): ExpoIap | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-iap') as ExpoIap;
  } catch {
    return null;
  }
}

/** Purchase error codes that mean "not now", not "broken". */
const CANCELLED = new Set(['user-cancelled']);
const PENDING = new Set(['deferred-payment', 'pending']);

export function outcomeForError(error: PurchaseError | null | undefined): PurchaseOutcome {
  const code = String(error?.code ?? '');
  if (CANCELLED.has(code)) return { kind: 'cancelled' };
  if (PENDING.has(code)) return { kind: 'pending' };
  return { kind: 'failed' };
}

export function createStoreKitStore(iap: ExpoIap | null = loadExpoIap()): PurchasePort {
  let connected: Promise<void> | null = null;

  const connect = (): Promise<void> => {
    if (!iap) return Promise.reject(new StoreUnavailableError());
    connected ??= iap.initConnection().then(ok => {
      if (ok === false) throw new StoreUnavailableError();
    }).catch(error => {
      connected = null;
      throw error instanceof StoreUnavailableError ? error : new StoreUnavailableError();
    });
    return connected;
  };

  const activeProductIds = async (): Promise<string[]> => {
    await connect();
    try {
      const subscriptions = await iap!.getActiveSubscriptions();
      return Array.from(new Set(subscriptions.filter(sub => sub.isActive).map(sub => sub.productId))).sort();
    } catch {
      throw new StoreUnavailableError();
    }
  };

  return {
    kind: 'storekit',
    grantsVia: 'local_report',
    canManage: true,

    async products(ids): Promise<StoreProduct[]> {
      await connect();
      let found;
      try {
        found = await iap!.fetchProducts({ skus: [...ids], type: 'subs' });
      } catch {
        throw new StoreUnavailableError();
      }
      return (found ?? []).map(product => ({
        id: product.id,
        title: product.displayName || product.title,
        displayPrice: product.displayPrice,
      }));
    },

    async purchase(productId): Promise<PurchaseOutcome> {
      await connect();
      return new Promise<PurchaseOutcome>(resolve => {
        let settled = false;
        const settle = (outcome: PurchaseOutcome) => {
          if (settled) return;
          settled = true;
          updated.remove();
          failed.remove();
          resolve(outcome);
        };
        const updated = iap!.purchaseUpdatedListener((purchase: Purchase) => {
          if (purchase.productId !== productId) return;
          if (purchase.purchaseState === 'pending') { settle({ kind: 'pending' }); return; }
          void iap!.finishTransaction({ purchase, isConsumable: false })
            .catch(() => undefined)
            .then(() => activeProductIds())
            // The store took the money even if the follow-up read fails; say
            // purchased with what we know rather than "failed".
            .catch(() => [productId])
            .then(active => settle({ kind: 'purchased', activeProductIds: active.includes(productId) ? active : [...active, productId].sort() }));
        });
        const failed = iap!.purchaseErrorListener((error: PurchaseError) => {
          if (error.productId && error.productId !== productId) return;
          settle(outcomeForError(error));
        });
        iap!.requestPurchase({ request: { apple: { sku: productId } }, type: 'subs' })
          .catch((error: unknown) => settle(outcomeForError(error as PurchaseError)));
      });
    },

    async restore(): Promise<string[]> {
      await connect();
      try {
        await iap!.restorePurchases();
      } catch {
        throw new StoreUnavailableError();
      }
      return activeProductIds();
    },

    activeProductIds,

    async manage(): Promise<void> {
      await connect();
      await iap!.deepLinkToSubscriptions({});
    },
  };
}
