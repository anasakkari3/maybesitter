import { useReplayEvent } from '../clarity/ClarityProvider';
import React, { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { fillRow, useLayoutMode } from '../theme/textScale';
import { useApp } from '../state/AppContext';
import { Btn, Card, Pill, Txt } from '../ui/primitives';
import { ActionRow, BackHeader, EmptyState, SectionLabel, Skeleton, Tag, TextLink } from '../ui/chrome';
import { Screen, ScreenScroll } from '../ui/screen';
import { useAnnounceOnIos } from '../ui/announce';
import { ProcessingDots } from '../ui/motion';
import { ReferenceIcon } from '../ui/referenceIcons';
import { QueryBoundary } from '../api/ui/QueryBoundary';
import { useIsOnline } from '../api/ui/OfflineBanner';
import {
  useAnalyticsConsent,
  useBuildPlan,
  useMemoryOpen,
  useUid,
  usePlan,
  usePlanAction,
  usePlanEdit,
  usePlanSettings,
  useRecordAnalytics,
  useRegeneratePlan,
  queryKeys,
} from '../api/queries';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { deferWithUndo } from '../state/undoWindow';
import { ConflictError, QuotaExceededError } from '../api/errors';
import { markPlanOpened } from '../api/endpoints/plans';
import { markErrorShown, userFacingMessage } from '../api/ui/userFacingMessage';
import type { DailyPlan, PlanItem } from '../api/schemas/plan';
import { CIVIL_ZONE, civilDate, dayKey, formatClockRange, formatDayKey, formatRelativeDay, formatTime, formatTimeRange } from '../i18n/format';
import { isolateAuto } from '../i18n/bidi';
import { useTimeZone } from '../i18n/timezone';
import { fill, ltr } from '../i18n/strings';
import { planItemPrepTarget } from '../features/meetings/prepTargets';
import { instantForLocalDateTime, localDateTimeFor } from '../features/capture/localInstant';
import { dateShowing, wallClockShown } from '../features/plan/pickerClock';
import { editRefusalOf, unplacedReasonKey } from '../features/plan/reasons';
import { canRegenerate, rebuildsLeft } from '../features/plan/regenerateCap';
import { moveKeepingLength } from '../features/plan/optimisticEdit';
import { useOneAtATime } from '../features/plan/oneAtATime';
import { dayAfter, fixedClash, planRows, workingHoursOver } from '../features/plan/lateDay';
import { planBuildFailureOf } from '../features/goalPlan/planFailures';
import { useM5bOn } from '../features/m5b/capabilities';
import { PlanEnergy, PlanEnergyAsk } from '../features/m5b/energy';
import {
  reportPlanDecision,
  reportPlanEdited,
  reportPlanOpened,
  reportPlanRegenerated,
  type PlanReporter,
} from '../features/plan/planAnalytics';

/**
 * Today's plan (UC-3.10b, #195).
 *
 * ── It is a proposal, and it says so ─────────────────────────────
 *
 * The server has already stored the plan; "Looks good" changes its *status*,
 * nothing else. Until then nothing has happened to a single commitment — moving
 * an item here says something about today, not about the obligation
 * (`PLANNING_PERSISTENCE_POLICY.originalCommitmentRemainsCanonical`, enforced
 * on the server side by #194).
 *
 * ── Nothing here is a failure ────────────────────────────────────
 *
 * An item the planner could not place is "kept for another time", with a plain
 * reason. Not "didn't fit", not "missed", and never the reason code. This
 * product has no "overdue" (AGENTS.md), and a morning screen that opened by
 * listing what somebody is behind on would be the exact opposite of what it is
 * for. `planCopy.test.ts` holds all three locales to that.
 *
 * ── Every time is read in the plan's own zone ────────────────────
 *
 * Not the device's. The plan carries the zone it was reasoned about in, and the
 * two differ for anybody who has travelled since this morning; rendering in the
 * device zone would move every row on screen while the plan itself stayed put.
 * The picker is the one place that has to work in the *device* zone — that is
 * the clock the wheel shows — so the conversion is explicit, both ways, through
 * `localInstant`, which reads offsets off the clock rather than off a label
 * Hermes does not report the way Node does.
 *
 * ── Offline ──────────────────────────────────────────────────────
 *
 * A plan already fetched in this session stays on screen, read-only, from the
 * in-memory query cache. A cold start with no signal shows the offline state,
 * because there is nothing to show and there is no disk copy — by design
 * (#157). Nothing is written to storage on either path.
 */
export function PlanScreen({ date, onBack }: { date: string; onBack: () => void }) {
  const { t, p, lang } = useApp();
  const zone = useTimeZone();
  // Another day's plan names its day (CA4.8): «الخطة · بكرا», never «خطة اليوم».
  const isToday = date === dayKey(new Date(), zone);
  const title = isToday ? t.planTitle : fill(t.planTitleFor, { day: isolateAuto(formatDayKey(date, { locale: lang, timeZone: zone })) });
  const online = useIsOnline();
  const query = usePlan(date);
  const settings = usePlanSettings();
  // Asked alongside the plan, so the energy line arrives with it (M5b-1).
  useM5bOn();

  const plan = query.data ?? null;
  // `undefined` is "no answer yet"; `null` is "the server says there is none".
  const answered = query.data !== undefined;

  // A cold start with no signal. Checked before the boundary, because React
  // Query pauses rather than fails when it is offline: the query would sit in
  // `isPending` forever and the screen would spin at somebody who is simply on
  // a train.
  if (!online && !answered) {
    return (
      <PlanFrame title={title} onBack={onBack}>
        <Card pad={18}>
          <Txt size={15} color={p.mu} lh={1.5} testID="plan-offline-cold">{t.planOfflineCold}</Txt>
        </Card>
      </PlanFrame>
    );
  }

  return (
    <PlanFrame title={title} onBack={onBack}>
      <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
        {plan ? (
          <LoadedPlan plan={plan} date={date} readOnly={!online} />
        ) : (
          <EmptyPlan date={date} isToday={isToday} online={online} deliveryOn={settings.data?.enabled} />
        )}
      </QueryBoundary>
    </PlanFrame>
  );
}

/**
 * No plan for the day yet (#477).
 *
 * The morning job used to be the only thing that could build one, so this was
 * a dead end for anybody whose morning had not run. The build here is the same
 * server build without the push, and it is idempotent, so the worst a stale
 * screen can do is get back the plan that already exists.
 *
 * The body tells the truth about the setting: with delivery off it offers the
 * build *and* the way to turn delivery on; otherwise — on, or not answered yet —
 * it says nothing about a switch the user may already have flipped.
 *
 * With no signal there is nothing to build with, so it says so and offers
 * nothing. `LoadedPlan` replaces this in place when the answer lands, because
 * `useBuildPlan` writes it into the plan query this screen is reading.
 */
function EmptyPlan({ date, isToday, online, deliveryOn }: { date: string; isToday: boolean; online: boolean; deliveryOn: boolean | undefined }) {
  const { t, p, actions } = useApp();
  const build = useBuildPlan(date);
  const building = useOneAtATime();
  const deliveryOff = deliveryOn === false;
  const m5bOn = useM5bOn();

  if (build.isPending) return <Generating />;
  return (
    <EmptyState
      testID="plan-empty"
      top={40}
      title={isToday ? t.planEmptyTitle : t.planEmptyTitleOther}
      body={online ? (deliveryOff ? t.planEmptyBody : t.planEmptyBodyReady) : t.planOfflineCold}
      action={online ? (
        <View style={{ alignItems: 'center', gap: 6, marginTop: 6 }}>
          {m5bOn === true ? <PlanEnergyAsk /> : null}
          <Pill
            label={isToday ? t.planEmptyBuildCta : t.planEmptyBuildCtaOther}
            size={15}
            pad={12}
            testID="plan-build"
            disabled={build.isPending}
            style={{ paddingHorizontal: 22 }}
            onPress={() => {
              // One tap, one request: see `oneAtATime.ts`.
              if (!building.enter()) return;
              build.mutate(undefined, { onSettled: building.leave });
            }}
          />
          {build.error ? (
            <Txt size={13} color={p.wm} testID="plan-build-failure">{planBuildFailureOf(build.error, t)}</Txt>
          ) : null}
          {/* Only when the server says delivery is off. Offering "turn it on"
              to somebody who already has it on would be telling them the
              wrong thing about their own settings. */}
          {deliveryOff ? (
            <TextLink label={t.planEmptyEnableCta} onPress={() => actions.go('notificationsSettings')} testID="plan-enable-morning" />
          ) : null}
        </View>
      ) : <Txt size={13} color={p.mu} testID="plan-empty-offline">{''}</Txt>}
    />
  );
}

/** The planner at work: Round 2's dots, the sentence, and the shape of what is coming. */
function Generating() {
  const { t, p } = useApp();
  return (
    <View style={{ gap: 14 }} testID="plan-generating">
      <View style={{ alignItems: 'center', gap: 14, paddingTop: 40, paddingHorizontal: 20, paddingBottom: 10 }}>
        <ProcessingDots color={p.ac} />
        <Txt size={17} weight={600} align="center">{t.planGeneratingTitle}</Txt>
        <Txt size={14} color={p.mu} align="center">{t.planGeneratingSub}</Txt>
      </View>
      <Skeleton heights={[64, 64, 64]} label={t.planGeneratingTitle} />
    </View>
  );
}

function PlanFrame({
  title, onBack, children,
}: {
  title: string;
  onBack: () => void;
  children: React.ReactNode;
}) {
  return (
    <Screen pinned={<BackHeader title={title} onBack={onBack} />}>
      <ScreenScroll testID="plan-screen">{children}</ScreenScroll>
    </Screen>
  );
}

function LoadedPlan({ plan, date, readOnly }: { plan: DailyPlan; date: string; readOnly: boolean }) {
  const { t, tr, p, lang, actions } = useApp();
  const stacked = useLayoutMode() !== 'normal';
  const accept = usePlanAction(date);
  const replayEvent = useReplayEvent();
  const edit = usePlanEdit(date);
  const rebuild = useRegeneratePlan(date);

  const [openItem, setOpenItem] = useState<string | null>(null);
  const zone = plan.timezone;

  /*
   * Analytics (#195 step 7), consent-gated and content-free.
   *
   * `useAnalyticsConsent` reads the trust record only when something is about
   * to be reported, and fails closed. Everything else here is fire-and-forget:
   * a metrics call is never awaited into something the user is waiting on, and
   * `planAnalytics.ts` swallows its own failures.
   *
   * The handlers below close over this render's `reporter`, which is all an
   * event handler needs. The mount effect closes over the *first* render's,
   * deliberately — `plan_opened` is about the plan being put on screen, not
   * about how many times React re-rendered it, and accepting rewrites the
   * cached plan and re-renders this component.
   */
  const uid = useUid();
  const queryClient = useQueryClient();
  const analyticsConsent = useAnalyticsConsent();
  const recordAnalytics = useRecordAnalytics();
  const record = recordAnalytics.mutate;
  const reporter = useMemo<PlanReporter>(
    () => ({ analyticsConsent, report: event => record(event) }),
    [analyticsConsent, record],
  );

  // One per plan the screen actually shows, keyed by `date` rather than by the
  // plan object, which every action replaces.
  useEffect(() => {
    void reportPlanOpened(plan, reporter);
    // The ledger half of the same fact (#533): the analytics event above is
    // consent-gated metrics, and this append to the user's own plan ledger is
    // what R3 may one day read. Fire-and-forget for the same reason — a lost
    // signal is one missing open in a habit count, never something on screen.
    const controller = new AbortController();
    void markPlanOpened(date, { ...(uid !== 'signed-out' ? { asUid: uid } : {}), signal: controller.signal }).catch(() => {});
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, uid]);

  /*
   * One tap, one request — enforced with refs rather than with `isPending`.
   *
   * `disabled` is a render behind the state it reads, so three fast taps on
   * "Looks good" all get through it. See `oneAtATime.ts`: the criterion is that
   * accept is sent *once*, and a rebuild repeated the same way would spend two
   * of the day's four generations and two model calls.
   */
  const accepting = useOneAtATime();
  const rebuilding = useOneAtATime();
  const editing = useOneAtATime();

  const send = (action: 'accept' | 'dismiss') => {
    if (!accepting.enter()) return;
    if (action === 'accept' && onlineManager.isOnline()) {
      /*
       * QA v3 V3-F14-05 (owner decision A): accepting offers «استرجاع» like
       * every other change. The plan reads as accepted at once, from the
       * cache only; the accept is sent when the toast's window closes, and
       * «استرجاع» puts the proposal back with nothing sent. A refusal after
       * the window puts it back too, and says why where it always did.
       */
      const key = queryKeys.plan(uid, date);
      const shown = queryClient.getQueryData<DailyPlan | null>(key);
      if (shown) queryClient.setQueryData(key, { ...shown, status: 'accepted' });
      const putBack = () => { if (shown) queryClient.setQueryData(key, shown); };
      // Sent early — the app went to the background — the accept has nothing
      // left to take back: its «استرجاع» goes with the toast (review of #904).
      let toastId: number | null = null;
      const undo = deferWithUndo(() => {
        if (toastId !== null) actions.dismissToast(toastId);
        return accept.mutateAsync('accept').then((settledPlan) => {
          if (settledPlan.status === 'accepted') replayEvent('daily_plan_accepted');
          void reportPlanDecision('accept', settledPlan, reporter);
        }).catch((error: unknown) => {
          markErrorShown(error);
          putBack();
        }).finally(accepting.leave);
      });
      toastId = actions.toast(t.planAcceptedToast, () => {
        if (!undo()) return;
        putBack();
        accepting.leave();
      });
      return;
    }
    accept.mutate(action, {
      // Reported from the plan the server answered with, not the one on screen
      // when the button was pressed.
      onSuccess: settledPlan => {
        if (action === 'accept' && settledPlan.status === 'accepted') replayEvent('daily_plan_accepted');
        void reportPlanDecision(action, settledPlan, reporter);
      },
      onSettled: accepting.leave,
    });
  };

  const refusal = editRefusalOf(edit.error);
  // The server refusing to accept a plan that places nothing (audit
  // 2026-10-03 #4) — reachable when the day emptied after this screen read it.
  const acceptRefusal = editRefusalOf(accept.error);
  // A rebuild of a day that is over (CA4.7) has its own sentence too.
  const rebuildRefusal = editRefusalOf(rebuild.error);
  // A 429 means another device spent the last rebuild between this screen's
  // read and this tap. The cap copy is the same either way.
  // The server's count when it sends one (L5): a generation its automatic
  // refresh wrote is not a rebuild the person spent. From the generation
  // otherwise, for a server that predates it.
  const left = plan.rebuildsLeft ?? rebuildsLeft(plan.generation);
  const capReached = (plan.rebuildsLeft !== undefined ? left === 0 : !canRegenerate(plan.generation))
    || rebuild.error instanceof QuotaExceededError;
  // The day in time order: placed work and what is pinned to a time (L5).
  const rows = useMemo(() => planRows(plan), [plan]);
  const clash = useMemo(() => fixedClash(plan), [plan]);
  const m5bOn = useM5bOn();
  // At the cap, a plan whose reading changed says it stays as it is, and the
  // rebuild it can no longer have is not drawn (M5B-010).
  // The memory the line would name must be one the person can open now (M5B2A-R2-002, R3-003).
  const memoryOpen = useMemoryOpen(plan.memoryBasis?.memoryId, m5bOn === true);
  const rebuildHidden = (m5bOn === true && plan.basisChanged === true && capReached)
    // …and so does one whose remembered basis changed (M5b-2a R2).
    || (m5bOn === true && plan.memoryBasisChanged === true && capReached);
  const hoursOver = workingHoursOver(plan, new Date());

  const heading = useMemo(
    () => formatRelativeDay(civilDate(plan.date), {
      locale: lang,
      timeZone: CIVIL_ZONE,
      // "Today" has to mean today where the plan is, not where UTC is.
      now: civilDate(dayKey(new Date(), zone)),
    }),
    [plan.date, lang, zone],
  );

  const accepted = plan.status === 'accepted';
  const acceptedLine = accepted ? (accept.isSuccess ? t.planAcceptedToast : t.planAcceptedStatus) : null;
  // The accept button's height, measured while it is drawn (see `plan-accept-slot`).
  const [slotHeight, setSlotHeight] = useState<number | null>(null);
  // Said to VoiceOver only for the tap that just landed, not on a later look.
  useAnnounceOnIos(accepted && accept.isSuccess ? acceptedLine : null);
  const settled = accepted || plan.status === 'dismissed';
  const proposal = !settled;
  // A plan that places nothing has nothing to accept (audit 2026-10-03 #4):
  // «اقبل الخطة» under «ما في إشي محطوط بوقت اليوم» answered «حفظنا خطة
  // اليوم» and counted a planned day. The server refuses it too
  // (`placesNothing`); here the button is replaced by a way to add something.
  const placesNothing = plan.scheduled.length === 0;
  // The explanation is rendered only in the language the app is showing.
  // The route says which language it wrote in; when that is not this one,
  // a templated sentence stands in rather than a paragraph the reader may
  // not read (Round 2: never raw server text in the wrong language).
  const explanationInLanguage = plan.explanation.locale === lang;
  const [whyOpen, setWhyOpen] = useState(true);

  // The rebuild control: drawn alone, or with the memory-changed notice (M5b-2a).
  const regenerateButton = (
    <Pill
      label={t.planRegenerate}
      kind="outline"
      size={14}
      testID="plan-regenerate"
      disabled={readOnly || rebuild.isPending || capReached}
      onPress={() => {
        if (!rebuilding.enter()) return;
        rebuild.mutate(undefined, {
          onSuccess: rebuilt => void reportPlanRegenerated(rebuilt, reporter),
          onSettled: rebuilding.leave,
        });
      }}
    />
  );

  if (rebuild.isPending) return <Generating />;

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: stacked ? 'column' : 'row', justifyContent: 'space-between', alignItems: stacked ? 'flex-start' : 'center', gap: 10, paddingHorizontal: 4 }}>
        <Txt size={15} color={p.mu} testID="plan-date">{heading}</Txt>
        {/* No «اقتراح — ما انحفظت بعد» tag: `plan-proposal-note` below
            already says it (#17, UAT 2026-09-27). */}
      </View>

      {/* M5b-2a (R2): the kept focus window this plan was arranged inside,
          and the way to correct it. The window is one LTR unit; nothing the
          person wrote is shown here. Only while M5b is known to be on: a
          cached on-mode plan says nothing once the switch is off or unknown
          (M5B2A-REV-001). */}
      {m5bOn === true && memoryOpen && plan.memoryBasis ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
          <Txt size={14} color={p.mu} lh={1.5} style={{ flexShrink: 1 }} testID="m5b-plan-memory-basis">
            {fill(t.m5bPlanFocusBasis, { range: formatClockRange(plan.memoryBasis.window.start, plan.memoryBasis.window.end) })}
          </Txt>
          <Pill
            label={t.m5bBasisFix}
            kind="outline"
            size={13}
            pad={10}
            testID="m5b-plan-memory-basis-fix"
            onPress={() => actions.openMemoryFocused(plan.memoryBasis!.memoryId)}
          />
        </View>
      ) : null}

      {readOnly ? (
        <Card pad={16}>
          <Txt size={14} color={p.mu} lh={1.5} testID="plan-offline-readonly">{t.planOfflineReadOnly}</Txt>
        </Card>
      ) : null}

      {/* An accepted plan says so in the footer, in the accept button's place
          (see `plan-accept-slot`). */}
      {plan.status === 'dismissed' ? (
        <Txt size={14} color={p.mu} testID="plan-dismissed">{t.planDismissedStatus}</Txt>
      ) : null}
      {/* A proposal says so in the proposal's own look — the amber edge, the
          spark — and in the sentence that nothing has changed yet. */}
      {proposal ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, borderWidth: 1, borderColor: p.prop, backgroundColor: p.wms, paddingVertical: 12, paddingHorizontal: 14 }}>
          <ReferenceIcon name="sparkles" size={18} color={p.wm} />
          <Txt size={14} color={p.tx} style={{ flex: 1 }} testID="plan-proposal-note">{t.suggestionNote}</Txt>
        </View>
      ) : null}

      {/* The day changed after the person made this plan theirs (L5). The
          server kept their plan rather than overwrite it; this says so and
          points at the rebuild, which stays their decision. Warm sand marks
          attention; the words carry it, not the colour. Not shown once the
          day's rebuilds are spent: it would point at a disabled button. */}
      {plan.inputsChanged && !readOnly && !capReached ? (
        <Card pad={16} testID="plan-inputs-changed">
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.wm, marginTop: 8 }} />
            <Txt size={14} lh={1.5} style={{ flex: 1 }}>{t.planInputsChanged}</Txt>
          </View>
        </Card>
      ) : null}

      {m5bOn === true ? <PlanEnergy plan={plan} readOnly={readOnly} capReached={capReached} /> : null}

      <SectionLabel>{t.planOrderTitle}</SectionLabel>
      {/* Nothing placed after the day's hours is not an empty day: it is a
          day that is over. It says so, and offers tomorrow (L5). */}
      {plan.scheduled.length === 0 && hoursOver ? (
        <DayOver date={plan.date} readOnly={readOnly} />
      ) : null}
      {rows.length === 0 && !hoursOver ? (
        <Card pad={18}>
          <Txt size={14} color={p.mu} testID="plan-nothing-placed">{t.planNothingPlaced}</Txt>
        </Card>
      ) : null}
      {/* Two fixed things at one minute cannot both happen (V3-F14-02): one small line, no action. */}
      {clash ? (
        <Txt size={13} color={p.wm} testID="plan-fixed-clash">
          {tr('planFixedClash', { n: clash.count, time: ltr(formatTime(new Date(clash.startsAt), { locale: lang, timeZone: zone })) })}
        </Txt>
      ) : null}
      {rows.length > 0 ? (
        <View style={{ gap: 10 }}>
          {rows.map(({ kind, item }) => kind === 'fixed' ? (
            <FixedRow key={`fixed-${item.itemId}`} item={item} zone={zone} />
          ) : (
            <PlannedRow
              key={item.itemId}
              item={item}
              zone={zone}
              readOnly={readOnly || settled}
              open={openItem === item.itemId}
              busy={edit.isPending}
              refusal={refusal?.itemId === item.itemId ? (t[refusal.key] as string) : null}
              onToggle={() => setOpenItem(current => (current === item.itemId ? null : item.itemId))}
              onMove={startsAt => {
                if (!editing.enter()) return;
                edit.reset();
                const moving = { moves: [moveKeepingLength(item, startsAt)] };
                edit.mutate(moving, {
                  onSuccess: () => {
                    setOpenItem(null);
                    void reportPlanEdited(moving, null, reporter);
                  },
                  onError: error => void reportPlanEdited(moving, error, reporter),
                  onSettled: editing.leave,
                });
              }}
              onRemove={() => {
                if (!editing.enter()) return;
                edit.reset();
                const removing = { removals: [item.itemId] };
                edit.mutate(removing, {
                  onSuccess: () => {
                    setOpenItem(null);
                    void reportPlanEdited(removing, null, reporter);
                  },
                  onError: error => void reportPlanEdited(removing, error, reporter),
                  onSettled: editing.leave,
                });
              }}
            />
          ))}
        </View>
      ) : null}

      {/* A refusal with no row to sit under still has to be shown somewhere.
          Two ways that happens: it is about no item in particular (an empty
          edit, a move with no id), or it names one this screen is not showing
          — `unknown_item` is exactly the server saying "that is not in the
          plan I hold", which is the case where the row cannot be there. Keying
          this off `itemId === null` alone left that second one rendering
          nothing at all: the edit failed and the screen said so nowhere. */}
      {refusal && !plan.scheduled.some(item => item.itemId === refusal.itemId) ? (
        <Txt size={13} color={p.wm} testID="plan-edit-refused">{t[refusal.key] as string}</Txt>
      ) : null}
      {/* Anything that is not a refusal is an error like any other, and gets
          the one copy table this app has for errors. */}
      {edit.error && !refusal ? (
        <Txt size={13} color={p.wm} testID="plan-edit-error">{userFacingMessage(edit.error, t)}</Txt>
      ) : null}

      {plan.unscheduled.length > 0 ? (
        <View style={{ gap: 8 }}>
          <Txt size={13} weight={600} color={p.mu} style={{ paddingHorizontal: 4 }}>{t.planKeptTitle}</Txt>
          {/* Grouped by the reason as the person reads it (M6A-R4-007): two
              codes that say the same sentence are one group, and the sentence
              is said once with how many it covers, not repeated per row. */}
          <Card pad={0} style={{ overflow: 'hidden' }} testID="plan-kept">
            {keptGroups(plan.unscheduled).map(({ key, items }, groupIndex) => (
              <View key={key} testID={`m6-plan-kept-group-${key}`} style={{ borderTopWidth: groupIndex === 0 ? 0 : 1, borderTopColor: p.ln, paddingVertical: 12, gap: 6 }}>
                <Txt size={13} color={p.mu} lh={1.5} style={{ paddingHorizontal: 18 }} testID={`m6-plan-kept-reason-${key}`}>
                  {`${tr('m6PlanKeptGroup', { count: items.length })} · ${t[key] as string}`}
                </Txt>
                {items.map(item => (
                  <View key={item.itemId} testID={`m6-plan-kept-row-${item.itemId}`} style={{ paddingHorizontal: 18, paddingVertical: 4 }}>
                    <Txt size={15} dir="auto">{item.title ? isolateAuto(item.title) : t.planRemovedItem}</Txt>
                  </View>
                ))}
              </View>
            ))}
          </Card>
        </View>
      ) : null}

      {/* Why this plan. A quiet card, never a banner: it is context, not an
          instruction, and it folds. The "written by the assistant" line
          appears only for `source: 'model'` — a templated sentence has no
          author to name. */}
      <Card pad={0} style={{ overflow: 'hidden' }} testID="plan-why">
        <Btn label={t.planWhyTitle} onPress={() => setWhyOpen(!whyOpen)} testID="plan-why-toggle" accessibilityState={{ expanded: whyOpen }} scaleTo={0.99} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16, minHeight: 48 }}>
          <Txt size={15} weight={600}>{t.planWhyTitle}</Txt>
          <Txt size={13} color={p.mu}>{whyOpen ? '−' : '+'}</Txt>
        </Btn>
        {whyOpen ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.ac, marginTop: 8 }} />
              <Txt size={14} color={p.mu} lh={1.55} style={{ flex: 1 }} testID="plan-why-text">
                {explanationInLanguage ? isolateAuto(plan.explanation.text) : t.planWhyFallback}
              </Txt>
            </View>
            {explanationInLanguage && plan.explanation.source === 'model' ? (
              <Txt size={12} color={p.mu} testID="plan-model-note">{t.planWrittenByAssistant}</Txt>
            ) : null}
            {proposal ? (
              <Txt size={12} color={p.mu} lh={1.5} style={{ borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 8 }}>{t.planWhatHappens}</Txt>
            ) : null}
          </View>
        ) : null}
      </Card>

      <View style={{ gap: 10, paddingTop: 6 }}>
        {/* Once the plan is accepted the button is gone and its slot says so
            (UAT round 6, N-f: a disabled «اقبل الخطة» under «حفظنا خطة اليوم»
            still read as the thing left to do). Two sentences, one line: right
            after the tap it confirms what just happened; on every later look
            it is a status. The slot keeps the button's measured height, so
            «ابنِ من جديد» does not slide up under a second tap. It is a polite
            live region, always mounted, so TalkBack hears the line that
            replaced the control it was on; VoiceOver is told below. The
            app-wide toast sheet is deliberately not used: its only button is
            `closeSheetHome`, which would throw the user off this screen the
            moment they accepted the plan they were reading. */}
        <View
          testID="plan-accept-slot"
          accessibilityLiveRegion="polite"
          onLayout={event => {
            if (accepted) return;
            const height = event.nativeEvent.layout.height;
            setSlotHeight(current => (current === height ? current : height));
          }}
          style={accepted && slotHeight ? { minHeight: slotHeight, justifyContent: 'center' } : undefined}
        >
          {accepted ? (
            <View style={{ alignSelf: 'flex-start', backgroundColor: p.acs, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 12 }}>
              <Txt size={13} weight={600} color={p.acd} testID="plan-accepted">{acceptedLine}</Txt>
            </View>
          ) : placesNothing ? (
            <Card pad={16} testID="plan-empty-accept">
              <View style={{ gap: 12, alignItems: 'flex-start' }}>
                <Txt size={14} color={p.tx} lh={1.5} testID="plan-empty-accept-body">{t.planNothingToAccept}</Txt>
                <Pill
                  label={t.tabCapture}
                  size={15}
                  pad={12}
                  style={{ minHeight: 48 }}
                  testID="plan-empty-capture"
                  disabled={readOnly}
                  onPress={() => actions.goCapture('tab', 'text')}
                />
              </View>
            </Card>
          ) : (
            <Pill
              label={t.planAccept}
              size={16}
              weight={700}
              pad={14}
              style={{ minHeight: 52 }}
              testID="plan-accept"
              // Disabled while the one request is in flight. "Looks good"
              // sends exactly one accept: the criterion is about the request
              // count, not about how fast somebody taps (`accepting` above).
              disabled={readOnly || accept.isPending}
              onPress={() => send('accept')}
            />
          )}
        </View>
        {acceptRefusal ? (
          <Txt size={13} color={p.wm} testID="plan-accept-refused">{t[acceptRefusal.key] as string}</Txt>
        ) : accept.error instanceof ConflictError ? (
          // The plan changed under the button (M5B2A-R14-002) — it is read
          // again; said, so a refused tap is never silent.
          <Txt size={13} color={p.wm} testID="plan-accept-error">{userFacingMessage(accept.error, t)}</Txt>
        ) : null}
        {/* A remembered thing this plan used has changed (M5b-2a R2): said
            next to the rebuild that would apply it, or — at the cap — that the
            plan stays as it is. Never which memory, never its words. */}
        {m5bOn === true && plan.memoryBasisChanged === true && capReached ? (
          <Txt size={13} color={p.wm} lh={1.5} testID="m5b-plan-memory-changed-no-rebuild">{t.m5bPlanMemoryChangedNoRebuild}</Txt>
        ) : null}
        <ActionRow>
          {rebuildHidden ? null : m5bOn === true && plan.memoryBasisChanged === true && !capReached ? (
            // The notice sits with the rebuild it points at, as one cell.
            <View style={{ gap: 8 }}>
              <Txt size={13} color={p.wm} lh={1.5} testID="m5b-plan-memory-changed">{t.m5bPlanMemoryChanged}</Txt>
              {regenerateButton}
            </View>
          ) : regenerateButton}
          {/* Gone once the plan is accepted (CA4.11): setting aside a plan
              the person just agreed to was one unconfirmed tap, and a second
              accept then counted the plan twice. */}
          {plan.status === 'accepted' ? null : (
            <Pill
              label={t.planDismiss}
              kind="ghost"
              size={14}
              testID="plan-dismiss"
              disabled={readOnly || accept.isPending || plan.status === 'dismissed'}
              onPress={() => send('dismiss')}
            />
          )}
        </ActionRow>
        {capReached ? (
          <Txt size={13} color={p.mu} lh={1.5} testID="plan-regenerate-capped">{t.planRegenerateNoneLeft}</Txt>
        ) : (
          <Txt size={13} color={p.mu} testID="plan-regenerate-left">{tr('planRegenerateLeft', { n: left })}</Txt>
        )}
        {/* A rebuild that failed for any other reason. */}
        {rebuildRefusal ? (
          <Txt size={13} color={p.wm} testID="plan-regenerate-refused">{t[rebuildRefusal.key] as string}</Txt>
        ) : rebuild.error && !capReached ? (
          <Txt size={13} color={p.wm} testID="plan-regenerate-error">{userFacingMessage(rebuild.error, t)}</Txt>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The day's hours are over and nothing was placed (L5): one line, and the way
 * to tomorrow. Building tomorrow is the same idempotent build the empty state
 * offers, for the next date, and the screen then moves to that plan.
 */
function DayOver({ date, readOnly }: { date: string; readOnly: boolean }) {
  const { t, p, actions } = useApp();
  const tomorrow = dayAfter(date);
  const build = useBuildPlan(tomorrow);
  const building = useOneAtATime();
  return (
    <Card pad={18} testID="plan-day-over">
      <View style={{ gap: 12, alignItems: 'flex-start' }}>
        <Txt size={15} lh={1.5}>{t.planDayOver}</Txt>
        {readOnly ? null : (
          <Pill
            label={t.planBuildTomorrowCta}
            size={15}
            pad={12}
            testID="plan-build-tomorrow"
            disabled={build.isPending}
            style={{ paddingHorizontal: 22 }}
            onPress={() => {
              if (!building.enter()) return;
              build.mutate(undefined, {
                onSuccess: () => actions.openPlan(tomorrow),
                onSettled: building.leave,
              });
            }}
          />
        )}
        {build.error ? (
          <Txt size={13} color={p.wm} testID="plan-build-tomorrow-error">{planBuildFailureOf(build.error, t)}</Txt>
        ) : null}
      </View>
    </Card>
  );
}

/**
 * A commitment pinned to a time today (L5).
 *
 * The planner places floating work around it and never moves it, so the row
 * is not a button: nothing opens, nothing drags. It reads as the placed rows
 * do — time, bar, title, range — on the quieter surface with a lighter bar
 * and the «ثابت» tag, so the difference is in words as well as in tone. One
 * accessible element, so a screen reader says the whole row once.
 *
 * A meeting or an appointment that has not started also carries «حضّرني»
 * (CL5a), the same action as its busy block on the Calendar tab and its
 * Details screen. It sits beside the row's accessible text, not inside it: a
 * button inside an `accessible` group is invisible to a screen reader.
 */
function FixedRow({ item, zone }: { item: PlanItem; zone: string }) {
  const { t, p, lang, actions } = useApp();
  const prep = planItemPrepTarget(item, new Date());
  const stacked = useLayoutMode() !== 'normal';
  const start = new Date(item.startsAt);
  // An end nobody stated is the planner's reservation, not a fact (audit
  // 2026-10-03 #11: «امتحان رياضيات» drawn 10:00–10:30): the start alone.
  const estimated = item.endEstimated === true;
  const when = item.startsAt === item.endsAt || estimated
    ? formatTime(start, { locale: lang, timeZone: zone })
    : formatTimeRange(start, new Date(item.endsAt), { locale: lang, timeZone: zone });
  const title = item.title ?? t.planRemovedItem;
  return (
    <View testID={`plan-fixed-${item.itemId}`}>
      <Card pad={0} style={{ backgroundColor: p.sf2 }}>
        <View
          testID={`plan-fixed-text-${item.itemId}`}
          accessible
          accessibilityRole="text"
          accessibilityLabel={`${title}, ${when}, ${estimated ? `${t.planLengthUnknown}, ` : ''}${t.planItemFixed}`}
          style={{ flexDirection: stacked ? 'column' : 'row', alignItems: stacked ? 'flex-start' : 'center', gap: 12, paddingHorizontal: 18, paddingTop: 16, paddingBottom: prep ? 8 : 16, minHeight: 56 }}
        >
          <Txt size={13} weight={600} latin color={p.mu} testID={`plan-fixed-time-${item.itemId}`} style={stacked ? undefined : { minWidth: 48 }}>{formatTime(start, { locale: lang, timeZone: zone })}</Txt>
          {!stacked ? <View style={{ width: 2, alignSelf: 'stretch', borderRadius: 2, backgroundColor: p.ln, minHeight: 28 }} /> : null}
          <View style={{ ...(stacked ? {} : fillRow), gap: 4, alignItems: 'flex-start' }}>
            <Txt size={15} weight={600}>{item.title ? isolateAuto(item.title) : t.planRemovedItem}</Txt>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Txt size={13} color={p.mu} latin testID={`plan-fixed-when-${item.itemId}`}>{when}</Txt>
              <Tag kind="fixed" label={t.planItemFixed} />
              {estimated ? <Txt size={13} color={p.mu} testID={`plan-fixed-length-unknown-${item.itemId}`}>{t.planLengthUnknown}</Txt> : null}
            </View>
          </View>
        </View>
        {prep ? (
          <View style={{ paddingHorizontal: 18, paddingBottom: 14, alignItems: 'flex-start' }}>
            <Btn
              testID={`plan-fixed-prepare-${item.itemId}`}
              // Which one, out loud: the visible word is the same on every row.
              label={fill(t.xPrepareFor, { time: ltr(formatTime(start, { locale: lang, timeZone: zone })) })}
              onPress={() => actions.openMeetingPrep(prep)}
              scaleTo={0.97}
              style={{ minHeight: 44, justifyContent: 'center', backgroundColor: p.sf, borderWidth: 1, borderColor: p.ln, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 }}
            >
              <Txt size={13} weight={600}>{t.xPrepare}</Txt>
            </Btn>
          </View>
        ) : null}
      </Card>
    </View>
  );
}

function PlannedRow({
  item, zone, readOnly, open, busy, refusal, onToggle, onMove, onRemove,
}: {
  item: PlanItem;
  zone: string;
  readOnly: boolean;
  open: boolean;
  busy: boolean;
  refusal: string | null;
  onToggle: () => void;
  onMove: (startsAt: Date) => void;
  onRemove: () => void;
}) {
  const { t, p, lang, scheme } = useApp();
  const stacked = useLayoutMode() !== 'normal';
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Date | null>(null);
  // A closed row forgets its wheel (CA4.3): after a successful move it closes,
  // and reopened it must not offer «حرّكها» on the time already sent. Adjusted
  // while rendering, when `open` changes, rather than in an effect.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) { setPicked(null); setPicking(false); }
  }

  const start = new Date(item.startsAt);
  const end = new Date(item.endsAt);
  // Zero-length placements exist: the adapter this backend ships gives every
  // item a zero buffer, and the fixtures have `startsAt === endsAt`. A range
  // rendered as "09:00–09:00" says nothing, so one time is shown instead.
  const when = item.startsAt === item.endsAt
    ? formatTime(start, { locale: lang, timeZone: zone })
    : formatTimeRange(start, end, { locale: lang, timeZone: zone });

  /*
   * The wheel draws the OS's clock face, whatever zone the plan is in.
   *
   * So it is opened *showing* the item's wall-clock time in the plan's zone,
   * and whatever face the user leaves it on is read back as a wall clock and
   * turned into an instant in the plan's zone. Both halves, or a plan built in
   * Jerusalem and edited on a phone in Berlin lands two hours out — and only
   * for the user who travelled, which is nobody's test run.
   */
  const wheelValue = dateShowing(localDateTimeFor(start, zone));
  const pickedLabel = picked ? formatTime(picked, { locale: lang, timeZone: zone }) : null;

  return (
    <Card pad={0} style={{ overflow: 'hidden' }} testID={`plan-item-${item.itemId}`}>
      <Btn
        label={item.title ?? t.planRemovedItem}
        testID={`plan-open-${item.itemId}`}
        onPress={readOnly ? undefined : onToggle}
        disabled={readOnly}
        scaleTo={readOnly ? 1 : 0.98}
        style={{ flexDirection: stacked ? 'column' : 'row', alignItems: stacked ? 'flex-start' : 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 16, minHeight: 56 }}
      >
        {/* Round 2's row: the start time in its own column, a bar in the
            item's colour, then the title with its range and whether it moves. */}
        <Txt size={13} weight={700} latin testID={`plan-item-time-${item.itemId}`} style={stacked ? undefined : { minWidth: 48 }}>{formatTime(start, { locale: lang, timeZone: zone })}</Txt>
        {!stacked ? <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: readOnly ? p.lnStrong : p.ac, minHeight: 28 }} /> : null}
        <View style={{ ...(stacked ? {} : fillRow), gap: 4 }}>
          <Txt size={15} weight={600}>{item.title ? isolateAuto(item.title) : t.planRemovedItem}</Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Txt size={13} color={p.mu} latin>{when}</Txt>
            <Txt size={13} color={p.mu}>·</Txt>
            <Txt size={13} color={p.mu}>{readOnly ? t.planItemFixed : t.planItemMovable}</Txt>
          </View>
        </View>
      </Btn>

      {refusal ? (
        <Txt
          size={13}
          color={p.wm}
          lh={1.5}
          style={{ paddingHorizontal: 18, paddingBottom: 12 }}
          testID={`plan-item-refused-${item.itemId}`}
        >
          {refusal}
        </Txt>
      ) : null}

      {open && !readOnly ? (
        <View style={{ paddingHorizontal: 18, paddingBottom: 16, gap: 10, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 14 }}>
          <Pill
            label={pickedLabel ? `${t.planChangeTime} · ${pickedLabel}` : t.planEditPickTime}
            kind="outline"
            size={14}
            testID={`plan-pick-${item.itemId}`}
            onPress={() => setPicking(true)}
          />
          {picking ? (
            <DateTimePicker
              testID={`plan-picker-${item.itemId}`}
              value={picked ?? wheelValue}
              mode="time"
              // 15 minutes, as #195 asks. Always 24-hour, because `formatTime`
              // is: the label beside the wheel reads "18:00" in all three
              // languages, and a 12-hour wheel next to it was the defect the
              // capture sheet already found.
              minuteInterval={15}
              is24Hour
              themeVariant={scheme}
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onChange={(event, value) => {
                setPicking(Platform.OS === 'ios');
                // A dismissed Android picker hands back the value it opened
                // with, which is not a choice.
                if (event.type === 'dismissed' || !value) return;
                setPicked(instantForLocalDateTime(wallClockShown(value), zone));
              }}
            />
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pill
              label={t.planEditSave}
              size={14}
              style={{ flex: 1 }}
              testID={`plan-move-${item.itemId}`}
              disabled={busy || picked === null}
              onPress={() => { if (picked) onMove(picked); }}
            />
            <Pill
              label={t.planTakeOff}
              kind="warm"
              size={14}
              style={{ flex: 1 }}
              testID={`plan-remove-${item.itemId}`}
              disabled={busy}
              onPress={onRemove}
            />
          </View>
          <Pill
            label={t.planEditCancel}
            kind="ghost"
            size={14}
            testID={`plan-cancel-${item.itemId}`}
            onPress={() => { setPicked(null); setPicking(false); onToggle(); }}
          />
        </View>
      ) : null}
    </Card>
  );
}

/** The kept items, grouped by the sentence that explains them, in the order each sentence first appears. */
function keptGroups(items: DailyPlan['unscheduled']): { key: ReturnType<typeof unplacedReasonKey>; items: DailyPlan['unscheduled'] }[] {
  const groups = new Map<ReturnType<typeof unplacedReasonKey>, DailyPlan['unscheduled'][number][]>();
  for (const item of items) {
    const key = unplacedReasonKey(item.reasonCode);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.entries()].map(([key, grouped]) => ({ key, items: grouped }));
}
