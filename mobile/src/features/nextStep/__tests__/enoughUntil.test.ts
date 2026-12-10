import { describe, expect, it } from '@jest/globals';
import { enoughUntil } from '../enoughUntil';
import type { CommitmentView } from '../../commitments/model';

const ZONE = 'Asia/Jerusalem'; // UTC+2 in December
const at = (hhmm: string, day = '2026-12-10') => new Date(`${day}T${hhmm}:00+02:00`);
const item = (shownAt: string | null, over: Partial<CommitmentView> = {}): CommitmentView => ({
  id: 'c', title: 'x', importance: 'should', status: 'active', shownAt, isPast: false,
  importanceIsStated: true, rank: undefined, reasonCodes: [], ...over,
});
const TOMORROW = at('09:00', '2026-12-11').toISOString();

describe('when «enough for now» brings the step back', () => {
  it.each([
    ['nothing is known about the item', null],
    ['it has no time', item(null)],
    ['it is due on another day', item(at('12:00', '2026-12-14').toISOString())],
    ['it was due on an earlier day', item(at('12:00', '2026-12-08').toISOString(), { isPast: true })],
  ])('tomorrow morning when %s', (_why, view) => {
    expect(enoughUntil(at('10:00'), ZONE, view)).toBe(TOMORROW);
  });

  it('three hours on when it is due later today', () => {
    expect(enoughUntil(at('10:00'), ZONE, item(at('18:00').toISOString()))).toBe(at('13:00').toISOString());
  });

  it('never at or after its own time when an earlier hour is left', () => {
    expect(enoughUntil(at('10:00'), ZONE, item(at('12:00').toISOString()))).toBe(at('11:00').toISOString());
  });

  it('an hour on when its time is within the hour, three when it passed earlier today', () => {
    expect(enoughUntil(at('10:00'), ZONE, item(at('10:30').toISOString()))).toBe(at('11:00').toISOString());
    expect(enoughUntil(at('10:00'), ZONE, item(at('08:00').toISOString(), { isPast: true }))).toBe(at('13:00').toISOString());
  });

  it('later today for a whole day that is today', () => {
    expect(enoughUntil(at('10:00'), ZONE, item(at('00:00').toISOString(), { allDay: true }))).toBe(at('13:00').toISOString());
  });

  it('never past midnight: an hour when three would be tomorrow, the morning when even one would', () => {
    expect(enoughUntil(at('22:00'), ZONE, item(at('09:00').toISOString(), { isPast: true }))).toBe(at('23:00').toISOString());
    expect(enoughUntil(at('23:30'), ZONE, item(at('09:00').toISOString(), { isPast: true }))).toBe(TOMORROW);
  });
});
