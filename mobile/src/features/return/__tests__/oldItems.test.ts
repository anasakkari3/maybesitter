/**
 * What «وضع القديم جانبًا» may move. Two ways to be wrong, and they are not
 * equal: leaving an old item on Today is untidy, hiding something that is
 * coming up is a broken promise. So every doubt here reads as "not old".
 */
import { describe, expect, it } from '@jest/globals';
import type { Commitment } from '../../../api/schemas/common';
import { dayKey } from '../../../i18n/format';
import { oldItems, returnTimes, UNTOUCHED_MS, type OldItemsContext } from '../oldItems';

const JLM = 'Asia/Jerusalem';
const NOW = new Date('2026-12-10T08:00:00Z'); // 10:00 Thursday in Jerusalem
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const ahead = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();

function item(over: Omit<Partial<Commitment>, 'timeSpec'> & { timeSpec?: Partial<Commitment['timeSpec']> } = {}): Commitment {
  const { timeSpec, ...rest } = over;
  return {
    id: 'c', kind: 'task', title: 'Sort the papers', description: null, person: null, status: 'active',
    priority: { level: 'normal', source: 'default' }, category: null, categorySource: 'inferred',
    currentAckState: 'aware', postponedUntil: null, createdAt: ago(20), updatedAt: ago(10), confirmedAt: ago(20),
    timeSpec: { kind: 'due_by', dueAt: ago(5), endAt: null, remindAt: null, allDay: false, timezone: JLM, ...timeSpec },
    ...rest,
  } as unknown as Commitment;
}

const ctx = (over: Partial<OldItemsContext> = {}): OldItemsContext => ({ now: NOW, timeZone: JLM, placements: new Map(), keep: new Set(), ...over });
const isOld = (commitment: Commitment, over?: Partial<OldItemsContext>) => oldItems([commitment], ctx(over)).length === 1;

const UNDATED = { kind: 'unscheduled', dueAt: null } as const;

