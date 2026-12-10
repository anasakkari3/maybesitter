import { dayProgress, importantDeadline, planPreview } from '../features/today/dayContext';
import { DeadlineContext } from '../features/today/DeadlineContext';
import { weekStripKeys } from '../features/commitments/weekStrip';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, RefreshControl, View } from 'react-native';
import { useApp } from '../state/AppContext';
import { isValidTimeZone, useTimeZone } from '../i18n/timezone';
import { dayKey, formatDate, formatRelativeDay, formatTime } from '../i18n/format';
import { fill, ltr, type Lang } from '../i18n/strings';
import { useUndoableAction } from '../features/commitments/useUndoableAction';
import { useCategoryPreferences, useConsents, useDeferredNextSteps, useHabits, useHabitsToday, useNextStep, usePlan, useProfile, useSavedWeek, useToday, useUpcoming } from '../api/queries';
import { quietHoursEndAt } from '../features/today/quietHoursEnd';
import { QueryBoundary } from '../api/ui/QueryBoundary';
import { ForbiddenError } from '../api/errors';
import { groupForToday, toViewModel, type CommitmentView, type TodayGroups } from '../features/commitments/model';
import { CategoryBar } from '../features/commitments/CategoryBar';
import { categoryChipsFor, filterByCategory, type CategoryChip } from '../features/commitments/categoryFilter';
import { rowAccessibilityLabel } from '../features/commitments/accessibility';
import { SwipeableRow, useRowActions } from '../features/commitments/RowActions';
import { postponeTo } from '../features/commitments/postpone';
import { whyFirstLine } from '../features/commitments/whyFirst';
import { NextStepCard } from '../features/nextStep/NextStepCard';
import { useM5bOn } from '../features/m5b/capabilities';
import { ProactiveInboxBanner } from '../features/goals/ProactiveInboxBanner';
import { UpcomingPlanCard } from '../features/goalPlan/UpcomingPlanCard';
import { BusyConflictChip } from '../features/calendar/BusyConflictChip';
import { useBusyBlocks } from '../features/calendar/useBusyCalendar';
import { useConflictBusyBlocks } from '../features/google/useGoogle';
import { busyAt } from '../features/calendar/conflicts';
import type { DeviceBusyBlock } from '../features/calendar/busyBlocks';
import { TodayPlanRow } from '../features/plan/TodayPlanRow';
import { drawnAt, drawnClockAt, drawnWhenLine, dueAsideText, laterWhen, placeView, savedPlacements, withAcceptedPlan } from '../features/plan/savedPlacement';
import { composeToday, isPostponedAway, mergeDeferredSteps, nextRecomposeAt, type Primary } from '../features/today/composeToday';
import { Btn, Pill, SaidWords, Txt } from '../ui/primitives';
import { forbiddenReason, userFacingMessage } from '../api/ui/userFacingMessage';
import { AvatarButton, SectionLabel, Skeleton, Tag, TextLink, priorityTagKind } from '../ui/chrome';
import { CheckIcon } from '../ui/icons';
import { isolateAuto } from '../i18n/bidi';
import { occurrenceCovering, occurrencesAsBusy, useWeeklyOccurrences } from '../features/weeklyBlocks/occurrences';
import { hideWeeklyDuplicates } from '../features/weeklyBlocks/weeklyDeviceEvents';
import { useWeeklyEventIds } from '../features/weeklyBlocks/useWeeklyBlockDeviceSync';
import { WeeklyOccurrenceRow } from '../features/weeklyBlocks/WeeklyOccurrenceRow';
import type { WeeklyBlockOccurrence } from '../api/schemas/weeklyBlocks';
import { Screen, ScreenScroll, TAB_CLEARANCE } from '../ui/screen';
import { ReferenceCard, ReferenceIcon, useReferencePalette } from '../ui/referenceDesign';
import { useLayoutMode } from '../theme/textScale';
import { firstConflict } from '../features/today/todayConflict';
import { ConflictLine, ConflictSheet, useFootballCommitmentIds } from '../features/today/ConflictLine';
import { PostponeSheetFor } from './Sheets';
import { UnhandledEntry } from '../features/unhandled/UnhandledScreen';
import { RescheduleCard } from '../features/reschedule/RescheduleCard';
import { useFreshM4bCapability, useM4bCapabilities } from '../features/m4b/capabilities';
import { TodayHabits } from '../features/today/HabitsToday';
import { DailyQuestionCard } from '../features/dailyQuestion';
import { ReturnCard, useReturnVisit } from '../features/return';
import { SuggestionsOffer } from '../features/today/SuggestionsOffer';

/**
 * Today (UC-2.R3 #173, ordering from UC-2.8 #169; Round 2, Phase C).
 *
 * ── One answer to "what matters now" ─────────────────────────────
 *
 * The screen reads three server computations — the day's list, the next-step
 * recommendation, and the day's plan — and Round 1 drew them one above the
 * other, each free to name a different thing. `composeToday` reconciles them
 * into one model before anything is drawn: exactly one primary card, the rest
 * of the day with the primary taken out, a plan row that is honest about its
 * state, and a glimpse of what comes later. The layout follows the model; it
 * cannot present two truths because it is handed one.
 *
 * ── A deadline is a point, not a block ───────────────────────────
 *
 * A commitment here names a point: a deadline (`due_by`), or since CL1 a time
 * to be at (`scheduled_event`, for "at 5" with no "by"), both with no end the
 * user gave. So rows show a time, never an extent.
 *
 * ── The groups are the user's answer, and ranking works inside them ──
 *
 * Must, Should and Nice come from the priority the user set. #169's rank
 * orders items *within* a group and never across. Round 2 draws the day as
 * one flat list; the app keeps the three groups — in Round 2's row style,
 * with the importance as a tag — because the order they impose is the user's
 * own and a rank must not be allowed to undo it. Documented deviation.
 *
 * ── One card explains itself ─────────────────────────────────────
 *
 * The primary card, and only when it has a reason worth giving.
 *
 * ── One step, then the rest of today (owner decision 2026-12-10) ─
 *
 * The header, the one step, then «باقي اليوم» over everything else. Nothing
 * was taken away and nothing starts folded: the order alone is the calm. What
 * has an hour comes first (the clash, the fixed time, a new time for what
 * moved, tomorrow's deadline), then the open items, the habits, the plan,
 * what comes later, and last what is finished. A group's arrow still folds it
 * for the person who wants it shorter. «مش هلّق» asks when (the postpone
 * sheet); the conflict line explains, it never postpones. A football match is
 * drawn with a ball, not a circle to tick.
 *
 * ── Suggestions are on until the person says no (2026-12-10) ─────
 *
 * Only an answer of no takes the step away (`asked` and `declined`): the
 * server reports an account it never asked as `declined` with `asked: false`.
 * It is the authority either way, and refuses with a 403. Somebody who said
 * no is asked once more, by one card (`SuggestionsOffer`).
 */
