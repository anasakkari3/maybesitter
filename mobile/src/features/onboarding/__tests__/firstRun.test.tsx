/**
 * The first run: sign-in → one screen → the capture chat (2026-12).
 *
 * ── The claims these tests hold ──────────────────────────────────
 *
 *  1. Somebody this phone and this account know nothing about sees the one
 *     screen, and cannot reach the app around it.
 *  2. The disclosure is there in full, analytics starts off, and no
 *     recommendations consent is ever recorded: nobody was asked.
 *  3. Start goes straight into the capture chat, once. A relaunch, a
 *     sign-out and sign-in, or a server that never heard, do not replay it.
 *  4. A second person on the same phone does see it.
 *  5. The server not hearing that it finished never holds anybody up.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import { NetworkError, NotFoundError } from '../../../api/errors';
import { ApiProvider } from '../../../api/ui/ApiProvider';
import { AppProvider, useApp } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import type { AuthUser } from '../../../auth/types';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { stripIsolates } from '../../../i18n/bidi';
import { OnboardingGate } from '../OnboardingGate';
import { ONBOARDING_STORAGE_KEY } from '../../../lib/deviceSettings/onboardingProgress';
import { isCompletionPending } from '../../../lib/deviceSettings/onboardingCompletion';
import { resetCompletionForTests } from '../onboardingCompletion';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import he from '../../../i18n/locales/he.json';
import * as consentEndpoints from '../../../api/endpoints/consents';
import * as trustEndpoints from '../../../api/endpoints/trust';
import * as analyticsEndpoints from '../../../api/endpoints/analytics';
import * as textScale from '../../../theme/textScale';

const USER: AuthUser = { uid: 'first-person', email: 'a@example.com', emailVerified: true, displayName: null, providerIds: ['password'] };
const OTHER: AuthUser = { ...USER, uid: 'second-person', email: 'b@example.com' };
const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const never = { state: 'declined' as const, version: 'v', changedAt: '', asked: false };
const CONSENTS = {
  aiProcessing: never, recommendations: never,
  currentVersions: { aiProcessing: 'v', recommendations: 'v' },
};
/** An account that answered the old consent screen. */
const ASKED = { ...CONSENTS, recommendations: { ...never, changedAt: '2026-10-03T09:00:00.000Z', asked: true } };

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
let getConsents: jest.SpiedFunction<typeof consentEndpoints.getConsents>;
let putRecommendationConsent: jest.SpiedFunction<typeof consentEndpoints.putRecommendationConsent>;
let postCompleted: jest.SpiedFunction<typeof consentEndpoints.postOnboardingCompleted>;
let updateTrust: jest.SpiedFunction<typeof trustEndpoints.updateTrust>;
let recordAnalyticsEvent: jest.SpiedFunction<typeof analyticsEndpoints.recordAnalyticsEvent>;

beforeEach(async () => {
  await AsyncStorage.clear();
  resetCompletionForTests();
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  getConsents = jest.spyOn(consentEndpoints, 'getConsents').mockResolvedValue(CONSENTS);
  putRecommendationConsent = jest.spyOn(consentEndpoints, 'putRecommendationConsent').mockResolvedValue({} as never);
  postCompleted = jest.spyOn(consentEndpoints, 'postOnboardingCompleted').mockResolvedValue({});
  updateTrust = jest.spyOn(trustEndpoints, 'updateTrust').mockResolvedValue({} as never);
  recordAnalyticsEvent = jest.spyOn(analyticsEndpoints, 'recordAnalyticsEvent').mockResolvedValue({} as never);
});

