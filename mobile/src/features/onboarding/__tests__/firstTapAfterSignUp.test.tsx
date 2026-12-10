/**
 * Start answers the first press after a fresh sign-up.
 *
 * The UAT's D4 — the first press after email sign-up "ignored" — was iOS's
 * own «حفظ كلمة السر؟» prompt over the screen: the first tap outside it
 * dismisses it. That is the system saving the person's password, and it
 * stays. These tests hold the app's half: sign-up → the one screen → one
 * press → the app, never waiting for a device write, and the email screen
 * gone from the tree once the first screen shows.
 */
import React from 'react';
import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { OnboardingGate } from '../OnboardingGate';
import en from '../../../i18n/locales/en.json';
import * as consentEndpoints from '../../../api/endpoints/consents';
import * as trustEndpoints from '../../../api/endpoints/trust';
import { ONBOARDING_STORAGE_KEY } from '../../../lib/deviceSettings/onboardingProgress';
import { deferred } from '../../../testing/deferred';

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

beforeEach(async () => {
  await AsyncStorage.clear();
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: null });
  setAuthRepository(repository);
  jest.spyOn(trustEndpoints, 'updateTrust').mockResolvedValue({} as never);
  jest.spyOn(consentEndpoints, 'postOnboardingCompleted').mockResolvedValue({});
  jest.spyOn(consentEndpoints, 'getConsents').mockResolvedValue({
    aiProcessing: { state: 'declined', version: 'ai-consent-v1', changedAt: '', asked: false },
    recommendations: { state: 'declined', version: 'rec-consent-v1', changedAt: '', asked: false },
    currentVersions: { aiProcessing: 'ai-consent-v1', recommendations: 'rec-consent-v1' },
    currentVersion: 'ai-consent-v1',
  } as never);
});

afterEach(async () => {
  await cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

async function signUp() {
  await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 402, height: 874 }, insets: { top: 62, left: 0, right: 0, bottom: 34 } }}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>
            <OnboardingGate><Text>THE APP</Text></OnboardingGate>
          </QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByText(en.authContinueEmail)).not.toBeNull());
  await fireEvent.press(screen.getByText(en.authContinueEmail));
  await fireEvent.press(screen.getByText(en.authSwitchToSignUp));
  await fireEvent.changeText(screen.getByTestId('authEmailInput'), 'fresh@example.com');
  await fireEvent.changeText(screen.getByTestId('authPasswordInput'), 'a-long-password');
  await fireEvent.press(screen.getAllByText(en.authModeSignUp).at(-1)!);
  await waitFor(() => expect(screen.queryByText(en.onbPromise)).not.toBeNull());
}

it('one press on Start after signing up opens the app', async () => {
  await signUp();
  await fireEvent.press(screen.getByText(en.obDone));
  await waitFor(() => expect(screen.queryByText('THE APP')).not.toBeNull());
  expect(screen.queryByText(en.onbPromise)).toBeNull();
  await waitFor(async () => expect(await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe('done'));
});

it('does not wait for the device write', async () => {
  await signUp();
  // Held open: nothing the person sees may wait on it. (The mock store's own
  // setItem is not called through: a spy that delegated to it recursed.)
  const write = deferred<void>();
  const setItem = jest.spyOn(AsyncStorage, 'setItem').mockImplementation((() => write.promise) as never);
  await fireEvent.press(screen.getByText(en.obDone));
  await waitFor(() => expect(screen.queryByText('THE APP')).not.toBeNull());
  expect(setItem).toHaveBeenCalledWith(ONBOARDING_STORAGE_KEY, 'done');
  await React.act(async () => { write.resolve(); });
});

it('a write that never lands costs a repeated screen, never a stuck one', async () => {
  await signUp();
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('disk full') as never);
  await fireEvent.press(screen.getByText(en.obDone));
  await waitFor(() => expect(screen.queryByText('THE APP')).not.toBeNull());
  expect(await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY)).not.toBe('done');
});

it('the email screen is not in the tree once the first screen shows', async () => {
  await signUp();
  expect(screen.queryByTestId('authPasswordInput')).toBeNull();
  expect(screen.queryByTestId('authEmailInput')).toBeNull();
});
