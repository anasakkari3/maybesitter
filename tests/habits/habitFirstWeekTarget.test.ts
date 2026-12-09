/**
 * A weekly-count habit created mid-week asks for a count sized to the days
 * left that week (QA v3, V3-F23-03; small decisions 2026-12-08, item 15).
 *
 * "Gym 3 times a week" created on a Thursday used to show 0 / 3 for a week
 * with four days left, two of which the rule never asks for. The first week
 * now asks ceil(3 × 4 / 7) = 2, and the week is met at two. Every later week,
 * and a habit created on a Monday, asks for the full count.
 *
 * Every date is named: the week of Monday 2026-11-16 to Sunday 2026-11-22.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import {
  applyOccurrenceOutcome,
  createHabitServices,
  createHabitWithOccurrences,
  todaysOccurrences,
  type HabitServices,
} from '../../lib/services/habits/habitService.ts';
import { firstWeekTarget } from '../../lib/habits/weeklyAnyDay.ts';
import { habitInput } from './habitSupport.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const USER = 'firstWeekTargetUser';
const MON = '2026-11-16';
const THU = '2026-11-19';
const FRI = '2026-11-20';
const SUN = '2026-11-22';
const NEXT_MON = '2026-11-23';

let services: HabitServices;

async function setup(): Promise<() => void> {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  await seedLiveAccount(USER, storage);
  services = createHabitServices(storage);
  return () => resetStorageForTests();
}

async function gymCreatedOn(isoInstant: string, localDate: string): Promise<string> {
  const { habit } = await createHabitWithOccurrences(services, habitInput({ scopeId: USER }), isoInstant, localDate);
  return habit.habitId;
}

const id = (habitId: string, date: string, ordinal = 0) => `${habitId}.${date}.${ordinal}`;

async function weekOn(habitId: string, date: string) {
  return (await todaysOccurrences(services, USER, date)).weeks.find((week) => week.habitId === habitId);
}

test('created on a Thursday, the first week asks for two of three, and is met at two', async () => {
  const restore = await setup();
  try {
    const habitId = await gymCreatedOn('2026-11-19T09:00:00.000Z', THU);
    assert.deepEqual(await weekOn(habitId, THU), { habitId, completed: 0, target: 2 });

    assert.equal((await applyOccurrenceOutcome(services, USER, habitId, id(habitId, THU), 'completed', THU)).transition.kind, 'applied');
    assert.equal((await applyOccurrenceOutcome(services, USER, habitId, id(habitId, FRI), 'completed', FRI)).transition.kind, 'applied');
    assert.deepEqual(await weekOn(habitId, FRI), { habitId, completed: 2, target: 2 });

    // The week is met: Sunday offers nothing more for this habit.
    const sunday = await todaysOccurrences(services, USER, SUN);
    assert.equal(sunday.occurrences.some((entry) => entry.habitId === habitId && entry.state === 'pending'), false);

    // The next week asks for the full count again.
    assert.deepEqual(await weekOn(habitId, NEXT_MON), { habitId, completed: 0, target: 3 });
  } finally {
    restore();
  }
});

test('created on a Monday, the first week asks for the full count', async () => {
  const restore = await setup();
  try {
    const habitId = await gymCreatedOn('2026-11-16T06:00:00.000Z', MON);
    assert.deepEqual(await weekOn(habitId, MON), { habitId, completed: 0, target: 3 });
  } finally {
    restore();
  }
});

test('the first-week size: never zero, never above the count, full outside the creation week', () => {
  const habit = (createdAt: string, count: number) => ({
    cadence: { kind: 'weekly_count' as const, count },
    maximumOccurrences: 7,
    createdAt,
  });
  // Sunday, one day left: still one, so the habit is visible on the day it was made.
  assert.equal(firstWeekTarget(habit('2026-11-22T10:00:00.000Z', 3), 3, SUN), 1);
  assert.equal(firstWeekTarget(habit('2026-11-19T10:00:00.000Z', 3), 3, THU), 2);
  assert.equal(firstWeekTarget(habit('2026-11-19T10:00:00.000Z', 7), 7, THU), 4);
  assert.equal(firstWeekTarget(habit('2026-11-16T10:00:00.000Z', 3), 3, MON), 3);
  assert.equal(firstWeekTarget(habit('2026-11-19T10:00:00.000Z', 3), 3, NEXT_MON), 3);
  assert.equal(firstWeekTarget(habit('not a date', 3), 3, THU), 3, 'an unreadable creation time keeps the full count');
  assert.equal(firstWeekTarget(habit('2026-11-19T10:00:00.000Z', 0), 0, THU), 0, 'a minimum of zero stays zero');
});
