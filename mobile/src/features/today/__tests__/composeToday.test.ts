/**
 * Today's one answer (Round 2, Phase C).
 *
 * The screen used to draw three independent server results, each free to
 * name a different thing to do. These cases pin the reconciliation.
 */
import { describe, expect, it } from '@jest/globals';
import { composeToday, mergeDeferredSteps, nextRecomposeAt, type NextStepInput, type PlanInput } from '../composeToday';
import { nextEventEndAfter } from '../../commitments/eventEnded';
import { groupForToday, type CommitmentView, type TodayGroups } from '../../commitments/model';
import type { Commitment } from '../../../api/schemas/common';
import type { NextStepRecommendation } from '../../../api/schemas/nextStep';
import type { DailyPlan } from '../../../api/schemas/plan';

const item = (id: string, importance: CommitmentView['importance'] = 'should', status: CommitmentView['status'] = 'active'): CommitmentView => ({
  id, title: id, importance, status, shownAt: null, isPast: false, importanceIsStated: true, rank: undefined, reasonCodes: [],
});
const groups = (g: Partial<TodayGroups>): TodayGroups => ({ must: [], should: [], nice: [], finished: [], ...g });
const rec = (commitmentId: string, state = 'ready'): NextStepRecommendation => ({
  version: '1', proposalId: 'p1', state, locale: 'ar',
  primaryStep: state === 'ready' ? { commitmentId, title: commitmentId } : null,
  explanation: null, availableActions: ['accept'],
});
const next = (over: Partial<NextStepInput> = {}): NextStepInput => ({ recommendation: undefined, silenced: false, isPending: false, isError: false, ...over });
const plan = (over: Partial<PlanInput> = {}): PlanInput => ({ plan: undefined, isPending: false, isError: false, ...over });
const aPlan = (status: DailyPlan['status'], placed = 2): DailyPlan => ({
  date: '2026-09-22', timezone: 'Asia/Amman', status, generation: 1, inputDigest: 'x', generatedAt: '2026-09-22T04:00:00.000Z',
  acceptedAt: null, explanation: { text: '', locale: 'ar', source: 'template' },
  scheduled: Array.from({ length: placed }, (_, i) => ({ itemId: `i${i}`, title: null, startsAt: '2026-09-22T09:00:00.000Z', endsAt: '2026-09-22T10:00:00.000Z', blockId: null })),
  unscheduled: [], edited: false, protections: [],
});

describe('which quiet it is (UAT round 3, N12)', () => {
  const quiet = (over: Partial<NextStepInput>) =>
    composeToday({ groups: groups({ must: [item('a', 'must')] }), next: next({ silenced: true, ...over }), plan: plan(), upcoming: [] }).primary;

  it('quiet hours are not quiet mode, and say when they end', () => {
    expect(quiet({ silencedReason: 'quiet_hours', quietUntil: '07:30' })).toEqual({ kind: 'quiet', why: 'hours', until: '07:30' });
  });

  it('quiet hours from a server that sends no end are still quiet hours', () => {
    expect(quiet({ silencedReason: 'quiet_hours' })).toEqual({ kind: 'quiet', why: 'hours', until: null });
  });

  it('quiet mode is the person\'s switch, with no end', () => {
    expect(quiet({ silencedReason: 'quiet_mode', quietUntil: '07:30' })).toEqual({ kind: 'quiet', why: 'mode', until: null });
  });

  it('inside a weekly fixed block, says it is the block and when it ends (weekly blocks)', () => {
    expect(quiet({ silencedReason: 'weekly_block', quietUntil: '16:00' })).toEqual({ kind: 'quiet', why: 'block', until: '16:00' });
    expect(quiet({ silencedReason: 'weekly_block' })).toEqual({ kind: 'quiet', why: 'block', until: null });
  });

  it('a stop that is neither — the kill switch — is not called quiet mode', () => {
    expect(quiet({ silencedReason: 'kill_switch_active' })).toEqual({ kind: 'quiet', why: 'paused', until: null });
  });
});

