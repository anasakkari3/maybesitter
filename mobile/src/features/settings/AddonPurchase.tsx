import React, { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { Pill, Txt } from '../../ui/primitives';
import { Notice, SectionLabel, Tag, TextLink } from '../../ui/chrome';
import { LiveRegion } from '../../ui/liveRegion';
import { useAnnounceOnIos } from '../../ui/announce';
import { fill } from '../../i18n/strings';
import { isolateAuto } from '../../i18n/bidi';
import type { FeatureCapability } from '../../api/schemas/features';
import { PRODUCTS } from '../../purchases/products';
import type { StoreProduct } from '../../purchases/port';
import {
  purchaseStore, usePurchase, usePurchasesBusy, useRestorePurchases, useRetryReport, useStore,
} from '../../purchases/purchases';

/**
 * Buying an add-on, inside «الميزات» (payments lane, 2026-12-09).
 *
 * Two pieces, both drawn only when this build has a store (`purchaseStore()`
 * is not `null` — mock mode and the simulator's local StoreKit today):
 *
 *   - `AddonOffers`, under a feature's row: each product homed there
 *     (`offersByFeature`), with
 *     the store's own name and price, and «اشتراك»; or «الاشتراك مفعّل» for
 *     the one already held.
 *   - `PurchaseTerms`, at the top of the screen: how renewal works and where
 *     to cancel, read before the first offer.
 *   - `PurchasesSection`, after the add-ons: «استرجاع المشتريات»; the store's own
 *     subscription settings; and, when the store cannot be reached, a plain
 *     notice with a retry instead of offers that cannot work.
 *
 * No urgency, no pre-selected plan, no countdown, no "best value": one price,
 * one verb, and the way out next to it. Closing the store's sheet is not an
 * error and says nothing.
 */

/**
 * Where each product is offered: under the first listed feature it raises that
 * the person has not switched off. One subscription can raise two features
 * (Memory Plus: learning and translation); it is offered once, not twice.
 * Buying what the person switched off is not an offer, it is a nag, so a
 * product whose features are all off is not offered at all.
 */
export function offersByFeature(features: readonly FeatureCapability[]): ReadonlyMap<string, readonly string[]> {
  const homes = new Map<string, string[]>();
  for (const product of PRODUCTS) {
    const home = features.find(feature => product.features.includes(feature.id) && feature.reason !== 'user_off');
    if (home) homes.set(home.id, [...(homes.get(home.id) ?? []), product.productId]);
  }
  return homes;
}

export function AddonOffers({ featureId, productIds }: { featureId: string; productIds: readonly string[] }) {
  const store = useStore();
  if (purchaseStore() === null || productIds.length === 0 || store.status !== 'success') return null;
  const offered = productIds
    .map(id => store.data.products.find(product => product.id === id))
    .filter((product): product is StoreProduct => product !== undefined);
  if (offered.length === 0) return null;
  return (
    <View testID={`feature-${featureId}-offers`} style={{ gap: 10, alignSelf: 'stretch' }}>
      {offered.map(product => (
        <Offer key={product.id} product={product} active={store.data.active.includes(product.id)} />
      ))}
    </View>
  );
}

type Note = 'purchasePending' | 'purchaseFailed' | 'purchaseNotUpdated';

function Offer({ product, active }: { product: StoreProduct; active: boolean }) {
  const { t, p } = useApp();
  const purchase = usePurchase();
  const retry = useRetryReport();
  const [note, setNote] = useState<Note | null>(null);
  const busy = purchase.isPending && purchase.variables === product.id;
  // The store's sheet takes over the screen; the line before it says what is happening.
  useAnnounceOnIos(busy ? t.purchaseBusy : null);
  useAnnounceOnIos(note ? t[note] : null);
  // One store sheet at a time, whichever row opened it (or a restore).
  const blocked = usePurchasesBusy();
  const testID = `offer-${product.id}`;
  const name = isolateAuto(product.title);
  const price = fill(t.purchasePerMonth, { price: isolateAuto(product.displayPrice) });

  const buy = () => {
    if (blocked) return;
    setNote(null);
    purchase.mutateAsync(product.id).then(({ outcome, synced }) => {
      if (outcome.kind === 'cancelled') return;
      if (outcome.kind === 'pending') setNote('purchasePending');
      else if (outcome.kind === 'failed') setNote('purchaseFailed');
      else if (!synced) setNote('purchaseNotUpdated');
    }, () => setNote('purchaseFailed'));
  };
  const resend = () => {
    retry.mutateAsync().then(ok => setNote(ok ? null : 'purchaseNotUpdated'), () => setNote('purchaseNotUpdated'));
  };

  return (
    <View testID={testID} style={{ gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: p.ln, alignItems: 'flex-start' }}>
      <View style={{ gap: 2, alignItems: 'flex-start' }}>
        <Txt size={15} weight={600} color={p.tx} testID={`${testID}-name`}>{name}</Txt>
        <Txt size={13} color={p.mu} testID={`${testID}-price`}>{price}</Txt>
      </View>
      {active ? (
        <Tag kind="saved" label={t.purchaseActive} testID={`${testID}-active`} />
      ) : (
        // Wraps at large text sizes, so the pill and its progress line never clip.
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          {/* Outline, not filled: an option inside a settings list, never the loudest thing on the screen. */}
          <Pill
            testID={`${testID}-buy`}
            kind="outline"
            label={t.purchaseSubscribe}
            accessibilityLabel={fill(t.purchaseSubscribeA11y, { name, price: isolateAuto(product.displayPrice) })}
            size={15}
            disabled={blocked}
            onPress={buy}
          />
          {/* A live region (TalkBack) mounted before the purchase, so the line is heard when it arrives. */}
          <LiveRegion testID={`${testID}-busy-live`}>
            {busy ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} testID={`${testID}-busy`}>
                <ActivityIndicator color={p.ac} />
                <Txt size={13} color={p.mu}>{t.purchaseBusy}</Txt>
              </View>
            ) : null}
          </LiveRegion>
        </View>
      )}
      {/* Mounted before anything happens, so a screen reader hears the line arrive. */}
      <LiveRegion testID={`${testID}-note-live`}>
        {note ? (
          <View style={{ gap: 2, alignItems: 'flex-start' }}>
            <Txt size={13} color={note === 'purchasePending' ? p.mu : p.wm} testID={`${testID}-note`}>{t[note]}</Txt>
            {note === 'purchaseNotUpdated' ? (
              <TextLink label={t.errorsRetry} onPress={resend} size={13} role="button" testID={`${testID}-resend`} />
            ) : null}
          </View>
        ) : null}
      </LiveRegion>
    </View>
  );
}

