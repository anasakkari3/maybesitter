import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { resetAuthForTests, setAuthRepository } from '../auth';
import { createFakeAuthRepository } from '../../auth/fakeAuthRepository';
import { syncLocalStorePurchases } from '../endpoints/purchases';
import { NotFoundError } from '../errors';

/**
 * `PUT /api/mobile/purchases/local-store` (payments lane, 2026-12-09): the
 * development grant path. The body is exactly what the route accepts; the
 * answer is the fixture the route itself produced.
 */
const FIXTURES = join(__dirname, '..', '__fixtures__');
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const GOAL = 'com.maybesitter.app.sub.goal_plans.monthly';

let requests: { url: string; method: string; body: unknown }[] = [];

function serve(body: unknown, status = 200): void {
  (globalThis as { fetch: unknown }).fetch = jest.fn(async (url: string, init: RequestInit) => {
    requests.push({ url, method: init.method as string, body: init.body === undefined ? undefined : JSON.parse(init.body as string) });
    return { status, text: async () => JSON.stringify(body), headers: { get: () => null } };
  }) as never;
}

beforeEach(() => {
  requests = [];
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost:3000';
  setAuthRepository(createFakeAuthRepository({
    initialUser: { uid: 'u1', email: null, emailVerified: true, displayName: null, providerIds: ['password'] },
  }));
});

afterEach(() => {
  resetAuthForTests();
  jest.restoreAllMocks();
});

describe('reporting the local store', () => {
  it('sends the whole active set and nothing else, and parses the list the route answered', async () => {
    serve(fixture('purchases.localStore.synced'));
    const body = await syncLocalStorePurchases([GOAL], { asUid: 'u1' });
    expect(requests).toEqual([{ url: 'http://localhost:3000/api/mobile/purchases/local-store', method: 'PUT', body: { productIds: [GOAL] } }]);
    expect(body.features.find(feature => feature.id === 'goal_plans')).toMatchObject({ enabled: true, reason: 'entitled' });
  });

  it('reads the refusal a production server answers as not found', async () => {
    serve({ success: false, error: 'not found', reason: 'feature_unavailable' }, 404);
    await expect(syncLocalStorePurchases([GOAL])).rejects.toBeInstanceOf(NotFoundError);
  });
});