describe('after «يكفي الآن» (launch, 2026-12-10)', () => {
  const day = groups({ must: [item('a', 'must'), item('b', 'must')] });
  const resting = (over: Partial<Parameters<typeof composeToday>[0]> = {}) =>
    composeToday({ groups: day, next: next({ recommendation: rec('b') }), plan: plan(), upcoming: [], resting: true, ...over });

  it('suggests nothing else, and every item keeps its row', () => {
    const m = resting();
    expect(m.primary).toEqual({ kind: 'resting' });
    expect(m.groups.must.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('gives way to quiet hours and to a finished day', () => {
    expect(resting({ next: next({ silenced: true }) }).primary.kind).toBe('quiet');
    expect(resting({ groups: groups({ finished: [item('a', 'must', 'completed')] }) }).primary.kind).toBe('allDone');
  });

  it('is the suggestion again once the rest is over', () => {
    expect(resting({ resting: false }).primary).toMatchObject({ kind: 'next' });
  });
});

describe('while the first suggestion is on its way (launch, 2026-12-10)', () => {
  const day = groups({ must: [item('a', 'must'), item('b', 'must')] });
  const asked = (over: Partial<NextStepInput>) => composeToday({ groups: day, next: next(over), plan: plan(), upcoming: [] });

  it('holds a placeholder, and the top item keeps its row', () => {
    const m = asked({ isPending: true, deciding: true });
    expect(m.primary).toEqual({ kind: 'pending' });
    expect(m.groups.must.map((c) => c.id)).toEqual(['a', 'b']);
    expect(m.openTotal).toBe(2);
    expect(m.isEmpty).toBe(false);
  });

  it('is the list\'s own item once the try failed or is waiting for a signal', () => {
    expect(asked({ isPending: true, deciding: false }).primary).toMatchObject({ kind: 'fallback', item: { id: 'a' } });
  });

  it('is nothing, not a placeholder, when the day holds nothing to put there', () => {
    expect(composeToday({ groups: groups({}), next: next({ isPending: true, deciding: true }), plan: plan(), upcoming: [] }).primary).toEqual({ kind: 'none' });
  });
});

describe('a postponed item is away until it comes back (CA2.1)', () => {
  const NOW = new Date('2026-11-12T09:00:00.000Z');
  const away = (id: string, until: string, importance: CommitmentView['importance'] = 'must'): CommitmentView =>
    ({ ...item(id, importance), postponedUntil: until });

  it('the fallback card skips an item postponed to later, and the item keeps its row', () => {
    const m = composeToday({
      groups: groups({ must: [away('a', '2026-11-12T10:00:00.000Z')], should: [item('b')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'b' } });
    expect(m.groups.must.map((c) => c.id)).toEqual(['a']);
  });

  it('at its return time it is the card again', () => {
    const m = composeToday({
      groups: groups({ must: [away('a', '2026-11-12T09:00:00.000Z')], should: [item('b')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'a' } });
  });

  it('a recommendation still naming the postponed item is stale, so the list answers', () => {
    const m = composeToday({
      groups: groups({ must: [away('a', '2026-11-12T10:00:00.000Z')], should: [item('b')] }),
      next: next({ recommendation: rec('a') }), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'b' } });
  });

  it('when everything open is postponed, there is no card and nothing is called done', () => {
    const m = composeToday({
      groups: groups({ must: [away('a', '2026-11-12T10:00:00.000Z')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toEqual({ kind: 'none' });
    expect(m.openTotal).toBe(1);
  });
});

/**
 * QA v3 V3-F11-04: «مش هلّق» on the suggested step hides the suggestion until
 * the time the person picked; the item itself keeps its time. The list's own
 * top item stood in for the hidden suggestion and was that same item, so it
 * came back as «خطوتك التالية» two minutes later.
 */
describe('a suggestion put off until later is not the fallback card either (V3-F11-04)', () => {
  const NOW = new Date('2026-11-19T09:47:00.000Z');

  it('the fallback card skips the step the person put off, and the item keeps its row', () => {
    const m = composeToday({
      groups: groups({ must: [item('a', 'must')], should: [item('b')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW,
      deferredSteps: new Map([['a', '2026-11-19T15:00:00.000Z']]),
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'b' } });
    expect(m.groups.must.map((c) => c.id)).toEqual(['a']);
  });

  it('at the time picked it may be the card again', () => {
    const m = composeToday({
      groups: groups({ must: [item('a', 'must')], should: [item('b')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW,
      deferredSteps: new Map([['a', '2026-11-19T09:47:00.000Z']]),
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'a' } });
  });
});

describe('steps put off, kept on the server (owner decision 2026-12-08)', () => {
  const NOW = new Date('2026-11-19T09:47:00.000Z');

  it('after a cold start the server list alone keeps the step off the card', () => {
    const deferredSteps = mergeDeferredSteps(new Map(), [{ commitmentId: 'a', until: '2026-11-19T15:00:00.000Z' }]);
    const m = composeToday({
      groups: groups({ must: [item('a', 'must')], should: [item('b')] }),
      next: next(), plan: plan(), upcoming: [], now: NOW, deferredSteps,
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'b' } });
  });

  it('keeps the later time of the two, and a step only this session knows', () => {
    const merged = mergeDeferredSteps(
      new Map([['a', '2026-11-19T12:00:00.000Z'], ['c', '2026-11-19T13:00:00.000Z']]),
      [{ commitmentId: 'a', until: '2026-11-19T15:00:00.000Z' }, { commitmentId: 'b', until: '2026-11-19T11:00:00.000Z' }],
    );
    expect(Object.fromEntries(merged)).toEqual({
      a: '2026-11-19T15:00:00.000Z', b: '2026-11-19T11:00:00.000Z', c: '2026-11-19T13:00:00.000Z',
    });
  });

  it('an older server, with no list, leaves the session\'s own', () => {
    const local = new Map([['a', '2026-11-19T12:00:00.000Z']]);
    expect(mergeDeferredSteps(local, undefined)).toBe(local);
  });
});

describe('exactly one primary', () => {
  it('the recommendation wins, and its item leaves the list', () => {
    const m = composeToday({ groups: groups({ must: [item('a', 'must')], should: [item('b')] }), next: next({ recommendation: rec('b') }), plan: plan(), upcoming: [] });
    expect(m.primary).toMatchObject({ kind: 'next', item: { id: 'b' } });
    expect(m.groups.should).toHaveLength(0);
    expect(m.groups.must.map((c) => c.id)).toEqual(['a']);
    expect(m.openTotal).toBe(2);
    expect(m.openInGroups).toBe(1);
  });

  it('a recommendation for something not on the day is still the primary, and the list is whole', () => {
    // Later in the week. A step on *no* list is stale (lane E1 review), below.
    const m = composeToday({ groups: groups({ must: [item('a', 'must')] }), next: next({ recommendation: rec('elsewhere') }), plan: plan(), upcoming: [item('elsewhere')] });
    expect(m.primary).toMatchObject({ kind: 'next', item: null });
    expect(m.groups.must).toHaveLength(1);
  });

  it("falls back to the list's own top item when there is no recommendation", () => {
    for (const n of [next(), next({ isError: true }), next({ isPending: true }), next({ recommendation: rec('x', 'empty') }), next({ recommendation: rec('x', 'insufficient_evidence') })]) {
      const m = composeToday({ groups: groups({ should: [item('b')], must: [item('a', 'must')] }), next: n, plan: plan(), upcoming: [] });
      expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'a' } });
      expect(m.groups.must).toHaveLength(0);
      expect(m.groups.should.map((c) => c.id)).toEqual(['b']);
    }
  });

  it('never lifts the fallback across the groups: the top Must beats an earlier Nice', () => {
    const m = composeToday({ groups: groups({ nice: [item('n', 'nice')], must: [item('m', 'must')] }), next: next(), plan: plan(), upcoming: [] });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'm' } });
  });

  it('is "all done" once every open thing is resolved, whatever the route recommends', () => {
    const m = composeToday({ groups: groups({ finished: [item('a', 'must', 'done')] }), next: next({ recommendation: rec('tomorrow') }), plan: plan(), upcoming: [] });
    expect(m.primary).toEqual({ kind: 'allDone' });
    expect(m.isEmpty).toBe(false);
  });

  it('is quiet when the user asked for quiet, even with open items and a recommendation', () => {
    const m = composeToday({ groups: groups({ must: [item('a', 'must')] }), next: next({ recommendation: rec('a'), silenced: true, silencedReason: 'quiet_mode' }), plan: plan(), upcoming: [] });
    expect(m.primary).toEqual({ kind: 'quiet', why: 'mode', until: null });
    expect(m.groups.must).toHaveLength(1);
  });

  it('is nothing on a genuinely empty day', () => {
    const m = composeToday({ groups: groups({}), next: next(), plan: plan(), upcoming: [] });
    expect(m.primary).toEqual({ kind: 'none' });
    expect(m.isEmpty).toBe(true);
  });
});

describe('the plan row is honest', () => {
  it('says it is loading, failed, absent, proposed, accepted or dismissed — never nothing', () => {
    const g = groups({});
    expect(composeToday({ groups: g, next: next(), plan: plan({ isPending: true }), upcoming: [] }).plan).toEqual({ kind: 'loading' });
    expect(composeToday({ groups: g, next: next(), plan: plan({ isError: true, plan: null }), upcoming: [] }).plan).toEqual({ kind: 'error' });
    expect(composeToday({ groups: g, next: next(), plan: plan({ plan: null }), upcoming: [] }).plan).toEqual({ kind: 'none' });
    expect(composeToday({ groups: g, next: next(), plan: plan({ plan: aPlan('proposed', 3) }), upcoming: [] }).plan).toEqual({ kind: 'proposed', placed: 3 });
    expect(composeToday({ groups: g, next: next(), plan: plan({ plan: aPlan('edited', 1) }), upcoming: [] }).plan).toEqual({ kind: 'proposed', placed: 1 });
    expect(composeToday({ groups: g, next: next(), plan: plan({ plan: aPlan('accepted', 2) }), upcoming: [] }).plan).toEqual({ kind: 'accepted', placed: 2 });
    expect(composeToday({ groups: g, next: next(), plan: plan({ plan: aPlan('dismissed') }), upcoming: [] }).plan).toEqual({ kind: 'dismissed' });
  });

  /**
   * UAT round 6 N-h: «اليوم الساعة 8 المسا لازم أحضّر العشا» is pinned to
   * 20:00, so the plan lists it under `fixed`, never under `scheduled`. The
   * row counted `scheduled` alone and said «ما في إشي إله وقت اليوم» over an
   * accepted plan whose one row was that dinner.
   */
  it('counts what is pinned to a time, not only what the planner placed', () => {
    const dinner = { itemId: 'dinner', title: 'dinner', startsAt: '2026-09-22T17:00:00.000Z', endsAt: '2026-09-22T17:30:00.000Z', blockId: null };
    // The lists hold the dinner (the chip shows another category, so the
    // groups are empty): a pinned row the answered lists do not hold is not
    // counted (lane E1 review 3).
    const records = [item('dinner')];
    const accepted = composeToday({ records, groups: groups({}), next: next(), plan: plan({ plan: { ...aPlan('accepted', 0), fixed: [dinner] } }), upcoming: [] });
    expect(accepted.plan).toEqual({ kind: 'accepted', placed: 1 });
    expect(accepted.isEmpty).toBe(false);
    // A proposal that places nothing is not a ready plan (audit 2026-10-03 #4),
    // but the dinner pinned on the day still keeps the day from reading as empty.
    const proposed = composeToday({ records, groups: groups({}), next: next(), plan: plan({ plan: { ...aPlan('proposed', 0), fixed: [dinner] } }), upcoming: [] });
    expect(proposed.plan).toEqual({ kind: 'empty', pinned: 1 });
    expect(proposed.isEmpty).toBe(false);
    const both = composeToday({ records, groups: groups({}), next: next(), plan: plan({ plan: { ...aPlan('accepted', 2), fixed: [dinner] } }), upcoming: [] });
    expect(both.plan).toEqual({ kind: 'accepted', placed: 3 });
  });

  it('a plan from a server that sends no `fixed` still counts what it placed', () => {
    const m = composeToday({ groups: groups({}), next: next(), plan: plan({ plan: aPlan('accepted', 0) }), upcoming: [] });
    expect(m.plan).toEqual({ kind: 'accepted', placed: 0 });
  });

  it('a refetch keeps the last plan rather than flashing a skeleton', () => {
    const m = composeToday({ groups: groups({}), next: next(), plan: plan({ isPending: true, plan: aPlan('accepted') }), upcoming: [] });
    expect(m.plan).toEqual({ kind: 'accepted', placed: 2 });
  });
});

describe('later', () => {
  it('shows the coming days without repeating the day or the primary, at most three', () => {
    const upcoming = [item('a'), item('u1'), item('u2', 'nice'), item('u3'), item('u4'), item('done', 'should', 'done')];
    const m = composeToday({ groups: groups({ must: [item('a', 'must')] }), next: next({ recommendation: rec('u1') }), plan: plan(), upcoming });
    expect(m.later.map((c) => c.id)).toEqual(['u2', 'u3', 'u4']);
    expect(m.laterMore).toBe(0);
  });

  // V3-F08-03: «بعدين» showed 2 of 4 tomorrow items and never said more were there.
  it('counts what it does not show', () => {
    const upcoming = [item('u1'), item('u2'), item('u3'), item('u4'), item('u5'), item('gone', 'should', 'done')];
    const m = composeToday({ groups: groups({}), next: next(), plan: plan(), upcoming, laterLimit: 2 });
    expect(m.later.map((c) => c.id)).toEqual(['u1', 'u2']);
    expect(m.laterMore).toBe(3);
  });
});

/**
 * F5 — the false empty state (Round 2 runtime verification, 2026-09-22).
 *
 * `isEmpty` used to be a predicate over the commitment list alone, so Today
 * drew «يومك فاضي» over a plan that had placed three things and over a
 * recommendation the server had just made. The screen's empty branch renders
 * *neither* the plan row nor the primary card, so both simply vanished.
 *
 * The contract is one sentence: the day is empty only when every source has
 * answered and none of them has anything to show.
 */
describe('the day is empty only when every source has answered with nothing', () => {
  const empty = groups({});

  it('is not empty when the plan placed something, even with no commitments on the list', () => {
    for (const status of ['proposed', 'accepted'] as const) {
      const m = composeToday({ groups: empty, next: next(), plan: plan({ plan: aPlan(status, 3) }), upcoming: [] });
      expect(m.plan).toMatchObject({ placed: 3 });
      expect(m.isEmpty).toBe(false);
    }
  });

  it('is not empty when the server recommended a step for something off the day', () => {
    const m = composeToday({ groups: empty, next: next({ recommendation: rec('elsewhere') }), plan: plan(), upcoming: [item('elsewhere')] });
    expect(m.primary).toMatchObject({ kind: 'next' });
    expect(m.isEmpty).toBe(false);
  });

  it('is not empty when the user asked for quiet: the quiet card is the content', () => {
    const m = composeToday({ groups: empty, next: next({ silenced: true, silencedReason: 'quiet_mode' }), plan: plan(), upcoming: [] });
    expect(m.primary).toEqual({ kind: 'quiet', why: 'mode', until: null });
    expect(m.isEmpty).toBe(false);
  });

  it('is not empty when there is nothing today but something later', () => {
    const m = composeToday({ groups: empty, next: next(), plan: plan(), upcoming: [item('u1')] });
    expect(m.later.map((c) => c.id)).toEqual(['u1']);
    expect(m.isEmpty).toBe(false);
  });

  it('does not claim the day is empty while a source is still answering', () => {
    expect(composeToday({ groups: empty, next: next(), plan: plan({ isPending: true }), upcoming: [] }).isEmpty).toBe(false);
    expect(composeToday({ groups: empty, next: next({ isPending: true }), plan: plan(), upcoming: [] }).isEmpty).toBe(false);
  });

  it('does not claim the day is empty when a source failed — the empty branch would hide the failure', () => {
    expect(composeToday({ groups: empty, next: next(), plan: plan({ isError: true, plan: null }), upcoming: [] }).isEmpty).toBe(false);
    expect(composeToday({ groups: empty, next: next({ isError: true }), plan: plan(), upcoming: [] }).isEmpty).toBe(false);
  });

  it('is still empty when the answers are all genuinely nothing', () => {
    for (const p of [plan(), plan({ plan: null }), plan({ plan: aPlan('dismissed', 0) }), plan({ plan: aPlan('proposed', 0) })]) {
      expect(composeToday({ groups: empty, next: next(), plan: p, upcoming: [] }).isEmpty).toBe(true);
    }
  });
});

/**
 * F5's own regression, found by running the app against the real backend
 * (2026-09-22).
 *
 * `/recommendations/next-step` answers **403 `consent_required`** for anybody
 * who has not turned recommendations on — which is every account by default.
 * The app maps that to `isError`, and treating an error as "we do not know
 * yet" meant Today could never call a day empty again: a signed-in user with
 * nothing on their day got a bare «ما في إشي» count line instead of the empty
 * state. Jest could not see it; the first real account did, immediately.
 *
 * A 403 is an answer. It says there is no recommendation for this account, as
 * definitely as `state: 'empty'` does. Only *not having answered* — still in
 * flight, or a failure that might not have happened — may hold the empty
 * state back.
 */
describe('a refusal is an answer, a failure is not', () => {
  const empty = groups({});

  it('is still empty when the recommendation route refuses by policy', () => {
    const m = composeToday({ groups: empty, next: next({ isError: true, unavailable: true }), plan: plan(), upcoming: [] });
    expect(m.primary).toEqual({ kind: 'none' });
    expect(m.isEmpty).toBe(true);
  });

  it('is not empty when the recommendation route actually failed', () => {
    expect(composeToday({ groups: empty, next: next({ isError: true }), plan: plan(), upcoming: [] }).isEmpty).toBe(false);
  });

  it('still holds back while the refusal has not arrived yet', () => {
    expect(composeToday({ groups: empty, next: next({ isPending: true, unavailable: true }), plan: plan(), upcoming: [] }).isEmpty).toBe(false);
  });

  it('a refusal does not change what is drawn: there is still no card to show', () => {
    const m = composeToday({ groups: groups({ must: [item('a', 'must')] }), next: next({ isError: true, unavailable: true }), plan: plan(), upcoming: [] });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'a' } });
  });
});

/*
 * Final UAT, N18: «عندي موعد دكتور اليوم» answered «بدون وقت محدد» is an
 * all-day appointment (`scheduled_event`, `allDay`, due at today's local
 * midnight). At 10:05, with no recommendation to show, the list's own top item
 * became «خطوتك التالية» — and the only open item was the appointment. An
 * appointment on a day is not a step: it is on Today as context, in its group,
 * and the card goes to the first thing that is one (the server leaves it out of
 * the next-step candidates for the same reason, FINAL-BACKEND d2762718).
 */
describe('an all-day appointment is never the step (N18)', () => {
  const NOW = '2026-09-28T07:05:00.000Z'; // 10:05 in Amman
  const base = {
    kind: 'task', description: null, person: null, status: 'active',
    currentAckState: 'not_seen', postponedUntil: null,
    createdAt: '2026-09-28T07:00:00.000Z', updatedAt: '2026-09-28T07:00:00.000Z', confirmedAt: '2026-09-28T07:00:00.000Z',
    completedAt: null, droppedAt: null,
  };
  const doctor = {
    ...base, id: 'doctor', title: 'عندي موعد دكتور',
    priority: { level: 'high', source: 'inferred', pressureAllowed: false, pressureLevel: 'none' },
    timeSpec: { kind: 'scheduled_event', dueAt: '2026-09-27T21:00:00.000Z', endAt: null, remindAt: null, allDay: true, timezone: 'Asia/Amman' },
  } as unknown as Commitment;
  const lunch = {
    ...base, id: 'lunch', title: 'أحضّر الغداء',
    priority: { level: 'high', source: 'inferred', pressureAllowed: false, pressureLevel: 'none' },
    timeSpec: { kind: 'scheduled_event', dueAt: '2026-09-28T11:00:00.000Z', endAt: '2026-09-28T11:30:00.000Z', remindAt: null, allDay: false, timezone: 'Asia/Amman' },
  } as unknown as Commitment;

  it('the literal case: the appointment alone is context, not the card, and the day is not empty', () => {
    const m = composeToday({ groups: groupForToday([doctor], NOW), next: next(), plan: plan(), upcoming: [], now: new Date(NOW) });
    expect(m.primary).toEqual({ kind: 'none' });
    expect(m.groups.must.map((c) => c.id)).toEqual(['doctor']);
    expect(m.openTotal).toBe(1);
    expect(m.isEmpty).toBe(false);
  });

  it('with lunch at 14:00 on the day, lunch is the step and the appointment stays in its group', () => {
    const m = composeToday({ groups: groupForToday([doctor, lunch], NOW), next: next(), plan: plan(), upcoming: [], now: new Date(NOW) });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'lunch' } });
    expect(m.groups.must.map((c) => c.id)).toEqual(['doctor']);
  });

  it('an all-day *task* — a thing to do by the end of the day — is still a step', () => {
    const bill = { ...doctor, id: 'bill', timeSpec: { ...doctor.timeSpec, kind: 'due_by' } } as Commitment;
    const m = composeToday({ groups: groupForToday([bill], NOW), next: next(), plan: plan(), upcoming: [], now: new Date(NOW) });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'bill' } });
  });
});

