/**
 * Which entitlement sources the gate trusts, and the four conditions the
 * development/staging local-store grant path needs at once (payments lane,
 * 2026-12-09). Each condition is broken on its own here, so reverting any one
 * guard line fails a test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import {
  localStoreGrantRefusal,
  localStoreGrantsAllowed,
  serverEnvironment,
  trustedEntitlementProviders,
} from '../../lib/features/entitlementSource.ts';
import {
  grantsFromStoredEntitlements,
  readAccountFeatureState,
  type StoredEntitlements,
} from '../../lib/features/accountFeatures.ts';
import {
  LocalStoreGrantRefusedError,
  StoreSourceConflictError,
  UnknownStoreProductError,
  syncLocalStoreGrants,
} from '../../lib/features/localStoreGrants.ts';
import { RuntimeConfigurationError, validateRuntimeConfiguration } from '../../lib/runtime/runtimeConfig.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const NOW = new Date('2026-12-09T10:00:00.000Z');
const ON = { MAYBESITTER_LOCAL_STORE_GRANTS: 'on' } as const;
const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';
const GMAIL_FULL = 'com.maybesitter.app.sub.gmail_full.monthly';

function stored(provider: 'revenuecat' | 'local_store', ids: string[]): StoredEntitlements {
  return {
    v: 1,
    updatedAt: NOW.toISOString(),
    projection: {
      provider, scopeId: 'u1', fetchedAt: NOW.toISOString(),
      entitlements: ids.map(entitlementId => ({ entitlementId, status: 'active', expiresAt: '2027-01-09T00:00:00.000Z', willRenew: true })),
    },
  };
}

async function quietly<T>(run: () => T | Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = [];
  const [info, warn] = [console.info, console.warn];
  console.info = (line: string) => { logged.push(line); };
  console.warn = (line: string) => { logged.push(line); };
  try { return { value: await run(), logged }; } finally { console.info = info; console.warn = warn; }
}

test('the environment is read the way every module reads it: unset is local, an unknown value is unknown', () => {
  assert.equal(serverEnvironment({}), 'local');
  assert.equal(serverEnvironment({ MAYBESITTER_ENV: ' Staging ' }), 'staging');
  assert.equal(serverEnvironment({ MAYBESITTER_ENV: 'production' }), 'production');
  assert.equal(serverEnvironment({ MAYBESITTER_ENV: 'prod' }), 'unknown');
});

test('production, and an environment nobody can name, trusts the store alone', () => {
  assert.deepEqual(Array.from(trustedEntitlementProviders({ MAYBESITTER_ENV: 'production' })), ['revenuecat']);
  assert.deepEqual(Array.from(trustedEntitlementProviders({ MAYBESITTER_ENV: 'prod' })), ['revenuecat']);
  assert.deepEqual(Array.from(trustedEntitlementProviders({ MAYBESITTER_ENV: 'staging' })).sort(), ['local_store', 'revenuecat']);
  assert.deepEqual(Array.from(trustedEntitlementProviders({})).sort(), ['local_store', 'revenuecat']);
});

test('the local grant path is open only with its switch, outside production', () => {
  assert.equal(localStoreGrantRefusal({}), 'switch_off');
  assert.equal(localStoreGrantRefusal({ MAYBESITTER_LOCAL_STORE_GRANTS: 'true' }), 'switch_off');
  assert.equal(localStoreGrantRefusal({ ...ON }), null);
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_ENV: 'test' }), null);
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_ENV: 'staging', MAYBESITTER_FIRESTORE_DATABASE_ID: 'staging', K_SERVICE: 'api', MAYBESITTER_STORAGE_BACKEND: 'firestore' }), null);
});

test('production refuses the local grant path even with its switch on', () => {
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_ENV: 'production' }), 'production');
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_ENV: ' PRODUCTION ' }), 'production');
  assert.equal(localStoreGrantsAllowed({ ...ON, MAYBESITTER_ENV: 'production' }), false);
});

test('an environment it cannot name is refused, not read as local', () => {
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_ENV: 'prod' }), 'unknown_environment');
});

test('a hosted revision must say it is staging', () => {
  assert.equal(localStoreGrantRefusal({ ...ON, K_SERVICE: 'api' }), 'hosted_not_staging');
  assert.equal(localStoreGrantRefusal({ ...ON, K_SERVICE: 'api', MAYBESITTER_ENV: 'local' }), 'hosted_not_staging');
});

test('real Firestore on the (default) database — production’s — is refused; the emulator is not', () => {
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_STORAGE_BACKEND: 'firestore' }), 'production_database');
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_STORAGE_BACKEND: 'firestore', MAYBESITTER_FIRESTORE_DATABASE_ID: '(default)' }), 'production_database');
  // Cloud Run means Firestore even when the backend is not spelled out.
  assert.equal(localStoreGrantRefusal({ ...ON, K_SERVICE: 'api', MAYBESITTER_ENV: 'staging' }), 'production_database');
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_STORAGE_BACKEND: 'firestore', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }), null);
  assert.equal(localStoreGrantRefusal({ ...ON, MAYBESITTER_STORAGE_BACKEND: 'firestore', MAYBESITTER_FIRESTORE_DATABASE_ID: 'staging' }), null);
});

test('a production revision with the switch set does not boot; staging may carry it', () => {
  const base = { K_SERVICE: 'api', GOOGLE_CLOUD_PROJECT: 'p', MAYBESITTER_STORAGE_BACKEND: 'firestore' } as unknown as NodeJS.ProcessEnv;
  assert.throws(
    () => validateRuntimeConfiguration({ ...base, MAYBESITTER_ENV: 'production', MAYBESITTER_LOCAL_STORE_GRANTS: 'off' }),
    RuntimeConfigurationError,
  );
  assert.doesNotThrow(() => validateRuntimeConfiguration({ ...base, MAYBESITTER_ENV: 'production' }));
  assert.doesNotThrow(() => validateRuntimeConfiguration({ ...base, MAYBESITTER_ENV: 'staging', MAYBESITTER_LOCAL_STORE_GRANTS: 'on' }));
});

test('no deploy script sets the local grant switch or the RevenueCat webhook', () => {
  const flags = readFileSync(join(process.cwd(), 'infra', 'cloudrun', 'flags.sh'), 'utf8');
  assert.doesNotMatch(flags, /MAYBESITTER_LOCAL_STORE_GRANTS/);
  assert.doesNotMatch(flags, /MAYBESITTER_REVENUECAT_WEBHOOK/);
});

test('the gate ignores a local-store projection in production, however it got there', async () => {
  const { value: production, logged } = await quietly(() => grantsFromStoredEntitlements(stored('local_store', ['goal_plans']), NOW, { MAYBESITTER_ENV: 'production' }));
  assert.deepEqual(Array.from(production), []);
  assert.deepEqual(logged, ['[features/entitlements] untrusted_source provider=local_store']);
  assert.deepEqual(Array.from(grantsFromStoredEntitlements(stored('local_store', ['goal_plans']), NOW, { MAYBESITTER_ENV: 'staging' })), ['goal_plans']);
  assert.deepEqual(Array.from(grantsFromStoredEntitlements(stored('revenuecat', ['goal_plans']), NOW, { MAYBESITTER_ENV: 'production' })), ['goal_plans']);

  const storage = createMemoryStorage();
  await storage.set('users/u1/features/entitlements', stored('local_store', ['memory_plus']));
  const { value: state } = await quietly(() => readAccountFeatureState('u1', { storage, now: NOW, env: { MAYBESITTER_ENV: 'production' } }));
  assert.deepEqual(Array.from(state.grants), []);
});

test('a local sync replaces the local grants with exactly what the store holds', async () => {
  const storage = createMemoryStorage();
  await seedLiveAccount('u1', storage);
  const options = { storage, now: NOW, env: { ...ON } };
  const { value: first, logged } = await quietly(() => syncLocalStoreGrants('u1', [GOAL, GMAIL_FULL, GOAL], options));
  assert.deepEqual(first, ['gmail_full', 'goal_plans']);
  // Content-free: a count, never a product or an account.
  assert.deepEqual(logged, ['[features/local-store] synced grants=2']);
  const doc = await storage.get<StoredEntitlements>('users/u1/features/entitlements');
  assert.equal(doc?.projection.provider, 'local_store');
  assert.deepEqual(doc?.projection.entitlements.map(entry => [entry.entitlementId, entry.status, entry.expiresAt]), [
    ['gmail_full', 'active', '2027-01-09T10:00:00.000Z'],
    ['goal_plans', 'active', '2027-01-09T10:00:00.000Z'],
  ]);
  const state = await readAccountFeatureState('u1', { storage, now: NOW, env: { ...ON } });
  assert.deepEqual(Array.from(state.grants).sort(), ['gmail_full', 'goal_plans']);

  await quietly(() => syncLocalStoreGrants('u1', [GOAL], options));
  const after = await readAccountFeatureState('u1', { storage, now: NOW, env: { ...ON } });
  assert.deepEqual(Array.from(after.grants), ['goal_plans']);
});

test('the local sync refuses before reading anything when its path is closed', async () => {
  const exploding = { runTransaction: async () => { throw new Error('must not touch storage'); } } as never;
  await assert.rejects(
    syncLocalStoreGrants('u1', [GOAL], { storage: exploding, env: { ...ON, MAYBESITTER_ENV: 'production' } }),
    (error: unknown) => error instanceof LocalStoreGrantRefusedError && error.reason === 'production',
  );
  await assert.rejects(syncLocalStoreGrants('u1', [GOAL], { storage: exploding, env: {} }), LocalStoreGrantRefusedError);
});

test('unknown products, too many ids, the real store’s projection and a deleted account are refused', async () => {
  const storage = createMemoryStorage();
  await seedLiveAccount('u1', storage);
  const options = { storage, now: NOW, env: { ...ON } };
  await assert.rejects(syncLocalStoreGrants('u1', ['com.example.other'], options), UnknownStoreProductError);
  await assert.rejects(syncLocalStoreGrants('u1', [42], options), UnknownStoreProductError);
  await assert.rejects(syncLocalStoreGrants('u1', Array.from({ length: 17 }, () => GOAL), options), UnknownStoreProductError);

  await storage.set('users/u1/features/entitlements', stored('revenuecat', ['base']));
  await assert.rejects(syncLocalStoreGrants('u1', [GOAL], options), StoreSourceConflictError);

  await assert.rejects(syncLocalStoreGrants('ghost', [GOAL], options), (error: unknown) => (error as Error).name === 'AccountUnavailableError');
  assert.ok(!(await storage.get('users/ghost/features/entitlements')));
});
