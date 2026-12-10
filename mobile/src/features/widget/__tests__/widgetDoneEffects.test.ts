/**
 * The real effects behind the widget's Done (launch10): the API call it makes,
 * the account it makes it as, and what it does with no session.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import * as commitments from '../../../api/endpoints/commitments';
import { AccountChangedError, ConflictError } from '../../../api/errors';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { enqueueTap, loadOutbox } from '../../../lib/deviceSettings/actionOutbox';
import * as notifications from 'expo-notifications';
import { widgetDoneDeps } from '../widgetDoneEffects';

const ME = 'uid-me';
const ID = '00000000-0000-4000-8000-000000000001';
const user = (uid: string) => ({ uid, email: null, emailVerified: true, displayName: null, providerIds: [] });
const deps = () => widgetDoneDeps(async () => {});
const queue = () => enqueueTap(ME, { commitmentId: 'c1', action: 'complete', notificationId: 'widget:c1' }, () => ID, new Date());

beforeEach(async () => {
  await AsyncStorage.clear();
  setAuthRepository(createFakeAuthRepository({ initialUser: user(ME) }));
});

afterEach(() => {
  resetAuthForTests();
  jest.restoreAllMocks();
});

describe('sending', () => {
  it('is the commitment action every Done in the app uses, under this account, with the idempotency key', async () => {
    const act = jest.spyOn(commitments, 'actOnCommitment').mockResolvedValue({} as never);
    await queue();
    const heard: unknown[] = [];
    await deps().flush(ME, (item, outcome, error) => { heard.push([item.commitmentId, outcome, error]); });
    expect(act.mock.calls).toEqual([['c1', 'complete', { clientActionId: ID, asUid: ME }]]);
    expect(heard).toEqual([['c1', 'sent', null]]);
    expect((await loadOutbox(ME)).items).toEqual([]);
  });

  it('reports why it was refused', async () => {
    const refusal = new ConflictError('closed');
    jest.spyOn(commitments, 'actOnCommitment').mockRejectedValue(refusal);
    await queue();
    const heard: unknown[] = [];
    await deps().flush(ME, (_item, outcome, error) => { heard.push(outcome, error); });
    expect(heard).toEqual(['drop', refusal]);
  });

  it('keeps it when the account changed on the way', async () => {
    jest.spyOn(commitments, 'actOnCommitment').mockRejectedValue(new AccountChangedError('switched'));
    await queue();
    await deps().flush(ME, () => undefined);
    expect((await loadOutbox(ME)).items).toHaveLength(1);
  });

  it('asks nothing of the server while somebody else is signed in', async () => {
    setAuthRepository(createFakeAuthRepository({ initialUser: user('uid-other') }));
    const act = jest.spyOn(commitments, 'actOnCommitment').mockResolvedValue({} as never);
    await queue();
    await deps().flush(ME, () => undefined);
    expect(act).not.toHaveBeenCalled();
    expect((await loadOutbox(ME)).items).toHaveLength(1);
  });
});

describe('the session', () => {
  it('is the one Firebase restored, or none', async () => {
    expect(await deps().signedInAccount()).toBe(ME);
    expect(deps().currentAccount()).toBe(ME);
    expect(await deps().hasToken()).toBe(true);
    const signedOut = createFakeAuthRepository();
    setAuthRepository({ ...signedOut, getIdToken: async () => null });
    expect(await deps().hasToken()).toBe(false);
    setAuthRepository({ ...signedOut, getIdToken: async () => { throw new Error('x'); } });
    expect(await deps().hasToken()).toBe(false);
  });
});

it('takes every reminder of the finished commitment off the phone', async () => {
  const cancel = jest.spyOn(notifications, 'cancelScheduledNotificationAsync').mockResolvedValue(undefined as never);
  await deps().silenceReminders(ME, 'c1');
  expect(cancel.mock.calls.map(([identifier]) => identifier)).toEqual(['c1:soft', 'c1:followUp', 'c1:strong']);
});

it('opens Today, and a refusal by the system is not an error', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('background start refused'));
  expect(() => deps().openApp()).not.toThrow();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(open).toHaveBeenCalledWith('maybesitter://today');
});

it('nothing in the widget writes to the log', () => {
  for (const file of ['../widgetDone.ts', '../widgetDoneEffects.ts', '../android/widgetTaskHandler.tsx', '../android/NextStepWidget.tsx', '../../reminders/outboxSender.ts']) {
    expect(readFileSync(join(__dirname, file), 'utf8')).not.toMatch(/console\./);
  }
});
