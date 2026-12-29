import React from 'react';
import { DEFAULT_CADENCE_DRAFT, HabitCadencePicker, cadenceOf, describeCadence, draftOf, perWeekOf, type CadenceDraft } from './HabitCadencePicker';
import { AccessibilityInfo, TextInput, View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { useAuth } from '../../auth/AuthProvider';
import {
  useCreateHabit,
  useDecideHabitOccurrence,
  useUndoHabitOccurrence,
  useDeleteHabit,
  useHabits,
  useHabitsToday,
  usePlan,
  usePlanAction,
  useSetHabitCadence,
  useSetHabitStatus,
} from '../../api/queries';
import { ConflictError, PlanProposalRefusedError } from '../../api/errors';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import { calendarReadEnabled, calendarWriteEnabled } from '../../config/env';
import { sourcesSubKey, useSourcesAvailability } from '../settings/sourcesAvailability';
import { LANGUAGE_ENDONYM } from '../../i18n/language';
import { isolate, isolateAuto } from '../../i18n/bidi';
import { dayKey, formatClockRange, formatNumber, formatTimeRange } from '../../i18n/format';
import { useTimeZone } from '../../i18n/timezone';
import { BrandMark } from '../../ui/brand';
import { Pill, Txt } from '../../ui/primitives';
import { LiveRegion } from '../../ui/liveRegion';
import { useAnnounceOnIos } from '../../ui/announce';
import { focusForAccessibility } from '../../ui/accessibilityFocus';
import { fill } from '../../i18n/strings';
import type { Habit, HabitOccurrence, HabitWeek } from '../../api/schemas/habits';
import { Dialog } from '../../ui/dialog';
import { ProductActions, ProductPage, ProductSection, ProductRow } from '../../ui/product';
import { capabilities as cap, shareCapability } from './capabilities';
import { ChatEntryButton, ChatEntryPlaceholder } from '../capture/ChatEntryButton';
import { useCaptureKinds } from '../capture/useCaptureKinds';
import { ShareGuideSheet, type ShareGuideKind } from './ShareGuideSheet';
import { useGoogleStatus } from '../google/useGoogle';
import { useM5aCapabilities } from '../m5a/capabilities';
import { useGmailMonitorOn } from '../m5a/emailScan';
import { placeRemindersSupported } from '../places/placeSupport';

export function MyMaybeSitterScreen() {
  const { t, actions, lang } = useApp();
  const { user } = useAuth();
  // No subtitle: its one line (`xMyBody`) is this page's row on Settings,
  // where it says what is in here; repeated under the title it said nothing.
  return <ProductPage id="my" title={t.xMy}>
    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 12 }}><BrandMark size={76} /></View>
    <ProductSection title={t.accountTitle} icon="person">
      <ProductRow title={t.xName} body={user?.displayName ? isolateAuto(user.displayName) : t.xNotSet} icon="person" />
      <ProductRow title={t.accountTitle} body={user?.email ? isolate(user.email) : t.authSignedInPrivateApple} icon="shield" onPress={() => actions.go('account')} />
      <ProductRow title={t.settingsLangAppearance} body={LANGUAGE_ENDONYM[lang]} icon="spark" onPress={() => actions.go('langAppearance')} />
    </ProductSection>
    <ProductSection title={t.settingsGroupReminders} icon="watch">
      <ProductRow title={t.notifTitle} body={t.settingsRemindersSub} icon="watch" onPress={() => actions.go('notificationsSettings')} />
      <ProductRow title={t.settingsRoutine} body={t.settingsRoutineSub} icon="calendar" onPress={() => actions.go('routineSettings')} />
      <ProductRow title={t.xPersonalization} icon="person" onPress={() => actions.go('personalization')} />
    </ProductSection>
  </ProductPage>;
}

