import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, ScrollView, TextInput, View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { isolateAuto } from '../../i18n/bidi';
import { formatDate } from '../../i18n/format';
import { useTimeZone } from '../../i18n/timezone';
import { Btn, Card, Txt } from '../../ui/primitives';
import { Screen, ScreenScroll } from '../../ui/screen';
import { QueryBoundary } from '../../api/ui/QueryBoundary';
import { NotFoundError } from '../../api/errors';
import { markErrorShown, userFacingMessage } from '../../api/ui/userFacingMessage';
import {
  useCreateMemory,
  useDeleteAllMemory,
  useDeleteMemory,
  useMemory,
  useMemoryPurging,
  useMemorySuggestion,
  usePatchMemory,
} from '../../api/queries';
import type { MemoryAdaptive, MemoryItem, MemorySuggestion } from '../../api/schemas/profile';
import { memoryHoldsErasable } from './memoryErasable';
import { SettingsHeader } from '../settings/SettingsChrome';
import { useMemoryTranslationOn } from '../m6/capabilities';
import { MemoryTranslationPanel, TranslateAction, translationTargetOf, type TranslationTarget } from '../m6/MemoryTranslation';
import { EmptyState } from '../../ui/chrome';
import { memorySentence } from './memoryDisplay';
import { KeptMemoryEdit } from './KeptMemoryEdit';
import { GoalDeleteSheet } from '../goals/goalDelete';
import {
  ADAPTIVE_CLASS_STRING,
  CONFIDENCE_STRING,
  GROUP_STRING,
  MEMORY_GROUP_ORDER,
  sourceLabelText,
  confidenceBand,
  durationText,
  evidenceLines,
  fill,
  groupOf,
  type MemoryGroup,
  suggestionEvidenceText,
} from './memoryProvenance';

/**
 * Everything MaybeSitter remembers, where each piece came from, and the way
 * out of it (UC-3.16, #202).
 *
 * `MemorySection` on Settings → Trust → Knows is the short version and stays
 * what it was: the list and the four controls. This is the long one, and the
 * difference is not length — it is that every row here can be asked *why*, and
 * answers with dates and a count rather than with an adjective.
 *
 * ── "Why?" answers from the record, or says it cannot ────────────
 *
 * The lines come from `evidenceLines`, which is built only from fields the
 * server actually sends. Where there is nothing behind a fact but the user
 * having typed it, the panel says so — «ما في إشي انراقب لطلع منه هاد» — rather
 * than filling the space. The one thing a transparency screen must never do is
 * imply more evidence than exists, and an empty "Why?" would read as the app
 * declining to answer.
 *
 * ── The undo window is a courtesy, not a promise ─────────────────
 *
 * Delete removes the row immediately and holds the request for five seconds.
 * Leaving the screen inside that window **commits** the delete rather than
 * cancelling it: the user pressed Delete, saw it go, and a deletion that
 * silently did not happen because they navigated away is the worse failure of
 * the two. `flush` is that commit, and it runs on unmount.
 *
 * The row is hidden locally rather than by rewriting the query cache. The cache
 * is what the server said; while the delete has not been sent, the server still
 * has the record, and a cache edited to disagree would be a lie that survives a
 * remount.
 *
 * ── Suggestions are not memory until kept ────────────────────────
 *
 * The "Noticed, not saved" card lists what the server computed on this read
 * from what the user finished (UC-3.16, #202). Nothing in it is stored: Keep
 * asks the server to store its own sentence, in the app's language, and "Not
 * right" asks it not to offer that claim again. The share behind a suggestion
 * is never printed — the counts it came from are, which are facts about what
 * happened rather than a score.
 *
 * ── Bidi isolation is not cosmetic ───────────────────────────────
 *
 * Every rendered fact goes through `isolate` for the reason `MemorySection`
 * gives: a quiet-hours range in Latin digits inside an Arabic sentence renders
 * backwards without it. Dates in the "Why?" panel are `latin` for the same
 * reason `Txt latin` exists.
 */