/**
 * Audit 2026-10-03 #2: «سهرة مع الصحاب الليلة 21:00» was «خطوتك التالية» at
 * 12:22. With no recommendation to show, the fallback must not make the same
 * mistake: an event at an hour is the card only in its last hour.
 */
describe('an event at an hour, on the fallback card', () => {
  const NOW = new Date('2026-10-03T09:22:00.000Z');
  const event = (id: string, at: string): CommitmentView => ({ ...item(id, 'must'), shownAt: at, timedEvent: true });

  it('is not the card nine hours before it starts — the next thing to do is', () => {
    const m = composeToday({
      groups: groups({ must: [event('night-out', '2026-10-03T18:00:00.000Z')], should: [item('call')] }),
      next: next({ recommendation: rec('', 'empty') }), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'call' } });
  });

  it('is no card at all when it is all the day has', () => {
    const m = composeToday({
      groups: groups({ must: [event('night-out', '2026-10-03T18:00:00.000Z')] }),
      next: next({ recommendation: rec('', 'empty') }), plan: plan(), upcoming: [], now: NOW,
    });
    expect(m.primary).toEqual({ kind: 'none' });
    expect(m.groups.must.map((c) => c.id)).toEqual(['night-out']);
  });

  it('is the card in its last hour', () => {
    const m = composeToday({
      groups: groups({ must: [event('night-out', '2026-10-03T18:00:00.000Z')] }),
      next: next({ recommendation: rec('', 'empty') }), plan: plan(), upcoming: [], now: new Date('2026-10-03T17:15:00.000Z'),
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'night-out' } });
  });
});

