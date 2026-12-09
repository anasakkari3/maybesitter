import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';
import { purchaseStore, setPurchaseStoreForTests } from '../purchases';

/**
 * Which store a build buys from (payments lane, 2026-12-09). Anything that is
 * not a development build asking for one has no store, so a staging or
 * production «الميزات» shows nothing new.
 */
const KEYS = ['EXPO_PUBLIC_APP_ENV', 'EXPO_PUBLIC_API_MODE', 'EXPO_PUBLIC_LOCAL_STOREKIT'] as const;
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));

function build(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, env);
  setPurchaseStoreForTests(undefined);
  return purchaseStore();
}

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  setPurchaseStoreForTests(undefined);
  jest.restoreAllMocks();
});

describe('the store this build buys from', () => {
  it('is the fake store in mock mode', () => {
    expect(build({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_API_MODE: 'mock' })?.kind).toBe('fake');
  });

  it('is StoreKit in a development iOS build that asks for the local configuration', () => {
    const store = build({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' });
    expect([store?.kind, store?.grantsVia]).toEqual(['storekit', 'local_report']);
  });

  it('is none on Android, even in a development build asking for StoreKit (expo-iap is not linked there)', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(build({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBeNull();
    // Mock mode's fake store needs no native module, so Android has it too.
    expect(build({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_API_MODE: 'mock' })?.kind).toBe('fake');
  });

  it('is none anywhere else — staging and production included, whatever they set', () => {
    expect(build({ EXPO_PUBLIC_APP_ENV: 'development' })).toBeNull();
    expect(build({ EXPO_PUBLIC_APP_ENV: 'production', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBeNull();
    expect(build({ EXPO_PUBLIC_APP_ENV: 'staging', EXPO_PUBLIC_API_MODE: 'mock', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBeNull();
  });

  it('keeps one store for the life of the app', () => {
    build({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_API_MODE: 'mock' });
    expect(purchaseStore()).toBe(purchaseStore());
  });
});
