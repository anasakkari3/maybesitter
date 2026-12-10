/**
 * Whether this person has finished the first run (UC-2.R1, #171).
 *
 * ── One screen, so one bit ───────────────────────────────────────
 *
 * The first run used to be five steps and this held the one to resume on.
 * Since 2026-12 it is one screen and then the app, so what is left is
 * "finished on this install" or not.
 *
 * ── The device copy is a cache; the account says whether ─────────
 *
 * This value is per install, and sign-out clears it (a shared phone must not
 * hand the next person a finished state). On its own that made the same
 * account replay every screen after signing out and back in (audit
 * 2026-10-03, #5). So a device with no progress asks the account — see
 * `resolveOnboardingGate` below — and an account that has been through it
 * opens straight into the app, on this phone or a new one.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export const ONBOARDING_STORAGE_KEY = 'onboarding.v1';

/** `welcome`: the screen has not been finished here. `done`: the app is reachable. */
export type OnboardingProgress = 'welcome' | 'done';

export function isOnboardingProgress(value: unknown): value is OnboardingProgress {
  return value === 'welcome' || value === 'done';
}

/**
 * Steps an older build could stop on that come *after* its consent screen.
 * Whoever is on one of them has read the disclosure and answered, on this
 * install, so there is nothing left to show them: the rest of those screens
 * live in Settings now. `consent` is not here: it stopped before the answer.
 */
const FINISHED_BY_AN_OLDER_BUILD: readonly string[] = ['routine', 'about', 'notifications'];

/**
 * What this install knows.
 *
 * An unreadable or unrecognised value is `welcome`, never `done`: a corrupt
 * byte must not be able to skip the screen that says who reads what the
 * person writes. That is the whole reason this does not simply coerce.
 */
export async function loadOnboardingProgress(): Promise<OnboardingProgress> {
  try {
    const stored = await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (stored !== null && FINISHED_BY_AN_OLDER_BUILD.includes(stored)) return 'done';
    return isOnboardingProgress(stored) ? stored : 'welcome';
  } catch {
    return 'welcome';
  }
}

export async function saveOnboardingProgress(progress: OnboardingProgress): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, progress);
  } catch {
    // A progress marker that will not persist must not block the person from
    // using the app. They see the screen again next launch, which is annoying
    // and safe; being stuck on it is neither.
  }
}

export async function clearOnboardingProgress(): Promise<void> {
  try {
    await AsyncStorage.removeItem(ONBOARDING_STORAGE_KEY);
  } catch {
    // See above.
  }
}

/**
 * What the account itself says (audit 2026-10-03, #5; 2026-12).
 *
 * `GET /api/mobile/consents` carries it twice. `onboardingCompleted` is the
 * new one, written when Start is pressed. `recommendations.asked` is what the
 * old consent screen left behind: it always recorded an answer, on or off, so
 * an account that has it has been through that screen. Either one is enough.
 * A server from before the new field simply does not send it.
 */
export type AccountOnboardingSignal =
  /** The consents view arrived. */
  | { kind: 'answered'; onboarded: boolean }
  /** Still asking. */
  | { kind: 'pending' }
  /** The server could not be reached. */
  | { kind: 'unreachable' };

/**
 * Whether the gate may open: `true` the app, `false` the screen, `null` hold.
 *
 * The device wins when it says `done`. Only a device that knows nothing — a
 * fresh install, or one that was signed out — asks the account. An
 * unreachable server falls back to the screen, never to the app: the
 * disclosure must not be skipped on a guess.
 */
export function resolveOnboardingGate(
  device: OnboardingProgress | null,
  account: AccountOnboardingSignal,
): boolean | null {
  if (device === null) return null;
  if (device === 'done') return true;
  if (account.kind === 'pending') return null;
  if (account.kind === 'unreachable') return false;
  return account.onboarded;
}
