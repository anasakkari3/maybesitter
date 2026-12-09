/**
 * The first month free through `/api/mobile/capabilities/features`, in-process
 * as a signed-in user (owner decision, 2026-12-09): the first read with an
 * email starts it, the body carries `trial` only for a build that reads it,
 * the end is on the server clock, and the daily model limit still applies.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { begin, call, currentStorage, end, route, setClock, REFERENCE } from '../acceptance/m5b/support.ts';
import { installFakeAuth, tokenFor } from '../support/fakeAuth.ts';
import { reserveCall } from '../../lib/llm/usageGuard.ts';
import { trialPath, type StoredTrial } from '../../lib/features/firstMonthTrial.ts';

const KEYS = ['MAYBESITTER_ADDON_GATE_MODE', 'MAYBESITTER_LLM_DAILY_CALL_CAP', 'MAYBESITTER_LLM_MINUTE_CALL_CAP'] as const;
let saved: Record<string, string | undefined> | null = null;
function env(values: Partial<Record<(typeof KEYS)[number], string>>): void {
  saved ??= Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
}
afterEach(() => {
  if (saved) for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved = null;
  end();
});

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const [warn, error] = [console.warn, console.error];
  console.warn = () => {};
  console.error = () => {};
  try { return await run(); } finally { console.warn = warn; console.error = error; }
}

/** A user whose token carries an email (or not). */
async function signedIn(hasEmail: boolean): Promise<string> {
  const uid = await begin();
  installFakeAuth().setHasEmail(uid, hasEmail);
  return uid;
}

/** GET the list as a build that says it reads `trial` (the app's client-features header). */
async function list(uid: string, clientFeatures = 'readd,trial') {
  const handler = await route('capabilities/features', 'GET');
  const response = await quietly(() => handler(new Request('http://localhost:3000/api/mobile/capabilities/features', {
    headers: { authorization: `Bearer ${tokenFor(uid)}`, 'X-MaybeSitter-Client-Features': clientFeatures },
  }), { params: Promise.resolve({}) }));
  return { status: response.status, body: await response.json() as Record<string, any> };
}

const plusDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();

test('the first read with an email starts the trial and answers it; add-ons read as on', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'enforce' });
  const uid = await signedIn(true);
  const first = await list(uid);
  assert.equal(first.status, 200);
  const stored = await currentStorage().get<StoredTrial>(trialPath(uid));
  assert.equal(stored?.startedAt, REFERENCE);
  // The mobile response shape: exactly these three keys.
  assert.deepEqual(first.body.trial, { active: true, endsAt: plusDays(REFERENCE, 30), daysLeft: 30 });
  const goal = first.body.features.find((row: { id: string }) => row.id === 'goal_plans');
  assert.deepEqual([goal.enabled, goal.reason], [true, 'entitled']);
  // No cents, no start date, no email leave the server.
  const text = JSON.stringify(first.body);
  for (const word of ['Cents', 'startedAt', '@']) assert.equal(text.includes(word), false, word);

  // A later read does not move it.
  setClock(plusDays(REFERENCE, 12));
  const later = await list(uid);
  assert.deepEqual(later.body.trial, { active: true, endsAt: plusDays(REFERENCE, 30), daysLeft: 18 });
  assert.equal((await currentStorage().get<StoredTrial>(trialPath(uid)))?.startedAt, REFERENCE);
});

test('after 30 days on the server clock the trial is inactive and the add-ons lock again', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'enforce' });
  const uid = await signedIn(true);
  await list(uid);
  setClock(plusDays(REFERENCE, 31));
  const after = await list(uid);
  assert.deepEqual(after.body.trial, { active: false, endsAt: plusDays(REFERENCE, 30), daysLeft: 0 });
  const goal = after.body.features.find((row: { id: string }) => row.id === 'goal_plans');
  assert.equal(goal.reason, 'free_allowance');
});

test('a gated route with no earlier feature-list read starts the trial and lets the person in', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'enforce' });
  const previous = [process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION, process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION];
  process.env.MAYBESITTER_FEATURE_MEMORY_TRANSLATION = 'true';
  process.env.MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION = 'false';
  try {
    // Memory translation needs a purchase: without the trial it is the 404 an installed app hides.
    // A sign-in with no email first: refused, and no month starts.
    const uid = await begin();
    const auth = installFakeAuth();
    auth.setHasEmail(uid, false);
    const refused = await quietly(() => call(uid, 'memory/[id]/translation', 'POST', { params: { id: 'm1' }, body: {} }));
    assert.deepEqual([refused.status, refused.body.reason, refused.body.feature], [404, 'feature_unavailable', 'memory_translation']);
    assert.equal(await currentStorage().get(trialPath(uid)), null);

    // The same account signed in with an email, straight to the add-on route.
    auth.setHasEmail(uid, true);
    const admitted = await quietly(() => call(uid, 'memory/[id]/translation', 'POST', { params: { id: 'm1' }, body: {} }));
    // Past the add-on gate: the route goes on to its own body check.
    assert.notEqual(admitted.body.reason, 'feature_unavailable');
    assert.equal(admitted.status, 400, JSON.stringify(admitted.body));
    assert.equal((await currentStorage().get<StoredTrial>(trialPath(uid)))?.startedAt, REFERENCE);
    // The list read afterwards finds the same month, not a new one.
    assert.deepEqual((await list(uid)).body.trial, { active: true, endsAt: plusDays(REFERENCE, 30), daysLeft: 30 });
  } finally {
    const keys = ['MAYBESITTER_FEATURE_MEMORY_TRANSLATION', 'MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION'] as const;
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

test('no email: no trial is started and `trial` is null', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'enforce' });
  const uid = await signedIn(false);
  const answer = await list(uid);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.trial, null);
  assert.equal(await currentStorage().get(trialPath(uid)), null);
});

test('a build that does not say `trial` never gets the key (its schema is strict), but the trial still starts', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'shadow' });
  const uid = await signedIn(true);
  const legacy = await quietly(() => call(uid, 'capabilities/features', 'GET'));
  assert.equal(legacy.status, 200);
  assert.deepEqual(Object.keys(legacy.body).sort(), ['features', 'mode', 'success']);
  assert.ok(await currentStorage().get(trialPath(uid)));
});

test('gate off: nothing to unlock, so the month does not start', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'off' });
  const uid = await signedIn(true);
  const answer = await list(uid);
  assert.deepEqual([answer.body.mode, answer.body.trial], ['off', null]);
  assert.equal(await currentStorage().get(trialPath(uid)), null);
});

test('the daily model limit still pauses features during the trial', async () => {
  env({ MAYBESITTER_ADDON_GATE_MODE: 'enforce', MAYBESITTER_LLM_DAILY_CALL_CAP: '2', MAYBESITTER_LLM_MINUTE_CALL_CAP: '50' });
  const uid = await signedIn(true);
  const before = await list(uid);
  assert.equal(before.body.trial.active, true);
  assert.equal(await reserveCall(uid, 'goal_decomposition'), 'ok');
  assert.equal(await reserveCall(uid, 'goal_decomposition'), 'ok');
  assert.equal(await reserveCall(uid, 'goal_decomposition'), 'user_cap');
  const after = await list(uid);
  assert.equal(after.body.trial.active, true);
  const goal = after.body.features.find((row: { id: string }) => row.id === 'goal_plans');
  assert.deepEqual([goal.enabled, goal.reason], [false, 'daily_cap_reached']);
});
