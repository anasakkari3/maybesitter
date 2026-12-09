import React, { useEffect, useState } from 'react';
import { Animated, Platform, Pressable, ScrollView, Switch, TextInput, View } from 'react-native';
import { AppDateTimePicker as DateTimePicker } from '../ui/AppDateTimePicker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../state/AppContext';
import { fill, ltr } from '../i18n/strings';
import { isolateAuto } from '../i18n/bidi';
import { useTimeZone } from '../i18n/timezone';
import { formatDate, formatRelativeDay, formatTime } from '../i18n/format';
import { useCommitment, useCommitmentAction, useDeleteCommitment, usePatchCommitment, useUid } from '../api/queries';
import { markErrorShown, userFacingMessage } from '../api/ui/userFacingMessage';
import { SlotRefusedError } from '../api/errors';
import { getPostponeSlots } from '../api/endpoints/m4b';
import type { PostponeSlot } from '../api/schemas/m4b';
import { useFreshM4bCapability, useM4bCapabilities } from '../features/m4b/capabilities';
import { LiveRegion } from '../ui/liveRegion';
import { useAnnounceOnIos } from '../ui/announce';
import { POSTPONE_PRESETS, isPostponable, postponePresetLabels, postponeTo, type PostponePreset } from '../features/commitments/postpone';
import { buildTimePatch } from '../features/commitments/timePatch';
import { useUndoableAction, whenLine } from '../features/commitments/useUndoableAction';
import { instantForLocalDateTime, localDateTimeFor } from '../features/capture/localInstant';
import type { CommitmentPatch } from '../api/endpoints/commitments';
import type { Strings } from '../i18n/strings';
import { family } from '../theme/fonts';
import { cardShadow } from '../theme/tokens';
import { Btn, Pill, Txt } from '../ui/primitives';
import { ActionRow } from '../ui/chrome';
import { ReferenceIcon } from '../ui/referenceIcons';
import { BottomSheet, SheetChoice, SheetGrabber, SheetHeader } from '../ui/bottomSheet';
import { useSheetMotion } from '../ui/motion';
import { AvoidKeyboard, useKeyboardInset } from '../ui/keyboard';
import type { Sheet } from '../state/types';
import { MeetingPrepSheet } from '../features/meetings/MeetingPrepSheet';

/*
 * The design's ClarifySheet and ReadingsSheet were here.
 *
 * Both drove `src/services/mockCapture.ts`: the clarify sheet set an hour on a
 * mock proposal, the readings sheet picked between two hard-coded Thursdays.
 * Neither ever reached the server, and both are now the parallel duplicate of
 * a real thing — UC-2.5 (#165) renders the server's own `clarification`
 * question, from its `questionKey` and options, against the live proposal.
 *
 * They are removed rather than left dormant: a second clarify UI is exactly
 * what a later change would wire up by mistake.
 */

/**
 * "Not now" — the four presets and "some other time" (UC-2.R3, #173; #337).
 *
 * This replaces the prototype's Rearrange sheet. Three of that sheet's four
 * choices — "Intensify: same content, shorter time", "Do less of it", "Move
 * the deadline" — operated on a duration and a scope the domain does not have,
 * and picking any of them only ever showed a toast. Postpone is the transition
 * `/api/mobile/commitments/[id]/actions` actually implements.
 *
 * Each preset shows the instant it resolves to, because "next week" is a
 * promise and 09:00 next Tuesday is the thing the user is actually agreeing to.
 *
 * ── The custom picker ────────────────────────────────────────────
 *
 * "Some other time" opens the same two pieces the edit sheet below runs on —
 * `@react-native-community/datetimepicker` and `localInstant.ts` — rather than
 * a second date UI. The wall-clock string is the state and the conversion to an
 * instant happens in the user's zone, so nothing here parses a local string in
 * whatever zone the host happens to be in. That is the same rule `postpone.ts`
 * states for the presets, and the arithmetic is not repeated: a preset is
 * `postponeTo`, a custom time is `instantForLocalDateTime`, and this sheet
 * computes neither itself.
 *
 * ── A past time is refused ───────────────────────────────────────
 *
 * The presets need no guard: each is `now` plus something, so none can resolve
 * into the past. The custom picker can, and `postponeCommitment` on the server
 * answers a past `postponedUntil` with a 400 before the state machine sees it.
 * `isPostponable` says the same thing here first — checked when the button is
 * pressed, because reading the clock in a render body is an impure call the
 * compiler rules refuse, and because pressing it is the moment the answer
 * matters. The refusal is visible and localised; nothing is sent.
 *
 * `minimumDate` is the other half of that: the wheel itself does not offer a
 * time that has gone, so the refusal is the belt to that pair of braces rather
 * than the only thing standing between the user and a 400. `postpone.ts` says
 * it plainly — a picker that lets somebody choose yesterday and then fails is a
 * worse version of a picker that does not.
 *
 * ── A failure is said out loud ───────────────────────────────────
 *
 * The presets cannot draw the server's past-time 400, so until this picker
 * existed a postpone had no realistic failure to render. It does now, and a
 * write that fails silently reads as a write that worked. The refusal slot
 * shows either — the client's own complaint first, then whatever the request
 * came back with, through `userFacingMessage`, which is the only copy table a
 * failure is allowed to use.
 */
