import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * When this account last used the app on this phone, for the return card
 * (launch lane `return`): one instant, and for the rest of a return day the
 * ids the person set aside with one tap, so its undo survives a restart.
 *
 * Device-local because the question is about this phone ("has it been days
 * since you opened this?") and the answer must not become a record of absence
 * on a server. Never a title or anything the person wrote. Keyed by account,
 * so one person's absence is never shown to another on the same phone.
 *
 * Best effort both ways: no readable value means no card, and a write that
 * fails costs at most a card that does not show or shows once more.
 */
const key = (uid: string) => `maybesitter.returnVisit.v1.${uid}`;

export async function loadReturnRecord(uid: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(key(uid));
  } catch {
    return null;
  }
}

export async function saveReturnRecord(uid: string, value: string): Promise<void> {
  try {
    await AsyncStorage.setItem(key(uid), value);
  } catch {
    // The card may show once more, or not at all. Nothing is lost.
  }
}

/** The account was deleted: nothing about it stays on the phone. */
export async function clearReturnRecord(uid: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(key(uid));
  } catch {
    // An instant under an id nobody can sign in to again.
  }
}
