/**
 * What this install remembers about the first run, and the rule the gate
 * opens by (UC-2.R1 #171; one screen since 2026-12).
 *
 * The one that matters: an unreadable or unrecognised stored value must mean
 * `welcome`, never `done`. A corrupt byte must not be able to skip the screen
 * that says who reads what the person writes.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ONBOARDING_STORAGE_KEY,
  clearOnboardingProgress,
  isOnboardingProgress,
  loadOnboardingProgress,
  resolveOnboardingGate,
  saveOnboardingProgress,
  type AccountOnboardingSignal,
  type OnboardingProgress,
} from '../onboardingProgress';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.restoreAllMocks();
});

describe('what is stored', () => {
  it('starts at welcome when nothing is stored', async () => {
    expect(await loadOnboardingProgress()).toBe('welcome');
  });

  it('reports done once the first run finished', async () => {
    await saveOnboardingProgress('done');
    expect(await loadOnboardingProgress()).toBe('done');
  });

  it('recognises exactly welcome and done', () => {
    expect(isOnboardingProgress('welcome')).toBe(true);
    expect(isOnboardingProgress('done')).toBe(true);
    for (const other of ['consent', 'routine', 'finished', null, 1]) expect(isOnboardingProgress(other)).toBe(false);
  });
});

describe('a step an older build left behind', () => {
  // These three come after the old consent screen, so this install's person
  // has read the disclosure and answered it. Nothing is left to show them.
  it.each(['routine', 'about', 'notifications'])('%s opens the app', async (step) => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, step);
    expect(await loadOnboardingProgress()).toBe('done');
  });

  // Stopped on the consent screen itself: not answered yet.
  it('consent shows the one screen', async () => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, 'consent');
    expect(await loadOnboardingProgress()).toBe('welcome');
  });
});

describe('a stored value this build does not recognise', () => {
  it('shows the screen rather than skipping to done', async () => {
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, 'completed');
    expect(await loadOnboardingProgress()).toBe('welcome');
  });

  it('shows the screen when storage cannot be read', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('unreadable'));
    expect(await loadOnboardingProgress()).toBe('welcome');
  });
});

describe('storage that will not co-operate', () => {
  it('does not throw when it cannot be saved', async () => {
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
    await expect(saveOnboardingProgress('done')).resolves.toBeUndefined();
  });

  it('does not throw when it cannot be cleared', async () => {
    jest.spyOn(AsyncStorage, 'removeItem').mockRejectedValueOnce(new Error('locked'));
    await expect(clearOnboardingProgress()).resolves.toBeUndefined();
  });
});

describe('whether the gate opens', () => {
  const yes: AccountOnboardingSignal = { kind: 'answered', onboarded: true };
  const no: AccountOnboardingSignal = { kind: 'answered', onboarded: false };
  const pending: AccountOnboardingSignal = { kind: 'pending' };
  const unreachable: AccountOnboardingSignal = { kind: 'unreachable' };
  const cases: [OnboardingProgress | null, AccountOnboardingSignal, boolean | null][] = [
    // Still reading the device: hold, whatever the account says.
    [null, yes, null], [null, no, null], [null, pending, null], [null, unreachable, null],
    // This install finished: the app, without asking anybody.
    ['done', yes, true], ['done', no, true], ['done', pending, true], ['done', unreachable, true],
    // This install knows nothing: the account decides, and a guess is never yes.
    ['welcome', yes, true], ['welcome', no, false], ['welcome', pending, null], ['welcome', unreachable, false],
  ];
  it.each(cases)('device %p with account %j → %p', (device, account, expected) => {
    expect(resolveOnboardingGate(device, account)).toBe(expected);
  });
});