afterEach(async () => {
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

type Node = { props?: { style?: unknown }; children?: (Node | string)[] | null };
/** Every line on screen, without the direction marks put round it. */
function words(node: Node | string | null): string {
  if (!node) return '';
  if (typeof node === 'string') return stripIsolates(node);
  return (node.children ?? []).map(words).join('');
}

/** The app, saying only where it is and whether this is the first run. */
function TheApp() {
  const { s } = useApp();
  return <Text testID="the-app">{`${s.screen}${s.firstRun ? ' first' : ''}`}</Text>;
}

async function mount() {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <ApiProvider client={client}>
            <OnboardingGate><TheApp /></OnboardingGate>
          </ApiProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}

const theScreen = () => screen.queryByTestId('onboarding-first');
const theApp = () => screen.queryByTestId('the-app');
const where = () => String(theApp()!.props.children);
const onScreen = () => waitFor(() => expect(theScreen()).not.toBeNull());
const inApp = () => waitFor(() => expect(theApp()).not.toBeNull());
const start = () => fireEvent.press(screen.getByLabelText(en.obDone));

describe('who sees the screen', () => {
  it('somebody new does, and cannot reach the app around it', async () => {
    await mount();
    await onScreen();
    expect(theApp()).toBeNull();
    expect(screen.queryByText(en.onbPromise)).not.toBeNull();
    expect(screen.queryByText(en.onbDecide)).not.toBeNull();
  });

  it('a finished phone does not, and lands on Today rather than in capture', async () => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, 'done');
    await mount();
    await inApp();
    expect(where()).toBe('today');
  });

  it.each(['routine', 'about', 'notifications'])('a phone an older build left on "%s" does not', async (step) => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, step);
    await mount();
    await inApp();
    expect(theScreen()).toBeNull();
  });

  it('a phone an older build left on "consent" does', async () => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, 'consent');
    await mount();
    await onScreen();
  });

  it.each([
    ['onboardingCompleted', { ...CONSENTS, onboardingCompleted: true }],
    ['the old consent answer', ASKED],
    ['the old answer, whatever the new field says', { ...ASKED, onboardingCompleted: false }],
  ])('an account done by %s does not, on a new phone', async (_name, view) => {
    getConsents.mockResolvedValue(view);
    await mount();
    await inApp();
    expect(where()).toBe('today');
    await waitFor(async () => expect(await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe('done'));
  });

  it('an account the server says is not done does', async () => {
    getConsents.mockResolvedValue({ ...CONSENTS, onboardingCompleted: false });
    await mount();
    await onScreen();
  });
});

describe('while the server is asked', () => {
  it('never flashes the screen at somebody who finished', async () => {
    let answer: (value: typeof ASKED) => void = () => {};
    getConsents.mockReturnValue(new Promise(resolve => { answer = resolve; }) as never);
    await mount();
    await waitFor(() => expect(screen.queryByTestId('onboarding-loading')).not.toBeNull());
    expect(theScreen()).toBeNull();
    await act(async () => answer(ASKED));
    await inApp();
  });

  it('shows the screen when the server cannot be reached', async () => {
    getConsents.mockRejectedValue(new NetworkError('no signal'));
    await mount();
    await onScreen();
    expect(theApp()).toBeNull();
  });

  it('does not hold on a blank view while the phone is offline', async () => {
    onlineManager.setOnline(false);
    try {
      await mount();
      await onScreen();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('stops holding after a few seconds when the server is slow', async () => {
    getConsents.mockReturnValue(new Promise(() => {}) as never);
    await mount();
    await waitFor(() => expect(theScreen()).not.toBeNull(), { timeout: 5000 });
  }, 10000);

  it('lets an answer that lands after the fallback replace it', async () => {
    let calls = 0;
    let answer: () => void = () => {};
    getConsents.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new NetworkError('no signal'));
      return new Promise(resolve => { answer = () => resolve(ASKED); }) as never;
    });
    await mount();
    await onScreen();
    await waitFor(() => expect(calls).toBeGreaterThan(1));
    await act(async () => answer());
    await inApp();
    // They were already done: Today, not the first-run chat.
    expect(where()).toBe('today');
  });
});

