/**
 * The Done button on the Android widget (launch10, owner decision 10).
 *
 * ── What a press does ────────────────────────────────────────────
 *
 *  1. The press is checked against the snapshot on disk: same snapshot, same
 *     account, an item that is in it, with a title the person can see. Any
 *     doubt and nothing is finished; the app opens instead.
 *  2. It is written to the same outbox a notification's Done uses
 *     (`lib/deviceSettings/actionOutbox.ts`), held for `UNDO_MS`. From here a
 *     killed process loses nothing: the app's next start, the next widget tick
 *     or the next notification press sends it.
 *  3. The widget says «جارٍ الحفظ…» with an undo in the button's place. Undo
 *     takes the held tap out of the outbox, so nothing was ever sent.
 *  4. After the hold it is sent, once, with the session Firebase kept. Only a
 *     server that said yes makes the widget say it is saved. Anything else is
 *     said as what it is: on this phone only, already changed, or not saved.
 *
 * ── Whose press ──────────────────────────────────────────────────
 *
 * The account is the one the snapshot was written for, not whoever the headless
 * task finds signed in: the snapshot is cleared at sign-out, and the send goes
 * out only under that same uid (`asUid`). With no session yet, or another one,
 * the tap waits in its own account's outbox.
 *
 * The press carries the item's id, the snapshot's instant and a hash of the
 * account — no token, no title, not the uid itself.
 *
 * Network, auth and time come in through `WidgetDoneDeps`; the real ones are in
 * `widgetDoneEffects.ts`.
 */
import { enqueueTap, loadOutbox, withdrawTap, type OutboxItem, type OutboxState } from '../../lib/deviceSettings/actionOutbox';
import {
  loadAndroidWidgetSnapshot,
  loadWidgetDoneNote,
  saveAndroidWidgetSnapshot,
  saveWidgetDoneNote,
  updateAndroidWidgetSnapshot,
  type WidgetDoneNoteKind,
} from '../../lib/deviceSettings/widget';
import { ConflictError, ForbiddenError, NotFoundError } from '../../api/errors';
import { displayStateOf, parseSnapshot, type WidgetSnapshot } from './snapshot';

/** The widget's own click actions; anything else is not one of ours. */
export const WIDGET_DONE_ACTION = 'MAYBESITTER_DONE';
export const WIDGET_UNDO_ACTION = 'MAYBESITTER_UNDO_DONE';

/** How long a Done is held before it is sent. The app's own toast gives five seconds; the launcher adds one. */
export const UNDO_MS = 6_000;
/** An undo this soon after the press is the second half of a double tap on the same spot. */
export const DOUBLE_TAP_MS = 1_000;
/** How long the widget says «saved» before it goes back to only the next item. */
export const SAID_MS = 2_500;
/** A line older than this says nothing about now. */
export const NOTE_TTL_MS = 60_000;

const PRESS_PREFIX = 'widget:';
const ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Which account, without saying it: FNV-1a over the uid, twice seeded. */
export function accountTag(uid: string): string {
  const hash = (seed: number) => {
    let value = seed;
    for (let index = 0; index < uid.length; index += 1) {
      value = Math.imul(value ^ uid.charCodeAt(index), 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, '0');
  };
  return `${hash(0x811c9dc5)}${hash(0x01000193)}`;
}

export type WidgetPress = { readonly id: string; readonly snapshot: string; readonly account: string };

/** What a button carries. Null when this snapshot cannot be acted on at all. */
export function pressData(snapshot: WidgetSnapshot, id: string): WidgetPress | null {
  return typeof snapshot.account === 'string' && snapshot.account !== ''
    ? { id, snapshot: snapshot.generatedAt, account: accountTag(snapshot.account) }
    : null;
}

export function readPress(data: unknown): WidgetPress | null {
  if (!data || typeof data !== 'object') return null;
  const { id, snapshot, account } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !ITEM_ID.test(id)) return null;
  if (typeof snapshot !== 'string' || Number.isNaN(Date.parse(snapshot))) return null;
  if (typeof account !== 'string' || account === '') return null;
  return { id, snapshot, account };
}

/** The account to act for, when the press was drawn from this very snapshot. */
function accountOf(press: WidgetPress, snapshot: WidgetSnapshot | null): string | null {
  if (!snapshot || typeof snapshot.account !== 'string' || snapshot.account === '') return null;
  return press.account === accountTag(snapshot.account) ? snapshot.account : null;
}

function mayFinish(press: WidgetPress, snapshot: WidgetSnapshot, now: Date): boolean {
  if (press.snapshot !== snapshot.generatedAt) return false;
  if (displayStateOf(snapshot, now) !== 'populated') return false;
  const item = snapshot.items.find((entry) => entry.id === press.id);
  return item !== undefined && item.canComplete === true && !item.titleRedacted
    && !(snapshot.settledIds ?? []).includes(press.id);
}

