/**
 * "Export my data" (#174 step 7): the engine and `GET /api/mobile/account/export`.
 *
 * Three promises are held here:
 *
 *  1. the export reaches every collection account deletion reaches, and a
 *     collection added to deletion cannot be missing from the export;
 *  2. no secret travels in it — not an OAuth token, not a PKCE verifier, not a
 *     KMS envelope, not an FCM token;
 *  3. it is the caller's account and nobody else's, with the uid taken from the
 *     verified token only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import type { StorageAdapter } from '../../lib/storage/storageAdapter.ts';
import {
  COMMITMENTS,
  DEVICES,
  ICS_FEEDS,
  INCIDENTS,
  PROVIDER_CONNECTIONS,
  REGISTERED_DEVICE_SOURCES,
  SMALL_STEPS,
  PROVIDER_CREDENTIALS,
  PROVIDER_OAUTH_STATES,
  GOOGLE_PICKER_TICKETS,
  EXPORT_LEASES,
  MEMORY_CITATIONS,
  MEMORY_SUMMARIES,
  USER_SCOPED_COLLECTIONS,
  userDoc,
  userSubDoc,
} from '../../lib/storage/paths.ts';
import { JOBS } from '../../lib/scheduler/storageSchedulerStore.ts';
import { TOP_LEVEL_USER_COLLECTIONS } from '../../lib/account/topLevelUserData.ts';
import {
  ACCOUNT_EXPORT_SCHEMA_VERSION,
  EXPORT_EXCLUDED_COLLECTIONS,
  EXPORT_INTERNAL_FIELDS,
  EXPORT_MAX_CHARS,
  MAX_EXPORTS_PER_DAY,
  ExportTooLargeError,
  buildAccountExport,
  redactForExport,
} from '../../lib/account/accountExport.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { GET as exportGet } from '../../src/app/api/mobile/account/export/route.ts';
import { createPilotTrustState } from '../../lib/pilot/closedPilotControls.ts';

/** The trust record authentication writes: an export reads only a live account (#772). */
function liveTrust(uid: string) {
  return createPilotTrustState(uid, '2026-09-01T00:00:00.000Z');
}

const OWNER = 'user_exporting_one';
const OTHER = 'user_bystander_one';

/** One document in every place deletion would look, carrying its owner. */
async function seedEverywhere(storage: StorageAdapter, uid: string): Promise<void> {
  await storage.set(userDoc(uid), { uid, timezone: 'Asia/Jerusalem', trust: liveTrust(uid) });
  for (const collection of USER_SCOPED_COLLECTIONS) {
    await storage.set(userSubDoc(uid, collection, 'seed'), { owner: uid, collection });
  }
  await storage.set(`${JOBS}/job_${uid}`, { id: `job_${uid}`, uid, status: 'pending', owner: uid });
  await storage.set(`${INCIDENTS}/inc_${uid}`, { incidentId: `inc_${uid}`, participantId: uid, owner: uid });
}

test('the export reads exactly the collections deletion removes, minus the named secrets', async () => {
  const storage = createMemoryStorage();
  await seedEverywhere(storage, OWNER);

  const exported = await buildAccountExport(OWNER, { storage });

  const deletionKnows = [
    ...USER_SCOPED_COLLECTIONS,
    ...TOP_LEVEL_USER_COLLECTIONS.map((entry) => entry.collection),
  ];
  const expected = deletionKnows.filter((name) => !(name in EXPORT_EXCLUDED_COLLECTIONS)).sort();
  // Equality, not inclusion: a collection deletion removes that the export
  // skipped would be data the person can erase but never see.
  assert.deepEqual(Object.keys(exported.collections).sort(), expected);
  for (const name of expected) {
    assert.equal(exported.collections[name]!.length, 1, `${name} did not come back`);
    assert.equal(exported.collections[name]![0]!.data.owner, OWNER, `${name} came back with the wrong owner`);
  }
  assert.equal(exported.account.uid, OWNER);
  assert.equal(exported.account.profile?.timezone, 'Asia/Jerusalem');
  assert.equal(exported.schemaVersion, ACCOUNT_EXPORT_SCHEMA_VERSION);
  assert.deepEqual(exported.excluded, EXPORT_EXCLUDED_COLLECTIONS);
});