function PostponeSheet() {
  const { s, t, actions } = useApp();
  return (
    <View style={{ gap: 14 }}>
      <SheetHeader title={t.postponeTitle} icon="clock" onClose={actions.closeSheet} />
      <PostponeChoices
        commitmentId={s.detailId}
        // The sheet closes, the details screen pops, and the line at the
        // bottom of the list says it moved (Round 2).
        // The sheet closes and the details screen pops at the press; the line
        // at the bottom says the new time and offers «استرجاع» (QA v3 V3-F11-02).
        onMoved={() => { actions.closeSheet(); actions.back(); }}
      />
    </View>
  );
}

/**
 * «مش هلّق» from Today (Stitch): the same choices, about a row or the card on
 * Today rather than the open details screen. Nothing to pop afterwards: the
 * sheet closes and the line at the bottom says it moved.
 */
export function PostponeSheetFor({ commitmentId, title, onClose, onMoved }: {
  commitmentId: string | null; title?: string | undefined; onClose: () => void;
  /** After the move landed, before the sheet closes (lane E3: the question's item is answered). */
  onMoved?: (() => void) | undefined;
}) {
  const { t } = useApp();
  return (
    <BottomSheet visible={commitmentId !== null} onClose={onClose} testID="postpone-sheet">
      <SheetHeader title={t.postponeTitle} icon="clock" onClose={onClose} closeTestID="postpone-sheet-close" />
      <PostponeChoices commitmentId={commitmentId} knownTitle={title} onMoved={() => { onMoved?.(); onClose(); }} />
    </BottomSheet>
  );
}