describe('what the screen says and asks', () => {
  it('gives the disclosure in full, with nothing in it to press', async () => {
    await mount();
    await onScreen();
    for (const line of [en.aiDisclosureTitle, en.aiDisclosure, en.aiDisclosureKept, en.onbNextStepNote]) {
      expect(within(screen.getByTestId('onboarding-ai-disclosure')).queryByText(line)).not.toBeNull();
    }
    expect(within(screen.getByTestId('onboarding-ai-disclosure')).queryAllByRole('button')).toHaveLength(0);
  });

  it('asks about analytics, off, and about nothing else', async () => {
    await mount();
    await onScreen();
    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(1);
    expect(switches[0]!.props.value).toBe(false);
    expect(switches[0]!.props.accessibilityLabel).toBe(en.obAnalyticsTitle);
    expect(screen.queryByText(en.obRecTitle)).toBeNull();
  });

  it('records the analytics answer, and no recommendations consent', async () => {
    await mount();
    await onScreen();
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await start();
    await inApp();
    expect(updateTrust).toHaveBeenCalledWith({ type: 'set_analytics_consent', granted: true }, { asUid: USER.uid });
    expect(putRecommendationConsent).not.toHaveBeenCalled();
    expect(recordAnalyticsEvent.mock.calls.map(call => call[0])).toEqual(['onboarding_completed']);
  });

  it('counts nothing when analytics stays off', async () => {
    await mount();
    await onScreen();
    await start();
    await inApp();
    expect(updateTrust).toHaveBeenCalledWith({ type: 'set_analytics_consent', granted: false }, { asUid: USER.uid });
    expect(putRecommendationConsent).not.toHaveBeenCalled();
    expect(recordAnalyticsEvent).not.toHaveBeenCalled();
  });

  it('stays, and says nothing changed, when the answer did not land — and then goes on', async () => {
    updateTrust.mockRejectedValueOnce(new NetworkError('no signal'));
    await mount();
    await onScreen();
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await start();
    await waitFor(() => expect(screen.queryByText(en.obConsentFailed)).not.toBeNull());
    expect(theApp()).toBeNull();
    expect(postCompleted).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY)).not.toBe('done');
    await fireEvent.press(screen.getByLabelText(en.obConsentRetry));
    await inApp();
  });

  it('with analytics off, no signal keeps nobody out', async () => {
    updateTrust.mockRejectedValue(new NetworkError('no signal'));
    await mount();
    await onScreen();
    await start();
    await inApp();
    expect(screen.queryByText(en.obConsentFailed)).toBeNull();
  });

  it('a yes that did not land can be turned back off, and the app opens', async () => {
    updateTrust.mockRejectedValue(new NetworkError('no signal'));
    await mount();
    await onScreen();
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await start();
    await waitFor(() => expect(screen.queryByText(en.obConsentFailed)).not.toBeNull());
    await fireEvent(screen.getByRole('switch'), 'valueChange', false);
    expect(screen.queryByText(en.obConsentFailed)).toBeNull();
    await start();
    await inApp();
  });

  it('answers one press, not two', async () => {
    let land: () => void = () => {};
    updateTrust.mockReturnValue(new Promise(resolve => { land = () => resolve({} as never); }));
    await mount();
    await onScreen();
    await fireEvent(screen.getByRole('switch'), 'valueChange', true);
    await start();
    await waitFor(() => expect(screen.queryByLabelText(en.obConsentSaving)).not.toBeNull());
    await fireEvent.press(screen.getByLabelText(en.obConsentSaving));
    await act(async () => land());
    await inApp();
    expect(updateTrust).toHaveBeenCalledTimes(1);
  });
});