test('every excluded collection is one deletion knows, and says why it is left out', () => {
  const deletionKnows = new Set<string>([
    ...USER_SCOPED_COLLECTIONS,
    ...TOP_LEVEL_USER_COLLECTIONS.map((entry) => entry.collection),
  ]);
  for (const [name, reason] of Object.entries(EXPORT_EXCLUDED_COLLECTIONS)) {
    assert.ok(deletionKnows.has(name), `${name} is excluded from an export it was never part of`);
    assert.ok(reason.length > 20, `${name} has no stated reason for being left out`);
  }
  assert.deepEqual(Object.keys(EXPORT_EXCLUDED_COLLECTIONS).sort(), [
    EXPORT_LEASES, GOOGLE_PICKER_TICKETS, MEMORY_CITATIONS, PROVIDER_CREDENTIALS, PROVIDER_OAUTH_STATES,
  ].sort());
});

test('no secret travels: tokens, PKCE verifiers, KMS envelopes and FCM tokens are all removed', async () => {
  const storage = createMemoryStorage();
  await storage.set(userDoc(OWNER), { uid: OWNER, trust: liveTrust(OWNER) });
  await storage.set(userSubDoc(OWNER, PROVIDER_CREDENTIALS, 'cred'), {
    accessToken: 'SECRET-ACCESS-TOKEN', refreshToken: 'SECRET-REFRESH-TOKEN',
  });
  await storage.set(userSubDoc(OWNER, PROVIDER_OAUTH_STATES, 'state'), { codeVerifier: 'SECRET-PKCE-VERIFIER' });
  await storage.set(userSubDoc(OWNER, GOOGLE_PICKER_TICKETS, 'SECRET-TICKET-DIGEST'), { version: 1, createdAt: 'SECRET-TICKET-AT' });
  await storage.set(userSubDoc(OWNER, ICS_FEEDS, 'feed'), {
    label: 'Moodle',
    encryptedUrl: { v: 1, kmsKeyVersion: 'projects/p/keys/k/1', wrappedDek: 'SECRET-WRAPPED-DEK', iv: 'SECRET-IV', ciphertext: 'SECRET-CIPHERTEXT', tag: 'SECRET-TAG' },
  });
  await storage.set(userSubDoc(OWNER, DEVICES, 'install'), { platform: 'ios', fcmToken: 'SECRET-FCM-TOKEN', inputTokens: 12 });
  await storage.set(userSubDoc(OWNER, PROVIDER_CONNECTIONS, 'conn'), {
    provider: 'google', nested: { idToken: 'SECRET-ID-TOKEN', authorizationCode: 'SECRET-AUTH-CODE' },
  });
  await storage.set(userSubDoc(OWNER, COMMITMENTS, 'c1'), { title: 'Call the bank', expiresAt: new Date('2026-10-01T00:00:00.000Z') });

  const exported = await buildAccountExport(OWNER, { storage });
  const text = JSON.stringify(exported);

  assert.doesNotMatch(text, /SECRET-/, 'a secret value reached the export');
  assert.equal(PROVIDER_CREDENTIALS in exported.collections, false);
  assert.equal(PROVIDER_OAUTH_STATES in exported.collections, false);
  assert.equal(GOOGLE_PICKER_TICKETS in exported.collections, false);
  // What is not a secret is still there: this is the person's data.
  assert.equal(exported.collections[ICS_FEEDS]![0]!.data.label, 'Moodle');
  assert.equal(exported.collections[DEVICES]![0]!.data.platform, 'ios');
  assert.equal(exported.collections[DEVICES]![0]!.data.inputTokens, 12);
  assert.equal(exported.collections[PROVIDER_CONNECTIONS]![0]!.data.provider, 'google');
  assert.equal(exported.collections[COMMITMENTS]![0]!.data.title, 'Call the bank');
});

test('secret names are matched in any case or separator, and a token container is dropped', () => {
  const stored = {
    access_token: 'SECRET-1', refresh_token: 'SECRET-2', id_token: 'SECRET-3', 'ID-Token': 'SECRET-4',
    apiKey: 'SECRET-5', api_key: 'SECRET-6', privateKey: 'SECRET-7', private_key: 'SECRET-8',
    secret: 'SECRET-9', clientSecret: 'SECRET-10', client_secret: 'SECRET-11', password: 'SECRET-12',
    Password: 'SECRET-13', credentials: { user: 'SECRET-14' }, tokens: { access: 'SECRET-15', refresh: 'SECRET-16' },
    code_verifier: 'SECRET-17', AuthorizationCode: 'SECRET-18',
    nested: [{ oauth: { refresh_token: 'SECRET-19' } }],
    // Counts and ordinary words are the person's data and stay.
    inputTokens: 1180, outputTokens: 96, title: 'Call the bank', keyword: 'bank', passwordless: true,
  };
  const clean = redactForExport(stored) as Record<string, unknown>;
  assert.doesNotMatch(JSON.stringify(clean), /SECRET-/);
  assert.deepEqual(clean, {
    nested: [{ oauth: {} }], inputTokens: 1180, outputTokens: 96, title: 'Call the bank', keyword: 'bank', passwordless: true,
  });
});

