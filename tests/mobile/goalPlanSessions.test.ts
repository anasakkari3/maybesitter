/**
 * V3-F22-03 (small decisions 2026-12-08, item 13): an approved goal plan
 * proposed one 5-hour block today and one 7-hour block, and its three
 * "alternatives" were the same block shifted by 15, 30 and 45 minutes.
 *
 *   - one session is at most two hours (`MAX_GOAL_SESSION_MINUTES`);
 *   - over a phase of several days each alternative is on its own day, never
 *     the chosen slot's day.
 *
 * A scripted model answers; no model is called.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_GOAL_SESSION_MINUTES } from '../../lib/services/mobile/goalPlanService.ts';
import { approve, draftOf, setup, stepTimes, weeksPlan } from '../acceptance/m3a/support.ts';

const TZ = 'Asia/Jerusalem';
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

test('a model step of five hours is proposed as a two-hour session', async () => {
  const h = await setup();
  try {
    const answer = weeksPlan();
    answer.steps[0] = { ...answer.steps[0]!, durationMinutes: 300 };
    answer.steps[2] = { ...answer.steps[2]!, durationMinutes: 420 };
    h.answer(answer);
    const plan = await draftOf(h.goalId);
    assert.deepEqual(plan.steps.map((step) => step.durationMinutes), [MAX_GOAL_SESSION_MINUTES, 45, MAX_GOAL_SESSION_MINUTES]);
    const approved = await approve(h.goalId, plan);
    const first = stepTimes(approved.times, approved.plan.steps[0]!.stepId);
    assert.ok(first.slot, 'the session found no time');
    assert.equal(Date.parse(first.slot!.endsAt) - Date.parse(first.slot!.startsAt), MAX_GOAL_SESSION_MINUTES * 60_000);
  } finally {
    h.restore();
  }
});

test('a week-phase session offers its alternatives on other days, one each', async () => {
  const h = await setup();
  try {
    h.answer(weeksPlan());
    const plan = await draftOf(h.goalId);
    const approved = await approve(h.goalId, plan);
    const first = stepTimes(approved.times, approved.plan.steps[0]!.stepId);
    assert.ok(first.slot, 'the session found no time');
    const alternatives = (first.alternatives ?? []).flatMap((offer) => ('startsAt' in offer ? [offer] : []));
    assert.ok(alternatives.length >= 2, `only ${alternatives.length} alternatives were offered`);
    const days = alternatives.map((offer) => dayOf(offer.startsAt));
    assert.equal(new Set(days).size, days.length, `two alternatives share a day: ${days.join(', ')}`);
    assert.ok(!days.includes(dayOf(first.slot!.startsAt)), 'an alternative sits on the chosen day');
  } finally {
    h.restore();
  }
});
