const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

const headlessLoaderRule = '-keep class expo.modules.adapters.react.apploader.RNHeadlessAppLoader { *; }';

/**
 * Android Manifest fixups for Expo CNG build baseline (#458).
 *
 * 1. `com.google.firebase.messaging.default_notification_channel_id`:
 *    `expo-notifications` sets `defaultChannel: 'maybesitter_general'` in `app.config.ts`,
 *    which writes a `<meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="maybesitter_general" />`
 *    tag into `AndroidManifest.xml`.
 *    `@react-native-firebase/messaging` defines the same meta-data key in its library manifest
 *    with an empty default value. Without `tools:replace="android:value"`, Gradle's Android Manifest
 *    Merger task (`:app:processDebugMainManifest`) fails due to conflicting attribute values.
 *    This fixup attaches `tools:replace="android:value"` to that meta-data element.
 *
 * 2. Receiver deduplication:
 *    Ensures receiver entries (such as widget receivers) in `<application>` are deduplicated by `android:name`.
 *
 * 3. expo-location's `LocationTaskService` (closure CL4):
 *    The library manifest declares a `foregroundServiceType="location"` service
 *    for continuous background location updates. Android ships without place
 *    reminders and without any location permission (`placeSupport.ts`), and on
 *    iOS they use geofences only, so the service is removed at merge time
 *    (`tools:node="remove"`) rather than shipped as a location foreground
 *    service the app never starts and Play would ask about.
 *
 * NOTE ON PLUGIN ORDERING:
 * Expo config plugin mods execute in reverse registration order.
 * This plugin must be listed BEFORE `expo-notifications` in `app.config.ts` so its `withAndroidManifest`
 * mod executes AFTER `expo-notifications` has inserted the default channel meta-data element.
 */
function withAndroidFixups(config) {
  const withLoaderKept = withDangerousMod(config, ['android', async (modConfig) => {
    // Expo generates android/ during prebuild. This class is loaded from a
    // manifest string; R8's reachability pass otherwise strips it in release.
    const rulesPath = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
    const rules = await readFile(rulesPath, 'utf8');
    if (!rules.includes(headlessLoaderRule)) {
      await writeFile(rulesPath, `${rules.trimEnd()}\n\n# Expo TaskManager's manifest-loaded headless app.\n${headlessLoaderRule}\n`);
    }
    return modConfig;
  }]);
  return withAndroidManifest(withLoaderKept, (modConfig) => {
    const androidManifest = modConfig.modResults;
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);

    // Ensure xmlns:tools is present on <manifest>
    if (!androidManifest.manifest.$) {
      androidManifest.manifest.$ = {};
    }
    androidManifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';

    // 1. Fix default notification channel meta-data conflict with @react-native-firebase/messaging
    if (Array.isArray(application['meta-data'])) {
      const channelMetaData = application['meta-data'].find(
        (item) => item.$ && item.$['android:name'] === 'com.google.firebase.messaging.default_notification_channel_id',
      );
      if (channelMetaData && channelMetaData.$) {
        const existingReplace = channelMetaData.$['tools:replace'];
        if (!existingReplace) {
          channelMetaData.$['tools:replace'] = 'android:value';
        } else if (!existingReplace.includes('android:value')) {
          channelMetaData.$['tools:replace'] = `${existingReplace},android:value`;
        }
      }
    }

    // 2. Receiver deduplication
    if (Array.isArray(application.receiver)) {
      const seen = new Set();
      application.receiver = application.receiver.filter((receiver) => {
        const name = receiver.$ && receiver.$['android:name'];
        if (!name) return true;
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      });
    }

    // 3. Remove expo-location's location foreground service (geofencing does not use it)
    const locationService = 'expo.modules.location.services.LocationTaskService';
    application.service = (application.service ?? []).filter(
      (service) => !(service.$ && service.$['android:name'] === locationService),
    );
    application.service.push({ $: { 'android:name': locationService, 'tools:node': 'remove' } });

    return modConfig;
  });
}

module.exports = withAndroidFixups;