test('only plain records are walked: class instances and cycles are dropped, not descended into', () => {
  class DocumentReferenceLike {
    readonly path = 'users/other/commitments/x';
    readonly _firestore = { settings: { credentials: { private_key: 'SECRET-KEY' } } };
  }
  const cyclic: Record<string, unknown> = { title: 'loop' };
  cyclic.self = cyclic;
  const clean = redactForExport({ ref: new DocumentReferenceLike(), cyclic, bytes: new Uint8Array([1, 2]) }) as Record<string, unknown>;
  assert.deepEqual(clean, { cyclic: { title: 'loop' } });
});

test('operator fields are dropped from the records that carry them, and nothing else is', async () => {
  const storage = createMemoryStorage();
  await storage.set(userDoc(OWNER), { uid: OWNER, trust: liveTrust(OWNER) });
  await storage.set(`${JOBS}/job_1`, {
    id: 'job_1', uid: OWNER, jobType: 'daily_plan', status: 'failed',
    lastError: 'INTERNAL: stack at runner', claimedBy: 'instance-7f3a', dedupeKey: 'dk_abc',
  });
  await storage.set(`${INCIDENTS}/inc_1`, { incidentId: 'inc_1', participantId: OWNER, status: 'open', ownerId: 'operator_42' });
  await storage.set(userSubDoc(OWNER, ICS_FEEDS, 'feed'), { label: 'Moodle', hostHash: 'h'.repeat(64), etag: 'W/"1"', lastModified: 'Tue', status: 'ok' });
  await storage.set(userSubDoc(OWNER, PROVIDER_CONNECTIONS, 'conn'), { provider: 'google', credentialRef: { vault: 'kms', keyId: 'k1', version: null } });

  const { collections } = await buildAccountExport(OWNER, { storage });

  assert.deepEqual(collections[JOBS]![0]!.data, { id: 'job_1', uid: OWNER, jobType: 'daily_plan', status: 'failed' });
  assert.deepEqual(collections[INCIDENTS]![0]!.data, { incidentId: 'inc_1', participantId: OWNER, status: 'open' });
  assert.deepEqual(collections[ICS_FEEDS]![0]!.data, { label: 'Moodle', status: 'ok' });
  assert.deepEqual(collections[PROVIDER_CONNECTIONS]![0]!.data, { provider: 'google' });
  assert.deepEqual(
    Object.keys(EXPORT_INTERNAL_FIELDS).sort(),
    [ICS_FEEDS, INCIDENTS, JOBS, PROVIDER_CONNECTIONS, REGISTERED_DEVICE_SOURCES, SMALL_STEPS].sort(),
  );
});

test('a Firestore Timestamp becomes an instant rather than its internals', () => {
  const stamp = { _seconds: 1, _nanoseconds: 0, toDate: () => new Date('2026-09-25T10:00:00.000Z') };
  assert.deepEqual(redactForExport({ expiresAt: stamp }), { expiresAt: '2026-09-25T10:00:00.000Z' });
});

test('another account\'s records never appear, even in the uid-carrying top-level collections', async () => {
  const storage = createMemoryStorage();
  await seedEverywhere(storage, OWNER);
  await seedEverywhere(storage, OTHER);

  const text = JSON.stringify(await buildAccountExport(OWNER, { storage }));

  assert.doesNotMatch(text, new RegExp(OTHER));
});

test('an account over the document cap is refused, not truncated', async () => {
  const storage = createMemoryStorage();
  await storage.set(userDoc(OWNER), { uid: OWNER, trust: liveTrust(OWNER) });
  for (let index = 0; index < 5; index += 1) {
    await storage.set(userSubDoc(OWNER, COMMITMENTS, `c${index}`), { title: `item ${index}` });
  }
  await assert.rejects(buildAccountExport(OWNER, { storage, maxDocuments: 4 }), (error: unknown) =>
    error instanceof ExportTooLargeError && error.limit === 'documents');
  // At the cap exactly, it answers.
  const exported = await buildAccountExport(OWNER, { storage, maxDocuments: 5 });
  assert.equal(exported.collections[COMMITMENTS]!.length, 5);
});

test('an account over the size cap is refused, not truncated', async () => {
  const storage = createMemoryStorage();
  await storage.set(userDoc(OWNER), { uid: OWNER, trust: liveTrust(OWNER) });
  await storage.set(userSubDoc(OWNER, COMMITMENTS, 'big'), { title: 'x'.repeat(2_000) });
  await assert.rejects(buildAccountExport(OWNER, { storage, maxChars: 1_000 }), (error: unknown) =>
    error instanceof ExportTooLargeError && error.limit === 'size');
});

