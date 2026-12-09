/**
 * The gate as an add-on route uses it, at the point the route would start
 * spending or showing the add-on.
 *
 * ── The same 404 a switched-off module answers ───────────────────
 *
 * A locked add-on answers exactly what `moduleDisabledResponse` answers —
 * 404 `reason: 'feature_unavailable'` — because every installed app already
 * hides that surface on it (`FeatureUnavailableError`). An app that has never
 * heard of add-ons degrades the same way a new one does. The extra `feature`
 * field tells a new app which add-on to offer.
 *
 * A spent budget is not answered here: the model providers refuse that call
 * with the monthly quota (`cost_cap:user_monthly`), which the route's existing
 * quota handling already turns into words. An unreadable gate is a 503: the
 * server does not know, which is not the same as "you do not have it".
 *
 * The route passes the signed-in user, not just the uid: the gate's read of
 * the account then starts a missing first-month trial under `enforce`
 * (`firstMonthTrial.ts`), so the month does not wait for a visit to Settings.
 */
import type { FeatureId } from './catalog';
import { decideFeature, refuses, type GateOptions } from './featureGate';

export async function featureLockedResponse(
  user: { readonly uid: string; readonly trialEligibleEmail: boolean },
  feature: FeatureId,
  options: GateOptions = {},
): Promise<Response | undefined> {
  // The signed-in account goes with the read, so an add-on route is also where
  // the first-month trial starts for someone who never opened «الميزات».
  const decision = await decideFeature(user.uid, feature, { ...options, account: { trialEligibleEmail: user.trialEligibleEmail } });
  if (!refuses(decision)) return undefined;
  if (decision.reason === 'not_entitled' || decision.reason === 'user_off') {
    return Response.json(
      { success: false, error: 'not found', reason: 'feature_unavailable', feature },
      { status: 404 },
    );
  }
  if (decision.reason === 'gate_unavailable') {
    return Response.json(
      { success: false, error: 'service unavailable', reason: 'feature_gate_unavailable' },
      { status: 503 },
    );
  }
  return undefined;
}
