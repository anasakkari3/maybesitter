/**
 * The first month free (owner decision, 2026-12-09): a server-owned trial that
 * starts once per eligible account (verified email, or a Google/Apple
 * sign-in), only under the gate's `enforce`, covers every add-on (Gmail at its
 * light tier) for 30 days on the server clock, combines with purchases by
 * union, is trusted in every environment, and never lifts a cost ceiling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { projectRevenueCatEntitlements } from '../../lib/integrations/revenuecat/entitlements.ts';
import {
  readAccountFeatureState,
  saveEntitlementProjection,
  type StoredEntitlements,
} from '../../lib/features/accountFeatures.ts';
import {
  FIRST_MONTH_TRIAL_SOURCE,
  localStoreGrantRefusal,
  trustedEntitlementProviders,
} from '../../lib/features/entitlementSource.ts';
import { decideFeature, holdFeatureSpend, refuses, startTrialAtSignUp } from '../../lib/features/featureGate.ts';
import { trialEligibleEmailFromToken } from '../../lib/auth/tokenVerifier.ts';
import type { StorageAdapter } from '../../lib/storage/storageAdapter.ts';
import { featureCapabilities } from '../../lib/features/featureCapabilities.ts';
import {
  FIRST_MONTH_TRIAL_DAYS,
  TRIAL_GRANTS,
  startFirstMonthTrial,
  trialActive,
  trialPath,
  trialStatus,
  type StoredTrial,
} from '../../lib/features/firstMonthTrial.ts';
import { GRANT_IDS } from '../../lib/features/catalog.ts';
import { recordFeatureSpend } from '../../lib/features/spendLedger.ts';
import { centsToNanoUsd } from '../../lib/features/pricing.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const START = new Date('2026-12-09T10:00:00.000Z');
const DAY = 86_400_000;
const day = (n: number) => new Date(START.getTime() + n * DAY);
const ENFORCE = { MAYBESITTER_ADDON_GATE_MODE: 'enforce' } as const;
const PRODUCTION = { ...ENFORCE, MAYBESITTER_ENV: 'production' } as const;
const SHADOW = { MAYBESITTER_ADDON_GATE_MODE: 'shadow' } as const;
const EMAIL = { trialEligibleEmail: true } as const;

/** The same storage, except that every transaction fails (reads still work). */
function failingTransactions(storage: StorageAdapter): StorageAdapter {
  return new Proxy(storage, {
    get(target, key, receiver) {
      if (key === 'runTransaction') {
        return async () => { throw Object.assign(new Error('transactions unavailable'), { name: 'StorageUnavailable' }); };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const [info, warn, error] = [console.info, console.warn, console.error];
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
  try { return await run(); } finally { console.info = info; console.warn = warn; console.error = error; }
}

async function account(uid = 'u1') {
  const storage = createMemoryStorage();
  await seedLiveAccount(uid, storage);
  return storage;
}

function revenuecat(ids: string[], expiresAt = '2027-03-01T00:00:00.000Z') {
  return projectRevenueCatEntitlements({
    scopeId: 'u1', fetchedAt: START.toISOString(), now: START.toISOString(),
    entitlements: ids.map(entitlementId => ({
      entitlementId, isActive: true, expiresAt, willRenew: true, billingIssueDetectedAt: null, verification: 'verified' as const,
    })),
  });
}

test('the trial is 30 days and covers every grant the catalog sells, Gmail at its light tier', () => {
  assert.equal(FIRST_MONTH_TRIAL_DAYS, 30);
  assert.deepEqual([...TRIAL_GRANTS].sort(), GRANT_IDS.filter(grant => grant !== 'gmail_full').sort());
  assert.equal(TRIAL_GRANTS.includes('gmail_light'), true);
  assert.equal(TRIAL_GRANTS.includes('gmail_full'), false);
});

test('Gmail reading opens on the light budget during the trial, never the full one', async () => {
  const storage = await account();
  await startFirstMonthTrial('u1', EMAIL, { storage, now: START });
  const gmail = await decideFeature('u1', 'gmail_reading', { storage, env: ENFORCE, now: day(1) });
  assert.deepEqual([gmail.allowed, gmail.reason, gmail.monthlyBudgetCents], [true, 'entitled', 135]);
});

test('the gate read for a signed-in account starts the trial; a job or provider read never does', async () => {
  const storage = await account();
  // A job or a provider: no account, so nothing starts and the paid-only add-on stays closed.
  const job = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: START }));
  assert.deepEqual([job.allowed, job.reason], [false, 'not_entitled']);
  assert.equal(await storage.get(trialPath('u1')), null);
  // Gate off: nothing is read, so nothing starts.
  await decideFeature('u1', 'memory_translation', { storage, env: {}, now: START, account: EMAIL });
  assert.equal(await storage.get(trialPath('u1')), null);
  // Shadow refuses nothing: starting the month there would burn it, so nothing starts.
  await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: SHADOW, now: START, account: EMAIL }));
  await quietly(() => holdFeatureSpend('u1', 'goal_plans', 1_000, { storage, env: SHADOW, now: START, account: EMAIL }));
  assert.equal(await storage.get(trialPath('u1')), null);
  // No email: nothing starts.
  await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: START, account: { trialEligibleEmail: false } }));
  assert.equal(await storage.get(trialPath('u1')), null);
  // A signed-in account with an email: the same read starts it and grants at once.
  const route = await decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: START, account: EMAIL });
  assert.deepEqual([route.allowed, route.reason], [true, 'entitled']);
  assert.equal((await storage.get<StoredTrial>(trialPath('u1')))?.startedAt, START.toISOString());
  // And never moves it on a later read.
  await decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: day(5), account: EMAIL });
  assert.equal((await storage.get<StoredTrial>(trialPath('u1')))?.startedAt, START.toISOString());
});

