/**
 * A subscribed calendar feed, from paste to unsubscribe (UC-3.4, #188).
 *
 * Everything here goes through the route handlers with a fake Firebase token,
 * the real memory storage adapter, the real in-memory KMS double and a fake
 * fetch — the one thing that is not real is the network, and `safeFetch` has
 * its own suite over TLS. `now` is injected and fixed; the domain applies it to
 * every command, so nothing here reads the wall clock's date.
 *
 * The acceptance criteria, each a test below:
 * - a Moodle export yields the expected counts and lectures never become commitments;
 * - refreshing twice creates no duplicates, and a SEQUENCE bump updates the pending row;
 * - auto-accept off: nothing becomes a commitment without an accept; on: commitments with an Activity entry and Undo;
 * - Firestore holds only the encrypted URL, and no log line or response contains it;
 * - unsubscribing removes busy blocks and pending proposals and keeps accepted commitments;
 * - the scheduler endpoint refuses unauthenticated calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryStorage, type MemoryStorageAdapter } from '../../lib/storage/memoryAdapter.ts';
import { getStorage, resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';
import { BUSY_BLOCKS, CALENDAR_SOURCES, ICS_FEED_ITEMS, ICS_FEEDS, PLANNING_STATE_CHANGES, USER_SCOPED_COLLECTIONS, userCol, userDoc, userSubDoc } from '../../lib/storage/paths.ts';
import { applyTrustAction } from '../../lib/pilot/pilotTrustStore.ts';
import { disconnectAccountCalendars } from '../../lib/calendar/calendarDisconnect.ts';
import { readBusyKindCounts } from '../../lib/calendar/busyBlocks.ts';
import { installFakeAuth, tokenFor, uidFor, type FakeAuthControls } from '../support/fakeAuth.ts';
import { createInMemoryKms, type InMemoryKms } from '../../lib/security/inMemoryKms.ts';
import { decryptField, fieldPurpose, FieldEncryptionError, KMS_KEY_ENV_VAR, resetFieldEncryptionForTests } from '../../lib/security/fieldEncryption.ts';
import { AUDIENCE_ENV_VAR, SCHEDULER_SA_ENV_VAR, type OidcPayload } from '../../lib/auth/schedulerOidc.ts';
import { applyParticipantCommands, getParticipantStateSnapshot } from '../../lib/services/mobile/participantState.ts';
import { listActivity } from '../../lib/services/activity/activityService.ts';
import { SafeFetchError, type SafeFetchOptions, type SafeFetchResult } from '../../lib/net/safeFetch.ts';
import {
  FAILURES_BEFORE_ERROR,
  MANUAL_REFRESH_COOLDOWN_MS,
  MAX_FEEDS_PER_USER,
  REFRESH_INTERVAL_MS,
  icsBusyBlocks,
  type IcsFeedDocument,
  type IcsFeedItemDocument,
} from '../../lib/calendar/icsFeeds.ts';
import {
  handleCreateFeed,
  handleDeadlineDecision,
  handleDeleteFeed,
  handleIcsRefreshTick,
  handleListFeeds,
  handleRefreshFeed,
  handleUpdateFeed,
  type IcsRouteDeps,
} from '../../lib/calendar/icsFeedRoutes.ts';
import { POST as realCreateRoute } from '../../src/app/api/mobile/calendar/ics/route.ts';
import { requireMobileUser } from '../../lib/auth/mobileAuth.ts';
import { resolveChangedEntityFacts } from '../../lib/services/dailyPlan/changedEntityFacts.ts';
import type { PlanningStateChange } from '../../src/contracts/v1/watcherContracts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOODLE = readFileSync(path.join(here, '..', 'fixtures', 'ics', 'moodle.ics'), 'utf8');

const BASE = 'http://127.0.0.1:4321';
const USER = uidFor('IcsFeedUser');
const OTHER = uidFor('IcsFeedOther');
const NOW = new Date('2026-10-05T08:00:00Z');
const SECRET = 'SECRETTOKEN0123456789abcdef';
const FEED_URL = `https://moodle.univ.example/calendar/export_execute.php?userid=42&authtoken=${SECRET}&preset_what=all`;
const HOST = 'moodle.univ.example';

/* ── Harness ───────────────────────────────────────────────────────── */

interface Harness {
  deps: IcsRouteDeps;
  kms: InMemoryKms;
  bodies: Map<string, string>;
  fetches: Array<{ url: string; options: SafeFetchOptions }>;
  logs: string[];
  clock: { now: Date };
  failNext: SafeFetchError | null;
  /** When set, a fetch waits for it: how a test holds a refresh mid-flight. */
  gate: { entered: () => void; release: Promise<void> } | null;
}

/** A gate a fetch will wait at, and a promise that resolves once a fetch is waiting. */
function holdFetches(h: Harness): { waiting: Promise<void>; release: () => void } {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  h.gate = { entered, release: new Promise<void>((resolve) => { release = resolve; }) };
  return { waiting, release: () => { h.gate = null; release(); } };
}

function harness(): Harness {
  const kms = createInMemoryKms();
  const bodies = new Map<string, string>();
  const fetches: Harness['fetches'] = [];
  const logs: string[] = [];
  const clock = { now: NOW };
  const h: Harness = {
    kms, bodies, fetches, logs, clock, failNext: null, gate: null,
    deps: {
      env: { NODE_ENV: 'test', ICS_FEEDS_ENABLED: 'true', [KMS_KEY_ENV_VAR]: kms.keyName } as NodeJS.ProcessEnv,
      now: () => clock.now,
      encryption: { kms, env: { NODE_ENV: 'test', [KMS_KEY_ENV_VAR]: kms.keyName } as NodeJS.ProcessEnv },
      log: (line) => logs.push(line),
      // Generous: in tests the worker transpiles TypeScript on start-up.
      classifyTimeoutMs: 15_000,
      fetch: async (url: string, options: SafeFetchOptions): Promise<SafeFetchResult> => {
        fetches.push({ url, options });
        if (h.gate) {
          const gate = h.gate;
          gate.entered();
          await gate.release;
        }
        if (h.failNext) {
          const error = h.failNext;
          h.failNext = null;
          throw error;
        }
        const body = bodies.get(url);
        if (body === undefined) throw new SafeFetchError('http_status', 404);
        return { notModified: false, body, etag: '"e1"', lastModified: null };
      },
    },
  };
  return h;
}

let auth: FakeAuthControls | null = null;
const consoleLines: string[] = [];

async function withWorld(run: (h: Harness) => Promise<void>): Promise<void> {
  setStorageForTests(createMemoryStorage());
  resetFieldEncryptionForTests();
  auth = installFakeAuth();
  const saved = { info: console.info, log: console.log, warn: console.warn, error: console.error };
  const capture = (...args: unknown[]) => { consoleLines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  console.info = capture; console.log = capture; console.warn = capture; console.error = capture;
  try {
    await withConsent(USER);
    await run(harness());
  } finally {
    Object.assign(console, saved);
    auth?.restore();
    auth = null;
    resetStorageForTests();
    resetFieldEncryptionForTests();
  }
}

async function withConsent(uid: string): Promise<void> {
  await applyTrustAction(uid, { type: 'record_first_value', at: NOW.toISOString() });
  await applyTrustAction(uid, { type: 'set_calendar_consent', granted: true, at: NOW.toISOString() });
}

function request(method: string, pathName: string, body?: unknown, uid: string | null = USER): Request {
  return new Request(`${BASE}${pathName}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(uid === null ? {} : { authorization: `Bearer ${tokenFor(uid)}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json(response: Response): Promise<Record<string, any>> {
  const text = await response.text();
  responseTexts.push(text);
  return JSON.parse(text) as Record<string, any>;
}
const responseTexts: string[] = [];

/** The uid a request's token names, as the route files resolve it before calling a handler. */
async function uidOf(req: Request): Promise<string> {
  return (await requireMobileUser(req)).uid;
}

async function call<A extends unknown[]>(
  handler: (req: Request, uid: string, ...rest: A) => Promise<Response>,
  req: Request,
  ...rest: A
): Promise<Response> {
  return handler(req, await uidOf(req), ...rest);
}

async function subscribe(h: Harness, body: Record<string, unknown> = {}, uid = USER): Promise<{ status: number; body: Record<string, any> }> {
  const response = await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url: FEED_URL, ...body }, uid), h.deps);
  return { status: response.status, body: await json(response) };
}