/** How long a deleted row can be brought back. */
export const UNDO_WINDOW_MS = 5_000;

/** The screen's own scroller, for scrolling the focused row into view. */
type ScrollHandle = ScrollView;

export function MemoryScreen({ onBack, focusId = null }: {
  onBack: () => void;
  /** M5b-2a: the row «صحّحها» opened this on, highlighted with its edit field open (R2). */
  focusId?: string | null;
}) {
  const { t, tr, p, rtl, lang, actions } = useApp();
  const timeZone = useTimeZone();

  // Opened on a row: that row is checked against a list read since this mount.
  const memory = useMemory({ fresh: focusId !== null });
  const patch = usePatchMemory();
  const create = useCreateMemory();
  const remove = useDeleteMemory();
  const removeAll = useDeleteAllMemory();
  const decide = useMemorySuggestion();

  const [editing, setEditing] = useState<string | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  // M6a-2: the row whose translation panel is open; unknown or off offers none.
  const translationOn = useMemoryTranslationOn() === true;
  const [translating, setTranslating] = useState<string | null>(null);
  const [undoable, setUndoable] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  // CA8.2: an edit that failed, held until its row is known to be there or
  // gone; and the words of one whose row went, kept for the person to save again.
  const [keptEdit, setKeptEdit] = useState<{ id: string; content: string; kind: MemoryItem['kind'] } | null>(null);
  const [kept, setKept] = useState<{ content: string; kind: MemoryItem['kind'] } | null>(null);

  // Held in a ref, not in state: the pending delete has to survive the unmount
  // that state cannot, and nothing renders from it.
  const scheduled = useRef<{ id: string; timer: ReturnType<typeof setTimeout>; toast: number; keepHabits: boolean } | null>(null);
  const actionsRef = useRef(actions);
  useEffect(() => { actionsRef.current = actions; });
  // Synced in an effect rather than assigned during render: `flush` runs from a
  // timer and from unmount, long after the render that created it, and a ref
  // written while rendering is the pattern React's own lint rule forbids.
  const removeRef = useRef(remove);
  useEffect(() => { removeRef.current = remove; });

  /**
   * Rows whose delete has been sent and not refused. The undo window hid the
   * row by `undoable`; when the window closed that went, and the cached row
   * came back until the DELETE and the re-read landed (de7fcb84 audit
   * CXA8.3). A refused delete shows its row again.
   */
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  const send = useCallback((id: string, keepHabits = false) => {
    setSending(current => new Set(current).add(id));
    // Each delete answers for its own row: `mutate`'s own onError runs only
    // for the latest call, so an earlier refused delete kept its row hidden.
    removeRef.current.mutateAsync(keepHabits ? { id, keepHabits } : id).catch((error: unknown) => {
      markErrorShown(error);
      setSending(current => { const next = new Set(current); next.delete(id); return next; });
    });
  }, []);

  const flush = useCallback(() => {
    const job = scheduled.current;
    if (!job) return;
    clearTimeout(job.timer);
    scheduled.current = null;
    // Sent now: its «استرجاع» has nothing left to take back.
    actionsRef.current.dismissToast(job.toast);
    send(job.id, job.keepHabits);
  }, [send]);

  useEffect(() => flush, [flush]);

  // Leaving sends a held delete *before* the screen changes (M5B2A-R4-003):
  // the unmount cleanup alone runs after the screen underneath has already
  // committed a frame, with the basis the delete is about to hide.
  const leave = useCallback(() => {
    flush();
    onBack();
  }, [flush, onBack]);

  // Android's hardware and gesture Back leave the same way (M5B2A-R5-001).
  // Registered after Root's, so it is asked first.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leave(); return true; });
    return () => sub.remove();
  }, [leave]);

  const undo = useCallback(() => {
    const job = scheduled.current;
    if (!job) return;
    clearTimeout(job.timer);
    scheduled.current = null;
    // Called only from the toast's «استرجاع», which closes its own toast.
    setUndoable(null);
  }, []);

  const scheduleDelete = useCallback((id: string, goal?: { keepHabits: boolean }) => {
    // One at a time: a second delete commits the first rather than replacing
    // it, so no row can be dropped from the screen and never from the server.
    flush();
    const keepHabits = goal?.keepHabits ?? false;
    const timer = setTimeout(() => {
      scheduled.current = null;
      setUndoable(null);
      send(id, keepHabits);
    }, UNDO_WINDOW_MS);
    // The app's own toast, where every «استرجاع» is (QA v3 V3-F26-06): the
    // line used to sit inside the scroller and was drawn far above the
    // screen (y = -924) once the list was scrolled.
    const toast = actionsRef.current.toast(goal ? t.toastGoalDeleted : t.memoryDeletedNotice, undo);
    scheduled.current = { id, timer, toast, keepHabits };
    setUndoable(id);
  }, [flush, send, undo, t.memoryDeletedNotice, t.toastGoalDeleted]);
  // V3-F22-12: a goal takes its plan's open work with it, so it asks first.
  const [askingGoal, setAskingGoal] = useState<{ id: string; title: string } | null>(null);

  const strings = t as unknown as Record<string, string>;
  const date = useCallback(
    (iso: string) => formatDate(new Date(iso), 'short', { locale: lang, timeZone }),
    [lang, timeZone],
  );

  // A 404 is the memory feature being off for this build. The screen still
  // renders its way back — a blank page with no exit is a worse answer than an
  // honest "nothing here".
  // While delete-all is on its way, nothing it is erasing is shown or offered
  // (M5B2A-R29-003): the rows, their controls and delete-all itself go, and
  // come back only from a fresh list — at once on a definite refusal, after
  // the re-read when the outcome is unknown.
  // And after an outcome nobody can be sure of, until a list read that *began*
  // after it has answered (R30-002, R32-004: a read begun before it may land
  // after it with the old rows); a definite refusal shows the list again at
  // once. The suggestions and the adaptive card go too: Keep and Dismiss are
  // writes the purge would race (R30-001). Seen from any screen (R32-003).
  const purging = useMemoryPurging(memory.data);
  const items = purging ? [] : (memory.data?.items ?? []).filter(item => item.id !== undoable && !sending.has(item.id));
  // The row of a refused edit is gone from the re-read (another device
  // replaced or deleted it): the typed words stay on screen (CA8.2).
  if (keptEdit && !purging && memory.data && !memory.data.items.some(item => item.id === keptEdit.id)) {
    setKeptEdit(null);
    setEditing(current => (current === keptEdit.id ? null : current));
    setKept({ content: keptEdit.content, kind: keptEdit.kind });
  }
  const suggestions = purging ? [] : memory.data?.suggestions ?? [];
  const adaptive = purging ? null : memory.data?.adaptive ?? null;
  const suggestionLanguage: 'ar' | 'he' | 'en' = lang === 'ar' || lang === 'he' ? lang : 'en';

  // The focused row is scrolled into view once it has laid out (M5B2A-REV-005):
  // a long list must not leave the marked row below the screen.
  const scrollRef = useRef<ScrollHandle>(null);
  const scrolledTo = useRef(false);
  const revealRow = useCallback((row: View | null) => {
    const scroll = scrollRef.current;
    if (!row || !scroll || scrolledTo.current) return;
    const inner = (scroll as unknown as { getInnerViewRef?: () => View | null }).getInnerViewRef?.();
    if (!inner) return;
    row.measureLayout(inner as never, (_x, y) => {
      scrolledTo.current = true;
      scroll.scrollTo({ y: Math.max(0, y - 24), animated: false });
    }, () => undefined);
  }, []);

  // Opened from the plan's memory line: that row, once, with its edit field
  // open. A row that is gone opens the screen as it always opens.
  const [focusApplied, setFocusApplied] = useState(false);
  // Only a list read since this mount decides (M5B2A-R6-003): a cached one may
  // still hold a row another device deleted. A failed read opens unfocused.
  const freshList = memory.isFetchedAfterMount && memory.isSuccess && !memory.isRefetchError;
  const focusPresent = focusId !== null && freshList && items.some(item => item.id === focusId);
  // Applied while rendering, once the list is known — derived state, not an
  // effect that would draw the screen once unfocused first.
  if (!focusApplied && focusId !== null && (freshList || (memory.isError && !memory.isFetching))) {
    setFocusApplied(true);
    if (focusPresent) setEditing(focusId);
  }

  const groups = MEMORY_GROUP_ORDER
    .map(group => [group, items.filter(item => groupOf(item) === group)] as const)
    .filter(([, rows]) => rows.length > 0);

  const failure = [patch.error, create.error, remove.error, removeAll.error, decide.error].find(error => error != null);

  return (
    <Screen pinned={<SettingsHeader title={t.memoryScreenTitle} onBack={leave} />}>
      <ScreenScroll scrollRef={scrollRef}>

        {failure ? (
          <Txt size={14} color={p.wm} testID="memory-screen-error">{userFacingMessage(failure, t)}</Txt>
        ) : null}

        {kept && !purging ? (
          <KeptMemoryEdit
            testPrefix="memory-screen"
            card
            initial={kept.content}
            saving={create.isPending}
            onSave={content => create.mutate(
              // A routine fact or a goal is not re-made from a sentence: kept as a fact.
              { kind: kept.kind === 'preference' ? 'preference' : 'fact', content, language: 'mixed' },
              { onSuccess: () => setKept(null), onError: markErrorShown },
            )}
            onCancel={() => setKept(null)}
          />
        ) : null}

        <QueryBoundary isPending={memory.isPending} error={memory.error instanceof NotFoundError ? null : memory.error} onRetry={() => void memory.refetch()}>
        {/* Also what a 404 renders: `items` is empty either way, and the
            screen has nothing truer to say than that it holds nothing. */}
        {suggestions.length > 0 ? (
          <SuggestionsCard
            suggestions={suggestions}
            strings={strings}
            translateCount={(key, values) => tr(key, values)}
            busy={decide.isPending}
            onKeep={suggestion => decide.mutate({ suggestion, decision: 'keep', language: suggestionLanguage }, { onError: markErrorShown })}
            onDismiss={suggestion => decide.mutate({ suggestion, decision: 'dismiss', language: suggestionLanguage }, { onError: markErrorShown })}
          />
        ) : null}

        {groups.length === 0 && suggestions.length === 0 ? (
          <EmptyState testID="memory-screen-empty" top={40} title={t.memoryScreenEmpty} />
        ) : null}

        {groups.map(([group, rows]) => (
          <MemoryGroupCard
            key={group}
            group={group}
            rows={rows}
            strings={strings}
            date={date}
            rtl={rtl}
            editing={editing}
            focused={focusPresent ? focusId : null}
            onFocusedLayout={revealRow}
            why={why}
            translateTargetOf={item => (translationOn ? translationTargetOf(item.content, lang, item.kind) : null)}
            translating={translating}
            onTranslate={id => { setEditing(null); setTranslating(id); }}
            onCloseTranslate={() => setTranslating(null)}
            onToggleWhy={id => setWhy(current => (current === id ? null : id))}
            onEdit={id => { setTranslating(null); setEditing(id); }}
            onCancelEdit={() => { setEditing(null); setKeptEdit(null); }}
            saving={patch.isPending}
            onSave={(id, next) => {
              // Closed only once the server took it: a failure keeps the
              // field and the words in it (CA8.2).
              const kind = items.find(item => item.id === id)?.kind ?? 'fact';
              setKeptEdit(null);
              patch.mutate({ id, content: next }, {
                onSuccess: () => setEditing(current => (current === id ? null : current)),
                onError: (error) => { markErrorShown(error); setKeptEdit({ id, content: next, kind }); },
              });
            }}
            onDelete={id => {
              setWhy(null);
              setTranslating(null);
              const row = items.find(entry => entry.id === id);
              if (row?.kind === 'goal') setAskingGoal({ id, title: row.content });
              else scheduleDelete(id);
            }}
          />
        ))}

        {/* Read-only on purpose (#202): the group is set from behaviour, and
            the one thing this card offers is the truth about what it changes. */}
        {adaptive ? <AdaptiveCard adaptive={adaptive} strings={strings} /> : null}

        {/* Offered whenever there is anything delete-all erases, rows or not (CXA8.4). */}
        {memoryHoldsErasable({ items, suggestions, adaptive }) ? (
          <Card pad={18} style={{ gap: 10 }}>
            {confirmAll ? (
              <>
                <Txt size={13} color={p.wm}>{t.memoryDeleteAllConfirm}</Txt>
                {/* Named on the confirm, not in a footnote: the behaviour log
                    is the half the user cannot see, so the one moment they can
                    be told it is going is the moment they agree to it. */}
                <Txt size={13} color={p.mu} lh={1.5} testID="memory-delete-all-also">{t.memoryDeleteAllAlso}</Txt>
                <View style={{ flexDirection: 'row', gap: 14 }}>
                  <Action
                    label={t.memoryDeleteAll}
                    testID="memory-screen-delete-all-confirm"
                    tone="warn"
                    // The held row is cancelled, not sent (M5B2A-R28-001): deleting
                    // everything already takes it, and a single delete sent beside
                    // the purge could land its dismissal after the purge said done.
                    onPress={() => { setConfirmAll(false); undo(); removeAll.mutate(undefined, { onError: markErrorShown }); }}
                  />
                  <Action label={t.cancel} onPress={() => setConfirmAll(false)} />
                </View>
              </>
            ) : (
              <Action
                label={t.memoryDeleteAll}
                testID="memory-screen-delete-all"
                tone="warn"
                onPress={() => setConfirmAll(true)}
              />
            )}
          </Card>
        ) : null}
        </QueryBoundary>
      </ScreenScroll>
      <GoalDeleteSheet
        goalId={askingGoal?.id ?? ''}
        title={askingGoal?.title ?? ''}
        visible={askingGoal !== null}
        onClose={() => setAskingGoal(null)}
        onConfirm={keepHabits => {
          const target = askingGoal;
          setAskingGoal(null);
          if (target) scheduleDelete(target.id, { keepHabits });
        }}
      />
    </Screen>
  );
}

