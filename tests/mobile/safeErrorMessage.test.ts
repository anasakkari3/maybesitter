/**
 * What a mobile route's last-resort catch may say (security audit 2026-12-09).
 *
 * The catch used to answer `error.message` as thrown. Our own validation
 * sentences are harmless, but the same catch receives Firestore and Google
 * client errors, whose messages name the project, the database, document paths
 * keyed by uid and console links. These cases hold the line between the two,
 * and one drives a real route to prove the route uses it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mobileCaughtError, safeErrorMessage } from '../../lib/services/mobile/response.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { GET as calendarSettingsGet, PUT as calendarSettingsPut } from '../../src/app/api/mobile/settings/calendar/route.ts';

const FALLBACK = 'could not do it';

test('our own one-line validation sentence passes through', () => {
  assert.equal(safeErrorMessage(new Error('title is required'), FALLBACK), 'title is required');
});

test('a Firestore precondition error with a console link becomes the fallback', () => {
  const error = Object.assign(
    new Error('9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/maybesitter-app/firestore/indexes?create_composite=abc'),
    { code: 9 },
  );
  assert.equal(safeErrorMessage(error, FALLBACK), FALLBACK);
});

test('a gRPC status prefix alone is enough to refuse', () => {
  assert.equal(safeErrorMessage(new Error('5 NOT_FOUND: no entity to update'), FALLBACK), FALLBACK);
});

test('any error with a numeric code is refused, whatever it says', () => {
  assert.equal(safeErrorMessage(Object.assign(new Error('harmless words'), { code: 14 }), FALLBACK), FALLBACK);
});

test('a resource path keyed by uid is refused', () => {
  assert.equal(
    safeErrorMessage(new Error('No document to update: projects/p/databases/staging/documents/users/uid-1/commitments/c1'), FALLBACK),
    FALLBACK,
  );
  assert.equal(safeErrorMessage(new Error('write refused at users/uid-1/commitments/c1'), FALLBACK), FALLBACK);
});

test('multi-line and over-long messages are refused', () => {
  assert.equal(safeErrorMessage(new Error('first line\n    at stack frame'), FALLBACK), FALLBACK);
  assert.equal(safeErrorMessage(new Error('x'.repeat(201)), FALLBACK), FALLBACK);
});

test('a thrown non-Error and an empty message become the fallback', () => {
  assert.equal(safeErrorMessage('a string', FALLBACK), FALLBACK);
  assert.equal(safeErrorMessage(new Error(''), FALLBACK), FALLBACK);
});

test('a 5xx never carries the thrown message, even a harmless one', async () => {
  const response = mobileCaughtError(new Error('title is required'), FALLBACK, 500);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { success: false, error: FALLBACK });
});

test('a 4xx keeps a safe message and drops an unsafe one', async () => {
  assert.deepEqual(await mobileCaughtError(new Error('bad day'), FALLBACK).json(), { success: false, error: 'bad day' });
  assert.deepEqual(
    await mobileCaughtError(Object.assign(new Error('9 FAILED_PRECONDITION: x'), { code: 9 }), FALLBACK).json(),
    { success: false, error: FALLBACK },
  );
});

test('a route whose storage throws a Firestore-shaped error answers only its fallback', async (t) => {
  const storage = createMemoryStorage();
  const leaky = Object.assign(
    new Error('9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com/project/maybesitter-app'),
    { code: 9 },
  );
  // Every write fails the way Firestore does once armed. The first request
  // runs unarmed so the auth guard can create this account's trust record.
  let armed = false;
  const failing = new Proxy(storage, {
    get(target, prop, receiver) {
      if (armed && (prop === 'runTransaction' || prop === 'set' || prop === 'update')) {
        return async () => { throw leaky; };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  setStorageForTests(failing);
  const auth: FakeAuthControls = installFakeAuth();
  t.after(() => { auth.restore(); resetStorageForTests(); });
  const headers = { authorization: `Bearer ${tokenFor(uidFor('leakcheck'))}`, 'content-type': 'application/json' };

  const warm = await calendarSettingsGet(new Request('http://localhost/api/mobile/settings/calendar', { headers }));
  assert.equal(warm.status, 200);
  armed = true;

  const response = await calendarSettingsPut(new Request('http://localhost/api/mobile/settings/calendar', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ writeTarget: 'off' }),
  }));
  const text = await response.text();
  assert.equal(response.status, 500, text);
  assert.deepEqual(JSON.parse(text), { success: false, error: 'could not save the calendar settings' });
  assert.doesNotMatch(text, /FAILED_PRECONDITION|console\.firebase|maybesitter-app/);
});
