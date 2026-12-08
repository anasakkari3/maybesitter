import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../lib/auth/mobileAuth';
import { mobilePilotErrorResponse, resumeRevokedAccount } from '../../../../../../lib/services/mobile/pilotService';
import { icsConsentOf } from '../../../../../../lib/pilot/closedPilotControls';

export const dynamic = 'force-dynamic';

/**
 * «رجّع حسابي» — bring back an account the old «وقّف» locked (QA v3).
 *
 * `allowRevoked`: this is the one route whose whole point is a revoked
 * account; every other route still refuses one. `forceRevocationCheck`: it
 * changes what the account may do, so revocation state is read now, not off
 * the 60 s cache. A deleted account is still refused by the guard.
 *
 * No body is read. The account is the verified token's and nobody else's: a
 * field naming another account would be the one thing never to trust here.
 *
 * The answer has the trust route's shape, links switch answered: a resume
 * clears the links' own answer (null), so they follow the calendar's again,
 * and the app is told the result, as `GET /pilot/trust` tells it.
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request, { forceRevocationCheck: true, allowRevoked: true });
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  try {
    const resumed = await resumeRevokedAccount(user.uid);
    return Response.json({ ...resumed, trust: { ...resumed.trust, icsConsent: icsConsentOf(resumed.trust) } });
  } catch (error) {
    return mobilePilotErrorResponse(error);
  }
}
