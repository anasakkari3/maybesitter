const { withDangerousMod, withPodfile } = require('@expo/config-plugins');
const { copyFile, readdir, readFile, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');

/**
 * Local StoreKit testing for the iOS simulator (payments lane, 2026-12-09).
 *
 * There is no committed `ios/` folder (CNG), so the two things Xcode needs to
 * sell from a local configuration instead of the App Store are written at
 * prebuild:
 *
 *   1. the committed configuration, `storekit/MaybeSitter.storekit`, copied to
 *      `ios/MaybeSitter.storekit`;
 *   2. the app scheme's Run action pointed at it
 *      (`<StoreKitConfigurationFileReference>` inside `<LaunchAction>`), the
 *      same setting as Scheme ▸ Run ▸ Options ▸ StoreKit Configuration.
 *
 * Only for a development build that asks for it (`APP_ENV=development` and
 * `EXPO_PUBLIC_LOCAL_STOREKIT=true`), and `releaseConfigProblems` refuses a
 * staging or production build that sets the variable at all.
 *
 * Every other iOS build — staging and production included — is kept free of
 * the native StoreKit module: `expo-iap` is excluded from the Podfile's
 * `use_expo_modules!` (the autolinking option with the highest precedence), so
 * neither its pod, its OpenIAP Swift package nor its launch-time setup is in
 * the binary. Android excludes it in `package.json`. If the Podfile has no
 * `use_expo_modules!` to exclude it from, prebuild fails rather than link it. Xcode applies the scheme setting when it launches the app
 * itself (Product ▸ Run); an app started with `simctl launch` talks to the
 * sandbox instead, which needs an Apple account this project does not have.
 */
const STOREKIT_FILE = 'MaybeSitter.storekit';

function wanted(env = process.env) {
  const appEnv = env.APP_ENV ?? env.EXPO_PUBLIC_APP_ENV ?? 'development';
  return appEnv === 'development' && (env.EXPO_PUBLIC_LOCAL_STOREKIT ?? '').trim() === 'true';
}

/**
 * The scheme with the StoreKit reference in its Run action. The identifier is
 * relative to the `.xcodeproj` (Xcode writes it that way), and the file sits
 * next to it in `ios/`. Idempotent: an existing reference is replaced.
 */
function withStoreKitReference(scheme, identifier = `../${STOREKIT_FILE}`) {
  const reference = `      <StoreKitConfigurationFileReference\n         identifier = "${identifier}">\n      </StoreKitConfigurationFileReference>\n`;
  const cleaned = scheme.replace(/[ \t]*<StoreKitConfigurationFileReference[\s\S]*?<\/StoreKitConfigurationFileReference>\n?/g, '');
  const close = cleaned.indexOf('</LaunchAction>');
  if (close === -1) throw new Error('withLocalStoreKit: the app scheme has no <LaunchAction>');
  // Insert on its own lines, before the line that closes the Run action.
  const lineStart = cleaned.lastIndexOf('\n', close) + 1;
  return `${cleaned.slice(0, lineStart)}${reference}${cleaned.slice(lineStart)}`;
}

/** The native module only a local-StoreKit development build may link. */
const STORE_MODULE = 'expo-iap';

/**
 * The Podfile with `expo-iap` excluded from every `use_expo_modules!` call.
 * Idempotent. Throws when there is no call to exclude it from, or a call
 * already carries an exclude list this cannot safely extend.
 */
function withoutStoreModule(podfile) {
  const call = /use_expo_modules!(?:\(([^)]*)\))?/g;
  if (!call.test(podfile)) {
    throw new Error(`withLocalStoreKit: no use_expo_modules! in the Podfile, so ${STORE_MODULE} cannot be kept out of this build`);
  }
  return podfile.replace(call, (whole, args) => {
    const given = (args ?? '').trim();
    if (/\bexclude\b/.test(given)) {
      if (given.includes(`'${STORE_MODULE}'`) || given.includes(`"${STORE_MODULE}"`)) return whole;
      throw new Error(`withLocalStoreKit: use_expo_modules! already has an exclude list; add '${STORE_MODULE}' to it`);
    }
    return `use_expo_modules!(exclude: ['${STORE_MODULE}']${given ? `, ${given}` : ''})`;
  });
}

function withLocalStoreKit(config) {
  if (!wanted()) {
    return withPodfile(config, (podConfig) => {
      podConfig.modResults.contents = withoutStoreModule(podConfig.modResults.contents);
      return podConfig;
    });
  }
  return withDangerousMod(config, ['ios', async (modConfig) => {
    const { platformProjectRoot, projectRoot } = modConfig.modRequest;
    await copyFile(path.join(projectRoot, 'storekit', STOREKIT_FILE), path.join(platformProjectRoot, STOREKIT_FILE));
    const projects = (await readdir(platformProjectRoot)).filter(name => name.endsWith('.xcodeproj'));
    if (projects.length !== 1) throw new Error(`withLocalStoreKit: expected one .xcodeproj in ios/, found ${projects.length}`);
    const name = projects[0].replace(/\.xcodeproj$/, '');
    const schemePath = path.join(platformProjectRoot, projects[0], 'xcshareddata', 'xcschemes', `${name}.xcscheme`);
    if (!existsSync(schemePath)) throw new Error(`withLocalStoreKit: no shared scheme at ${schemePath}`);
    await writeFile(schemePath, withStoreKitReference(await readFile(schemePath, 'utf8')));
    return modConfig;
  }]);
}

module.exports = withLocalStoreKit;
module.exports.wanted = wanted;
module.exports.withStoreKitReference = withStoreKitReference;
module.exports.STOREKIT_FILE = STOREKIT_FILE;
module.exports.STORE_MODULE = STORE_MODULE;
module.exports.withoutStoreModule = withoutStoreModule;
