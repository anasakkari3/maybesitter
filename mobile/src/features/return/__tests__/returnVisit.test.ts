/**
 * When somebody has been away. Elapsed time, not calendar squares: three full
 * days is 72 hours whatever the zone does, so a flight, a clock change or a
 * visit just before midnight never invents an absence.
 */
import { describe, expect, it } from '@jest/globals';
import { AWAY_MS, endOfLocalDay, parseRecord, recordLeft, recordUse, type ReturnRecord } from '../returnVisit';

const HOUR = 3_600_000;
const JLM = 'Asia/Jerusalem';
const at = (iso: string) => Date.parse(iso);
const used = (iso: string): ReturnRecord => ({ lastUsedAt: at(iso), visit: null });

describe('recordUse', () => {
  it('never shows on the first use of an account on this phone', () => {
    const next = recordUse(null, at('2026-12-10T08:00:00Z'), JLM);
    expect(next).toEqual({ lastUsedAt: at('2026-12-10T08:00:00Z'), visit: null });
  });

  it.each([
    ['one minute', 60_000, false],
    ['two days', 48 * HOUR, false],
    ['a minute short of three days', AWAY_MS - 60_000, false],
    ['exactly three days', AWAY_MS, true],
    ['a month', 30 * 24 * HOUR, true],
  ])('after %s away', (_name, gap, shows) => {
    const start = at('2026-12-01T08:00:00Z');
    expect(recordUse({ lastUsedAt: start, visit: null }, start + (gap as number), JLM).visit !== null).toBe(shows);
  });

  it('counts three midnights crossed in barely two days as not away', () => {
    // 23:50 local Monday to 00:10 local Thursday: three dates later, 48 h 20 min.
    expect(recordUse(used('2026-12-07T21:50:00Z'), at('2026-12-09T22:10:00Z'), JLM).visit).toBeNull();
  });

  it('is the same answer in every zone', () => {
    for (const zone of ['Asia/Jerusalem', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York']) {
      expect(recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-04T07:59:00Z'), zone).visit).toBeNull();
      expect(recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-04T08:00:00Z'), zone).visit).not.toBeNull();
    }
  });

  it('does not let a clock change add or remove a day', () => {
    // Israel leaves DST on 2026-10-25: a wall-clock three days is 73 hours.
    expect(recordUse(used('2026-10-23T06:00:00Z'), at('2026-10-26T05:59:00Z'), JLM).visit).toBeNull();
    expect(recordUse(used('2026-10-23T06:00:00Z'), at('2026-10-26T06:00:00Z'), JLM).visit).not.toBeNull();
  });

  it('reads a clock that was set back as a use, and starts counting again from it', () => {
    const next = recordUse(used('2026-12-10T08:00:00Z'), at('2026-12-01T08:00:00Z'), JLM);
    expect(next).toEqual({ lastUsedAt: at('2026-12-01T08:00:00Z'), visit: null });
  });

  it('keeps the visit that shows it: opening again the same day does not reset it', () => {
    const first = recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-10T06:00:00Z'), JLM);
    const again = recordUse(first, at('2026-12-10T15:00:00Z'), JLM);
    expect(again.visit).toEqual(first.visit);
    expect(again.lastUsedAt).toBe(at('2026-12-10T15:00:00Z'));
  });

  it('ends at that day’s local midnight', () => {
    const first = recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-10T21:30:00Z'), JLM); // 23:30 local
    expect(first.visit!.until).toBe(at('2026-12-10T22:00:00Z'));
    expect(recordUse(first, at('2026-12-10T21:59:59Z'), JLM).visit).not.toBeNull();
    expect(recordUse(first, at('2026-12-10T22:00:00Z'), JLM).visit).toBeNull();
  });

  it('shows again after another absence, with nothing carried over', () => {
    const first = recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-10T06:00:00Z'), JLM);
    const held = { ...first, visit: { ...first.visit!, entries: [{ id: 'a', until: 'x', actionId: 'y', undoId: 'z', moved: true }] } };
    const later = recordUse(held, at('2026-12-20T06:00:00Z'), JLM);
    expect(later.visit!.entries).toEqual([]);
    expect(later.visit!.startedAt).toBe(at('2026-12-20T06:00:00Z'));
  });

  it('drops a visit that starts in the future, after the clock went back', () => {
    const first = recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-10T06:00:00Z'), JLM);
    expect(recordUse(first, at('2026-12-09T06:00:00Z'), JLM).visit).toBeNull();
  });
});

describe('recordLeft', () => {
  it('moves the last use to when the app was left, and never starts a visit', () => {
    const next = recordLeft(used('2026-12-01T08:00:00Z'), at('2026-12-09T08:00:00Z'));
    expect(next).toEqual({ lastUsedAt: at('2026-12-09T08:00:00Z'), visit: null });
  });
});

describe('endOfLocalDay', () => {
  it.each([
    ['an ordinary evening', '2026-12-10T20:00:00Z', JLM, '2026-12-10T22:00:00Z'],
    ['the 25-hour day', '2026-10-24T22:30:00Z', JLM, '2026-10-25T22:00:00Z'],
    ['the 23-hour day', '2026-03-27T00:30:00Z', JLM, '2026-03-27T21:00:00Z'],
    ['half-hour zones', '2026-12-10T12:00:00Z', 'Asia/Kolkata', '2026-12-10T18:30:00Z'],
    ['west of UTC', '2026-12-11T02:00:00Z', 'America/New_York', '2026-12-11T05:00:00Z'],
  ])('%s', (_name, now, zone, end) => {
    expect(new Date(endOfLocalDay(at(now), zone)).toISOString()).toBe(new Date(end).toISOString());
  });
});

describe('parseRecord', () => {
  it('reads back what was written', () => {
    const record = recordUse(used('2026-12-01T08:00:00Z'), at('2026-12-10T06:00:00Z'), JLM);
    expect(parseRecord(JSON.stringify(record))).toEqual(record);
  });

  it.each([null, '', 'nonsense', '[]', '{}', '{"lastUsedAt":"soon"}', '{"lastUsedAt":null,"visit":null}'])('reads %p as no record', (raw) => {
    expect(parseRecord(raw)).toBeNull();
  });

  it('keeps the last use when only the visit is unreadable', () => {
    expect(parseRecord('{"lastUsedAt":5,"visit":{"until":"x"}}')).toEqual({ lastUsedAt: 5, visit: null });
    expect(parseRecord('{"lastUsedAt":5,"visit":{"startedAt":1,"until":9,"entries":[{"id":3}]}}')).toEqual({ lastUsedAt: 5, visit: null });
  });
});