describe('a preparation step on the card', () => {
  it('leaves the event it prepares for in its own group, at its hour', () => {
    const prep: NextStepRecommendation = { ...rec('exam'), primaryStep: { commitmentId: 'exam', title: 'Prepare for exam', purpose: 'prepare' } };
    const m = composeToday({ groups: groups({ must: [item('exam', 'must')] }), next: next({ recommendation: prep }), plan: plan(), upcoming: [] });
    expect(m.primary).toMatchObject({ kind: 'next' });
    expect(m.groups.must.map((c) => c.id)).toEqual(['exam']);
  });
});

/*
 * An appointment that is over is not the thing to do now (lane E1, owner
 * decision 2026-11-12). The server's lists and next step drop it, but Today
 * composes from the list and the recommendation it fetched earlier: at 10:30
 * the 09:00–10:00 meeting fetched at 09:30 is still in the cache. The card
 * must not offer it, by fallback or by a stale recommendation.
 */
describe('an appointment that is over (lane E1)', () => {
  // 2026-11-12 15:00 Jerusalem.
  const NOW = new Date('2026-11-12T13:00:00.000Z');
  const event = (id: string, title: string, dueAt: string, endAt: string | null, importance: CommitmentView['importance'] = 'must'): CommitmentView => ({
    ...item(id, importance), title, shownAt: dueAt, timeKind: 'scheduled_event', dueAt, endAt, allDay: false,
  });
  const meeting = event('meeting', 'اجتماع مع سامي', '2026-11-12T07:00:00.000Z', '2026-11-12T08:00:00.000Z');

  it('the fallback card skips this morning\'s meeting and offers the first thing still to do', () => {
    const m = composeToday({ groups: groups({ must: [meeting], should: [item('report')] }), next: next(), plan: plan(), upcoming: [], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'report' } });
  });

  it('a cached recommendation for a meeting that has since ended gives way to the fallback', () => {
    const m = composeToday({ groups: groups({ must: [meeting], should: [item('report')] }), next: next({ recommendation: rec('meeting') }), plan: plan(), upcoming: [], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'report' } });
  });

  it('a meeting still running, or later today, is not "over"', () => {
    const during = new Date('2026-11-12T07:30:00.000Z');
    const m = composeToday({ groups: groups({ must: [meeting] }), next: next({ recommendation: rec('meeting') }), plan: plan(), upcoming: [], now: during });
    expect(m.primary).toMatchObject({ kind: 'next' });
  });

  it('a task given an hour (a scheduled_event with no end and no event noun) is still offered (#383)', () => {
    const medicine = event('medicine', 'أشتري دوا', '2026-11-12T08:00:00.000Z', null);
    const m = composeToday({ groups: groups({ must: [medicine] }), next: next(), plan: plan(), upcoming: [], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'medicine' } });
  });
});