export function TodayScreen({ tabClearance = TAB_CLEARANCE }: { tabClearance?: number } = {}) {
  const { t, tr, lang, actions } = useApp();
  const p = useReferencePalette();
  const timezone = useTimeZone();
  const { showing: returning } = useReturnVisit();
  const today = useToday();
  const next = useNextStep();
  // Asked alongside the next step, so its energy line arrives with the card (M5b-1).
  useM5bOn();
  const consents = useConsents();
  // A revoked answer must win over a previously cached next-step exposure.
  // The route can return 403 after revocation while React Query still holds
  // its last successful quiet-hours card in `data`. An account never asked,
  // or an answer not read yet, is not a no: the route says which.
  const answer = consents.data?.recommendations;
  const recommendationsAllowed = !(answer?.asked === true && answer.state === 'declined');
  // Its first answer is on its way. A try that failed, or one waiting for a
  // signal, is not: the list's own item is the card then.
  const deciding = recommendationsAllowed && next.isPending && next.fetchStatus === 'fetching' && next.failureCount === 0;
  const plan = usePlan(dayKey(new Date(), timezone));
  const upcoming = useUpcoming();
  // Where the saved week days put things (FX1): a row shows that, and its own
  // due beside it, as the Calendar and Details do.
  const savedWeek = useSavedWeek();
  // …and where today's accepted plan put it (V3-F14-03).
  const placements = useMemo(() => withAcceptedPlan(savedPlacements(savedWeek.data), plan.data), [savedWeek.data, plan.data]);
  // From the local cache (UC-3.2, #186). Today renders before any request has
  // finished, and a chip that arrived after the list would move rows about.
  // The phone's busy time and Google's (CL6a review I1).
  const readBusy = useConflictBusyBlocks(useBusyBlocks());
  // Today's weekly fixed blocks («ثابت أسبوعي»), drawn as fixed time. For the
  // conflict chips they are busy intervals in their own right, and the device
  // event this app wrote for one is dropped so it is not counted twice.
  const weeklyToday = useWeeklyOccurrences([dayKey(new Date(), timezone)], timezone);
  const weeklyEventIds = useWeeklyEventIds();
  const busy = useMemo(
    () => [...hideWeeklyDuplicates(readBusy, weeklyEventIds, weeklyToday), ...occurrencesAsBusy(weeklyToday)],
    [readBusy, weeklyEventIds, weeklyToday],
  );
  const [refreshing, setRefreshing] = useState(false);
  // The same reads the habits block draws from (shared by key), so a pull
  // refreshes it with the day.
  const habits = useHabits();
  const habitsToday = useHabitsToday();

  // Off unless the account says otherwise, and off when the preference will not
  // load: a filter bar is not worth an error (#415).
  const preferences = useCategoryPreferences();
  const categories = preferences.data?.categoryPreferences;
  const [chip, setChip] = useState<CategoryChip>('all');
  const showBar = categories?.grouping === true;

  // Chips come from the whole day, not from what is currently shown.
  const chips = useMemo(
    () => categoryChipsFor(today.data?.items ?? [], categories?.enabled ?? []),
    [today.data, categories?.enabled],
  );

  const now = new Date().toISOString();
  const groups: TodayGroups = useMemo(
    () => {
      const items = today.data?.items ?? [];
      const grouped = groupForToday(showBar ? filterByCategory(items, chip) : items, now);
      const place = (views: CommitmentView[]) => views.map((view) => placeView(view, placements));
      return { must: place(grouped.must), should: place(grouped.should), nice: place(grouped.nice), finished: grouped.finished };
    },
    // `now` deliberately excluded: re-grouping on every render would move rows
    // under the user's finger as the clock ticks past a due time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [today.data, showBar, chip, placements],
  );
  const upcomingViews = useMemo(
    () => (upcoming.data?.items ?? []).map((c) => placeView(toViewModel(c, now), placements)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [upcoming.data, placements],
  );

  // The moment Today is composed for. It moves on by itself only at the next
  // instant an appointment on screen ends (lane E1): one timer set for then,
  // never a polling loop, so a meeting that ends while Today is open leaves
  // it at its end without waiting for a refetch.
  const [clockMs, setClockMs] = useState(() => Date.now());
  // …and at the next instant a postponed item comes back (CA2.1): then it is
  // the card again and its row stops saying «بترجع».
  // …and when a step put off with «مش هلّق» may be the card again (V3-F11-04).
  const sessionDeferred = useDeferredNextSteps();
  const serverDeferred = next.data?.deferredSteps;
  const deferredSteps = useMemo(() => mergeDeferredSteps(sessionDeferred, serverDeferred), [sessionDeferred, serverDeferred]);
  // «يكفي الآن» rests the card until the step's own time, or until the person
  // asks. In memory: opening the app again is asking.
  const [restUntil, setRestUntil] = useState<string | null>(null);
  const nextEnd = useMemo(() => nextRecomposeAt({
    open: [...groups.must, ...groups.should, ...groups.nice], upcoming: upcomingViews, deferredSteps, nowMs: clockMs,
  }), [groups, upcomingViews, clockMs, deferredSteps]);
  useEffect(() => {
    if (nextEnd === null) return undefined;
    const wait = Math.min(Math.max(0, nextEnd - Date.now()) + EVENT_END_MARGIN_MS, MAX_TIMER_MS);
    const timer = setTimeout(() => setClockMs(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [nextEnd]);
  const listsLoaded = today.data !== undefined && (upcoming.data !== undefined || upcoming.isError);
  // What the fresh lists hold before the category chip filters the groups: a
  // recommendation or a plan row is judged against these (lane E1). Unlike the
  // groups, nothing here is drawn as a row, so it follows the clock: leaving
  // `now` out stops the React Compiler from compiling this screen.
  const records = useMemo(
    () => [...(today.data?.items ?? []).map((c) => toViewModel(c, now)), ...upcomingViews],
    [today.data, upcomingViews, now],
  );

  const model = useMemo(() => composeToday({
    groups,
    next: {
      recommendation: recommendationsAllowed ? next.data?.recommendation : null,
      silenced: recommendationsAllowed && next.data?.exposure?.allowed === false,
      silencedReason: recommendationsAllowed ? next.data?.exposure?.reason : undefined,
      quietUntil: recommendationsAllowed ? next.data?.exposure?.until : undefined,
      isPending: recommendationsAllowed && next.isPending,
      isError: recommendationsAllowed && next.isError,
      // A 403 is the route answering, not failing: suggestions are off for
      // this account, or for everyone.
      unavailable: !recommendationsAllowed || next.error instanceof ForbiddenError,
      deciding,
    },
    plan: { plan: plan.data, isPending: plan.isPending, isError: plan.isError },
    upcoming: upcomingViews,
    now: new Date(clockMs),
    listsLoaded,
    records,
    deferredSteps,
    resting: restUntil !== null && Date.parse(restUntil) > clockMs,
  }), [groups, recommendationsAllowed, deciding, next.data, next.isPending, next.isError, next.error, plan.data, plan.isPending, plan.isError, upcomingViews, clockMs, listsLoaded, records, deferredSteps, restUntil]);

  const byId = useMemo(() => {
    const all = [...groups.must, ...groups.should, ...groups.nice, ...groups.finished];
    return new Map(all.map((c) => [c.id, c]));
  }, [groups]);

  const visibleRecords = showBar ? filterByCategory(today.data?.items ?? [], chip) : today.data?.items ?? [];
  // The same clock Today is composed for (lane E1), or later: never earlier.
  const preview = planPreview(plan.data, visibleRecords, new Date(Math.max(clockMs, Date.parse(now))));
  // Only an accepted plan takes its items out of the groups (CA2.6, owner
  // decision 2026-11-19). A proposal is previewed, and its items stay rows
  // with their done circle, swipe and tap: nobody arranged them yet.
  const previewIds = new Set(plan.data?.status === 'accepted' ? preview.map(item => item.id) : []);
  const progress = dayProgress(visibleRecords, dayKey(new Date(), timezone), timezone);
  const futureRecords = showBar ? filterByCategory(upcoming.data?.items ?? [], chip) : upcoming.data?.items ?? [];
  const insight = importantDeadline(futureRecords, [weekStripKeys(new Date(), timezone)[1]!], timezone);
  const restGroups = {
    must: model.groups.must.filter(item => !previewIds.has(item.id)),
    should: model.groups.should.filter(item => !previewIds.has(item.id)),
    nice: model.groups.nice.filter(item => !previewIds.has(item.id)),
    finished: model.groups.finished.filter(item => !previewIds.has(item.id)),
  };
  const later = model.later.filter(item => !previewIds.has(item.id) && item.id !== insight?.id);

  const strings = t as unknown as Record<string, string>;

  // Quiet hours end on the profile's clock (FZ2 review M4): said on the
  // phone's, and asked again the moment they end, so a card that says
  // "back at 07:30" does not outlive 07:30 on an open screen. With no
  // profile yet the card says no hour rather than a wrong one.
  const profileZone = useProfile().data?.routine?.timezone;
  // A weekly block's `until` is on the same kind of clock (weekly blocks), and
  // is read the same way when the block itself is not in hand.
  const holdReason = next.data?.exposure?.reason;
  const quietUntil = holdReason === 'quiet_hours' || holdReason === 'weekly_block' ? next.data?.exposure?.until : undefined;
  // The block under way, when the route says one is: its own end is exact.
  const holding = holdReason === 'weekly_block' ? occurrenceCovering(weeklyToday, new Date()) : null;
  const holdingEnd = holding?.endAt;
  const quietEndsAt = useMemo(
    () => (holdingEnd ? new Date(holdingEnd)
      : quietUntil && isValidTimeZone(profileZone) ? quietHoursEndAt(quietUntil, profileZone, new Date()) : null),
    // Recomputed per answer, not per render: `new Date()` is read when the
    // route answered, which is what `until` was true of.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [holdingEnd, quietUntil, profileZone, next.dataUpdatedAt],
  );
  const refetchNext = next.refetch;
  useEffect(() => {
    if (!quietEndsAt) return undefined;
    // Asked once at the end, and once more if that ask fails (review m6), so a
    // dropped request does not leave "back at 07:30" standing after 07:30.
    let retry: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const wait = Math.min(Math.max(0, quietEndsAt.getTime() - Date.now()) + QUIET_END_MARGIN_MS, MAX_TIMER_MS);
    const timer = setTimeout(() => {
      void refetchNext().then((result) => {
        if (result.isError && !gone) retry = setTimeout(() => { void refetchNext(); }, QUIET_END_RETRY_MS);
      });
    }, wait);
    return () => { gone = true; clearTimeout(timer); clearTimeout(retry); };
  }, [quietEndsAt, refetchNext]);

  // A refusal that is the account's own state (revoked, deleted…) is not a
  // failed refresh: QueryBoundary says it, in place of the day, as before.
  const keptDay = today.data !== undefined && forbiddenReason(today.error) === null;

  const refresh = () => {
    setRefreshing(true);
    void Promise.all([today.refetch(), next.refetch(), plan.refetch(), upcoming.refetch(), savedWeek.refetch(), habits.refetch(), habitsToday.refetch()]).finally(() => setRefreshing(false));
  };

  const conflict = useMemo(
    () => firstConflict([...groups.must, ...groups.should, ...groups.nice], busy),
    [groups, busy],
  );
  const [conflictOpen, setConflictOpen] = useState(false);
  const [postponeId, setPostponeId] = useState<string | null>(null);
  // M4b: the probe is read with the screen, so a row's postpone finds an answer.
  useM4bCapabilities();
  const football = useFootballCommitmentIds();
  const stacked = useLayoutMode() !== 'normal';
  const dateLine = formatDate(new Date(), 'weekday', { locale: lang, timeZone: timezone });

  return (
    <OpenPostponeSheet.Provider value={setPostponeId}>
    <TodayClock.Provider value={clockMs}>
    <Screen style={{ backgroundColor: p.bg }}>
      <ScreenScroll
        testID="today-scroll"
        floating={tabClearance}
        topGap={8}
        gap={16}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={p.ac} />}
      >
        {/* Stitch header: the title and the date at the start, search and the
            avatar (Settings) at the end. */}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, paddingHorizontal: 4 }}>
          <View style={{ flexShrink: 1, gap: 2, alignItems: 'flex-start' }}>
            <Txt role="page" size={stacked ? 22 : 28} weight={700} color={p.tx}>{t.todayTitle}</Txt>
            {/* Measured afresh after a live text-size change: nothing about the
                date changes with the scale, so it kept the old measurement — a
                sliver at AX5, a 157 pt box back at the default size (simulator
                2026-10-24). The view says it and stays (SaidWords). */}
            <SaidWords label={dateLine} testID="today-date-said">
              <Txt size={13} weight={500} color={p.mu} testID="today-date" accessible={false}>{dateLine}</Txt>
            </SaidWords>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn label={t.xSearch} testID="reference-search" onPress={() => actions.go('commitments')} scaleTo={0.94}
              style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln }}>
              <ReferenceIcon name="search" size={20} color={p.mu} />
            </Btn>
            <AvatarButton />
          </View>
        </View>

        <ReturnCard />

        {/* A refresh that fails after the day loaded keeps the day (V3-F08-02):
            the failure is said above the rows, which stay. Only a first load
            that fails is the failure alone. */}
        {keptDay && today.error ? <RefreshFailed error={today.error} retrying={today.isFetching} onRetry={() => void today.refetch()} /> : null}
        <QueryBoundary isPending={today.isPending} error={keptDay ? null : today.error} onRetry={() => void today.refetch()}>
          {model.isEmpty ? (
            // No capture button here: the bar's own «احكيها» is the one way in,
            // and a second one competing with it was the audit's finding.
            <>
              {/* A chip that leaves nothing to show is undone here. */}
              {showBar ? <CategoryBar chips={chips} selected={chip} onSelect={setChip} /> : null}
              {/* A day with only habits or a fixed block still has them on it. */}
              <TodayHabits />
              <WeeklyToday items={weeklyToday} />
              <EmptyDay />
              {/* A plan's later week, when it is near (M3a): on an empty day too. */}
              <UpcomingPlanCard />
            </>
          ) : (
            <>
              {/* FIRST · the one step. */}
              <PrimaryCard primary={model.primary} quietEndsAt={quietEndsAt} holding={holding} lookup={byId} strings={strings} timezone={timezone} lang={lang} busy={busy} onPostpone={setPostponeId} onEnough={setRestUntil} />

              {/* Asked once of somebody who turned suggestions off. */}
              <SuggestionsOffer />

              {/* THE REST OF TODAY · everything else, all of it open. */}
              <View style={{ gap: 2, paddingHorizontal: 4, paddingTop: 10, alignItems: 'flex-start' }}>
                <Txt role="section" size={stacked ? 16 : 17} weight={700} color={p.tx} testID="today-rest-title">{t.todayRestTitle}</Txt>
                <Txt size={13} color={p.mu} testID="today-count">
                  {progress ? tr('todayProgressCompact', progress) : tr('todayCountOpen', { n: model.openInGroups })}
                </Txt>
              </View>

              {showBar ? <CategoryBar chips={chips} selected={chip} onSelect={setChip} /> : null}

              {/* What has an hour: the clash, the fixed time, a new time for what
                  moved (lane E4: a suggestion until «اقبل»), tomorrow's deadline. */}
              {conflict ? <ConflictLine conflict={conflict} onOpen={() => setConflictOpen(true)} /> : null}
              <WeeklyToday items={weeklyToday} />
              {returning ? null : <RescheduleCard />}
              {insight ? <DeadlineContext item={insight} /> : null}

              {/* What is open, in the user's own groups. */}
              <Group kind="must" items={restGroups.must} timezone={timezone} lang={lang} busy={busy} football={football} />
              <Group kind="should" items={restGroups.should} timezone={timezone} lang={lang} busy={busy} football={football} />
              <Group kind="nice" items={restGroups.nice} timezone={timezone} lang={lang} busy={busy} football={football} />

              {/* Today's habits (V3-F23-06): small rows with «تمّت». */}
              <TodayHabits />

              {/* One small routine question a day; none on a return day. */}
              {returning ? null : <DailyQuestionCard />}

              {/* The plan, always present, always honest; then a plan's later
                  week, when it is near (M3a). */}
              <TodayPlanRow row={model.plan} preview={preview} />
              <UpcomingPlanCard />
              <ProactiveInboxBanner />

              {/* Later · what the coming days hold. */}
              {later.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <SectionLabel testID="today-later-title">{t.todayLaterTitle}</SectionLabel>
                  <ReferenceCard pad={0} style={{ overflow: 'hidden', gap: 0 }} testID="today-later">
                    {later.map((item, index) => (
                      <LaterRow key={item.id} item={item} first={index === 0} timezone={timezone} lang={lang} />
                    ))}
                    <View style={{ paddingHorizontal: 18, paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.ln, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 }}>
                      {/* How many more the week holds (V3-F08-03): «بعدين» showed 2 of 4 with no count. */}
                      {model.laterMore > 0 ? (
                        <Txt size={13} color={p.mu} testID="today-later-more">{tr('todayLaterMore', { n: model.laterMore })}</Txt>
                      ) : null}
                      <TextLink label={t.todayLaterSeeAll} onPress={() => actions.go('calendar')} testID="today-later-all" size={13} />
                    </View>
                  </ReferenceCard>
                </View>
              ) : null}
              {/* Lower, not gone, on the day somebody comes back after an absence. */}
              {returning ? <RescheduleCard /> : null}
              {restGroups.finished.length > 0 ? <FinishedGroup items={restGroups.finished} /> : null}
            </>
          )}
        </QueryBoundary>

        {/* «ما اتصرّفت فيها» (lane E2): one quiet row, only when there is something there. */}
        <UnhandledEntry />

        {/* Your day's context, one quiet link at the end rather than in the header. */}
        <View style={{ alignItems: 'center' }}>
          <TextLink label={t.xAssistant} onPress={() => actions.go('contextualAssistant')} testID="today-assistant" size={13} />
        </View>
      </ScreenScroll>

      <ConflictSheet conflict={conflictOpen ? conflict : null} onClose={() => setConflictOpen(false)} />
      <PostponeSheetFor commitmentId={postponeId} title={postponeId ? byId.get(postponeId)?.title : undefined} onClose={() => setPostponeId(null)} />
    </Screen>
    </TodayClock.Provider>
    </OpenPostponeSheet.Provider>
  );
}

