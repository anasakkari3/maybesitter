/** The record of use, per account, on the device. */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  dismissVisit, expireVisit, forgetAccount, noteLeft, noteUse, peekVisit, resetReturnVisitForTests, setEntries, subscribe, whileWorking, isWorking,
} from '../returnVisitStore';

const ZONE = 'Asia/Jerusalem';
const T0 = Date.parse('2026-12-01T08:00:00Z');
const BACK = Date.parse('2026-12-10T08:00:00Z');
const entry = { id: 'a', until: '2026-12-24T07:00:00.000Z', actionId: 'x', undoId: 'y', moved: true };
/** The app was closed and opened again: memory gone, device storage kept. */
const restart = () => resetReturnVisitForTests();

beforeEach(async () => {
  await AsyncStorage.clear();
  resetReturnVisitForTests();
  jest.restoreAllMocks();
});

describe('the return visit store', () => {
  it('shows after days away, and not on the first use', async () => {
    await noteUse('u1', T0, ZONE);
    expect(peekVisit('u1')).toBeNull();
    restart();
    await noteUse('u1', BACK, ZONE);
    expect(peekVisit('u1')).not.toBeNull();
  });

  it('stays for the day after a restart, with what was set aside', async () => {
    await noteUse('u1', T0, ZONE);
    await noteUse('u1', BACK, ZONE);
    await setEntries('u1', [entry]);
    restart();
    await noteUse('u1', BACK + 60_000, ZONE);
    expect(peekVisit('u1')!.entries).toEqual([entry]);
  });

  it('does not come back after it was dismissed', async () => {
    await noteUse('u1', T0, ZONE);
    await noteUse('u1', BACK, ZONE);
    await dismissVisit('u1');
    expect(peekVisit('u1')).toBeNull();
    restart();
    await noteUse('u1', BACK + 60_000, ZONE);
    expect(peekVisit('u1')).toBeNull();
  });

  it('keeps accounts apart', async () => {
    await noteUse('u1', T0, ZONE);
    await noteUse('u2', BACK, ZONE);
    expect(peekVisit('u2')).toBeNull();
    await noteUse('u1', BACK, ZONE);
    expect(peekVisit('u1')).not.toBeNull();
    expect(peekVisit('u2')).toBeNull();
    expect(peekVisit(null)).toBeNull();
  });

  it('reads the device once when two uses arrive together', async () => {
    await noteUse('u1', T0, ZONE);
    restart();
    const read = jest.spyOn(AsyncStorage, 'getItem').mockClear();
    await Promise.all([noteUse('u1', BACK, ZONE), noteUse('u1', BACK + 1, ZONE)]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(peekVisit('u1')!.startedAt).toBe(BACK);
  });

  it('counts from when the app was left, not from when it was opened', async () => {
    await noteUse('u1', T0, ZONE);
    await noteLeft('u1', BACK);
    expect(peekVisit('u1')).toBeNull();
    restart();
    await noteUse('u1', BACK + 3_600_000, ZONE);
    expect(peekVisit('u1')).toBeNull();
  });

  it('hides at the end of the day, and only then', async () => {
    await noteUse('u1', T0, ZONE);
    await noteUse('u1', BACK, ZONE);
    expireVisit('u1', BACK + 3_600_000);
    expect(peekVisit('u1')).not.toBeNull();
    expireVisit('u1', Date.parse('2026-12-10T22:00:00Z'));
    expect(peekVisit('u1')).toBeNull();
  });

  it('keeps nothing of a deleted account', async () => {
    await noteUse('u1', T0, ZONE);
    await forgetAccount('u1');
    await noteLeft('u1', BACK); // the signed-in tree coming down
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('works without storage, and never throws', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('no storage'));
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('no storage'));
    await noteUse('u1', T0, ZONE);
    expect(peekVisit('u1')).toBeNull();
    await noteUse('u1', BACK, ZONE);
    expect(peekVisit('u1')).not.toBeNull();
  });

  it('runs one set-aside or undo at a time, per account', async () => {
    let finish = () => {};
    const task = jest.fn<() => Promise<void>>().mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = whileWorking('u1', task);
    await whileWorking('u1', task);
    expect(task).toHaveBeenCalledTimes(1);
    expect([isWorking('u1'), isWorking('u2'), isWorking(null)]).toEqual([true, false, false]);
    finish();
    await first;
    expect(isWorking('u1')).toBe(false);
    await expect(whileWorking('u1', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(isWorking('u1')).toBe(false);
  });

  it('tells its readers', async () => {
    const heard = jest.fn();
    const stop = subscribe(heard);
    await noteUse('u1', T0, ZONE);
    await noteUse('u1', BACK, ZONE);
    expect(heard).toHaveBeenCalled();
    heard.mockClear();
    stop();
    await dismissVisit('u1');
    expect(heard).not.toHaveBeenCalled();
  });
});
