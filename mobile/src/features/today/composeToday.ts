import type { CommitmentView, TodayGroups } from '../commitments/model';
import type { NextStepRecommendation } from '../../api/schemas/nextStep';
import type { DailyPlan } from '../../api/schemas/plan';
import { planRows } from '../plan/lateDay';
import { hasEventEnded, nextEventEndAfter } from '../commitments/eventEnded';

/**
 * One answer to "what matters now" (Round 2, Phase C).
 *
 * Today used to draw three independent server computations one above the
 * other — the next-step card, the plan card, and the list — and each could
 * name a different thing as the thing to do. The list's first item explained
 * itself, the card above it recommended something else, and the plan counted
 * an item the list had already crossed off.
 *
 * This is the reconciliation, as a pure function so it can be driven in a
 * test without rendering:
 *
 *   PRIMARY   exactly one of: quiet · all done · the recommended step · the
 *             list's own top item (when there is no recommendation to show) ·
 *             a placeholder (while the first answer is on its way) ·
 *             nothing (an empty day). The recommendation wins when the server
 *             offers one; the list's ranking is the fallback, never a rival.
 *   REST      the day's open items, in the user's own groups (Must → Should →
 *             Nice, #169), with the primary item taken out — it is on the
 *             card, and one thing is shown once.
 *   PLAN      the plan row's state, honest about loading and failure rather
 *             than vanishing, and never counting what the list has resolved.
 *   LATER     a glimpse of the coming days, so Today ends with what is next
 *             rather than with a wall.
 */
/**
 * Why there is no card (UAT round 3, N12). `mode`: the person's own quiet-mode
 * switch, on until they turn it off. `hours`: inside their quiet hours, which
 * end by themselves at `until`. `block`: inside a weekly fixed block
 * («ثابت أسبوعي» — the Saturday shift), which ends by itself at `until` on
 * the block's clock. `paused`: anything else the route went quiet
 * for — the kill switch — which nobody on this phone can turn off.
 */
export type QuietWhy = 'mode' | 'hours' | 'block' | 'paused';

export type Primary =
  | { kind: 'quiet'; why: QuietWhy; until: string | null }
  | { kind: 'allDone' }
  | { kind: 'next'; recommendation: NextStepRecommendation; item: CommitmentView | null }
  | { kind: 'fallback'; item: CommitmentView }
  /** The step is still being asked for the first time: a quiet placeholder, never the list's own item for a moment. */
  | { kind: 'pending' }
  /** «يكفي الآن» was said: nothing is suggested until the person asks or the time comes. */
  | { kind: 'resting' }
  | { kind: 'none' };

export type PlanRow =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'none' }
  | { kind: 'proposed'; placed: number }
  /**
   * A proposed plan that places nothing (audit 2026-10-03 #4): not a plan to
   * show as ready, since there is nothing in it to accept. `pinned` counts
   * what is fixed to a time on the day anyway (dinner at 20:00), so the day
   * is still not called empty.
   */
  | { kind: 'empty'; pinned: number }
  | { kind: 'accepted'; placed: number }
  | { kind: 'dismissed' };

export interface TodayModel {
  primary: Primary;
  /** The open groups with the primary item removed. `finished` is untouched. */
  groups: TodayGroups;
  /** Open items left in the groups, i.e. not counting the primary. */
  openInGroups: number;
  /** Open items on the day including the primary — what "N things open" means. */
  openTotal: number;
  plan: PlanRow;
  later: CommitmentView[];
  /**
   * How many more upcoming items there are than `later` shows (V3-F08-03):
   * «بعدين» showed 2 of 4 with no word that there were more.
   */
  laterMore: number;
  /**
   * Every source has answered and none of them has anything to show.
   *
   * Not a predicate over the commitment list: the screen's empty branch draws
   * neither the primary card nor the plan row, so a list-only `isEmpty` put
   * «the day is empty» over a plan that had placed three things and swallowed
   * a plan that had failed to load (F5, found on device 2026-09-22).
   */
  isEmpty: boolean;
}

export interface NextStepInput {
  recommendation: NextStepRecommendation | null | undefined;
  /** `exposure.allowed === false`: the user asked for quiet. */
  silenced: boolean;
  /** `exposure.reason` when silenced: `quiet_mode`, `quiet_hours` or `kill_switch_active`. */
  silencedReason?: string | undefined;
  /** `exposure.until`: the `HH:mm` quiet hours end, when that is the reason. */
  quietUntil?: string | undefined;
  isPending: boolean;
  isError: boolean;
  /**
   * The route *refused* rather than failed — a 403, whose `reason` is
   * `consent_required`, `feature_disabled` or `quiet_mode`.
   *
   * That is an answer: there is no recommendation for this account, as
   * definitely as `state: 'empty'`. It is separated from `isError` because
   * recommendations are off by default, so treating the refusal as "we do not
   * know yet" stopped Today ever calling a day empty again (found on device
   * against the real backend, 2026-09-22).
   */
  unavailable?: boolean;
  /**
   * The first answer is on its way and nothing has gone wrong: the list's top
   * item is not put on the card only to be replaced a moment later (launch,
   * owner decision 2026-12-10). It keeps its row meanwhile. A failed try or a
   * paused one (no signal) is not deciding: the fallback is the answer then.
   */
  deciding?: boolean;
}

