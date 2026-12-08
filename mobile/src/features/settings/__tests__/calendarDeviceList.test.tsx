/**
 * Settings → Calendar: the calendars already on the phone (first iPhone run, L7).
 *
 * The owner: "I have many calendars connected to my email; they should show up
 * here, I shouldn't have to fill anything in." Accounts added in the phone's
 * settings (Google, Outlook, iCloud) reach the app through the OS calendar, so
 * after permission this screen lists every event calendar, grouped by account,
 * each with a switch that is on until the user turns it off — and the busy
 * read then skips the ones turned off.
 *
 * Also carried here: turning reading on from this screen asks the phone
 * (it only recorded consent before, and the sync then failed silently as
 * `denied`), and the university calendar link is a secondary row, not the
 * primary action.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Linking, type AppStateStatus } from 'react-native';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import en from '../../../i18n/locales/en.json';
import { CalendarSettingsScreen } from '../CalendarSettingsScreen';
import * as calendarEndpoints from '../../../api/endpoints/calendar';
import * as m5aEndpoints from '../../../api/endpoints/m5a';
import * as commitmentEndpoints from '../../../api/endpoints/commitments';
import * as trustEndpoints from '../../../api/endpoints/trust';
import { deviceCalendar, type DeviceEventCalendar } from '../../calendar/deviceCalendar';
import { loadExcludedCalendarIds, resetWriterIdCache, saveExcludedCalendarIds } from '../../../lib/deviceSettings/calendarDevice';
import { resetCalendarSyncForTests } from '../../calendar/useDeviceCalendarSync';
import { resetBusySyncForTests } from '../../calendar/useBusyCalendar';
import { ValidationError } from '../../../api/errors';

const METRICS: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const USER: AuthUser = {
  uid: 'calendar-list-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'],
};

const CALENDARS: DeviceEventCalendar[] = [
  { id: 'g-work', title: 'Work', color: '#f00', sourceName: 'anas@gmail.com' },
  { id: 'i-home', title: 'Home', color: null, sourceName: 'iCloud' },
  { id: 'g-uni', title: 'University', color: null, sourceName: 'anas@gmail.com' },
  { id: 'local', title: 'Calendar', color: null, sourceName: null },
];

function trustWith(calendarConsent: boolean) {
  return { success: true, participantId: USER.uid, trust: { analyticsConsent: false, calendarConsent } };
}

let client: QueryClient;
let consent = true;
let repository: ReturnType<typeof createFakeAuthRepository>;

beforeEach(async () => {
  process.env.EXPO_PUBLIC_FEATURE_CALENDAR_READ = 'true';
  onlineManager.setOnline(true);
  resetWriterIdCache();
  resetCalendarSyncForTests();
  resetBusySyncForTests();
  await AsyncStorage.multiRemove(['calendar.excludedCalendarIds.v1', 'calendar.busy.v2', 'calendar.busy.v1', 'calendar.busySyncedAt.v1']);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  // A never-enrolled phone whose M5a capability is known off: today's calendar behaviour.
  jest.spyOn(m5aEndpoints, 'getM5aCapabilities').mockResolvedValue({ success: true, calendarChoice: false, emailSources: false });
  jest.spyOn(commitmentEndpoints, 'listToday').mockResolvedValue({ items: [] } as never);
  jest.spyOn(commitmentEndpoints, 'listUpcoming').mockResolvedValue({ items: [] } as never);
  jest.spyOn(calendarEndpoints, 'getCalendarSettings')
    .mockResolvedValue({ success: true, calendarSettings: { writeTarget: 'off', updatedAt: null } } as never);
  jest.spyOn(calendarEndpoints, 'postCalendarBusy').mockResolvedValue({
    success: true, blocks: 0, source: { sourceId: 'device:x', lastSyncedAt: null, windowStart: null, windowEnd: null },
  } as never);
  consent = true;
  // The server as a store: what the switch writes is what the next read says.
  jest.spyOn(trustEndpoints, 'getTrust').mockImplementation((async () => trustWith(consent)) as never);
  jest.spyOn(trustEndpoints, 'updateTrust').mockImplementation((async (action: { granted: boolean }) => {
    consent = action.granted;
    return trustWith(consent);
  }) as never);
  jest.spyOn(deviceCalendar, 'getAccess').mockResolvedValue('granted');
  jest.spyOn(deviceCalendar, 'requestAccess').mockResolvedValue('granted');
  jest.spyOn(deviceCalendar, 'listWritableCalendars').mockResolvedValue([]);
  jest.spyOn(deviceCalendar, 'listEventCalendars').mockResolvedValue(CALENDARS);
  jest.spyOn(deviceCalendar, 'fetchBusyBlocks').mockResolvedValue([]);
});

afterEach(async () => {
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
  delete process.env.EXPO_PUBLIC_FEATURE_CALENDAR_READ;
  delete process.env.EXPO_PUBLIC_FEATURE_ICS_FEEDS;
});

async function show(onFeeds?: () => void) {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>
            <CalendarSettingsScreen onBack={() => {}} {...(onFeeds ? { onFeeds } : {})} />
          </QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}

describe('the calendars on this phone', () => {
  it('lists every one, grouped by account, with nothing to fill in', async () => {
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
    expect(screen.getByText(en.calendarDeviceTitle)).toBeTruthy();
    expect(screen.getByText(en.calendarDeviceHint)).toBeTruthy();

    const gmail = screen.getByTestId('calendar-account-anas@gmail.com');
    expect(within(gmail).getByText('anas@gmail.com')).toBeTruthy();
    expect(within(gmail).queryByTestId('calendar-device-g-work')).not.toBeNull();
    expect(within(gmail).queryByTestId('calendar-device-g-uni')).not.toBeNull();
    expect(within(gmail).queryByTestId('calendar-device-i-home')).toBeNull();
    expect(within(screen.getByTestId('calendar-account-iCloud')).queryByTestId('calendar-device-i-home')).not.toBeNull();
    // A calendar with no account still shows, under a plain label.
    expect(within(screen.getByTestId('calendar-account-other')).getByText(en.calendarDeviceSourceOther)).toBeTruthy();

    // On until the user says otherwise.
    for (const calendar of CALENDARS) {
      expect(screen.getByTestId(`calendar-device-${calendar.id}`).props.value).toBe(true);
    }
  });

  it('shows the switch off for a calendar switched off before', async () => {
    await saveExcludedCalendarIds(['i-home']);
    await show();
    await waitFor(() => expect(screen.getByTestId('calendar-device-i-home').props.value).toBe(false));
    expect(screen.getByTestId('calendar-device-g-work').props.value).toBe(true);
  });

  it('switching one off keeps it on this phone and the next busy read skips it', async () => {
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
    (deviceCalendar.fetchBusyBlocks as jest.Mock).mockClear();

    await fireEvent(screen.getByTestId('calendar-device-g-work'), 'valueChange', false);
    await waitFor(() => expect(screen.getByTestId('calendar-device-g-work').props.value).toBe(false));
    expect(await loadExcludedCalendarIds()).toEqual(['g-work']);

    await waitFor(() => expect(deviceCalendar.fetchBusyBlocks).toHaveBeenCalled());
    const calls = (deviceCalendar.fetchBusyBlocks as jest.Mock).mock.calls;
    const options = calls[calls.length - 1]![0] as { excludedCalendarIds?: ReadonlySet<string> };
    expect([...(options.excludedCalendarIds ?? [])]).toEqual(['g-work']);

    // And back on.
    await fireEvent(screen.getByTestId('calendar-device-g-work'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('calendar-device-g-work').props.value).toBe(true));
    expect(await loadExcludedCalendarIds()).toEqual([]);
  });
});

describe('turning reading on from here', () => {
  it('asks the phone, once, and records the consent', async () => {
    consent = false;
    jest.spyOn(deviceCalendar, 'getAccess').mockResolvedValue('undetermined');
    await show();
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.accessibilityState?.disabled).toBe(false));
    expect(deviceCalendar.requestAccess).not.toHaveBeenCalled();
    expect(screen.queryByTestId('calendar-device-g-work')).toBeNull();

    await fireEvent(screen.getByTestId('calendar-read-toggle'), 'valueChange', true);
    await waitFor(() => expect(trustEndpoints.updateTrust).toHaveBeenCalledWith({ type: 'set_calendar_consent', granted: true, keepLinks: true }, { asUid: expect.any(String) }));
    expect(deviceCalendar.requestAccess).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
  });

  it('with reading off, lists nothing and offers Allow, even when the phone already allows it (review I1)', async () => {
    consent = false;
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-read-allow')).not.toBeNull());
    await waitFor(() => expect(deviceCalendar.getAccess).toHaveBeenCalled());
    // Nothing that looks connected while nothing is read.
    expect(screen.queryByTestId('calendar-device-g-work')).toBeNull();
    expect(screen.queryByTestId('calendar-account-anas@gmail.com')).toBeNull();

    await fireEvent.press(screen.getByTestId('calendar-read-allow'));
    // Allow is the whole of "turn reading on": the consent is recorded too.
    await waitFor(() => expect(trustEndpoints.updateTrust).toHaveBeenCalledWith({ type: 'set_calendar_consent', granted: true, keepLinks: true }, { asUid: expect.any(String) }));
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
    expect(screen.queryByTestId('calendar-read-allow')).toBeNull();
  });

  it('a refusal from the server is not called a network failure, on the switch or under Allow (UAT round 3, N9)', async () => {
    consent = false;
    jest.spyOn(trustEndpoints, 'updateTrust')
      .mockRejectedValue(new ValidationError('calendar consent is available only after first value') as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-read-allow')).not.toBeNull());

    // Allow used to do nothing visible at all.
    await fireEvent.press(screen.getByTestId('calendar-read-allow'));
    await waitFor(() => expect(screen.queryByTestId('calendar-read-allow-failed')).not.toBeNull());
    expect(screen.getByTestId('calendar-read-allow-failed').props.children).toBe(en.trustActionRefused);

    await fireEvent(screen.getByTestId('calendar-read-toggle'), 'valueChange', true);
    await waitFor(() => expect(screen.queryByTestId('calendar-read-toggle-failed')).not.toBeNull());
    expect(screen.queryByText(en.trustActionFailed)).toBeNull();
    expect(screen.getByTestId('calendar-read-toggle-failed').props.children).toBe(en.trustActionRefused);
  });

  it('with the read flag off, lists nothing and offers no Allow', async () => {
    process.env.EXPO_PUBLIC_FEATURE_CALENDAR_READ = 'false';
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-read-unavailable')).not.toBeNull());
    await waitFor(() => expect(deviceCalendar.getAccess).toHaveBeenCalled());
    expect(screen.queryByTestId('calendar-device-g-work')).toBeNull();
    expect(screen.queryByTestId('calendar-read-allow')).toBeNull();
  });

  it('asks a phone that has consent recorded but was never asked', async () => {
    jest.spyOn(deviceCalendar, 'getAccess').mockResolvedValue('undetermined');
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-read-allow')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('calendar-read-allow'));
    expect(deviceCalendar.requestAccess).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
  });

  it('says so, with the way to phone settings, when the phone says no', async () => {
    consent = false;
    jest.spyOn(deviceCalendar, 'getAccess').mockResolvedValue('undetermined');
    jest.spyOn(deviceCalendar, 'requestAccess').mockResolvedValue('denied');
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await show();
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.accessibilityState?.disabled).toBe(false));
    expect(screen.queryByTestId('calendar-open-settings')).toBeNull();

    await fireEvent(screen.getByTestId('calendar-read-toggle'), 'valueChange', true);
    await waitFor(() => expect(screen.queryByTestId('calendar-permission-denied')).not.toBeNull());
    expect(screen.queryByTestId('calendar-device-g-work')).toBeNull();
    await fireEvent.press(screen.getByTestId('calendar-open-settings'));
    expect(open).toHaveBeenCalledTimes(1);
    open.mockClear();
  });
});

describe('the university calendar link', () => {
  it('is a secondary, labelled row rather than the primary action', async () => {
    process.env.EXPO_PUBLIC_FEATURE_ICS_FEEDS = 'true';
    const onFeeds = jest.fn();
    await show(onFeeds);
    await waitFor(() => expect(screen.queryByTestId('calendar-feeds-entry')).not.toBeNull());
    expect(screen.getByTestId('calendar-feeds-entry').props.children).toBe(en.calendarUniLinkEntry);
    await fireEvent.press(screen.getByTestId('calendar-feeds-entry'));
    expect(onFeeds).toHaveBeenCalledTimes(1);
  });

  it('is absent when the build has no calendar links', async () => {
    await show(() => {});
    await waitFor(() => expect(screen.queryByTestId('calendar-read-toggle')).not.toBeNull());
    expect(screen.queryByTestId('calendar-feeds-entry')).toBeNull();
  });
});

/**
 * UAT round 6, batch 4, D-c (shot 761): with calendar access taken away in the
 * phone's settings, both switches on this screen still read on over the card
 * that says MaybeSitter has no access. They now read off, cannot be flipped
 * (the phone will not ask twice; the card's button is the way), and come back
 * the moment the app returns from phone settings with access allowed.
 */
