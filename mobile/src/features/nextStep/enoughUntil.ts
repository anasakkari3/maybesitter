/**
 * «يكفي الآن» (owner decision 2026-12-10): when the commitment is suggested
 * again. No question asked — the person just did something and is stopping.
 *
 * Due today: later today. Anything else: tomorrow morning. "Later today" is
 * three hours on, or one when three would be past the item's own time or past
 * midnight; with neither before its time, one hour still (the same bargain
 * `deferChoices` makes), and once even that is tomorrow, the morning.
 */
import { dayKey } from '../../i18n/format';
import { drawnAt, drawnClockAt } from '../plan/savedPlacement';
import { postponeTo } from '../commitments/postpone';
import type { CommitmentView } from '../commitments/model';

export function enoughUntil(now: Date, timeZone: string, item: CommitmentView | null): string {
  const today = dayKey(now, timeZone);
  const morning = postponeTo('tomorrowMorning', now, timeZone);
  const due = item ? drawnAt(item) : null;
  if (!item || !due || dayKey(new Date(due), timeZone) !== today) return morning;

  const clock = drawnClockAt(item);
  const limit = clock !== null && Date.parse(clock) > now.getTime() ? Date.parse(clock) : Infinity;
  const oneHour = postponeTo('oneHour', now, timeZone);
  const laterToday = [postponeTo('threeHours', now, timeZone), oneHour]
    .filter((at) => dayKey(new Date(at), timeZone) === today);
  return laterToday.find((at) => Date.parse(at) < limit) ?? (laterToday.includes(oneHour) ? oneHour : morning);
}
