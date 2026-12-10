import React, { useEffect, useRef, useState } from 'react';
import { TextInput, View, type ViewStyle } from 'react-native';
import { growFromContent, useLayoutMode, useTextScale } from '../../theme/textScale';
import { useApp } from '../../state/AppContext';
import { useNextStep, useNextStepDecision } from '../../api/queries';
import { useM5bOn } from '../m5b/capabilities';
import { TodayEnergy } from '../m5b/energy';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { AccountChangedError, ConflictError } from '../../api/errors';
import { onlineManager } from '@tanstack/react-query';
import { deferWithUndo } from '../../state/undoWindow';
import { useReopen, whenLine } from '../commitments/useUndoableAction';
import { markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import { LiveRegion } from '../../ui/liveRegion';
import { useAnnounceArrival, useAnnounceOnIos } from '../../ui/announce';
import { focusForAccessibility } from '../../ui/accessibilityFocus';
import { family, LINE_HEIGHT } from '../../theme/fonts';
import { Btn, Pill, SaidWords, Txt } from '../../ui/primitives';
import { Tag, TextLink, priorityTagKind } from '../../ui/chrome';
import { evidencePhrases } from './evidence';
import { enoughUntil } from './enoughUntil';
import { SWAP_GUARD_MS, useSmallStepFlow } from './useSmallStepFlow';
import { deferChoices, postponeTo, type PostponePreset } from '../commitments/postpone';
import type { CommitmentView } from '../commitments/model';
import { useTimeZone } from '../../i18n/timezone';
import { formatRelativeDay, formatTime } from '../../i18n/format';
import { fill, ltr } from '../../i18n/strings';
import { isolateAuto } from '../../i18n/bidi';
import { drawnClockAt, drawnWhenLine, dueAsideText } from '../plan/savedPlacement';
import type { NextStepDecisionKind, NextStepRecommendation } from '../../api/schemas/nextStep';
import { ReferenceIcon, useReferencePalette } from '../../ui/referenceDesign';
import { BottomSheet, SheetChoice, SheetFootnote, SheetHeader } from '../../ui/bottomSheet';
import { canPrepareFor } from '../meetings/prepTargets';

export { SWAP_GUARD_MS } from './useSmallStepFlow';

/**
 * The one suggestion, and the answers to it (UC-2.R3 #173, UC-2.9 #170;
 * Round 2, Phase C for the shape).
 *
 * ── It is a suggestion, and its badge says so ─────────────────────
 *
 * The contract says `persistence.occurred: false` and
 * `confirmationRequired: true` on every proposal. Until 2026-10-06 the card
 * said that with an unconditional footer, `suggestionNote` («هذا اقتراح. لم
 * يتغيّر أي شيء بعد.»). The owner struck that footer and the evidence chips
 * from the card face as noise (audit 2026-10-06, image 1), so the proposal
 * state now lives in the badge itself: «خطوة مقترحة» (`nextStepSuggestedLabel`)
 * on a proposal, «خطوتك التالية» on the empty and thin states, which are not
 * proposals. The reasons are still one tap away in «ليش هاي بالذات».
 *
 * ── Only the actions the server offered ──────────────────────────
 *
 * `availableActions` is the list, not a hint. The Stitch card arranges them —
 * «بلّش فيها» (accept: started, never done) as the one accent button, then
 * «خلصتها» (done) and «مش هلّق» (defer, which asks when in a sheet), and the
 * rest folded behind «المزيد» — but never adds one the server did not offer,
 * and never greys one out. A disclosed action is still only shown if offered.
 *
 * ── Started ──────────────────────────────────────────────────────
 *
 * Accepting records the decision on the server and, for this proposal, the
 * card shows a «بلّشت فيها» tag and one button — done —
 * if the server offers it. The memory of "started" is this card's, keyed to
 * the proposal id; a new proposal starts fresh. The decision itself is in
 * the account's history either way. Since QA v3 (V3-F09-01) the start is
 * held in the undo window like every other change: the toast offers «استرجاع»
 * for five seconds, and taken back, the card offers every answer again.
 *
 * ── One tap is one decision ──────────────────────────────────────
 *
 * Each decision carries an `idempotencyKey` generated once per call. The
 * guard is a ref rather than only `isPending`: two taps in the same frame
 * both see the old state value.
 *
 * ── Quiet is not an empty day ────────────────────────────────────
 *
 * Inside the user's own quiet window, or with quiet mode on, the route answers
 * 200 with `exposure.allowed: false` (#170). Alone, the card renders nothing.
 * On Today, the screen says so in its own words (composeToday → `quiet`).
 *
 * ── A 409 is not an error to show ────────────────────────────────
 *
 * It means the commitments moved under the proposal. The card says so plainly
 * and shows the refetched one; it never resubmits.
 *
 * ── The small step (owner decision 2026-12-10) ───────────────────
 *
 * The next step used to be the commitment's own title. Now, for an ordinary
 * task, the big words are a small first action the server wrote («افتح الفصل
 * الأول»), and the commitment is a small line under them. The card is drawn
 * with the commitment at once and asks for the step once; nothing waits for
 * it (`useSmallStepFlow`, which also holds the words still under a finger).
 *
 * Two things can be finished, so they never share a word: «تمّت الخطوة» is
 * the small step — the next one comes, with «يكفي الآن» beside it — and
 * «أنهيت المهمة كلها» is the commitment, with the usual undo. No step to show
 * (too small already, an event, the model is off) is the card as it was.
 *
 * ── One reason, in one line (owner decision 2026-12-10) ──────────
 *
 * The first reason is on the face, the list behind the arrow. A reason that
 * reproaches — the time has passed, you often put these off — stays behind
 * the arrow: the owner struck it from the face in 2026-10, and the card is no
 * place for it.
 */
export function NextStepCard({ lookup, onEnough }: {
  /** Today's items by id, so the card can show the time and importance of the thing it names. */
  lookup?: ReadonlyMap<string, CommitmentView> | undefined;
  /** «يكفي الآن» was recorded: the step is back at `until`. */
  onEnough?: ((until: string) => void) | undefined;
}) {
  const { t, tr, lang, actions } = useApp();
  const p = useReferencePalette();
  const timezone = useTimeZone();
  const compact = useLayoutMode() !== 'normal';
  const query = useNextStep();
  const decide = useNextStepDecision();
  const reopen = useReopen();
  // «البدء بها» held in the undo window (QA v3 V3-F09-01): its «استرجاع».
  const heldAccept = useRef<(() => boolean) | null>(null);
  const m5bOn = useM5bOn();
  const [showWhy, setShowWhy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deferring, setDeferring] = useState(false);
  const [more, setMore] = useState(false);
  const [stale, setStale] = useState(false);
  const [startedProposal, setStartedProposal] = useState<string | null>(null);
  // The commitment a small step of which was finished here: from then on the
  // card offers the next one and «يكفي الآن», as it does once started.
  const [goingWith, setGoingWith] = useState<string | null>(null);
  // A finger is on the card: its words wait (the small step).
  const [touching, setTouching] = useState(false);
  // A decision that did not go through, said on the card (A3 review).
  const [failed, setFailed] = useState<unknown>(null);
  const failedLine = failed == null ? null : userFacingMessage(failed, t);
  useAnnounceOnIos(failedLine);
  const inFlight = useRef(false);

  const recommendation = query.data?.recommendation;
  const silenced = query.data?.exposure?.allowed === false;
  const strings = t as unknown as Record<string, string>;
  const started = !!recommendation && startedProposal === recommendation.proposalId;

  // One card replaced by another under the finger takes no press for a moment
  // either: the second tap of a double tap on one thing's «تمّت» would finish
  // the thing that came after it. Kept here because `Ready` is remounted.
  const cardKey = recommendation?.state === 'ready' && recommendation.primaryStep
    ? `${recommendation.proposalId}:${recommendation.primaryStep.commitmentId}` : null;
  const drawn = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  useEffect(() => {
    if (cardKey === null || cardKey === drawn.current.key) return;
    drawn.current = { key: cardKey, at: drawn.current.key === null ? 0 : Date.now() };
  }, [cardKey]);
  const justReplaced = () => Date.now() - drawn.current.at < SWAP_GUARD_MS;

  const send = (
    decision: NextStepDecisionKind,
    extra: { editedTitle?: string; deferUntil?: string } = {},
    /** «يكفي الآن» picks the time itself, so it says which. */
    sayWhen = false,
  ) => {
    if (!recommendation || inFlight.current) return;
    setStale(false);
    setFailed(null);
    const close = () => { setEditing(false); setDeferring(false); setMore(false); };
    // Another answer inside a held start's window replaces it: started and
    // then done, or put off, within seconds is the second answer only.
    if (heldAccept.current?.()) setStartedProposal(null);
    heldAccept.current = null;
    if (decision === 'accept' && onlineManager.isOnline()) {
      /*
       * One undo pattern (owner decision A): the card shows started at once,
       * the toast offers «استرجاع» for its five seconds, and accept is sent
       * only when the window closes. Taken back, the card offers every
       * answer again and nothing reached the server.
       */
      const proposal = recommendation;
      setStartedProposal(proposal.proposalId);
      close();
      // Sent early — the app went to the background — the start has nothing
      // left to take back: its «استرجاع» goes with the toast (review of #904).
      let toastId: number | null = null;
      const undo = deferWithUndo(() => {
        if (toastId !== null) actions.dismissToast(toastId);
        return decide.mutateAsync({ decision: 'accept', proposal }).catch((error: unknown) => {
          if (error instanceof AccountChangedError) return;
          setStartedProposal((current) => (current === proposal.proposalId ? null : current));
          if (error instanceof ConflictError) { setStale(true); return; }
          markErrorShown(error);
          setFailed(error);
        }).finally(() => { if (heldAccept.current === undo) heldAccept.current = null; });
      });
      heldAccept.current = undo;
      toastId = actions.toast(t.toastStarted, () => {
        if (undo()) setStartedProposal((current) => (current === proposal.proposalId ? null : current));
        if (heldAccept.current === undo) heldAccept.current = null;
      });
      return;
    }
    inFlight.current = true;
    const stepId = recommendation.primaryStep?.commitmentId;
    // A preparation's done is about the preparation: the server never
    // completes the event (`pilotService`), so there is nothing to reopen.
    const preparing = recommendation.primaryStep?.purpose === 'prepare';
    decide.mutate(
      { decision, proposal: recommendation, ...extra },
      {
        onSuccess: () => {
          if (decision === 'accept') setStartedProposal(recommendation.proposalId);
          if (decision === 'defer' && sayWhen && extra.deferUntil) {
            onEnough?.(extra.deferUntil);
            actions.toast(fill(t.todayStepBackAt, { when: whenLine(extra.deferUntil, lang, timezone) }));
          }
          // «تمّت بالفعل» says it is done, with «استرجاع» (QA v3 V3-F12-01): the
          // decision already completed the commitment, so taking it back
          // reopens it on the server.
          if (decision === 'done' && stepId) actions.toast(t.toastDone, preparing ? undefined : reopen(stepId));
          close();
        },
        // A stale proposal is replaced by the refetched one, so its editor
        // goes. Any other failure (no signal) keeps the editor and the typed
        // words, and says why (A3 review).
        onError: (error) => {
          if (error instanceof ConflictError) { setStale(true); close(); return; }
          markErrorShown(error);
          setFailed(error);
          // The defer sheet covers the card: it closes so the line is seen.
          if (decision === 'defer') setDeferring(false);
        },
        onSettled: () => { inFlight.current = false; },
      },
    );
  };

  return (
    <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
      {recommendation && !silenced ? (
        <>
        <View
          testID="next-step-card"
          onTouchStart={() => setTouching(true)}
          onTouchEnd={() => setTouching(false)}
          onTouchCancel={() => setTouching(false)}
          style={{
            gap: compact ? 9 : 12, padding: compact ? 14 : 18, borderRadius: compact ? 18 : 22, borderWidth: 1, borderColor: p.heroEdge, backgroundColor: p.sf,
            // The one card with a halo (Stitch): coral, soft, below it.
            shadowColor: p.ac, shadowOpacity: p.shadow ? 0.12 : 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 8 }, elevation: 4,
          }}
        >
          {recommendation.state === 'ready' && recommendation.primaryStep ? (
            <Ready
              // One card per proposal (CA2.2): its edit draft is the title of
              // the step on screen, never the one before it.
              key={cardKey}
              recommendation={recommendation}
              item={lookup?.get(recommendation.primaryStep.commitmentId) ?? null}
              strings={strings}
              translateCount={(key, values) => tr(key, values)}
              showWhy={showWhy}
              onToggleWhy={() => setShowWhy(!showWhy)}
              editing={editing}
              onEdit={() => setEditing(true)}
              deferring={deferring}
              onDefer={() => setDeferring(true)}
              onCloseDefer={() => setDeferring(false)}
              more={more}
              onMore={() => setMore(!more)}
              started={started}
              stale={stale}
              onSend={send}
              busy={decide.isPending}
              touching={touching}
              justReplaced={justReplaced}
              going={goingWith === recommendation.primaryStep.commitmentId}
              onStepStart={() => { setStale(false); setFailed(null); }}
              onStepDone={() => setGoingWith(recommendation.primaryStep?.commitmentId ?? null)}
              onStepStale={() => setStale(true)}
              onStepFailed={setFailed}
            />
          ) : (
            <>
              <NextStepBadge />
              {stale ? <Txt size={13} color={p.wm} testID="next-step-stale">{t.nextStepStale}</Txt> : null}
              <View style={{ gap: 6 }} testID={`next-step-${recommendation.state}`}>
                <Txt size={17} weight={600}>
                  {recommendation.state === 'empty' ? t.nextStepEmptyTitle : t.nextStepThinTitle}
                </Txt>
                <Txt size={14} color={p.mu} lh={1.5}>
                  {recommendation.state === 'empty' ? t.nextStepEmptyBody : t.nextStepThinBody}
                </Txt>
              </View>
            </>
          )}
          <LiveRegion>{failedLine ? <Txt size={13} color={p.wm} testID="next-step-failed">{failedLine}</Txt> : null}</LiveRegion>
        </View>
        {m5bOn === true && query.data?.energy ? <TodayEnergy energy={query.data.energy} /> : null}
        </>
      ) : null}
    </QueryBoundary>
  );
}