/*
 * Lane E1 review round 1, items 2 and 3: an appointment that is over leaves
 * the whole of Today as the phone draws it — groups, counts and Later, not
 * only the card — and a recommendation the fresh lists no longer hold is
 * stale, not the card.
 */
describe('an appointment that is over leaves all of Today (E1 review)', () => {
  const NOW = new Date('2026-11-12T13:00:00.000Z');
  const event = (id: string, dueAt: string, endAt: string): CommitmentView => ({
    ...item(id, 'must'), title: 'اجتماع مع سامي', shownAt: dueAt, timeKind: 'scheduled_event', dueAt, endAt, allDay: false,
  });
  const meeting = event('meeting', '2026-11-12T07:00:00.000Z', '2026-11-12T08:00:00.000Z');

  it('leaves the groups and the open count', () => {
    const m = composeToday({ groups: groups({ must: [meeting, item('call', 'must')], should: [item('report')] }), next: next(), plan: plan(), upcoming: [], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'call' } });
    expect([...m.groups.must, ...m.groups.should, ...m.groups.nice].map((c) => c.id)).toEqual(['report']);
    expect(m.openTotal).toBe(2);
    expect(m.openInGroups).toBe(1);
  });

  it('a day whose only open item is an appointment that is over is empty', () => {
    const m = composeToday({ groups: groups({ must: [meeting] }), next: next(), plan: plan(), upcoming: [], now: NOW });
    expect(m.openTotal).toBe(0);
    expect(m.isEmpty).toBe(true);
  });

  it('leaves Later, which was fetched before it ended', () => {
    const m = composeToday({ groups: groups({ should: [item('report')] }), next: next(), plan: plan(), upcoming: [meeting, item('tomorrow')], now: NOW });
    expect(m.later.map((c) => c.id)).toEqual(['tomorrow']);
  });

  it('a cached recommendation for a commitment no fresh list holds is stale: the list\'s top item is the card', () => {
    const m = composeToday({ groups: groups({ should: [item('report')] }), next: next({ recommendation: rec('meeting') }), plan: plan(), upcoming: [], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'report' } });
  });

  it('a recommendation for something later in the week is still the card', () => {
    const m = composeToday({ groups: groups({ should: [item('report')] }), next: next({ recommendation: rec('tomorrow') }), plan: plan(), upcoming: [item('tomorrow')], now: NOW });
    expect(m.primary).toMatchObject({ kind: 'next' });
  });

  it('before the lists have answered, the recommendation is not judged stale', () => {
    const m = composeToday({ groups: groups({}), next: next({ recommendation: rec('report') }), plan: plan(), upcoming: [], now: NOW, listsLoaded: false });
    expect(m.primary).toMatchObject({ kind: 'next' });
  });
});