/**
 * How the subscriptions renew and where to cancel, said at the top of
 * «الميزات» — above the first offer, so it is read before any «اشتراك».
 * Only where this build has a store.
 */
export function PurchaseTerms() {
  const { t, p } = useApp();
  if (purchaseStore() === null) return null;
  return (
    <Txt role="supporting" size={13} color={p.mu} testID="purchases-renew-note" style={{ paddingHorizontal: 4 }}>
      {t.purchaseRenewNote}
    </Txt>
  );
}

type RestoreNote = 'purchaseRestored' | 'purchaseNothingToRestore' | 'purchaseNotUpdated' | 'purchaseStoreUnavailable';

export function PurchasesSection() {
  const { t, p } = useApp();
  const store = useStore();
  const restore = useRestorePurchases();
  const [note, setNote] = useState<RestoreNote | null>(null);
  useAnnounceOnIos(note ? t[note] : null);
  const port = purchaseStore();
  if (port === null) return null;

  const onRestore = () => {
    if (restore.isPending) return;
    setNote(null);
    restore.mutateAsync().then(({ active, synced }) => {
      if (!synced) setNote('purchaseNotUpdated');
      else setNote(active.length > 0 ? 'purchaseRestored' : 'purchaseNothingToRestore');
    }, () => setNote('purchaseStoreUnavailable'));
  };

  return (
    <>
      <SectionLabel testID="purchases-label">{t.purchaseSectionTitle}</SectionLabel>
      <View testID="purchases" style={{ gap: 8, paddingHorizontal: 4 }}>
        {store.isPending ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }} testID="purchases-loading">
            <ActivityIndicator color={p.ac} />
            <Txt size={13} color={p.mu}>{t.purchaseLoading}</Txt>
          </View>
        ) : store.isError ? (
          <Notice
            testID="purchases-unavailable"
            text={t.purchaseStoreUnavailable}
            action={t.errorsRetry}
            actionTestID="purchases-unavailable-retry"
            onAction={() => void store.refetch()}
          />
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16 }}>
          {restore.isPending ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }} testID="purchases-restoring">
              <ActivityIndicator color={p.ac} />
              <Txt size={13} color={p.mu}>{t.purchaseRestoring}</Txt>
            </View>
          ) : (
            <TextLink label={t.purchaseRestore} onPress={onRestore} size={14} role="button" testID="purchases-restore" />
          )}
          {port.canManage && store.isSuccess ? (
            <TextLink label={t.purchaseManage} onPress={() => void port.manage().catch(() => undefined)} size={14} testID="purchases-manage" />
          ) : null}
        </View>
        <LiveRegion testID="purchases-note-live">
          {note ? (
            <Txt size={13} color={note === 'purchaseRestored' || note === 'purchaseNothingToRestore' ? p.mu : p.wm} testID="purchases-note">
              {t[note]}
            </Txt>
          ) : null}
        </LiveRegion>
      </View>
    </>
  );
}
