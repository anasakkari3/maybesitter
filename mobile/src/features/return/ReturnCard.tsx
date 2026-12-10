import React from 'react';
import { View } from 'react-native';
import { formatDate } from '../../i18n/format';
import { isolateAuto } from '../../i18n/bidi';
import { useTimeZone } from '../../i18n/timezone';
import { useApp } from '../../state/AppContext';
import { useLayoutMode } from '../../theme/textScale';
import { useAnnounceOnIos } from '../../ui/announce';
import { LiveRegion } from '../../ui/liveRegion';
import { Btn, Txt } from '../../ui/primitives';
import { ReferenceCard, useReferencePalette } from '../../ui/referenceDesign';
import type { ReturnVisit } from './returnVisit';
import { useOldAside } from './useOldAside';
import { useReturnVisit } from './useReturnVisit';

/**
 * The first thing on Today for somebody who has been away for days (launch
 * lane `return`): a welcome, one step, and a way to put the old pile down.
 *
 * It says nothing about what happened meanwhile and counts nothing that is
 * waiting. «عرض خطوة واحدة» closes it, which leaves the next step as the
 * first thing on the screen; «وضع القديم جانبًا» is there only when something
 * old is, and says after the tap how many it moved, where they are, and how
 * to undo it. Shown by `useReturnVisit`, and drawn as nothing otherwise.
 */
export function ReturnCard({ onSeeStep }: {
  /** For a screen that wants to bring its next step into view as well. */
  onSeeStep?: () => void;
} = {}) {
  const { visit, working, dismiss } = useReturnVisit();
  if (!visit) return null;
  return <Body visit={visit} working={working} onSeeStep={() => { dismiss(); onSeeStep?.(); }} />;
}

function Body({ visit, working, onSeeStep }: { visit: ReturnVisit; working: boolean; onSeeStep: () => void }) {
  const { t, tr, lang, actions } = useApp();
  const p = useReferencePalette();
  const timeZone = useTimeZone();
  const { old, trouble, aside, undo } = useOldAside();

  const moved = visit.entries.filter((entry) => entry.moved);
  // Tried, not moved, and still old on Today: not one that moved with its
  // answer lost, nor one the person has since given a day.
  const tried = new Set(visit.entries.filter((entry) => !entry.moved).map((entry) => entry.id));
  const stuck = moved.length === 0 ? 0 : old.filter((item) => tried.has(item.id)).length;
  const done = moved.length > 0 && !working;

  const first = moved.map((entry) => entry.until).sort()[0];
  const title = done ? tr('retDone', { n: moved.length }) : t.retTitle;
  const body = done && first
    ? tr('retDoneNote', { n: moved.length, date: isolateAuto(formatDate(new Date(first), 'weekday', { locale: lang, timeZone })) })
    : t.retBody;
  const status = working ? t.retWorking
    : trouble === 'undo' ? t.retUndoTrouble
      : stuck > 0 ? tr('retStuck', { n: stuck })
        : trouble === 'aside' ? t.retAsideTrouble
          : null;
  // The card does not move when its words change, so a screen reader is told.
  useAnnounceOnIos(status ?? (done ? `${title}. ${body}` : null));

  const canAside = done ? stuck > 0 : old.length > 0;
  return (
    <ReferenceCard pad={18} testID="return-card">
      <LiveRegion style={{ gap: 6 }}>
        <Txt role="section" size={19} weight={700} color={p.tx} testID="return-title">{title}</Txt>
        <Txt size={15} color={p.mu} lh={1.6} testID="return-body">{body}</Txt>
        {status ? <Txt size={14} color={p.tx} lh={1.6} testID="return-status">{status}</Txt> : null}
      </LiveRegion>
      <View style={{ gap: 8 }}>
        <CardButton primary testID="return-see-step" label={t.retSeeStep} disabled={working} onPress={onSeeStep} />
        {canAside ? (
          <CardButton testID="return-aside" label={done ? t.errorsRetry : t.retAside} hint={done ? undefined : t.retAsideNote} disabled={working} onPress={() => { void aside(); }} />
        ) : null}
        {done ? (
          <CardButton
            testID="return-undo" label={t.undo}
            onPress={() => { void undo().then((whole) => { if (whole) actions.toast(t.retUndone); }); }}
          />
        ) : null}
        {canAside && !done ? <Txt size={13} color={p.mu} lh={1.5} testID="return-note">{t.retAsideNote}</Txt> : null}
      </View>
    </ReferenceCard>
  );
}

function CardButton({ testID, label, hint, onPress, primary = false, disabled = false }: {
  testID: string; label: string; hint?: string | undefined; onPress: () => void; primary?: boolean; disabled?: boolean;
}) {
  const p = useReferencePalette();
  const roomy = useLayoutMode() !== 'normal';
  return (
    <Btn
      testID={testID}
      label={label}
      hint={hint}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={disabled ? undefined : onPress}
      style={{
        minHeight: 48, paddingVertical: roomy ? 14 : 10, paddingHorizontal: 18, borderRadius: roomy ? 24 : 999,
        borderWidth: 1, borderColor: primary ? p.ac : p.ln, backgroundColor: primary ? p.ac : p.sf2,
        alignItems: 'center', justifyContent: 'center',
      }}
    >
      <Txt size={15} weight={600} align="center" color={primary ? p.onAccent : p.tx}>{label}</Txt>
    </Btn>
  );
}
