import { mobileAuthErrorResponse, requireMobileUser } from '../../../../../../lib/auth/mobileAuth';
import { AccountUnavailableError, accountUnavailableResponse } from '../../../../../../lib/account/accountLiveness';
import { clientReadsTrial, featureCapabilities } from '../../../../../../lib/features/featureCapabilities';
import { localStoreGrantsAllowed } from '../../../../../../lib/features/entitlementSource';
import {
  StoreSourceConflictError,
  UnknownStoreProductError,
  syncLocalStoreGrants,
} from '../../../../../../lib/features/localStoreGrants';
import {
  RequestBodyTooLargeError,
  readJsonBody,
  requestBodyTooLargeResponse,
} from '../../../../../../lib/net/requestBody';

export const dynamic = 'force-dynamic';

/**
 * Development and staging only: the app reports every product its local store
 * (StoreKit configuration on the simulator, or the in-memory fake store) holds
 * active now, `{ productIds: string[] }`, and the account's local grants become
 * exactly that set. Answers the whole feature list, as the per-feature switch
 * does, so the screen redraws from one response.
 *
 * Wherever `localStoreGrantsAllowed` is false — production always — the route
 * answers the same 404 `feature_unavailable` a switched-off add-on route
 * answers, and reads nothing. See `lib/features/entitlementSource.ts`.
 */
export async function PUT(request: Request): Promise<Response> {
  let user;
  try { user = await requireMobileUser(request); } catch (error) { return mobileAuthErrorResponse(error); }
  if (!localStoreGrantsAllowed()) {
    return Response.json({ success: false, error: 'not found', reason: 'feature_unavailable' }, { status: 404 });
  }
  let body: unknown;
  try { body = await readJsonBody(request, { limitBytes: 2048 }); } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(error);
    return Response.json({ success: false, error: 'invalid body', reason: 'invalid_body' }, { status: 400 });
  }
  const productIds = (body as { productIds?: unknown } | null)?.productIds;
  if (!Array.isArray(productIds) || Object.keys(body as object).length !== 1) {
    return Response.json({ success: false, error: 'invalid body', reason: 'invalid_body' }, { status: 400 });
  }
  try {
    await syncLocalStoreGrants(user.uid, productIds);
  } catch (error) {
    if (error instanceof UnknownStoreProductError) {
      return Response.json({ success: false, error: 'unknown product', reason: 'unknown_product' }, { status: 400 });
    }
    if (error instanceof StoreSourceConflictError) {
      return Response.json({ success: false, error: 'store conflict', reason: 'store_conflict' }, { status: 409 });
    }
    if (error instanceof AccountUnavailableError) return accountUnavailableResponse();
    // Content-free: the error's class, never its message, an account or a product.
    console.warn(`[api/mobile/purchases] local_store_sync_failed error=${errorClass(error)}`);
    return Response.json({ success: false, error: 'service unavailable', reason: 'feature_gate_unavailable' }, { status: 503 });
  }
  return Response.json(await featureCapabilities(user.uid, {
    account: { trialEligibleEmail: user.trialEligibleEmail }, includeTrial: clientReadsTrial(request),
  }));
}

/** A class name is a code, not content; anything without a known shape is `unknown`. */
function errorClass(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'unknown';
}
