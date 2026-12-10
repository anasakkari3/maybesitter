/** When a save may offer reminders: never past twice, never too soon (2026-12). */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadRemindAsk, saveRemindAsk } from '../../../lib/deviceSettings/reminderAsk';
import type { NotificationPermission } from '../../../notifications/permission';
import { EMPTY_REMIND_ASK, remindView, type RemindAskRecord, type RemindView } from '../remindOnSave';

const TODAY = '2026-12-10';
const view = (record: Partial<RemindAskRecord> = {}, over: Partial<Parameters<typeof remindView>[0]> = {}) =>
  remindView({ record: { ...EMPTY_REMIND_ASK, ...record }, today: TODAY, permission: 'undetermined', wanted: true, ...over });

describe('the phone\'s answer', () => {
  it.each<[NotificationPermission, RemindView]>([['undetermined', 'ask'], ['denied', 'blocked'], ['granted', 'none'], ['provisional', 'none']])(
    '%s → %s', (permission, expected) => expect(view({}, { permission })).toBe(expected));

  it('asks nothing of an account that turned reminders off', () => {
    expect(view({}, { wanted: false })).toBe('none');
    expect(view({}, { wanted: false, permission: 'denied' })).toBe('none');
  });
});

describe('how often', () => {
  it('never a third time', () => {
    expect(view({ shown: 2, lastShown: '2026-01-01' })).toBe('none');
    expect(view({ shown: 2, lastShown: '2026-01-01' }, { permission: 'denied' })).toBe('none');
  });

  it('left unanswered: not again the same day, again on another', () => {
    expect(view({ shown: 1, lastShown: TODAY })).toBe('none');
    expect(view({ shown: 1, lastShown: '2026-12-09' })).toBe('ask');
  });

  it('answered "not now": again only after a week', () => {
    expect(view({ shown: 1, lastShown: '2026-12-04', declined: '2026-12-04' })).toBe('none');
    expect(view({ shown: 1, lastShown: '2026-12-03', declined: '2026-12-03' })).toBe('ask');
  });

  it('a phone whose date went backwards is not asked twice in a day', () => {
    expect(view({ shown: 1, lastShown: '2026-12-11' })).toBe('none');
  });

  it('counts days across a month and a year', () => {
    const declined = { shown: 1, lastShown: '2026-12-28', declined: '2026-12-28' };
    expect(view({ ...declined }, { today: '2027-01-03' })).toBe('none');
    expect(view({ ...declined }, { today: '2027-01-04' })).toBe('ask');
  });
});

describe('what is remembered', () => {
  beforeEach(async () => { await AsyncStorage.clear(); });

  it('belongs to one account', async () => {
    await saveRemindAsk('a', { shown: 1, lastShown: TODAY, declined: null });
    expect(await loadRemindAsk('a')).toEqual({ shown: 1, lastShown: TODAY, declined: null });
    expect(await loadRemindAsk('b')).toEqual(EMPTY_REMIND_ASK);
  });

  it.each(['{', '{"shown":"x"}', '{"shown":0,"lastShown":"soon","declined":null}'])('unreadable (%s) counts as already asked', async (stored) => {
    await AsyncStorage.setItem('reminders.ask.v1:a', stored);
    expect(view(await loadRemindAsk('a'))).toBe('none');
  });

  it('so does storage that cannot be read', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('locked'));
    expect(view(await loadRemindAsk('a'))).toBe('none');
  });
});
