/**
 * The return visit of each account on this phone: in memory once read, kept on
 * the device behind it. A module store rather than component state, because
 * the mount that records use, the card, and whoever asks `useReturnVisit` are
 * three places that must give one answer.
 */
import { clearReturnRecord, loadReturnRecord, saveReturnRecord } from '../../lib/deviceSettings/returnVisit';
import { parseRecord, recordLeft, recordUse, type AsideEntry, type ReturnRecord, type ReturnVisit } from './returnVisit';

const records = new Map<string, ReturnRecord>();
const loading = new Map<string, Promise<ReturnRecord | null>>();
const listeners = new Set<() => void>();
/** Accounts whose set-aside or undo is on its way. Here and not in the card, which a tab switch takes down. */
const working = new Set<string>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The visit to show this account now, or null. Null until its use was recorded. */
export function peekVisit(uid: string | null): ReturnVisit | null {
  return uid === null ? null : records.get(uid)?.visit ?? null;
}

export function isWorking(uid: string | null): boolean {
  return uid !== null && working.has(uid);
}

/** Runs `task` unless one is already running for this account. */
export async function whileWorking(uid: string, task: () => Promise<void>): Promise<void> {
  if (working.has(uid)) return;
  working.add(uid);
  tell();
  try {
    await task();
  } finally {
    working.delete(uid);
    tell();
  }
}

function tell(): void {
  listeners.forEach((listener) => listener());
}

function put(uid: string, record: ReturnRecord): Promise<void> {
  records.set(uid, record);
  tell();
  return saveReturnRecord(uid, JSON.stringify(record));
}

function read(uid: string): Promise<ReturnRecord | null> {
  let pending = loading.get(uid);
  if (!pending) {
    pending = loadReturnRecord(uid).then(parseRecord);
    loading.set(uid, pending);
  }
  return pending;
}

export async function noteUse(uid: string, now: number, timeZone: string): Promise<void> {
  const stored = records.has(uid) ? null : await read(uid);
  // Another use may have landed while the device was read: it is the newer word.
  await put(uid, recordUse(records.get(uid) ?? stored, now, timeZone));
}

export async function noteLeft(uid: string, now: number): Promise<void> {
  const record = records.get(uid);
  if (record) await put(uid, recordLeft(record, now));
}

export async function dismissVisit(uid: string): Promise<void> {
  const record = records.get(uid);
  if (record?.visit) await put(uid, { ...record, visit: null });
}

export function expireVisit(uid: string, now: number): void {
  const visit = peekVisit(uid);
  if (visit && now >= visit.until) void dismissVisit(uid);
}

export async function setEntries(uid: string, entries: AsideEntry[]): Promise<void> {
  const record = records.get(uid);
  if (record?.visit) await put(uid, { ...record, visit: { ...record.visit, entries } });
}

export async function forgetAccount(uid: string): Promise<void> {
  records.delete(uid);
  loading.delete(uid);
  await clearReturnRecord(uid);
  tell();
}

export function resetReturnVisitForTests(): void {
  records.clear();
  loading.clear();
  listeners.clear();
  working.clear();
}