describe('after Start', () => {
  it('opens the capture chat, as a first run', async () => {
    await mount();
    await onScreen();
    await start();
    await inApp();
    expect(where()).toBe('capture first');
  });

  it('tells the server, under the account that finished', async () => {
    await mount();
    await onScreen();
    await start();
    await waitFor(() => expect(postCompleted).toHaveBeenCalledWith({ asUid: USER.uid }));
    expect(postCompleted).toHaveBeenCalledTimes(1);
    await waitFor(async () => expect(await isCompletionPending(USER.uid)).toBe(false));
  });

  it('opens Today, not capture, when the app was killed mid-chat', async () => {
    const view = await mount();
    await onScreen();
    await start();
    await inApp();
    await view.unmount();
    await mount();
    await inApp();
    expect(where()).toBe('today');
  });

  it('is not blocked by a server that cannot be told', async () => {
    postCompleted.mockReturnValue(new Promise(() => {}) as never);
    await mount();
    await onScreen();
    await start();
    await inApp();
    expect(await isCompletionPending(USER.uid)).toBe(true);
  });

  it.each([['no signal', new NetworkError('x')], ['an older server', new NotFoundError('x')]])(
    'keeps trying after %s: on reconnecting, and on the next launch', async (_name, error) => {
      postCompleted.mockRejectedValue(error);
      const view = await mount();
      await onScreen();
      await start();
      await inApp();
      await waitFor(() => expect(postCompleted).toHaveBeenCalledTimes(1));
      await act(async () => { onlineManager.setOnline(false); });
      await act(async () => { onlineManager.setOnline(true); });
      await waitFor(() => expect(postCompleted).toHaveBeenCalledTimes(2));

      await view.unmount();
      postCompleted.mockResolvedValue({});
      await mount();
      await waitFor(() => expect(postCompleted).toHaveBeenCalledTimes(3));
      await waitFor(async () => expect(await isCompletionPending(USER.uid)).toBe(false));
    },
  );

  it('says nothing to the server for a phone that had nothing to tell', async () => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, 'done');
    await mount();
    await inApp();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(postCompleted).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  async function finish() {
    await mount();
    await onScreen();
    await start();
    await inApp();
  }
  async function signOut() {
    await act(async () => { await repository.signOut(); });
    await waitFor(() => expect(theApp()).toBeNull());
    await waitFor(async () => expect(await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY)).toBeNull());
  }

  it('and back in on the same account does not replay it', async () => {
    postCompleted.mockImplementation(async () => {
      getConsents.mockResolvedValue({ ...CONSENTS, onboardingCompleted: true });
      return {};
    });
    await finish();
    await signOut();
    await act(async () => { repository.emit({ ...USER }); });
    await inApp();
    expect(theScreen()).toBeNull();
    expect(where()).toBe('today');
  });

  it('and back in does not replay it when the server never heard', async () => {
    postCompleted.mockRejectedValue(new NetworkError('no signal'));
    await finish();
    await waitFor(async () => expect(await isCompletionPending(USER.uid)).toBe(true));
    await signOut();
    await act(async () => { repository.emit({ ...USER }); });
    await inApp();
    expect(theScreen()).toBeNull();
  });

  it('shows the screen to a second person on the same phone', async () => {
    postCompleted.mockRejectedValue(new NetworkError('no signal'));
    await finish();
    await signOut();
    await act(async () => { repository.emit({ ...OTHER }); });
    await onScreen();
    expect(theApp()).toBeNull();
    // Their own answer, under their own account.
    postCompleted.mockClear();
    await start();
    await inApp();
    expect(where()).toBe('capture first');
    await waitFor(() => expect(postCompleted).toHaveBeenCalledWith({ asUid: OTHER.uid }));
  });

  it('shows the screen to a second person when the account changes without a sign-out', async () => {
    await finish();
    await act(async () => { repository.emit({ ...OTHER }); });
    await onScreen();
    expect(theApp()).toBeNull();
  });
});

describe('every language and size', () => {
  it.each<['ar' | 'he' | 'en', typeof en]>([['ar', ar], ['he', he], ['en', en]])('reads in %s', async (lang, copy) => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    await mount();
    await onScreen();
    await waitFor(() => expect(screen.queryByText(copy.onbPromise)).not.toBeNull());
    expect(screen.queryByText(copy.onbDecide)).not.toBeNull();
    const said = words(screen.toJSON() as never);
    for (const line of [copy.aiDisclosureTitle, copy.aiDisclosure, copy.aiDisclosureKept, copy.onbNextStepNote]) expect(said).toContain(line);
    expect(screen.queryByLabelText(copy.obDone)).not.toBeNull();
  });

  it.each(['ar', 'he'] as const)('pins nothing to a physical side in %s', async (lang) => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    await mount();
    await onScreen();
    const physical = ['left', 'right', 'marginLeft', 'marginRight', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'];
    let seen = 0;
    const walk = (node: Node | string | null): void => {
      if (!node || typeof node === 'string') return;
      seen += 1;
      const style = (StyleSheet.flatten(node.props?.style as never) ?? {}) as Record<string, unknown>;
      for (const key of physical) expect(style[key]).toBeUndefined();
      node.children?.forEach(walk);
    };
    walk(screen.toJSON() as never);
    expect(seen).toBeGreaterThan(20);
  });

  it('scrolls its words at the largest text size, with the button outside the scroll', async () => {
    jest.spyOn(textScale, 'useTextScale').mockReturnValue(3);
    await mount();
    await onScreen();
    const button = screen.getByLabelText(en.obDone);
    const style = StyleSheet.flatten(button.props.style) as { minHeight?: number; height?: number };
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.height).toBeUndefined();
    let node = button.parent as { type?: unknown; parent: unknown } | null;
    while (node) {
      expect(node.type).not.toBe('RCTScrollView');
      node = node.parent as typeof node;
    }
  });
});
