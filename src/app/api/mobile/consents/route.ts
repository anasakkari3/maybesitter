import { AccountUnavailableError, accountUnavailableResponse } from '../../../../../lib/account/accountLiveness';
import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../lib/auth/mobileAuth';
import { allConsentsView } from '../../../../../lib/consents/consentService';
import { onboardingCompleted, recordOnboardingCompleted } from '../../../../../lib/consents/onboardingCompletion';
import { RequestBodyTooLargeError, readJsonBody, requestBodyTooLargeResponse } from '../../../../../lib/net/requestBody';
import { mobileCaughtError, mobileError } from '../../../../../lib/services/mobile/response';

export const dynamic = 'force-dynamic';

/**
 * What this account has agreed to (UC-2.1, #161).
 *
 * The client renders from this and never from its own storage: the server is
 * the only place consent lives, so a device that was offline when somebody
 * revoked on another device shows the revocation as soon as it asks.
 *
 * `asked` distinguishes "declined" from "never asked", which is the difference
 * between showing the consent card and respecting an answer already given.
 *
 * Every consent the server knows about is answered here, not just the AI one
 * (UC-2.9, #170 added the recommendation question). One round trip, and the
 * onboarding screen cannot end up rendering one toggle from the server and
 * another from a guess. `currentVersion` is kept alongside `currentVersions`
 * so a client written against #161's shape keeps working.
 *
 * `onboardingCompleted` is not a consent: it is whether this account has
 * finished first run, which the phone's gate needs at the same moment
 * (`lib/consents/onboardingCompletion`).
 */
export async function GET(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  try {
    const [view, completed] = await Promise.all([allConsentsView(user.uid), onboardingCompleted(user.uid)]);
    return Response.json({
      ...view,
      currentVersion: view.currentVersions.aiProcessing,
      onboardingCompleted: completed,
    });
  } catch (error) {
    return mobileCaughtError(error, 'could not read consents', 500);
  }
}

/**
 * The phone saying first run is finished: `{ "onboardingCompleted": true }`.
 *
 * Only `true`. There is no way to un-finish it, and nothing here is an answer
 * to any consent question.
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  let body: { onboardingCompleted?: unknown } | null;
  try {
    body = await readJsonBody(request) as typeof body;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return mobileError('Invalid JSON request body');
  }
  if (body?.onboardingCompleted !== true) return mobileError('onboardingCompleted must be true');

  try {
    await recordOnboardingCompleted(user.uid);
    return Response.json({ success: true, onboardingCompleted: true });
  } catch (error) {
    if (error instanceof AccountUnavailableError) return accountUnavailableResponse();
    return mobileCaughtError(error, 'could not record onboarding', 500);
  }
}
