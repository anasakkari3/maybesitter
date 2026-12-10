/**
 * That this account finished the first run on this phone, and the server has
 * not been told yet (2026-12).
 *
 * Start must never wait for the server, so the note is kept here and sent
 * when it can be (`features/onboarding/onboardingCompletion.ts`). Keyed by
 * account and *not* cleared on sign-out, which is the point of it: the bit in
 * `onboardingProgress.ts` is cleared then, and without this one a person whose
 * note never got through would sit through the screen again on signing back
 * in. A second account on the same phone has no note, so it sees the screen.
 *
 * A uid and one word: nothing the person wrote, and it goes as soon as the
 * server has it. Best effort, like every store here: losing it costs the same
 * person one more look at one screen.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const keyFor = (uid: string) => `onboarding.completion.v1:${uid}`;

export async function markCompletionPending(uid: string): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(uid), 'pending');
  } catch {
    // Best effort; see above.
  }
}

export async function isCompletionPending(uid: string): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(keyFor(uid))) === 'pending';
  } catch {
    return false;
  }
}

export async function clearCompletionPending(uid: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(keyFor(uid));
  } catch {
    // Sent once more on the next launch, which changes nothing there.
  }
}