const GROUP_TITLE = {
  must: 'todayGroupMust',
  should: 'todayGroupShould',
  nice: 'todayGroupNice',
} as const;

/** A beat after quiet hours end, so the route asked again is already past them. */
const QUIET_END_MARGIN_MS = 2_000;
/** How long before the one retry, when the ask at the end fails. */
const QUIET_END_RETRY_MS = 30_000;
/** A beat after an appointment's end, so the recompute is already past it. */
const EVENT_END_MARGIN_MS = 1_000;
/** setTimeout's ceiling (about 24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

/** Today's weekly fixed blocks («ثابت اليوم»), in time order; folded, one line that names them. */
function WeeklyToday({ items }: { items: readonly WeeklyBlockOccurrence[] }) {
  const { t, lang } = useApp();
  const p = useReferencePalette();
  const timezone = useTimeZone();
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  const summary = sorted
    .map((o) => `${isolateAuto(o.title)} ${ltr(formatTime(new Date(o.startAt), { locale: lang, timeZone: timezone }))}`)
    .join(' · ');
  return (
    <View style={{ gap: 8, backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 4 }} testID="today-weekly">
      <Btn
        testID="today-weekly-toggle"
        label={open ? t.wbTodayTitle : `${t.wbTodayTitle}: ${summary}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        scaleTo={0.99}
        style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <ReferenceIcon name="repeat" size={18} color={p.mu} />
        <Txt size={13} color={p.mu} style={{ flex: 1 }}>
          <Txt size={13} weight={600} color={p.mu} testID="today-weekly-title">{t.wbTodayTitle}</Txt>
          {open ? null : <>{': '}<Txt size={13} weight={600} color={p.tx}>{summary}</Txt></>}
        </Txt>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}><ReferenceIcon name="chevron-down" size={18} color={p.mu} /></View>
      </Btn>
      {open ? (
        <View style={{ gap: 8, paddingBottom: 10 }}>
          {sorted.map((occurrence) => (
            <WeeklyOccurrenceRow
              key={`${occurrence.weeklyBlockId}-${occurrence.startAt}`}
              occurrence={occurrence}
              testID={`today-weekly-${occurrence.weeklyBlockId}`}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** The calm empty day (Stitch `01c`): a quiet mark, the title, one sentence. */
function EmptyDay() {
  const { t } = useApp();
  const p = useReferencePalette();
  return (
    <View testID="today-empty" style={{ alignItems: 'center', gap: 12, paddingTop: 40, paddingHorizontal: 24 }}>
      <View accessible={false} style={{ width: 136, height: 136, borderRadius: 28, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf, alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
        <View style={{ width: 92, height: 92, borderRadius: 20, borderWidth: 1, borderColor: p.heroEdge, backgroundColor: p.sf2, alignItems: 'center', justifyContent: 'center', gap: 8, transform: [{ rotate: '-3deg' }] }}>
          <View style={{ width: 40, height: 6, borderRadius: 3, backgroundColor: p.acs }} />
          <View style={{ width: 56, height: 6, borderRadius: 3, backgroundColor: p.ln }} />
          <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: p.ac, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.ac }} />
          </View>
        </View>
      </View>
      <Txt role="section" size={24} weight={700} align="center">{t.emptyTitle}</Txt>
      <Txt size={15} color={p.mu} align="center" lh={1.6} style={{ maxWidth: 320 }}>{t.emptyBody}</Txt>
    </View>
  );
}

/**
 * The day could not be refreshed, and the last one loaded is still drawn
 * below (V3-F08-02). Said to both screen readers when it appears, as
 * QueryBoundary says a failure, with the same words and the same Retry.
 * While a read is on its way the Retry is locked and says «عم نجرّب…», so a
 * tap that started one does not look like a tap that did nothing (#878 review).
 */
function RefreshFailed({ error, retrying, onRetry }: { error: unknown; retrying: boolean; onRetry: () => void }) {
  const { t } = useApp();
  const p = useReferencePalette();
  const message = userFacingMessage(error, t);
  useEffect(() => { AccessibilityInfo.announceForAccessibility(message); }, [message]);
  return (
    <View testID="today-refresh-failed" accessibilityRole="alert"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf }}>
      <Txt size={14} color={p.tx} style={{ flexShrink: 1, flexGrow: 1 }}>{message}</Txt>
      <Pill testID="today-refresh-retry" label={retrying ? t.errorsRetrying : t.errorsRetry} kind="outline" size={14}
        disabled={retrying} onPress={onRetry} />
    </View>
  );
}

/** A card on Today: the surface, the hairline, radius 20 (Stitch). */
const cardStyle = (p: ReturnType<typeof useReferencePalette>) => ({
  backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln, borderRadius: 20, padding: 18, gap: 10,
});

function PrimaryCard({ primary, quietEndsAt, holding, lookup, strings, timezone, lang, busy, onPostpone, onEnough }: {
  primary: Primary;
  /** When quiet hours (or a weekly block) end, as an instant; null until it is known on which clock. */
  quietEndsAt: Date | null;
  /** The weekly block under way, when the route went quiet for one and it is in hand. */
  holding: WeeklyBlockOccurrence | null;
  lookup: ReadonlyMap<string, CommitmentView>;
  strings: Record<string, string>;
  timezone: string;
  lang: Lang;
  busy: readonly DeviceBusyBlock[];
  onPostpone: (id: string) => void;
  /** «يكفي الآن» until an instant; null asks for a step again. */
  onEnough: (until: string | null) => void;
}) {
  const { t, actions } = useApp();
  const p = useReferencePalette();
  switch (primary.kind) {
    case 'quiet':
      // Three different silences (UAT round 3, N12). Only quiet mode is a
      // switch the person turned on, so only it points at Trust; quiet hours
      // end by themselves and point at where they are set; the operator's
      // pause offers nothing to switch.
      return (
        <View style={cardStyle(p)} testID="today-quiet">
          <Txt size={13} weight={600} color={p.mu}>{t.nextStepLabel}</Txt>
          <Txt size={15} lh={1.5}>
            {primary.why === 'mode' ? t.todayQuietModeOn
              : primary.why === 'paused' ? t.todayNextPaused
                : primary.why === 'block' ? weeklyHoldLine(t, holding, quietEndsAt, lang, timezone)
                  : quietEndsAt ? fill(t.todayQuietHoursUntil, { time: ltr(formatTime(quietEndsAt, { locale: lang, timeZone: timezone })) }) : t.todayQuietHours}
          </Txt>
          {primary.why === 'mode' ? (
            <TextLink label={t.sTrust} onPress={() => actions.go('trust')} testID="today-quiet-trust" />
          ) : null}
          {primary.why === 'hours' ? (
            <TextLink label={t.notifQuietTitle} onPress={() => actions.go('notificationsSettings')} testID="today-quiet-hours" />
          ) : null}
          {primary.why === 'block' ? (
            <TextLink label={t.wbTitle} onPress={() => actions.go('weeklyBlocks')} testID="today-quiet-weekly" />
          ) : null}
        </View>
      );
    case 'allDone':
      return (
        <View style={[cardStyle(p), { alignItems: 'center', padding: 22 }]} testID="today-all-done">
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: p.successSoft, alignItems: 'center', justifyContent: 'center' }}>
            <CheckIcon size={22} color={p.success} />
          </View>
          <Txt size={20} weight={600} align="center">{t.todayAllDoneTitle}</Txt>
          <Txt size={14} color={p.mu} align="center">{t.todayAllDoneBody}</Txt>
        </View>
      );
    case 'next':
      return <NextStepCard lookup={lookup} onEnough={onEnough} />;
    case 'resting':
      return (
        <View style={cardStyle(p)} testID="today-resting">
          <Txt size={13} weight={600} color={p.mu}>{t.nextStepLabel}</Txt>
          <Txt size={15} lh={1.5}>{t.intRestBody}</Txt>
          <TextLink role="button" label={t.intRestAnother} onPress={() => onEnough(null)} testID="today-resting-another" />
        </View>
      );
    case 'fallback':
      return <FallbackCard item={primary.item} strings={strings} timezone={timezone} lang={lang} busy={busy} onPostpone={onPostpone} />;
    case 'pending':
      return <Skeleton heights={[STEP_PLACEHOLDER]} label={t.todayStepPending} testID="today-step-pending" />;
    case 'none':
      return null;
  }
}

/**
 * «هلّق وقت تدريب. بنرجع نقترح الساعة 16:00.» — the block's own title and end
 * when it is in hand; the generic line, with the route's `until`, when it is
 * not; and no hour at all rather than a wrong one.
 */
function weeklyHoldLine(
  t: ReturnType<typeof useApp>['t'],
  holding: WeeklyBlockOccurrence | null,
  endsAt: Date | null,
  lang: Lang,
  timezone: string,
): string {
  if (!endsAt) return t.wbNextNowNoTime;
  const time = ltr(formatTime(endsAt, { locale: lang, timeZone: timezone }));
  return holding ? fill(t.wbNextNow, { title: isolateAuto(holding.title), time }) : fill(t.wbNextNowGeneric, { time });
}

/**
 * The list's own top item, as the primary when there is no recommendation to
 * show. It explains itself with the ranking's reasons (#169) — the one place
 * a "why first" line appears — and offers two answers: «خلصتها» completes it,
 * «مش هلّق» asks when to bring it back (the postpone sheet). There is no
 * «بلّش فيها» here: starting is an answer to a proposal, and this is not one.
 */
function FallbackCard({ item, strings, timezone, lang, busy, onPostpone }: {
  item: CommitmentView;
  strings: Record<string, string>;
  timezone: string;
  lang: Lang;
  busy: readonly DeviceBusyBlock[];
  onPostpone: (id: string) => void;
}) {
  const { t, actions } = useApp();
  const p = useReferencePalette();
  // Done offers «استرجاع» like everywhere else (QA v3 V3-F12-01).
  const run = useUndoableAction();
  const stacked = useLayoutMode() !== 'normal';
  const why = whyFirstLine(item.reasonCodes, strings);
  const drawn = drawnClockAt(item);
  const line = drawnWhenLine(item, lang, timezone);
  const when = line?.text ?? t.noTimeYet;
  const aside = dueAsideText(item, t.plannedDueAside, lang, timezone);
  return (
    <View
      testID="today-primary"
      style={{
        gap: stacked ? 9 : 12, padding: stacked ? 14 : 18, borderRadius: stacked ? 18 : 22, borderWidth: 1, borderColor: p.heroEdge, backgroundColor: p.sf,
        shadowColor: p.ac, shadowOpacity: p.shadow ? 0.12 : 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 8 }, elevation: 4,
      }}
    >
      {/* Measured afresh after a live text-size change: the pill, the chip and
          the time kept the old measurement — back at the default size the pill
          stayed tall and empty and the row stayed stacked (simulator
          2026-10-24). Each sits in a view that says it and stays (SaidWords). */}
      <View testID="today-primary-meta" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <SaidWords label={t.nextStepLabel} testID="today-primary-badge"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: p.acs, borderRadius: 999, paddingVertical: 4, paddingHorizontal: 12 }}>
          <View accessible={false} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.ac }} />
          <Txt size={13} weight={600} color={p.acd} accessible={false} testID="today-primary-badge-text">{t.nextStepLabel}</Txt>
        </SaidWords>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 1 }}>
          <SaidWords label={importanceLabel(item, t)} testID={`today-importance-${item.id}`}>
            <Tag kind={priorityTagKind(item.importance)} label={importanceLabel(item, t)} accessible={false} />
          </SaidWords>
          <SaidWords label={when} testID={`today-time-${item.id}-said`}>
            <Txt size={13} weight={500} color={p.mu} latin={!line?.dated} testID={`today-time-${item.id}`} accessible={false}>{when}</Txt>
          </SaidWords>
        </View>
      </View>
      <Btn
        testID={`today-item-${item.id}`}
        label={`${rowAccessibilityLabel(item, t, line?.text ?? null)}${aside ? `, ${aside}` : ''}`}
        onPress={() => actions.openDetail(item.id)}
        scaleTo={0.99}
        style={{ alignItems: 'flex-start', gap: 4 }}
      >
        <Txt role="section" size={stacked ? 17 : 20} weight={700} color={p.tx} lines={2} testID={`m6-user-text-today-${item.id}`}>{item.title}</Txt>
        {!item.importanceIsStated && item.importance === 'must' ? (
          <Txt size={13} color={p.mu} testID={`today-estimated-${item.id}`}>{t.todayEstimatedMark}</Txt>
        ) : null}
        {aside ? <Txt size={13} color={p.mu} testID={`today-due-${item.id}`}>{aside}</Txt> : null}
      </Btn>
      {why ? <Txt size={15} color={p.mu} lh={1.6} testID="today-why-first">{why}</Txt> : null}
      <BusyConflictChip blocks={drawn ? busyAt(drawn, busy) : []} testID={`today-busy-${item.id}`} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 10 }}>
        <Btn testID={`today-primary-complete`} label={t.nextStepDone} onPress={() => run({ id: item.id, action: 'complete' })}
          style={{ flexGrow: 1, flexBasis: 130, minHeight: 48, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 999, backgroundColor: p.ac, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' }}>
          <CheckIcon size={16} color={p.onAccent} />
          <Txt size={15} weight={600} color={p.onAccent}>{t.nextStepDone}</Txt>
        </Btn>
        <Btn testID={`today-primary-postpone`} label={t.notNow} onPress={() => onPostpone(item.id)}
          style={{ flexGrow: 1, flexBasis: 110, minHeight: 48, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf2, alignItems: 'center', justifyContent: 'center' }}>
          <Txt size={14} weight={500} color={p.mu}>{t.notNow}</Txt>
        </Btn>
      </View>
    </View>
  );
}

function importanceLabel(item: CommitmentView, t: ReturnType<typeof useApp>['t']): string {
  return item.importance === 'must' ? t.todayGroupMust : item.importance === 'should' ? t.todayGroupShould : t.todayGroupNice;
}

/** The colour a row's time is drawn in: its importance's own, from the contrast-tested pairs. */
function importanceInk(importance: CommitmentView['importance'], p: ReturnType<typeof useReferencePalette>): string {
  return importance === 'must' ? p.acd : importance === 'should' ? p.wm : p.success;
}

/** Opens Today's postpone sheet for a row (M4b R3.3). */
const OpenPostponeSheet = React.createContext<(id: string) => void>(() => undefined);

/** The instant Today is composed for (`clockMs`), so a row reads the same clock as the card. */
const TodayClock = React.createContext<number | null>(null);

/** About the step card's own height, so little moves when it arrives. */
const STEP_PLACEHOLDER = 220;

const DAY_GROUP_PREVIEW = 3;

/**
 * One importance group (Stitch). «ضروري» has no arrow. «مهم» and «إضافي» are
 * open too (owner decision 2026-12-10) and fold, on a tap, to one line: their
 * chip, the first item and its time, and how many more.
 */
function Group({ kind, items, timezone, lang, busy, football }: {
  kind: 'must' | 'should' | 'nice';
  items: CommitmentView[];
  timezone: string;
  lang: Lang;
  busy: readonly DeviceBusyBlock[];
  football: ReadonlySet<string>;
}) {
  const { t, tr, actions } = useApp();
  const p = useReferencePalette();
  const previewLimit = useLayoutMode() === 'xl' ? 2 : DAY_GROUP_PREVIEW;
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  const title = (t as unknown as Record<string, string>)[GROUP_TITLE[kind]]!;
  const rows = items.slice(0, previewLimit).map((item, index) => (
    <Row key={item.id} item={item} first={index === 0} timezone={timezone} lang={lang} busy={busy} football={football.has(item.id)} />
  ));
  const more = items.length > previewLimit ? (
    <Btn testID={`today-group-${kind}-all`} label={`${t.todayShowFinished} · ${t.xCommitments}`} onPress={() => actions.go('commitments')}
      style={{ minHeight: 48, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 14, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf }}>
      <Txt size={14} weight={600} color={p.ac}>{`${t.todayShowFinished} · ${t.xCommitments}`}</Txt>
    </Btn>
  ) : null;

  if (kind === 'must') {
    return (
      <View style={{ gap: 10 }} testID="today-group-must">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
          <Tag kind="must" label={title} />
          <Txt size={13} weight={500} color={p.mu}>{tr('todayCountOpen', { n: items.length })}</Txt>
        </View>
        {rows}
        {more}
      </View>
    );
  }

  const first = items[0]!;
  const firstWhen = drawnWhenLine(first, lang, timezone)?.text;
  const preview = `· ${isolateAuto(first.title)}${firstWhen ? ` ${firstWhen}` : ''}${items.length > 1 ? ` ${isolateAuto(`+${items.length - 1}`)}` : ''}`;
  return (
    <View style={{ gap: 10 }} testID={`today-group-${kind}`}>
      <Btn
        testID={`today-group-${kind}-toggle`}
        label={`${title}, ${tr('todayCountOpen', { n: items.length })}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        scaleTo={0.99}
        style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 16, backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln }}
      >
        <Tag kind={priorityTagKind(kind)} label={title} />
        <Txt size={13} weight={500} color={p.mu} style={{ flex: 1 }} testID={`today-group-${kind}-preview`}>{open ? tr('todayCountOpen', { n: items.length }) : preview}</Txt>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}><ReferenceIcon name="chevron-down" size={18} color={p.mu} /></View>
      </Btn>
      {open ? <>{rows}{more}</> : null}
    </View>
  );
}

