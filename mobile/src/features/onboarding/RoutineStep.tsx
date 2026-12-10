import React from 'react';
import { View } from 'react-native';
import { useApp } from '../../state/AppContext';
import { Btn, Card, Txt } from '../../ui/primitives';
import { routineOptionLabel, routineQuestionLabel } from '../routine/routineLabels';
import {
  ROUTINE_OPTIONS,
  ROUTINE_QUESTIONS,
  type RoutineAnswers,
} from '../routine/routineProfile';

/**
 * The routine survey (UC-2.R1 #171), on Settings → Your routine (UC-2.R4 #174).
 *
 * ── The disclosure line is not decoration ────────────────────────
 *
 * These five answers leave the device: the server plans the day from them
 * (UC-2.7a, #167). The line above the questions says so, in the same size as
 * the questions themselves rather than as fine print, and says where to change
 * or delete them.
 *
 * It was an onboarding step as well until 2026-12. The same questions are now
 * asked one a day on Today instead (`features/dailyQuestion`).
 */
export function RoutineStep({ answers, onChange }: {
  answers: RoutineAnswers;
  /** An updater: two quick taps on two different questions must not lose one
   *  of the answers. */
  onChange: (update: (previous: RoutineAnswers) => RoutineAnswers) => void;
}) {
  const { t, p } = useApp();

  return (
    <View style={{ gap: 14 }}>
      <Txt size={15} lh={1.5} testID="routine-sync-disclosure">{t.obRoutineSync}</Txt>
      {ROUTINE_QUESTIONS.map(question => (
        <Card key={question} pad={18} style={{ gap: 10 }}>
          <Txt size={16} weight={600}>{routineQuestionLabel(question, t)}</Txt>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={routineQuestionLabel(question, t)}
            style={{ gap: 8 }}
          >
            {(ROUTINE_OPTIONS[question] as readonly string[]).map(option => {
              const label = routineOptionLabel(question, option, t);
              const selected = answers[question] === option;
              return (
                <Btn
                  key={option}
                  label={label}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  scaleTo={0.98}
                  // Pressing the chosen option again clears it. The survey is
                  // skippable, so "I would rather not say this one" has to be
                  // reachable after a mistap.
                  onPress={() => onChange(previous => ({ ...previous, [question]: selected ? null : option }) as RoutineAnswers)}
                  style={{
                    minHeight: 46,
                    justifyContent: 'center',
                    paddingHorizontal: 14,
                    borderRadius: 12,
                    borderWidth: selected ? 0 : 1,
                    borderColor: p.ln,
                    backgroundColor: selected ? p.acs : 'transparent',
                    alignItems: 'flex-start',
                  }}
                >
                  <Txt size={14} weight={selected ? 600 : 400} color={selected ? p.ac : p.tx}>{label}</Txt>
                </Btn>
              );
            })}
          </View>
        </Card>
      ))}
    </View>
  );
}
