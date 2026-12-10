/**
 * Setting the old aside and taking it back. What these hold: an item is
 * counted as moved only when the server said so, one undo covers all of them
 * even when an answer got lost, and a day the person chose meanwhile wins.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AccountChangedError, ConflictError, NetworkError, NotFoundError, ServerError } from '../../../api/errors';
import { noteUse, peekVisit, resetReturnVisitForTests } from '../returnVisitStore';
import { putBack, setAside, type Act } from '../setAside';

const ZONE = 'Asia/Jerusalem';
const NOW = new Date('2026-12-10T08:00:00Z');
const UID = 'u1';
let n = 0;
const uuid = () => `id-${++n}`;
const act = jest.fn<Act>();
const run = (ids: string[]) => setAside({ uid: UID, ids, now: NOW, timeZone: ZONE, act, uuid });
const undo = () => putBack({ uid: UID, act });
const entries = () => peekVisit(UID)!.entries;

beforeEach(async () => {
  await AsyncStorage.clear();
  resetReturnVisitForTests();
  n = 0;
  act.mockReset().mockResolvedValue(undefined);
  await noteUse(UID, NOW.getTime() - 10 * 86_400_000, ZONE);
  await noteUse(UID, NOW.getTime(), ZONE);
});

describe('setAside', () => {
  it('puts each item off to its own morning, once each, and remembers how to undo it', async () => {
    await run(['a', 'b']);
    expect(act.mock.calls).toEqual([
      ['a', 'postpone', { postponedUntil: '2026-12-24T07:00:00.000Z', clientActionId: 'id-1', asUid: UID }],
      ['b', 'postpone', { postponedUntil: '2026-12-25T07:00:00.000Z', clientActionId: 'id-3', asUid: UID }],
    ]);
    expect(entries().map(({ id, moved }) => [id, moved])).toEqual([['a', true], ['b', true]]);
  });

  it('sends one at a time', async () => {
    let open = 0; let most = 0;
    act.mockImplementation(async () => { open += 1; most = Math.max(most, open); await Promise.resolve(); open -= 1; });
    await run(['a', 'b', 'c']);
    expect(most).toBe(1);
  });

  it('remembers every item before the first is sent, so a closed app can still undo', async () => {
    act.mockImplementation(async () => {
      expect(JSON.parse((await AsyncStorage.getItem(`maybesitter.returnVisit.v1.${UID}`))!).visit.entries).toHaveLength(2);
    });
    await run(['a', 'b']);
    expect.assertions(2);
  });

  it('carries on past one the server refuses, and counts only what moved', async () => {
    act.mockRejectedValueOnce(new ServerError('no', 500));
    await run(['a', 'b']);
    expect(entries().map(({ id, moved }) => [id, moved])).toEqual([['a', false], ['b', true]]);
  });

  it('stops when there is no connection rather than failing each one in turn', async () => {
    act.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new NetworkError('offline'));
    await run(['a', 'b', 'c']);
    expect(act).toHaveBeenCalledTimes(2);
    expect(entries().map((entry) => entry.moved)).toEqual([true, false, false]);
  });

  it('stops when another account signed in', async () => {
    act.mockRejectedValueOnce(new AccountChangedError('other'));
    await run(['a', 'b']);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it('tries again with the same ids and times, and not what already moved', async () => {
    act.mockRejectedValueOnce(new ServerError('no', 500));
    await run(['a', 'b']);
    const first = act.mock.calls[0]!;
    act.mockClear();
    await run(['a', 'b']);
    expect(act.mock.calls).toEqual([first]);
    expect(entries().map(({ id, moved }) => [id, moved])).toEqual([['a', true], ['b', true]]);
  });

  it('does nothing without a visit', async () => {
    resetReturnVisitForTests();
    await run(['a']);
    expect(act).not.toHaveBeenCalled();
  });
});

describe('putBack', () => {
  it('lifts exactly the postpones it made', async () => {
    await run(['a', 'b']);
    act.mockClear();
    await undo();
    expect(act.mock.calls).toEqual([
      ['a', 'unpostpone', { postponedUntil: '2026-12-24T07:00:00.000Z', clientActionId: 'id-2', asUid: UID }],
      ['b', 'unpostpone', { postponedUntil: '2026-12-25T07:00:00.000Z', clientActionId: 'id-4', asUid: UID }],
    ]);
    expect(entries()).toEqual([]);
  });

  it('also asks for one whose answer was lost, since it may have moved', async () => {
    act.mockRejectedValueOnce(new NetworkError('timeout'));
    await run(['a']);
    act.mockClear().mockRejectedValueOnce(new ConflictError('not postponed'));
    await undo();
    expect(act).toHaveBeenCalledTimes(1);
    expect(entries()).toEqual([]);
  });

  it('leaves alone what the person has since moved, finished or deleted', async () => {
    await run(['a', 'b']);
    act.mockReset().mockRejectedValueOnce(new ConflictError('elsewhere')).mockRejectedValueOnce(new NotFoundError('gone'));
    await undo();
    expect(entries()).toEqual([]);
  });

  it('keeps what it could not put back, so undo can be pressed again', async () => {
    await run(['a', 'b', 'c']);
    act.mockReset().mockResolvedValue(undefined);
    act.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ServerError('no', 500));
    await undo();
    expect(entries().map((entry) => entry.id)).toEqual(['b']);
    await undo();
    expect(entries()).toEqual([]);
  });

  it('stops at no connection with the rest still listed', async () => {
    await run(['a', 'b']);
    act.mockReset().mockRejectedValue(new NetworkError('offline'));
    await undo();
    expect(act).toHaveBeenCalledTimes(1);
    expect(entries().map((entry) => entry.id)).toEqual(['a', 'b']);
  });
});