function Row({ item, timezone, lang, busy, football }: {
  item: CommitmentView;
  first: boolean;
  timezone: string;
  lang: Lang;
  busy: readonly DeviceBusyBlock[];
  /** A match (football): a ball where the completion circle would be. */
  football: boolean;
}) {
  const { t, actions } = useApp();
  const p = useReferencePalette();
  // Done and the one-hour «مش هلّق» offer «استرجاع» (QA v3 V3-F12-01, V3-F11-02).
  const run = useUndoableAction();
  const compact = useLayoutMode() !== 'normal';

  /**
   * Done and "not now", from the row (UC-2.R3 #173 steps 3, 8). Both are real
   * transitions on the actions route: `complete` closes the commitment and
   * `postpone` moves it an hour, the same default the details sheet uses.
   */
  const openPostponeSheet = useContext(OpenPostponeSheet);
  const deciding = useRef(false);
  const freshCapability = useFreshM4bCapability();
  const rowActions = useRowActions(item, {
    complete: () => run({ id: item.id, action: 'complete' }),
    // M4b R3.3: with smart postpone on (a fresh answer, never a cached one),
    // the row opens the free-time sheet and nothing moves until a time is
    // picked. Otherwise — off, killed, failed, or no answer in 1.5 s — it is
    // today's one-hour postpone.
    postpone: () => {
      // One decision per tap (M4B-A-007): further swipes while the probe is
      // out are ignored, so a false answer cannot postpone twice.
      if (deciding.current) return;
      deciding.current = true;
      void freshCapability('smartPostpone').then((smart) => {
        if (smart) openPostponeSheet(item.id);
        else run({ id: item.id, action: 'postpone', postponedUntil: postponeTo('oneHour', new Date(), timezone) });
      }).finally(() => { deciding.current = false; });
    },
  });
  const drawn = drawnClockAt(item);
  const line = drawnWhenLine(item, lang, timezone);
  const when = line?.text ?? t.noTimeYet;
  const aside = dueAsideText(item, t.plannedDueAside, lang, timezone);
  const clockMs = useContext(TodayClock);
  const returnWhen = postponedReturnLine(item, t, lang, timezone, clockMs);
  const ink = importanceInk(item.importance, p);

  return (
    <SwipeableRow actions={rowActions} testID={`today-swipe-${item.id}`}>
      <Btn
        testID={`today-item-${item.id}`}
        accessibilityActions={rowActions.map(({ name, label }) => ({ name, label }))}
        onAccessibilityAction={(event) => {
          rowActions.find((action) => action.name === event.nativeEvent.actionName)?.run();
        }}
        label={`${rowAccessibilityLabel(item, t, line?.text ?? null)}${aside ? `, ${aside}` : ''}${returnWhen ? `, ${returnWhen}` : ''}${football ? `, ${t.todayFootballMark}` : ''}`}
        onPress={() => actions.openDetail(item.id)}
        scaleTo={0.98}
        style={{
          flexDirection: 'row', alignItems: 'center', gap: 8,
          paddingVertical: compact ? 7 : 10, paddingStart: 6, paddingEnd: compact ? 10 : 14, minHeight: compact ? 56 : 68,
          borderWidth: 1, borderColor: p.ln, borderRadius: compact ? 16 : 20, backgroundColor: p.sf,
        }}
      >
        {football ? (
          // A match is not ticked off; it is time that is taken.
          <View accessible={false} testID={`today-football-${item.id}`} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: p.successSoft, alignItems: 'center', justifyContent: 'center' }}>
              <ReferenceIcon name="football" size={18} color={p.success} />
            </View>
          </View>
        ) : (
          // The circle is the row's own done affordance; the swipe and the
          // assistive action do the same thing. 44 × 44 to press, 22 to see.
          <Btn label={t.doneS} testID={`today-row-done-${item.id}`} onPress={() => run({ id: item.id, action: 'complete' })}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: p.lnStrong }} />
          </Btn>
        )}
        <View style={{ flex: 1, gap: 4, alignItems: 'flex-start' }}>
          <Txt size={15} weight={600} color={p.tx} testID={`m6-user-text-today-${item.id}`}>{item.title}</Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {/* A deadline is a point in time, so it reads as one. There is no
                "overdue": a time that has passed is drawn like any other. */}
            <Txt size={13} weight={500} color={ink} latin={!line?.dated} testID={`today-time-${item.id}`}>{when}</Txt>
            {/* The importance was read off their words, not stated by them (#169). */}
            {!item.importanceIsStated && item.importance === 'must' ? (
              <Txt size={13} color={p.mu} testID={`today-estimated-${item.id}`}>{`· ${t.todayEstimatedMark}`}</Txt>
            ) : null}
            <Txt size={13} color={p.mu}>·</Txt>
            <Tag kind={priorityTagKind(item.importance)} label={importanceLabel(item, t)} />
          </View>
          {aside ? <Txt size={13} color={p.mu} testID={`today-due-${item.id}`}>{aside}</Txt> : null}
          {returnWhen ? <Txt size={13} color={p.mu} testID={`today-postponed-${item.id}`}>{returnWhen}</Txt> : null}
          {/* What else is happening then (UC-3.2, #186): a muted note, never a
              warning, never something that stops the row being opened. */}
          <BusyConflictChip blocks={drawn ? busyAt(drawn, busy) : []} testID={`today-busy-${item.id}`} />
        </View>
      </Btn>
    </SwipeableRow>
  );
}