describe('nextEventEndAfter (E1 review: Today recomputes when an appointment ends)', () => {
  it('is the soonest end still ahead among the appointments, and null when there is none', () => {
    const at = Date.parse('2026-11-12T07:30:00.000Z');
    const views: CommitmentView[] = [
      { ...item('m1'), title: 'اجتماع', timeKind: 'scheduled_event', dueAt: '2026-11-12T07:00:00.000Z', endAt: '2026-11-12T08:00:00.000Z', allDay: false },
      { ...item('m2'), title: 'اجتماع', timeKind: 'scheduled_event', dueAt: '2026-11-12T06:00:00.000Z', endAt: '2026-11-12T07:00:00.000Z', allDay: false },
      { ...item('m3'), title: 'اجتماع', timeKind: 'scheduled_event', dueAt: '2026-11-12T16:00:00.000Z', endAt: '2026-11-12T17:00:00.000Z', allDay: false },
      { ...item('task'), title: 'أشتري دوا', timeKind: 'scheduled_event', dueAt: '2026-11-12T07:10:00.000Z', endAt: null, allDay: false },
    ];
    expect(nextEventEndAfter(views, at)).toBe(Date.parse('2026-11-12T08:00:00.000Z'));
    expect(nextEventEndAfter(views, Date.parse('2026-11-12T18:00:00.000Z'))).toBeNull();
  });
});