export function IntegrationsScreen() {
  const { t, actions } = useApp();
  const [guide, setGuide] = React.useState<ShareGuideKind | null>(null);
  // A build with phone-calendar access switched off has no row for it, and a
  // build without the share target has no WhatsApp row: absent, never
  // «قريبًا» (UAT 2026-09-27, #17).
  const deviceCalendar = calendarReadEnabled() || calendarWriteEnabled();
  const share = shareCapability();
  const google = useGoogleStatus().data;
  // The scan behind the Gmail row reads every tab under M5a, Primary otherwise.
  const emailM5 = useM5aCapabilities()?.emailSources === true;
  const monitorOn = useGmailMonitorOn(emailM5) === true;
  // One Google page holds all three rows and their real state (CL6a). Here a
  // row says only what is true of its feature: the owner has not set Google
  // up yet, it needs reconnecting, or it is connected.
  const googleLine = (feature: 'calendar' | 'gmail' | 'drive', fallback?: string) => {
    if (google?.status === 'not_configured') return t.googleNotConfigured;
    if (google?.status === 'needs_reauth' && google.features[feature]) return t.googleReconnectBody;
    if (google?.status === 'connected' && google.features[feature]) return t.googleConnected;
    return fallback;
  };
  const openGoogle = () => actions.go('googleIntegration');
  const sources = useSourcesAvailability();
  return <ProductPage id="integrations" title={t.xIntegrations} subtitle={t.xIntegrationsBody}
    overlay={guide ? <ShareGuideSheet kind={guide} onClose={() => setGuide(null)} /> : null}>
    {deviceCalendar ? <ProductRow id="integration-device" title={t.xDeviceCalendar} body={t.xDeviceBody} icon="calendar" status="AVAILABLE" onPress={() => actions.go('calendarSettings')} /> : null}
    {share ? <ProductRow id="integration-whatsapp" title="WhatsApp" body={t.xWhatsappBody} icon="link" status={share} onPress={() => setGuide('whatsapp')} /> : null}
    <ProductRow id="integration-google" title="Google Calendar" body={googleLine('calendar', t.googleCalendarBody)} icon="calendar" onPress={openGoogle} />
    <ProductRow title={t.xHealth} icon="habit" onPress={() => actions.go('readinessSettings')} />
    {sources.any ? <ProductRow id="integration-sources" title={t.settingsSources} body={t[sourcesSubKey(sources)]} icon="link" onPress={() => actions.go('sources')} /> : null}
    <ProductRow id="integration-gmail" title="Gmail" body={googleLine('gmail', !emailM5 ? t.googleGmailBody : monitorOn ? t.googleGmailBodyAllMailMonitoring : t.googleGmailBodyAllMail)} icon="file" onPress={openGoogle} />
    <ProductRow id="integration-drive" title="Google Drive" body={googleLine('drive', t.googleDriveBody)} icon="file" onPress={openGoogle} />
    {placeRemindersSupported() ? <ProductRow id="integration-location" title={t.xLocation} body={t.placesRowSub} icon="goal" status={cap.location} onPress={() => actions.go('places')} /> : null}
  </ProductPage>;
}

export { GoogleIntegrationScreen } from '../google/GoogleIntegrationScreen';

export function ActionModesScreen() {
  const { t, actions } = useApp();
  const zone = useTimeZone();
  return <ProductPage id="modes" title={t.xModes} subtitle={t.xModesBody}>
    <ProductRow id="mode-quick" title={t.xQuick} body={t.xQuickBody} icon="spark" onPress={() => actions.go('capture')} />
    <ProductRow id="mode-plan" title={t.xPlanner} body={t.xPlannerBody} icon="calendar" onPress={() => actions.openPlan(dayKey(new Date(), zone))} />
    <ProductRow id="mode-weekly" title={t.xWeekly} body={t.xWeeklyBody} icon="goal" onPress={() => actions.go('weekPlan')} />
  </ProductPage>;
}

export function AddToMaybeSitterScreen() {
  const { t, actions } = useApp();
  const zone = useTimeZone();
  const [guide, setGuide] = React.useState<ShareGuideKind | null>(null);
  const share = shareCapability();
  return <ProductPage id="add" title={t.xAdd} subtitle={t.xAddBody}
    overlay={guide ? <ShareGuideSheet kind={guide} onClose={() => setGuide(null)} /> : null}>
    {share ? <ProductSection title={t.xShareGuide} body={t.xShareGuideBody} icon="link">
      <ProductRow id="add-whatsapp" title="WhatsApp" icon="link" status={share} onPress={() => setGuide('whatsapp')} />
      <ProductRow id="add-pdf" title={t.xFiles} icon="file" status={share} onPress={() => setGuide('files')} />
      <ProductRow id="add-photos" title={t.xPhotos} icon="photo" status={share} onPress={() => setGuide('files')} />
    </ProductSection> : null}
    <ProductRow id="add-capture" title={t.xQuick} body={t.xQuickBody} icon="check" onPress={() => actions.go('capture')} />
    <ProductRow title={t.xPlanner} icon="calendar" onPress={() => actions.openPlan(dayKey(new Date(), zone))} />
    <ProductRow title={t.notifTitle} icon="watch" onPress={() => actions.go('notificationsSettings')} />
    <ProductRow title={t.memoryScreenTitle} icon="person" onPress={() => actions.go('knows')} />
  </ProductPage>;
}

