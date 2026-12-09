/**
 * Deleting a goal takes its open work with it, unless the habits are kept
 * (QA v3 V3-F22-12, owner decision D).
 *
 * Before this the goal and its plan went and everything the plan had saved
 * stayed: the plan's habits kept asking on the habits page, its dated steps
 * kept their places on Today, attached to nothing. The app now asks once,
 * lists what goes, and offers to keep the habits; the server is what makes
 * that list true. A step already done or dropped is history and stays.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { HABITS, HABIT_OCCURRENCES } from '../../../lib/storage/paths.ts';
import { applyParticipantCommands } from '../../../lib/services/mobile/participantState.ts';
import { OTHER, USER, approved, commitments, confirm, route, rows, setup, stepByTitle } from './support.ts';
import { tokenFor } from '../../support/fakeAuth.ts';
import { seedLiveAccount } from '../../support/liveAccount.ts';

const WALK = 'امشي نص ساعة'; // walk half an hour
const SPORT = 'رياضة خفيفة'; // light exercise

async function within<T>(fn: () => Promise<T>, h: { restore(): void }): Promise<T> {
  try { return await fn(); } finally { h.restore(); }
}

async function savedPlan(goalId: string) {
  const { plan, times } = await approved(goalId);
  const answer = await confirm(goalId, times);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const saved = answer.body.saved as Array<Record<string, any>>;
  return {
    walkId: saved.find((item) => item.stepId === stepByTitle(plan, WALK).stepId)!.id as string,
    habitId: saved.find((item) => item.stepId === stepByTitle(plan, SPORT).stepId)!.id as string,
  };
}

async function deleteGoal(goalId: string, query = '', uid: string = USER): Promise<{ status: number; body: Record<string, any> }> {
  const handler = await route('memory/[id]', 'DELETE');
  const response = await handler(
    new Request(`http://127.0.0.1:4321/api/mobile/memory/${goalId}${query}`, { method: 'DELETE', headers: new Headers({ authorization: `Bearer ${tokenFor(uid)}` }) }),
    { params: Promise.resolve({ id: goalId }) },
  );
  return { status: response.status, body: await response.json() as Record<string, any> };
}

test('V3-F22-12 deleting a goal removes its open steps and its habits', async () => {
  const h = await setup();
  await within(async () => {
    const { walkId, habitId } = await savedPlan(h.goalId);
    const answer = await deleteGoal(h.goalId);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const walk = (await commitments()).find((item) => item.id === walkId)!;
    assert.equal(walk.status, 'archived', 'the open step of a deleted goal stayed on Today');
    assert.equal((await rows(HABITS)).filter((row) => row.habitId === habitId).length, 0, 'the habit of a deleted goal stayed');
    assert.equal((await rows(HABIT_OCCURRENCES)).filter((row) => row.habitId === habitId).length, 0);
  }, h);
});

test('V3-F22-12 keepHabits keeps the habits and still removes the open steps', async () => {
  const h = await setup();
  await within(async () => {
    const { walkId, habitId } = await savedPlan(h.goalId);
    const answer = await deleteGoal(h.goalId, '?keepHabits=true');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((await rows(HABITS)).filter((row) => row.habitId === habitId).length, 1, 'the kept habit was removed');
    const walk = (await commitments()).find((item) => item.id === walkId)!;
    assert.equal(walk.status, 'archived');
  }, h);
});

test('V3-F22-12 a step already done stays in history when its goal is deleted', async () => {
  const h = await setup();
  await within(async () => {
    const { walkId } = await savedPlan(h.goalId);
    await applyParticipantCommands(USER, [{ type: 'Complete', commitmentId: walkId, now: new Date().toISOString() }]);
    const answer = await deleteGoal(h.goalId);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((await commitments()).find((item) => item.id === walkId)!.status, 'completed');
  }, h);
});

test("V3-F22-12 another account's delete touches neither the goal nor its work", async () => {
  const h = await setup();
  await within(async () => {
    const { walkId, habitId } = await savedPlan(h.goalId);
    await seedLiveAccount(OTHER);
    const answer = await deleteGoal(h.goalId, '', OTHER);
    assert.equal(answer.status, 404);
    assert.equal((await commitments()).find((item) => item.id === walkId)!.status, 'active');
    assert.equal((await rows(HABITS)).filter((row) => row.habitId === habitId).length, 1);
  }, h);
});