/**
 * "How reminders adapt to you" (UC-3.16, #202): the group the shipped
 * classifier reads from the account's behaviour, and the post-UC-3.13 (#199)
 * guarantee about what the group may change — it can make a suggested step
 * smaller and a reminder gentler, never stronger.
 *
 * No controls: the group is set from behaviour rather than from anything the
 * user asked for, so the honest panel is one that can be read and disagreed
 * with, not one that pretends to be a setting. When there is no behaviour to
 * read a group from, the card says that instead of showing a label the
 * defaults produced.
 */
function AdaptiveCard({ adaptive, strings }: { adaptive: MemoryAdaptive; strings: Record<string, string> }) {
  const { p } = useApp();
  return (
    <Card pad={18} style={{ gap: 8 }} testID="memory-adaptive">
      <Txt size={13} weight={600} color={p.mu}>{strings.memoryAdaptiveTitle}</Txt>
      {adaptive.classification !== null ? (
        // Row-wrapped so the pill hugs its label instead of stretching.
        <View style={{ flexDirection: 'row' }}>
          <Chip
            label={strings[ADAPTIVE_CLASS_STRING[adaptive.classification]] ?? ''}
            testID="memory-adaptive-classification"
          />
        </View>
      ) : (
        <Txt size={13} color={p.mu} lh={1.5} testID="memory-adaptive-unset">{strings.memoryAdaptiveUnset}</Txt>
      )}
      <Txt size={13} color={p.mu} lh={1.5} testID="memory-adaptive-effect">{strings.memoryAdaptiveEffect}</Txt>
    </Card>
  );
}