function fmt(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Item { uid: string; title: string; dueInHours: number; sequence?: number; stamp?: string }
interface Lecture { uid: string; startInHours: number; hours: number }

function calendar(items: Item[], lectures: Lecture[] = []): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN'];
  for (const item of items) {
    const due = fmt(NOW.getTime() + item.dueInHours * HOUR);
    lines.push('BEGIN:VEVENT', `UID:${item.uid}`, `SUMMARY:${item.title}`, `SEQUENCE:${item.sequence ?? 0}`,
      `DTSTAMP:${item.stamp ?? '20260915T080000Z'}`, `DTSTART:${due}`, `DTEND:${due}`, 'END:VEVENT');
  }
  for (const lecture of lectures) {
    const start = NOW.getTime() + lecture.startInHours * HOUR;
    lines.push('BEGIN:VEVENT', `UID:${lecture.uid}`, 'SUMMARY:Lecture', 'DTSTAMP:20260915T080000Z',
      `DTSTART:${fmt(start)}`, `DTEND:${fmt(start + lecture.hours * HOUR)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

async function items(uid = USER): Promise<IcsFeedItemDocument[]> {
  return (await getStorage().list<IcsFeedItemDocument>(userCol(uid, ICS_FEED_ITEMS))).map((row) => row.data);
}

async function feeds(uid = USER): Promise<IcsFeedDocument[]> {
  return (await getStorage().list<IcsFeedDocument>(userCol(uid, ICS_FEEDS))).map((row) => row.data);
}

async function commitments(uid = USER) {
  return Object.values((await getParticipantStateSnapshot(uid)).commitments);
}

async function refresh(h: Harness, feedId: string, uid = USER): Promise<Record<string, any>> {
  const response = await call(handleRefreshFeed, request('POST', `/api/mobile/calendar/ics/${feedId}/refresh`, undefined, uid), feedId, h.deps);
  // Manual refreshes are rate limited; the tests that are not about that step past it.
  h.clock.now = new Date(h.clock.now.getTime() + MANUAL_REFRESH_COOLDOWN_MS);
  return { status: response.status, ...(await json(response)) };
}

async function decide(h: Harness, feedId: string, itemKey: string, action: string, uid = USER) {
  const response = await call(handleDeadlineDecision, 
    request('POST', `/api/mobile/calendar/ics/${feedId}/deadlines/${itemKey}`, { action }, uid), feedId, itemKey, h.deps);
  return { status: response.status, body: await json(response) };
}

function byTitle(rows: IcsFeedItemDocument[], title: string): IcsFeedItemDocument {
  const row = rows.find((candidate) => candidate.title === title);
  assert.ok(row, `no item titled ${title}`);
  return row;
}

/** Everything under the user's tree plus the user document, as one string. */
async function dumpUserTree(uid = USER): Promise<string> {
  const parts: unknown[] = [await getStorage().get(userDoc(uid))];
  for (const collection of USER_SCOPED_COLLECTIONS) {
    parts.push(await getStorage().list(userCol(uid, collection)));
  }
  return JSON.stringify(parts);
}

/* ── Subscribe ─────────────────────────────────────────────────────── */

test('a Moodle export subscribes with a preview of its counts, and lectures become busy time, never commitments', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, MOODLE);
    const { status, body } = await subscribe(h, { label: 'CS101 Moodle' });
    assert.equal(status, 201);
    assert.deepEqual(body.preview, { deadlines: 4, busyBlocks: 4, skipped: 6 });
    assert.equal(body.feed.label, 'CS101 Moodle');
    assert.equal(body.feed.autoAcceptDeadlines, false);
    assert.equal(body.feed.pendingDeadlines, 4);
    // The whole key set, so a field added to the stored document cannot ride
    // along into the response by accident.
    assert.deepEqual(Object.keys(body.feed).sort(), [
      'autoAcceptDeadlines', 'busyBlocks', 'consecutiveFailures', 'feedId', 'label', 'lastErrorCode',
      'lastFetchedAt', 'nextFetchAt', 'pendingDeadlines', 'status',
    ]);
    const listed = await json(await call(handleListFeeds, request('GET', '/api/mobile/calendar/ics'), h.deps));
    assert.deepEqual(Object.keys(listed.feeds[0]).sort(), Object.keys(body.feed).sort());
    assert.deepEqual(Object.keys(listed.deadlines[0]).sort(), [
      'allDay', 'autoAccepted', 'commitmentId', 'dueAt', 'feedId', 'itemKey', 'notice', 'proposedDueAt', 'state', 'title',
    ]);

    const feedId = body.feed.feedId as string;
    const busy = await icsBusyBlocks(USER, feedId, { now: () => NOW });
    assert.equal(busy.length, 4);
    assert.ok(busy.every((block) => block.sourceKind === 'ics' && block.sourceId === `ics:${feedId}`));
    assert.equal((await items()).filter((item) => item.state === 'pending').length, 4);
    assert.deepEqual(await commitments(), [], 'a subscription made a commitment nobody accepted');
  });
});

test('Firestore holds the URL only encrypted, bound to this feed; no response and no log line contains it', async () => {
  consoleLines.length = 0;
  responseTexts.length = 0;
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, MOODLE);
    const { body } = await subscribe(h);
    const feedId = body.feed.feedId as string;
    const [feed] = await feeds();

    assert.equal(await decryptField(USER, fieldPurpose('ics-url', feedId), feed!.encryptedUrl, h.deps.encryption), FEED_URL);
    await assert.rejects(decryptField(USER, fieldPurpose('ics-url', '00000000-0000-4000-8000-000000000000'), feed!.encryptedUrl, h.deps.encryption));

    // Every flow that touches the URL: list, refresh (ok, failing, 304-less), rename, decide, the sweep, delete.
    await json(await call(handleListFeeds, request('GET', '/api/mobile/calendar/ics'), h.deps));
    await refresh(h, feedId);
    h.failNext = new SafeFetchError('timeout');
    await refresh(h, feedId);
    await json(await call(handleUpdateFeed, request('PATCH', `/api/mobile/calendar/ics/${feedId}`, { label: 'x' }), feedId, h.deps));
    const [first] = await items();
    await decide(h, feedId, first!.itemKey, 'accept');
    h.clock.now = new Date(h.clock.now.getTime() + REFRESH_INTERVAL_MS + HOUR);
    await json(await handleIcsRefreshTick(schedulerRequest('Bearer t'), { ...h.deps, env: { ...h.deps.env, ...SCHEDULER_ENV }, verify: async () => SCHEDULER }));
    // The two subscribe failures, too: an error path is where a URL leaks.
    const otherUrl = 'https://moodle.univ.example/other?authtoken=' + SECRET;
    h.bodies.set(otherUrl, '<html>');
    await json(await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url: otherUrl }), h.deps));
    h.failNext = new SafeFetchError('timeout');
    await json(await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url: otherUrl }), h.deps));

    const tree = await dumpUserTree();
    await json(await call(handleDeleteFeed, request('DELETE', `/api/mobile/calendar/ics/${feedId}`), feedId, h.deps));

    for (const [where, text] of [
      ['storage', tree],
      ['responses', responseTexts.join('\n')],
      ['service log', h.logs.join('\n')],
      ['console', consoleLines.join('\n')],
    ] as const) {
      assert.ok(!text.includes(SECRET), `${where} contains the feed token`);
      assert.ok(!text.includes('export_execute'), `${where} contains the feed path`);
      assert.ok(!text.includes(HOST), `${where} contains the feed host`);
    }
    assert.ok(h.logs.length >= 5, 'the flows above were expected to log');
    assert.ok(h.logs.some((line) => line.includes(`feed=${feedId}`)));
  });
});

test('a URL the guard refuses is a 400 with a reason, and nothing is stored or fetched', async () => {
  await withWorld(async (h) => {
    for (const [url, detail] of [
      ['http://moodle.univ.example/cal.ics', 'blocked_scheme'],
      ['https://169.254.169.254/computeMetadata/v1/', 'blocked_address'],
      ['https://10.0.0.5/cal.ics', 'blocked_address'],
      ['https://metadata.google.internal/', 'blocked_host'],
      ['https://moodle.univ.example:8443/cal.ics', 'blocked_port'],
      ['not a url', 'invalid_url'],
    ]) {
      const response = await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url }), h.deps);
      assert.equal(response.status, 400, url);
      assert.deepEqual(await response.json(), { success: false, error: 'invalid_url', reason: 'invalid_url', detail });
    }
    assert.equal(h.fetches.length, 0);
    assert.deepEqual(await feeds(), []);
  });
});

test('a page that is not a calendar, a failed fetch, an unknown key and missing KMS each refuse without storing', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, '<html>login</html>');
    assert.equal((await subscribe(h)).body.error, 'not_a_calendar');
    h.bodies.delete(FEED_URL);
    const failed = await subscribe(h);
    assert.deepEqual([failed.status, failed.body.error, failed.body.detail], [422, 'fetch_failed', 'http_status']);
    h.bodies.set(FEED_URL, MOODLE);
    assert.equal((await subscribe(h, { title: 'x' })).status, 400);
    assert.equal((await subscribe(h, { autoAcceptDeadlines: 'yes' })).status, 400);

    const noKms = await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url: FEED_URL }), { ...h.deps, encryption: { env: {} as NodeJS.ProcessEnv } });
    assert.equal(noKms.status, 503);
    assert.equal((await noKms.json()).error, 'encryption_unavailable');
    assert.deepEqual(await feeds(), []);
    assert.deepEqual(await items(), []);
  });
});

// QA v3 V3-F19-01: Google public calendars answer the server with `http_status`
// and nobody can tell which status — a 404 (not public), a 403/429 (refused)
// or a 5xx are different fixes. The subscribe log line now carries the number,
// and still nothing else: no URL, no host, no body.
// A Google secret iCal address carries its token in the path, not the query.
const PATH_TOKEN = 'PATHSECRET9876543210fedcba';
const PATH_FEED_URL = `https://calendar.google.example/calendar/ical/team%40group.example/private-${PATH_TOKEN}/basic.ics`;

test('a refused subscribe logs the HTTP status the calendar site answered with, and only that', async () => {
  await withWorld(async (h) => {
    for (const url of [FEED_URL, PATH_FEED_URL]) {
      for (const status of [404, 403, 429, 503]) {
        h.logs.length = 0;
        h.failNext = new SafeFetchError('http_status', status);
        const failed = await subscribe(h, { url });
        assert.deepEqual([failed.status, failed.body.error, failed.body.detail], [422, 'fetch_failed', 'http_status']);
        const lines = h.logs.filter((entry) => entry.startsWith('[ics] subscribe fetch refused'));
        assert.equal(lines.length, 1, `one subscribe log line for ${status}`);
        // The whole line, so nothing — a path, a token, a host — fits anywhere in it.
        assert.match(lines[0]!, new RegExp(`^\\[ics\\] subscribe fetch refused feed=[0-9a-f-]{36} host=[0-9a-f]{12} code=http_status status=${status}$`));
      }
    }
    // A refusal with no status says so rather than inventing one.
    h.logs.length = 0;
    h.failNext = new SafeFetchError('timeout');
    await subscribe(h, { url: PATH_FEED_URL });
    assert.match(h.logs.find((entry) => entry.startsWith('[ics] subscribe fetch refused'))!,
      /^\[ics\] subscribe fetch refused feed=[0-9a-f-]{36} host=[0-9a-f]{12} code=timeout$/);
    assert.deepEqual(await feeds(), []);
  });
});

test('a failed refresh logs the HTTP status the calendar site answered with, and only that', async () => {
  await withWorld(async (h) => {
    h.bodies.set(PATH_FEED_URL, calendar([]));
    const feedId = (await subscribe(h, { url: PATH_FEED_URL })).body.feed.feedId as string;
    for (const status of [404, 403, 429, 503]) {
      h.logs.length = 0;
      h.failNext = new SafeFetchError('http_status', status);
      assert.equal((await refresh(h, feedId)).outcome, 'failed');
      const lines = h.logs.filter((entry) => entry.startsWith('[ics] refresh failed'));
      assert.equal(lines.length, 1, `one refresh log line for ${status}`);
      assert.match(lines[0]!, new RegExp(`^\\[ics\\] refresh failed feed=${feedId} host=[0-9a-f]{12} code=http_status status=${status} failures=\\d+$`));
    }
    h.logs.length = 0;
    h.failNext = new SafeFetchError('timeout');
    await refresh(h, feedId);
    assert.match(h.logs.find((entry) => entry.startsWith('[ics] refresh failed'))!,
      new RegExp(`^\\[ics\\] refresh failed feed=${feedId} host=[0-9a-f]{12} code=timeout failures=\\d+$`));
  });
});

// A rule ical.js takes seconds to give up on (every 1461 days never lands on a
// 29 February). Finite on purpose: an unbounded regression makes these tests
// fail on the status rather than hang the suite; the never-terminating rule is
// covered in a child process in icsClassifyBounded.test.ts.
test('a calendar too expensive to read is refused at subscribe and fails a refresh, within the bound', { timeout: 60_000 }, async () => {
  await withWorld(async (h) => {
    const hanging = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:never', 'SUMMARY:Lecture',
      'DTSTAMP:20260915T000000Z', 'DTSTART:20261008T000000Z', 'DTEND:20261008T010000Z',
      'RRULE:FREQ=DAILY;INTERVAL=1461;BYMONTH=2;BYMONTHDAY=29', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
    h.bodies.set(FEED_URL, hanging);
    const refused = await handleCreateFeed(request('POST', '/api/mobile/calendar/ics', { url: FEED_URL }),
      await uidOf(request('GET', '/')), { ...h.deps, classifyTimeoutMs: 500 });
    assert.equal(refused.status, 422);
    assert.equal((await refused.json()).error, 'calendar_too_complex');
    assert.deepEqual(await feeds(), []);

    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    h.bodies.set(FEED_URL, hanging);
    const response = await handleRefreshFeed(request('POST', `/r/${feedId}`), await uidOf(request('GET', '/')), feedId,
      { ...h.deps, classifyTimeoutMs: 500 });
    assert.equal((await response.json()).outcome, 'failed');
    assert.equal((await feeds())[0]!.lastErrorCode, 'too_complex');
  });
});

test('at most five feeds; the flag, the token and the calendar consent are each checked', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    for (let i = 0; i < MAX_FEEDS_PER_USER; i += 1) assert.equal((await subscribe(h)).status, 201);
    const sixth = await subscribe(h);
    assert.deepEqual([sixth.status, sixth.body.error], [409, 'too_many_feeds']);

    const off = await call(handleCreateFeed, request('POST', '/api/mobile/calendar/ics', { url: FEED_URL }), { ...h.deps, env: {} as NodeJS.ProcessEnv });
    assert.equal(off.status, 404);
    const offByDefault = await realCreateRoute(request('POST', '/api/mobile/calendar/ics', { url: FEED_URL }));
    assert.equal(offByDefault.status, 404, 'the route is on without ICS_FEEDS_ENABLED=true');
    // Through the real route file: authentication is lexically there, before anything else.
    const anonymous = await realCreateRoute(request('POST', '/api/mobile/calendar/ics', { url: FEED_URL }, null));
    assert.equal(anonymous.status, 401);
    const noConsent = await subscribe(h, {}, OTHER);
    assert.deepEqual([noConsent.status, noConsent.body.error], [403, 'calendar_consent_required']);
  });
});

