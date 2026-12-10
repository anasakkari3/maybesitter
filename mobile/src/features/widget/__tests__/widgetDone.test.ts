/**
 * The Done button on the Android widget (launch10): what a press is allowed to
 * do, and what the widget may say about it. The outbox and the stores are the
 * real ones over the AsyncStorage mock; only the network, the session and the
 * clock are faked.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ConflictError, ForbiddenError, NetworkError, NotFoundError, ValidationError } from '../../../api/errors';
import { enqueueTap, flushOutbox, loadOutbox, outboxStorageKey, type SendOutcome } from '../../../lib/deviceSettings/actionOutbox';
import {
  ANDROID_WIDGET_SNAPSHOT_KEY,
  loadAndroidWidgetSnapshot,
  loadWidgetDoneNote,
  saveAndroidWidgetSnapshot,
  saveWidgetDoneNote,
  updateAndroidWidgetSnapshot,
} from '../../../lib/deviceSettings/widget';
import { strings } from '../../../i18n/strings';
import { outcomeOfError } from '../../reminders/outboxSender';
import { widgetLabelsFor } from '../labels';
import { SNAPSHOT_TTL_MS, parseSnapshot, type WidgetItem, type WidgetSnapshot } from '../snapshot';
import {
  DOUBLE_TAP_MS,
  UNDO_MS,
  accountTag,
  flushWaitingDone,
  handleDonePress,
  handleUndoPress,
  loadWidgetState,
  onWidgetDoneSettled,
  pressData,
  type WidgetDoneDeps,
  type WidgetDoneView,
} from '../widgetDone';

const START = Date.UTC(2026, 11, 10, 9, 0);
const ME = 'uid-me';
const OTHER = 'uid-other';

function item(id: string, overrides: Partial<WidgetItem> = {}): WidgetItem {
  return {
    id, title: `title of ${id}`, titleRedacted: false, redactionReason: null, priority: 'must', timeLabel: null,
    dueAt: null, category: null, isNextStep: false, canComplete: true, link: `maybesitter://commitments/${id}`, ...overrides,
  };
}

function snapshotOf(overrides: Partial<WidgetSnapshot> = {}): WidgetSnapshot {
  return {
    contract: 'commitmentSnapshot', schemaVersion: 1,
    generatedAt: new Date(START).toISOString(), expiresAt: new Date(START + SNAPSHOT_TTL_MS).toISOString(),
    surface: 'widget', titlePrivacy: { mode: 'allowedSurfacesOnly', allowedSurfaceIds: ['widget'] },
    locale: 'en', direction: 'ltr', appearance: 'dark', labels: widgetLabelsFor(strings.en),
    links: { capture: 'maybesitter://capture', today: 'maybesitter://today' },
    items: [item('a'), item('b'), item('c')], account: ME, ...overrides,
  };
}

let clock: number;
let signedIn: string | null;
let token: boolean;
let sent: { id: string; clientActionId: string; as: string }[];
let answer: (id: string) => unknown;
let drawn: WidgetDoneView[];
let opened: number;
let silenced: string[];
/** Runs at the start of each wait, as whatever happens meanwhile on the phone. */
let meanwhile: (ms: number) => Promise<void>;
let ids: number;

function deps(): WidgetDoneDeps {
  return {
    now: () => new Date(clock),
    newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    async wait(ms) {
      const then = meanwhile;
      meanwhile = async () => {};
      await then(ms);
      clock += ms;
    },
    signedInAccount: async () => signedIn,
    hasToken: async () => token,
    currentAccount: () => signedIn,
    async flush(account, report) {
      await flushOutbox(account, async (tap): Promise<SendOutcome> => {
        sent.push({ id: tap.commitmentId, clientActionId: tap.clientActionId, as: account });
        const error = answer(tap.commitmentId);
        const outcome = error ? outcomeOfError(error) : 'sent';
        report(tap, outcome, error ?? null);
        return outcome;
      }, () => clock, () => signedIn === account);
    },
    async silenceReminders(_account, id) { silenced.push(id); },
    openApp: () => { opened += 1; },
    async redraw() {
      drawn.push((await loadWidgetState(await loadAndroidWidgetSnapshot(), new Date(clock))).done);
    },
  };
}

const store = (snapshot: WidgetSnapshot) => saveAndroidWidgetSnapshot(JSON.stringify(snapshot));
const press = (id: string, snapshot = snapshotOf()) => pressData(snapshot, id);
const stored = async () => parseSnapshot(await loadAndroidWidgetSnapshot());
const last = () => drawn[drawn.length - 1]!;
const pendingIds = async (account = ME) => (await loadOutbox(account)).items.map((tap) => tap.commitmentId);

