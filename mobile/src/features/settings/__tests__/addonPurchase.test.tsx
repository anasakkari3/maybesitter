/**
 * Buying an add-on inside «الميزات» (payments lane, 2026-12-09), against the
 * fake store: offers under the rows they raise, a purchase that unlocks the
 * feature, the store's pending / failed / cancelled answers, a report that did
 * not land, restore, the store that cannot be reached — and a build with no
 * store (production today), which shows nothing new at all.
 *
 * Copy is read from the locale files, never written here: the copy guards
 * scan test files too. RNTL v14: `render()` and `fireEvent` are awaited.
 */
import React from 'react';
import { AccessibilityInfo, Text } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppProvider, useApp } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { FeaturesSettingsScreen } from '../FeaturesSettingsScreen';
import * as featuresEndpoints from '../../../api/endpoints/features';
import { NetworkError } from '../../../api/errors';
import type { FeatureCapabilities, FeatureCapability } from '../../../api/schemas/features';
import * as purchasesEndpoints from '../../../api/endpoints/purchases';
import { createFakeStore } from '../../../purchases/fakeStore';
import { PRODUCTS } from '../../../purchases/products';
import { isolateAuto } from '../../../i18n/bidi';
import { setPurchaseStoreForTests } from '../../../purchases/purchases';
import type { PurchasePort } from '../../../purchases/port';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import enforceFixture from '../../../api/__fixtures__/capabilities.features.enforce.json';
import trialFixture from '../../../api/__fixtures__/capabilities.features.trial.json';

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const USER: AuthUser = { uid: 'features-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };

const enforce = enforceFixture as FeatureCapabilities;

function withFeature(body: FeatureCapabilities, id: string, over: Partial<FeatureCapability>): FeatureCapabilities {
  return { ...body, features: body.features.map(feature => (feature.id === id ? { ...feature, ...over } : feature)) };
}

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
});

afterEach(async () => {
  await cleanup();
  // A real macrotask: a write still settling when the tree comes down leaves
  // React work in flight, and RNTL v14's next `render` then mounts nothing.
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  setPurchaseStoreForTests(undefined);
});

function Probe() {
  const { s } = useApp();
  return <Text testID="probe-screen">{s.screen}</Text>;
}

async function show(node: React.ReactNode) {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>{node}<Probe /></QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}


const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';
const LIGHT = 'com.maybesitter.app.sub.gmail_light.monthly';
const FULL = 'com.maybesitter.app.sub.gmail_full.monthly';
const MEMORY = 'com.maybesitter.app.sub.memory_plus.monthly';

/** The list the screen opened on; the server's later answers start from it. */
let served: FeatureCapabilities = enforce;

/** What the server's grant path answers: the list with every covered feature bought, a switched-off one left off. */
function granted(ids: readonly string[]): FeatureCapabilities {
  const covered = new Set(PRODUCTS.filter(product => ids.includes(product.productId)).flatMap(product => product.features));
  return {
    ...served,
    features: served.features.map(feature => (covered.has(feature.id) && feature.reason !== 'user_off' ? { ...feature, enabled: true, reason: 'entitled' } : feature)),
  };
}

let reports: (readonly string[])[] = [];

function serverAnswers(fail: 'never' | 'always' | 'once' = 'never') {
  let failures = fail === 'once' ? 1 : fail === 'always' ? Infinity : 0;
  reports = [];
  jest.spyOn(purchasesEndpoints, 'syncLocalStorePurchases').mockImplementation(async (ids) => {
    reports.push([...ids]);
    if (failures > 0) {
      failures -= 1;
      throw new NetworkError('offline');
    }
    return granted(ids);
  });
}

async function showWithStore(store: PurchasePort | null, body: FeatureCapabilities = enforce) {
  setPurchaseStoreForTests(store);
  served = body;
  jest.spyOn(featuresEndpoints, 'getFeatures').mockResolvedValue(body);
  await show(<FeaturesSettingsScreen onBack={() => {}} />);
  await waitFor(() => expect(screen.queryByTestId('feature-assistant')).not.toBeNull());
}

