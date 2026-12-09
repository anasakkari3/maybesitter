/**
 * `PUT /api/mobile/purchases/local-store` (payments lane, 2026-12-09), in
 * process as a signed-in user: a local purchase unlocks its feature on
 * staging, the list the app redraws from comes back, and production answers
 * the same 404 a hidden add-on answers — with the switch on and a purchase in
 * hand.
 */
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { begin, call, currentStorage, end } from '../acceptance/m5b/support.ts';

const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';
const MEMORY = 'com.maybesitter.app.sub.memory_plus.monthly';
const ENV_KEYS = ['MAYBESITTER_ADDON_GATE_MODE', 'MAYBESITTER_LOCAL_STORE_GRANTS', 'MAYBESITTER_FEATURE_MEMORY_TRANSLATION', 'MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION'] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  process.env.MAYBESITTER_ADDON_GATE_MODE = 'enforce';
  process.env.MAYBESITTER_LOCAL_STORE_GRANTS = 'on';
  process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION = 'false';
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const [info, warn, error] = [console.info, console.warn, console.error];
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
  try { return await run(); } finally { console.info = info; console.warn = warn; console.error = error; }
}

const byId = (body: { features: { id: string }[] }) => Object.fromEntries(body.features.map(item => [item.id, item])) as Record<string, any>;

test('staging: a local purchase unlocks its feature, and the answer is the whole list', async () => {
  const uid = await begin();
  try {
    const before = byId((await quietly(() => call(uid, 'capabilities/features', 'GET'))).body);
    assert.deepEqual([before.memory_translation.enabled, before.memory_translation.reason], [false, 'not_entitled']);

    const bought = await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [MEMORY, GOAL] } }));
    assert.equal(bought.status, 200);
    assert.equal(bought.body.success, true);
    const after = byId(bought.body);
    assert.deepEqual([after.memory_translation.enabled, after.memory_translation.reason], [true, 'entitled']);
    assert.equal(after.goal_plans.reason, 'entitled');
    assert.equal(after.meeting_prep.reason, 'free_allowance');

    // The next read agrees: the gate now reads the local projection.
    const listed = byId((await quietly(() => call(uid, 'capabilities/features', 'GET'))).body);
    assert.equal(listed.memory_translation.reason, 'entitled');

    // A sync is the whole set: what the store no longer holds stops granting.
    const lapsed = byId((await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [GOAL] } }))).body);
    assert.deepEqual([lapsed.memory_translation.enabled, lapsed.goal_plans.reason], [false, 'entitled']);
  } finally { end(); }
});

test('production refuses with the same 404 a hidden add-on answers, and writes nothing', async () => {
  const uid = await begin({ environment: 'production' });
  try {
    const refused = await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [MEMORY] } }));
    assert.deepEqual([refused.status, refused.body.reason], [404, 'feature_unavailable']);
    assert.ok(!(await currentStorage().get(`users/${uid}/features/entitlements`)));
  } finally { end(); }
});

test('the switch off refuses the same way on staging', async () => {
  const uid = await begin();
  try {
    delete process.env.MAYBESITTER_LOCAL_STORE_GRANTS;
    const refused = await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [MEMORY] } }));
    assert.deepEqual([refused.status, refused.body.reason], [404, 'feature_unavailable']);
  } finally { end(); }
});

test('bad bodies, unknown products and the real store’s projection are refused', async () => {
  const uid = await begin();
  try {
    const cases: [unknown, number, string][] = [
      [{ productIds: 'x' }, 400, 'invalid_body'],
      [{ productIds: [GOAL], extra: true }, 400, 'invalid_body'],
      [null, 400, 'invalid_body'],
      [{ productIds: ['com.example.other'] }, 400, 'unknown_product'],
    ];
    for (const [body, status, reason] of cases) {
      const answer = await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body }));
      assert.deepEqual([answer.status, answer.body.reason], [status, reason], JSON.stringify(body));
    }
    await currentStorage().set(`users/${uid}/features/entitlements`, {
      v: 1, updatedAt: '2026-10-07T07:00:00.000Z',
      projection: { provider: 'revenuecat', scopeId: uid, fetchedAt: '2026-10-07T07:00:00.000Z', entitlements: [] },
    });
    const conflict = await quietly(() => call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [GOAL] } }));
    assert.deepEqual([conflict.status, conflict.body.reason], [409, 'store_conflict']);
  } finally { end(); }
});

test('a failure it cannot name answers 503 and logs only the error class', async () => {
  const uid = await begin();
  const storage = currentStorage() as unknown as { runTransaction: unknown };
  const original = storage.runTransaction;
  storage.runTransaction = async () => { throw new TypeError(`secret ${uid} com.maybesitter.app.sub.goal_plans.monthly`); };
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (line: string) => { logged.push(String(line)); };
  try {
    const answer = await call(uid, 'purchases/local-store', 'PUT', { body: { productIds: [GOAL] } });
    assert.deepEqual([answer.status, answer.body.reason], [503, 'feature_gate_unavailable']);
    assert.deepEqual(logged, ['[api/mobile/purchases] local_store_sync_failed error=TypeError']);
  } finally {
    console.warn = warn;
    storage.runTransaction = original;
    end();
  }
});
