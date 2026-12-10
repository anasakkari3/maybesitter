/**
 * «هل نذكّرك به في وقته؟» under a save that has a time (2026-12).
 *
 * Driven through the native module on both platforms, because the two ways
 * this has been wrong are native: Android 13+ reports a permission nobody
 * was ever asked for as `denied` (so the prompt never came), and iOS allows
 * one prompt per install (so it must follow a yes, never a save).
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AppState, Linking, Platform, StyleSheet, type AppStateStatus } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import * as notifications from 'expo-notifications';
import * as messaging from '@react-native-firebase/messaging';
import * as deviceEndpoints from '../../../api/endpoints/devices';
import * as reminderEndpoints from '../../../api/endpoints/reminders';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import type { AuthUser } from '../../../auth/types';
import { resetInstallationIdForTests } from '../../../lib/installationId';
import { loadRemindAsk, saveRemindAsk } from '../../../lib/deviceSettings/reminderAsk';
import { AppProvider } from '../../../state/AppContext';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import * as textScale from '../../../theme/textScale';
import { RemindOnSaveCard } from '../RemindOnSaveCard';

const USER: AuthUser = { uid: 'remind-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
/** What the phone can report, and what the card should do about it. */
const NEVER_ASKED = { ios: { status: 'undetermined', granted: false, canAskAgain: true }, android: { status: 'denied', granted: false, canAskAgain: true } };
const ALLOWED = { status: 'granted', granted: true, canAskAgain: true };
const REFUSED = { status: 'denied', granted: false, canAskAgain: false };
type Os = 'ios' | 'android';
const BOTH: Os[] = ['ios', 'android'];

let client: QueryClient;
let phone: jest.SpiedFunction<typeof notifications.getPermissionsAsync>;
let prompt: jest.SpiedFunction<typeof notifications.requestPermissionsAsync>;
let toForeground: () => Promise<void>;

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  resetInstallationIdForTests();
  phone = jest.spyOn(notifications, 'getPermissionsAsync');
  prompt = jest.spyOn(notifications, 'requestPermissionsAsync');
  jest.spyOn(messaging, 'getToken').mockResolvedValue('a-real-looking-fcm-token-aaaaaaaaaaaaaaaaaaaaaaa' as never);
  jest.spyOn(deviceEndpoints, 'registerDevice').mockResolvedValue({ success: true, ok: true } as never);
  jest.spyOn(reminderEndpoints, 'getReminderSettings').mockResolvedValue({ success: true, reminderSettings: { softEnabled: true } } as never);
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: AppStateStatus) => void) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  }) as never);
  toForeground = () => act(async () => { for (const l of [...listeners]) l('active'); });
});

