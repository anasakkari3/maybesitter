/**
 * Editing a habit's days (QA v3, V3-F23-08 and V3-F23-10; small decisions
 * 2026-12-08, item 16).
 *
 * Changing "walk Sun/Tue/Thu" to "Monday only" used to answer 400 «the cadence
 * asks for 1 a week, below minimumOccurrences 3»: the person had to change a
 * hidden minimum too. A patch that changes the cadence and names no bound now
 * moves the stored bounds just as far as the new cadence needs. A patch that
 * names a bound is still held to it, so an impossible habit stays refused.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyHabitPatch, parseHabitPatchInput } from '../../src/contracts/v1/habitContracts.ts';
import { habit } from './habitSupport.ts';

const LATER = '2026-03-03T09:00:00.000Z';

test('fewer days: the floor follows the new cadence', () => {
  const walk = habit({ cadence: { kind: 'weekdays', weekdays: [0, 2, 4] }, minimumOccurrences: 3, maximumOccurrences: 3 });
  const monday = applyHabitPatch(walk, parseHabitPatchInput({ cadence: { kind: 'weekdays', weekdays: [1] } }), LATER);
  assert.deepEqual(monday.cadence, { kind: 'weekdays', weekdays: [1] });
  assert.equal(monday.minimumOccurrences, 1);
  assert.equal(monday.maximumOccurrences, 3, 'the ceiling still holds, so nothing else moves');
});

test('more days: the ceiling follows the new cadence', () => {
  const gym = habit({ cadence: { kind: 'weekly_count', count: 3 }, minimumOccurrences: 3, maximumOccurrences: 3 });
  const five = applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 5 } }), LATER);
  assert.equal(five.maximumOccurrences, 5);
  assert.equal(five.minimumOccurrences, 3, 'the floor still holds, so nothing else moves');
});

test('bounds that still fit the new cadence are kept as they were', () => {
  const loose = habit({ cadence: { kind: 'weekly_count', count: 3 }, minimumOccurrences: 1, maximumOccurrences: 5 });
  const four = applyHabitPatch(loose, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 4 } }), LATER);
  assert.equal(four.minimumOccurrences, 1);
  assert.equal(four.maximumOccurrences, 5);
});

test('a patch that names a bound is still held to it', () => {
  const gym = habit();
  assert.throws(
    () => applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 1 }, minimumOccurrences: 3 }), LATER),
    /below minimumOccurrences 3/,
  );
  assert.throws(
    () => applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 5 }, maximumOccurrences: 3 }), LATER),
    /above maximumOccurrences 3/,
  );
});