test('it starts once: a later read never moves or extends the start', async () => {
  const storage = await account();
  const first = await startFirstMonthTrial('u1', EMAIL, { storage, now: START });
  assert.deepEqual(first, { v: 1, startedAt: START.toISOString() });
  const later = await startFirstMonthTrial('u1', EMAIL, { storage, now: day(45) });
  assert.equal(later?.startedAt, START.toISOString());
  assert.equal((await storage.get<StoredTrial>(trialPath('u1')))?.startedAt, START.toISOString());
});

test('two concurrent first reads commit one start, and both answer it', async () => {
  const storage = await account();
  const results = await Promise.all([
    startFirstMonthTrial('u1', EMAIL, { storage, now: START }),
    startFirstMonthTrial('u1', EMAIL, { storage, now: day(3) }),
  ]);
  const stored = await storage.get<StoredTrial>(trialPath('u1'));
  assert.ok(stored);
  assert.ok([START.toISOString(), day(3).toISOString()].includes(stored.startedAt));
  // Whichever committed first, the other read found it and wrote nothing.
  assert.deepEqual(results.map(result => result?.startedAt), [stored.startedAt, stored.startedAt]);
});

test('a sign-in without an email gets no trial, and nothing is stored', async () => {
  const storage = await account();
  assert.equal(await startFirstMonthTrial('u1', { trialEligibleEmail: false }, { storage, now: START }), null);
  assert.equal(await storage.get(trialPath('u1')), null);
  const decision = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: START }));
  assert.deepEqual([decision.allowed, decision.reason], [false, 'not_entitled']);
  const body = await quietly(() => featureCapabilities('u1', {
    storage, env: ENFORCE, now: START, account: { trialEligibleEmail: false }, includeTrial: true,
  }));
  assert.equal(body.trial, null);
});

test('a deleted account does not get a trial document written under it', async () => {
  const storage = createMemoryStorage();
  await assert.rejects(startFirstMonthTrial('gone', EMAIL, { storage, now: START }), { name: 'AccountUnavailableError' });
  assert.equal(await storage.get(trialPath('gone')), null);
});