afterEach(async () => {
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

function says(os: Os, response: unknown) {
  jest.replaceProperty(Platform, 'OS', os);
  phone.mockResolvedValue({ expires: 'never', ...(response as object) } as never);
}

function Tree({ count, saveKey }: { count: number; saveKey: string }) {
  return (
    <AppProvider>
      <AuthProvider repository={repository} isDevBundle={false}>
        <QueryClientProvider client={client}><RemindOnSaveCard count={count} saveKey={saveKey} /></QueryClientProvider>
      </AuthProvider>
    </AppProvider>
  );
}
let repository: ReturnType<typeof createFakeAuthRepository>;
beforeEach(() => {
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
});

async function save(count = 1, saveKey = 'c-1') {
  const view = await render(<Tree count={count} saveKey={saveKey} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  return view;
}
const card = () => screen.queryByTestId('remind-card');
const yes = () => fireEvent.press(screen.getByTestId('remind-yes'));

describe.each(BOTH)('on %s', (os) => {
  it('asks in the app first, and prompts nobody until they say yes', async () => {
    says(os, NEVER_ASKED[os]);
    await save();
    expect(card()).not.toBeNull();
    expect(screen.queryByText(en.onbRemindBody)).not.toBeNull();
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a yes shows the phone\'s own prompt; allowed, it says so and the server hears', async () => {
    says(os, NEVER_ASKED[os]);
    await save();
    prompt.mockImplementation((async () => { says(os, ALLOWED); return ALLOWED; }) as never);
    await yes();
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(en.onbRemindOn)).not.toBeNull());
    expect(screen.queryByTestId('remind-yes')).toBeNull();
    await waitFor(() => expect(deviceEndpoints.registerDevice).toHaveBeenCalledTimes(1));
    expect((deviceEndpoints.registerDevice as jest.Mock).mock.calls[0]![0]).toMatchObject({ pushPermission: 'granted' });
  });

  it('a yes the phone refuses for good leads to its settings, and tells the server nothing', async () => {
    says(os, NEVER_ASKED[os]);
    await save();
    prompt.mockImplementation((async () => { says(os, REFUSED); return REFUSED; }) as never);
    await yes();
    await waitFor(() => expect(screen.queryByText(en.obNotifOff)).not.toBeNull());
    expect(deviceEndpoints.registerDevice).not.toHaveBeenCalled();
  });

  it('a phone that already said no for good is sent to its settings, unprompted', async () => {
    says(os, REFUSED);
    // React Native's own jest mock, so its calls outlive restoreAllMocks.
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
    open.mockClear();
    await save();
    expect(screen.queryByText(en.obNotifOff)).not.toBeNull();
    await fireEvent.press(screen.getByTestId('remind-open-settings'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
    // Turned on there: said on the way back.
    says(os, ALLOWED);
    await toForeground();
    await waitFor(() => expect(screen.queryByText(en.onbRemindOn)).not.toBeNull());
  });

  it('a phone that already allows them shows no card', async () => {
    says(os, ALLOWED);
    await save();
    expect(card()).toBeNull();
  });

  it('"not now" takes it away, and a week passes before the last time', async () => {
    says(os, NEVER_ASKED[os]);
    const view = await save();
    await fireEvent.press(screen.getByTestId('remind-not-now'));
    expect(card()).toBeNull();
    expect(prompt).not.toHaveBeenCalled();
    const record = await loadRemindAsk(USER.uid);
    expect(record.shown).toBe(1);
    expect(record.declined).not.toBeNull();
    await view.unmount();
    await save(1, 'c-2');
    expect(card()).toBeNull();
  });
});

describe('Android\'s first "Don\'t allow"', () => {
  it('closes the card: the phone would still ask, but not today', async () => {
    says('android', NEVER_ASKED.android);
    await save();
    prompt.mockResolvedValue(NEVER_ASKED.android as never);
    await yes();
    await waitFor(() => expect(card()).toBeNull());
    expect((await loadRemindAsk(USER.uid)).declined).not.toBeNull();
  });
});

describe('when it does not ask', () => {
  it('nothing saved has a time', async () => {
    says('ios', NEVER_ASKED.ios);
    await save(0);
    expect(card()).toBeNull();
    expect(phone).not.toHaveBeenCalled();
  });

  it('the account turned reminders off', async () => {
    jest.spyOn(reminderEndpoints, 'getReminderSettings').mockResolvedValue({ success: true, reminderSettings: { softEnabled: false } } as never);
    says('ios', NEVER_ASKED.ios);
    await save();
    await waitFor(() => expect(card()).toBeNull());
  });

  it('it has been shown twice', async () => {
    await saveRemindAsk(USER.uid, { shown: 2, lastShown: '2026-01-01', declined: null });
    says('ios', NEVER_ASKED.ios);
    await save();
    expect(card()).toBeNull();
  });

  it('a second save the same day', async () => {
    says('ios', NEVER_ASKED.ios);
    const view = await save(1, 'c-1');
    expect(card()).not.toBeNull();
    await view.rerender(<Tree count={1} saveKey="c-2" />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(card()).toBeNull();
    expect((await loadRemindAsk(USER.uid)).shown).toBe(1);
  });
});

describe('what it says', () => {
  it('speaks of one thing, or of several', async () => {
    says('ios', NEVER_ASKED.ios);
    const view = await save(1);
    expect(screen.queryByText('Want a reminder when it’s time?')).not.toBeNull();
    await view.rerender(<Tree count={3} saveKey="c-1" />);
    expect(screen.queryByText('Want reminders when it’s time?')).not.toBeNull();
  });

  it('reads in Arabic, with targets a thumb can hit at any text size', async () => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'ar');
    jest.spyOn(textScale, 'useTextScale').mockReturnValue(3);
    says('ios', NEVER_ASKED.ios);
    await save(1);
    await waitFor(() => expect(screen.queryByText('هل نذكّرك به في وقته؟')).not.toBeNull());
    for (const [id, label] of [['remind-yes', ar.onbRemindYes], ['remind-not-now', ar.notNow]] as const) {
      const button = screen.getByTestId(id);
      expect(button.props.accessibilityLabel).toBe(label);
      expect(button.props.accessibilityRole).toBe('button');
      const style = StyleSheet.flatten(button.props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(style.height).toBeUndefined();
    }
    // Side by side while they fit, one under the other when they do not.
    expect(StyleSheet.flatten(screen.getByTestId('remind-actions').props.style).flexWrap).toBe('wrap');
  });
});
