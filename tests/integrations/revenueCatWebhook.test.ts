/**
 * RevenueCat webhook → entitlement projection (payments lane, 2026-12-09):
 * the production source, off and inert until the store accounts exist, and
 * projection-only when it is on.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import type { StorageAdapter } from '../../lib/storage/storageAdapter.ts';
import type { StoredEntitlements } from '../../lib/features/accountFeatures.ts';
import {
  applyRevenueCatWebhook,
  readRevenueCatWebhook,
  revenueCatWebhookEnabled,
  statusForEvent,
} from '../../lib/integrations/revenuecat/webhook.ts';
import { seedLiveAccount } from '../support/liveAccount.ts';

const NOW = new Date('2026-12-09T10:00:00.000Z');
const ON = { MAYBESITTER_REVENUECAT_WEBHOOK: 'on', MAYBESITTER_REVENUECAT_WEBHOOK_AUTH: 'shared-value' };

function event(over: Record<string, unknown> = {}) {
  return {
    api_version: '1.0',
    event: {
      type: 'INITIAL_PURCHASE', app_user_id: 'u1', entitlement_ids: ['gmail_full'], expiration_at_ms: Date.parse('2027-01-09T10:00:00.000Z'),
      environment: 'PRODUCTION', product_id: 'com.maybesitter.app.sub.gmail_full.monthly', price: 4.99, country_code: 'IL',
      subscriber_attributes: { $email: { value: 'person@example.com', updated_at_ms: 1 } }, transaction_id: 't-1',
      ...over,
    },
  };
}

test('off unless both the switch and the shared authorization value are set', () => {
  assert.equal(revenueCatWebhookEnabled({}), false);
  assert.equal(revenueCatWebhookEnabled({ MAYBESITTER_REVENUECAT_WEBHOOK: 'on' }), false);
  assert.equal(revenueCatWebhookEnabled({ MAYBESITTER_REVENUECAT_WEBHOOK_AUTH: 'x' }), false);
  assert.equal(revenueCatWebhookEnabled(ON), true);
});

test('off, it reads and writes nothing', async () => {
  const exploding = { runTransaction: async () => { throw new Error('must not touch storage'); } } as unknown as StorageAdapter;
  assert.equal(await applyRevenueCatWebhook(event(), { env: {}, storage: exploding }), 'source_disabled');
  assert.equal(await applyRevenueCatWebhook(event(), { env: { MAYBESITTER_ENV: 'production' }, storage: exploding }), 'source_disabled');
});

test('no route mounts it yet', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
  assert.deepEqual(walk(join(process.cwd(), 'src', 'app')).filter(path => /revenuecat/i.test(path)), []);
});

test('it keeps the projection only: never the subscriber attributes, prices or transaction ids', async () => {
  const storage = createMemoryStorage();
  await seedLiveAccount('u1', storage);
  assert.equal(await applyRevenueCatWebhook(event(), { env: ON, storage, now: NOW }), 'applied');
  const doc = await storage.get<StoredEntitlements>('users/u1/features/entitlements');
  assert.deepEqual(doc?.projection, {
    provider: 'revenuecat', scopeId: 'u1', fetchedAt: NOW.toISOString(),
    entitlements: [{ entitlementId: 'gmail_full', status: 'active', expiresAt: '2027-01-09T10:00:00.000Z', willRenew: true }],
  });
  const raw = JSON.stringify(doc);
  for (const leaked of ['person@example.com', '4.99', 'IL', 't-1', 'product_id']) assert.equal(raw.includes(leaked), false, leaked);
});

test('later events fold into the store projection; a local projection is replaced outright', async () => {
  const storage = createMemoryStorage();
  await seedLiveAccount('u1', storage);
  await storage.set('users/u1/features/entitlements', {
    v: 1, updatedAt: NOW.toISOString(),
    projection: { provider: 'local_store', scopeId: 'u1', fetchedAt: NOW.toISOString(), entitlements: [{ entitlementId: 'memory_plus', status: 'active', expiresAt: null, willRenew: true }] },
  });
  await applyRevenueCatWebhook(event(), { env: ON, storage, now: NOW });
  await applyRevenueCatWebhook(event({ type: 'INITIAL_PURCHASE', entitlement_ids: ['base'] }), { env: ON, storage, now: NOW });
  await applyRevenueCatWebhook(event({ type: 'EXPIRATION' }), { env: ON, storage, now: NOW });
  const doc = await storage.get<StoredEntitlements>('users/u1/features/entitlements');
  assert.deepEqual(doc?.projection.entitlements.map(entry => [entry.entitlementId, entry.status]), [['base', 'active'], ['gmail_full', 'expired']]);
});

test('a sandbox event is refused in production; malformed and irrelevant events change nothing', async () => {
  const storage = createMemoryStorage();
  await seedLiveAccount('u1', storage);
  assert.equal(await applyRevenueCatWebhook(event({ environment: 'SANDBOX' }), { env: { ...ON, MAYBESITTER_ENV: 'production' }, storage }), 'sandbox_in_production');
  assert.equal(await applyRevenueCatWebhook(event({ app_user_id: '../u2' }), { env: ON, storage }), 'invalid_event');
  assert.equal(await applyRevenueCatWebhook({}, { env: ON, storage }), 'invalid_event');
  assert.equal(await applyRevenueCatWebhook(event({ type: 'TRANSFER' }), { env: ON, storage }), 'ignored_event');
  assert.equal(await applyRevenueCatWebhook(event({ entitlement_ids: null }), { env: ON, storage }), 'ignored_event');
  assert.ok(!(await storage.get('users/u1/features/entitlements')));
  assert.equal(await applyRevenueCatWebhook(event({ app_user_id: 'ghost' }), { env: ON, storage }), 'account_unavailable');
});

test('event types map to the states the gate reads', () => {
  assert.deepEqual(statusForEvent('CANCELLATION'), { status: 'active', willRenew: false });
  assert.deepEqual(statusForEvent('BILLING_ISSUE'), { status: 'grace_period', willRenew: true });
  assert.deepEqual(statusForEvent('EXPIRATION'), { status: 'expired', willRenew: false });
  assert.equal(statusForEvent('TEST'), null);
  assert.equal(readRevenueCatWebhook(event({ expiration_at_ms: 'soon' })), null);
});
