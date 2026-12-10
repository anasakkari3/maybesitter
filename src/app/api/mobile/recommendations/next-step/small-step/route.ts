import { mobilePilotErrorResponse, requestMobileSmallStep } from '../../../../../../../lib/services/mobile/pilotService';
import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../../lib/auth/mobileAuth';
import { RequestBodyTooLargeError, readJsonBody, requestBodyTooLargeResponse } from '../../../../../../../lib/net/requestBody';

export const dynamic = 'force-dynamic';

/**
 * The small step of the recommended commitment (launch 2026-12-10).
 *
 * Body `{ commitmentId, action: 'ensure' | 'smaller' | 'done', stepId?, locale }`.
 * A model that cannot answer is a 200 with `reason: 'unavailable'`, never an
 * error: the card then shows the commitment's own title.
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return mobilePilotErrorResponse(new Error('Invalid JSON request body'));
  }

  try {
    return Response.json(await requestMobileSmallStep(user.uid, body));
  } catch (error) {
    return mobilePilotErrorResponse(error);
  }
}