export interface PlanInput {
  plan: DailyPlan | null | undefined;
  isPending: boolean;
  isError: boolean;
}

const OPEN_KEYS = ['must', 'should', 'nice'] as const;

/** The server's `FIXED_EVENT_LEAD_MS`: an event at an hour is a step only in its last hour. */
export const FIXED_EVENT_LEAD_MS = 60 * 60_000;

function eventNotYetClose(item: CommitmentView, nowMs: number): boolean {
  if (!item.timedEvent || !item.shownAt) return false;
  const at = Date.parse(item.shownAt);
  return Number.isFinite(at) && at - nowMs > FIXED_EVENT_LEAD_MS;
}

/**
 * Postponed to a later instant: away until then (CA2.1). «مش هلّق» keeps the
 * deadline and sets `postponedUntil`, so read by its deadline the item was
 * still the top step and came straight back after «تمام. أجّلناها.». It keeps
 * its row, which says when it is back; it is not the card, or a step, before.
 */
export function isPostponedAway(item: Pick<CommitmentView, 'postponedUntil'>, nowMs: number): boolean {
  if (!item.postponedUntil) return false;
  const back = Date.parse(item.postponedUntil);
  return Number.isFinite(back) && back > nowMs;
}

/** The earliest postponed return still ahead of `nowMs`, or null (CA2.1). */
function nextPostponedReturnAfter(items: readonly CommitmentView[], nowMs: number): number | null {
  let next: number | null = null;
  for (const item of items) {
    if (!item.postponedUntil || !isPostponedAway(item, nowMs)) continue;
    const back = Date.parse(item.postponedUntil);
    if (next === null || back < next) next = back;
  }
  return next;
}

/**
 * The next instant Today must recompose by itself, or null (lane E1, CA2.1):
 * an appointment on it ends, a postponed item comes back, or a step put off
 * with «مش هلّق» may be the card again (V3-F11-04, review of #874).
 */
export function nextRecomposeAt(input: {
  open: readonly CommitmentView[];
  upcoming: readonly CommitmentView[];
  deferredSteps: ReadonlyMap<string, string>;
  nowMs: number;
}): number | null {
  const { open, upcoming, deferredSteps, nowMs } = input;
  const ended = nextEventEndAfter([...open, ...upcoming], nowMs);
  const back = nextPostponedReturnAfter(open, nowMs);
  const deferredBack = [...deferredSteps.values()].map((until) => Date.parse(until)).filter((at) => at > nowMs);
  const times = [ended, back, ...deferredBack].filter((at): at is number => at !== null && Number.isFinite(at));
  return times.length === 0 ? null : Math.min(...times);
}

/**
 * The steps put off this session and the ones the server keeps (owner
 * decision 2026-12-08): «مش هلّق» lives on the server, so a cold start still
 * knows it; this session's own record covers the moment before the next-step
 * read comes back. Each item takes the later of its two times.
 */
export function mergeDeferredSteps(
  local: ReadonlyMap<string, string>,
  server: readonly { readonly commitmentId: string; readonly until: string }[] | undefined,
): ReadonlyMap<string, string> {
  if (!server || server.length === 0) return local;
  const merged = new Map(local);
  for (const { commitmentId, until } of server) {
    const held = merged.get(commitmentId);
    if (held === undefined || Date.parse(until) > Date.parse(held)) merged.set(commitmentId, until);
  }
  return merged;
}

function openItems(groups: TodayGroups): CommitmentView[] {
  return OPEN_KEYS.flatMap((k) => groups[k]);
}

function without(groups: TodayGroups, id: string | null): TodayGroups {
  if (!id) return groups;
  return {
    must: groups.must.filter((c) => c.id !== id),
    should: groups.should.filter((c) => c.id !== id),
    nice: groups.nice.filter((c) => c.id !== id),
    finished: groups.finished,
  };
}

