/**
 * Who gets a next step, and when (UC-2.9, #170).
 *
 * ── The two properties this file is for ──────────────────────────
 *
 *  1. The launch answer is read, never the closed pilot's flag — and since
 *     the owner decision of 2026-12-10 it is read as "on until turned off":
 *     an account that was never asked gets the card, and only a stored
 *     `declined` refuses. Nothing else is turned on by that (see the last
 *     section).
 *
 *  2. Quiet hours are a wall-clock window in the *user's* zone, and they wrap
 *     midnight. Reading 22:30–07:30 as a forward range suppresses the card all
 *     day and shows it all night, which is exactly inverted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import {
  isSilentRefusal,
  isWithinWindow,
  resolveNextStepAccess,
  stillRecordsDecision,
} from '../../lib/services/mobile/nextStepAccess.ts';
import {
  getRecommendationConsent,
  nextStepConsentAllows,
  recommendationGrantedIn,
  setRecommendationConsent,
} from '../../lib/consents/recommendationConsentService.ts';
import { allConsentsView } from '../../lib/consents/consentService.ts';
import { getStorage, userDoc } from '../../lib/storage/index.ts';
import { saveRoutineProfile } from '../../lib/services/mobile/routineProfileService.ts';
import { applyTrustAction } from '../../lib/pilot/pilotTrustStore.ts';
import { RECOMMENDATION_CONSENT_VERSION } from '../../src/contracts/v1/consentContracts.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

/**
 * The decision alone. `resolveNextStepAccess` also returns the trust record it
 * read, so its callers do not read it a second time and get a different
 * answer; these tests are about the decision, not about that record.
 */
function decisionOf(access: { allowed: boolean; reason: string }) {
  return { allowed: access.allowed, reason: access.reason };
}

const UID = 'NextStepUser';
const AT = new Date('2026-09-13T09:00:00.000Z');

let previous: Record<string, string | undefined> = {};

async function begin(flags: Record<string, string> = {}): Promise<void> {
  setStorageForTests(createMemoryStorage());
  previous = {
    MAYBESITTER_FEATURE_RECOMMENDATION: process.env.MAYBESITTER_FEATURE_RECOMMENDATION,
    MAYBESITTER_KILL_SWITCH_RECOMMENDATION: process.env.MAYBESITTER_KILL_SWITCH_RECOMMENDATION,
  };
  process.env.MAYBESITTER_FEATURE_RECOMMENDATION = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_RECOMMENDATION = 'false';
  for (const [key, value] of Object.entries(flags)) process.env[key] = value;
  // Live accounts, as authentication leaves them: the writers these tests
  // drive directly re-read the account deletion fence (#772).
  await seedLiveAccount(UID);
}

function end(): void {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStorageForTests();
}

async function grant(): Promise<void> {
  await setRecommendationConsent(UID, { state: 'granted', version: RECOMMENDATION_CONSENT_VERSION });
}

const ROUTINE = {
  timezone: 'Asia/Jerusalem',
  sleepWindow: null,
  focusWindows: [],
  fixedCommitmentWindows: [],
  preferredReminderIntensity: 'softAwareness' as const,
  quietHours: { start: '22:30', end: '07:30' },
  surveySkipped: false,
};

// ── The consent that is read ─────────────────────────────────────

test('a fresh account was never asked, and gets the card (owner decision 2026-12-10)', async () => {
  await begin();
  try {
    assert.deepEqual(decisionOf(await resolveNextStepAccess(UID, AT)), { allowed: true, reason: 'authorized' });
  } finally {
    end();
  }
});

test('an explicit yes keeps it open, whatever the closed pilot flag says', async () => {
  await begin();
  try {
    // The pilot flag stays false, which is its default for everybody. If this
    // gate read it, the feature would be invisible to every consenting user.
    await grant();
    assert.deepEqual(decisionOf(await resolveNextStepAccess(UID, AT)), { allowed: true, reason: 'authorized' });
  } finally {
    end();
  }
});

test('the pilot flag does not outvote an explicit no', async () => {
  await begin();
  try {
    await setRecommendationConsent(UID, { state: 'declined', version: RECOMMENDATION_CONSENT_VERSION });
    await applyTrustAction(UID, { type: 'set_recommendation_consent', granted: true, at: AT.toISOString() });
    // Consented to the *pilot*, and said no to the launch question. No card.
    assert.deepEqual(decisionOf(await resolveNextStepAccess(UID, AT)), { allowed: false, reason: 'consent_required' });
  } finally {
    end();
  }
});

test('withdrawing it closes the card again', async () => {
  await begin();
  try {
    await grant();
    await setRecommendationConsent(UID, { state: 'declined', version: RECOMMENDATION_CONSENT_VERSION });
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'consent_required');
  } finally {
    end();
  }
});

