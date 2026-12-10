/**
 * When somebody has been away, and until when the app says so (launch lane
 * `return`). Pure: the clock, the zone and the stored record come in.
 *
 * "Three full days" is 72 hours between two uses, not three dates on a
 * calendar. Counting dates would call a weekend with a late night in it an
 * absence, and would give a different answer after a flight. Only the end of
 * the visit is a calendar question ("the rest of today"), and it is settled
 * once, as an instant, when the visit begins.
 */
import { dayKey, shiftDayKey } from '../../i18n/format';
import { instantForWallClock } from '../../lib/time/zoneOffset';

export const AWAY_MS = 72 * 60 * 60 * 1000;

/** One item «وضع القديم جانبًا» acted on: what it takes to put it back, and nothing about what it is. */
export interface AsideEntry {
  id: string;
  /** The instant it was put off to — the undo names it. */
  until: string;
  /** One id per attempt to move it and one per attempt to put it back, so a repeat of either happens once. */
  actionId: string;
  undoId: string;
  /** The server said yes. False: not sent yet, refused, or no answer came. */
  moved: boolean;
}

export interface ReturnVisit {
  startedAt: number;
  /** Local midnight at the end of the day it began. */
  until: number;
  entries: AsideEntry[];
}

export interface ReturnRecord {
  lastUsedAt: number;
  visit: ReturnVisit | null;
}

/** The app is in front of a signed-in person at `now`. */
export function recordUse(record: ReturnRecord | null, now: number, timeZone: string): ReturnRecord {
  if (!record) return { lastUsedAt: now, visit: null };
  const { visit } = record;
  if (visit && visit.startedAt <= now && now < visit.until) return { lastUsedAt: now, visit };
  if (now - record.lastUsedAt < AWAY_MS) return { lastUsedAt: now, visit: null };
  return { lastUsedAt: now, visit: { startedAt: now, until: endOfLocalDay(now, timeZone), entries: [] } };
}

/** The app left the front at `now`: that is the last use, however long it was open. */
export function recordLeft(record: ReturnRecord, now: number): ReturnRecord {
  return { ...record, lastUsedAt: now };
}

export function endOfLocalDay(now: number, timeZone: string): number {
  const [year, month, day] = shiftDayKey(dayKey(new Date(now), timeZone), 1).split('-').map(Number) as [number, number, number];
  return instantForWallClock({ year, month, day, hour: 0 }, timeZone).getTime();
}

const isEntry = (value: unknown): value is AsideEntry => {
  const entry = value as AsideEntry | null;
  return !!entry && typeof entry === 'object'
    && typeof entry.id === 'string' && typeof entry.until === 'string'
    && typeof entry.actionId === 'string' && typeof entry.undoId === 'string' && typeof entry.moved === 'boolean';
};

/** The stored record, or null for anything that is not one: no record means no card. */
export function parseRecord(raw: string | null): ReturnRecord | null {
  if (!raw) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  const record = value as ReturnRecord | null;
  if (!record || typeof record !== 'object' || !Number.isFinite(record.lastUsedAt)) return null;
  const visit = record.visit;
  const readable = !!visit && typeof visit === 'object' && Number.isFinite(visit.startedAt) && Number.isFinite(visit.until)
    && Array.isArray(visit.entries) && visit.entries.every(isEntry);
  return { lastUsedAt: record.lastUsedAt, visit: readable ? visit : null };
}