const isDone = (id?: string) => (item: OutboxItem) => item.action === 'complete' && (id === undefined || item.commitmentId === id);
const fromWidget = (item: OutboxItem) => item.dedupeKey.startsWith(PRESS_PREFIX);

/** What the widget draws on top of the snapshot. */
export type WidgetDoneView = {
  /** Held, with its undo. */
  readonly holding: string | null;
  /** Finished here, so not offered again, whatever the snapshot still lists. */
  readonly hidden: readonly string[];
  readonly note: WidgetDoneNoteKind | 'queued' | null;
};

export const NO_DONE: WidgetDoneView = Object.freeze({ holding: null, hidden: Object.freeze([]), note: null });

/** Pure: the view from what is on disk. */
export function doneViewOf(
  snapshot: WidgetSnapshot | null,
  outbox: OutboxState,
  note: { account: string; kind: WidgetDoneNoteKind; at: number } | null,
  now: Date,
): WidgetDoneView {
  const account = snapshot?.account;
  if (!snapshot || !account) return NO_DONE;
  const pending = outbox.items.filter(isDone());
  const held = pending.filter((item) => {
    const age = now.getTime() - Date.parse(item.occurredAt);
    return fromWidget(item) && item.attempts === 0 && age < UNDO_MS && age >= 0;
  });
  const holding = held[held.length - 1]?.commitmentId ?? null;
  const waiting = pending.filter((item) => item.commitmentId !== holding).map((item) => item.commitmentId);
  const fresh = note && note.account === account && Math.abs(now.getTime() - note.at) < NOTE_TTL_MS ? note.kind : null;
  return {
    holding,
    hidden: [...new Set([...waiting, ...(snapshot.settledIds ?? [])])].filter((id) => id !== holding),
    // Waiting outranks an older answer: something here is still only on the phone.
    note: waiting.length > 0 ? 'queued' : fresh,
  };
}

/** Reads the snapshot and what was pressed on it, together. */
export async function loadWidgetState(
  raw: string | null,
  now: Date,
): Promise<{ snapshot: WidgetSnapshot | null; done: WidgetDoneView }> {
  const snapshot = parseSnapshot(raw);
  if (!snapshot?.account) return { snapshot, done: NO_DONE };
  const [outbox, note] = await Promise.all([loadOutbox(snapshot.account), loadWidgetDoneNote()]);
  return { snapshot, done: doneViewOf(snapshot, outbox, note, now) };
}

/** Who hears that a press on the widget reached the server: the app, when it is alive. */
const settledListeners = new Set<() => void>();
export function onWidgetDoneSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

export type SentReport = (item: OutboxItem, outcome: 'sent' | 'drop' | 'retry', error: unknown) => void;

export interface WidgetDoneDeps {
  now(): Date;
  newId(): string;
  wait(ms: number): Promise<void>;
  /** The uid Firebase restores, or null when it does not within its wait. Never rejects. */
  signedInAccount(): Promise<string | null>;
  /** Whether a token is at hand now. Without one nothing is sent: a tokenless 401 would sign the person out. */
  hasToken(): Promise<boolean>;
  /** The uid signed in at this moment. */
  currentAccount(): string | null;
  /** Sends what is due in this account's outbox, under this account only. */
  flush(account: string, report: SentReport): Promise<void>;
  /** Nothing else rings for something finished. */
  silenceReminders(account: string, commitmentId: string): Promise<void>;
  openApp(): void;
  redraw(): Promise<void>;
}

async function readState(): Promise<WidgetSnapshot | null> {
  return parseSnapshot(await loadAndroidWidgetSnapshot());
}

async function isPending(account: string, id: string): Promise<boolean> {
  return (await loadOutbox(account)).items.some(isDone(id));
}

/** Marks an item finished in the snapshot on disk, if it is still that account's. */
function settleInSnapshot(account: string, id: string): Promise<void> {
  return updateAndroidWidgetSnapshot((json) => {
    const snapshot = parseSnapshot(json);
    if (!snapshot || snapshot.account !== account || !snapshot.items.some((item) => item.id === id)) return null;
    return JSON.stringify({ ...snapshot, settledIds: [...new Set([...(snapshot.settledIds ?? []), id])] });
  });
}

/**
 * Sends what waits in this account's outbox and records what came of each Done.
 * Answers the word for the last one, or null when none was answered.
 *
 * `session` is started by the caller so it can restore while the hold runs.
 */