function SuggestionsCard({
  suggestions, strings, translateCount, busy, onKeep, onDismiss,
}: {
  suggestions: readonly MemorySuggestion[];
  strings: Record<string, string>;
  translateCount: (
    key: 'memoryDurationMinutes' | 'memoryDurationHours' | 'memoryDurationHoursAndHalf' | 'memorySuggestionEvidence',
    values: Record<string, number>,
  ) => string;
  busy: boolean;
  onKeep: (suggestion: MemorySuggestion) => void;
  onDismiss: (suggestion: MemorySuggestion) => void;
}) {
  const { p } = useApp();
  return (
    <Card pad={0} style={{ overflow: 'hidden' }} testID="memory-suggestions">
      <View style={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: 4, gap: 4 }}>
        <Txt size={13} weight={600} color={p.mu}>{strings.memorySuggestionsTitle}</Txt>
        <Txt size={13} color={p.mu} lh={1.5} testID="memory-suggestions-lede">{strings.memorySuggestionsLede}</Txt>
      </View>
      {suggestions.map(suggestion => (
        <View
          key={suggestion.fingerprint}
          style={{ paddingHorizontal: 18, paddingVertical: 14, gap: 8, borderTopWidth: 1, borderTopColor: p.ln }}
        >
          <Txt size={15} lh={1.5} testID={`memory-suggestion-${suggestion.fingerprint}`}>
            {isolateAuto(suggestion.ruleId === 'R2_defer_default'
              ? fill(strings.memorySuggestionDeferDefault ?? '', {
                duration: durationText(suggestion.deferMinutes, strings, translateCount),
              })
              : suggestion.ruleId === 'R3_plan_time'
                ? fill(strings.memorySuggestionPlanTime ?? '', {
                  time: suggestion.planTime,
                })
                : fill(strings.memorySuggestionFocusWindow ?? '', {
                  start: suggestion.window.start,
                  end: suggestion.window.end,
                }))}
          </Txt>
          <Txt size={13} color={p.mu} lh={1.5} testID={`memory-suggestion-evidence-${suggestion.fingerprint}`}>
            {isolateAuto(suggestionEvidenceText(suggestion, strings, translateCount))}
          </Txt>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
            <Action
              label={strings.memorySuggestionKeep ?? ''}
              testID={`memory-suggestion-keep-${suggestion.fingerprint}`}
              disabled={busy}
              onPress={() => onKeep(suggestion)}
            />
            <Action
              label={strings.memorySuggestionDismiss ?? ''}
              testID={`memory-suggestion-dismiss-${suggestion.fingerprint}`}
              disabled={busy}
              onPress={() => onDismiss(suggestion)}
            />
          </View>
        </View>
      ))}
    </Card>
  );
}

