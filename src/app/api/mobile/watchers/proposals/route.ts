import { AccountUnavailableError, accountUnavailableResponse } from '../../../../../../lib/account/accountLiveness';
import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../lib/auth/mobileAuth';
import { getRecommendationConsent } from '../../../../../../lib/consents/recommendationConsentService';
import { mobileError } from '../../../../../../lib/services/mobile/response';
import { listOpenWatcherProposals } from '../../../../../../lib/services/mobile/watcherProposalService';

export const dynamic = 'force-dynamic';

/**
 * The owner's open «اقترح التزام» proposals (QA CA6.1), newest first, at most
 * 20. Identifiers and the kind of watch only; the app writes the words.
 * The cards are suggestions, so they are listed only while the person's
 * suggestions are on: after «وقّف» they go, and the proposals stay undecided
 * for when suggestions come back (owner decision 2026-12-08).
 */
export async function GET(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }
  try {
    const suggestionsOn = await getRecommendationConsent(user.uid) === 'granted';
    const proposals = suggestionsOn ? await listOpenWatcherProposals(user.uid) : [];
    return Response.json({ success: true, proposals });
  } catch (error) {
    if (error instanceof AccountUnavailableError) return accountUnavailableResponse();
    console.error('[watchers] listing proposals failed', error instanceof Error ? error.name : 'unknown');
    return mobileError('could not list watcher proposals', 500);
  }
}