function PostponeChoices({ commitmentId, knownTitle, onMoved }: {
  commitmentId: string | null;
  /** The title the opener already shows (Today), so a refusal can name it at once (M4B-R4-004). */
  knownTitle?: string | undefined;
  onMoved: () => void;
}) {
  const { t, p, lang, scheme, actions } = useApp();
  const timezone = useTimeZone();
  const act = useCommitmentAction();
  // A preset or a custom time is held in the undo window like every other
  // change (QA v3 V3-F11-02); with no signal it is sent now and a failure is
  // said here, on the sheet.
  const run = useUndoableAction();
  const [sendError, setSendError] = useState<unknown>(null);
  const now = new Date();
  const smart = useSmartPostpone(commitmentId);
  const fetchedTitle = useCommitment(commitmentId).data?.title;
  const title = knownTitle ?? fetchedTitle ?? null;

  // `''` is "the custom picker is closed". The same representation the edit
  // sheet uses for "no time": a wall-clock `YYYY-MM-DDTHH:mm` in `timezone`.
  const [local, setLocal] = useState('');
  const [picking, setPicking] = useState<'date' | 'time' | null>(null);
  const [pastTime, setPastTime] = useState(false);
  const custom = local !== '';
  // Memoised on the two things it reads. It is the only zone conversion on this
  // screen, and while the picker is open the sheet re-renders on every turn of
  // the wheel.
  const instant = React.useMemo(
    () => (local === '' ? null : instantForLocalDateTime(local, timezone)),
    [local, timezone],
  );

  // Read when the picker opens rather than on every render: a `minimumDate`
  // whose milliseconds move each frame is a new native prop on every turn of
  // the wheel.
  const notBefore = React.useMemo(() => (picking === null ? null : new Date()), [picking]);

  // The client's own refusal wins: it is about the time still on the wheel,
  // while `act.error` is about a request that has already gone. Derived rather
  // than stored, so switching language re-reads both in the new one.
  const failure = act.error ?? sendError;
  const problem = pastTime ? t.editItemPast : failure ? userFacingMessage(failure, t) : null;

  const send = (until: string) => {
    if (!commitmentId) return;
    // The sheet says a failure itself (`problem` / `pickFailure`), marked at once.
    setSendError(null);
    run({ id: commitmentId, action: 'postpone', postponedUntil: until }, {
      before: onMoved,
      onOfflineError: (error) => { markErrorShown(error); setSendError(error); },
    });
  };

  // A picked free time (M4b R3.2): the only write, re-checked by the server.
  // A refusal redraws the fresh times under the reason, or the presets when
  // none came back; nothing moved.
  const pickSlot = (slot: PostponeSlot) => {
    if (!commitmentId) return;
    smart.clearProblem();
    act.mutate(
      { id: commitmentId, action: 'postpone', postponedUntil: slot.startsAt, slotToken: slot.slotToken },
      // Sent at once, not held: the server re-checks the free time at the tap
      // and a refusal redraws fresh times here. The line says the new time.
      { onSuccess: () => { onMoved(); actions.toast(fill(t.toastPostponedTo, { when: whenLine(slot.startsAt, lang, timezone) })); }, onError: (error) => { markErrorShown(error); if (error instanceof SlotRefusedError) smart.refused(error); } },
    );
  };
  const slotProblem = smart.problem === null ? null
    : smart.problem === 'slot_taken' ? t.zPostponeTaken
      : smart.problem === 'slot_unverified' ? t.zPostponeUnverified
        : title ? fill(t.zPostponeStale, { title: isolateAuto(title) }) : t.zPostponeTaken;
  // Any other failure of a picked time (network, timeout, server) is said too
  // (M4B-A-R2-016); a slot refusal's own line wins.
  const pickFailure = !custom && slotProblem === null && failure && !(failure instanceof SlotRefusedError) ? userFacingMessage(failure, t) : null;
  useAnnounceOnIos(slotProblem ?? pickFailure ?? (custom ? problem : null));

  const choose = (preset: PostponePreset) => {
    // No past-instant guard here, and none is needed: every preset is `now`
    // plus something, so none can resolve into the past.
    send(postponeTo(preset, new Date(), timezone));
  };

  const confirmCustom = () => {
    if (!instant) return;
    // The one branch the presets cannot reach: the user really can pick
    // yesterday. Judged against the clock at the press, not at the render.
    if (!isPostponable(instant.toISOString(), new Date())) {
      setPastTime(true);
      return;
    }
    setPastTime(false);
    send(instant.toISOString());
  };

  return (
    <View style={{ gap: 14 }}>
      <Txt size={14} color={p.mu} lh={1.5}>{smart.phase === 'slots' ? t.xPlanTimesTitle : t.postponeBody}</Txt>
      <LiveRegion>{slotProblem ? <Txt size={13} color={p.wm} testID="postpone-slot-problem">{slotProblem}</Txt>
        : pickFailure ? <Txt size={13} color={p.wm} testID="postpone-pick-failure">{pickFailure}</Txt> : null}</LiveRegion>
      {smart.phase === 'loading' ? (
        <Txt size={14} color={p.mu} testID="postpone-slots-loading">{t.zPostponeLoading}</Txt>
      ) : smart.phase === 'slots' ? (
        <View style={{ gap: 10 }}>
        {/* A reason that every slot shares tells them apart from nothing: say
            it once above them, and on each chip only when they differ (SIM-B4). */}
        {sameWhy(smart.slots) ? (
          <Txt size={13} color={p.mu} testID="m6-postpone-shared-reason">{whyWord(smart.slots[0]!.why, t)}</Txt>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {smart.slots.map((slot, index) => {
            const start = new Date(slot.startsAt);
            const day = formatRelativeDay(start, { locale: lang, timeZone: timezone, now });
            const time = formatTime(start, { locale: lang, timeZone: timezone });
            const why = whyWord(slot.why, t);
            const shared = sameWhy(smart.slots);
            return (
              <SheetChoice
                key={slot.slotToken}
                testID={`postpone-slot-${index}`}
                subTestID={`postpone-slot-why-${index}`}
                label={`${isolateAuto(day)} · ${ltr(time)}`}
                {...(shared ? {} : { sub: why })}
                a11yLabel={fill(t.zPostponeSlotA11y, { day, time, why })}
                disabled={act.isPending}
                onPress={() => pickSlot(slot)}
              />
            );
          })}
        </View>
        </View>
      ) : (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {POSTPONE_PRESETS.map(preset => {
          const until = new Date(postponeTo(preset, now, timezone));
          return (
            <SheetChoice
              key={preset}
              testID={`postpone-${preset}`}
              subTestID={`postpone-when-${preset}`}
              label={PRESET_LABEL(t)[preset]}
              sub={`${formatRelativeDay(until, { locale: lang, timeZone: timezone, now })} · ${ltr(formatTime(until, { locale: lang, timeZone: timezone }))}`}
              disabled={act.isPending}
              onPress={() => choose(preset)}
            />
          );
        })}
      </View>
      )}

      {custom ? (
        <View style={{ gap: 10 }}>
          <Txt size={13} color={p.mu}>{t.postponeCustomWhen}</Txt>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn
              testID="postpone-pick-date"
              label={instant ? `${t.editItemDate}: ${formatDate(instant, 'short', { locale: lang, timeZone: timezone })}` : t.editItemDate}
              onPress={() => setPicking('date')}
              style={{ flex: 1, backgroundColor: p.sf2, borderRadius: 16, paddingVertical: 12, alignItems: 'center', minHeight: 48, justifyContent: 'center', borderWidth: 1, borderColor: p.ln }}
            >
              <Txt size={14} testID="postpone-custom-date">{instant ? formatDate(instant, 'short', { locale: lang, timeZone: timezone }) : t.editItemDate}</Txt>
            </Btn>
            <Btn
              testID="postpone-pick-time"
              label={instant ? `${t.editItemTime}: ${formatTime(instant, { locale: lang, timeZone: timezone })}` : t.editItemTime}
              onPress={() => setPicking('time')}
              style={{ flex: 1, backgroundColor: p.sf2, borderRadius: 16, paddingVertical: 12, alignItems: 'center', minHeight: 48, justifyContent: 'center', borderWidth: 1, borderColor: p.ln }}
            >
              {/* `latin` and `ltr()`: a time in a tight box, kept left-to-right
                  inside an Arabic or Hebrew line. Latin digits come from
                  `intlLocale` (`ar-u-nu-latn`), not from anything decided here. */}
              <Txt size={14} latin testID="postpone-custom-time">{instant ? ltr(formatTime(instant, { locale: lang, timeZone: timezone })) : t.editItemTime}</Txt>
            </Btn>
          </View>

          {/* `notBefore` is set with `picking` and narrowed with it, so the
              picker never takes a `minimumDate` of `undefined`. */}
          {picking && notBefore ? (
            <DateTimePicker
              testID="postpone-picker"
              value={instant ?? new Date()}
              mode={picking}
              // Always 24-hour, because `formatTime` is always 24-hour: it sets
              // `hourCycle: 'h23'` unconditionally, in all three languages, so
              // the button beside this wheel reads "18:00" whatever the locale
              // would have preferred. A wheel that asked the locale disagreed
              // with that button in `ar` and `en`, which are the two locales
              // `Intl` answers `h12` for — and Arabic is the default.
              is24Hour
              // Without it the native picker draws its own light chrome inside
              // a dark sheet, which is unreadable. `scheme` is what the rest of
              // the app is painted from, so it is what this follows.
              themeVariant={scheme}
              locale={lang}
              positiveButton={{ label: t.ok, textColor: p.ac }}
              negativeButton={{ label: t.cancel, textColor: p.mu }}
              // The wheel does not offer a time that has gone.
              minimumDate={notBefore}
              display={Platform.OS === 'ios' || picking === 'time' ? 'spinner' : 'default'}
              onChange={(event, picked) => {
                setPicking(Platform.OS === 'ios' ? picking : null);
                // Android hands a dismiss the value the picker opened with, so
                // a truthy `picked` is not an answer. Clearing the complaint on
                // a cancel would drop it while the time it named is still set.
                if (event.type === 'dismissed' || !picked) return;
                setLocal(localDateTimeFor(picked, timezone));
                // Their answer to the complaint; judged again on confirm.
                setPastTime(false);
              }}
            />
          ) : null}

          {/* In a live region and announced: the sheet is modal to VoiceOver,
              so no toast outside it would be heard (A3 review). */}
          <LiveRegion>{problem ? <Txt size={13} color={p.wm} testID="postpone-problem">{problem}</Txt> : null}</LiveRegion>

          <Pill
            testID="postpone-custom-confirm"
            label={t.postponeCustomConfirm}
            onPress={confirmCustom}
            disabled={act.isPending || instant === null}
          />
        </View>
      ) : (
        <Btn
          testID="postpone-custom"
          label={t.postponeCustom}
          disabled={act.isPending}
          // An hour from now is the offer, not a default that gets sent: the
          // same starting point the edit sheet gives an item that never had a
          // time, and the same instant `oneHour` would have resolved to.
          onPress={() => {
            setLocal(localDateTimeFor(new Date(Date.now() + 3600_000), timezone));
            setPastTime(false);
          }}
          style={{ borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf2, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 16, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
        >
          <Txt size={15} weight={600} color={act.isPending ? p.disTx : p.tx}>{t.postponeCustom}</Txt>
          <ReferenceIcon name="calendar" size={18} color={act.isPending ? p.disTx : p.mu} />
        </Btn>
      )}
    </View>
  );
}

/**
 * Where the postpone sheet's choices come from (M4b R3.3).
 *
 * Today's four presets unless smart postpone is on: the latest successful
 * probe says so, and this opening's own fresh probe (bounded 1.5 s) says so
 * too — only then a loading line and the server's free times. Anything short of a complete answer
 * with at least one time — off, an error, an incomplete schedule — is the
 * presets, unchanged.
 */
type SmartPhase = 'presets' | 'loading' | 'slots';

function useSmartPostpone(commitmentId: string | null) {
  // Read with the sheet so the probe stays live; the decision is the fresh one.
  useM4bCapabilities();
  const fresh = useFreshM4bCapability();
  const uid = useUid();
  // Today's presets until this opening's own fresh probe says yes (M4B-A-002):
  // a cached `true` alone never changes the sheet.
  const [phase, setPhase] = useState<SmartPhase>('presets');
  const [slots, setSlots] = useState<PostponeSlot[]>([]);
  const [problem, setProblem] = useState<SlotRefusedError['reason'] | null>(null);
  // A new opening starts over, decided during render rather than in an
  // effect, so the first frame of the new sheet is already the right one.
  const [openedFor, setOpenedFor] = useState(commitmentId);
  if (openedFor !== commitmentId) {
    setOpenedFor(commitmentId);
    setSlots([]);
    setProblem(null);
    setPhase('presets');
  }

  // Every opening asks afresh (M4B-A-R2-013), whatever the cache says: a sheet
  // opened while the first probe was still out must not stay on presets for good.
  useEffect(() => {
    if (commitmentId === null) return undefined;
    let live = true;
    void (async () => {
      const on = await fresh('smartPostpone');
      if (!live || !on) return;
      setPhase('loading');
      try {
        const answer = await getPostponeSlots(commitmentId, { asUid: uid });
        if (!live) return;
        if (answer.complete && answer.slots.length > 0) {
          setSlots(answer.slots);
          setPhase('slots');
        } else {
          setPhase('presets');
        }
      } catch {
        if (live) setPhase('presets');
      }
    })();
    return () => { live = false; };
    // Once per opening: a later probe refetch must not reset a sheet in use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitmentId]);

  return {
    phase,
    slots,
    problem,
    clearProblem: () => setProblem(null),
    refused: (error: SlotRefusedError) => {
      setProblem(error.reason);
      // Fresh times only from a complete answer (M4B-A-R2-015); otherwise the
      // presets, under the reason.
      if (error.complete && error.slots.length > 0) {
        setSlots(error.slots);
        setPhase('slots');
      } else {
        setSlots([]);
        setPhase('presets');
      }
    },
  };
}

const PRESET_LABEL = postponePresetLabels;

/**
 * Editing what a commitment is (UC-2.R3, #173).
 *
 * Title, importance, and when. The time half runs on the same two pieces the
 * capture review sheet runs on — `@react-native-community/datetimepicker` and
 * `localInstant.ts` — rather than a second date UI: the pickers work in the
 * device's zone and the conversion to an instant happens once, at save, so
 * nothing here ever parses a wall-clock string in whatever zone the host
 * happens to be in.
 *
 * ── Three answers about the time, not two ────────────────────────
 *
 * Untouched, moved, and removed. `buildTimePatch` is the one place that turns
 * them into fields: `undefined` sends nothing, an instant sends `dueDate` (or
 * `reminderTime` for an item that only ever had a reminder), and `null` sends
 * both as null. This sheet decides *which* of the three happened and nothing
 * else — duplicating the field rules here is how the two would drift.
 *
 * ── A past time is refused ───────────────────────────────────────
 *
 * The same rule, the same copy and the same moment as the capture edit sheet:
 * checked when Save is pressed, because `Date.now()` in a render body is an
 * impure call the compiler rules refuse — and because pressing Save is the
 * moment the answer matters. A reminder in the past is one that will never
 * fire, which is exactly why `applyEdits.ts` refuses it on the capture path.
 *
 * It judges a time the user *picked*, never one that was already there. This
 * product has no "overdue": an item whose hour has gone is still active, and a
 * sheet that refused to save it would mean a typo in yesterday's title could
 * never be fixed.
 *
 * The server enforces it too, since #352: `PATCH /api/mobile/commitments/:id`
 * answers 400 `dueDate must not be in the past` for a past `dueDate` or
 * `reminderTime`, through the same rule `applyEdits.ts` uses
 * (`lib/services/commitments/timeRules.ts`). The check here is not the
 * protection, then — it is the message, shown at the moment of the tap instead
 * of after a round trip.
 *
 * The two are not the same comparison, and deliberately so. `timeRules` uses
 * `<`, so an instant of exactly `now` is allowed; the `<=` below refuses it.
 * The difference is one millisecond, in the direction where the client is the
 * stricter of the two, which is the only direction that is safe: everything
 * this sheet lets through, the boundary also accepts. The reverse would be a
 * save that fails with a generic error after the round trip. Do not "fix" this
 * by loosening the client to `<` — a time the user picked at this exact
 * millisecond is already gone by the time the request lands.
 *
 * Only changed fields are sent. `usePatchCommitment` makes the write
 * conditional on the validator it remembered, so an edit from a screen another
 * device has already moved past is refused rather than silently winning.
 */
function EditSheet() {
  const { s, t, p, ar, lang, scheme, actions } = useApp();
  const timezone = useTimeZone();
  const query = useCommitment(s.detailId);
  const patch = usePatchCommitment();
  const commitment = query.data;
  const shownAt = commitment?.timeSpec.dueAt ?? commitment?.timeSpec.remindAt ?? null;
  const originalLocal = shownAt ? localDateTimeFor(new Date(shownAt), timezone) : '';

  const [title, setTitle] = useState(commitment?.title ?? '');
  const [level, setLevel] = useState<PriorityLevel>(commitment?.priority.level ?? 'normal');
  const [local, setLocal] = useState(originalLocal);
  // What the form was last filled from (NA2.1). When the server's version
  // moves under the open sheet — a refused stale save adopts the newer one, or
  // the item arrives after the sheet mounted — a field the person has not
  // touched follows it, and one they changed keeps their words. Without this
  // the untouched old title read as a "change" and a second Save sent it back
  // over the other device's edit.
  const server = commitment
    ? { id: commitment.id, title: commitment.title, level: commitment.priority.level, local: originalLocal }
    : null;
  const [base, setBase] = useState(server);
  if (server && (base === null || base.id !== server.id || base.title !== server.title || base.level !== server.level || base.local !== server.local)) {
    const fresh = base === null || base.id !== server.id;
    setBase(server);
    if (fresh || title === base.title) setTitle(server.title);
    if (fresh || level === base.level) setLevel(server.level);
    if (fresh || local === base.local) setLocal(server.local);
  }
  const [picking, setPicking] = useState<'date' | 'time' | null>(null);
  const [pastTime, setPastTime] = useState(false);

  const trimmed = title.trim();
  const hasTime = local !== '';
  const instant = hasTime ? instantForLocalDateTime(local, timezone) : null;
  const titleChanged = commitment !== undefined && trimmed !== commitment.title && trimmed.length > 0;
  const levelChanged = commitment !== undefined && level !== commitment.priority.level;
  const timeChanged = local !== originalLocal;

  // `useCallback` rather than a plain closure, and above the `commitment`
  // guard rather than below it: reading the clock has to happen in an event,
  // and a hook cannot sit after an early return.
  const save = React.useCallback(() => {
    if (!commitment || trimmed.length === 0) return;
    // Only a time the user just *chose*. An item whose hour has already gone is
    // ordinary here — there is no "overdue" in this product — and judging its
    // untouched time would mean a typo in the title could never be fixed again.
    if (timeChanged && instant !== null && instant.getTime() <= Date.now()) {
      setPastTime(true);
      return;
    }
    setPastTime(false);

    // `undefined` when the time was not touched, `null` when it was cleared.
    const edited = !timeChanged ? undefined : instant === null ? null : instant.toISOString();
    const body: CommitmentPatch = {
      ...buildTimePatch({ dueAt: commitment.timeSpec.dueAt, remindAt: commitment.timeSpec.remindAt }, edited),
    };
    if (trimmed !== commitment.title) body.title = trimmed;
    if (level !== commitment.priority.level) body.priority = level;
    if (Object.keys(body).length === 0) return;
    // Marked as said at once (the line below says it), so the failure bridge
    // never races this sheet's render (A3 review).
    patch.mutate({ id: commitment.id, patch: body }, { onSuccess: actions.closeSheet, onError: markErrorShown });
  }, [actions, commitment, instant, level, patch, timeChanged, trimmed]);

  const saveFailedLine = patch.error && !patch.isPending ? userFacingMessage(patch.error, t) : null;
  useAnnounceOnIos(saveFailedLine);
  if (!commitment) return null;

  const changed = titleChanged || levelChanged || timeChanged;
  const saveFailed = saveFailedLine;
  const problem = trimmed.length === 0 ? t.editItemEmpty : pastTime ? t.editItemPast : null;

  return (
    <View style={{ gap: 14 }}>
      <SheetHeader title={t.editSheetTitle} icon="pencil" tone="neutral" onClose={actions.closeSheet} />

      <Txt size={13} color={p.mu}>{t.editFieldTitle}</Txt>
      <TextInput
        testID="edit-title"
        accessibilityLabel={t.editFieldTitle}
        value={title}
        onChangeText={setTitle}
        multiline
        style={{ backgroundColor: p.sf2, borderRadius: 16, borderWidth: 1, borderColor: p.ln, paddingVertical: 12, paddingHorizontal: 16, fontSize: 15, minHeight: 56, color: p.tx, fontFamily: family(400, ar), textAlign: ar ? 'right' : 'left' }}
      />

      <Txt size={13} color={p.mu}>{t.editFieldPriority}</Txt>
      {/* One track, three answers: the chosen one lifts out of it (Round 2). */}
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 4, backgroundColor: p.sf2, borderRadius: 999, padding: 4 }}>
        {LEVELS.map(option => (
          <Btn
            key={option}
            testID={`edit-priority-${option}`}
            label={LEVEL_LABEL(t)[option]}
            accessibilityRole="radio"
            accessibilityState={{ checked: option === level }}
            onPress={() => setLevel(option)}
            style={[{ flex: 1, backgroundColor: option === level ? p.sf : 'transparent', borderRadius: 999, paddingVertical: 10, alignItems: 'center', minHeight: 44, justifyContent: 'center' }, option === level ? cardShadow(p) : null]}
          >
            <Txt size={14} weight={option === level ? 600 : 400} color={option === level ? p.tx : p.mu}>{LEVEL_LABEL(t)[option]}</Txt>
          </Btn>
        ))}
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Txt size={13} color={p.mu}>{t.editItemWhen}</Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Txt size={13}>{t.editItemNoTime}</Txt>
          <Switch
            testID="edit-no-time"
            accessibilityRole="switch"
            accessibilityLabel={t.editItemNoTime}
            value={!hasTime}
            onValueChange={(off) => {
              // Turning it back on offers the time the item had, or an hour
              // from now for an item that never had one.
              setLocal(off ? '' : (originalLocal || localDateTimeFor(new Date(Date.now() + 3600_000), timezone)));
              setPastTime(false);
            }}
          />
        </View>
      </View>

      {hasTime ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn
            testID="edit-pick-date"
            label={instant ? `${t.editItemDate}: ${formatDate(instant, 'short', { locale: lang, timeZone: timezone })}` : t.editItemDate}
            onPress={() => setPicking('date')}
            style={{ flex: 1, backgroundColor: p.sf2, borderRadius: 18, paddingVertical: 12, alignItems: 'center', minHeight: 48, justifyContent: 'center' }}
          >
            <Txt size={14}>{instant ? formatDate(instant, 'short', { locale: lang, timeZone: timezone }) : t.editItemDate}</Txt>
          </Btn>
          <Btn
            testID="edit-pick-time"
            label={instant ? `${t.editItemTime}: ${formatTime(instant, { locale: lang, timeZone: timezone })}` : t.editItemTime}
            onPress={() => setPicking('time')}
            style={{ flex: 1, backgroundColor: p.sf2, borderRadius: 18, paddingVertical: 12, alignItems: 'center', minHeight: 48, justifyContent: 'center' }}
          >
            <Txt size={14} latin>{instant ? ltr(formatTime(instant, { locale: lang, timeZone: timezone })) : t.editItemTime}</Txt>
          </Btn>
        </View>
      ) : null}

      {picking ? (
        <DateTimePicker
          testID="edit-picker"
          value={instant ?? new Date()}
          mode={picking}
          // Always 24-hour, for the reason the postpone sheet above gives:
          // `formatTime` sets `hourCycle: 'h23'` unconditionally, so the button
          // beside this wheel reads "18:00" in every language.
          is24Hour
          // The native picker's own chrome is light unless told otherwise, and
          // unreadable inside a dark sheet.
          themeVariant={scheme}
          locale={lang}
          positiveButton={{ label: t.ok, textColor: p.ac }}
          negativeButton={{ label: t.cancel, textColor: p.mu }}
          // No `minimumDate` here, deliberately. This sheet edits an item that
          // may already have a time in the past, and the date it opens on would
          // then be below its own minimum. The past is refused on Save, where
          // the sheet can tell a time the user picked from one that was there.
          display={Platform.OS === 'ios' || picking === 'time' ? 'spinner' : 'default'}
          onChange={(event, picked) => {
            setPicking(Platform.OS === 'ios' ? picking : null);
            // A dismiss on Android carries the value the picker opened with.
            if (event.type === 'dismissed' || !picked) return;
            setLocal(localDateTimeFor(picked, timezone));
            // Their answer to the complaint; judged again on Save.
            setPastTime(false);
          }}
        />
      ) : null}

      {problem ? <Txt size={13} color={p.wm} testID="edit-problem">{problem}</Txt> : null}
      {/* A save that did not go through is said, and the sheet keeps what
          was typed (A3 review): offline it fails at once and is never sent later. */}
      <LiveRegion>{saveFailed ? <Txt size={13} color={p.wm} testID="edit-error">{saveFailed}</Txt> : null}</LiveRegion>

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pill testID="edit-close" label={t.editItemCancel} onPress={actions.closeSheet} kind="soft" size={15} weight={500} pad={12} style={{ flex: 1 }} />
        <Pill testID="edit-save" label={t.editItemSave} onPress={save} disabled={!changed || trimmed.length === 0 || patch.isPending} size={15} pad={12} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

type PriorityLevel = 'low' | 'normal' | 'high';
const LEVELS: readonly PriorityLevel[] = ['high', 'normal', 'low'];
const LEVEL_LABEL = (t: Strings): Record<PriorityLevel, string> => ({
  high: t.todayGroupMust,
  normal: t.todayGroupShould,
  low: t.todayGroupNice,
});

/**
 * The two destructive answers, each asked before it happens.
 *
 * Dropping on purpose and deleting are deliberately not the same button and
 * not the same sentence: one keeps the commitment in the user's history and
 * the other does not, and that difference is the whole reason «إلغاء عن قصد»
 * exists in this product. Round 2 asked both in a centred dialog; the Stitch
 * redesign asks them in a sheet over the details screen, each with its own
 * icon (an archive box for a drop, a bin for a deletion) and its own warm
 * confirmation. Deleting names the commitment so the irreversible action is
 * unambiguous.
 *
 * The details screen pops and the line at the bottom of the list says what
 * happened. A drop offers «استرجاع» like «تمّت» (QA v3 V3-F12-01): it is held
 * for the toast's five seconds, and reopened on the server if it was already
 * sent. A deletion has no undelete, so its line says only what happened.
 */
function ConfirmSheet({ intent }: { intent: 'drop' | 'delete' }) {
  const { s, t, p, actions } = useApp();
  const query = useCommitment(s.detailId);
  const remove = useDeleteCommitment();
  // A drop is held in the undo window like «تمّت» (QA v3 V3-F12-01).
  const run = useUndoableAction();
  const [dropError, setDropError] = useState<unknown>(null);
  const id = query.data?.id;
  const pending = remove.isPending;
  // Said, and the dialog stays (A3 review): offline the press fails at once.
  const failure = intent === 'drop' ? dropError : remove.error;
  const failed = failure && !pending ? userFacingMessage(failure, t) : null;
  useAnnounceOnIos(failed);

  const after = (message: string) => { actions.closeSheet(); actions.back(); actions.toast(message); };
  const confirm = () => {
    if (!id) return;
    if (intent === 'drop') {
      setDropError(null);
      run({ id, action: 'cancel' }, {
        before: () => { actions.closeSheet(); actions.back(); },
        onOfflineError: (error) => { markErrorShown(error); setDropError(error); },
      });
    }
    else remove.mutate(id, { onSuccess: () => after(t.toastDeleted), onError: markErrorShown });
  };

  // Declared as literal test ids, so the Maestro guard can see what a flow
  // may select on.
  const confirmId = intent === 'drop' ? { testID: 'confirm-drop' } : { testID: 'confirm-delete' };
  const keepId = { testID: 'confirm-keep' };
  return (
    <View style={{ gap: 14 }} testID={`confirm-${intent}-dialog`}>
      <SheetHeader
        title={intent === 'drop' ? t.confirmDropTitle : t.confirmDeleteTitle}
        icon={intent === 'drop' ? 'archive' : 'trash'}
        tone="attention"
        onClose={actions.closeSheet}
      />
      <Txt role="supporting" color={p.mu} lh={1.5}>{intent === 'drop' ? t.confirmDropBody : t.confirmDeleteBody}</Txt>
      {intent === 'delete' && query.data?.title ? <Txt role="card" color={p.tx}>{query.data.title}</Txt> : null}
      <LiveRegion>{failed ? <Txt size={13} color={p.wm} testID="confirm-error">{failed}</Txt> : null}</LiveRegion>
      <ActionRow>
        <Pill testID={keepId.testID} label={t.confirmKeep} onPress={actions.closeSheet} kind="outline" size={15} pad={12} />
        <Pill testID={confirmId.testID} label={intent === 'drop' ? t.dropIt : t.detailsDelete} onPress={confirm} disabled={pending} kind="warmSolid" size={15} pad={12} />
      </ActionRow>
    </View>
  );
}

/**
 * The bottom sheet: a scrim, and a panel pinned to the bottom of the window.
 *
 * ── The keyboard (UAT round 2, N2) ─────────────────────────────
 *
 * The host is an `AvoidKeyboard`, so the panel sits on the keyboard instead of
 * behind it. Before, only the panel's ScrollView knew about the keyboard
 * (`automaticallyAdjustKeyboardInsets`), and that adds scrollable room *inside*
 * a viewport the keyboard already covered: with the meeting-prep notes focused,
 * the question, the notes box and «اقترح خطوة» were all under the keyboard and
 * only «إغلاق» showed (shot 156). That inset is gone too — iOS computes it once,
 * from the frame before the lift, and it would leave a keyboard-high blank tail.
 *
 * The panel shrinks (`flexShrink: 1`) to the room left above the keyboard and
 * its body scrolls; a sheet whose primary action must stay in sight while
 * someone types (meeting prep) pins that action below its own scroller.
 */
export function SheetHost() {
  const { s, t, p, actions } = useApp();
  const m = useSheetMotion();
  if (!s.sheet) return null;
  return (
    <AvoidKeyboard testID="sheet-host" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30, justifyContent: 'flex-end' }}>
      <Animated.View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: p.scrim }, m.scrim]}>
        <Pressable style={{ flex: 1 }} onPress={actions.closeSheet} accessibilityLabel={t.close} />
      </Animated.View>
      <SheetPanel sheet={s.sheet} panelMotion={m.panel} />
    </AvoidKeyboard>
  );
}

