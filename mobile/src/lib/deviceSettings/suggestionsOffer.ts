import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Whether this account has answered Today's one offer to turn the next step
 * back on (owner decision 2026-12-10): one instant per account, never
 * anything the person wrote. The answer itself — on or off — is the account's
 * and lives on the server; this is only "we asked, and were answered".
 *
 * The offer is a question to somebody who already said no once, so the rule
 * is the reverse of most notes here: anything unreadable counts as answered.
 * Asking a second time is the fault; asking one time too few is not. It is
 * also kept in memory, so a phone that cannot write does not ask again until
 * the app is next opened.
 */
const answered = new Set<string>();

function offerKey(uid: string): string {
  return `today.suggestionsOfferAnswered.v1:${uid}`;
}

export async function loadSuggestionsOfferAnswered(uid: string): Promise<boolean> {
  if (answered.has(uid)) return true;
  try {
    return (await AsyncStorage.getItem(offerKey(uid))) !== null;
  } catch {
    return true;
  }
}

export function saveSuggestionsOfferAnswered(uid: string, at: Date = new Date()): void {
  answered.add(uid);
  void AsyncStorage.setItem(offerKey(uid), at.toISOString()).catch(() => undefined);
}

/** A test's second account on the same module is a fresh install's first. */
export function resetSuggestionsOfferForTests(): void {
  answered.clear();
}