describe('when the phone refuses calendar access', () => {
  function captureAppState() {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: AppStateStatus) => void) => {
      listeners.push(listener);
      return { remove: () => {} };
    }) as never);
    return (state: AppStateStatus) => { for (const listener of listeners) listener(state); };
  }

  it('shows both switches off and still, and brings them back when access returns', async () => {
    process.env.EXPO_PUBLIC_FEATURE_CALENDAR_WRITE = 'true';
    try {
      const fire = captureAppState();
      jest.spyOn(calendarEndpoints, 'getCalendarSettings')
        .mockResolvedValue({ success: true, calendarSettings: { writeTarget: 'device', updatedAt: null } } as never);
      const access = jest.spyOn(deviceCalendar, 'getAccess').mockResolvedValue('denied');
      await show();
      await waitFor(() => expect(screen.queryByTestId('calendar-permission-denied')).not.toBeNull());
      await waitFor(() => expect(screen.getByTestId('calendar-write-toggle').props.disabled).toBe(true));
      for (const id of ['calendar-read-toggle', 'calendar-write-toggle']) {
        expect(screen.getByTestId(id).props.value).toBe(false);
        expect(screen.getByTestId(id).props.disabled).toBe(true);
        expect(screen.getByTestId(id).props.accessibilityState).toEqual(expect.objectContaining({ checked: false }));
      }

      access.mockResolvedValue('granted');
      await act(async () => { fire('active'); });
      await waitFor(() => expect(screen.queryByTestId('calendar-permission-denied')).toBeNull());
      await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.value).toBe(true));
      expect(screen.getByTestId('calendar-write-toggle').props.value).toBe(true);
    } finally {
      delete process.env.EXPO_PUBLIC_FEATURE_CALENDAR_WRITE;
    }
  });
});