async function deliver(account: string, session: Promise<string | null>, deps: WidgetDoneDeps): Promise<WidgetDoneNoteKind | null> {
  if ((await session) !== account || !(await deps.hasToken())) return null;
  const answered: { id: string; kind: WidgetDoneNoteKind }[] = [];
  let shutOut = false;
  await deps.flush(account, (item, outcome, error) => {
    if (error instanceof ForbiddenError && (error.reason === 'revoked' || error.reason === 'deleted')) shutOut = true;
    if (item.action !== 'complete' || outcome === 'retry') return;
    const kind = outcome === 'sent' ? 'saved'
      : error instanceof NotFoundError || error instanceof ConflictError ? 'changed'
        : 'notSaved';
    answered.push({ id: item.commitmentId, kind });
  });
  // The server ended this session or this account. Nothing of it stays on the
  // home screen: no React tree is here to run the sign-out's own cleanup.
  if (shutOut || deps.currentAccount() !== account) {
    await clearSnapshotOf(account);
    return null;
  }
  for (const { id, kind } of answered) if (kind !== 'notSaved') await settleInSnapshot(account, id);
  const last = answered[answered.length - 1]?.kind ?? null;
  if (last) {
    await saveWidgetDoneNote({ account, kind: last, at: deps.now().getTime() });
    settledListeners.forEach((listener) => listener());
  }
  return last;
}

/** Clears the snapshot, only if it is still this account's: another one may have signed in by now. */
async function clearSnapshotOf(account: string): Promise<void> {
  const snapshot = await readState();
  if (snapshot?.account === account) await saveAndroidWidgetSnapshot(null);
}

/** A press on Done. */
export async function handleDonePress(data: unknown, deps: WidgetDoneDeps): Promise<void> {
  const press = readPress(data);
  const snapshot = await readState();
  const account = press ? accountOf(press, snapshot) : null;
  if (!press || !snapshot || !account) return turnAway(deps);

  // A second press on a button that was not redrawn yet: the first one counted.
  if ((snapshot.settledIds ?? []).includes(press.id) || await isPending(account, press.id)) {
    await deps.redraw();
    return;
  }
  if (!mayFinish(press, snapshot, deps.now())) return turnAway(deps);

  const at = deps.now();
  const kept = await enqueueTap(account, {
    commitmentId: press.id,
    action: 'complete',
    notificationId: `${PRESS_PREFIX}${press.id}`,
    // One press per drawn snapshot, however often it is delivered.
    deliveredAt: Date.parse(snapshot.generatedAt),
    notBefore: at.getTime() + UNDO_MS,
  }, deps.newId, at);
  if (!kept) {
    // The twin of this press won the race, or the phone did not keep it.
    if (!(await isPending(account, press.id))) {
      await saveWidgetDoneNote({ account, kind: 'notSaved', at: at.getTime() });
    }
    await deps.redraw();
    return;
  }

  await deps.redraw();
  const session = deps.signedInAccount();
  await deps.wait(UNDO_MS);

  // Taken back, signed out, or already sent by the app while this waited.
  if (!(await isPending(account, press.id))) {
    await deps.redraw();
    return;
  }
  const said = await deliver(account, session, deps);
  // Only once the server answered for this one: a Done still waiting for a
  // connection keeps its reminders.
  if (said !== null && said !== 'notSaved' && !(await isPending(account, press.id))) {
    await deps.silenceReminders(account, press.id);
  }
  await deps.redraw();
  if (said !== 'saved') return;

  await deps.wait(SAID_MS);
  const note = await loadWidgetDoneNote();
  if (note?.account === account && note.kind === 'saved') await saveWidgetDoneNote(null);
  await deps.redraw();
}

/** A press on the undo that stands where Done stood. */
export async function handleUndoPress(data: unknown, deps: WidgetDoneDeps): Promise<void> {
  const press = readPress(data);
  const account = press ? accountOf(press, await readState()) : null;
  if (!press || !account) return turnAway(deps);
  const now = deps.now().getTime();
  // Finding nothing is not an error: it was sent in the meantime, and the
  // redraw says what came of it.
  await withdrawTap(account, (item) => isDone(press.id)(item) && fromWidget(item)
    && now - Date.parse(item.occurredAt) >= DOUBLE_TAP_MS);
  await deps.redraw();
}

/**
 * The launcher's half-hourly wake: a Done that could not be sent goes now.
 * It reads nothing from the server; with an empty outbox it does nothing.
 */
export async function flushWaitingDone(deps: WidgetDoneDeps): Promise<boolean> {
  const account = (await readState())?.account;
  if (!account) return false;
  const now = deps.now().getTime();
  const due = (await loadOutbox(account)).items.some((item) => isDone()(item) && item.nextAttemptAt <= now);
  if (!due) return false;
  return (await deliver(account, deps.signedInAccount(), deps)) !== null;
}

/** Not a press this phone can vouch for: the app opens, and the widget is drawn as it now is. */
async function turnAway(deps: WidgetDoneDeps): Promise<void> {
  deps.openApp();
  await deps.redraw();
}
