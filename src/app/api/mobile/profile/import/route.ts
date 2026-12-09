import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../lib/auth/mobileAuth';
import { getAiConsent } from '../../../../../../lib/consents/aiConsentService';
import { releaseDailyAction, reserveDailyAction } from '../../../../../../lib/llm/usageGuard';
import { moduleDisabledResponse } from '../../../../../../lib/services/mobile/moduleGate';
import {
  ImportTextTooLongError,
  PersonalizationBusyError,
  RefusedImportsLimitError,
  importAiContext,
} from '../../../../../../lib/services/mobile/aiContextImportService';
import { mobileError } from '../../../../../../lib/services/mobile/response';
import {
  MAX_IMPORTS_PER_DAY,
  MAX_REFUSED_IMPORTS_PER_DAY,
  isImportAssistant,
} from '../../../../../../src/profile/aiContextImportContracts';
import { RequestBodyTooLargeError, readJsonBody, requestBodyTooLargeResponse } from '../../../../../../lib/net/requestBody';
import { captureAppLocaleFrom } from '../../../../../../src/contracts/v1/captureContracts';

export const dynamic = 'force-dynamic';

/**
 * Reads a profile another AI assistant wrote about the user, and proposes what
 * of it MaybeSitter might remember.
 *
 * ── Consent is checked here, before the service is called ────────
 *
 * The provider would refuse anyway — the gate is what makes it the only route
 * to a model (#161). This asks first so the *client* gets `consent_required`
 * rather than an empty list, because those mean different things on the screen:
 * one offers to turn AI on, the other says there was nothing to bring over.
 * Zero Vertex calls either way.
 *
 * ── The daily cap is reserved last of the three refusals ─────────
 *
 * After consent and after the length check, so a refusal never spends one of
 * the three attempts a user gets. An import is a bootstrap: three in a day
 * covers "tried ChatGPT, then Claude, then fixed a bad paste", and a fourth is
 * a loop rather than a person.
 *
 * ── The paste is in the request and nowhere else ─────────────────
 *
 * Not echoed in the response, not stored on the proposal, not in the audit
 * line. What comes back is the candidates, which is what the user is about to
 * be asked about.
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await requireMobileUser(request);
  } catch (error) {
    return mobileAuthErrorResponse(error);
  }

  const disabled = moduleDisabledResponse('memory');
  if (disabled) return disabled;

  let body: { text?: unknown; assistant?: unknown; locale?: unknown };
  try {
    body = await readJsonBody(request) as typeof body;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return mobileError('Invalid JSON request body');
  }

  if (!isImportAssistant(body?.assistant)) {
    return Response.json(
      { success: false, error: 'unknown assistant', reason: 'invalid_assistant' },
      { status: 400 },
    );
  }

  if (await getAiConsent(user.uid) !== 'granted') {
    return Response.json(
      { success: false, error: 'AI processing has not been agreed to', reason: 'consent_required' },
      { status: 403 },
    );
  }

  const text = String(body?.text ?? '');
  if (tooLong(text)) return tooLongResponse();

  // Fails closed: an unreadable counter refuses rather than waves the call
  // through, which is what the guard does everywhere else.
  const reservedAt = new Date();
  const reservation = await reserveDailyAction(user.uid, 'ai_context_import', MAX_IMPORTS_PER_DAY, { now: reservedAt });
  if (reservation !== 'ok') return importLimitResponse();

  try {
    // The phone's UI language (owner request 2026-09-30): the candidates are written in it.
    const locale = captureAppLocaleFrom(body.locale);
    let refundable = false;
    let refused = false;
    const proposal = await importAiContext(user.uid, text, body.assistant, new Date(), {
      ...(locale ? { locale } : {}),
      onUnread: (beforeProvider) => { refundable = beforeProvider; },
      onRefused: () => { refused = true; },
      reserveRefusal: async () => await reserveDailyAction(
        user.uid, 'ai_context_import_refused', MAX_REFUSED_IMPORTS_PER_DAY, { now: reservedAt },
      ) === 'ok',
    });
    // Refused by the guard before the model (QA v3, V3-F26-03): nothing was
    // sent, so the attempt is given back, and `rejectedLine` says which line.
    if (refused) await releaseDailyAction(user.uid, 'ai_context_import', { now: reservedAt });
    // Refused before any request left (QA CA8.1): a cap, no model, the kill
    // switch. The attempt is given back, so a busy model cannot use up the
    // person's three imports for the day. A timeout or a malformed answer was
    // sent and may have been charged, so it keeps the reservation.
    if (proposal.degraded && refundable) await releaseDailyAction(user.uid, 'ai_context_import', { now: reservedAt });
    return Response.json({ success: true, ...proposal });
  } catch (error) {
    if (error instanceof ImportTextTooLongError) return tooLongResponse();
    // Past the day's refused imports (PR 902 review): the same "try tomorrow"
    // as the three-a-day limit, and the import it reserved is given back.
    if (error instanceof RefusedImportsLimitError) {
      await releaseDailyAction(user.uid, 'ai_context_import', { now: reservedAt });
      return importLimitResponse();
    }
    // A delete-all or a consent change held the personalization fence
    // (M5B2A-R33-001): nothing was saved; asking again works.
    if (error instanceof PersonalizationBusyError) {
      return Response.json({ success: false, error: 'personalization is changing', reason: 'personalization_busy' }, { status: 503 });
    }
    return mobileError(error instanceof Error ? error.message : 'could not read the profile', 500);
  }
}

/**
 * Checked here as well as in the service so the daily cap is never spent on a
 * paste that was always going to be refused.
 */
function importLimitResponse(): Response {
  return Response.json(
    {
      success: false,
      error: 'too many imports today',
      reason: 'import_rate_limited',
      maxPerDay: MAX_IMPORTS_PER_DAY,
    },
    { status: 429 },
  );
}

function tooLong(text: string): boolean {
  return Array.from(text.trim()).length > new ImportTextTooLongError().maxCharacters;
}

/**
 * 413, the same status the capture and share routes use for text that is too
 * long, so the client's existing mapping produces `InputTooLargeError` with the
 * number in it rather than a generic 400 this screen would have to special-case.
 */
function tooLongResponse(): Response {
  const error = new ImportTextTooLongError();
  return Response.json(
    { success: false, error: error.message, reason: 'import_too_long', maxCharacters: error.maxCharacters },
    { status: 413 },
  );
}