const ACTION_LABEL = (t: Record<string, string>): Record<NextStepDecisionKind, string> => ({
  accept: t.nextStepAccept!,
  edit: t.nextStepEdit!,
  // «مش هلّق» (Stitch), the same words a row's swipe uses; not «بعدين».
  defer: t.notNow!,
  dismiss: t.nextStepDismiss!,
  done: t.nextStepDone!,
});

const DECISIONS: readonly NextStepDecisionKind[] = ['accept', 'edit', 'defer', 'dismiss', 'done'];

/** Reasons kept behind the arrow: the first two read as a reproach on the card's face, the third has its own line. */
const NOT_ON_THE_FACE: ReadonlySet<string> = new Set(['overdue', 'often_set_aside', 'evening_plan_before_event']);

const DEFER_LABEL = (t: Record<string, string>): Record<PostponePreset, string> => ({
  oneHour: t.postponeOneHour!,
  threeHours: t.postponeThreeHours!,
  thisEvening: t.postponeThisEvening!,
  tomorrowMorning: t.postponeTomorrowMorning!,
  nextWeek: t.postponeNextWeek!,
});

/** The card's own chip: coral tint, a dot, the words — «خطوة مقترحة» on a proposal. */
function NextStepBadge({ suggested = false }: { suggested?: boolean }) {
  const { t } = useApp();
  const p = useReferencePalette();
  const label = suggested ? t.nextStepSuggestedLabel : t.nextStepLabel;
  // Measured afresh after a live text-size change: back at the default size
  // after AX5 the pill stayed tall and empty (simulator 2026-10-24). The pill
  // says the words and stays; only the drawn paragraph is replaced.
  return (
    <SaidWords label={label} testID="next-step-badge-said"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: p.acs, borderRadius: 999, paddingVertical: 4, paddingHorizontal: 12 }}>
      <View accessible={false} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.ac }} />
      <Txt size={13} weight={600} color={p.acd} testID="next-step-badge" accessible={false}>{label}</Txt>
    </SaidWords>
  );
}