/**
 * UAT round 6, batch 4, D-c (shot 759): after «افصل وامسح الأوقات المشغولة» and
 * then connecting again, «انفصل. الأوقات المشغولة راحت…» stayed under the
 * button, with the calendars listed and read again, until a relaunch.
 */
describe('connecting again after a disconnect', () => {
  it('takes the "disconnected" line away', async () => {
    jest.spyOn(calendarEndpoints, 'deleteCalendarBusy').mockResolvedValue({ success: true, deleted: 0 } as never);
    jest.spyOn(calendarEndpoints, 'disconnectAccountCalendars').mockResolvedValue({ success: true, deleted: 0 } as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('calendar-disconnect'));
    await fireEvent.press(screen.getByTestId('calendar-disconnect-confirm'));
    await waitFor(() => expect(screen.queryByTestId('calendar-disconnect-result')).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.value).toBe(false));

    await fireEvent(screen.getByTestId('calendar-read-toggle'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.value).toBe(true));
    expect(screen.queryByTestId('calendar-disconnect-result')).toBeNull();
  });

  it('takes it away when reading comes back from somewhere else too', async () => {
    jest.spyOn(calendarEndpoints, 'deleteCalendarBusy').mockResolvedValue({ success: true, deleted: 0 } as never);
    jest.spyOn(calendarEndpoints, 'disconnectAccountCalendars').mockResolvedValue({ success: true, deleted: 0 } as never);
    await show();
    await waitFor(() => expect(screen.queryByTestId('calendar-device-g-work')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('calendar-disconnect'));
    await fireEvent.press(screen.getByTestId('calendar-disconnect-confirm'));
    await waitFor(() => expect(screen.queryByTestId('calendar-disconnect-result')).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.value).toBe(false));

    // The Trust Center's switch, not this screen's: the account says yes again.
    consent = true;
    await act(async () => { await client.invalidateQueries(); });
    await waitFor(() => expect(screen.getByTestId('calendar-read-toggle').props.value).toBe(true));
    expect(screen.queryByTestId('calendar-disconnect-result')).toBeNull();
  });
});
