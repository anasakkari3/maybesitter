/**
 * A goal's habit node asks for the same first-week target as the habit card
 * (PR 902 review, after small decisions item 15).
 *
 * A habit confirmed on a Thursday asks for 2 of 3 in its first week on the
 * card; the goal node said «2 of 3» beside a card saying «2 of 2». It now
 * says 2 too, for a period that is that civil week, and the full minimum for
 * any other week.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { createHabitServices } from '../../lib/services/habits/habitService.ts';
import { generateGoalExecutionGraph } from '../../lib/goalGraph/generateGoalGraph.ts';
import { confirmGoalGraphNodes } from '../../lib/goalGraph/confirmGoalGraph.ts';
import { deriveGoalGraphProgress } from '../../lib/goalGraph/deriveProgress.ts';
import { NOW, OWNER, seedGoal } from './goalGraphSupport.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

/** Thursday 24 Sep 2026: four days left in the week of Monday the 21st. */
const CONFIRMED_THURSDAY = '2026-09-24T12:00:00.000Z';
const CREATION_WEEK = { fromLocalDate: '2026-09-21', toLocalDate: '2026-09-27' };
const NEXT_WEEK = { fromLocalDate: '2026-09-28', toLocalDate: '2026-10-04' };

const GYM = {
  cadence: { kind: 'weekly_count', count: 3 },
  durationMinutes: 60,
  minimumOccurrences: 3,
  maximumOccurrences: 3,
  flexibility: 'flexible' as const,
  recoveryPolicy: 'skip' as const,
};

test('a habit confirmed mid-week asks the goal for the first-week target, then the full minimum', async (t) => {
  t.after(resetStorageForTests);
  const { storage, goal } = await seedGoal();
  setStorageForTests(storage);
  await seedLiveAccount(OWNER, storage);
  const { graph } = await generateGoalExecutionGraph({ goal, generatedAt: NOW });
  const step = graph.nodes.find((node) => node.kind === 'decomposition_step_proposal')!;
  const { created } = await confirmGoalGraphNodes({
    graph,
    selections: [{ nodeId: step.nodeId, as: 'habit', habit: GYM }],
    confirmedAt: CONFIRMED_THURSDAY,
  });
  const habitId = created[0].entityId!;
  const habit = (await createHabitServices().habits.list(OWNER)).find((entry) => entry.habitId === habitId)!;
  assert.equal(habit.createdAt.slice(0, 10), '2026-09-24', 'the habit was made on the Thursday');

  const progress = async (period: typeof CREATION_WEEK) => (await deriveGoalGraphProgress({
    scopeId: OWNER, goalMemoryId: graph.goalMemoryId, period, derivedAt: CONFIRMED_THURSDAY,
  })).nodes[0]!;

  const first = await progress(CREATION_WEEK);
  assert.equal(first.entityKind === 'habit' && first.targetOccurrences, 2, 'ceil(3 x 4 / 7): the card says the same');
  const next = await progress(NEXT_WEEK);
  assert.equal(next.entityKind === 'habit' && next.targetOccurrences, 3);
});