describe('oldItems', () => {
  it.each<[string, Commitment, boolean]>([
    ['due five days ago, not touched since', item(), true],
    ['no date, not touched in ten days', item({ timeSpec: UNDATED }), true],
    ['due yesterday, not touched in ten days', item({ timeSpec: { dueAt: ago(1) } }), true],
    ['a passed deadline the person named', item({ timeSpec: { deadline: 'explicit' } }), true],
    ['deferred to a day that has passed', item({ status: 'deferred', postponedUntil: ago(4), currentAckState: 'postponed' }), true],
    ['an all-day task of last week', item({ timeSpec: { allDay: true } }), true],
    ['only a reminder, long gone', item({ timeSpec: { kind: 'unscheduled', dueAt: null, remindAt: ago(5) } }), true],

    ['due in an hour', item({ timeSpec: { dueAt: ahead(1 / 24) } }), false],
    ['due earlier today', item({ timeSpec: { dueAt: ago(2 / 24) } }), false],
    ['due tomorrow', item({ timeSpec: { dueAt: ahead(1) } }), false],
    ['an all-day task today', item({ timeSpec: { allDay: true, dueAt: '2026-12-09T22:00:00Z' } }), false],
    ['ends today though it began last week', item({ timeSpec: { endAt: ahead(0.1) } }), false],
    ['its reminder is still ahead', item({ timeSpec: { remindAt: ahead(2) } }), false],
    ['put off to tomorrow', item({ postponedUntil: ahead(1) }), false],
    ['put off to later today', item({ postponedUntil: ahead(0.1) }), false],
    ['an appointment, even one that passed', item({ timeSpec: { kind: 'scheduled_event', itemKind: 'event' } }), false],
    ['an all-day appointment', item({ timeSpec: { kind: 'scheduled_event', allDay: true } }), false],
    ['has a place reminder', item({ locationTrigger: {} as never }), false],
    ['written down yesterday', item({ timeSpec: UNDATED, createdAt: ago(1), updatedAt: ago(1) }), false],
    ['edited two days ago', item({ updatedAt: ago(2) }), false],
    ['confirmed two days ago', item({ confirmedAt: ago(2) }), false],
    ['done', item({ status: 'completed' }), false],
    ['dropped on purpose', item({ status: 'dropped' }), false],
    ['deleted', item({ status: 'archived' }), false],
    ['not confirmed yet', item({ status: 'pending_confirmation' }), false],
    ['a status this build does not know', item({ status: 'someday' }), false],
    ['a date that cannot be read', item({ timeSpec: { dueAt: 'last week' } }), false],
    ['a last change that cannot be read', item({ updatedAt: 'recently' }), false],
  ])('%s', (_name, commitment, expected) => {
    expect(isOld(commitment)).toBe(expected);
  });

  it('needs three full days untouched', () => {
    const at = (ms: number) => item({ updatedAt: new Date(NOW.getTime() - ms).toISOString() });
    expect(isOld(at(UNTOUCHED_MS))).toBe(true);
    expect(isOld(at(UNTOUCHED_MS - 1_000))).toBe(false);
  });

  it('leaves what a saved or accepted plan holds today or later, not what an old one held', () => {
    const placed = (date: string) => new Map([['c', { date, startsAt: `${date}T09:00:00Z`, endsAt: null }]]);
    expect(isOld(item(), { placements: placed('2026-12-10') })).toBe(false);
    expect(isOld(item(), { placements: placed('2026-12-12') })).toBe(false);
    expect(isOld(item(), { placements: placed('2026-12-08') })).toBe(true);
  });

  it('leaves what is written in the phone calendar: putting it off would move that event too', () => {
    const link = { writerId: 'w', calendarId: 'c', eventId: 'e', contentHash: 'h', writtenAt: '2026-11-01T08:00:00.000Z' };
    expect(oldItems([item({ deviceCalendarLink: { ...link, state: 'linked' } })], ctx())).toEqual([]);
    expect(oldItems([item({ deviceCalendarLink: { ...link, state: 'detached' } })], ctx())).toHaveLength(1);
  });

  it('leaves a match', () => {
    expect(isOld(item(), { keep: new Set(['c']) })).toBe(false);
  });

  it('reads today in the person’s zone and in the zone the date was named in, and keeps it if either says so', () => {
    // 23:00 on the 9th in Jerusalem is already the 10th in Auckland.
    const dueAt = '2026-12-09T21:00:00Z';
    expect(isOld(item({ timeSpec: { dueAt, timezone: JLM } }))).toBe(true);
    expect(isOld(item({ timeSpec: { dueAt, timezone: 'Pacific/Auckland' } }))).toBe(false);
    expect(isOld(item({ timeSpec: { dueAt, timezone: JLM } }), { timeZone: 'Pacific/Auckland' })).toBe(false);
  });

  it('never moves anything dated today or later, whatever else it says', () => {
    // A seeded walk over every field the rule reads: deterministic, so a
    // failure names a case that fails again.
    let seed = 7;
    const next = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
    const zones = ['Asia/Jerusalem', 'UTC', 'America/New_York', 'Pacific/Kiritimati', 'Asia/Kolkata'];
    let moved = 0;
    for (let i = 0; i < 4_000; i += 1) {
      const zone = pick(zones);
      const date = () => (next() < 0.4 ? null : new Date(NOW.getTime() + (next() * 30 - 20) * DAY).toISOString());
      const commitment = item({
        status: pick(['active', 'deferred', 'missed', 'completed']),
        updatedAt: ago(next() * 12), createdAt: ago(12 + next() * 9),
        postponedUntil: date(),
        timeSpec: {
          kind: pick(['unscheduled', 'due_by', 'scheduled_event'] as const), dueAt: date(), endAt: date(), remindAt: date(),
          allDay: next() < 0.2, timezone: pick(zones), itemKind: pick(['event', 'task', 'unsure', undefined] as const),
        },
      });
      if (!isOld(commitment, { timeZone: zone })) continue;
      moved += 1;
      const today = dayKey(NOW, zone);
      for (const field of [commitment.timeSpec.dueAt, commitment.timeSpec.endAt, commitment.timeSpec.remindAt, commitment.postponedUntil]) {
        if (field) expect(dayKey(new Date(field), zone) < today && Date.parse(field) < NOW.getTime()).toBe(true);
      }
    }
    expect(moved).toBeGreaterThan(50);
  });

  it('puts what matters most first, so it is the first to come back', () => {
    const list = oldItems([
      item({ id: 'low', priority: { level: 'low', source: 'user_explicit' } as never }),
      item({ id: 'older', updatedAt: ago(15) }),
      item({ id: 'high', priority: { level: 'high', source: 'user_explicit' } as never }),
      item({ id: 'newer', updatedAt: ago(9) }),
    ], ctx());
    expect(list.map((entry) => entry.id)).toEqual(['high', 'newer', 'older', 'low']);
  });
});

describe('returnTimes', () => {
  it('brings one back each morning at nine, from two weeks on', () => {
    expect(returnTimes(3, NOW, JLM)).toEqual(['2026-12-24T07:00:00.000Z', '2026-12-25T07:00:00.000Z', '2026-12-26T07:00:00.000Z']);
  });

  it('stays at nine across a clock change, and gives every item its own day', () => {
    const times = returnTimes(20, new Date('2026-10-09T08:00:00Z'), JLM); // reaches past 25 October
    expect(new Set(times.map((time) => dayKey(new Date(time), JLM))).size).toBe(20);
    expect(times[0]).toBe('2026-10-23T06:00:00.000Z');
    expect(times[19]).toBe('2026-11-11T07:00:00.000Z');
  });
});