export { GoalExecutionScreen } from '../goals/GoalExecutionScreen';

/**
 * The sentence a proposal's `reason` is shown as — never the code itself.
 *
 * `reason` is the server's internal policy vocabulary (`REPLAN_POLICY_REASONS`),
 * shipped as a bare string. These are the four the policy can attach to a
 * `propose_for_review` decision; anything else, including a reason added on the
 * server later, reads as the generic sentence rather than as
 * `churn_exceeded_threshold` in the middle of an Arabic screen. The schema keeps
 * `reason` a plain string on purpose, so a new server value is not a parse
 * failure that blanks the whole plan.
 */
const PATCH_REASON_KEYS = {
  user_requires_confirmation: 'xPatchWhyConfirm',
  contains_removals: 'xPatchWhyRemovals',
  contains_additions: 'xPatchWhyAdditions',
  churn_exceeded_threshold: 'xPatchWhyChurn',
} as const;

export function patchReasonKey(reason: string): (typeof PATCH_REASON_KEYS)[keyof typeof PATCH_REASON_KEYS] | 'xPatchWhyOther' {
  return Object.prototype.hasOwnProperty.call(PATCH_REASON_KEYS, reason)
    ? PATCH_REASON_KEYS[reason as keyof typeof PATCH_REASON_KEYS]
    : 'xPatchWhyOther';
}

