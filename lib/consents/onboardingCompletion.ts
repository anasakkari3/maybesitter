/**
 * Whether this account has finished first run (launch 2026-12-10).
 *
 * The phone used to read it off `recommendations.asked`: the consent question
 * was part of onboarding, so an answer meant onboarding had happened. First
 * run no longer asks that question, so the signal needs a home of its own.
 *
 * Not a consent and never read as one: it decides which screen opens, nothing
 * about what MaybeSitter may do. It lives here because the phone reads it with
 * the consents, in one round trip.
 *
 * Every account that finished the old onboarding keeps its answer: a stored
 * recommendation answer (the old consent step wrote one, yes or no), or usage
 * analytics it turned on. Analytics declined leaves no trace on the trust
 * record — `false` is also what a fresh account has — so it counts for nothing.
 */
import { assertLiveAccount } from '../account/accountLiveness';
import { getStorage, requireUserId, userDoc, type StorageAdapter } from '../storage';

type OnboardingUser = {
  onboardingCompletedAt?: string;
  consents?: { recommendations?: { state?: unknown } };
  trust?: { analyticsConsent?: unknown } | null;
};

export interface OnboardingCompletionOptions {
  storage?: StorageAdapter;
}

export async function onboardingCompleted(uid: string, options: OnboardingCompletionOptions = {}): Promise<boolean> {
  requireUserId(uid);
  const user = await (options.storage ?? getStorage()).get<OnboardingUser>(userDoc(uid));
  return typeof user?.onboardingCompletedAt === 'string'
    || typeof user?.consents?.recommendations?.state === 'string'
    || user?.trust?.analyticsConsent === true;
}

/** Records it, once: a replay keeps the first instant. Refused for a deleted account (#772). */
export async function recordOnboardingCompleted(
  uid: string,
  options: OnboardingCompletionOptions & { at?: Date } = {},
): Promise<void> {
  requireUserId(uid);
  const at = (options.at ?? new Date()).toISOString();
  await (options.storage ?? getStorage()).runTransaction(async (tx) => {
    const user = await tx.get<OnboardingUser>(userDoc(uid));
    assertLiveAccount(user);
    if (typeof user?.onboardingCompletedAt === 'string') return;
    tx.merge<OnboardingUser>(userDoc(uid), { onboardingCompletedAt: at });
  });
}
