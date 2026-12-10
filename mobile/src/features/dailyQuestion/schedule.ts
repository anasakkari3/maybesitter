import { shiftDayKey } from '../../i18n/format';
import { serverCopyWins, type RoutineCache } from '../../lib/deviceSettings/routineCache';
import type { RoutineProfile } from '../../api/schemas/profile';
import {
  EMPTY_ANSWERS,
  fromRoutinePayload,
  toRoutinePayload,
  type RoutineAnswers,
  type RoutineProfilePayload,
  type RoutineQuestion,
} from '../routine/routineProfile';

/**
 * Today's small question: which one, and on which day (2026-12).
 *
 * Onboarding used to ask all five routine questions before anything had been
 * shown for them. Now they come one a day, from the day after the first, on
 * top of a day that is already there; an answer is one tap, and «ليس الآن»
 * twice in a row is taken at its word for two weeks.
 *
 * Days are the phone's own, `YYYY-MM-DD`, always passed in.
 */
export const QUIET_DAYS = 14;
const DISMISSALS_IN_A_ROW = 2;

/**
 * Reminders first. Every save of a routine states a reminder strength — the
 * server's contract requires one — so once any other question is answered,
 * "never asked" and "chose the gentlest" read the same.
 */
export const ASK_ORDER: readonly RoutineQuestion[] = ['reminder', 'sleep', 'focus', 'fixed', 'quiet'];

export interface DailyQuestionRecord {
  /** The day it was first looked for: the day nothing is asked. */
  firstDay: string;
  /** The last day a question was answered or put off. */
  doneDay: string | null;
  /** "Not now" in a row. */
  dismissals: number;
  /** The last day of a silence asked for. */
  pausedUntil: string | null;
  /** Answered here, by name. "No regular time" is an empty list on the
   *  account, which reads back as unanswered; this is how it is not asked twice. */
  answered: RoutineQuestion[];
}

export function startedOn(day: string): DailyQuestionRecord {
  return { firstDay: day, doneDay: null, dismissals: 0, pausedUntil: null, answered: [] };
}

export function dailyQuestionFor({ record, today, answers, routine = null }: {
  record: DailyQuestionRecord;
  today: string;
  answers: RoutineAnswers;
  /** The account's copy, for hours no option stands for (`standing`). */
  routine?: RoutineProfile | null;
}): RoutineQuestion | null {
  if (today <= record.firstDay) return null;
  if (record.doneDay !== null && today <= record.doneDay) return null;
  if (record.pausedUntil !== null && today <= record.pausedUntil) return null;
  return ASK_ORDER.find(question => answers[question] === null
    && !record.answered.includes(question) && !standing(question, routine)) ?? null;
}

export function afterAnswer(record: DailyQuestionRecord, question: RoutineQuestion, today: string): DailyQuestionRecord {
  return {
    ...record, doneDay: today, dismissals: 0, pausedUntil: null,
    answered: record.answered.includes(question) ? record.answered : [...record.answered, question],
  };
}

export function afterDismissal(record: DailyQuestionRecord, today: string): DailyQuestionRecord {
  const dismissals = record.dismissals + 1;
  if (dismissals < DISMISSALS_IN_A_ROW) return { ...record, doneDay: today, dismissals };
  return { ...record, doneDay: today, dismissals: 0, pausedUntil: shiftDayKey(today, QUIET_DAYS) };
}

/** What the account has said so far: the same choice of copy the routine sync makes. */
export function standingAnswers(cache: RoutineCache | null, routine: RoutineProfile | null): RoutineAnswers {
  const fromServer = routine !== null && serverCopyWins(cache, routine.updatedAt);
  const answers = fromServer ? fromRoutinePayload(routine) : cache?.answers ?? EMPTY_ANSWERS;
  const skipped = fromServer ? routine.surveySkipped : cache?.skipped === true;
  // A skipped survey keeps no window, and its reminder strength is the
  // contract's default rather than anything the person said.
  return skipped ? { ...answers, sleep: null, quiet: null, reminder: answers.reminder === 'soft' ? null : answers.reminder } : { ...answers };
}

/** Hours the account holds for a question, whether or not an option matches them. */
function standing(question: RoutineQuestion, routine: RoutineProfile | null): boolean {
  if (!routine) return false;
  switch (question) {
    case 'sleep': return routine.sleepWindow !== null;
    case 'quiet': return routine.quietHours !== null;
    case 'focus': return routine.focusWindows.length > 0;
    case 'fixed': return routine.fixedCommitmentWindows.length > 0;
    case 'reminder': return false;
  }
}

/**
 * The routine to save once `question` is answered.
 *
 * The route takes the whole profile, so one answer re-sends the rest. Hours
 * the options cannot name — set by the conversation, or by an older build —
 * are sent back as they are: answering about focus must not clear them.
 * Except over answers this phone has yet to send, which are the newer word.
 */
export function payloadWith(question: RoutineQuestion, answers: RoutineAnswers, { routine, pendingSync, timezone }: {
  routine: RoutineProfile | null;
  pendingSync: boolean;
  timezone: string;
}): RoutineProfilePayload {
  const payload = toRoutinePayload(answers, timezone, { skipped: false });
  if (!routine || pendingSync) return payload;
  const keep = (other: RoutineQuestion) => other !== question && answers[other] === null;
  return {
    ...payload,
    ...(keep('sleep') ? { sleepWindow: routine.sleepWindow } : {}),
    ...(keep('quiet') ? { quietHours: routine.quietHours } : {}),
    ...(keep('focus') ? { focusWindows: routine.focusWindows } : {}),
    ...(keep('fixed') ? { fixedCommitmentWindows: routine.fixedCommitmentWindows } : {}),
  };
}
