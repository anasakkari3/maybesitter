import { apiRequest } from '../client';
import { featureCapabilitiesSchema, type FeatureCapabilities } from '../schemas/features';

type Bound = { asUid?: string; signal?: AbortSignal };

/**
 * Development and staging only: every product the local store (the iOS
 * simulator's StoreKit configuration, or the fake store in mock mode) holds
 * active now. The server replaces the account's local grants with exactly
 * this set and answers the whole feature list, the same body as
 * `GET /api/mobile/capabilities/features`.
 *
 * Production answers 404 `feature_unavailable` (a `FeatureUnavailableError`),
 * and so does any server without the local-store switch. Never retried: one
 * report per purchase or restore.
 */
export function syncLocalStorePurchases(productIds: readonly string[], options: Bound = {}): Promise<FeatureCapabilities> {
  return apiRequest('PUT', '/api/mobile/purchases/local-store', {
    body: { productIds: [...productIds] },
    schema: featureCapabilitiesSchema,
    ...(options.asUid !== undefined ? { asUid: options.asUid } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}
