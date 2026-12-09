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
  withoutStoreModule: (podfile: string) => string;
  STOREKIT_FILE: string;
  STORE_MODULE: string;
};

/** The mods a config would run, by platform and kind, after the plugin. */
function modsFor(env: Record<string, string | undefined>): string[] {
  const previous = { ...process.env };
  try {
    for (const key of ['APP_ENV', 'EXPO_PUBLIC_APP_ENV', 'EXPO_PUBLIC_LOCAL_STOREKIT']) delete process.env[key];
    Object.assign(process.env, env);
    const config = plugin({ name: 'MaybeSitter', slug: 'maybesitter' }) as { mods?: Record<string, Record<string, unknown>> };
    return Object.entries(config.mods ?? {}).flatMap(([platform, mods]) => Object.keys(mods).map(kind => `${platform}.${kind}`)).sort();
  } finally {
    process.env = previous;
  }
}

const PODFILE = `target 'MaybeSitter' do
  use_expo_modules!

  config = use_native_modules!(config_command)
end
`;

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

  it('keeps expo-iap out of every iOS build but the local StoreKit one (the release guard)', () => {
    expect(plugin.STORE_MODULE).toBe('expo-iap');
    for (const env of [
      { APP_ENV: 'production', EXPO_PUBLIC_APP_ENV: 'production' },
      { APP_ENV: 'staging', EXPO_PUBLIC_APP_ENV: 'staging' },
      { APP_ENV: 'production', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' },
      { APP_ENV: 'development' },
    ]) {
      expect({ env, mods: modsFor(env) }).toEqual({ env, mods: ['ios.podfile'] });
    }
    // The development build that asks for it links it and writes the scheme instead.
    expect(modsFor({ APP_ENV: 'development', EXPO_PUBLIC_LOCAL_STOREKIT: 'true' })).toEqual(['ios.dangerous']);
  });

  it('excludes expo-iap from use_expo_modules!, keeps other options, and is idempotent', () => {
    const once = plugin.withoutStoreModule(PODFILE);
    expect(once).toContain("use_expo_modules!(exclude: ['expo-iap'])");
    expect(once).toContain('use_native_modules!(config_command)');
    expect(plugin.withoutStoreModule(once)).toBe(once);
    expect(plugin.withoutStoreModule('use_expo_modules!(searchPaths: ["../x"])')).toBe('use_expo_modules!(exclude: [\'expo-iap\'], searchPaths: ["../x"])');
    expect(plugin.withoutStoreModule('a\n  use_expo_modules!\nb\n  use_expo_modules!\n').match(/exclude: \['expo-iap'\]/g)).toHaveLength(2);
  });

  it('fails the prebuild rather than link expo-iap when it cannot exclude it', () => {
    expect(() => plugin.withoutStoreModule("target 'X' do\nend\n")).toThrow(/cannot be kept out/);
    expect(() => plugin.withoutStoreModule("use_expo_modules!(exclude: ['expo-dev-menu'])")).toThrow(/exclude list/);
    expect(plugin.withoutStoreModule("use_expo_modules!(exclude: ['expo-iap'])")).toBe("use_expo_modules!(exclude: ['expo-iap'])");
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