// ── The gates, in order ──────────────────────────────────────────

test('the feature flag and the kill switch each close it', async () => {
  await begin({ MAYBESITTER_FEATURE_RECOMMENDATION: 'false' });
  try {
    await grant();
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'feature_disabled');
  } finally {
    end();
  }

  await begin({ MAYBESITTER_KILL_SWITCH_RECOMMENDATION: 'true' });
  try {
    await grant();
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'kill_switch_active');
  } finally {
    end();
  }
});

test('a revoked or deleted account is refused before any flag is consulted', async () => {
  // The two states where the user told us to stop. No flag speaks over that,
  // so the kill switch being *off* must not turn a revocation into access.
  await begin();
  try {
    await grant();
    await applyTrustAction(UID, { type: 'revoke', at: AT.toISOString() });
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'revoked');
  } finally {
    end();
  }
});

test('quiet mode closes it, whatever the schedule says', async () => {
  await begin();
  try {
    await grant();
    await applyTrustAction(UID, { type: 'set_quiet_mode', enabled: true, at: AT.toISOString() });
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'quiet_mode');
  } finally {
    end();
  }
});

// ── Quiet hours ──────────────────────────────────────────────────

test('no card inside the user’s own quiet window', async () => {
  await begin();
  try {
    await grant();
    await saveRoutineProfile(UID, ROUTINE, '2026-09-13T09:00:00.000Z');
    // 23:00 in Jerusalem is 20:00 UTC.
    const atNight = new Date('2026-09-13T20:00:00.000Z');
    assert.deepEqual(decisionOf(await resolveNextStepAccess(UID, atNight)), { allowed: false, reason: 'quiet_hours' });
  } finally {
    end();
  }
});

test('a card again once the window ends', async () => {
  await begin();
  try {
    await grant();
    await saveRoutineProfile(UID, ROUTINE, '2026-09-13T09:00:00.000Z');
    // 08:00 in Jerusalem is 05:00 UTC — past the 07:30 end.
    assert.equal((await resolveNextStepAccess(UID, new Date('2026-09-13T05:00:00.000Z'))).allowed, true);
  } finally {
    end();
  }
});

test('the window is read in the user’s zone, not the server’s', async () => {
  await begin();
  try {
    await grant();
    await saveRoutineProfile(UID, { ...ROUTINE, timezone: 'America/New_York' }, '2026-09-13T09:00:00.000Z');
    // 23:00 in New York is 03:00 UTC the next day. A server reading its own
    // clock would see 03:00 — inside the window by luck — so this checks the
    // other direction too: 23:00 UTC is 19:00 in New York, and not quiet.
    assert.equal((await resolveNextStepAccess(UID, new Date('2026-09-14T03:00:00.000Z'))).reason, 'quiet_hours');
    assert.equal((await resolveNextStepAccess(UID, new Date('2026-09-13T23:00:00.000Z'))).allowed, true);
  } finally {
    end();
  }
});

test('an account with no routine has no quiet hours', async () => {
  await begin();
  try {
    await grant();
    assert.equal((await resolveNextStepAccess(UID, new Date('2026-09-13T20:00:00.000Z'))).allowed, true);
  } finally {
    end();
  }
});

// ── The window arithmetic ────────────────────────────────────────

test('a window that wraps midnight is read as the night, not as nothing', () => {
  const night = { start: '22:30', end: '07:30' };
  const inside = ['2026-09-13T20:00:00.000Z', '2026-09-13T21:00:00.000Z', '2026-09-13T04:00:00.000Z'];
  const outside = ['2026-09-13T06:00:00.000Z', '2026-09-13T12:00:00.000Z', '2026-09-13T19:00:00.000Z'];
  for (const at of inside) {
    assert.equal(isWithinWindow(night, new Date(at), 'Asia/Jerusalem'), true, `${at} should be quiet`);
  }
  for (const at of outside) {
    assert.equal(isWithinWindow(night, new Date(at), 'Asia/Jerusalem'), false, `${at} should not be quiet`);
  }
});

test('a same-day window is read forwards', () => {
  const day = { start: '09:00', end: '17:00' };
  // 12:00 Jerusalem is 09:00 UTC; 20:00 Jerusalem is 17:00 UTC.
  assert.equal(isWithinWindow(day, new Date('2026-09-13T09:00:00.000Z'), 'Asia/Jerusalem'), true);
  assert.equal(isWithinWindow(day, new Date('2026-09-13T17:00:00.000Z'), 'Asia/Jerusalem'), false);
});