export function PatchReviewScreen() {
  const { t, p, lang, actions } = useApp();
  const zone = useTimeZone();
  const date = dayKey(new Date(), zone);
  const query = usePlan(date);
  const action = usePlanAction(date);
  const proposal = query.data?.proposal ?? null;
  // The offer on screen was not the one the server held (#611): the day moved
  // on, a newer offer replaced it, or nothing is pending any more. That is
  // not the person's mistake, so it gets its own sentence rather than the
  // generic "check it and try again", and it sits above the plan rather than
  // beside the buttons: the plan query is re-read (`usePlanAction`), and when
  // nothing is pending the offer and its buttons are no longer drawn at all.
  const refused = action.error instanceof PlanProposalRefusedError ? action.error : null;
  // An offer refused as stale can come back unchanged from the re-read: the
  // server leaves it on the table until the next replan tick replaces it, so
  // for a few minutes the same id is still pending. Accepting it again could
  // only be refused again, so that one offer's Accept is held; declining it
  // is still honest and still allowed.
  const [staleOfferId, setStaleOfferId] = React.useState<string | null>(null);
  // What the person just decided, said once the offer is gone (CA4.6): the
  // answer carries `proposal: null`, and «ما في اقتراح» read like a failure.
  const [decided, setDecided] = React.useState<'accept_proposal' | 'reject_proposal' | null>(null);
  const decide = (decision: 'accept_proposal' | 'reject_proposal') => {
    setDecided(null);
    // The offer being answered is named, so an accept cannot install a newer
    // offer the person has not seen.
    const proposalId = proposal?.proposalId;
    action.mutate(proposalId ? { action: decision, proposalId } : { action: decision }, {
      onSuccess: () => {
        setDecided(decision);
        AccessibilityInfo.announceForAccessibility(decision === 'accept_proposal' ? t.xPatchApplied : t.xPatchKeptPlan);
      },
      onError: error => {
        if (!(error instanceof PlanProposalRefusedError)) return;
        if (error.reason === 'stale_proposal' && proposalId) setStaleOfferId(proposalId);
        // Said aloud as well as shown: the sentence appears away from the
        // button that was pressed, where a screen reader's focus is not.
        AccessibilityInfo.announceForAccessibility(userFacingMessage(error, t));
      },
    });
  };
  // Until the re-read lands, the offer on screen is the one just refused;
  // pressing it again could only be refused again.
  const busy = action.isPending || (refused !== null && query.isFetching === true);
  const range = (interval: { startsAt: string; endsAt: string } | null) => interval
    ? formatTimeRange(new Date(interval.startsAt), new Date(interval.endsAt), { locale: lang, timeZone: query.data?.timezone ?? zone })
    : t.xNotSet;
  // A protection the patch overrides is not something that "stays protected",
  // so it is never listed under that heading. It gets its own section, said in
  // words, above the buttons: consenting blind to an override is the one
  // outcome the `protections` field exists to prevent (#523, #588). A block the
  // patch leaves unplaced is the strongest override, and says so rather than
  // showing an empty time.
  const overridden = proposal?.protections.filter(protection => protection.overridden) ?? [];
  const kept = proposal?.protections.filter(protection => !protection.overridden) ?? [];
  const protectionRow = (protection: NonNullable<typeof proposal>['protections'][number]) => <ProductRow
    key={protection.blockId}
    id={`patch-protection-${protection.blockId}`}
    title={protection.title ? isolateAuto(protection.title) : protection.itemId}
    body={protection.overridden
      // What the user would give up, next to what they would get: the time
      // they protected, then the proposed one.
      ? `${t.xProtectedTime}: ${range(protection.preferredInterval)} · ${t.xAfter}: ${protection.proposedInterval ? range(protection.proposedInterval) : t.xUnplaced}`
      : protection.proposedInterval ? range(protection.proposedInterval) : t.xUnplaced}
    icon="shield"
  />;
  return <ProductPage id="patch" title={t.xPatch} subtitle={t.xPatchBody}>
    <QueryBoundary isPending={query.isPending} error={query.error} onRetry={() => void query.refetch()}>
      {refused ? <Txt role="supporting" color={p.wm} testID="patch-refused">{userFacingMessage(refused, t)}</Txt> : null}
      {proposal ? <>
        <ProductSection title={t.xChanged} body={t[patchReasonKey(proposal.reason)]} icon="calendar" status="AVAILABLE">
          {proposal.changes.filter(change => change.kind !== 'unchanged').map(change => <ProductRow
            key={`${change.kind}-${change.itemId}`}
            title={change.title ? isolateAuto(change.title) : change.itemId}
            body={`${t.xBefore}: ${range(change.from)} · ${t.xAfter}: ${change.kind === 'removed' && change.to === null ? t.xUnplaced : range(change.to)}`}
            icon="calendar"
          />)}
        </ProductSection>
        {overridden.length > 0 ? <View testID="patch-overridden">
          <ProductSection title={t.xOverridden} body={t.xOverriddenBody} icon="shield">
            {overridden.map(protectionRow)}
          </ProductSection>
        </View> : null}
        {kept.length > 0 || overridden.length === 0 ? <View testID="patch-kept">
          <ProductSection title={t.xProtected} icon="shield">
            {kept.length === 0 ? <Txt role="supporting" color={p.mu}>{t.xNoResults}</Txt> : kept.map(protectionRow)}
          </ProductSection>
        </View> : null}
        {action.error && !refused ? <Txt role="supporting" color={p.wm}>{userFacingMessage(action.error, t)}</Txt> : null}
        <Pill testID="patch-accept" label={t.xAcceptChanges} disabled={busy || proposal.proposalId === staleOfferId} onPress={() => decide('accept_proposal')} />
        <Pill testID="patch-reject" label={t.xKeepPlan} kind="outline" disabled={busy} onPress={() => decide('reject_proposal')} />
      </> : decided ? <View testID="patch-applied">
        <ProductSection title={decided === 'accept_proposal' ? t.xPatchApplied : t.xPatchKeptPlan} icon="check" />
      </View> : <ProductSection title={t.xNoPatch} icon="calendar" />}
    </QueryBoundary>
    <Pill testID="patch-open-plan" label={t.xPlanner} kind="soft" onPress={() => actions.openPlan(dayKey(new Date(), zone))} />
  </ProductPage>;
}