const statusOf = (id: string) => screen.getByTestId(`feature-${id}-status`).props.children;

describe('a build with no store (production today)', () => {
  it('shows no offers, no subscriptions section, and never reports', async () => {
    serverAnswers();
    await showWithStore(null);
    expect(screen.queryByTestId('purchases-label')).toBeNull();
    expect(screen.queryByTestId('purchases-renew-note')).toBeNull();
    expect(screen.queryByTestId('purchases-restore')).toBeNull();
    expect(screen.queryByTestId('feature-memory_translation-offers')).toBeNull();
    expect(screen.queryByTestId(`offer-${GOAL}`)).toBeNull();
    expect(reports).toEqual([]);
  });
});

describe('the offers', () => {
  it('sits under the rows they raise, with the store’s own name and price, and the renewal said before any purchase', async () => {
    serverAnswers();
    await showWithStore(createFakeStore());
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}`)).toBeTruthy());
    expect(screen.getByTestId('feature-goal_plans-offers')).toContainElement(screen.getByTestId(`offer-${GOAL}`));
    expect(screen.getByTestId('feature-gmail_reading-offers')).toContainElement(screen.getByTestId(`offer-${LIGHT}`));
    expect(screen.getByTestId('feature-gmail_reading-offers')).toContainElement(screen.getByTestId(`offer-${FULL}`));
    expect(screen.queryByTestId('feature-football-offers')).toBeNull();
    // One subscription that raises two features is offered once, under the first.
    expect(screen.getByTestId('feature-memory_learning-offers')).toContainElement(screen.getByTestId(`offer-${MEMORY}`));
    expect(screen.queryByTestId('feature-memory_translation-offers')).toBeNull();
    // Prices and names are the store's, isolated so a Latin price sits whole in Arabic.
    const price = isolateAuto('$0.99');
    expect(screen.getByTestId(`offer-${GOAL}-price`).props.children).toBe(en.purchasePerMonth.replace('{price}', price));
    const buy = screen.getByTestId(`offer-${GOAL}-buy`);
    expect(buy.props.accessibilityLabel).toBe(en.purchaseSubscribeA11y.replace('{name}', isolateAuto('Goal plans')).replace('{price}', price));
    expect(screen.getByTestId('purchases-renew-note').props.children).toBe(en.purchaseRenewNote);
    // Renewal and cancelling are read before the first offer, the core's included.
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('"purchases-renew-note"')).toBeGreaterThan(-1);
    expect(tree.indexOf('"purchases-renew-note"')).toBeLessThan(tree.indexOf('"offer-'));
    // Restore acts in place; managing goes to the store.
    expect(screen.getByTestId('purchases-restore').props.accessibilityRole).toBe('button');
    expect(screen.getByTestId('purchases-manage').props.accessibilityRole).toBe('link');
    // Opening the screen reported what the store holds (nothing yet).
    expect(reports).toEqual([[]]);
  });

  it('hides the offers for an add-on the person switched off, and moves a shared one to the row still on', async () => {
    serverAnswers();
    const body = withFeature(withFeature(enforce, 'goal_plans', { enabled: false, reason: 'user_off' }), 'memory_learning', { enabled: false, reason: 'user_off' });
    await showWithStore(createFakeStore(), body);
    await waitFor(() => expect(screen.getByTestId(`offer-${MEMORY}`)).toBeTruthy());
    expect(screen.queryByTestId(`offer-${GOAL}`)).toBeNull();
    expect(screen.getByTestId('feature-memory_translation-offers')).toContainElement(screen.getByTestId(`offer-${MEMORY}`));
  });

  it('stays during the first-month trial: the month is free, buying is still there', async () => {
    serverAnswers();
    await showWithStore(createFakeStore(), trialFixture as FeatureCapabilities);
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}`)).toBeTruthy());
    expect(screen.getByTestId('features-trial')).toBeTruthy();
    expect(statusOf('goal_plans')).toBe(en.featuresStatusOn);
    expect(screen.getByTestId('feature-goal_plans-offers')).toContainElement(screen.getByTestId(`offer-${GOAL}`));
    expect(screen.getByTestId('feature-gmail_reading-offers')).toContainElement(screen.getByTestId(`offer-${LIGHT}`));
    expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy();
  });

  it('shows a subscription the store already holds as active, with nothing to buy', async () => {
    serverAnswers();
    await showWithStore(createFakeStore({ active: [MEMORY] }));
    await waitFor(() => expect(screen.getByTestId(`offer-${MEMORY}-active`)).toBeTruthy());
    expect(screen.queryByTestId(`offer-${MEMORY}-buy`)).toBeNull();
    // The report on opening unlocked it: the list redrew from the server's answer.
    await waitFor(() => expect(statusOf('memory_translation')).toBe(en.featuresStatusOn));
    expect(reports).toEqual([[MEMORY]]);
  });
});

