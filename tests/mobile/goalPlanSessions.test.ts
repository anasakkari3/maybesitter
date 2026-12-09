/**
 * V3-F22-03 (small decisions 2026-12-08, item 13): an approved goal plan
 * proposed one 5-hour block today and one 7-hour block, and its three
 * "alternatives" were the same block shifted by 15, 30 and 45 minutes.
 *
 *   - one session is at most two hours (`MAX_GOAL_SESSION_MINUTES`);
 *   - over a phase of several days each alternative is on its own day, never
 *     the chosen slot's day;
 *   - on a one-day phase the alternatives overlap neither the chosen slot nor
 *     each other (PR 902 review).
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

test('a one-day session offers alternatives that overlap neither the chosen time nor each other', async () => {
  const h = await setup();
  try {
    const answer = weeksPlan();
    h.answer({ horizon: 'days', steps: [
      { ...answer.steps[0]!, phase: { unit: 'day', index: 2 }, durationMinutes: 90 },
      { ...answer.steps[1]!, phase: { unit: 'day', index: 3 } },
      { ...answer.steps[2]!, phase: { unit: 'day', index: 4 } },
    ] });
    const plan = await draftOf(h.goalId);
    const approved = await approve(h.goalId, plan);
    const first = stepTimes(approved.times, approved.plan.steps[0]!.stepId);
    assert.ok(first.slot, 'the session found no time');
    const alternatives = (first.alternatives ?? []).flatMap((offer) => ('startsAt' in offer ? [offer] : []));
    assert.ok(alternatives.length >= 2, `only ${alternatives.length} alternatives were offered`);
    const all = [first.slot!, ...alternatives];
    assert.ok(all.every((offer) => dayOf(offer.startsAt) === dayOf(first.slot!.startsAt)), 'a one-day step left its day');
    const overlaps = (a: { startsAt: string; endsAt: string }, b: { startsAt: string; endsAt: string }) =>
      Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
    all.forEach((a, i) => {
      for (const b of all.slice(i + 1)) {
        assert.ok(!overlaps(a, b), `${a.startsAt}–${a.endsAt} overlaps ${b.startsAt}–${b.endsAt}`);
      }
    });
  } finally {
    h.restore();
  }
});