/**
 * Today's occurrence of one habit, decided here (CA5.4): «تمّت» or «مش اليوم».
 * Both answers have the same weight. Once the server holds a decision the row
 * says it in words and offers no second one — pressing the other answer is a
 * 409 by design. «تراجع» (V3-F23-02) is the explicit way back: it reopens the
 * day, which can then take either answer.
 */
function HabitTodayRow({ habit, occurrence, anyDay }: { habit: Habit; occurrence: HabitOccurrence; anyDay: boolean }) {
  const { t, tr, p } = useApp();
  const decide = useDecideHabitOccurrence();
  const undo = useUndoHabitOccurrence();
  const [madeUp, setMadeUp] = React.useState(false);
  // «تراجع» succeeded: the decided line and its button are gone, so the
  // region says the day is open and the focus moves to «تمّت» (review of #868).
  const [reopened, setReopened] = React.useState(false);
  // An answer went through (#881 review): its buttons are gone, so the
  // decided line is said and the focus moves to «تراجع», which took their place.
  const [justDecided, setJustDecided] = React.useState(false);
  const doneButton = React.useRef<View>(null);
  const undoButton = React.useRef<View>(null);
  const open = occurrence.state === 'pending' || occurrence.state === 'scheduled';
  const busy = decide.isPending || undo.isPending;
  const title = isolateAuto(habit.title);
  const decided = occurrence.state === 'completed' ? t.xHabitTodayDone
    : occurrence.state === 'skipped' || occurrence.state === 'recovered' ? t.xHabitTodaySkipped : null;
  const saidDecided = justDecided ? decided : null;
  // iOS has no live regions: VoiceOver is told the same line.
  useAnnounceOnIos(reopened && open ? t.xHabitTodayReopened : saidDecided);
  React.useEffect(() => {
    if (reopened && open) focusForAccessibility(doneButton.current);
  }, [reopened, open]);
  React.useEffect(() => {
    if (saidDecided) focusForAccessibility(undoButton.current);
  }, [saidDecided]);
  const press = (outcome: 'completed' | 'skipped') => {
    setReopened(false);
    setJustDecided(false);
    decide.mutate(
      { habitId: habit.habitId, occurrenceId: occurrence.occurrenceId, outcome },
      { onSuccess: answer => { setMadeUp(answer.recovery?.recovered === true); setJustDecided(true); }, onError: markErrorShown },
    );
  };
  const takeBack = () => undo.mutate(
    { habitId: habit.habitId, occurrenceId: occurrence.occurrenceId },
    { onSuccess: () => { setMadeUp(false); setJustDecided(false); decide.reset(); setReopened(true); }, onError: markErrorShown },
  );
  // A 409 here is the one way undo is refused: the make-up day was decided.
  let undoMessage: string | null = null;
  if (undo.error instanceof ConflictError) {
    markErrorShown(undo.error);
    undoMessage = t.xHabitUndoMadeUpDecided;
  } else if (undo.error) {
    undoMessage = userFacingMessage(undo.error, t);
  }
  return <View testID={`habit-today-${habit.habitId}`} style={{ gap: 8 }}>
    <ProductRow title={t.today} body={tr('xMinutes', { count: occurrence.durationMinutes })} icon="check" />
    {open ? <ProductActions>
      <Pill testID={`habit-today-done-${habit.habitId}`} nativeRef={doneButton} label={t.done} accessibilityLabel={fill(t.xHabitTodayMarkDoneA11y, { title })} disabled={busy} onPress={() => press('completed')} />
      {/* «مش اليوم» means nothing on a day the habit never asked for. */}
      {anyDay ? null : <Pill testID={`habit-today-skip-${habit.habitId}`} label={t.planDismiss} accessibilityLabel={fill(t.xHabitTodaySkipA11y, { title })} kind="outline" disabled={busy} onPress={() => press('skipped')} />}
    </ProductActions> : null}
    {open && anyDay ? <Txt testID={`habit-today-anyday-${habit.habitId}`} role="supporting" color={p.mu}>{t.xHabitTodayAnyDay}</Txt> : null}
    <LiveRegion testID={`habit-today-live-${habit.habitId}`}>
      {decided ? <Txt testID={`habit-today-state-${habit.habitId}`} role="supporting" color={occurrence.state === 'completed' ? p.success : p.mu}>{decided}</Txt> : null}
      {decided && madeUp ? <Txt role="supporting" color={p.mu}>{t.xHabitTodayMadeUp}</Txt> : null}
      {decide.error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(decide.error, t)}</Txt> : null}
      {open && reopened ? <Txt testID={`habit-today-reopened-${habit.habitId}`} role="supporting" color={p.mu}>{t.xHabitTodayReopened}</Txt> : null}
      {undoMessage ? <Txt role="supporting" color={p.wm}>{undoMessage}</Txt> : null}
    </LiveRegion>
    {decided ? <ProductActions>
      <Pill testID={`habit-today-undo-${habit.habitId}`} nativeRef={undoButton} label={t.undo} accessibilityLabel={fill(t.xHabitTodayUndoA11y, { title })} kind="outline" disabled={busy}
        onPress={takeBack} />
    </ProductActions> : null}
  </View>;
}