/**
 * «بترجع اليوم · 12:00» for an item postponed to a later instant (CA2.1), or
 * null once that instant has come: then it is simply back. The row keeps its
 * deadline, so this is what tells the person their «مش هلّق» took.
 */
function postponedReturnLine(item: CommitmentView, t: ReturnType<typeof useApp>['t'], lang: Lang, timezone: string, nowMs: number | null): string | null {
  // No clock (outside Today's provider): say nothing rather than guess.
  if (nowMs === null || !item.postponedUntil || !isPostponedAway(item, nowMs)) return null;
  return returnLineFor(item.postponedUntil, t, lang, timezone);
}

/** «بترجع <day> · <time>»: the one wording for a postponed return, on any row. */
function returnLineFor(postponedUntil: string, t: ReturnType<typeof useApp>['t'], lang: Lang, timezone: string): string {
  const back = new Date(postponedUntil);
  return `${t.postponeReturn} ${formatRelativeDay(back, { locale: lang, timeZone: timezone })} · ${ltr(formatTime(back, { locale: lang, timeZone: timezone }))}`;
}

function LaterRow({ item, first, timezone, lang }: { item: CommitmentView; first: boolean; timezone: string; lang: Lang }) {
  const { t, actions } = useApp();
  const p = useReferencePalette();
  // Its day is said even when it has no hour (an all-day deadline, FX3).
  const drawn = drawnAt(item);
  const when = laterWhen(item, lang, timezone, t.noTimeYet);
  const aside = dueAsideText(item, t.plannedDueAside, lang, timezone);
  const returnWhen = item.postponedUntil ? returnLineFor(item.postponedUntil, t, lang, timezone) : null;
  return (
    <Btn
      testID={`today-later-${item.id}`}
      label={`${rowAccessibilityLabel(item, t, drawn ? when : null)}${aside ? `, ${aside}` : ''}${returnWhen ? `, ${returnWhen}` : ''}`}
      onPress={() => actions.openDetail(item.id)}
      scaleTo={0.98}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 18, minHeight: 56, borderTopWidth: first ? 0 : 1, borderTopColor: p.ln }}
    >
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: item.importance === 'must' ? p.wm : p.lnStrong }} />
      {/* Start-aligned by the column, not by textAlign alone: a Latin title
          ("Dentist") in the Arabic layout starts beside the dot (u32). */}
      <View style={{ flex: 1, gap: 2, alignItems: 'flex-start' }}>
        <Txt size={15}>{item.title}</Txt>
        <Txt size={12} color={p.mu} testID={`today-later-when-${item.id}`}>{when}</Txt>
        {aside ? <Txt size={12} color={p.mu} testID={`today-later-due-${item.id}`}>{aside}</Txt> : null}
        {returnWhen ? <Txt size={12} color={p.mu} testID={`today-postponed-${item.id}`}>{returnWhen}</Txt> : null}
      </View>
    </Btn>
  );
}