test('day 29 is inside the trial, day 30 and day 31 are not (server clock)', async () => {
  const storage = await account();
  await startFirstMonthTrial('u1', EMAIL, { storage, now: START });
  const at = (now: Date) => quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now }));

  const day29 = await at(day(29));
  assert.deepEqual([day29.allowed, day29.reason, day29.monthlyBudgetCents], [true, 'entitled', 20]);
  assert.equal((await readAccountFeatureState('u1', { storage, env: ENFORCE, now: day(29) })).grants.has('memory_plus'), true);

  assert.equal(trialActive({ v: 1, startedAt: START.toISOString() }, new Date(day(30).getTime() - 1)), true);
  assert.equal(trialActive({ v: 1, startedAt: START.toISOString() }, day(30)), false);

  const day31 = await at(day(31));
  assert.deepEqual([day31.allowed, day31.reason, refuses(day31)], [false, 'not_entitled', true]);
  assert.equal((await readAccountFeatureState('u1', { storage, env: ENFORCE, now: day(31) })).grants.has('memory_plus'), false);
});

test('the app is told active, the end and the days left, all from the server clock', () => {
  const stored: StoredTrial = { v: 1, startedAt: START.toISOString() };
  const ends = day(30).toISOString();
  assert.deepEqual(trialStatus(stored, START), { active: true, endsAt: ends, daysLeft: 30 });
  assert.deepEqual(trialStatus(stored, new Date(day(18).getTime() + 3_600_000)), { active: true, endsAt: ends, daysLeft: 12 });
  assert.deepEqual(trialStatus(stored, new Date(day(30).getTime() - 3_600_000)), { active: true, endsAt: ends, daysLeft: 1 });
  assert.deepEqual(trialStatus(stored, day(31)), { active: false, endsAt: ends, daysLeft: 0 });
  assert.equal(trialStatus(null, START), null);
});

test('purchase OR trial: during the trial everything opens; after it, what was bought still counts', async () => {
  const storage = await account();
  await saveEntitlementProjection('u1', revenuecat(['goal_plans']), { storage, now: START });
  await startFirstMonthTrial('u1', EMAIL, { storage, now: START });

  const during = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: day(10) }));
  assert.deepEqual([during.allowed, during.reason], [true, 'entitled']);
  const goalDuring = await decideFeature('u1', 'goal_plans', { storage, env: ENFORCE, now: day(10) });
  assert.deepEqual([goalDuring.allowed, goalDuring.monthlyBudgetCents], [true, 30]);

  const goalAfter = await decideFeature('u1', 'goal_plans', { storage, env: ENFORCE, now: day(40) });
  assert.deepEqual([goalAfter.allowed, goalAfter.reason, goalAfter.monthlyBudgetCents], [true, 'entitled', 30]);
  const translationAfter = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: day(40) }));
  assert.deepEqual([translationAfter.allowed, translationAfter.reason], [false, 'not_entitled']);
  // Back on the free allowance once the trial ends, for what was never bought.
  const gmailAfter = await decideFeature('u1', 'gmail_reading', { storage, env: ENFORCE, now: day(40) });
  assert.deepEqual([gmailAfter.reason, gmailAfter.monthlyBudgetCents], ['free_allowance', 15]);
});

test('production trusts the trial, and still not local_store', async () => {
  assert.deepEqual(Array.from(trustedEntitlementProviders({ MAYBESITTER_ENV: 'production' })), ['revenuecat']);
  assert.equal(localStoreGrantRefusal({ MAYBESITTER_LOCAL_STORE_GRANTS: 'on', MAYBESITTER_ENV: 'production' }), 'production');

  const storage = await account();
  const local: StoredEntitlements = {
    v: 1, updatedAt: START.toISOString(),
    projection: {
      provider: 'local_store', scopeId: 'u1', fetchedAt: START.toISOString(),
      entitlements: [{ entitlementId: 'memory_plus', status: 'active', expiresAt: '2027-03-01T00:00:00.000Z', willRenew: true }],
    },
  };
  await storage.set(`users/u1/features/entitlements`, local);
  const untrusted = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: PRODUCTION, now: START }));
  assert.deepEqual([untrusted.allowed, untrusted.reason], [false, 'not_entitled']);

  await startFirstMonthTrial('u1', EMAIL, { storage, now: START });
  const trial = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: PRODUCTION, now: day(1) }));
  assert.deepEqual([trial.allowed, trial.reason], [true, 'entitled']);
  // The local_store projection still grants nothing once the trial is over.
  const after = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: PRODUCTION, now: day(31) }));
  assert.deepEqual([after.allowed, after.reason], [false, 'not_entitled']);
});