describe('buying', () => {
  it('unlocks the feature: the store sells, the server hears, the row says it is on', async () => {
    serverAnswers();
    await showWithStore(createFakeStore());
    await waitFor(() => expect(screen.getByTestId(`offer-${MEMORY}-buy`)).toBeTruthy());
    expect(statusOf('memory_translation')).toBe(en.featuresStatusNeedsSubscription);
    await fireEvent.press(screen.getByTestId(`offer-${MEMORY}-buy`));
    await waitFor(() => expect(screen.getByTestId(`offer-${MEMORY}-active`)).toBeTruthy());
    expect(statusOf('memory_translation')).toBe(en.featuresStatusOn);
    expect(reports.at(-1)).toEqual([MEMORY]);
    expect(screen.queryByTestId(`offer-${MEMORY}-note`)).toBeNull();
  });

  it('says it is subscribing while the store’s sheet is up, to a screen reader too', async () => {
    serverAnswers();
    const store = createFakeStore();
    const buy = store.purchase.bind(store);
    let release: () => void = () => {};
    store.purchase = (id: string) => new Promise(resolve => { release = () => resolve(buy(id)); });
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`offer-${GOAL}-buy`));
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-busy`)).toBeTruthy());
    expect(screen.getByTestId(`offer-${GOAL}-busy-live`)).toContainElement(screen.getByTestId(`offer-${GOAL}-busy`));
    expect(announce).toHaveBeenCalledWith(en.purchaseBusy);
    // One store sheet at a time: every other offer waits.
    expect(screen.getByTestId(`offer-${MEMORY}-buy`)).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-active`)).toBeTruthy());
  });

  const answers: ['pending' | 'failed', 'purchasePending' | 'purchaseFailed'][] = [
    ['pending', 'purchasePending'],
    ['failed', 'purchaseFailed'],
  ];
  it.each(answers)('says so when the store answers %s, and unlocks nothing', async (kind, key) => {
    serverAnswers();
    const store = createFakeStore();
    store.nextOutcome = kind;
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`offer-${GOAL}-buy`));
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-note`).props.children).toBe(en[key]));
    expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy();
    expect(reports).toEqual([[]]);
  });

  it('says nothing when the person closes the store’s sheet', async () => {
    serverAnswers();
    const store = createFakeStore();
    store.nextOutcome = 'cancelled';
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`offer-${GOAL}-buy`));
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-buy`).props.accessibilityState?.disabled).toBeFalsy());
    expect(screen.queryByTestId(`offer-${GOAL}-note`)).toBeNull();
  });

  it('keeps the purchase when the server did not hear it, says the features are not updated, and retries', async () => {
    serverAnswers();
    const store = createFakeStore();
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-buy`)).toBeTruthy());
    serverAnswers('once');
    await fireEvent.press(screen.getByTestId(`offer-${GOAL}-buy`));
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-note`).props.children).toBe(en.purchaseNotUpdated));
    // The query cache notifies on its own tick (TanStack batches with a timer), so wait for it.
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}-active`)).toBeTruthy());
    expect(statusOf('goal_plans')).toBe(en.featuresStatusOn); // free allowance still on; not yet entitled
    // Not granted, so the store's transaction stays open: nothing is lost.
    expect(store.unfinished).toEqual([GOAL]);
    await fireEvent.press(screen.getByTestId(`offer-${GOAL}-resend`));
    await waitFor(() => expect(screen.queryByTestId(`offer-${GOAL}-note`)).toBeNull());
    expect(reports).toEqual([[GOAL], [GOAL]]);
    // Granted on the retry; only now is it finished.
    await waitFor(() => expect(store.unfinished).toEqual([]));
  });
});

describe('restore and the store’s own settings', () => {
  it('restores what the store holds and says so; says when there is nothing', async () => {
    serverAnswers();
    const store = createFakeStore();
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId('purchases-restore')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('purchases-restore'));
    await waitFor(() => expect(screen.getByTestId('purchases-note').props.children).toBe(en.purchaseNothingToRestore));

    await store.purchase(MEMORY);
    await fireEvent.press(screen.getByTestId('purchases-restore'));
    await waitFor(() => expect(screen.getByTestId('purchases-note').props.children).toBe(en.purchaseRestored));
    await waitFor(() => expect(statusOf('memory_translation')).toBe(en.featuresStatusOn));
    await waitFor(() => expect(screen.getByTestId(`offer-${MEMORY}-active`)).toBeTruthy());
  });

  it('says the features were not updated when the server did not hear the restore', async () => {
    serverAnswers();
    await showWithStore(createFakeStore({ active: [GOAL] }));
    await waitFor(() => expect(screen.getByTestId('purchases-restore')).toBeTruthy());
    serverAnswers('always');
    await fireEvent.press(screen.getByTestId('purchases-restore'));
    await waitFor(() => expect(screen.getByTestId('purchases-note').props.children).toBe(en.purchaseNotUpdated));
  });

  it('opens the store’s subscription settings', async () => {
    serverAnswers();
    const store = createFakeStore();
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId('purchases-manage')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('purchases-manage'));
    expect(store.manageCalls).toBe(1);
  });
});

describe('a store that cannot be reached', () => {
  it('says so plainly, offers nothing it cannot sell, and retries', async () => {
    serverAnswers();
    await showWithStore(createFakeStore({ available: false }));
    await waitFor(() => expect(screen.getByTestId('purchases-unavailable')).toBeTruthy());
    expect(screen.getByText(en.purchaseStoreUnavailable)).toBeTruthy();
    expect(screen.queryByTestId(`offer-${GOAL}`)).toBeNull();
    expect(screen.queryByTestId('purchases-manage')).toBeNull();
    expect(reports).toEqual([]);
    await fireEvent.press(screen.getByTestId('purchases-unavailable-retry'));
    await waitFor(() => expect(screen.getByTestId('purchases-unavailable')).toBeTruthy());
  });

  it('a restore that cannot reach the store says the store is unavailable', async () => {
    serverAnswers();
    const store = createFakeStore();
    await showWithStore(store);
    await waitFor(() => expect(screen.getByTestId('purchases-restore')).toBeTruthy());
    store.available = false;
    await fireEvent.press(screen.getByTestId('purchases-restore'));
    await waitFor(() => expect(screen.getByTestId('purchases-note').props.children).toBe(en.purchaseStoreUnavailable));
  });
});

describe('in Arabic', () => {
  it('reads the section and the verb from the Arabic copy', async () => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'ar');
    serverAnswers();
    await showWithStore(createFakeStore());
    await waitFor(() => expect(screen.getByTestId('purchases-label').props.children).toBe(ar.purchaseSectionTitle));
    await waitFor(() => expect(screen.getByTestId(`offer-${GOAL}`)).toBeTruthy());
    expect(screen.getByTestId(`offer-${GOAL}-buy`)).toHaveTextContent(ar.purchaseSubscribe);
    expect(screen.getByTestId('purchases-renew-note').props.children).toBe(ar.purchaseRenewNote);
  });
});