function MemoryGroupCard({
  group, rows, strings, date, rtl, editing, focused, onFocusedLayout, why, translateTargetOf, translating,
  onTranslate, onCloseTranslate, onToggleWhy, onEdit, onCancelEdit, onSave, onDelete, saving = false,
}: {
  group: MemoryGroup;
  rows: readonly MemoryItem[];
  strings: Record<string, string>;
  date: (iso: string) => string;
  rtl: boolean;
  editing: string | null;
  focused: string | null;
  onFocusedLayout: (row: View | null) => void;
  why: string | null;
  translateTargetOf: (item: MemoryItem) => TranslationTarget | null;
  translating: string | null;
  onTranslate: (id: string) => void;
  onCloseTranslate: () => void;
  onToggleWhy: (id: string) => void;
  onEdit: (id: string) => void;
  onCancelEdit: () => void;
  onSave: (id: string, next: string) => void;
  /** An edit on its way: Save waits for its answer. */
  saving?: boolean;
  onDelete: (id: string) => void;
}) {
  const { p } = useApp();
  // One source for every row (the exact `sourceLabel`, not the broad group):
  // say it once on the header instead of on each row (condition 53). A group
  // that mixes, say, "AI suggested" and "AI suggested and you confirmed" keeps
  // the label on each row, because that difference is the point (M6A-009).
  // Compared in words, so imported rows from two assistants each keep their own (QA v3 V3-F26-05).
  const shared = rows.length > 0 && rows.every(row => sourceLabelText(row, strings) === sourceLabelText(rows[0]!, strings))
    ? sourceLabelText(rows[0]!, strings)
    : null;
  return (
    <Card pad={0} style={{ overflow: 'hidden' }} testID={`memory-group-${group}`}>
      <View style={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: 4, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 }}>
        <Txt size={13} weight={600} color={p.mu}>{strings[GROUP_STRING[group]]}</Txt>
        {shared ? <Chip label={shared} testID={`m6-memory-group-source-${group}`} /> : null}
      </View>
      {rows.map(item => (
        <MemoryDetailRow
          key={item.id}
          item={item}
          strings={strings}
          date={date}
          rtl={rtl}
          sourceOnRow={shared === null}
          editing={editing === item.id}
          focused={focused === item.id}
          onFocusedLayout={onFocusedLayout}
          showWhy={why === item.id}
          translateTarget={translateTargetOf(item)}
          translating={translating === item.id}
          onTranslate={() => onTranslate(item.id)}
          onCloseTranslate={onCloseTranslate}
          onToggleWhy={() => onToggleWhy(item.id)}
          onEdit={() => onEdit(item.id)}
          onCancelEdit={onCancelEdit}
          onSave={next => onSave(item.id, next)}
          saving={saving}
          onDelete={() => onDelete(item.id)}
        />
      ))}
    </Card>
  );
}