describe('an all-day appointment ends with its own day, in its own zone (E1 review)', () => {
  const doctor = {
    id: 'doctor', kind: 'task', title: 'موعد دكتور', description: null, person: null, status: 'active',
    priority: { level: 'high', source: 'user_explicit', pressureAllowed: false, pressureLevel: 'none' },
    category: null, categorySource: 'inferred',
    // 2026-11-12 in Jerusalem: its local midnight is 22:00Z the evening before.
    timeSpec: { kind: 'scheduled_event', dueAt: '2026-11-11T22:00:00.000Z', endAt: null, remindAt: null, allDay: true, timezone: 'Asia/Jerusalem' },
    currentAckState: 'not_seen', postponedUntil: null,
    createdAt: '2026-11-01T08:00:00.000Z', updatedAt: '2026-11-01T08:00:00.000Z', confirmedAt: '2026-11-01T08:00:00.000Z',
    completedAt: null, droppedAt: null,
  } as unknown as Commitment;

  it('is still on Today at 23:30 Jerusalem, and gone at 00:30', () => {
    const at = (iso: string) => composeToday({ groups: groupForToday([doctor], iso), next: next(), plan: plan(), upcoming: [], now: new Date(iso) });
    expect(at('2026-11-12T21:30:00.000Z').openTotal).toBe(1);
    expect(at('2026-11-12T22:30:00.000Z').openTotal).toBe(0);
  });
});

/*
 * Lane E1 review round 2, item 1: the plan row counts what the cached plan
 * holds. An appointment pinned in it that is over — or that the fresh Today
 * list no longer holds — is not counted, by the same clock as the groups.
 */
