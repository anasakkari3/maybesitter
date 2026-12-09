/**
 * A clean AI import spends one of the day's three, through the real route
 * (PR 902 review): refusals have their own allowance, and nothing about that
 * may make a clean import free.
 *
 * The model is a stand-in for a local Ollama on 127.0.0.1, inside this test
 * process, answering one candidate: no real model is called. The provider
 * reads its base URL when its module first loads, so the server is started
 * and the environment set before anything from the app is imported.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ response: JSON.stringify({ candidates: [{
      kind: 'fact', category: 'work_study', content: 'Is a nurse',
      targetDate: null, confidence: 0.9, relation: 'new', relatesTo: null,
    }] }) }));
  });
});
/** Starts the stand-in, then loads the app: the provider reads its URL on load. */
async function load() {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.MAYBESITTER_LLM_PROVIDER = 'ollama';
  process.env.MAYBESITTER_LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.MAYBESITTER_FEATURE_MEMORY = 'true';
  return {
    ...await import('../support/liveAccount.ts'),
    ...await import('../../lib/storage/memoryAdapter.ts'),
    ...await import('../../lib/storage/index.ts'),
    ...await import('../support/fakeAuth.ts'),
    ...await import('../../lib/consents/aiConsentService.ts'),
    ...await import('../../src/contracts/v1/consentContracts.ts'),
    importPost: (await import('../../src/app/api/mobile/profile/import/route.ts')).POST,
    ...await import('../../lib/llm/usageGuard.ts'),
  };
}

test.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test('a clean import through the route is counted against the three and names no refusal', async () => {
  const {
    seedLiveAccount, createMemoryStorage, resetStorageForTests, setStorageForTests, installFakeAuth, tokenFor, uidFor,
    setAiConsent, AI_CONSENT_VERSION, importPost, actionsToday,
  } = await load();
  const UID = uidFor('ImportCleanCountedUser');
  const auth = installFakeAuth();
  setStorageForTests(createMemoryStorage());
  try {
    await seedLiveAccount(UID);
    await setAiConsent(UID, { state: 'granted', version: AI_CONSENT_VERSION });
    const headers = new Headers({ 'content-type': 'application/json', authorization: `Bearer ${tokenFor(UID)}` });
    const response = await importPost(new Request('http://127.0.0.1:4321/api/mobile/profile/import', {
      method: 'POST', headers, body: JSON.stringify({ text: 'Works as a nurse.', assistant: 'chatgpt' }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, any>;
    assert.equal(body.degraded, false, 'the stand-in model was read');
    assert.equal(body.candidates.length, 1);
    assert.equal('refused' in body, false);
    assert.equal('rejectedLine' in body, false);
    assert.equal(await actionsToday(UID, 'ai_context_import'), 1, 'a clean import spends one of the three');
    assert.equal(await actionsToday(UID, 'ai_context_import_refused'), 0);
  } finally {
    resetStorageForTests();
    auth.restore();
  }
});