test('another account cannot see, refresh, change, decide on or delete my feed', async () => {
  await withWorld(async (h) => {
    await withConsent(OTHER);
    h.bodies.set(FEED_URL, calendar([{ uid: 'a', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const [item] = await items();

    const list = await json(await call(handleListFeeds, request('GET', '/api/mobile/calendar/ics', undefined, OTHER), h.deps));
    assert.deepEqual([list.feeds, list.deadlines], [[], []]);
    assert.equal((await refresh(h, feedId, OTHER)).status, 404);
    assert.equal((await call(handleUpdateFeed, request('PATCH', `/x/${feedId}`, { label: 'mine' }, OTHER), feedId, h.deps)).status, 404);
    assert.equal((await decide(h, feedId, item!.itemKey, 'accept', OTHER)).status, 404);
    assert.equal((await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`, undefined, OTHER), feedId, h.deps)).status, 404);
    assert.equal((await feeds()).length, 1);
    assert.deepEqual(await commitments(OTHER), []);
    assert.deepEqual(await commitments(USER), []);
  });
});

/* ── Refresh and dedupe ────────────────────────────────────────────── */

test('refreshing twice creates no duplicate proposals, and a SEQUENCE bump moves the pending one in place', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ], [{ uid: 'lec', startInHours: 5, hours: 2 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const before = await items();

    await refresh(h, feedId);
    await refresh(h, feedId);
    const after = await items();
    assert.equal(after.length, 2);
    assert.deepEqual(after.map((i) => i.itemKey).sort(), before.map((i) => i.itemKey).sort());
    assert.equal((await icsBusyBlocks(USER, feedId, { now: () => NOW })).length, 1, 'busy blocks duplicated');

    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 60, sequence: 1, stamp: '20260920T080000Z' },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ], [{ uid: 'lec', startInHours: 5, hours: 2 }]));
    await refresh(h, feedId);
    const moved = byTitle(await items(), 'Essay due');
    assert.equal(moved.itemKey, byTitle(before, 'Essay due').itemKey);
    assert.equal(moved.state, 'pending');
    assert.equal(moved.dueAt, new Date(NOW.getTime() + 60 * HOUR).toISOString());
    assert.equal(moved.sequence, 1);
    assert.equal((await items()).length, 2);

    // A stale copy with a lower SEQUENCE does not move it back.
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48, sequence: 0 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ]));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Essay due').dueAt, moved.dueAt);
  });
});

test('a conditional fetch sends the ETag only while the last full fetch is fresh', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    await refresh(h, feedId);
    assert.equal(h.fetches.at(-1)!.options.etag, '"e1"');
    h.clock.now = new Date(h.clock.now.getTime() + 2 * DAY);
    await refresh(h, feedId);
    assert.equal(h.fetches.at(-1)!.options.etag, undefined);
  });
});

test('a pending deadline that leaves the feed is withdrawn; an accepted one gets a notice and its commitment stays', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const lab = byTitle(await items(), 'Lab due');
    assert.equal((await decide(h, feedId, lab.itemKey, 'accept')).status, 200);

    h.bodies.set(FEED_URL, calendar([]));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Essay due').state, 'withdrawn');
    const removed = byTitle(await items(), 'Lab due');
    assert.deepEqual([removed.state, removed.notice], ['accepted', 'removed']);
    assert.equal((await commitments()).length, 1, 'a removal from the source deleted the user\'s commitment');

    // And back: withdrawn is proposed again, and the notice clears.
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ]));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Essay due').state, 'pending');
    assert.equal(byTitle(await items(), 'Lab due').notice, null);
  });
});

test('a past-due deadline that aged out of the window is neither withdrawn nor noticed', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'soon', title: 'Quiz due', dueInHours: 2 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const quiz = byTitle(await items(), 'Quiz due');
    await decide(h, feedId, quiz.itemKey, 'accept');
    h.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    h.bodies.set(FEED_URL, calendar([{ uid: 'soon', title: 'Quiz due', dueInHours: 2 }]));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Quiz due').notice, null);
  });
});

/* ── Deciding ──────────────────────────────────────────────────────── */

test('auto-accept off: nothing is a commitment until accepted, an accept is idempotent, and a dismissal comes back once if the deadline moves', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    await refresh(h, feedId);
    assert.deepEqual(await commitments(), []);

    const essay = byTitle(await items(), 'Essay due');
    const first = await decide(h, feedId, essay.itemKey, 'accept');
    assert.equal(first.status, 200);
    assert.equal(first.body.replayed, false);
    const second = await decide(h, feedId, essay.itemKey, 'accept');
    assert.equal(second.body.replayed, true);
    const made = await commitments();
    assert.equal(made.length, 1);
    assert.equal(made[0]!.title, 'Essay due');
    assert.equal(made[0]!.timeSpec.dueAt, new Date(NOW.getTime() + 48 * HOUR).toISOString());
    assert.equal(made[0]!.status, 'active');
    assert.equal(first.body.deadline.commitmentId, made[0]!.id);

    const lab = byTitle(await items(), 'Lab due');
    assert.equal((await decide(h, feedId, lab.itemKey, 'dismiss')).status, 200);
    assert.equal((await decide(h, feedId, lab.itemKey, 'accept')).status, 409);
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Lab due').state, 'rejected', 'an unchanged dismissal came back');

    const labMoved = (hours: number) => calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: hours, sequence: hours },
    ]);
    h.bodies.set(FEED_URL, labMoved(80));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Lab due').state, 'pending');
    await decide(h, feedId, lab.itemKey, 'dismiss');
    h.bodies.set(FEED_URL, labMoved(90));
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Lab due').state, 'rejected', 'a dismissal came back twice');
    assert.equal((await commitments()).length, 1);
  });
});

test('CA10.9: an all-day deadline has one shape after accept and after a move, read in the account time zone', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'allday', title: 'Report due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    await refresh(h, feedId);
    const user = await getStorage().get<Record<string, unknown>>(userDoc(USER));
    await getStorage().set(userDoc(USER), { ...user, timezone: 'Asia/Jerusalem' });
    // The importer marks a date-only deadline all-day, due at 23:59 local;
    // the row is what accept and apply_move read.
    const row = byTitle(await items(), 'Report due');
    await getStorage().set(userSubDoc(USER, ICS_FEED_ITEMS, row.itemKey), { ...row, allDay: true });

    assert.equal((await decide(h, feedId, row.itemKey, 'accept')).status, 200);
    const accepted = (await commitments())[0]!;
    assert.equal((accepted.timeSpec as { timezone?: string }).timezone, 'Asia/Jerusalem', 'the local hour was read in UTC');
    const acceptedAllDay = (accepted.timeSpec as { allDay?: boolean }).allDay ?? false;

    // The feed moves it to another all-day date; applying the move keeps the shape.
    const moved = new Date(NOW.getTime() + 96 * HOUR).toISOString();
    const accRow = byTitle(await items(), 'Report due');
    await getStorage().set(userSubDoc(USER, ICS_FEED_ITEMS, accRow.itemKey), {
      ...accRow, notice: 'moved', proposedDueAt: moved, proposedAllDay: true,
    });
    assert.equal((await decide(h, feedId, accRow.itemKey, 'apply_move')).status, 200);
    const after = (await commitments())[0]!;
    assert.equal(after.timeSpec.dueAt, moved);
    assert.equal((after.timeSpec as { allDay?: boolean }).allDay ?? false, acceptedAllDay, 'the same deadline changed shape on a move');
    assert.equal((after.timeSpec as { timezone?: string }).timezone, 'Asia/Jerusalem');
  });
});

test('two accepts of the same deadline arriving together make one commitment', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');

    // Both requests read the row as pending — the outer check cannot separate
    // them — so what has to hold is the claim inside the transaction.
    const [first, second] = await Promise.all([
      decide(h, feedId, essay.itemKey, 'accept'),
      decide(h, feedId, essay.itemKey, 'accept'),
    ]);
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal((await commitments()).length, 1, 'one deadline became two commitments');
    assert.equal(byTitle(await items(), 'Essay due').state, 'accepted');
  });
});

test('a refresh that auto-accepts cannot double an accept the user has just made', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    assert.equal((await commitments()).length, 1);
    // The row is already accepted; accepting it again replays rather than
    // making a second commitment for the same deadline.
    const again = await decide(h, feedId, essay.itemKey, 'accept');
    assert.equal(again.body.replayed, true);
    assert.equal((await commitments()).length, 1);
    // And a dismissed row cannot be accepted by a later refresh or a stale tap.
    await decide(h, feedId, essay.itemKey, 'undo');
    const afterUndo = await decide(h, feedId, essay.itemKey, 'accept');
    assert.deepEqual([afterUndo.status, afterUndo.body.error], [409, 'invalid_action']);
    assert.equal((await commitments()).filter((c) => c.status === 'active').length, 0);
  });
});

test('an item key is only decidable through the feed that proposed it', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const mine = (await subscribe(h)).body.feed.feedId as string;
    const other = (await subscribe(h)).body.feed.feedId as string;
    const row = (await items()).find((item) => item.feedId === mine)!;
    const wrongFeed = await decide(h, other, row.itemKey, 'accept');
    assert.deepEqual([wrongFeed.status, wrongFeed.body.error], [404, 'item_not_found']);
    assert.deepEqual(await commitments(), []);
  });
});

test('an accepted deadline the feed moves is not moved until the user applies it', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    await decide(h, feedId, essay.itemKey, 'accept');

    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 96, sequence: 1 }]));
    await refresh(h, feedId);
    const noticed = byTitle(await items(), 'Essay due');
    assert.deepEqual([noticed.notice, noticed.proposedDueAt], ['moved', new Date(NOW.getTime() + 96 * HOUR).toISOString()]);
    assert.equal((await commitments())[0]!.timeSpec.dueAt, new Date(NOW.getTime() + 48 * HOUR).toISOString());

    const listed = await json(await call(handleListFeeds, request('GET', '/api/mobile/calendar/ics'), h.deps));
    assert.equal(listed.deadlines[0].notice, 'moved');

    assert.equal((await decide(h, feedId, essay.itemKey, 'apply_move')).status, 200);
    assert.equal((await commitments())[0]!.timeSpec.dueAt, new Date(NOW.getTime() + 96 * HOUR).toISOString());
    assert.equal(byTitle(await items(), 'Essay due').notice, null);
    await refresh(h, feedId);
    assert.equal(byTitle(await items(), 'Essay due').notice, null, 'an applied move was noticed again');
  });
});

test('a deadline already past cannot be accepted', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'q', title: 'Quiz due', dueInHours: 1 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const quiz = byTitle(await items(), 'Quiz due');
    h.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const refused = await decide(h, feedId, quiz.itemKey, 'accept');
    assert.deepEqual([refused.status, refused.body.error], [409, 'past_due']);
    assert.deepEqual(await commitments(), []);
    assert.equal((await decide(h, feedId, quiz.itemKey, 'teleport')).status, 400);
  });
});

test('auto-accept on: each deadline becomes a commitment with an Activity entry, and Undo drops it for good', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ], [{ uid: 'lec', startInHours: 5, hours: 2 }]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;

    const made = await commitments();
    assert.deepEqual(made.map((c) => c.title).sort(), ['Essay due', 'Lab due'], 'a lecture became a commitment, or a deadline did not');
    assert.ok(made.every((c) => c.status === 'active'));
    const activity = await listActivity({ uid: USER });
    for (const commitment of made) {
      assert.ok(activity.items.some((entry) => entry.commitmentId === commitment.id), `no activity for ${commitment.title}`);
    }

    const listed = await json(await call(handleListFeeds, request('GET', '/api/mobile/calendar/ics'), h.deps));
    assert.equal(listed.deadlines.filter((d: any) => d.autoAccepted).length, 2, 'undo is not reachable from the list');

    await refresh(h, feedId);
    assert.equal((await commitments()).length, 2, 'a refresh auto-accepted twice');

    const essay = byTitle(await items(), 'Essay due');
    const undo = await decide(h, feedId, essay.itemKey, 'undo');
    assert.equal(undo.status, 200);
    const dropped = (await commitments()).find((c) => c.id === essay.commitmentId);
    assert.equal(dropped?.status, 'dropped');
    assert.equal(byTitle(await items(), 'Essay due').state, 'rejected');
    await refresh(h, feedId);
    assert.equal((await commitments()).filter((c) => c.status === 'active').length, 1, 'an undone deadline was re-accepted');

    // Undo is only for what the feed accepted on the user's behalf.
    await json(await call(handleUpdateFeed, request('PATCH', `/x/${feedId}`, { autoAcceptDeadlines: false }), feedId, h.deps));
    h.bodies.set(FEED_URL, calendar([{ uid: 'new', title: 'Report due', dueInHours: 100 }]));
    await refresh(h, feedId);
    const report = byTitle(await items(), 'Report due');
    assert.equal(report.state, 'pending', 'turning auto-accept off did not stop it');
    await decide(h, feedId, report.itemKey, 'accept');
    assert.equal((await decide(h, feedId, report.itemKey, 'undo')).status, 409);
  });
});

/* ── Failures ──────────────────────────────────────────────────────── */

test('CA2.3: undoing an auto-accepted deadline the person already deleted succeeds and keeps it deleted', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    assert.equal(essay.state, 'accepted');
    await applyParticipantCommands(USER, [{ type: 'Delete', commitmentId: essay.commitmentId!, now: new Date().toISOString() }]);
    const undo = await decide(h, feedId, essay.itemKey, 'undo');
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal((await commitments()).find((c) => c.id === essay.commitmentId)?.status, 'archived');
    assert.equal(byTitle(await items(), 'Essay due').state, 'rejected');
  });
});

test('failures back off, turn the feed to error after five, and a manual refresh is limited to one per five minutes', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const intervals: number[] = [];
    for (let i = 1; i <= FAILURES_BEFORE_ERROR; i += 1) {
      h.failNext = new SafeFetchError('timeout');
      const result = await refresh(h, feedId);
      assert.equal(result.outcome, 'failed');
      const [feed] = await feeds();
      intervals.push(Date.parse(feed!.nextFetchAt) - Date.parse(feed!.lastManualRefreshAt!));
      assert.equal(feed!.status, i >= FAILURES_BEFORE_ERROR ? 'error' : 'ok');
      assert.equal(feed!.lastErrorCode, 'timeout');
    }
    assert.deepEqual(intervals.map((ms) => ms / HOUR), [6, 12, 24, 48, 48]);
    const [broken] = await feeds();
    assert.ok(broken!.encryptedUrl, 'a failing feed lost its URL');

    const ok = await refresh(h, feedId);
    assert.equal(ok.outcome, 'updated');
    assert.deepEqual([(await feeds())[0]!.status, (await feeds())[0]!.consecutiveFailures], ['ok', 0]);

    const first = await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
    assert.equal(first.status, 200);
    const tooSoon = await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
    assert.equal(tooSoon.status, 429);
  });
});

test('a KMS outage defers the refresh without counting a failure; a blob that fails to decrypt counts, and is never cleared', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const [original] = await feeds();

    const outage = await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, {
      ...h.deps,
      encryption: {
        env: h.deps.encryption!.env,
        kms: { encrypt: h.kms.encrypt.bind(h.kms), decrypt: async () => { throw new FieldEncryptionError('kms_unavailable', 'unreachable'); } } as never,
      },
    });
    const deferred = await json(outage);
    assert.equal(deferred.outcome, 'kms_retry');
    assert.equal((await feeds())[0]!.consecutiveFailures, 0);
    assert.deepEqual((await feeds())[0]!.encryptedUrl, original!.encryptedUrl);
    assert.equal(h.fetches.length, 1, 'fetched without a URL');

    h.clock.now = new Date(h.clock.now.getTime() + MANUAL_REFRESH_COOLDOWN_MS);
    await getStorage().set(userSubDoc(USER, ICS_FEEDS, feedId), {
      ...(await feeds())[0]!,
      encryptedUrl: { ...original!.encryptedUrl, ciphertext: Buffer.from('tampered').toString('base64') },
    });
    const tampered = await refresh(h, feedId);
    assert.equal(tampered.outcome, 'failed');
    const [after] = await feeds();
    assert.equal(after!.consecutiveFailures, 1);
    assert.equal(after!.lastErrorCode, 'decrypt_failed');
    assert.ok(after!.encryptedUrl, 'the stored blob was cleared');
  });
});

/* ── Unsubscribe ───────────────────────────────────────────────────── */

test('unsubscribing deletes the URL, the busy blocks and the proposals, and keeps the commitments the user accepted', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
    ], [{ uid: 'lec', startInHours: 5, hours: 2 }, { uid: 'lec2', startInHours: 29, hours: 2 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    await decide(h, feedId, essay.itemKey, 'accept');
    assert.ok((await getStorage().get<Record<string, unknown>>(userDoc(USER)))?.icsNextFetchAt);

    const response = await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, busyBlocks: 2, proposals: 1 });

    assert.deepEqual(await feeds(), []);
    assert.deepEqual(await items(), []);
    assert.deepEqual(await getStorage().list(userCol(USER, BUSY_BLOCKS)), []);
    assert.deepEqual(await getStorage().list(userCol(USER, CALENDAR_SOURCES)), []);
    const kept = await commitments();
    assert.deepEqual(kept.map((c) => [c.title, c.status]), [['Essay due', 'active']]);
    assert.equal((await getStorage().get<Record<string, unknown>>(userDoc(USER)))?.icsNextFetchAt, undefined,
      'an account with no feeds is still in the refresh index');
  });
});

// Owner decision 2026-12-08 (V3-F19-04): the links have a switch of their own,
// apart from the phone calendar's.
test('the links switch alone decides subscribing and refreshing, not the phone calendar switch', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([], [{ uid: 'l', startInHours: 3, hours: 1 }]));
    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: false, at: NOW.toISOString() });
    await applyTrustAction(USER, { type: 'set_ics_consent', granted: true, at: NOW.toISOString() });
    const created = await subscribe(h);
    assert.equal(created.status, 201, 'the phone calendar switch still decides the links');
    const feedId = created.body.feed.feedId as string;

    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: true, at: NOW.toISOString() });
    await applyTrustAction(USER, { type: 'set_ics_consent', granted: false, at: NOW.toISOString() });
    const refused = await subscribe(h);
    assert.deepEqual([refused.status, refused.body.error], [403, 'calendar_consent_required']);
    const refresh = await call(handleRefreshFeed, request('POST', `/api/mobile/calendar/ics/${feedId}/refresh`), feedId, h.deps);
    assert.equal(refresh.status, 403);
  });
});

test('unsubscribing works without calendar consent, and only removes that feed', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'a', title: 'A due', dueInHours: 10 }], [{ uid: 'l', startInHours: 3, hours: 1 }]));
    const keep = (await subscribe(h)).body.feed.feedId as string;
    const drop = (await subscribe(h)).body.feed.feedId as string;
    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: false, at: NOW.toISOString() });
    assert.equal((await call(handleDeleteFeed, request('DELETE', `/x/${drop}`), drop, h.deps)).status, 200);
    assert.deepEqual((await feeds()).map((f) => f.feedId), [keep]);
    assert.equal((await items()).length, 1);
    assert.equal((await icsBusyBlocks(USER, keep, { now: () => NOW })).length, 1);
  });
});

/* ── The scheduled sweep ───────────────────────────────────────────── */

const SA = 'maybesitter-scheduler@example-project.iam.gserviceaccount.com';
const AUDIENCE = 'https://api.example.invalid';
const SCHEDULER_ENV: NodeJS.ProcessEnv = { NODE_ENV: 'test', [SCHEDULER_SA_ENV_VAR]: SA, [AUDIENCE_ENV_VAR]: AUDIENCE };
const SCHEDULER: OidcPayload = { email: SA, email_verified: true, aud: AUDIENCE, iss: 'https://accounts.google.com' };

function schedulerRequest(token: string | null) {
  return { headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? token : null) } };
}

const REFUSED: Array<[string, string | null, OidcPayload | 'throws']> = [
  ['no token', null, SCHEDULER],
  ['a Firebase user ID token', 'Bearer user-token', { email: 'someone@example.com', email_verified: true, aud: 'example-project', iss: 'https://securetoken.google.com/example-project' }],
  ['a different service account', 'Bearer t', { ...SCHEDULER, email: 'other@other-project.iam.gserviceaccount.com' }],
  ['a token for the wrong audience', 'Bearer t', { ...SCHEDULER, aud: 'https://staging.example.invalid' }],
  ['a token Google does not verify', 'Bearer t', 'throws'],
];

for (const [label, header, payload] of REFUSED) {
  test(`ics refresh endpoint: ${label} is refused with 401 and refreshes nothing`, async () => {
    let swept = false;
    const saved = console.warn;
    console.warn = () => undefined;
    try {
      const response = await handleIcsRefreshTick(schedulerRequest(header), {
        env: { ...SCHEDULER_ENV, ICS_FEEDS_ENABLED: 'true' },
        verify: async () => {
          if (payload === 'throws') throw new Error('bad signature');
          return payload;
        },
        tick: async () => {
          swept = true;
          return { accounts: 0, due: 0, updated: 0, notModified: 0, failed: 0, deferred: 0, paused: 0 };
        },
      });
      assert.equal(response.status, 401);
      assert.equal(swept, false);
    } finally {
      console.warn = saved;
    }
  });
}

test('the sweep refreshes exactly the feeds that are due, across accounts', async () => {
  await withWorld(async (h) => {
    await withConsent(OTHER);
    h.bodies.set(FEED_URL, calendar([{ uid: 'a', title: 'A due', dueInHours: 200 }]));
    const mine = (await subscribe(h)).body.feed.feedId as string;
    h.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    // A second feed on the *same* account, three hours younger: a sweep that
    // refreshed every feed of a due account rather than the due feeds would
    // fetch this one too.
    const notDue = (await subscribe(h)).body.feed.feedId as string;
    const theirs = (await subscribe(h, {}, OTHER)).body.feed.feedId as string;
    const fetchesBefore = h.fetches.length;

    // Six and a half hours after the first subscribe: mine is due, theirs is not.
    h.clock.now = new Date(NOW.getTime() + REFRESH_INTERVAL_MS + 30 * 60_000);
    const response = await handleIcsRefreshTick(schedulerRequest('Bearer t'), {
      ...h.deps, env: { ...h.deps.env, ...SCHEDULER_ENV }, verify: async () => SCHEDULER,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accounts: 1, due: 1, updated: 1, notModified: 0, failed: 0, deferred: 0, paused: 0 });
    assert.equal(h.fetches.length, fetchesBefore + 1);
    const refreshed = (await feeds(USER)).filter((feed) => feed.lastFetchedAt === h.clock.now.toISOString());
    assert.deepEqual(refreshed.map((feed) => feed.feedId), [mine], 'the sweep refreshed a feed that was not due');
    assert.notEqual((await feeds(OTHER))[0]!.lastFetchedAt, h.clock.now.toISOString());
    assert.ok(notDue && theirs);

    const disabled = await handleIcsRefreshTick(schedulerRequest('Bearer t'), {
      ...h.deps, env: { ...SCHEDULER_ENV }, verify: async () => SCHEDULER,
    });
    assert.deepEqual(await disabled.json(), { skipped: 'feature_disabled' });
  });
});

/* ── Races and withdrawn permission (review of #445) ───────────────── */

function everythingOf(h: Harness, feedId: string) {
  return (async () => ({
    feeds: (await feeds()).length,
    items: (await items()).filter((item) => item.feedId === feedId).length,
    busy: (await getStorage().list(userCol(USER, BUSY_BLOCKS))).length,
    sources: (await getStorage().list(userCol(USER, CALENDAR_SOURCES))).length,
    index: (await getStorage().get<Record<string, unknown>>(userDoc(USER)))?.icsNextFetchAt,
  }))();
}

const busyAndDeadlines = () => calendar(
  [{ uid: 'essay', title: 'Essay due', dueInHours: 48 }, { uid: 'lab', title: 'Lab due', dueInHours: 72 }],
  [{ uid: 'lec', startInHours: 5, hours: 2 }],
);

test('B2: unsubscribing while a refresh is fetching leaves nothing behind — no feed, no URL, no rows, no index', async () => {
  for (const autoAcceptDeadlines of [false, true]) {
    await withWorld(async (h) => {
      h.bodies.set(FEED_URL, calendar([]));
      const feedId = (await subscribe(h, { autoAcceptDeadlines })).body.feed.feedId as string;
      h.bodies.set(FEED_URL, busyAndDeadlines());

      const held = holdFetches(h);
      const refreshing = call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
      await held.waiting;
      const removed = await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps);
      assert.equal(removed.status, 200);
      held.release();
      const late = await refreshing;
      assert.equal(late.status, 404);

      assert.deepEqual(await everythingOf(h, feedId), { feeds: 0, items: 0, busy: 0, sources: 0, index: undefined },
        `auto-accept ${autoAcceptDeadlines}: an unsubscribed feed came back`);
      assert.ok(!(await dumpUserTree()).includes('encryptedUrl'));
      assert.deepEqual(await commitments(), [], 'a deleted feed auto-accepted a deadline');
    });
  }
});

test('B2: the scheduled sweep fetching when the feed is removed does not resurrect it either', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    h.bodies.set(FEED_URL, busyAndDeadlines());
    h.clock.now = new Date(NOW.getTime() + REFRESH_INTERVAL_MS + HOUR);
    const held = holdFetches(h);
    const sweeping = handleIcsRefreshTick(schedulerRequest('Bearer t'), {
      ...h.deps, env: { ...h.deps.env, ...SCHEDULER_ENV }, verify: async () => SCHEDULER,
    });
    await held.waiting;
    await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps);
    held.release();
    await sweeping;
    assert.deepEqual(await everythingOf(h, feedId), { feeds: 0, items: 0, busy: 0, sources: 0, index: undefined });
  });
});

test('B2: an account deleted while its feed is fetching gets no documents back, not even a user document', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;
    h.bodies.set(FEED_URL, busyAndDeadlines());
    const held = holdFetches(h);
    const refreshing = call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
    await held.waiting;
    // What account deletion does: deny first, then remove the tree.
    const user = await getStorage().get<Record<string, any>>(userDoc(USER));
    await getStorage().set(userDoc(USER), { ...user, trust: { ...user!.trust, deletedAt: NOW.toISOString() } });
    await getStorage().deleteTree(userDoc(USER));
    held.release();
    await refreshing;
    assert.equal(await getStorage().get(userDoc(USER)), null, 'the user document was recreated');
    for (const collection of USER_SCOPED_COLLECTIONS) {
      assert.deepEqual(await getStorage().list(userCol(USER, collection)), [], `${collection} came back`);
    }
  });
});

test('B2: an account marked deleted but not yet swept is not written to by a refresh', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    h.bodies.set(FEED_URL, busyAndDeadlines());
    const held = holdFetches(h);
    const refreshing = call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
    await held.waiting;
    const user = await getStorage().get<Record<string, any>>(userDoc(USER));
    const { icsNextFetchAt: _index, ...rest } = user!;
    await getStorage().set(userDoc(USER), { ...rest, trust: { ...user!.trust, deletedAt: NOW.toISOString() } });
    held.release();
    assert.equal((await refreshing).status, 404);
    const after = await everythingOf(h, feedId);
    assert.deepEqual([after.items, after.busy, after.index], [0, 0, undefined]);
  });
});

test('F1: a scheduled refresh without the links consent (its own switch since 2026-12-08) fetches nothing and pauses the feed, and resumes when consent is back', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, busyAndDeadlines());
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const fetchesBefore = h.fetches.length;
    await applyTrustAction(USER, { type: 'set_ics_consent', granted: false, at: NOW.toISOString() });

    const sweep = async () => {
      h.clock.now = new Date(h.clock.now.getTime() + REFRESH_INTERVAL_MS + HOUR);
      const response = await handleIcsRefreshTick(schedulerRequest('Bearer t'), {
        ...h.deps, env: { ...h.deps.env, ...SCHEDULER_ENV }, verify: async () => SCHEDULER,
      });
      return response.json();
    };
    const paused = await sweep();
    assert.equal(paused.paused, 1);
    assert.equal(h.fetches.length, fetchesBefore, 'the URL was fetched without consent');
    const [feed] = await feeds();
    assert.deepEqual([feed!.status, feed!.lastErrorCode, feed!.consecutiveFailures], ['paused', 'consent_required', 0]);
    assert.ok(feed!.encryptedUrl);

    await applyTrustAction(USER, { type: 'set_ics_consent', granted: true, at: NOW.toISOString() });
    const resumed = await sweep();
    assert.equal(resumed.updated, 1);
    assert.equal((await feeds())[0]!.status, 'ok');
    assert.ok(feedId);
  });
});

// Review of #900: an installed app has one calendar switch and sends only
// `set_calendar_consent`. Links never answered apart follow it, both ways, and
// a disconnect leaves them following, so that switch can bring them back.
test('an installed one-switch app: turning "Calendar" off stops the links, and on again restarts them, also after a disconnect', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, busyAndDeadlines());
    await subscribe(h);
    const sweep = async () => {
      h.clock.now = new Date(h.clock.now.getTime() + REFRESH_INTERVAL_MS + HOUR);
      const response = await handleIcsRefreshTick(schedulerRequest('Bearer t'), {
        ...h.deps, env: { ...h.deps.env, ...SCHEDULER_ENV }, verify: async () => SCHEDULER,
      });
      return response.json();
    };
    const linksCount = async () => (await readBusyKindCounts(getStorage(), USER))('ics');

    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: false, at: NOW.toISOString() });
    const fetchesBefore = h.fetches.length;
    assert.equal((await sweep()).paused, 1, 'the links kept refreshing after "Calendar" was turned off');
    assert.equal(h.fetches.length, fetchesBefore);
    assert.equal(await linksCount(), false, 'the links kept counting after "Calendar" was turned off');

    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: true, at: NOW.toISOString() });
    assert.equal((await sweep()).updated, 1);
    assert.equal(await linksCount(), true);

    // Delta review: the links answered apart first (the two-switch app turned
    // them off), so only the disconnect's own clearing lets the one switch
    // reach them again. The calendar going off does not clear an off answer.
    await applyTrustAction(USER, { type: 'set_ics_consent', granted: false, at: h.clock.now.toISOString() });
    assert.equal(await linksCount(), false, 'fixture: the links were not turned off apart');
    await disconnectAccountCalendars(USER, { storage: getStorage(), now: () => h.clock.now });
    assert.equal(await linksCount(), false);
    const trustAfter = (await getStorage().get<{ trust?: { icsConsent?: unknown } }>(userDoc(USER)))?.trust;
    assert.equal(trustAfter?.icsConsent, null, 'the disconnect left the links answer pinned');
    await applyTrustAction(USER, { type: 'set_calendar_consent', granted: true, at: h.clock.now.toISOString() });
    assert.equal(await linksCount(), true, 'after a disconnect the one switch could not bring the links back');
    assert.equal((await sweep()).updated, 1);
    assert.equal((await feeds())[0]!.status, 'ok');
  });
});

test('F2: ten manual refreshes at once fetch once', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const before = h.fetches.length;
    const responses = await Promise.all(Array.from({ length: 10 }, () =>
      call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps)));
    assert.equal(h.fetches.length - before, 1);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 429, 429, 429, 429, 429, 429, 429, 429, 429]);
  });
});

test('F3: twelve subscribes at once make at most five feeds', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const results = await Promise.all(Array.from({ length: 12 }, () => subscribe(h)));
    assert.equal((await feeds()).length, MAX_FEEDS_PER_USER);
    assert.equal(results.filter((r) => r.status === 201).length, MAX_FEEDS_PER_USER);
    assert.ok(results.filter((r) => r.status !== 201).every((r) => r.body.error === 'too_many_feeds'));
  });
});

test('F4: a dismissal racing an accept does not overwrite it', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    const storage = getStorage() as unknown as MemoryStorageAdapter;
    let armed = true;
    // The competing write lands between the dismissal's read and its commit —
    // exactly where a second instance's accept would.
    storage.setBeforeCommitHookForTests(async () => {
      if (!armed) return;
      armed = false;
      await storage.set(userSubDoc(USER, ICS_FEED_ITEMS, essay.itemKey), {
        ...essay, state: 'accepted', commitmentId: 'accepted-elsewhere', updatedAt: NOW.toISOString(),
      });
    });
    try {
      const dismissed = await decide(h, feedId, essay.itemKey, 'dismiss');
      assert.deepEqual([dismissed.status, dismissed.body.error], [409, 'invalid_action']);
    } finally {
      storage.setBeforeCommitHookForTests(null);
    }
    const row = byTitle(await items(), 'Essay due');
    assert.deepEqual([row.state, row.commitmentId], ['accepted', 'accepted-elsewhere']);
  });
});

/**
 * Runs `action` just before the `n`th transaction after the next fetch
 * returns commits — between that transaction's reads and its commit, which is
 * exactly where a competing instance's write lands. The fetch is `h.deps.fetch`
 * wrapped, so it counts only transactions of the refresh under test.
 */
function afterFetchTransaction(h: Harness, n: number, action: () => Promise<void>, fetch?: IcsRouteDeps['fetch']): IcsRouteDeps {
  const storage = getStorage() as unknown as MemoryStorageAdapter;
  let fetched = false;
  let seen = 0;
  storage.setBeforeCommitHookForTests(async ({ attempt }) => {
    if (!fetched || attempt !== 1) return;
    seen += 1;
    if (seen === n) await action();
  });
  const inner = fetch ?? h.deps.fetch!;
  return {
    ...h.deps,
    fetch: async (url, options) => {
      const result = await inner(url, options);
      fetched = true;
      return result;
    },
  };
}

function clearHook(): void {
  (getStorage() as unknown as MemoryStorageAdapter).setBeforeCommitHookForTests(null);
}

test('B2: unsubscribe removes the feed document before the data it wrote', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, busyAndDeadlines());
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    // Order is the guarantee: a refresh commits by re-reading the feed
    // document, so data deleted while that document still exists can be
    // written back by a refresh that commits in between.
    const real = getStorage();
    const order: string[] = [];
    const note = (path: string) => {
      if (path.includes(`/${ICS_FEEDS}/`)) order.push('feed');
      else if (path.includes(`/${ICS_FEED_ITEMS}/`) || path.includes(`/${BUSY_BLOCKS}/`) || path.includes(`/${CALENDAR_SOURCES}/`)) order.push('data');
    };
    setStorageForTests(new Proxy(real, {
      get(target, key, receiver) {
        if (key === 'delete') return async (path: string) => { note(path); return target.delete(path); };
        if (key === 'runTransaction') {
          return (fn: (tx: any) => Promise<unknown>) => target.runTransaction((tx) => fn(new Proxy(tx, {
            get(t, k) {
              if (k === 'delete') return (path: string) => { note(path); return t.delete(path); };
              const value = (t as any)[k];
              return typeof value === 'function' ? value.bind(t) : value;
            },
          })));
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }));
    try {
      assert.equal((await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps)).status, 200);
    } finally {
      setStorageForTests(real);
    }
    assert.ok(order.length > 1);
    assert.equal(order[0], 'feed', `deleted in this order: ${order.join(', ')}`);
  });
});

test('B2: an index written while the feed is being removed is re-read, not written from a stale list', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    // Not modified: after the fetch there are exactly two transactions — the
    // feed patch and the index. The unsubscribe lands inside the second.
    const deps = afterFetchTransaction(h, 2, async () => {
      await getStorage().delete(userSubDoc(USER, ICS_FEEDS, feedId));
    }, async () => ({ notModified: true, etag: null, lastModified: null }));
    try {
      await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, deps);
    } finally {
      clearHook();
    }
    assert.equal((await getStorage().get<Record<string, unknown>>(userDoc(USER)))?.icsNextFetchAt, undefined,
      'the scheduler index still points at a feed that is gone');
  });
});

test('B2: an auto-accept already on its way when the feed is removed makes no commitment', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    // After the fetch: the new row, the feed patch, then the accept.
    const deps = afterFetchTransaction(h, 3, async () => {
      await getStorage().delete(userSubDoc(USER, ICS_FEEDS, feedId));
    });
    try {
      await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, deps);
    } finally {
      clearHook();
    }
    assert.deepEqual(await commitments(), [], 'a feed removed mid-refresh still auto-accepted');
  });
});

test('F4: a refresh does not write a proposal back over an accept made while it was running', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 48 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const essay = byTitle(await items(), 'Essay due');
    h.bodies.set(FEED_URL, calendar([{ uid: 'essay', title: 'Essay due', dueInHours: 60, sequence: 1 }]));
    // The first transaction after the fetch is this row's.
    const deps = afterFetchTransaction(h, 1, async () => {
      await getStorage().set(userSubDoc(USER, ICS_FEED_ITEMS, essay.itemKey), {
        ...essay, state: 'accepted', commitmentId: 'accepted-meanwhile',
      });
    });
    try {
      await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, deps);
    } finally {
      clearHook();
    }
    const row = byTitle(await items(), 'Essay due');
    assert.deepEqual([row.state, row.commitmentId, row.notice], ['accepted', 'accepted-meanwhile', 'moved']);
  });
});

test('after consent is withdrawn: no refresh, no accept, no move — but skip, undo and remove still work', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([
      { uid: 'essay', title: 'Essay due', dueInHours: 48 },
      { uid: 'lab', title: 'Lab due', dueInHours: 72 },
      { uid: 'quiz', title: 'Quiz due', dueInHours: 90 },
    ]));
    const feedId = (await subscribe(h, { autoAcceptDeadlines: true })).body.feed.feedId as string;
    const quiz = byTitle(await items(), 'Quiz due');
    // Two turned back into pending proposals, one moved notice on the auto-accepted quiz.
    for (const title of ['Essay due', 'Lab due']) {
      const row = byTitle(await items(), title);
      await decide(h, feedId, row.itemKey, 'undo');
      await getStorage().set(userSubDoc(USER, ICS_FEED_ITEMS, row.itemKey), { ...byTitle(await items(), title), state: 'pending', commitmentId: null, autoAccepted: false });
    }
    await getStorage().set(userSubDoc(USER, ICS_FEED_ITEMS, quiz.itemKey), {
      ...byTitle(await items(), 'Quiz due'), notice: 'moved', proposedDueAt: new Date(NOW.getTime() + 100 * HOUR).toISOString(),
    });
    await applyTrustAction(USER, { type: 'set_ics_consent', granted: false, at: NOW.toISOString() });
    const activeBefore = (await commitments()).filter((c) => c.status === 'active').length;
    const fetchesBefore = h.fetches.length;

    const refresh = await call(handleRefreshFeed, request('POST', `/r/${feedId}`), feedId, h.deps);
    assert.deepEqual([refresh.status, (await refresh.json()).reason], [403, 'calendar_consent_required']);
    assert.equal(h.fetches.length, fetchesBefore);

    const essay = byTitle(await items(), 'Essay due');
    const accepted = await decide(h, feedId, essay.itemKey, 'accept');
    assert.deepEqual([accepted.status, accepted.body.reason], [403, 'consent_required']);
    const moved = await decide(h, feedId, quiz.itemKey, 'apply_move');
    assert.deepEqual([moved.status, moved.body.reason], [403, 'consent_required']);
    assert.equal((await commitments()).filter((c) => c.status === 'active').length, activeBefore);

    assert.equal((await decide(h, feedId, essay.itemKey, 'dismiss')).status, 200);
    assert.equal((await decide(h, feedId, quiz.itemKey, 'undo')).status, 200);
    assert.equal((await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps)).status, 200);
  });
});

/* ── #611: a feed's busy time announces itself to the replan tick ─── */

/** The change rows written since the last call, and the collection emptied, as a tick's drain would. */
async function drainChangeRows(uid = USER): Promise<PlanningStateChange[]> {
  const collection = userCol(uid, PLANNING_STATE_CHANGES);
  const found = await getStorage().list<PlanningStateChange>(collection);
  for (const row of found) await getStorage().delete(`${collection}/${row.id}`);
  return found.map((row) => row.data);
}

async function feedBlockIds(feedId: string): Promise<string[]> {
  return (await icsBusyBlocks(USER, feedId, { now: () => NOW })).map((block) => block.blockId).sort();
}

test('#611: a subscribe announces each lecture once; an identical refresh announces nothing; a moved lecture is two rows and a dropped one is one', async () => {
  await withWorld(async (h) => {
    const lectures: Lecture[] = [
      { uid: 'l1', startInHours: 3, hours: 1 },
      { uid: 'l2', startInHours: 27, hours: 1 },
      { uid: 'l3', startInHours: 51, hours: 2 },
    ];
    h.bodies.set(FEED_URL, calendar([], lectures));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const first = await feedBlockIds(feedId);
    assert.equal(first.length, 3);
    const announced = await drainChangeRows();
    assert.deepEqual(announced.map((row) => row.entityId).sort(), first);
    assert.ok(announced.every((row) => row.source === 'calendar' && row.scopeId === USER));
    assert.ok(!JSON.stringify(announced).includes(feedId), 'a row names no feed');

    assert.equal((await refresh(h, feedId)).outcome, 'updated');
    assert.deepEqual(await drainChangeRows(), [], 'the same feed, fetched again, changed nothing the planner reads');

    h.bodies.set(FEED_URL, calendar([], [lectures[0]!, { uid: 'l2', startInHours: 28, hours: 1 }, lectures[2]!]));
    assert.equal((await refresh(h, feedId)).outcome, 'updated');
    const moved = await drainChangeRows();
    const second = await feedBlockIds(feedId);
    const gone = first.filter((id) => !second.includes(id));
    const arrived = second.filter((id) => !first.includes(id));
    assert.deepEqual([gone.length, arrived.length], [1, 1]);
    assert.deepEqual(moved.map((row) => row.entityId).sort(), [...gone, ...arrived].sort(), 'a moved lecture is its old id and its new id');
    const facts = await resolveChangedEntityFacts(USER, moved, { storage: getStorage() });
    const byEntity = new Map(moved.map((row) => [row.entityId, facts.get(row.changeId)] as const));
    const freed = byEntity.get(gone[0]!);
    assert.deepEqual([freed?.interval, freed?.blocking], [null, false]);
    assert.ok(freed?.previousInterval, 'the freed lecture says where it was');
    assert.equal(byEntity.get(arrived[0]!)?.blocking, true);

    h.bodies.set(FEED_URL, calendar([], [lectures[0]!, { uid: 'l2', startInHours: 28, hours: 1 }]));
    assert.equal((await refresh(h, feedId)).outcome, 'updated');
    const third = await feedBlockIds(feedId);
    assert.deepEqual((await drainChangeRows()).map((row) => row.entityId), second.filter((id) => !third.includes(id)));
  });
});

test('#611: a semester feed re-synced unchanged writes no row at all', async () => {
  await withWorld(async (h) => {
    // Three hundred lectures over the next twenty-five days: a full timetable.
    const semester: Lecture[] = Array.from({ length: 300 }, (_, index) => ({ uid: `lec-${index}`, startInHours: 1 + index * 2, hours: 1 }));
    h.bodies.set(FEED_URL, calendar([], semester));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    assert.equal((await feedBlockIds(feedId)).length, 300);
    assert.equal((await drainChangeRows()).length, 300, 'the first sync announces each lecture once');

    for (let refreshes = 0; refreshes < 3; refreshes += 1) {
      assert.equal((await refresh(h, feedId)).outcome, 'updated');
    }
    assert.deepEqual(await drainChangeRows(), [], 'three full refreshes of an unchanged semester: no rows');
  });
});

test('#611: unsubscribing announces every busy block the feed held, as free time', async () => {
  await withWorld(async (h) => {
    h.bodies.set(FEED_URL, calendar([], [{ uid: 'l1', startInHours: 3, hours: 1 }, { uid: 'l2', startInHours: 27, hours: 1 }]));
    const feedId = (await subscribe(h)).body.feed.feedId as string;
    const held = await feedBlockIds(feedId);
    await drainChangeRows();

    assert.equal((await call(handleDeleteFeed, request('DELETE', `/x/${feedId}`), feedId, h.deps)).status, 200);
    const announced = await drainChangeRows();
    assert.deepEqual(announced.map((row) => row.entityId).sort(), held);
    const facts = await resolveChangedEntityFacts(USER, announced, { storage: getStorage() });
    assert.ok(announced.every((row) => facts.get(row.changeId)?.interval === null));
  });
});
