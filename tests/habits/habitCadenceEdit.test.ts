/**
 * Editing a habit's days (QA v3, V3-F23-08 and V3-F23-10; small decisions
 * 2026-12-08, item 16; PR 902 review).
 *
 * Changing "walk Sun/Tue/Thu" to "Monday only" used to answer 400 «the cadence
 * asks for 1 a week, below minimumOccurrences 3»: the person had to change a
 * hidden minimum too. A patch that changes the cadence and names no bound now
 * moves the bounds with it, both ways: a bound that matched the old cadence
 * follows the new one (3/week → Monday → 5/week ends at 5, not at a floor of
 * 1 left behind), and a bound the person set apart from the cadence moves only
 * as far as the new cadence needs. A patch that names a bound is still held to
 * it, so an impossible habit stays refused.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyHabitPatch, parseHabitPatchInput } from '../../src/contracts/v1/habitContracts.ts';
import { installFakeAuth, tokenFor, uidFor } from '../support/fakeAuth.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { POST as habitsPost } from '../../src/app/api/mobile/habits/route.ts';
import { PATCH as habitPatch } from '../../src/app/api/mobile/habits/[id]/route.ts';
import { habit } from './habitSupport.ts';

const LATER = '2026-03-03T09:00:00.000Z';

test('fewer days: bounds that tracked the cadence follow it down', () => {
  const walk = habit({ cadence: { kind: 'weekdays', weekdays: [0, 2, 4] }, minimumOccurrences: 3, maximumOccurrences: 3 });
  const monday = applyHabitPatch(walk, parseHabitPatchInput({ cadence: { kind: 'weekdays', weekdays: [1] } }), LATER);
  assert.deepEqual(monday.cadence, { kind: 'weekdays', weekdays: [1] });
  assert.equal(monday.minimumOccurrences, 1);
  assert.equal(monday.maximumOccurrences, 1);
});

test('more days: bounds that tracked the cadence follow it up', () => {
  const gym = habit({ cadence: { kind: 'weekly_count', count: 3 }, minimumOccurrences: 3, maximumOccurrences: 3 });
  const five = applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 5 } }), LATER);
  assert.equal(five.minimumOccurrences, 5);
  assert.equal(five.maximumOccurrences, 5);
});

test('bounds set apart from the cadence move only as far as the new cadence needs', () => {
  const loose = habit({ cadence: { kind: 'weekly_count', count: 3 }, minimumOccurrences: 1, maximumOccurrences: 5 });
  const four = applyHabitPatch(loose, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 4 } }), LATER);
  assert.equal(four.minimumOccurrences, 1);
  assert.equal(four.maximumOccurrences, 5);
  const six = applyHabitPatch(loose, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 6 } }), LATER);
  assert.equal(six.minimumOccurrences, 1);
  assert.equal(six.maximumOccurrences, 6, 'the ceiling rises only to the new cadence');
  // A make-up ceiling one above the cadence (the app's «recover this week»).
  const recover = habit({ cadence: { kind: 'weekly_count', count: 3 }, minimumOccurrences: 3, maximumOccurrences: 4 });
  const one = applyHabitPatch(recover, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 1 } }), LATER);
  assert.equal(one.minimumOccurrences, 1);
  assert.equal(one.maximumOccurrences, 4);
});

test('a patch that names a bound is still held to it', () => {
  const gym = habit();
  assert.throws(
    () => applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 1 }, minimumOccurrences: 3 }), LATER),
    /minimumOccurrences/,
  );
  assert.throws(
    () => applyHabitPatch(gym, parseHabitPatchInput({ cadence: { kind: 'weekly_count', count: 5 }, maximumOccurrences: 3 }), LATER),
    /maximumOccurrences/,
  );
});

test('through the route: 3 a week, then Monday only, then 5 a week ends at a minimum of 5', async () => {
  const auth = installFakeAuth();
  setStorageForTests(createMemoryStorage());
  const uid = uidFor('HabitCadenceEditUser');
  const call = (method: string, path: string, body: unknown) => new Request(`http://127.0.0.1:4321${path}`, {
    method,
    headers: new Headers({ authorization: `Bearer ${tokenFor(uid)}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  try {
    const created = await habitsPost(call('POST', '/api/mobile/habits?timezone=UTC', {
      title: 'Walk',
      cadence: { kind: 'weekly_count', count: 3 },
      durationMinutes: 30,
      preferredWindows: [],
      minimumOccurrences: 3,
      maximumOccurrences: 3,
      flexibility: 'flexible',
      recoveryPolicy: 'skip',
      source: 'user_created',
      confirmation: { confirmedByUserAt: '2026-03-01T09:00:00.000Z', sourceRef: null, acceptedSuggestedValues: true },
    }));
    assert.equal(created.status, 201);
    const habitId = (await created.json() as { habit: { habitId: string } }).habit.habitId;
    const patch = async (cadence: unknown) => {
      const response = await habitPatch(call('PATCH', `/api/mobile/habits/${habitId}?timezone=UTC`, { cadence }), { params: Promise.resolve({ id: habitId }) });
      assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
      return (await response.json() as { habit: { minimumOccurrences: number; maximumOccurrences: number } }).habit;
    };
    const monday = await patch({ kind: 'weekdays', weekdays: [1] });
    assert.deepEqual([monday.minimumOccurrences, monday.maximumOccurrences], [1, 1]);
    const five = await patch({ kind: 'weekly_count', count: 5 });
    assert.deepEqual([five.minimumOccurrences, five.maximumOccurrences], [5, 5], 'the floor came back up with the cadence');
  } finally {
    auth.restore();
    resetStorageForTests();
  }
});