// ── The route ──────────────────────────────────────────────────────

let auth: FakeAuthControls | null = null;

function begin(storage: StorageAdapter): void {
  auth = installFakeAuth();
  setStorageForTests(storage);
}

function end(): void {
  resetStorageForTests();
  auth?.restore();
  auth = null;
}

function exportRequest(uid: string | null, query = ''): Request {
  const headers = new Headers();
  if (uid) headers.set('authorization', `Bearer ${tokenFor(uid)}`);
  return new Request(`http://localhost:3000/api/mobile/account/export${query}`, { headers });
}

test('GET /api/mobile/account/export answers the caller\'s own account, and only theirs', async () => {
  const storage = createMemoryStorage();
  const owner = uidFor('ExportOwner');
  const other = uidFor('ExportOther');
  await seedEverywhere(storage, owner);
  await seedEverywhere(storage, other);
  begin(storage);
  try {
    // A uid named in the query is not read: the token decides whose account.
    const response = await exportGet(exportRequest(owner, `?uid=${other}`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json() as { account: { uid: string }; collections: Record<string, unknown[]> };
    assert.equal(body.account.uid, owner);
    assert.equal(body.collections[COMMITMENTS]!.length, 1);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(other));
    // The destructive-path check, as deletion does: a session revoked a minute
    // ago must not be able to take a copy of the whole account.
    assert.equal(auth!.lastForceRevocationCheck(), true);
  } finally {
    end();
  }
});

test('GET /api/mobile/account/export refuses without a token', async () => {
  begin(createMemoryStorage());
  try {
    const response = await exportGet(exportRequest(null));
    assert.equal(response.status, 401);
  } finally {
    end();
  }
});

test('GET /api/mobile/account/export allows three a day per account, then 429s — and another account is unaffected', async () => {
  const storage = createMemoryStorage();
  const owner = uidFor('ExportLimited');
  const other = uidFor('ExportUnaffected');
  await seedEverywhere(storage, owner);
  await seedEverywhere(storage, other);
  begin(storage);
  try {
    assert.equal(MAX_EXPORTS_PER_DAY, 3);
    for (let call = 1; call <= MAX_EXPORTS_PER_DAY; call += 1) {
      assert.equal((await exportGet(exportRequest(owner))).status, 200, `call ${call} was refused`);
    }
    const refused = await exportGet(exportRequest(owner));
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('cache-control'), 'no-store');
    // The same shape as the other daily-action 429s (profile/import).
    assert.deepEqual(await refused.json(), {
      success: false, error: 'too many exports today', reason: 'export_rate_limited', maxPerDay: MAX_EXPORTS_PER_DAY,
    });
    assert.equal((await exportGet(exportRequest(other))).status, 200);
  } finally {
    end();
  }
});

test('GET /api/mobile/account/export answers 413 export_too_large when the account is over the cap', async () => {
  const storage = createMemoryStorage();
  const owner = uidFor('ExportTooLarge');
  await storage.set(userDoc(owner), { uid: owner });
  // Nine one-megabyte documents: past the size cap without ten thousand writes.
  const chunk = 'x'.repeat(Math.ceil(EXPORT_MAX_CHARS / 8));
  for (let index = 0; index < 9; index += 1) {
    await storage.set(userSubDoc(owner, COMMITMENTS, `big${index}`), { title: chunk });
  }
  begin(storage);
  try {
    const response = await exportGet(exportRequest(owner));
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { success: false, error: 'export too large', reason: 'export_too_large' });
  } finally {
    end();
  }
});

test('the kept memory summary comes with an export (QA CA8.7)', async () => {
  // A model's paragraph about the person, kept so an unchanged memory costs no
  // second call: the person's to download, like the memory it summarizes.
  const storage = createMemoryStorage();
  await storage.set(userDoc(OWNER), { uid: OWNER, trust: liveTrust(OWNER) });
  const kept = { language: 'en', sentences: [{ text: 'Likes tea.', memoryIds: ['m1'] }], coveredCount: 1, totalCount: 1 };
  await storage.set(userSubDoc(OWNER, MEMORY_SUMMARIES, 'en'), kept);
  const { collections } = await buildAccountExport(OWNER, { storage });
  const data = collections[MEMORY_SUMMARIES]?.[0]?.data as { sentences?: Array<{ text: string }> } | undefined;
  assert.equal(data?.sentences?.[0]?.text, 'Likes tea.');
});