/** «تمّت الخطوة»: the small step's own done. One element in both arrangements, so it is named once. */
function StepDone({ off, accent = false, onPress, style }: {
  off: boolean; accent?: boolean; onPress: () => void; style: ViewStyle;
}) {
  const { t } = useApp();
  const p = useReferencePalette();
  const color = off ? p.disTx : accent ? p.onAccent : p.tx;
  return (
    <Btn testID="next-step-done" label={t.todayStepDone} disabled={off} onPress={onPress} style={{ ...style, flexGrow: 1, flexBasis: accent ? 140 : 120 }}>
      {accent ? <ReferenceIcon name="check" size={17} color={color} /> : null}
      <Txt size={15} weight={600} color={color} align="center" style={{ flexShrink: 1 }}>{t.todayStepDone}</Txt>
    </Btn>
  );
}

/** The two quiet ones under a small step's answers: make it smaller, or the whole thing is finished. And what wrote it. */
function StepLinks({ whole, onSmaller, onWhole }: { whole: boolean; onSmaller: () => void; onWhole: () => void }) {
  const { t } = useApp();
  const p = useReferencePalette();
  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 16 }}>
        <TextLink role="button" label={t.todayStepSmaller} onPress={onSmaller} testID="next-step-smaller" />
        {whole ? <TextLink role="button" label={t.todayStepWholeDone} onPress={onWhole} testID="next-step-whole-done" /> : null}
      </View>
      <Txt size={12} color={p.mu} testID="next-step-by-ai">{t.todayStepByAi}</Txt>
    </View>
  );
}

