/**
 * What «وضع القديم جانبًا» may move, and when each comes back. Pure.
 *
 * Old is: still open, on Today only because its day went by or because it
 * never had one, and nobody has touched it for three full days. Anything dated
 * today or later stays, and so does anything this rule cannot read: leaving an
 * old item in place is untidy, hiding one that is coming up is a broken
 * promise.
 */
import type { Commitment } from '../../api/schemas/common';
import { dayKey, shiftDayKey } from '../../i18n/format';
import { resolveTimeZone } from '../../i18n/timezone';
import { instantForWallClock } from '../../lib/time/zoneOffset';
import { isEventView } from '../commitments/eventEnded';
import { toViewModel } from '../commitments/model';
import type { SavedPlacement } from '../plan/savedPlacement';

export const UNTOUCHED_MS = 72 * 60 * 60 * 1000;

/** Two weeks of quiet, then one a morning: never the whole pile again on one day. */
export const ASIDE_DAYS = 14;
const ASIDE_HOUR = 9;

const OPEN: ReadonlySet<string> = new Set(['active', 'deferred', 'missed']);

export interface OldItemsContext {
  now: Date;
  timeZone: string;
  /** Where saved days and the accepted plan put things. */
  placements: ReadonlyMap<string, SavedPlacement>;
  /** Ids that stay whatever else they say: the matches. */
  keep: ReadonlySet<string>;
}

export function oldItems(items: readonly Commitment[], ctx: OldItemsContext): Commitment[] {
  return items.filter((item) => isOld(item, ctx)).sort(byReturnOrder);
}

function isOld(item: Commitment, { now, timeZone, placements, keep }: OldItemsContext): boolean {
  if (!OPEN.has(item.status) || keep.has(item.id) || item.locationTrigger) return false;
  // Postponing it would move the event in the person's own calendar too.
  if (item.deviceCalendarLink?.state === 'linked') return false;
  if (isEventView(toViewModel(item, now.toISOString()))) return false;

  const placed = placements.get(item.id);
  if (placed && placed.date >= dayKey(now, timeZone)) return false;

  // Written so that a date nobody can read (NaN) fails the test and stays.
  const untouched = (at: string | null) => at === null || now.getTime() - Date.parse(at) >= UNTOUCHED_MS;
  if (![item.createdAt, item.updatedAt, item.confirmedAt ?? null].every(untouched)) return false;

  const zones = [timeZone, resolveTimeZone(item.timeSpec.timezone)];
  const gone = (at: string | null) => {
    if (at === null) return true;
    const date = new Date(at);
    return Number.isFinite(date.getTime()) && zones.every((zone) => dayKey(date, zone) < dayKey(now, zone));
  };
  return [item.timeSpec.dueAt, item.timeSpec.endAt, item.timeSpec.remindAt, item.postponedUntil].every(gone);
}

const WEIGHT: Record<Commitment['priority']['level'], number> = { high: 0, normal: 1, low: 2 };

/** What matters most, then what was touched last, is the first to come back. */
function byReturnOrder(a: Commitment, b: Commitment): number {
  return WEIGHT[a.priority.level] - WEIGHT[b.priority.level] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
}

/** One instant per item, a morning apart. */
export function returnTimes(count: number, now: Date, timeZone: string): string[] {
  const today = dayKey(now, timeZone);
  return Array.from({ length: count }, (_, index) => {
    const [year, month, day] = shiftDayKey(today, ASIDE_DAYS + index).split('-').map(Number) as [number, number, number];
    return instantForWallClock({ year, month, day, hour: ASIDE_HOUR }, timeZone).toISOString();
  });
}