describe('the plan row does not count an appointment that is over (E1 review 2)', () => {
  const NOW = new Date('2026-11-12T08:30:00.000Z');
  const meeting: CommitmentView = {
    ...item('meeting', 'must'), title: 'اجتماع مع سامي', shownAt: '2026-11-12T07:00:00.000Z', timeKind: 'scheduled_event',
    dueAt: '2026-11-12T07:00:00.000Z', endAt: '2026-11-12T08:00:00.000Z', allDay: false,
  };
  const medicine: CommitmentView = {
    ...item('medicine', 'must'), title: 'أشتري دوا', shownAt: '2026-11-12T07:00:00.000Z', timeKind: 'scheduled_event',
    dueAt: '2026-11-12T07:00:00.000Z', endAt: null, allDay: false,
  };
  const slot = (itemId: string, startsAt: string, endsAt: string) => ({ itemId, title: itemId, startsAt, endsAt, blockId: null });
  const accepted = (fixed: ReturnType<typeof slot>[]): DailyPlan => ({ ...aPlan('accepted', 0), fixed });

  it('an accepted plan whose only row is the meeting that ended places nothing, and the day is empty', () => {
    const m = composeToday({
      groups: groups({ must: [meeting] }), next: next(), upcoming: [], now: NOW,
      plan: plan({ plan: accepted([slot('meeting', '2026-11-12T07:00:00.000Z', '2026-11-12T08:00:00.000Z')]) }),
    });
    expect(m.openTotal).toBe(0);
    expect(m.plan).toEqual({ kind: 'accepted', placed: 0 });
    expect(m.isEmpty).toBe(true);
  });

  it('a task pinned to an hour still counts after its slot', () => {
    const m = composeToday({
      groups: groups({ must: [medicine] }), next: next(), upcoming: [], now: NOW,
      plan: plan({ plan: accepted([slot('medicine', '2026-11-12T07:00:00.000Z', '2026-11-12T07:30:00.000Z')]) }),
    });
    expect(m.plan).toEqual({ kind: 'accepted', placed: 1 });
  });
});

describe('the category chip never makes a recommendation stale (E1 review 2)', () => {
  it('a step the chip filtered out of the groups, but the fresh lists hold, is still the card', () => {
    const work = item('work', 'must');
    const m = composeToday({
      groups: groups({ should: [item('family')] }), next: next({ recommendation: rec('work') }), plan: plan(), upcoming: [],
      records: [work, item('family')],
    });
    expect(m.primary).toMatchObject({ kind: 'next' });
  });
});

/*
 * Lane E1 review round 3. A recommendation is valid only if what it names is
 * still active and not over; and once the lists have answered, a cached plan
 * row they no longer hold is not counted.
 */
describe('a settled or vanished commitment keeps nothing alive (E1 review 3)', () => {
  const NOW = new Date('2026-11-12T08:30:00.000Z');

  it('a cached recommendation for a meeting already marked done gives way to the fallback', () => {
    const done = { ...item('meeting', 'must', 'done'), title: 'اجتماع مع سامي' };
    const report = item('report', 'must');
    const m = composeToday({
      groups: groups({ must: [report], finished: [done] }), next: next({ recommendation: rec('meeting') }), plan: plan(), upcoming: [],
      now: NOW, records: [report, done],
    });
    expect(m.primary).toMatchObject({ kind: 'fallback', item: { id: 'report' } });
  });

  const meetingRow = { itemId: 'meeting', title: 'meeting', startsAt: '2026-11-12T07:00:00.000Z', endsAt: '2026-11-12T08:00:00.000Z', blockId: null };
  const cached = (): DailyPlan => ({ ...aPlan('accepted', 0), fixed: [meetingRow] });

  it('once the lists have answered, a cached plan row they no longer hold is not counted, and the day is empty', () => {
    const m = composeToday({ groups: groups({}), next: next(), plan: plan({ plan: cached() }), upcoming: [], now: NOW, records: [], listsLoaded: true });
    expect(m.plan).toEqual({ kind: 'accepted', placed: 0 });
    expect(m.isEmpty).toBe(true);
  });

  it('while the lists are still loading, the pinned row counts as before', () => {
    const m = composeToday({ groups: groups({}), next: next(), plan: plan({ plan: cached() }), upcoming: [], now: NOW, records: [], listsLoaded: false });
    expect(m.plan).toEqual({ kind: 'accepted', placed: 1 });
  });
});

/**
 * Review of #874: Today recomposes by itself at the next instant something on
 * it changes. A step put off with «مش هلّق» coming back is one of them, or the
 * card stays wrong on an open screen until something else happens.
 */
describe('when Today recomposes by itself (V3-F11-04)', () => {
  const NOW = Date.parse('2026-11-19T09:47:00.000Z');

  it('at the time a step put off may come back', () => {
    expect(nextRecomposeAt({ open: [item('a')], upcoming: [], deferredSteps: new Map([['a', '2026-11-19T10:47:00.000Z']]), nowMs: NOW }))
      .toBe(Date.parse('2026-11-19T10:47:00.000Z'));
  });

  it('the earliest of a postponed return and a step put off, and nothing for one already back', () => {
    const away = { ...item('b'), postponedUntil: '2026-11-19T11:00:00.000Z' };
    expect(nextRecomposeAt({
      open: [item('a'), away], upcoming: [],
      deferredSteps: new Map([['a', '2026-11-19T09:00:00.000Z'], ['c', '2026-11-19T12:00:00.000Z']]), nowMs: NOW,
    })).toBe(Date.parse('2026-11-19T11:00:00.000Z'));
    expect(nextRecomposeAt({ open: [item('a')], upcoming: [], deferredSteps: new Map([['a', '2026-11-19T09:00:00.000Z']]), nowMs: NOW })).toBeNull();
  });
});