function MemoryDetailRow({
  item, strings, date, rtl, sourceOnRow, editing, focused, onFocusedLayout, showWhy, translateTarget, translating,
  onTranslate, onCloseTranslate, onToggleWhy, onEdit, onCancelEdit, onSave, onDelete, saving = false,
}: {
  item: MemoryItem;
  strings: Record<string, string>;
  date: (iso: string) => string;
  rtl: boolean;
  /** False when the group header already says where every row came from. */
  sourceOnRow: boolean;
  editing: boolean;
  /** The row the plan's «صحّحها» named: marked, so the eye lands on it. */
  focused: boolean;
  onFocusedLayout: (row: View | null) => void;
  showWhy: boolean;
  translateTarget: TranslationTarget | null;
  translating: boolean;
  onTranslate: () => void;
  onCloseTranslate: () => void;
  onToggleWhy: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (next: string) => void;
  saving?: boolean;
  onDelete: () => void;
}) {
  const { t, p } = useApp();
  const [draft, setDraft] = useState(item.content);

  const mark = focused ? { testID: `memory-screen-focused-${item.id}`, backgroundColor: p.wms, borderStartWidth: 3, borderStartColor: p.wm } : null;
  const rowRef = useRef<View>(null);
  const onRowLayout = focused ? () => onFocusedLayout(rowRef.current) : undefined;

  if (editing) {
    return (
      <View
        ref={rowRef}
        onLayout={onRowLayout}
        testID={mark?.testID}
        style={[{ paddingHorizontal: 18, paddingVertical: 14, gap: 10, borderTopWidth: 1, borderTopColor: p.ln },
          mark ? { backgroundColor: mark.backgroundColor, borderStartWidth: mark.borderStartWidth, borderStartColor: mark.borderStartColor } : null]}
      >
        <TextInput
          autoFocus={focused}
          testID={`memory-screen-edit-input-${item.id}`}
          accessibilityLabel={t.memoryEdit}
          value={draft}
          onChangeText={setDraft}
          maxLength={200}
          multiline
          style={{ color: p.tx, fontSize: 15, minHeight: 44, textAlign: rtl ? 'right' : 'left' }}
        />
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <Action
            label={t.memorySave}
            testID={`memory-screen-save-${item.id}`}
            disabled={draft.trim() === '' || saving}
            onPress={() => onSave(draft.trim())}
          />
          <Action label={t.cancel} onPress={onCancelEdit} />
        </View>
      </View>
    );
  }

  return (
    <View
      ref={rowRef}
      onLayout={onRowLayout}
      testID={mark?.testID}
      style={[{ paddingHorizontal: 18, paddingVertical: 14, gap: 8, borderTopWidth: 1, borderTopColor: p.ln },
        mark ? { backgroundColor: mark.backgroundColor, borderStartWidth: mark.borderStartWidth, borderStartColor: mark.borderStartColor } : null]}
    >
      <Txt role="card" weight={500} dir="auto" testID={`memory-screen-item-${item.id}`}>
        {isolateAuto(memorySentence({ content: item.content, strings }))}
      </Txt>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {sourceOnRow ? <Chip label={sourceLabelText(item, strings)} testID={`memory-screen-source-${item.id}`} /> : null}
        {/* Words, never the number. A confidence printed as 0.62 invites the
            reader to treat a threshold as a measurement of themselves. */}
        <Chip
          label={strings[CONFIDENCE_STRING[confidenceBand(item.confidence)]] ?? ''}
          testID={`memory-confidence-${item.id}`}
        />
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
        <Action
          label={showWhy ? t.memoryWhyHide : t.memoryWhy}
          testID={`memory-why-${item.id}`}
          onPress={onToggleWhy}
        />
        <View style={{ flex: 1 }} />
        {/* Edit and delete wait while a translation panel is open: its save
            is an edit of this row (M6A2-APP-007). */}
        {translating ? null : (
          <>
            {translateTarget ? (
              <TranslateAction item={item} target={translateTarget} onPress={onTranslate} tone="acd" />
            ) : null}
            <Action label={t.memoryEdit} testID={`memory-screen-edit-${item.id}`} onPress={onEdit} />
            <Action label={t.memoryDelete} testID={`memory-screen-delete-${item.id}`} tone="warn" onPress={onDelete} />
          </>
        )}
      </View>

      {translateTarget && translating ? (
        // Keyed by the target: a language change mid-request aborts it and asks again (M6A2-APP-002).
        <MemoryTranslationPanel key={translateTarget} item={item} target={translateTarget} onClose={onCloseTranslate} tone="acd" />
      ) : null}

      {showWhy ? (
        <View style={{ gap: 6, paddingTop: 4 }} testID={`memory-evidence-${item.id}`}>
          {evidenceLines(item, { strings, date }).map(line => (
            <View key={line.key} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <Txt size={13} color={p.mu}>·</Txt>
              <Txt size={13} color={p.mu} lh={1.5} style={{ flex: 1 }} testID={`memory-evidence-${item.id}-${line.key}`}>
                {isolateAuto(line.text)}
              </Txt>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Chip({ label, testID }: { label: string; testID?: string }) {
  const { p } = useApp();
  if (label === '') return null;
  return (
    <View style={{ backgroundColor: p.sf2, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }}>
      <Txt size={12} color={p.mu} {...(testID ? { testID } : {})}>{label}</Txt>
    </View>
  );
}

function Action({
  label, onPress, tone, testID, disabled,
}: { label: string; onPress: () => void; tone?: 'warn'; testID?: string; disabled?: boolean }) {
  const { p } = useApp();
  return (
    <Btn
      label={label}
      {...(testID ? { testID } : {})}
      {...(disabled ? { disabled: true } : {})}
      onPress={disabled ? undefined : onPress}
      scaleTo={0.97}
      hitSlop={8}
      style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 6, flexShrink: 1 }}
    >
      <Txt size={14} color={disabled ? p.mu : tone === 'warn' ? p.wm : p.acd}>{label}</Txt>
    </Btn>
  );
}

