import { StoreUnavailableError, type PurchaseOutcome, type PurchasePort, type StoreProduct } from './port';

/**
 * The iOS simulator's store: StoreKit 2 through `expo-iap`, answering from the
 * local StoreKit configuration the development scheme points at
 * (`mobile/storekit/MaybeSitter.storekit`, wired by
 * `plugins/withLocalStoreKit.js`). Nothing is charged and no Apple account is
 * used: Xcode's local store signs the transactions itself.
 *
 * Development builds only (`purchases.ts`), and the native module is
 * required lazily. `expo-iap` is linked only into a development iOS build
 * with `EXPO_PUBLIC_LOCAL_STOREKIT=true`: every other iOS build excludes it in
 * the Podfile (`plugins/withLocalStoreKit.js`), and Android excludes it in
 * `package.json` `expo.autolinking.android.exclude`.
 *
 * ── One purchase at a time ───────────────────────────────────────
 *
 * StoreKit answers a purchase through listeners, not through the promise
 * `requestPurchase` returns. `purchase` subscribes for that one product, asks,
 * and settles on the first matching answer — or, if no answer comes within
 * `PURCHASE_TIMEOUT_MS`, settles as pending, so a lost event never holds the
 * purchase scope until the app restarts.
 *
 * The transaction is **not** finished here. The server learns of it from the
 * app's report (`grantsVia: 'local_report'`); only once that report lands does
 * `acknowledge()` finish it. A purchase the server never heard of stays
 * unfinished, and StoreKit keeps it as an active entitlement and delivers it
 * again, so the next report (on opening «الميزات», or the retry) still grants it.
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

/** Long enough to read the sheet and authenticate; short enough that a lost event is not a frozen screen. */
export const PURCHASE_TIMEOUT_MS = 3 * 60_000;

export function outcomeForError(error: PurchaseError | null | undefined): PurchaseOutcome {
  const code = String(error?.code ?? '');
  if (CANCELLED.has(code)) return { kind: 'cancelled' };
  if (PENDING.has(code)) return { kind: 'pending' };
  return { kind: 'failed' };
}

export function createStoreKitStore(
  iap: ExpoIap | null = loadExpoIap(),
  options: { readonly timeoutMs?: number } = {},
): PurchasePort {
  let connected: Promise<void> | null = null;
  const timeoutMs = options.timeoutMs ?? PURCHASE_TIMEOUT_MS;
  /** Bought, not yet finished: waiting for the server to grant them. */
  const unfinished = new Map<string, Purchase>();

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
          clearTimeout(timer);
          updated.remove();
          failed.remove();
          resolve(outcome);
        };
        const timer = setTimeout(() => settle({ kind: 'pending' }), timeoutMs);
        const updated = iap!.purchaseUpdatedListener((purchase: Purchase) => {
          if (purchase.productId !== productId) return;
          if (purchase.purchaseState === 'pending') { settle({ kind: 'pending' }); return; }
          unfinished.set(purchase.productId, purchase);
          void activeProductIds()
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

    async acknowledge(): Promise<void> {
      for (const [id, purchase] of Array.from(unfinished)) {
        try {
          await iap!.finishTransaction({ purchase, isConsumable: false });
          unfinished.delete(id);
        } catch {
          // Stays unfinished; StoreKit delivers it again and the next report retries.
        }
      }
    },
  };
}