export function composeToday(input: {
  groups: TodayGroups;
  next: NextStepInput;
  plan: PlanInput;
  upcoming: readonly CommitmentView[];
  laterLimit?: number;
  /** The moment Today is drawn for; the phone's clock when absent. */
  now?: Date;
  /**
   * Today's and the week's lists have answered, so a recommendation neither
   * holds is stale (lane E1). False while they load: nothing to judge by.
   */
  listsLoaded?: boolean;
  /**
   * Every commitment the fresh lists hold — Today's and Upcoming — *before*
   * the category chip filters the groups. A recommendation or a plan row is
   * judged against these, so a chip never makes either look stale. Defaults to
   * the groups and Upcoming as given.
   */
  records?: readonly CommitmentView[];
  /**
   * Suggested steps the person put off with «مش هلّق», id → until (V3-F11-04).
   * The suggestion is hidden until then; so is the same item as the fallback.
   */
  deferredSteps?: ReadonlyMap<string, string>;
  /** «يكفي الآن» on the next-step card: no other step takes its place straight away. */
  resting?: boolean;
}): TodayModel {
  const { next, plan, laterLimit = 3 } = input;
  const nowMs = (input.now ?? new Date()).getTime();
  // An appointment that is over is not on Today (lane E1). The server's lists
  // already leave it out, but these were fetched earlier and are drawn now: at
  // 10:30 the 09:00–10:00 meeting fetched at 09:30 is still here. It leaves
  // the groups, the counts and Later, not only the card. Finished items stay.
  const live = (c: CommitmentView): boolean => !hasEventEnded(c, nowMs);
  const groups: TodayGroups = {
    must: input.groups.must.filter(live),
    should: input.groups.should.filter(live),
    nice: input.groups.nice.filter(live),
    finished: input.groups.finished,
  };
  const upcoming = input.upcoming.filter(live);
  const open = openItems(groups);
  const byId = new Map(open.map((c) => [c.id, c]));

  // ── primary ──
  let primary: Primary;
  const rec = next.recommendation;
  // A recommendation is stale when the fresh lists no longer hold what it
  // names — the meeting that ended and left Today on the last refetch, while
  // the cached recommendation still names it (lane E1). The list's own top
  // item is the card instead.
  const listsLoaded = input.listsLoaded ?? true;
  const records = input.records ?? [...openItems(input.groups), ...input.groups.finished, ...input.upcoming];
  // Still to do: active and not over. A recommendation for anything else —
  // a meeting already marked done, one that ended, one no list holds — is
  // stale (lane E1 review 3).
  // Postponed to later is not actionable yet either (CA2.1).
  const actionable = new Set(records.filter((c) => c.status === 'active' && live(c) && !isPostponedAway(c, nowMs)).map((c) => c.id));
  const recId = rec?.primaryStep?.commitmentId;
  const recStale = recId !== undefined && listsLoaded && !actionable.has(recId);
  const ready = !!rec && rec.state === 'ready' && !!rec.primaryStep && !next.silenced && !recStale;
  if (open.length === 0 && groups.finished.length > 0) {
    // Everything the day had is resolved. Said once, calmly, whatever the
    // recommendation route thinks — it may still name a thing from tomorrow.
    primary = { kind: 'allDone' };
  } else if (next.silenced) {
    // Quiet hours used to be drawn as quiet mode — «ما رح نقترح إشي لحد ما
    // تطفّيه» at 04:00 with quiet mode off (UAT round 3, N12). They are told
    // apart here, once, for whatever draws the card. A missing reason is read
    // as quiet mode, which is what every silence was drawn as before.
    const why: QuietWhy = next.silencedReason === 'quiet_hours' ? 'hours'
      : next.silencedReason === 'weekly_block' ? 'block'
        : next.silencedReason === undefined || next.silencedReason === 'quiet_mode' ? 'mode' : 'paused';
    primary = { kind: 'quiet', why, until: why === 'hours' || why === 'block' ? next.quietUntil ?? null : null };
  } else if (input.resting) {
    // Every item keeps its row: nothing is on the card to take out of them.
    primary = { kind: 'resting' };
  } else if (ready && rec.primaryStep) {
    primary = { kind: 'next', recommendation: rec, item: byId.get(rec.primaryStep.commitmentId) ?? null };
  } else {
    // No recommendation to show — none yet, none for this day, or the route
    // failed. The list's own ranking is the answer, not a blank: the first
    // open item of the first non-empty group, Must before Should before Nice
    // (#169). Whether it has a reason to give is a separate question the
    // screen asks with `whyFirstLine`; `topItemFor` answers that one, not this.
    // An appointment on a day is not a step: it stays in its group as the
    // day's context, and the card goes to the first thing to do (N18).
    // Nor is an event at an hour still more than its last hour away — the
    // exam tomorrow at 10:00, the night out at 21:00 (audit 2026-10-03 #2):
    // the server holds them back the same way (`nextStepPreparation.ts`).
    // Nor is something postponed until later (CA2.1): it is back at its time.
    // Nor is a suggested step the person just put off (V3-F11-04): it was the
    // card, they said «مش هلّق», and it stays a row until the time they chose.
    const putOff = (c: CommitmentView): boolean => {
      const until = input.deferredSteps?.get(c.id);
      return until !== undefined && Date.parse(until) > nowMs;
    };
    const top = open.find((c) => !c.allDayEvent && !eventNotYetClose(c, nowMs) && !isPostponedAway(c, nowMs) && !putOff(c)) ?? null;
    primary = !top ? { kind: 'none' } : next.deciding && !rec ? { kind: 'pending' } : { kind: 'fallback', item: top };
  }

  // The recommended commitment is on the card wherever it lives — on the day
  // or in the week — so it is shown there and nowhere else.
  // Except preparation for an event (audit 2026-10-03 #2): the card is the
  // preparation, not the event, so the event keeps its own row at its hour.
  const primaryId = primary.kind === 'next'
    ? (primary.recommendation.primaryStep?.purpose === 'prepare' ? null : primary.recommendation.primaryStep?.commitmentId ?? null)
    : primary.kind === 'fallback' ? primary.item.id : null;
  const rest = without(groups, primaryId);
  const openInGroups = openItems(rest).length;

  // ── plan ──
  // The plan was fetched earlier too, and Today and Plan refetch on their own.
  // A row pinned to an appointment that is over is not counted, by the same
  // clock as the groups (lane E1); nor, once the lists have answered, is a row
  // for a commitment they no longer hold. While they load, a pinned row counts
  // as it always has. A task pinned to an hour stays after its slot.
  const over = new Set(records.filter((c) => c.status === 'active' && !live(c)).map((c) => c.id));
  const known = new Set(records.map((c) => c.id));
  const shownRows = (day: DailyPlan) => planRows(day)
    .filter((row) => row.kind !== 'fixed'
      || (!over.has(row.item.itemId) && (!listsLoaded || known.has(row.item.itemId))));
  let planRow: PlanRow;
  if (plan.isPending && plan.plan === undefined) planRow = { kind: 'loading' };
  else if (plan.isError) planRow = { kind: 'error' };
  else if (!plan.plan) planRow = { kind: 'none' };
  else if (plan.plan.status === 'dismissed') planRow = { kind: 'dismissed' };
  // What has a time on the day: what the planner placed *and* what is pinned
  // to a time (`fixed`), as the plan screen draws them. Counting `scheduled`
  // alone said «ما في إشي إله وقت اليوم» over an accepted plan whose one row
  // was dinner at 20:00 (UAT round 6, N-h).
  else if (plan.plan.status === 'accepted') planRow = { kind: 'accepted', placed: shownRows(plan.plan).length };
  // Nothing placed is nothing to accept (the server refuses it, `empty_plan`):
  // said as an empty day, never as «خطة اليوم جاهزة».
  else if (plan.plan.scheduled.length === 0) planRow = { kind: 'empty', pinned: shownRows(plan.plan).length };
  else planRow = { kind: 'proposed', placed: shownRows(plan.plan).length };

  // ── later ──
  const todayIds = new Set([...open, ...groups.finished].map((c) => c.id));
  const laterAll = upcoming.filter((c) => c.status === 'active' && !todayIds.has(c.id) && c.id !== primaryId);
  const later = laterAll.slice(0, laterLimit);

  // ── is the day empty? ──
  // One rule: the day is empty only when every source has answered and none
  // of them has anything to show.
  //
  // `primary.kind === 'none'` is the one kind that draws nothing. It is
  // reached with no open item, nothing finished (that is `allDone`), no
  // recommendation to show and no request for quiet — or when every open
  // item is an appointment on the day (N18), which is still a day with
  // something on it. So the open count is part of the answer.
  const planShowsWork = ((planRow.kind === 'proposed' || planRow.kind === 'accepted') && planRow.placed > 0)
    || (planRow.kind === 'empty' && planRow.pinned > 0);
  // Pending or failed is *not* an answer. Saying «empty» while a source is
  // still talking is the false empty state itself, and on failure the empty
  // branch would hide the very row that reports it.
  const stillAsking = next.isPending
    || (next.isError && !next.unavailable)
    || plan.isPending
    || plan.isError;

  return {
    primary,
    groups: rest,
    openInGroups,
    openTotal: open.length,
    plan: planRow,
    later,
    laterMore: laterAll.length - later.length,
    isEmpty: primary.kind === 'none' && open.length === 0 && !planShowsWork && later.length === 0 && !stillAsking,
  };
}