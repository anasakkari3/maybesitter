import type { RoutineQuestion } from './routineProfile';
import type { Strings } from '../../i18n/strings';

/**
 * The words of the five routine questions, and of their options.
 *
 * One table, because they are asked in two places — Settings → Your routine,
 * all five at once, and Today's small question, one a day — and two copies is
 * how they would come to ask different things. `none` is the same phrase in
 * three questions, "no regular time", so it is one key.
 */
const QUESTION_KEY: Record<RoutineQuestion, keyof Strings> = {
  sleep: 'obRoutineSleep', focus: 'obRoutineFocus', fixed: 'obRoutineFixed',
  reminder: 'obRoutineReminder', quiet: 'obRoutineQuiet',
};

const OPTION_KEY: Record<RoutineQuestion, Record<string, keyof Strings>> = {
  sleep: { early: 'obRoutineSleepEarly', standard: 'obRoutineSleepStandard', late: 'obRoutineSleepLate' },
  focus: {
    workday: 'obRoutineFocusWorkday', early: 'obRoutineFocusEarly',
    afternoon: 'obRoutineFocusAfternoon', none: 'obRoutineNoneRegular',
  },
  fixed: {
    none: 'obRoutineNoneRegular', morning: 'obRoutineFixedMorning',
    afternoon: 'obRoutineFixedAfternoon', evening: 'obRoutineFixedEvening',
  },
  reminder: {
    soft: 'obRoutineReminderSoft', followUp: 'obRoutineReminderFollowUp', strong: 'obRoutineReminderStrong',
  },
  quiet: {
    early: 'obRoutineQuietEarly', standard: 'obRoutineQuietStandard',
    late: 'obRoutineQuietLate', none: 'obRoutineNoneRegular',
  },
};

export function routineQuestionLabel(question: RoutineQuestion, t: Strings): string {
  return String(t[QUESTION_KEY[question]]);
}

export function routineOptionLabel(question: RoutineQuestion, option: string, t: Strings): string {
  return String(t[OPTION_KEY[question][option]!]);
}