/**
 * Done and dropped, last on the page. No time on these rows: when a thing was
 * due stopped mattering the moment it was resolved. Both are finished, but the
 * row says which: «إلغاء عن قصد» carries the same weight as
 * «تمّت», and folding a deliberate drop into "done" would erase a decision.
 */
function FinishedGroup({ items }: { items: CommitmentView[] }) {
  const { t, actions } = useApp();
  const p = useReferencePalette();
  const [open, setOpen] = useState(true);
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 4, gap: 8 }} testID="today-group-finished">
      <Btn
        testID="today-finished-toggle"
        accessibilityState={{ expanded: open }}
        label={`${t.todayGroupFinished} (${items.length})`}
        onPress={() => setOpen(!open)}
        scaleTo={0.99}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingHorizontal: 4 }}
      >
        <ReferenceIcon name="check" size={18} color={p.success} />
        <Txt size={14} weight={600} color={p.tx} style={{ flex: 1 }}>{`${t.todayGroupFinished} (${items.length})`}</Txt>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}><ReferenceIcon name="chevron-down" size={18} color={p.mu} /></View>
      </Btn>
      {open ? items.map((item) => (
        <Btn
          key={item.id}
          testID={`today-finished-${item.id}`}
          label={item.title}
          onPress={() => actions.openDetail(item.id)}
          scaleTo={0.98}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf, minHeight: 48 }}
        >
          <View style={{
            width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
            backgroundColor: item.status === 'done' ? p.successSoft : 'transparent',
            borderWidth: item.status === 'done' ? 0 : 2, borderColor: p.lnStrong,
          }}>
            {item.status === 'done' ? <CheckIcon color={p.success} /> : null}
          </View>
          <Txt size={14} color={p.mu} style={{ flex: 1, textDecorationLine: 'line-through' }}>{item.title}</Txt>
          <Txt size={13} weight={600} color={item.status === 'done' ? p.success : p.mu}>{item.status === 'done' ? t.doneS : t.dropped}</Txt>
        </Btn>
      )) : null}
    </View>
  );
}
