/**
 * Whether this account wants a suggested next step (UC-2.9, #170).
 *
 * The rules live in `lib/consents/consentService`, shared with UC-2.1 (#161)'s
 * AI consent and parametrised by `RECOMMENDATION_CONSENT`. This file is the
 * named seam, for the same reason `aiConsentService` is one: the access check
 * in `lib/recommendation/launchAccess` should import a function whose name says
 * which question it is asking, not pass a contract object around.
 *
 * ── Not the same thing as the pilot trust flag ───────────────────
 *
 * `PilotTrustState.recommendationConsent` already exists and already means
 * something adjacent. It stays where it is and keeps meaning what it meant:
 * it is the *closed pilot's* admission control, reached only behind
 * `pilotModeEnabled()`. This is the launch consent, asked of everybody, stored
 * beside the AI answer, and versioned against the words the user was actually
 * shown. Reading one where the other was meant is the mistake worth naming, so
 * they are deliberately not merged and deliberately not made to shadow each
 * other.
 *
 * ── Not the same thing as AI consent either ──────────────────────
 *
 * Granting this permits MaybeSitter to choose what to put in front of you
 * using your own data and first-party rules; it permits nothing to be sent
 * anywhere. The small step (launch 2026-12-10) does send the commitment's
 * title to the model, and goes through the AI gate for it, never through this
 * answer. A user may reasonably want either consent without the other, and
 * neither may be inferred from the other.
 *
 * ── The next step is on until it is turned off ───────────────────
 *
 * Owner decision 2026-12-10. For the next step alone, "never asked" is
 * allowed and only a stored `declined` refuses (`nextStepConsentAllows`);
 * the app shows a disclosure line and a switch instead of a question. Every
 * other caller — proactive suggestions, Gmail — still requires the explicit
 * grant, and reads `getRecommendationConsent` / `recommendationGrantedIn`,
 * which are unchanged. So a caller has to say by name which of the two rules
 * it wants.
 */
import {
  RECOMMENDATION_CONSENT,
  RECOMMENDATION_CONSENT_VERSION,
  type ConsentRecord,
  type ConsentState,
} from '../../src/contracts/v1/consentContracts';
import {
  consentViewFor,
  getConsent,
  readConsent,
  setConsent,
  setConsentWhile,
  type ConsentOptions,
  type ConsentView,
  type SetConsentInput,
} from './consentService';

export async function readRecommendationConsent(
  uid: string,
  options: ConsentOptions = {},
): Promise<ConsentRecord | null> {
  return readConsent(RECOMMENDATION_CONSENT, uid, options);
}

/**
 * Whether the next step may be shown: yes, unless this account said no.
 *
 * For the next step only (owner decision 2026-12-10, see the header). An
 * answer to a version this server no longer recognises reads as declined, as
 * everywhere: it is what the Settings switch shows for it too.
 */
export async function nextStepConsentAllows(uid: string, options: ConsentOptions = {}): Promise<boolean> {
  const record = await readRecommendationConsent(uid, options);
  return record === null || record.state === 'granted';
}

/**
 * Granted, or declined, strictly: a fresh account has never been asked, so it
 * is declined. Every caller but the next step's own gate.
 */
export async function getRecommendationConsent(
  uid: string,
  options: ConsentOptions = {},
): Promise<ConsentState> {
  return getConsent(RECOMMENDATION_CONSENT, uid, options);
}

export async function setRecommendationConsent(
  uid: string,
  input: SetConsentInput,
  options: ConsentOptions = {},
): Promise<ConsentRecord> {
  return setConsent(RECOMMENDATION_CONSENT, uid, input, options);
}

/**
 * `setRecommendationConsent`, written only while `accepts` holds for the
 * account's document in the same transaction; null when it did not. For
 * «رجّع حسابي», whose decline must not land once the account is live again.
 */
export async function setRecommendationConsentWhile(
  uid: string,
  input: SetConsentInput,
  accepts: (user: unknown) => boolean,
  options: ConsentOptions = {},
): Promise<ConsentRecord | null> {
  return setConsentWhile(RECOMMENDATION_CONSENT, uid, input, accepts, options);
}

export async function recommendationConsentView(
  uid: string,
  options: ConsentOptions = {},
): Promise<ConsentView> {
  return consentViewFor(RECOMMENDATION_CONSENT, uid, options);
}

/**
 * The same yes/no as `getRecommendationConsent`, from a user document already
 * read — inside a caller's transaction, where `getConsent`'s own read cannot
 * go (review of #873: the Gmail proposal step re-checks it at commit). Granted
 * only at a version this server still recognises, exactly as `readConsent`.
 */
export function recommendationGrantedIn(user: unknown): boolean {
  const record = (user as { consents?: Record<string, { state?: unknown; version?: unknown } | undefined> } | null)
    ?.consents?.[RECOMMENDATION_CONSENT.key];
  return record?.state === 'granted' && RECOMMENDATION_CONSENT.isSupportedVersion(record.version);
}

export { RECOMMENDATION_CONSENT_VERSION };
