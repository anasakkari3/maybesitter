import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { usePutRoutine, useProfile } from '../../api/queries';
import { markErrorShown } from '../../api/ui/userFacingMessage';
import { useAuth } from '../../auth/AuthProvider';
import { useTimeZone } from '../../i18n/timezone';
import { loadDailyQuestion, saveDailyQuestion } from '../../lib/deviceSettings/dailyQuestion';
import { EMPTY_CACHE, loadRoutineCache, saveRoutineCache } from '../../lib/deviceSettings/routineCache';
import { useApp } from '../../state/AppContext';
import { useAnnounceOnIos } from '../../ui/announce';
import { LiveRegion } from '../../ui/liveRegion';
import { Btn, Card, Pill, Txt } from '../../ui/primitives';
import { useLocalDay } from '../m5b/energy';
import { routineOptionLabel, routineQuestionLabel } from '../routine/routineLabels';
import { ROUTINE_OPTIONS, type RoutineAnswers, type RoutineQuestion } from '../routine/routineProfile';
import { afterAnswer, afterDismissal, dailyQuestionFor, payloadWith, standingAnswers } from './schedule';

/**
 * One small question on Today, at most one a day (2026-12).
 *
 * The five routine questions were onboarding's, all at once and before the
 * app had done anything. `schedule.ts` says which one and when; this shows
 * it, takes one tap, and saves it exactly where Settings → Your routine does.
 * Nothing is drawn when there is nothing to ask, so it can be mounted
 * anywhere, with no props.
 *
 * It waits for the account to be read. The save sends the whole routine, so
 * asking over a copy that has not arrived would write nothings over answers
 * given on another phone.
 */
type Moment = { uid: string; day: string };
const same = (a: Moment | null, uid: string | null, day: string) => a !== null && a.uid === uid && a.day === day;

export function DailyQuestionCard() {
  const uid = useAuth().user?.uid ?? null;
  const day = useLocalDay();
  const profile = useProfile();
  const routine = profile.data?.routine ?? null;
  const read = profile.isSuccess;
  const [asked, setAsked] = useState<(Moment & { question: RoutineQuestion | null }) | null>(null);
  /** Answered or put off today: nothing else is asked, whatever reloads. */
  const [done, setDone] = useState<(Moment & { said: string | null }) | null>(null);

  useEffect(() => {
    if (!uid || !read) return;
    let live = true;
    void (async () => {
      const [record, cache] = await Promise.all([loadDailyQuestion(uid, day), loadRoutineCache(uid)]);
      if (!live) return;
      const question = record
        ? dailyQuestionFor({ record, today: day, answers: standingAnswers(cache, routine), routine: cache?.pendingSync ? null : routine })
        : null;
      setAsked({ uid, day, question });
    })();
    return () => { live = false; };
  }, [uid, day, read, routine]);

  if (!uid) return null;
  const over = same(done, uid, day) ? done : null;
  const question = same(asked, uid, day) ? asked!.question : null;
  if (over ? over.said === null : question === null) return null;
  return (
    <Question
      // A new question is a new card: nothing of yesterday's is left on it.
      key={`${uid}:${day}`}
      uid={uid}
      day={day}
      question={question}
      said={over?.said ?? null}
      onDone={said => setDone({ uid, day, said })}
    />
  );
}

function Question({ uid, day, question, said, onDone }: Moment & {
  question: RoutineQuestion | null;
  said: string | null;
  onDone: (said: string | null) => void;
}) {
  const { t, p } = useApp();
  const timezone = useTimeZone();
  const routine = useProfile().data?.routine ?? null;
  const putRoutine = usePutRoutine();
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const line = said ?? (lost ? t.obRoutineSaveLost : null);
  useAnnounceOnIos(line);

  const answer = async (asked: RoutineQuestion, option: string) => {
    if (busy) return;
    setBusy(true);
    setLost(false);
    const cache = await loadRoutineCache(uid);
    const answers = { ...standingAnswers(cache, routine), [asked]: option } as RoutineAnswers;
    let pendingSync = true;
    try {
      await putRoutine.mutateAsync(payloadWith(asked, answers, { routine, pendingSync: cache?.pendingSync === true, timezone }));
      pendingSync = false;
    } catch (error) {
      markErrorShown(error);
    }
    const stored = await saveRoutineCache(uid, {
      ...(cache ?? EMPTY_CACHE), answers, skipped: false, timezone, updatedAt: new Date().toISOString(), pendingSync,
    });
    setBusy(false);
    // On neither side: the answer is gone, and the question is still open.
    if (pendingSync && !stored) return setLost(true);
    const record = await loadDailyQuestion(uid, day);
    if (record) await saveDailyQuestion(uid, afterAnswer(record, asked, day));
    onDone(pendingSync ? t.obRoutineSaveFailed : t.onbDailySaved);
  };

  const notNow = async () => {
    onDone(null);
    const record = await loadDailyQuestion(uid, day);
    if (record) await saveDailyQuestion(uid, afterDismissal(record, day));
  };

  return (
    <Card testID="daily-question" pad={18} style={{ gap: 12 }}>
      {question !== null && said === null ? <>
        <View style={{ gap: 4 }}>
          <Txt size={13} color={p.mu}>{t.onbDailyKicker}</Txt>
          <Txt role="section" size={17} weight={600} lh={1.4}>{routineQuestionLabel(question, t)}</Txt>
        </View>
        <View style={{ gap: 8 }}>
          {(ROUTINE_OPTIONS[question] as readonly string[]).map(option => {
            const label = routineOptionLabel(question, option, t);
            return (
              // A button, not a radio: one tap answers, there is nothing to send after it.
              <Btn
                key={option}
                testID={`daily-option-${option}`}
                label={label}
                disabled={busy}
                scaleTo={0.98}
                onPress={() => void answer(question, option)}
                style={{
                  minHeight: 48, justifyContent: 'center', alignItems: 'flex-start', paddingHorizontal: 14, paddingVertical: 10,
                  borderRadius: 12, borderWidth: 1, borderColor: p.ln, backgroundColor: p.sf,
                }}
              >
                <Txt size={15} color={busy ? p.disTx : p.tx}>{label}</Txt>
              </Btn>
            );
          })}
        </View>
      </> : null}
      <LiveRegion>
        {line !== null ? <Txt size={14} color={lost && said === null ? p.wm : p.mu} lh={1.5}>{line}</Txt> : null}
      </LiveRegion>
      {question !== null && said === null ? <>
        <Txt size={13} color={p.mu} lh={1.5}>{t.obRoutineSync}</Txt>
        <Pill testID="daily-not-now" label={t.notNow} onPress={() => void notNow()} disabled={busy} kind="ghost" size={15} weight={500} pad={10} style={{ alignSelf: 'flex-start', paddingHorizontal: 0, minWidth: 88, alignItems: 'flex-start' }} />
      </> : null}
    </Card>
  );
}
