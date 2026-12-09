/**
 * The word under each day of the strip reads the day's free time once the
 * whole day is known (QA v3, V3-F16-02; small decisions 2026-12-08, item 10;
 * PR 902 review):
 *
 *   - three short items on an open day are not full, and one item beside a
 *     long busy block is;
 *   - today is read across its whole usual window, from its start: an evening
 *     with one item on it is not full just because little of the day is left.
 *
 * The phone calendar is on (the word is said only then, #741) and read empty.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient } from '@tanstack/react-query';
import { AppProvider } from '../../state/AppContext';
import { AuthProvider } from '../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../auth/fakeAuthRepository';
import { ApiProvider } from '../../api/ui/ApiProvider';
import { CalendarScreen } from '../../screens/CalendarScreen';
import { BusyCalendarHost, resetBusySyncForTests } from '../../features/calendar/useBusyCalendar';
import { deviceCalendar } from '../../features/calendar/deviceCalendar';
import { LANGUAGE_STORAGE_KEY } from '../../i18n/language';
import en from '../../i18n/locales/en.json';
import {
  ACCOUNT_A,
  METRICS,
  M4aServer,
  NOW,
  TODAY,
  calendarScenario,
  commitment,
  completeBusy,
  instant,
  teardown,
  trust,
  type CalendarScenario,
} from './harness';

jest.mock('expo-localization', () => ({
  getCalendars: jest.fn(() => [{ timeZone: 'Asia/Jerusalem' }]),
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US', textDirection: 'ltr' }]),
}));

let client: QueryClient | undefined;

const TOMORROW = '2030-03-30';
const AFTER = '2030-03-31';
const short = (id: string, day: string, clock: string, end: string) =>
  commitment(id, instant(day, clock), { end: instant(day, end) });
/** One item beside a lecture from 08:00 to 20:30: full, and only free time says so. */
function lectureDay(scenario: CalendarScenario) {
  scenario.busy = {
    status: 200,
    body: {
      ...completeBusy,
      blocks: [{ blockId: 'lecture', sourceId: 'manual:p1', sourceKind: 'manual', startAt: instant(AFTER, '08:00'), endAt: instant(AFTER, '20:30'), allDay: false }],
    },
  };
  return [short('d', AFTER, '21:00', '21:30')];
}
const loadOn = (day: string) => screen.getByTestId(`calendar-load-${day}`).props.children;

async function show(change: (scenario: CalendarScenario) => void): Promise<void> {
  const scenario = calendarScenario();
  scenario.trust = trust(true);
  change(scenario);
  const server = new M4aServer(scenario);
  server.extra = (request) => {
    if (request.path !== '/api/mobile/calendar/busy' || request.method !== 'POST') return undefined;
    const body = request.body as { blocks?: unknown[]; windowStart?: string; windowEnd?: string } | null;
    return {
      status: 200,
      body: {
        success: true,
        blocks: body?.blocks?.length ?? 0,
        source: {
          sourceId: 'device:test',
          lastSyncedAt: new Date().toISOString(),
          windowStart: body?.windowStart ?? instant(TODAY, '00:00'),
          windowEnd: body?.windowEnd ?? instant('2030-04-26', '00:00'),
        },
      },
    };
  };
  server.install();
  jest.spyOn(deviceCalendar, 'fetchBusyBlocks').mockResolvedValue([]);
  const repository = createFakeAuthRepository({ initialUser: ACCOUNT_A, idToken: 'm4a-token' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <ApiProvider client={client}>
            <BusyCalendarHost key={ACCOUNT_A.uid} />
            <CalendarScreen />
          </ApiProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('calendar-filter-free')).not.toBeNull());
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  resetBusySyncForTests();
  await AsyncStorage.clear();
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost:3000';
  delete process.env.EXPO_PUBLIC_FEATURE_CALENDAR_READ;
});

afterEach(async () => {
  client?.clear();
  client = undefined;
  resetBusySyncForTests();
  await teardown();
  jest.useRealTimers();
});

describe('the load word under a day comes from its free time', () => {
  it('three short items on an open day are normal; one item beside a long busy block is full', async () => {
    await show((scenario) => {
      scenario.upcoming = [
        short('a', TOMORROW, '09:00', '09:30'),
        short('b', TOMORROW, '12:00', '12:30'),
        short('c', TOMORROW, '15:00', '15:30'),
        ...lectureDay(scenario),
      ];
    });
    // The lecture day is full only once its free time is read.
    await waitFor(() => expect(loadOn(AFTER)).toBe(en.loadFull));
    expect(loadOn(TOMORROW)).toBe(en.loadNormal);
  });

  it('an evening with one item on it is not full because little of today is left', async () => {
    jest.setSystemTime(new Date(instant(TODAY, '20:30')));
    await show((scenario) => {
      scenario.today = [short('evening', TODAY, '21:00', '21:30')];
      scenario.upcoming = lectureDay(scenario);
    });
    await waitFor(() => expect(loadOn(AFTER)).toBe(en.loadFull));
    expect(loadOn(TODAY)).toBe(en.loadNormal);
  });
});