/**
 * A weekly-count habit's week: «1 من 3 هالأسبوع», or «خلّصت عدّك لهالأسبوع»
 * once met. Inside a live region that stays mounted while the card is, so the
 * count changing after a «تمّت» is announced (LiveRegion's own rule: mount the
 * region once, change only what it says).
 */
function HabitWeekLine({ week, habitId }: { week: HabitWeek | undefined; habitId: string }) {
  const { t, p, lang } = useApp();
  const shown = week !== undefined && week.target > 0;
  const done = shown && week.completed >= week.target;
  return <LiveRegion testID={`habit-week-live-${habitId}`}>
    {shown ? <Txt testID={`habit-week-${habitId}`} role="supporting" color={done ? p.success : p.mu}>
      {done ? t.xHabitWeekDone : fill(t.xHabitWeekCount, {
        completed: formatNumber(week.completed, { locale: lang }),
        target: formatNumber(week.target, { locale: lang }),
      })}
    </Txt> : null}
  </LiveRegion>;
}

export function HabitDetailScreen() {
  const { t, tr, p, rtl, lang, actions } = useApp();
  const query = useHabits();
  const create = useCreateHabit();
  const kinds = useCaptureKinds();
  // M3b (D2): with the chat offering habits, a habit is added by talking —
  // «ضيف عادة» opens it, and it explains the rhythm before anything is saved.
  // The list and each habit's controls stay. While the probe is out, neither
  // create path is drawn; any other answer keeps the form.
  const chatHabits = !kinds.pending && kinds.entries.includes('habit');
  const status = useSetHabitStatus();
  const remove = useDeleteHabit();
  const editDays = useSetHabitCadence();
  const today = useHabitsToday();
  const [deleting, setDeleting] = React.useState<string | null>(null);
  // One habit's days open for editing at a time (QA v3, V3-F23-10).
  const [editing, setEditing] = React.useState<{ habitId: string; draft: CadenceDraft } | null>(null);
  // The card action taken last: its error is the one said (PR 902 review).
  const [lastAction, setLastAction] = React.useState<'status' | 'remove' | 'days' | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [title, setTitle] = React.useState('');
  const [cadence, setCadence] = React.useState<CadenceDraft>(DEFAULT_CADENCE_DRAFT);
  const [duration, setDuration] = React.useState(30);
  const [flexibility, setFlexibility] = React.useState<'flexible'|'protected_flexible'>('flexible');
  const [recovery, setRecovery] = React.useState<'skip'|'retry_same_day'|'recover_within_period'>('skip');
  // The hub («أشيائي») counts habits that are not archived; the page lists the
  // same ones (CA5.9). An archived habit has no action left here.
  const items = (query.data ?? []).filter(habit => habit.status !== 'archived');
  // A failed pause, delete or days edit is said under the habit it was for
  // (CA5.8), and only the action taken last: an older failure of another
  // action no longer hides it (PR 902 review).
  const failure = lastAction === 'status' && status.error ? { habitId: status.variables?.id ?? null, error: status.error }
    : lastAction === 'remove' && remove.error ? { habitId: remove.variables ?? null, error: remove.error }
    : lastAction === 'days' && editDays.error ? { habitId: editDays.variables?.id ?? null, error: editDays.error }
    : null;
  const saveDays = () => {
    if (editing === null) return;
    setLastAction('days');
    editDays.mutate({ id: editing.habitId, cadence: cadenceOf(editing.draft) }, { onSuccess: () => setEditing(null) });
  };
  const perWeek = perWeekOf(cadence);
  const save = () => create.mutate({
    title: title.trim(),
    cadence: cadenceOf(cadence),
    durationMinutes: duration,
    preferredWindows: [],
    minimumOccurrences: perWeek,
    maximumOccurrences: recovery === 'recover_within_period' ? Math.min(7, perWeek + 1) : perWeek,
    flexibility,
    recoveryPolicy: recovery,
    source: 'user_created',
    confirmation: { confirmedByUserAt: new Date().toISOString(), sourceRef: null, acceptedSuggestedValues: true },
  }, { onSuccess: () => { setAdding(false); setTitle(''); setCadence(DEFAULT_CADENCE_DRAFT); } });
  return <ProductPage id="habit" title={t.thingsHabits} subtitle={t.xHabitBody} overlay={deleting ? <Dialog
    title={t.confirmDeleteTitle}
    body={t.xDeleteHabitBody}
    confirmLabel={t.memoryDelete}
    cancelLabel={t.confirmKeep}
    onCancel={() => setDeleting(null)}
    onConfirm={() => { setLastAction('remove'); remove.mutate(deleting); setDeleting(null); }}
  /> : null}>
    {/* Above the list, as on the goals and thoughts pages: below a few habits it left the screen (M3b design review). */}
    {!kinds.pending && chatHabits ? <ChatEntryButton entry="habit" testID="habits-add" /> : null}
    {/* Today's occurrences load with the list, so no card is drawn without its
        today row and then grows one. A failed today read does not hold the
        list: the cards show, without a today row. */}
    <QueryBoundary isPending={query.isPending || today.isPending} error={query.error} onRetry={() => void query.refetch()}>
      {items.length === 0 ? (chatHabits
        ? <ProductSection title={t.xHabitsEmptyTitle} body={t.xHabitsEmptyBody} icon="habit" />
        : <ProductSection title={t.thingsHabits} body={t.xNoOccurrences} icon="habit" />) : null}
      {items.map(habit => <ProductSection key={habit.habitId} title={isolateAuto(habit.title)} icon="habit" status={habit.status === 'active' ? 'LIVE' : 'BLOCKED'}>
        <ProductRow title={t.xCadence} body={describeCadence(habit.cadence, t, lang)} icon="calendar" />
        <ProductRow title={t.xDuration} body={tr('xMinutes', { count: habit.durationMinutes })} icon="watch" />
        <ProductRow title={t.xWindows} body={habit.preferredWindows.length > 0 ? habit.preferredWindows.map(window => formatClockRange(window.start, window.end)).join(' · ') : t.xNotSet} icon="watch" />
        <ProductRow title={t.xFlexibility} body={habit.flexibility === 'protected_flexible' ? t.xProtectedFlexible : t.xFlexible} icon="shield" />
        <ProductRow title={t.xRecovery} body={habit.recoveryPolicy === 'retry_same_day' ? t.xRetrySameDay : habit.recoveryPolicy === 'recover_within_period' ? t.xRecoverThisWeek : t.xLetItGo} icon="check" />
        {(today.data?.occurrences ?? []).filter(occurrence => occurrence.habitId === habit.habitId).map(occurrence =>
          <HabitTodayRow key={occurrence.occurrenceId} habit={habit} occurrence={occurrence} anyDay={(today.data?.anyDay ?? []).includes(occurrence.occurrenceId)} />)}
        <HabitWeekLine week={today.data?.weeks?.find(week => week.habitId === habit.habitId)} habitId={habit.habitId} />
        {failure !== null && failure.habitId === habit.habitId ? <Txt testID={`habit-error-${habit.habitId}`} role="supporting" color={p.wm}>{userFacingMessage(failure.error, t)}</Txt> : null}
        {editing?.habitId === habit.habitId ? <>
          <HabitCadencePicker value={editing.draft} onChange={draft => setEditing({ habitId: habit.habitId, draft })} testIDPrefix={`habit-edit-${habit.habitId}`} />
          <ProductActions>
            <Pill testID={`habit-edit-days-save-${habit.habitId}`} label={t.editSave} disabled={editDays.isPending} onPress={saveDays} />
            <Pill label={t.cancel} kind="outline" disabled={editDays.isPending} onPress={() => { setEditing(null); editDays.reset(); }} />
          </ProductActions>
        </> : null}
        <ProductActions>
          <Pill testID={`habit-toggle-${habit.habitId}`} label={habit.status === 'paused' ? t.xResume : t.xPause} kind="outline" disabled={status.isPending || habit.status === 'archived'} onPress={() => { setLastAction('status'); status.mutate({ id: habit.habitId, status: habit.status === 'paused' ? 'active' : 'paused' }); }} />
          {editing?.habitId === habit.habitId ? null : <Pill testID={`habit-edit-days-${habit.habitId}`} label={t.xEditHabitDays} kind="outline" disabled={habit.status === 'archived'} onPress={() => { editDays.reset(); setEditing({ habitId: habit.habitId, draft: draftOf(habit.cadence) }); }} />}
          <Pill testID={`habit-delete-${habit.habitId}`} label={t.memoryDelete} kind="outline" disabled={remove.isPending} onPress={() => setDeleting(habit.habitId)} />
        </ProductActions>
      </ProductSection>)}
    </QueryBoundary>
    {adding ? <ProductSection title={t.xCreateHabit} body={t.xHabitConfirmationBody} icon="habit">
      <TextInput testID="habit-title-input" accessibilityLabel={t.xHabitTitle} value={title} onChangeText={setTitle} maxLength={120}
        placeholder={t.xHabitTitlePlaceholder} placeholderTextColor={p.mu}
        style={{ minHeight: 52, borderRadius: 16, borderWidth: 1, borderColor: p.lnStrong, backgroundColor: p.bg, color: p.tx, fontSize: 17, paddingHorizontal: 14, textAlign: rtl ? 'right' : 'left' }} />
      <Txt role="label">{t.xCadence}</Txt>
      <HabitCadencePicker value={cadence} onChange={setCadence} testIDPrefix="habit" />
      <Txt role="label">{t.xDuration}</Txt>
      <ProductActions>{[15, 30, 45, 60].map(value => <Pill key={value} label={tr('xMinutes', { count: value })} kind={duration === value ? 'accent' : 'outline'} onPress={() => setDuration(value)} />)}</ProductActions>
      <Txt role="label">{t.xFlexibility}</Txt>
      <ProductActions><Pill label={t.xFlexible} kind={flexibility === 'flexible' ? 'accent' : 'outline'} onPress={() => setFlexibility('flexible')} /><Pill label={t.xProtectedFlexible} kind={flexibility === 'protected_flexible' ? 'accent' : 'outline'} onPress={() => setFlexibility('protected_flexible')} /></ProductActions>
      <Txt role="label">{t.xRecovery}</Txt>
      <ProductActions><Pill label={t.xLetItGo} kind={recovery === 'skip' ? 'accent' : 'outline'} onPress={() => setRecovery('skip')} /><Pill label={t.xRetrySameDay} kind={recovery === 'retry_same_day' ? 'accent' : 'outline'} onPress={() => setRecovery('retry_same_day')} /><Pill label={t.xRecoverThisWeek} kind={recovery === 'recover_within_period' ? 'accent' : 'outline'} onPress={() => setRecovery('recover_within_period')} /></ProductActions>
      {create.error ? <Txt role="supporting" color={p.wm}>{userFacingMessage(create.error, t)}</Txt> : null}
      <ProductActions><Pill testID="habit-create-confirm" label={t.xCreateHabit} disabled={!title.trim() || create.isPending} onPress={save} /><Pill label={t.cancel} kind="outline" disabled={create.isPending} onPress={() => setAdding(false)} /></ProductActions>
    </ProductSection> : kinds.pending ? <ChatEntryPlaceholder testID="habits-add-pending" />
      : chatHabits ? null
      : <Pill testID="habit-create" label={t.xCreateHabit} onPress={() => setAdding(true)} />}
    <Pill label={t.settingsRoutine} kind="outline" onPress={() => actions.go('routineSettings')} />
  </ProductPage>;
}
