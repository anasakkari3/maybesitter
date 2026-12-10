/**
 * "This account finished first run" (launch 2026-12-10).
 *
 * The phone used to read it off `recommendations.asked`. First run stopped
 * asking that question, so the server answers it outright: true once any of
 * the old answers exists, or once the phone has said so.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { getStorage, resetStorageForTests, setStorageForTests, userDoc } from '../../lib/storage/index.ts';
import { installFakeAuth, tokenFor, uidFor } from '../support/fakeAuth.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';
import { RECOMMENDATION_CONSENT_VERSION } from '../../src/contracts/v1/consentContracts.ts';
import { setRecommendationConsent } from '../../lib/consents/recommendationConsentService.ts';
import { recordOnboardingCompleted } from '../../lib/consents/onboardingCompletion.ts';
import { AccountUnavailableError } from '../../lib/account/accountLiveness.ts';
import { applyTrustAction } from '../../lib/pilot/pilotTrustStore.ts';
import { GET, POST } from '../../src/app/api/mobile/consents/route.ts';

const url = 'http://127.0.0.1:4321/api/mobile/consents';

async function withAccount(name: string, body: (uid: string) => Promise<void>): Promise<void> {
  const auth = installFakeAuth();
  setStorageForTests(createMemoryStorage());
  try {
    const uid = uidFor(name);
    await seedLiveAccount(uid);
    await body(uid);
  } finally {
    resetStorageForTests();
    auth.restore();
  }
}

async function view(uid: string): Promise<Record<string, any>> {
  const response = await GET(new Request(url, { headers: { authorization: `Bearer ${tokenFor(uid)}` } }));
  assert.equal(response.status, 200);
  return await response.json() as Record<string, any>;
}

function post(uid: string | null, body: string): Promise<Response> {
  return POST(new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(uid ? { authorization: `Bearer ${tokenFor(uid)}` } : {}) },
    body,
  }));
}

test('a fresh account has not finished onboarding', () => withAccount('OnbFresh', async (uid) => {
  assert.equal((await view(uid)).onboardingCompleted, false);
}));

test('an old answer to the recommendation question counts, yes or no', async () => {
  for (const state of ['granted', 'declined'] as const) {
    await withAccount(`OnbOld${state}`, async (uid) => {
      await setRecommendationConsent(uid, { state, version: RECOMMENDATION_CONSENT_VERSION });
      assert.equal((await view(uid)).onboardingCompleted, true);
    });
  }
});

test('an account that turned usage analytics on counts', () => withAccount('OnbAnalytics', async (uid) => {
  await applyTrustAction(uid, { type: 'set_analytics_consent', granted: true, at: new Date().toISOString() });
  assert.equal((await view(uid)).onboardingCompleted, true);
}));

test('the phone records it once, for the caller, and no consent is invented by it', () => withAccount('OnbMark', async (uid) => {
  const other = uidFor('OnbOther');
  await seedLiveAccount(other);
  const response = await post(uid, JSON.stringify({ onboardingCompleted: true, uid: other }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, onboardingCompleted: true });

  const after = await view(uid);
  assert.equal(after.onboardingCompleted, true);
  assert.equal(after.recommendations.asked, false, 'finishing first run answered the consent question');
  assert.equal((await view(other)).onboardingCompleted, false, 'the body chose the account');

  const first = (await getStorage().get<any>(userDoc(uid))).onboardingCompletedAt;
  assert.equal((await post(uid, JSON.stringify({ onboardingCompleted: true }))).status, 200);
  assert.equal((await getStorage().get<any>(userDoc(uid))).onboardingCompletedAt, first, 'a replay moved the first instant');
}));

test('only `true` is accepted, and only from a signed-in caller', () => withAccount('OnbBad', async (uid) => {
  for (const body of ['{}', '{"onboardingCompleted":false}', '{"onboardingCompleted":"yes"}', 'null', '[]', 'not json']) {
    assert.equal((await post(uid, body)).status, 400, body);
  }
  assert.equal((await post(null, '{"onboardingCompleted":true}')).status, 401);
  assert.equal((await view(uid)).onboardingCompleted, false);
}));

test('a deleted account is never re-created by it', () => withAccount('OnbGone', async (uid) => {
  await getStorage().deleteTree(userDoc(uid));
  await assert.rejects(recordOnboardingCompleted(uid), AccountUnavailableError);
  assert.equal(await getStorage().get(userDoc(uid)), null);
}));
