/**
 * The note that this account finished the first run on this phone, kept until
 * the server has it (2026-12).
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearCompletionPending, isCompletionPending, markCompletionPending } from '../onboardingCompletion';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.restoreAllMocks();
});

describe('the completion note', () => {
  it('belongs to one account', async () => {
    await markCompletionPending('a');
    expect(await isCompletionPending('a')).toBe(true);
    expect(await isCompletionPending('b')).toBe(false);
  });

  it('goes once the server has it', async () => {
    await markCompletionPending('a');
    await clearCompletionPending('a');
    expect(await isCompletionPending('a')).toBe(false);
  });

  it('reads as not finished when storage cannot be read, and never throws', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('unreadable'));
    expect(await isCompletionPending('a')).toBe(false);
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
    await expect(markCompletionPending('a')).resolves.toBeUndefined();
    jest.spyOn(AsyncStorage, 'removeItem').mockRejectedValueOnce(new Error('locked'));
    await expect(clearCompletionPending('a')).resolves.toBeUndefined();
  });
});