/**
 * The panel, inside the host's `AvoidKeyboard` so it can read the lift
 * (FY3 review I2, m5). With the keyboard up:
 *
 * - no `maxHeight: '88%'`. A percentage resolves against the room left above
 *   the keyboard, so on an iPhone SE with the banner (~253pt) it gave away
 *   ~30pt the notes needed; `flexShrink` alone keeps the panel on screen.
 * - no home-indicator clearance under the scroller: the keyboard covers it.
 */
function SheetPanel({ sheet, panelMotion }: { sheet: Exclude<Sheet, null>; panelMotion: ReturnType<typeof useSheetMotion>['panel'] }) {
  const { t, p, actions } = useApp();
  const insets = useSafeAreaInsets();
  const keyboardUp = useKeyboardInset() > 0;
  return (
    <Animated.View
      testID="sheet-panel"
      accessibilityViewIsModal
      style={[
        { ...(keyboardUp ? {} : { maxHeight: '88%' as const }), flexShrink: 1, backgroundColor: p.sf, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderTopWidth: 1, borderColor: p.ln, paddingTop: 12, shadowColor: '#000000', shadowOpacity: 0.3, shadowRadius: 24, shadowOffset: { width: 0, height: -8 }, elevation: 16 },
        panelMotion,
      ]}
    >
      <SheetGrabber />
      {/* Every other sheet carries its own header with the close in it; the
          meeting-prep sheet is its own frame and keeps this one. */}
      {sheet === 'meetingPrep' ? (
        <View style={{ paddingHorizontal: 20, alignItems: 'flex-end' }}>
          <Btn label={t.close} onPress={actions.closeSheet} testID="sheet-close" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}><Txt role="action">{t.close}</Txt></Btn>
        </View>
      ) : null}
      {sheet === 'meetingPrep' ? (
        // Its own scroller and a pinned footer: the submit stays above the keyboard.
        <MeetingPrepSheet />
      ) : (
        <ScrollView testID="sheet-scroll" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: keyboardUp ? 12 : insets.bottom + 24 }}>
          {sheet === 'postpone' && <PostponeSheet />}
          {sheet === 'edit' && <EditSheet />}
          {sheet === 'confirmDrop' && <ConfirmSheet intent="drop" />}
          {sheet === 'confirmDelete' && <ConfirmSheet intent="delete" />}
        </ScrollView>
      )}
    </Animated.View>
  );
}

function whyWord(why: string, t: ReturnType<typeof useApp>['t']): string {
  return why === 'soonest' ? t.zWhySoonest : why === 'light_day' ? t.zWhyLightDay : t.zWhyUsual;
}

/** Every slot for the same reason — one slot included (M6A-INSPECT-003). */
function sameWhy(slots: readonly { why: string }[]): boolean {
  return slots.length > 0 && slots.every(slot => slot.why === slots[0]!.why);
}