function Ready({
  recommendation, item, strings, translateCount, showWhy, onToggleWhy, editing, onEdit, deferring, onDefer, onCloseDefer, more, onMore, started, stale, onSend, busy,
  touching, justReplaced, going, onStepStart, onStepDone, onStepStale, onStepFailed,
}: {
  recommendation: NextStepRecommendation;
  item: CommitmentView | null;
  strings: Record<string, string>;
  translateCount: (key: 'evidenceEffort', values: { minutes: number }) => string;
  showWhy: boolean;
  onToggleWhy: () => void;
  editing: boolean;
  onEdit: () => void;
  deferring: boolean;
  onDefer: () => void;
  onCloseDefer: () => void;
  more: boolean;
  onMore: () => void;
  started: boolean;
  stale: boolean;
  onSend: (decision: NextStepDecisionKind, extra?: { editedTitle?: string; deferUntil?: string }, sayWhen?: boolean) => void;
  busy: boolean;
  touching: boolean;
  /** True for a moment after this card took another's place. Read in a press. */
  justReplaced: () => boolean;
  /** A small step of this commitment was finished on this card. */
  going: boolean;
  onStepStart: () => void;
  onStepDone: () => void;
  onStepStale: () => void;
  onStepFailed: (error: unknown) => void;
}) {
  const stacked = useLayoutMode() !== 'normal';
  const scale = useTextScale();
  const { t, rtl, script, lang, actions } = useApp();
  const p = useReferencePalette();
  const timezone = useTimeZone();
  const step = recommendation.primaryStep!;
  const [draft, setDraft] = useState(step.title);
  // An all-day item is late only once its day is over, by the phone's own
  // rule (`isPast`): «الوقت راح» on today's all-day appointment at 10:05 was
  // the server reading its midnight as a deadline (final UAT, N18).
  const evidence = (recommendation.explanation?.evidenceCodes ?? [])
    .filter((e) => !(e.code === 'overdue' && item?.allDay === true && !item.isPast));
  // When an event is, as the «حضّرني» sheet says it: «بكرا · 10:00».
  const formatWhen = (iso: string, allDay: boolean) => {
    const at = new Date(iso);
    const day = formatRelativeDay(at, { locale: lang, timeZone: timezone });
    return allDay ? day : `${day} · ${ltr(formatTime(at, { locale: lang, timeZone: timezone }))}`;
  };
  // The evening plan before the event is a question to the person, not a
  // reason chip (audit 2026-10-03 #2): it gets its own line, and stays in
  // «ليش هاي بالذات» with the rest.
  const eveningItem = evidence.find((e) => e.code === 'evening_plan_before_event');
  const eveningNote = eveningItem ? evidencePhrases([eveningItem], strings, translateCount, formatWhen)[0] ?? null : null;
  // No evidence chips on the card face: the owner struck them as noise (audit
  // 2026-10-06, image 1). Every reason, including when an event is, lives in
  // «ليش هاي بالذات».
  const phrases = evidencePhrases(evidence, strings, translateCount, formatWhen);
  // Preparation for an event (audit 2026-10-03 #2): the card names the
  // preparation, and «حضّرني» on it plans the time for it. The event's own
  // start comes with the reason, since a tomorrow's exam is not in `lookup`.
  const prepare = step.purpose === 'prepare';
  const eventAt = prepare ? evidence.find((e) => e.code === 'prepares_for_event')?.params : undefined;
  const prepTarget = prepare && eventAt?.at && eventAt.allDay !== true && canPrepareFor(eventAt.at, new Date())
    ? { startAt: eventAt.at, endAt: null, appointment: true as const, commitmentId: step.commitmentId }
    : null;
  // The server's list, in the server's order, filtered to what this build can
  // render — never a fixed row with the rest greyed out.
  const actionsOffered = DECISIONS.filter((decision) => recommendation.availableActions?.includes(decision));
  const offers = (d: NextStepDecisionKind) => actionsOffered.includes(d);
  // Up front (Stitch): «بلّش فيها», «خلصتها», «مش هلّق». The rest behind «المزيد».
  const folded = actionsOffered.filter((d) => d !== 'accept' && d !== 'defer' && d !== 'done');
  // Where a saved week day puts it, as Today's rows, the Calendar and Details
  // say it, with its own due beside it when that differs (FX1, review I1).
  // Its day as well, when that is not today — a due two weeks back read as
  // this morning beside «الوقت راح» (owner's Redmi, 2026-09-29).
  const when = item ? drawnWhenLine(item, lang, timezone) : null;
  const dueAside = item ? dueAsideText(item, t.plannedDueAside, lang, timezone) : null;
  const impLabel = item ? (item.importance === 'must' ? t.todayGroupMust : item.importance === 'should' ? t.todayGroupShould : t.todayGroupNice) : null;

  // Why, in one line: the first reason that is not a reproach, and not the
  // evening question, which has its own line.
  const whyFirst = evidence
    .filter((e) => !NOT_ON_THE_FACE.has(e.code))
    .map((e) => evidencePhrases([e], strings, translateCount, formatWhen)[0])
    .find((phrase) => phrase !== undefined) ?? null;

  // A preparation has no small step, and neither does a thing that happens at
  // its hour or on its day: those are not tasks to begin.
  const eligible = step.purpose === undefined && item?.timedEvent !== true && item?.allDayEvent !== true;
  const flow = useSmallStepFlow({
    primary: step, eligible, touching, onStart: onStepStart, onDone: onStepDone, onStale: onStepStale, onFailed: onStepFailed,
  });
  const small = flow.shown;
  const { arrivals, markSwap } = flow;
  useEffect(markSwap);
  useAnnounceArrival(arrivals, small ? fill(t.todayStepAnnounce, { title: small.title }) : null);
  const stepLine = flow.sending === 'done' ? t.todayStepNextComing
    : flow.sending === 'smaller' ? t.todayStepShrinking
      : flow.note === 'smallest' ? t.todayStepSmallest
        : flow.note === 'notSmaller' ? t.todayStepNotSmaller
          : flow.note === 'noMore' ? fill(t.todayStepNoMore, { done: t.nextStepDone })
            : flow.note === 'recorded' ? t.todayStepRecorded : null;
  useAnnounceOnIos(stepLine);

  // Under way: the next step and «يكفي الآن» rather than «البدء بها». The
  // first time a done brings this about, its button gives way to another, so
  // a screen reader is taken to the new step rather than left on nothing.
  const underWay = started || going;
  const heading = useRef<View>(null);
  const wasGoing = useRef(going);
  useEffect(() => {
    if (going && !wasGoing.current && !started) focusForAccessibility(heading.current);
    wasGoing.current = going;
  }, [going, started]);

  // The room the step takes (two lines of title, one of «من: …»), kept from
  // the first draw when one is being asked for, so the buttons under it are
  // where they were when it arrives (and stay there if none does).
  const [asked] = useState(eligible && step.smallStep === undefined);
  const titleSize = stacked ? 17 : 20;
  const titleRoom = asked || small
    ? Math.ceil((2 * Math.round(titleSize * LINE_HEIGHT[script]) + 4 + Math.round(13 * LINE_HEIGHT[script])) * scale)
    : undefined;

  const fromLine = fill(t.todayStepFrom, { title: isolateAuto(step.title) });
  const minutes = small?.minutes !== undefined && Number.isFinite(small.minutes) && small.minutes >= 1
    ? translateCount('evidenceEffort', { minutes: Math.round(small.minutes) }) : null;
  const smallLine = small ? (minutes ? `${minutes} · ${fromLine}` : fromLine) : null;

  const tooSoon = () => justReplaced() || flow.justSwapped();
  const answerStep = (action: 'done' | 'smaller') => { if (!tooSoon()) flow.send(action); };
  const enough = () => {
    if (!tooSoon()) onSend('defer', { deferUntil: enoughUntil(new Date(), timezone, item) }, true);
  };

  const run = (decision: NextStepDecisionKind) => {
    if (flow.justSwapped()) return undefined;
    // These two only open something, which a stray tap cannot harm.
    if (decision === 'edit') return onEdit();
    if (decision === 'defer') return onDefer();
    if (justReplaced()) return undefined;
    return onSend(decision);
  };

  const button = (kind: 'primary' | 'secondary' | 'tertiary', off = busy) => ({
    // `growFromContent`, not `flex: 1` (theme/textScale): the primary sits in
    // a column of unknown height, where `flex: 1` measures its content anyway.
    ...(stacked ? {} : kind === 'primary' ? growFromContent : {}),
    minHeight: 48, paddingVertical: 10, paddingHorizontal: kind === 'primary' ? 14 : 16, borderRadius: 999,
    flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: 6,
    backgroundColor: off ? p.dis : kind === 'primary' ? p.ac : p.sf2,
    borderWidth: kind === 'primary' ? 0 : 1, borderColor: p.ln,
  });

  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <NextStepBadge suggested />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 1 }}>
          {/* Started only. A proposal already says so in its badge;
              a tag saying it again was #17's duplicate (UAT 2026-09-27). */}
          {/* Each says itself from a view that stays, as the badge does. */}
          {started ? <SaidWords label={t.nextStepTagStarted} testID="next-step-tag-said">
            <Tag kind="started" label={t.nextStepTagStarted} testID="next-step-tag" accessible={false} />
          </SaidWords> : null}
          {impLabel && item ? <SaidWords label={impLabel} testID="next-step-importance">
            <Tag kind={priorityTagKind(item.importance)} label={impLabel} accessible={false} />
          </SaidWords> : null}
          {item ? <SaidWords label={when?.text ?? t.noTimeYet} testID="next-step-when-said">
            <Txt size={13} weight={500} color={p.mu} latin={!when?.dated} testID="next-step-when" accessible={false}>{when?.text ?? t.noTimeYet}</Txt>
          </SaidWords> : null}
        </View>
      </View>

      {stale ? <Txt size={13} color={p.wm} testID="next-step-stale">{t.nextStepStale}</Txt> : null}

      {/* The small step in big words, the commitment it belongs to under it.
          Either way the block opens the commitment's details. */}
      <Btn nativeRef={heading} label={[small?.title, smallLine ?? step.title, dueAside].filter(Boolean).join(', ')} onPress={() => actions.openDetail(step.commitmentId)} scaleTo={0.99} testID="next-step-open"
        style={{ alignItems: 'flex-start', justifyContent: 'center', gap: 4, ...(titleRoom !== undefined ? { minHeight: titleRoom } : {}) }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          {flow.sending === 'done' ? <View style={{ paddingTop: 6 }}><ReferenceIcon name="check" size={18} color={p.success} /></View> : null}
          <Txt role="section" size={titleSize} weight={700} color={flow.sending === 'done' ? p.mu : p.tx} lines={small ? undefined : 2} style={{ flexShrink: 1 }} testID="next-step-title">{small?.title ?? step.title}</Txt>
        </View>
        {smallLine ? <Txt size={13} color={p.mu} lines={stacked ? undefined : 1} testID="next-step-from">{smallLine}</Txt> : null}
        {dueAside ? <Txt size={13} color={p.mu} testID="next-step-due">{dueAside}</Txt> : null}
      </Btn>

      {/* What an answer about the step came to. Beside the step, above the
          buttons' rule, and said aloud. */}
      <LiveRegion>{stepLine ? <Txt size={14} color={p.mu} lh={1.5} testID="next-step-step-line">{stepLine}</Txt> : null}</LiveRegion>

      {whyFirst ? <Txt size={14} color={p.mu} lh={1.5} lines={stacked ? 2 : 1} testID="next-step-why-line">{fill(t.todayWhyLead, { reasons: whyFirst })}</Txt> : null}

      {eveningNote ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: p.sf2, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12 }} testID="next-step-evening-note">
          <ReferenceIcon name="bulb" size={16} color={p.wm} />
          <Txt size={14} color={p.tx} lh={1.5} style={{ flex: 1 }}>{eveningNote}</Txt>
        </View>
      ) : null}

      {/* The estimated-importance tag, at every text size (it used to vanish
          from the larger sizes up). */}
      {item && !item.importanceIsStated ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }} testID="next-step-estimated">
          <Tag kind="estimated" label={t.nextStepEvidenceEstimated} />
        </View>
      ) : null}

      {editing ? (
        <View style={{ gap: 10 }}>
          <Txt size={13} color={p.mu}>{small ? t.todayStepRename : t.nextStepEditTitle}</Txt>
          <TextInput
            testID="next-step-edit-input"
            accessibilityLabel={small ? t.todayStepRename : t.nextStepEditTitle}
            value={draft}
            onChangeText={setDraft}
            multiline
            style={{ backgroundColor: p.sf2, borderRadius: 16, borderWidth: 1, borderColor: p.ln, paddingVertical: 12, paddingHorizontal: 16, fontSize: 15, minHeight: 56, color: p.tx, fontFamily: family(400, script), textAlign: rtl ? 'right' : 'left' }}
          />
          <Pill
            testID="next-step-edit-save"
            label={t.nextStepEditSave}
            disabled={busy || draft.trim().length === 0}
            onPress={() => onSend('edit', { editedTitle: draft.trim() })}
          />
        </View>
      ) : small && underWay ? (
        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 12 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <StepDone off={busy || flow.sending !== null} accent onPress={() => answerStep('done')} style={button('primary', busy || flow.sending !== null)} />
            {offers('defer') ? (
              <Btn testID="next-step-enough" label={t.todayStepEnough} disabled={busy} onPress={enough}
                style={{ ...button('secondary'), flexGrow: 1, flexBasis: 120 }}>
                <Txt size={15} weight={600} color={busy ? p.disTx : p.tx} align="center">{t.todayStepEnough}</Txt>
              </Btn>
            ) : null}
          </View>
          <StepLinks whole={offers('done')} onSmaller={() => answerStep('smaller')} onWhole={() => run('done')} />
        </View>
      ) : started ? (
        <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: p.acs, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12 }}>
            <ReferenceIcon name="play" size={16} color={p.acd} />
            <Txt size={14} weight={500} color={p.acd} lh={1.4} style={{ flex: 1 }} testID="next-step-started-note">{prepare ? (prepTarget ? t.nextStepPrepStartedNote : t.nextStepPrepStartedPlain) : t.nextStepStartedNote}</Txt>
          </View>
          {prepTarget ? (
            <Pill testID="next-step-prepare" label={t.xPrepare} kind="outline" size={15} pad={12} onPress={() => actions.openMeetingPrep(prepTarget)} />
          ) : null}
          {offers('done') ? (
            <Btn testID="next-step-done" label={ACTION_LABEL(strings).done} disabled={busy} onPress={() => run('done')} style={button('primary')}>
              <ReferenceIcon name="check" size={17} color={busy ? p.disTx : p.onAccent} />
              <Txt size={15} weight={600} color={busy ? p.disTx : p.onAccent} align="center">{ACTION_LABEL(strings).done}</Txt>
            </Btn>
          ) : null}
          {/* A started preparation is never a dead end (review of audit #2):
              «مش هلّق» and «مش هاي» stay, as the server offers them. */}
          {prepare && (offers('defer') || offers('dismiss')) ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {offers('defer') ? (
                <Btn testID="next-step-defer" label={ACTION_LABEL(strings).defer} disabled={busy} onPress={() => run('defer')}
                  style={{ ...button('tertiary'), flexGrow: 1, flexBasis: 120 }}>
                  <Txt size={14} weight={500} color={busy ? p.disTx : p.mu} align="center">{ACTION_LABEL(strings).defer}</Txt>
                </Btn>
              ) : null}
              {offers('dismiss') ? (
                <Btn testID="next-step-dismiss" label={ACTION_LABEL(strings).dismiss} disabled={busy} onPress={() => run('dismiss')}
                  style={{ ...button('tertiary'), flexGrow: 1, flexBasis: 120 }}>
                  <Txt size={14} weight={500} color={busy ? p.disTx : p.mu} align="center">{ACTION_LABEL(strings).dismiss}</Txt>
                </Btn>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 12 }}>
          {/* Two rows, never four buttons in one: at the owner's Redmi text
              size (1.17×) a single row squeezed «خلصتها» and «مش هلّق» until
              their labels broke letter by letter. The start action gets the
              full width; the answers share the row under it. */}
          {offers('accept') ? (
            <Btn testID="next-step-accept" label={ACTION_LABEL(strings).accept} disabled={busy} onPress={() => run('accept')}
              style={{ ...button('primary'), flexGrow: undefined, flexShrink: undefined, alignSelf: 'stretch' }}>
              <ReferenceIcon name="play" size={16} color={busy ? p.disTx : p.onAccent} />
              <Txt size={15} weight={600} color={busy ? p.disTx : p.onAccent} align="center" style={{ flexShrink: 1 }}>{ACTION_LABEL(strings).accept}</Txt>
            </Btn>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {small ? (
              <StepDone off={busy || flow.sending !== null} onPress={() => answerStep('done')} style={button('secondary', busy || flow.sending !== null)} />
            ) : offers('done') ? (
              <Btn testID="next-step-done" label={ACTION_LABEL(strings).done} disabled={busy} onPress={() => run('done')}
                style={{ ...button('secondary'), flexGrow: 1, flexBasis: 120 }}>
                <Txt size={15} weight={600} color={busy ? p.disTx : p.tx} align="center">{ACTION_LABEL(strings).done}</Txt>
              </Btn>
            ) : null}
            {offers('defer') ? (
              <Btn testID="next-step-defer" label={ACTION_LABEL(strings).defer} disabled={busy} onPress={() => run('defer')}
                style={{ ...button('tertiary'), flexGrow: 1, flexBasis: 120 }}>
                <Txt size={14} weight={500} color={busy ? p.disTx : p.mu} align="center">{ACTION_LABEL(strings).defer}</Txt>
              </Btn>
            ) : null}
            {folded.length > 0 ? (
              <Btn testID="next-step-more" accessibilityState={{ expanded: more }} label={t.nextStepMore} onPress={onMore}
                style={{ width: 48, minHeight: 48, borderRadius: 999, backgroundColor: p.sf2, borderWidth: 1, borderColor: p.ln, alignItems: 'center', justifyContent: 'center' }}>
                <Txt size={18} weight={600} color={p.tx} latin>{more ? '×' : '…'}</Txt>
              </Btn>
            ) : null}
          </View>
          {small ? <StepLinks whole={offers('done')} onSmaller={() => answerStep('smaller')} onWhole={() => run('done')} />
            : flow.asking ? <View testID="next-step-links-room" style={{ minHeight: stacked ? 96 : 60 }} /> : null}
          {/* Preparing has a planner of its own: «حضّرني» finds the time. */}
          {prepTarget ? (
            <Pill testID="next-step-prepare" label={t.xPrepare} kind="outline" size={15} pad={12} onPress={() => actions.openMeetingPrep(prepTarget)} />
          ) : null}
          {more ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} testID="next-step-more-actions">
              {folded.map((decision) => (
                <Pill key={decision} testID={`next-step-${decision}`} label={small && decision === 'edit' ? t.todayStepRename : ACTION_LABEL(strings)[decision]} kind="outline" size={14} pad={12} disabled={busy} onPress={() => run(decision)} />
              ))}
            </View>
          ) : null}
        </View>
      )}


      {/*
        «مش هلّق» asks when, in a sheet (Stitch: «إمتى نرجّعها؟»). Up to three
        choices, each showing the time it means (UC-2.9, #170), and only times
        before the item's own (`deferChoices`, V3-F11-04). Fewer than the
        details sheet's four: deferring a *suggestion* is a small "not right
        now", and offering to push it a week would turn one tap into a decision
        about the rest of the month.
      */}
      <BottomSheet visible={deferring} onClose={onCloseDefer} testID="next-step-defer-sheet">
        <SheetHeader title={t.nextStepDeferTitle} icon="clock" onClose={onCloseDefer} closeTestID="next-step-defer-close" />
        {/* Its own line (review of #874): the suggestion comes back, the item
            itself does not change — true with or without a time. The postpone
            sheet's line read as moving the item. */}
        <Txt size={14} color={p.mu} lh={1.5}>{t.nextStepDeferBody}</Txt>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {/* Only times before the item's own (V3-F11-04), worked out only
              while the sheet is open (review of #874). */}
          {(deferring ? deferChoices(new Date(), timezone, item ? drawnClockAt(item) : null) : []).map((preset) => {
            const until = new Date(postponeTo(preset, new Date(), timezone));
            return (
              <SheetChoice
                key={preset}
                testID={`next-step-defer-${preset}`}
                subTestID={`next-step-defer-when-${preset}`}
                label={DEFER_LABEL(strings)[preset]}
                sub={`${formatRelativeDay(until, { locale: lang, timeZone: timezone })} · ${ltr(formatTime(until, { locale: lang, timeZone: timezone }))}`}
                disabled={busy}
                onPress={() => onSend('defer', { deferUntil: until.toISOString() })}
              />
            );
          })}
        </View>
        <SheetFootnote text={t.suggestionNote} />
      </BottomSheet>

      {phrases.length > 0 ? (
        <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: p.ln, paddingTop: 5 }}>
          <Btn testID="next-step-why-toggle" label={t.nextStepWhy} onPress={onToggleWhy} accessibilityState={{ expanded: showWhy }}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 7 }}>
            <ReferenceIcon name="bulb" size={20} color={p.mu} />
            <Txt size={14} color={p.tx} style={{ flex: 1 }}>{t.nextStepWhy}</Txt>
            <View style={{ transform: [{ rotate: showWhy ? '180deg' : '0deg' }] }}><ReferenceIcon name="chevron-down" size={18} color={p.mu} /></View>
          </Btn>
          {showWhy ? (
            <View style={{ gap: 6, backgroundColor: p.bg, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12 }} testID="next-step-why">
              {phrases.map((phrase) => (
                <Txt key={phrase} size={13} color={p.mu}>{`· ${phrase}`}</Txt>
              ))}
              {/* The contract pins `sensitiveInferenceUsed` to false, so this
                  is a promise the app can keep rather than a status. */}
              <Txt size={12} color={p.mu} testID="next-step-no-sensitive">{t.nextStepNoSensitive}</Txt>
              <TextLink label={t.nextStepKnows} onPress={() => actions.go('knows')} testID="next-step-knows" size={13} />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* «في إشي مش مزبوط؟» (#173 step 4) is hidden by owner decision
          2026-12-08. `FeedbackFlagButton` is kept, with its tests, for when it
          comes back. */}

    </>
  );
}