beforeEach(async () => {
  await AsyncStorage.clear();
  clock = START + 60_000;
  signedIn = ME;
  token = true;
  sent = [];
  answer = () => null;
  drawn = [];
  opened = 0;
  silenced = [];
  meanwhile = async () => {};
  ids = 0;
});

describe('a Done that goes through', () => {
  it('is held with an undo, sent once for that item and that account, said as saved, then the next item leads', async () => {
    await store(snapshotOf());
    let heldWhileWaiting: string[] = [];
    meanwhile = async () => { heldWhileWaiting = await pendingIds(); };
    await handleDonePress(press('a'), deps());

    expect(heldWhileWaiting).toEqual(['a']);
    expect(sent).toEqual([{ id: 'a', clientActionId: expect.stringMatching(/^[0-9a-f-]{36}$/) as never, as: ME }]);
    expect(drawn).toEqual([
      { holding: 'a', hidden: [], note: null },
      { holding: null, hidden: ['a'], note: 'saved' },
      { holding: null, hidden: ['a'], note: null },
    ]);
    expect(silenced).toEqual(['a']);
    expect(opened).toBe(0);
    expect(await pendingIds()).toEqual([]);
  });

  it('never says saved before the server did', async () => {
    await store(snapshotOf());
    meanwhile = async () => { expect(last()).toEqual({ holding: 'a', hidden: [], note: null }); };
    await handleDonePress(press('a'), deps());
    expect(drawn[0]!.note).toBeNull();
  });

  it('tells a living app to read its lists again', async () => {
    await store(snapshotOf());
    const heard = jest.fn();
    const stop = onWidgetDoneSettled(heard);
    await handleDonePress(press('a'), deps());
    stop();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('survives the process dying during the hold: the tap is on disk, and the next tick sends it', async () => {
    await store(snapshotOf());
    meanwhile = async () => { throw new Error('killed'); };
    await handleDonePress(press('a'), deps()).catch(() => undefined);
    expect(sent).toEqual([]);
    expect(await pendingIds()).toEqual(['a']);
    // Not inside its undo…
    expect(await flushWaitingDone(deps())).toBe(false);
    expect(sent).toEqual([]);
    // …but after it.
    clock += UNDO_MS;
    expect(await flushWaitingDone(deps())).toBe(true);
    expect(sent.map((entry) => entry.id)).toEqual(['a']);
    expect(await pendingIds()).toEqual([]);
  });
});

describe('undo', () => {
  it('taken inside the hold sends nothing, and the item is offered again', async () => {
    await store(snapshotOf());
    meanwhile = async () => {
      clock += DOUBLE_TAP_MS;
      await handleUndoPress(press('a'), deps());
      clock -= DOUBLE_TAP_MS;
    };
    await handleDonePress(press('a'), deps());
    expect(sent).toEqual([]);
    expect(silenced).toEqual([]);
    expect(last()).toEqual({ holding: null, hidden: [], note: null });
    // The same button works again.
    await handleDonePress(press('a'), deps());
    expect(sent.map((entry) => entry.id)).toEqual(['a']);
  });

  it('that lands within the double-tap moment is not an undo', async () => {
    await store(snapshotOf());
    meanwhile = async () => { await handleUndoPress(press('a'), deps()); };
    await handleDonePress(press('a'), deps());
    expect(sent.map((entry) => entry.id)).toEqual(['a']);
  });

  it('too late changes nothing and says nothing untrue', async () => {
    await store(snapshotOf());
    await handleDonePress(press('a'), deps());
    await handleUndoPress(press('a'), deps());
    expect(last().hidden).toEqual(['a']);
    expect(opened).toBe(0);
  });

  it('cannot take back a Done pressed on a notification', async () => {
    await store(snapshotOf());
    await enqueueTap(ME, { commitmentId: 'a', action: 'complete', notificationId: 'a:soft' }, deps().newId, new Date(clock - 5_000));
    await handleUndoPress(press('a'), deps());
    expect(await pendingIds()).toEqual(['a']);
  });
});

describe('pressed twice', () => {
  it('in a row sends one', async () => {
    await store(snapshotOf());
    await Promise.all([handleDonePress(press('a'), deps()), handleDonePress(press('a'), deps())]);
    expect(sent).toHaveLength(1);
    expect(opened).toBe(0);
  });

  it('during the hold sends one, under one id', async () => {
    await store(snapshotOf());
    meanwhile = async () => { await handleDonePress(press('a'), deps()); };
    await handleDonePress(press('a'), deps());
    expect(sent).toHaveLength(1);
  });

  it('after it was saved does nothing more', async () => {
    await store(snapshotOf());
    await handleDonePress(press('a'), deps());
    await handleDonePress(press('a'), deps());
    expect(sent).toHaveLength(1);
    expect(opened).toBe(0);
  });

  it('two different items are two Dones', async () => {
    await store(snapshotOf());
    await handleDonePress(press('a'), deps());
    await handleDonePress(press('b'), deps());
    expect(sent.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(last().hidden.slice().sort()).toEqual(['a', 'b']);
  });
});

describe('a press this phone cannot vouch for opens the app and finishes nothing', () => {
  const refused = async (data: unknown) => {
    await handleDonePress(data, deps());
    expect(sent).toEqual([]);
    expect(await pendingIds(ME)).toEqual([]);
    expect(await pendingIds(OTHER)).toEqual([]);
    expect(opened).toBe(1);
    expect(drawn).toHaveLength(1);
  };

  it('nothing in it, or not what we put there', async () => {
    await store(snapshotOf());
    for (const data of [undefined, null, 'a', {}, { id: 'a' }, { ...press('a'), id: '../../etc' }, { ...press('a'), snapshot: 'yesterday' }, { ...press('a'), id: 7 }]) {
      opened = 0;
      drawn = [];
      await refused(data);
    }
  });

  it('no snapshot: signed out since', async () => refused(press('a')));

  it('a snapshot newer than the one it was drawn from', async () => {
    await store(snapshotOf({ generatedAt: new Date(START + 1).toISOString() }));
    await refused(press('a'));
  });

  it('another account signed in', async () => {
    await store(snapshotOf({ account: OTHER }));
    await refused(press('a'));
  });

  it('yesterday\'s snapshot', async () => {
    await store(snapshotOf());
    clock = START + 24 * 60 * 60 * 1000;
    await refused(press('a'));
  });

  it('an item that is not in it', async () => {
    await store(snapshotOf());
    await refused(press('z'));
  });

  it('an item with a hidden title, or one that may not be finished here', async () => {
    await store(snapshotOf({ items: [item('a', { titleRedacted: true, title: 'Private commitment' }), item('b', { canComplete: false })] }));
    await refused(press('a'));
    opened = 0;
    drawn = [];
    await refused(press('b'));
  });

  it('a snapshot from before this version, which names no account', async () => {
    const { account: _account, ...old } = snapshotOf();
    await store(old as WidgetSnapshot);
    await refused({ id: 'a', snapshot: old.generatedAt, account: accountTag(ME) });
  });
});

describe('what it carries', () => {
  it('is an id, an instant and a hash: no title, no uid', () => {
    const data = press('a')!;
    expect(Object.keys(data).sort()).toEqual(['account', 'id', 'snapshot']);
    expect(JSON.stringify(data)).not.toContain(ME);
    expect(JSON.stringify(data)).not.toContain('title of');
    expect(data.account).not.toBe(accountTag(OTHER));
  });

  it('is nothing for a snapshot with no account', () => {
    expect(pressData(snapshotOf({ account: '' }), 'a')).toBeNull();
  });
});

describe('not sent yet', () => {
  const notSent = async () => {
    expect(await pendingIds()).toEqual(['a']);
    expect(last()).toEqual({ holding: null, hidden: ['a'], note: 'queued' });
    expect(drawn.some((view) => view.note === 'saved')).toBe(false);
  };

  it('offline: kept, said to be on this phone only, and sent by a later tick with the same id', async () => {
    await store(snapshotOf());
    answer = () => new NetworkError('offline');
    await handleDonePress(press('a'), deps());
    await notSent();
    // Not done on the server yet, so its reminder still rings.
    expect(silenced).toEqual([]);

    answer = () => null;
    clock += 30 * 60 * 1000;
    expect(await flushWaitingDone(deps())).toBe(true);
    expect(new Set(sent.map((entry) => entry.clientActionId)).size).toBe(1);
    expect(await pendingIds()).toEqual([]);
  });

  it('the session did not come back in time: nothing is sent', async () => {
    await store(snapshotOf());
    signedIn = null;
    await handleDonePress(press('a'), deps());
    expect(sent).toEqual([]);
    expect(silenced).toEqual([]);
    await notSent();
  });

  it('no token at hand: nothing is sent, so nothing can sign the person out', async () => {
    await store(snapshotOf());
    token = false;
    await handleDonePress(press('a'), deps());
    expect(sent).toEqual([]);
    await notSent();
  });

  it('somebody else is signed in: not sent as them, and kept for its own account', async () => {
    await store(snapshotOf());
    signedIn = OTHER;
    await handleDonePress(press('a'), deps());
    expect(sent).toEqual([]);
    expect(await pendingIds(OTHER)).toEqual([]);
    await notSent();
  });

  it('signed out during the hold: the queue is gone, and nothing is sent or restored', async () => {
    await store(snapshotOf());
    meanwhile = async () => {
      await AsyncStorage.removeItem(outboxStorageKey(ME));
      await saveAndroidWidgetSnapshot(null);
      signedIn = null;
    };
    await handleDonePress(press('a'), deps());
    expect(sent).toEqual([]);
    expect(await loadAndroidWidgetSnapshot()).toBeNull();
  });

  it('a phone that did not keep the press says so', async () => {
    await store(snapshotOf());
    // The store is a jest.fn already: its own implementation is kept and put back.
    const setItem = AsyncStorage.setItem as unknown as jest.Mock<(key: string, value: string) => Promise<void>>;
    const real = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (key, value) => {
      if (key === outboxStorageKey(ME)) throw new Error('disk full');
      return real(key, value);
    });
    await handleDonePress(press('a'), deps());
    setItem.mockImplementation(real);
    expect(sent).toEqual([]);
    expect(last()).toEqual({ holding: null, hidden: [], note: 'notSaved' });
  });
});

describe('the server said no', () => {
  it.each([
    ['finished or dropped elsewhere', () => new ConflictError('closed')],
    ['deleted elsewhere', () => new NotFoundError('gone')],
  ])('%s: it leaves the widget, without a claim that it was saved', async (_name, error) => {
    await store(snapshotOf());
    answer = error;
    await handleDonePress(press('a'), deps());
    expect(last()).toEqual({ holding: null, hidden: ['a'], note: 'changed' });
    expect(await pendingIds()).toEqual([]);
  });

  it('refused for another reason: it stays on the widget, and the widget says it was not saved', async () => {
    await store(snapshotOf());
    answer = () => new ValidationError('no');
    await handleDonePress(press('a'), deps());
    expect(last()).toEqual({ holding: null, hidden: [], note: 'notSaved' });
    expect(silenced).toEqual([]);
  });

  it.each(['revoked', 'deleted'])('the account is %s: nothing of it stays on the home screen', async (reason) => {
    await store(snapshotOf());
    answer = () => new ForbiddenError('no', reason);
    await handleDonePress(press('a'), deps());
    expect(await AsyncStorage.getItem(ANDROID_WIDGET_SNAPSHOT_KEY)).toBeNull();
  });

  it('the session ended for good on the way: nothing of it stays on the home screen', async () => {
    await store(snapshotOf());
    answer = () => { signedIn = null; return new NetworkError('signed out'); };
    await handleDonePress(press('a'), deps());
    expect(await AsyncStorage.getItem(ANDROID_WIDGET_SNAPSHOT_KEY)).toBeNull();
  });

  it('…and never clears the snapshot of whoever signed in since', async () => {
    await store(snapshotOf());
    answer = () => { signedIn = OTHER; return new NetworkError('switched'); };
    meanwhile = async () => {};
    const d = deps();
    const flush = d.flush;
    d.flush = async (account, report) => { await flush(account, report); await store(snapshotOf({ account: OTHER })); };
    await handleDonePress(press('a'), d);
    expect((await stored())?.account).toBe(OTHER);
  });
});

describe('what the widget shows of it', () => {
  it('lists an item again once the app wrote a new snapshot with it: it was reopened', async () => {
    await store(snapshotOf());
    await handleDonePress(press('a'), deps());
    await store(snapshotOf({ generatedAt: new Date(clock).toISOString() }));
    await deps().redraw();
    expect(last().hidden).toEqual([]);
  });

  it('lets an old line go, and never shows another account\'s', async () => {
    await store(snapshotOf());
    await saveWidgetDoneNote({ account: ME, kind: 'changed', at: clock });
    await deps().redraw();
    expect(last().note).toBe('changed');
    clock += 60_000;
    await deps().redraw();
    expect(last().note).toBeNull();
    await saveWidgetDoneNote({ account: OTHER, kind: 'changed', at: clock });
    await deps().redraw();
    expect(last().note).toBeNull();
  });

  it('a tick with nothing waiting asks nothing of anyone', async () => {
    await store(snapshotOf());
    const d = deps();
    const session = jest.fn(d.signedInAccount);
    expect(await flushWaitingDone({ ...d, signedInAccount: session })).toBe(false);
    expect(session).not.toHaveBeenCalled();
  });
});

describe('the snapshot store', () => {
  it('a mark in flight never writes back what the app has just replaced or cleared', async () => {
    await store(snapshotOf());
    const marking = updateAndroidWidgetSnapshot((json) => json);
    const clearing = saveAndroidWidgetSnapshot(null);
    const marking2 = updateAndroidWidgetSnapshot((json) => json);
    await Promise.all([marking, clearing, marking2]);
    expect(await loadAndroidWidgetSnapshot()).toBeNull();
  });

  it('clearing it clears the line too, and an unreadable line is none', async () => {
    await saveWidgetDoneNote({ account: ME, kind: 'saved', at: START });
    await saveAndroidWidgetSnapshot(null);
    expect(await loadWidgetDoneNote()).toBeNull();
    await AsyncStorage.setItem('widget.androidDoneNote.v1', '{"account":1}');
    expect(await loadWidgetDoneNote()).toBeNull();
  });
});
