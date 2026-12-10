/**
 * Today's small question, as somebody meets it (2026-12). The schedule is in
 * `schedule.test.ts`; this is what one tap does, and what it says after.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AppState, StyleSheet, type AppStateStatus } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import * as profileEndpoints from '../../../api/endpoints/profile';
import { NetworkError } from '../../../api/errors';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import type { AuthUser } from '../../../auth/types';
import { loadRoutineCache, routineStorageKey } from '../../../lib/deviceSettings/routineCache';
import { loadDailyQuestion, saveDailyQuestion } from '../../../lib/deviceSettings/dailyQuestion';
import * as localDate from '../../../lib/deviceSettings/m5bEnergyAsk';
import { shiftDayKey } from '../../../i18n/format';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { AppProvider } from '../../../state/AppContext';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import he from '../../../i18n/locales/he.json';
import * as textScale from '../../../theme/textScale';
import { DailyQuestionCard } from '..';
import { startedOn } from '../schedule';

const USER: AuthUser = { uid: 'daily-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
const TODAY = localDate.localDay();
const YESTERDAY = shiftDayKey(TODAY, -1);
const FULL = { sleep: 'late', focus: 'workday', fixed: 'morning', reminder: 'soft', quiet: 'late' };

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;
let put: jest.SpiedFunction<typeof profileEndpoints.putRoutine>;
let getProfile: jest.SpiedFunction<typeof profileEndpoints.getProfile>;

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  await saveDailyQuestion(USER.uid, startedOn(YESTERDAY));
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  getProfile = jest.spyOn(profileEndpoints, 'getProfile').mockResolvedValue({ routine: null } as never);
  put = jest.spyOn(profileEndpoints, 'putRoutine').mockResolvedValue({} as never);
});

afterEach(async () => {
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

async function today() {
  const view = await render(
    <AppProvider>
      <AuthProvider repository={repository} isDevBundle={false}>
        <QueryClientProvider client={client}><DailyQuestionCard /></QueryClientProvider>
      </AuthProvider>
    </AppProvider>,
  );
  await settle();
  return view;
}
const card = () => screen.queryByTestId('daily-question');
const option = (id: string) => screen.getByTestId(`daily-option-${id}`);

describe('whether it is there', () => {
  it('not on the first day', async () => {
    await AsyncStorage.removeItem(`dailyQuestion.v1:${USER.uid}`);
    await today();
    expect(card()).toBeNull();
    // And it counts from here.
    expect(await loadDailyQuestion(USER.uid, '2099-01-01')).toEqual(startedOn(TODAY));
  });

  it('from the next, one question', async () => {
    await today();
    expect(screen.queryByText(en.obRoutineReminder)).not.toBeNull();
    expect(screen.queryByText(en.obRoutineSleep)).toBeNull();
    expect(screen.queryByText(en.onbDailyKicker)).not.toBeNull();
    // Where the answer goes is said where it is given.
    expect(screen.queryByText(en.obRoutineSync)).not.toBeNull();
  });

  it('never once all five are answered', async () => {
    await AsyncStorage.setItem(routineStorageKey(USER.uid), JSON.stringify({ version: 1, answers: FULL, updatedAt: '2026-01-01T00:00:00.000Z', pendingSync: false, timezone: 'UTC', skipped: false }));
    await today();
    expect(card()).toBeNull();
  });

  it('not before the account has been read, nor when it cannot be', async () => {
    getProfile.mockRejectedValue(new NetworkError('offline'));
    await today();
    expect(card()).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });
});

describe('one tap', () => {
  it('saves the answer the way Settings does, and says so', async () => {
    await today();
    await fireEvent.press(option('followUp'));
    await waitFor(() => expect(screen.queryByText(en.onbDailySaved)).not.toBeNull());
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]![0]).toMatchObject({ preferredReminderIntensity: 'followUp', surveySkipped: false, sleepWindow: null });
    expect(await loadRoutineCache(USER.uid)).toMatchObject({ pendingSync: false, answers: { reminder: 'followUp', sleep: null } });
    expect(screen.queryByTestId('daily-not-now')).toBeNull();
    expect(screen.queryByTestId('daily-option-soft')).toBeNull();
  });

  it('is the only question that day, whatever reloads', async () => {
    const view = await today();
    await fireEvent.press(option('soft'));
    await waitFor(() => expect(screen.queryByText(en.onbDailySaved)).not.toBeNull());
    await act(async () => { await client.invalidateQueries(); });
    await settle();
    expect(screen.queryByText(en.obRoutineSleep)).toBeNull();
    await view.unmount();
    await today();
    expect(card()).toBeNull();
  });

  it('twice saves once', async () => {
    let done: () => void = () => undefined;
    put.mockImplementation((() => new Promise<void>(resolve => { done = resolve; })) as never);
    await today();
    await fireEvent.press(option('soft'));
    await fireEvent.press(option('strong'));
    await settle();
    expect(put).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    await waitFor(() => expect(screen.queryByText(en.onbDailySaved)).not.toBeNull());
  });

  it('keeps what the account already says', async () => {
    getProfile.mockResolvedValue({ routine: {
      schemaVersion: 1, updatedAt: '2026-12-01T00:00:00.000Z', timezone: 'UTC', surveySkipped: false,
      sleepWindow: { start: '23:30', end: '07:30' }, focusWindows: [], fixedCommitmentWindows: [],
      preferredReminderIntensity: 'strongReminder', quietHours: { start: '22:17', end: '06:43' },
    } } as never);
    await today();
    expect(screen.queryByText(en.obRoutineFocus)).not.toBeNull();
    await fireEvent.press(option('early'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0]![0]).toMatchObject({
      sleepWindow: { start: '23:30', end: '07:30' }, quietHours: { start: '22:17', end: '06:43' },
      preferredReminderIntensity: 'strongReminder', focusWindows: [{ start: '08:00', end: '16:00' }],
    });
  });

  it('with no network: kept on the phone, and it says that instead', async () => {
    put.mockRejectedValue(new NetworkError('offline'));
    await today();
    await fireEvent.press(option('soft'));
    await waitFor(() => expect(screen.queryByText(en.obRoutineSaveFailed)).not.toBeNull());
    expect(await loadRoutineCache(USER.uid)).toMatchObject({ pendingSync: true, answers: { reminder: 'soft' } });
    expect((await loadDailyQuestion(USER.uid, TODAY))!.answered).toEqual(['reminder']);
  });

  it('saved nowhere: it says so, and the question stays', async () => {
    put.mockRejectedValue(new NetworkError('offline'));
    await today();
    // By hand: restoring a spy would take the storage mock's own body with it.
    const working = AsyncStorage.setItem;
    AsyncStorage.setItem = () => Promise.reject(new Error('full'));
    await fireEvent.press(option('soft'));
    await waitFor(() => expect(screen.queryByText(en.obRoutineSaveLost)).not.toBeNull());
    expect(screen.queryByTestId('daily-option-soft')).not.toBeNull();
    AsyncStorage.setItem = working;
    expect((await loadDailyQuestion(USER.uid, TODAY))!.answered).toEqual([]);
  });
});

describe('"not now"', () => {
  it('takes it away for the day', async () => {
    const view = await today();
    await fireEvent.press(screen.getByTestId('daily-not-now'));
    expect(card()).toBeNull();
    expect(put).not.toHaveBeenCalled();
    await settle();
    expect(await loadDailyQuestion(USER.uid, TODAY)).toMatchObject({ doneDay: TODAY, dismissals: 1 });
    await view.unmount();
    await today();
    expect(card()).toBeNull();
  });

  it('twice in a row is two quiet weeks', async () => {
    await saveDailyQuestion(USER.uid, { ...startedOn(shiftDayKey(TODAY, -3)), doneDay: YESTERDAY, dismissals: 1 });
    await today();
    await fireEvent.press(screen.getByTestId('daily-not-now'));
    await settle();
    expect(await loadDailyQuestion(USER.uid, TODAY)).toMatchObject({ pausedUntil: shiftDayKey(TODAY, 14) });
  });
});

describe('a screen left open overnight', () => {
  it('asks when the phone comes back on the next day', async () => {
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: AppStateStatus) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }) as never);
    await saveDailyQuestion(USER.uid, startedOn(TODAY));
    await today();
    expect(card()).toBeNull();
    jest.spyOn(localDate, 'localDay').mockReturnValue(shiftDayKey(TODAY, 1));
    await act(async () => { for (const l of [...listeners]) l('active'); });
    await settle();
    expect(card()).not.toBeNull();
  });
});

describe('how it reads', () => {
  it.each<['en' | 'ar' | 'he', typeof en]>([['en', en], ['ar', ar], ['he', he]])('in %s, with options a thumb can hit at any text size', async (lang, copy) => {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    jest.spyOn(textScale, 'useTextScale').mockReturnValue(3);
    await today();
    await waitFor(() => expect(screen.queryByText(copy.obRoutineReminder)).not.toBeNull());
    for (const [id, label] of [['daily-option-soft', copy.obRoutineReminderSoft], ['daily-not-now', copy.notNow]] as const) {
      const button = screen.getByTestId(id);
      expect(button.props.accessibilityLabel).toBe(label);
      expect(button.props.accessibilityRole).toBe('button');
      const style = StyleSheet.flatten(button.props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(style.height).toBeUndefined();
      // Starts where the language does: no side is named.
      for (const side of ['left', 'right', 'marginLeft', 'marginRight', 'paddingLeft', 'paddingRight']) {
        expect(style).not.toHaveProperty(side);
      }
    }
    expect(screen.getByText(copy.obRoutineReminder).props.accessibilityRole).toBe('header');
  });
});