test('the start is inside the window and the end is outside it', () => {
  // Half-open, so two adjacent windows cannot both claim the same minute.
  const window = { start: '22:30', end: '07:30' };
  assert.equal(isWithinWindow(window, new Date('2026-09-13T19:30:00.000Z'), 'Asia/Jerusalem'), true);
  assert.equal(isWithinWindow(window, new Date('2026-09-13T04:30:00.000Z'), 'Asia/Jerusalem'), false);
});

test('a malformed window is not a quiet window', () => {
  // Refusing to suppress is the safe direction: the worst case is a card
  // somebody did not want, not silence they cannot explain.
  assert.equal(isWithinWindow({ start: '25:00', end: '07:30' }, AT, 'UTC'), false);
  assert.equal(isWithinWindow({ start: 'nonsense', end: '07:30' }, AT, 'UTC'), false);
});

// ── Default-on is the next step's alone ──────────────────────────

/**
 * The access matrix (owner decision 2026-12-10). "Never asked" opens the next
 * step and nothing else: the strict readers (Gmail proposals, proactive
 * suggestions) still want an explicit yes, and the phone can still tell the
 * three states apart.
 */
test('never asked, granted, declined: what each one opens, and what the phone is told', async () => {
  const matrix = [
    { answer: null, nextStep: true, strict: false, view: { state: 'declined', asked: false } },
    { answer: 'granted', nextStep: true, strict: true, view: { state: 'granted', asked: true } },
    { answer: 'declined', nextStep: false, strict: false, view: { state: 'declined', asked: true } },
  ] as const;
  for (const row of matrix) {
    await begin();
    try {
      if (row.answer) await setRecommendationConsent(UID, { state: row.answer, version: RECOMMENDATION_CONSENT_VERSION });
      const label = String(row.answer);
      assert.equal((await resolveNextStepAccess(UID, AT)).allowed, row.nextStep, `${label}: next step`);
      assert.equal(await nextStepConsentAllows(UID), row.nextStep, `${label}: the rule itself`);
      assert.equal(await getRecommendationConsent(UID) === 'granted', row.strict, `${label}: strict read`);
      assert.equal(recommendationGrantedIn(await getStorage().get(userDoc(UID))), row.strict, `${label}: strict read in a transaction`);
      const { state, asked } = (await allConsentsView(UID)).recommendations;
      assert.deepEqual({ state, asked }, row.view, `${label}: the phone's view`);
    } finally {
      end();
    }
  }
});

test('an answer to words this server no longer recognises is not a yes', async () => {
  await begin();
  try {
    await getStorage().runTransaction(async (tx) => {
      tx.merge(userDoc(UID), { consents: { recommendations: { state: 'granted', version: 'rec-consent-v0', changedAt: AT.toISOString() } } });
    });
    assert.equal((await resolveNextStepAccess(UID, AT)).reason, 'consent_required');
  } finally {
    end();
  }
});

// ── Which refusals the user is told about ────────────────────────

/**
 * A thrown kill switch is silent on the screen and still refuses a write
 * (UC-2.9, #170).
 *
 * It used to answer 403, which `QueryBoundary` renders as "something went
 * wrong" **with a Retry button** — on the home screen, for every user, during
 * the incident the switch was thrown for. The card must simply not be there.
 *
 * Silent is not the same as permitted, though, and the two predicates are
 * separate for that reason: a decision is a write, `done` completes a
 * commitment, and accepting taps against a card nobody should be seeing would
 * leave the switch half thrown.
 */
test('a thrown kill switch hides the card instead of reporting a failure', () => {
  assert.equal(isSilentRefusal('kill_switch_active'), true);
});

test('a thrown kill switch still refuses to record a decision', () => {
  assert.equal(stillRecordsDecision('kill_switch_active'), false);
});

test('quiet still records a decision the user already made', () => {
  // A card can be on screen when quiet hours begin. Refusing the tap that
  // follows throws away a choice about a suggestion they were legitimately
  // shown; recording it speaks to nobody.
  for (const reason of ['quiet_hours', 'quiet_mode'] as const) {
    assert.equal(isSilentRefusal(reason), true, reason);
    assert.equal(stillRecordsDecision(reason), true, reason);
  }
});

test('every other refusal is still an error the client must show', () => {
  // `feature_disabled` is "not shipped here" and has its own screen;
  // `consent_required`, `revoked` and `deleted` each have one too. Silencing
  // any of them would hide a state the product has words for.
  for (const reason of ['feature_disabled', 'consent_required', 'revoked', 'deleted'] as const) {
    assert.equal(isSilentRefusal(reason), false, reason);
    assert.equal(stillRecordsDecision(reason), false, reason);
  }
});
