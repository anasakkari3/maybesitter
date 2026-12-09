const { withDangerousMod } = require('@expo/config-plugins');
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
 * `EXPO_PUBLIC_LOCAL_STOREKIT=true`); every other build is untouched, and
 * `releaseConfigProblems` refuses a staging or production build that sets the
 * variable at all. Xcode applies the scheme setting when it launches the app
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

function withLocalStoreKit(config) {
  if (!wanted()) return config;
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