test('a projection that names the trial as its provider grants nothing, anywhere', async () => {
  const storage = await account();
  const forged = {
    v: 1, updatedAt: START.toISOString(),
    projection: {
      provider: FIRST_MONTH_TRIAL_SOURCE, scopeId: 'u1', fetchedAt: START.toISOString(),
      entitlements: [{ entitlementId: 'memory_plus', status: 'active', expiresAt: '2027-03-01T00:00:00.000Z', willRenew: true }],
    },
  };
  await storage.set(`users/u1/features/entitlements`, forged);
  for (const env of [ENFORCE, PRODUCTION]) {
    const state = await quietly(() => readAccountFeatureState('u1', { storage, env, now: START }));
    assert.equal(state.grants.size, 0);
  }
});

test('caps still apply during the trial: the budget is a purchased one, never unlimited, and a spent one refuses', async () => {
  const storage = await account();
  await startFirstMonthTrial('u1', EMAIL, { storage, now: START });
  const now = day(2);
  // The trial's budget is the purchased one (30¢), not unlimited.
  const fresh = await decideFeature('u1', 'goal_plans', { storage, env: ENFORCE, now });
  assert.deepEqual([fresh.allowed, fresh.monthlyBudgetCents], [true, 30]);

  await recordFeatureSpend('u1', 'goal_plans', centsToNanoUsd(30), { storage, now });
  const spent = await quietly(() => decideFeature('u1', 'goal_plans', { storage, env: ENFORCE, now }));
  assert.deepEqual([spent.allowed, spent.reason, refuses(spent)], [false, 'budget_spent', true]);
  const held = await quietly(() => holdFeatureSpend('u1', 'goal_plans', 1_000, { storage, env: ENFORCE, now }));
  assert.deepEqual([held.decision.allowed, held.decision.reason, held.hold], [false, 'budget_spent', null]);

  // Another feature's budget is untouched by this one's spend.
  const other = await decideFeature('u1', 'meeting_prep', { storage, env: ENFORCE, now });
  assert.deepEqual([other.allowed, other.monthlyBudgetCents], [true, 30]);
});

test('the feature list starts the trial on the first read, and only under enforce', async () => {
  const storage = await account();
  const off = await featureCapabilities('u1', { storage, env: {}, now: START, account: EMAIL, includeTrial: true });
  assert.equal('trial' in off, false);
  assert.equal(await storage.get(trialPath('u1')), null);
  const shadow = await quietly(() => featureCapabilities('u1', { storage, env: SHADOW, now: START, account: EMAIL, includeTrial: true }));
  assert.equal('trial' in shadow, false);
  assert.equal(await storage.get(trialPath('u1')), null);

  const first = await quietly(() => featureCapabilities('u1', { storage, env: ENFORCE, now: START, account: EMAIL, includeTrial: true }));
  assert.deepEqual(first.trial, { active: true, endsAt: day(30).toISOString(), daysLeft: 30 });
  const translation = first.features.find(row => row.id === 'memory_translation');
  // Release-locked modules are absent from the list without their switches; the gate decides either way.
  if (translation) assert.equal(translation.enabled, true);
  const goal = first.features.find(row => row.id === 'goal_plans');
  assert.deepEqual([goal?.enabled, goal?.reason], [true, 'entitled']);

  // A build that cannot read `trial` never gets the key.
  const legacy = await quietly(() => featureCapabilities('u1', { storage, env: ENFORCE, now: day(1), account: EMAIL }));
  assert.equal('trial' in legacy, false);
});

