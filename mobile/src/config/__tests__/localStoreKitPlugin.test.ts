import { describe, expect, it } from '@jest/globals';

/**
 * `plugins/withLocalStoreKit.js` (payments lane, 2026-12-09): the scheme edit
 * that points Xcode's Run action at the committed StoreKit configuration, and
 * the switch that keeps every other build untouched. The copy and the file
 * search run at prebuild; see the PR's manual simulator steps.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../../../plugins/withLocalStoreKit') as {
  (config: Record<string, unknown>): Record<string, unknown>;
  wanted: (env: Record<string, string | undefined>) => boolean;
  withStoreKitReference: (scheme: string, identifier?: string) => string;
  STOREKIT_FILE: string;
};

const SCHEME = `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "1130" version = "1.3">
   <LaunchAction
      buildConfiguration = "Debug"
      launchStyle = "0">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release">
   </ProfileAction>
</Scheme>
`;

describe('the local StoreKit plugin', () => {
  it('runs only for a development build that asks for it', () => {
    expect(plugin.wanted({ APP_ENV: 'development', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBe(true);
    expect(plugin.wanted({ EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBe(true);
    expect(plugin.wanted({ APP_ENV: 'development' })).toBe(false);
    expect(plugin.wanted({ APP_ENV: 'development', EXPO_PUBLIC_LOCAL_STOREKIT: '1' })).toBe(false);
    expect(plugin.wanted({ APP_ENV: 'staging', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBe(false);
    expect(plugin.wanted({ APP_ENV: 'production', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBe(false);
    expect(plugin.wanted({ EXPO_PUBLIC_APP_ENV: 'production', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toBe(false);
  });

  it('leaves the config alone when it does not run', () => {
    const previous = { ...process.env };
    try {
      delete process.env.EXPO_PUBLIC_LOCAL_STOREKIT;
      const config = { name: 'MaybeSitter' };
      expect(plugin(config)).toBe(config);
    } finally {
      process.env = previous;
    }
  });

  it('puts one reference inside the Run action, and replaces it on a second prebuild', () => {
    const once = plugin.withStoreKitReference(SCHEME);
    expect(once).toContain(`identifier = "../${plugin.STOREKIT_FILE}"`);
    const launch = once.slice(once.indexOf('<LaunchAction'), once.indexOf('</LaunchAction>'));
    expect(launch).toContain('<StoreKitConfigurationFileReference');
    expect(once.slice(once.indexOf('<ProfileAction'))).not.toContain('StoreKit');
    const twice = plugin.withStoreKitReference(once);
    expect(twice).toBe(once);
    expect(twice.match(/StoreKitConfigurationFileReference\n/g)).toHaveLength(1);
  });

  it('refuses a scheme it cannot place the reference in', () => {
    expect(() => plugin.withStoreKitReference('<Scheme></Scheme>')).toThrow(/LaunchAction/);
  });
});