test('a start that cannot be written never fails the read: the gate decides from the other documents, the list still answers', async () => {
  const base = await account();
  await saveEntitlementProjection('u1', revenuecat(['goal_plans']), { storage: base, now: START });
  const storage = failingTransactions(base);

  const goal = await quietly(() => decideFeature('u1', 'goal_plans', { storage, env: ENFORCE, now: START, account: EMAIL }));
  assert.deepEqual([goal.allowed, goal.reason, goal.monthlyBudgetCents], [true, 'entitled', 30]);
  const translation = await quietly(() => decideFeature('u1', 'memory_translation', { storage, env: ENFORCE, now: START, account: EMAIL }));
  assert.deepEqual([translation.allowed, translation.reason], [false, 'not_entitled']);

  const body = await quietly(() => featureCapabilities('u1', { storage, env: ENFORCE, now: START, account: EMAIL, includeTrial: true }));
  assert.equal(body.success, true);
  assert.equal(body.trial, null);
  const reasons = new Map(body.features.map(row => [row.id, row.reason]));
  assert.equal(reasons.get('goal_plans'), 'entitled');
  assert.equal(reasons.get('gmail_reading'), 'free_allowance');
  assert.equal(Array.from(reasons.values()).includes('gate_unavailable'), false);
  assert.equal(await base.get(trialPath('u1')), null);
});

test('the sign-up start runs only under enforce, only for an eligible sign-in, at the given moment, and never throws', async () => {
  const storage = await account();
  await startTrialAtSignUp('u1', EMAIL, START, { storage, env: SHADOW });
  await startTrialAtSignUp('u1', EMAIL, START, { storage, env: {} });
  await startTrialAtSignUp('u1', { trialEligibleEmail: false }, START, { storage, env: ENFORCE });
  assert.equal(await storage.get(trialPath('u1')), null);

  await quietly(() => startTrialAtSignUp('u1', EMAIL, START, { storage: failingTransactions(storage), env: ENFORCE }));
  assert.equal(await storage.get(trialPath('u1')), null);

  await startTrialAtSignUp('u1', EMAIL, START, { storage, env: ENFORCE });
  assert.equal((await storage.get<StoredTrial>(trialPath('u1')))?.startedAt, START.toISOString());
  await startTrialAtSignUp('u1', EMAIL, day(4), { storage, env: ENFORCE });
  assert.equal((await storage.get<StoredTrial>(trialPath('u1')))?.startedAt, START.toISOString());
});

test('eligibility from the decoded token: a verified email, or a Google or Apple sign-in', () => {
  const cases: Array<[string, Parameters<typeof trialEligibleEmailFromToken>[0], boolean]> = [
    ['no email', { email_verified: true, firebase: { sign_in_provider: 'google.com' } }, false],
    ['empty email', { email: '', email_verified: true, firebase: { sign_in_provider: 'password' } }, false],
    ['blank email', { email: '  ', email_verified: true, firebase: { sign_in_provider: 'apple.com' } }, false],
    ['unverified password email', { email: 'a@example.com', email_verified: false, firebase: { sign_in_provider: 'password' } }, false],
    ['unverified, no provider', { email: 'a@example.com' }, false],
    ['unverified phone sign-in with an email', { email: 'a@example.com', email_verified: false, firebase: { sign_in_provider: 'phone' } }, false],
    ['verified email', { email: 'a@example.com', email_verified: true, firebase: { sign_in_provider: 'password' } }, true],
    ['google.com, unverified', { email: 'a@example.com', email_verified: false, firebase: { sign_in_provider: 'google.com' } }, true],
    ['apple.com, unverified (private relay)', { email: 'x@privaterelay.appleid.com', firebase: { sign_in_provider: 'apple.com' } }, true],
    ['email_verified as a string is not true', { email: 'a@example.com', email_verified: 'true', firebase: { sign_in_provider: 'password' } }, false],
  ];
  for (const [name, decoded, expected] of cases) assert.equal(trialEligibleEmailFromToken(decoded), expected, name);
});
