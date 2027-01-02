import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConfigContext, ExpoConfig } from 'expo/config';
// The .ts extension is required: Expo transpiles this file to CommonJS and
// requires the import by path, and Node cannot resolve an extensionless
// TypeScript file. `allowImportingTsExtensions` in tsconfig.json permits it.
import { releaseConfigErrorMessage, releaseConfigProblems, type AppEnv } from './src/config/releaseGuard.ts';

// Expo reads this while it loads the project — before any native compile — so a
// staging or production build configured without a real https backend stops in
// seconds instead of reaching a tester. `npx expo config` fails the same way.

const APP_ENV = (process.env.APP_ENV ?? process.env.EXPO_PUBLIC_APP_ENV ?? 'development') as AppEnv;

const problems = releaseConfigProblems({
  appEnv: APP_ENV,
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
  devBearerToken: process.env.EXPO_PUBLIC_DEV_BEARER_TOKEN,
  firebaseAuthEmulatorHost: process.env.EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST,
  apiMode: process.env.EXPO_PUBLIC_API_MODE,
  googleCalendarDemo: process.env.EXPO_PUBLIC_ENABLE_GOOGLE_CALENDAR_DEMO,
  testCrash: process.env.EXPO_PUBLIC_ENABLE_TEST_CRASH,
  calendarWrite: process.env.EXPO_PUBLIC_FEATURE_CALENDAR_WRITE,
  calendarRead: process.env.EXPO_PUBLIC_FEATURE_CALENDAR_READ,
  icsFeeds: process.env.EXPO_PUBLIC_FEATURE_ICS_FEEDS,
  localStoreKit: process.env.EXPO_PUBLIC_LOCAL_STOREKIT,
});
if (problems.length > 0) throw new Error(releaseConfigErrorMessage(problems));

/**
 * The Web OAuth client Firebase created when Google sign-in was enabled
 * (UC-1.2 #146).
 *
 * Read from the committed `google-services.json` rather than from an
 * environment variable that has to be set identically on three EAS profiles
 * and can be forgotten on one of them. It is a public identifier, it already
 * lives in that file, and taking it from there means the Google button cannot
 * be pointed at a different project than Firebase is.
 * `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` overrides it if that is ever needed.
 */
function googleWebClientId(): string | null {
  const override = (process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '').trim();
  if (override !== '') return override;
  try {
    const services = JSON.parse(
      readFileSync(join(__dirname, 'firebase', 'google-services.json'), 'utf8'),
    ) as { client?: Array<{ oauth_client?: Array<{ client_id?: string; client_type?: number }> }> };
    // `client_type: 3` is the web client; 1 is Android and 2 is iOS.
    const web = services.client?.[0]?.oauth_client?.find(client => client.client_type === 3);
    return web?.client_id ?? null;
  } catch {
    // A missing or unreadable file means the Google button is hidden, not a
    // build failure: email sign-in still works.
    return null;
  }
}

/**
 * App Transport Security (UC-1.6a #150 step 3).
 *
 * Expo SDK 57 puts `NSAllowsArbitraryLoads: true` in the Info.plist of *every*
 * profile — production included — so a release build would be allowed to make
 * plain-HTTP requests to any host. That is the exact hole #150 asks to close,
 * and `expo config --type introspect` is how it was found.
 *
 * A development build keeps the localhost exception, because the whole point
 * of `EXPO_PUBLIC_API_BASE_URL=http://localhost:3000` is talking to a laptop.
 * Everything else gets arbitrary loads off, with no exception domains: the app
 * speaks HTTPS to Cloud Run and to Google, and nothing else.
 */
function appTransportSecurity(appEnv: AppEnv): Record<string, unknown> {
  if (appEnv === 'development') {
    return {
      NSAllowsArbitraryLoads: true,
      NSExceptionDomains: {
        localhost: { NSExceptionAllowsInsecureHTTPLoads: true },
      },
    };
  }
  return { NSAllowsArbitraryLoads: false };
}

const NAME_SUFFIX: Record<AppEnv, string> = {
  development: ' (Dev)',
  staging: ' (Staging)',
  production: '',
};


/**
 * One `NSPrivacyCollectedDataTypes` entry (UC-4.3a, #178).
 *
 * Linked to identity and used for app functionality unless stated otherwise,
 * and never for tracking — MaybeSitter does not track, and writing that out per
 * entry is how the manifest stays honest when a type is added later.
 */
function collected(
  type: string,
  options: { linked?: boolean; purposes?: string[] } = {},
): {
  NSPrivacyCollectedDataType: string;
  NSPrivacyCollectedDataTypeLinked: boolean;
  NSPrivacyCollectedDataTypeTracking: boolean;
  NSPrivacyCollectedDataTypePurposes: string[];
} {
  return {
    NSPrivacyCollectedDataType: type,
    NSPrivacyCollectedDataTypeLinked: options.linked ?? true,
    NSPrivacyCollectedDataTypeTracking: false,
    NSPrivacyCollectedDataTypePurposes: options.purposes ?? ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
  };
}

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: `MaybeSitter${NAME_SUFFIX[APP_ENV]}`,
  slug: 'maybesitter',
  scheme: 'maybesitter',
  /**
   * iOS system strings in the languages the app speaks (UC-4.1, #176).
   *
   * Expo writes an `InfoPlist.strings` per language at prebuild, so the
   * microphone and speech prompts appear in Arabic or Hebrew rather than in
   * English. `CFBundleDisplayName` stays `MaybeSitter` in all three: the brand
   * is one word in Latin script everywhere, and a home-screen label that
   * changes with the device language is a different app to the person looking
   * for it.
   */
  locales: {
    ar: './locales/native/ar.json',
    he: './locales/native/he.json',
  },
  // One identifier on both platforms and in every profile: the app has never
  // shipped, and one Firebase project needs exactly one iOS and one Android app.
  ios: {
    ...config.ios,
    bundleIdentifier: 'com.maybesitter.app',
    supportsTablet: false,
    /**
     * The three home-screen appearances iOS 18 asks for (UC-4.1, #176).
     *
     * All three are the *same* drawing — the 2026-12 brand mark, the 3D
     * ribbon that reads as an hourglass and a voice wave — extracted from the
     * approved identity PDF with its own transparency and composited by
     * `scripts/generate-brand-assets.sh`, so a person who changes their home
     * screen to dark or tinted still recognises the app they installed.
     *
     * `light` puts the mark on Cloud Lilac, `dark` on Midnight — the identity's
     * own "on any background" page (p.9) shows the mark unchanged on both, so
     * the mark is never recoloured, only its ground is.
     *
     * `tinted` is the mark in greyscale, lifted well above a black ground. iOS
     * composites its own tint gradient over a fully opaque greyscale image and
     * maps luminance to it, so anything that has to read has to be *lighter*
     * than the background — a coloured icon here comes out as mud.
     *
     * All three are opaque. Expo SDK 57 preserves transparency only in `dark`
     * and flattens `light`/`tinted` onto white
     * (`@expo/prebuild-config/build/plugins/icons/withIosIcons.js`:
     * `removeTransparency: appearance !== 'dark'`), and an alpha channel in the
     * light icon is an App Store rejection. Giving `dark` its own opaque ground
     * rather than letting the system gradient show through is the same choice
     * the splash screen makes below, for the same reason: the brand ground is
     * part of the mark, not a backdrop.
     *
     * Verified by reading the generated
     * `ios/MaybeSitter/Images.xcassets/AppIcon.appiconset/Contents.json` after
     * `expo prebuild`, not by introspecting this file.
     */
    icon: {
      light: './assets/icon.png',
      dark: './assets/icon-dark.png',
      tinted: './assets/icon-tinted.png',
    },
    // Adds the entitlement at prebuild (UC-1.1 #145). The capability still
    // has to be enabled on the App ID in the Apple Developer portal; EAS
    // syncs it at build time. Declared now because adding it later
    // re-provisions the whole build.
    usesAppleSignIn: true,
    infoPlist: {
      ...config.ios?.infoPlist,
      // The launcher name. It has to carry the same suffix as `name` above:
      // `CFBundleDisplayName` *overrides* the abstract `name`, so a bare
      // 'MaybeSitter' here would put the same label under every icon and a
      // tester with three builds installed could not tell them apart. Caught
      // by reading the generated plist, not by introspecting the config.
      CFBundleDisplayName: `MaybeSitter${NAME_SUFFIX[APP_ENV]}`,
      // The languages the bundle claims. Without it iOS treats the app as
      // English-only and ignores the per-locale strings above (#176 step 4).
      CFBundleLocalizations: ['en', 'ar', 'he'],
      NSAppTransportSecurity: appTransportSecurity(APP_ENV),
      /*
       * Remote notifications while the app is not in front (UC-3.0b, #184).
       *
       * Without it, a push that arrives to a backgrounded or killed app cannot
       * wake the code that re-presents it, so the "a test push reaches a killed
       * app" criterion is unreachable. `aps-environment` is added by the
       * expo-notifications plugin and flipped to `production` by EAS for store
       * builds, so it is deliberately not written here.
       */
      UIBackgroundModes: ['remote-notification'],
      /*
       * On-device readiness import.
       *
       * HealthKit is read-only here. The native bridge asks for the minimum
       * samples the provider-independent readiness contract understands
       * (sleep, resting heart rate, HRV and steps), then the app sends/stores a
       * normalized readiness snapshot rather than raw HealthKit samples.
       */
      NSHealthShareUsageDescription:
        'MaybeSitter reads the sleep, heart and step data you allow, then turns it into a readiness summary that we store instead of raw Health data.',
      /*
       * Required by App Store Connect, not by anything the app does.
       *
       * The first production upload (1.0.0 build 1, 2027-01-02) was rejected
       * at processing with ITMS-90683: the binary references HealthKit's
       * authorization call, whose signature has a `toShare:` parameter, so
       * Apple demands an update purpose string even though the native bridge
       * always passes an empty share set. The string therefore says the true
       * thing: nothing is written. There is still no write entitlement.
       */
      NSHealthUpdateUsageDescription:
        'MaybeSitter does not write to Health. It only reads the sleep, heart and step data you allow.',
      /*
       * Also required by App Store Connect rather than by a feature.
       *
       * The second upload (1.0.0 build 2, 2027-01-02) got past the Health
       * check and was rejected by the next one, again ITMS-90683: the binary
       * references the Photos framework. Four linked libraries do, each to
       * resolve a `ph://` asset if one is ever handed to them:
       * expo-share-intent, expo-image-manipulator, expo-file-system and
       * React Native Firebase's utils. The app never opens the library
       * itself: an image reaches it only through the share sheet
       * (`src/lib/shareImages.ts`). The string says that, and it is also what
       * a user would read if a shared item ever did arrive as a library
       * asset, which without this key would be a crash instead of a prompt.
       */
      NSPhotoLibraryUsageDescription:
        'MaybeSitter does not browse your photo library. It only opens the images you share to it yourself.',
    },
    // Standard HTTPS only, so the app is outside the US export-compliance
    // question App Store Connect asks on every single upload.
    config: { ...config.ios?.config, usesNonExemptEncryption: false },
    /**
     * The app's own `PrivacyInfo.xcprivacy` (UC-4.3a, #178).
     *
     * ── Why the app declares what its dependencies use ───────────
     *
     * Apple does not reliably read manifests out of **static** CocoaPods, and
     * this app is built with static frameworks because React Native Firebase
     * needs them (`useFrameworks: 'static'`). So the required-reason APIs that
     * Expo modules, React Native core and Firebase use have to be declared
     * here, in the app target, or the upload is answered with ITMS-91053.
     *
     * ── These four are not a guess ───────────────────────────────
     *
     * They are the union of every `NSPrivacyAccessedAPITypes` entry in the
     * manifests actually shipped inside `node_modules`, read with a plist
     * parser rather than transcribed from the issue:
     *
     *   DiskSpace       85F4.1, E174.1   expo-file-system, RN core
     *   FileTimestamp   0A2A.1, 3B52.1, C617.1
     *   SystemBootTime  35F9.1
     *   UserDefaults    CA92.1
     *
     * `scripts/check-privacy-manifests.mjs` recomputes that union from the
     * installed tree and fails if this list no longer covers it, so adding a
     * dependency that needs a new reason is caught in CI rather than by Apple.
     *
     * `1C8F.1` — UserDefaults in an App Group — became **true** with UC-3.0
     * (#183) and is declared below. It was deliberately absent before, because
     * the entitlement existed and nothing read the group; the share extension
     * `expo-share-intent` generates reads and writes
     * `UserDefaults(suiteName: "group.com.maybesitter.app")` in both directions
     * (the generated `ios/ShareExtension/ShareViewController.swift`, five call
     * sites, and `ExpoShareIntentModule.swift`), which is exactly what that
     * reason describes. `scripts/check-privacy-manifests.mjs` cannot see it —
     * the extension is generated at prebuild and is in neither `node_modules`
     * nor `targets/` — so this one was read out of `expo prebuild`'s output
     * rather than out of the installed tree, and this comment is that record.
     *
     * The extension is a second bundle with a manifest of its own, which the
     * dependency generates declaring `CA92.1` alone. `withShareExtensionFixups`
     * adds `1C8F.1` there too: the bundle that makes the suite call is the one
     * that has to declare the reason for it.
     */
    privacyManifests: {
      // MaybeSitter does not track. No ATT prompt, no tracking domains.
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyAccessedAPITypes: [
        {
          // CA92.1: the app's own UserDefaults. 1C8F.1: the share extension's
          // App Group suite (UC-3.0, #183) — see the note above.
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
          NSPrivacyAccessedAPITypeReasons: ['CA92.1', '1C8F.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
          NSPrivacyAccessedAPITypeReasons: ['0A2A.1', '3B52.1', 'C617.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
          NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
        },
        {
          NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace',
          NSPrivacyAccessedAPITypeReasons: ['85F4.1', 'E174.1'],
        },
      ],
      /**
       * What the app collects, which must equal the App Store label table in
       * UC-4.3b (#179).
       *
       * Every entry is `Tracking: false`, because none of it is used to track.
       * Crash data is not linked to identity. The app wrapper never supplies
       * a user id or account data, and FirebaseCrashlytics' bundled privacy
       * manifest declares CrashData not linked, for App Functionality. The
       * release declaration decision is recorded under #327.
       *
       * Both Crashlytics and Firebase Messaging are installed. See #327's
       * factual reconciliation in docs/release/STORE_PRIVACY_DECLARATIONS.md.
       *
       * `OtherUserContent` is the capture text itself — the most sensitive
       * thing here, and the reason it is declared plainly rather than folded
       * into something vaguer.
       */
      NSPrivacyCollectedDataTypes: [
        collected('NSPrivacyCollectedDataTypeEmailAddress'),
        collected('NSPrivacyCollectedDataTypeName'),
        collected('NSPrivacyCollectedDataTypeUserID'),
        /*
         * The FCM registration token, which as of UC-3.0b (#184) this app
         * really does collect.
         *
         * It was declared ahead of the fact (#179 §2), with a note saying so,
         * because removing it and putting it back would mean re-provisioning
         * the label. `@react-native-firebase/messaging` is a dependency now,
         * `src/notifications/pushRegistration.ts` reads the token and
         * `POST /api/mobile/devices` stores it under the uid — so the entry is
         * true, and linked to identity, which is what it has always said.
         *
         * The token is deleted when the user signs out
         * (`DELETE /api/mobile/devices/{installationId}`, then
         * `deleteToken()`) and with the account-deletion cascade (#149).
         */
        collected('NSPrivacyCollectedDataTypeDeviceID'),
        // Captures, and the commitments made from them.
        collected('NSPrivacyCollectedDataTypeOtherUserContent'),
        // Crash diagnosis only; no account identifier is attached (#327).
        collected('NSPrivacyCollectedDataTypeCrashData', { linked: false }),
        /*
         * The calendar link (UC-3.1, #185).
         *
         * What leaves the device is the id of the calendar the user picked and
         * the id of the event MaybeSitter itself created, plus a hash of what
         * it wrote — stored so the app can move or remove *its own* event later
         * and so a second device does not add a duplicate. No event the user
         * created is read, no title is uploaded, and nothing about the rest of
         * their calendar is sent anywhere.
         *
         * Apple has no "Calendar" collected-data type; the events themselves
         * would be `OtherUserContent`, and these are not the events. Two
         * opaque identifiers for a row this app wrote are `OtherDataTypes`,
         * which is the entry that exists for exactly this — data that is
         * collected and fits no other category.
         *
         * Linked to identity, because the row is stored under the uid, and
         * never used for tracking.
         */
        collected('NSPrivacyCollectedDataTypeOtherDataTypes'),
        /*
         * Normalized readiness from HealthKit / Health Connect.
         *
         * Raw health samples stay on-device inside the native adapters. What
         * the app sends to the backend is the provider-independent readiness
         * snapshot used for planning, linked to the signed-in account and never
         * used for tracking.
         */
        collected('NSPrivacyCollectedDataTypeHealth'),
        // Clarity 4.1.1's bundled manifest: masked replay usage, not linked
        // to an app account. ProductInteraction already covers analytics below.
        collected('NSPrivacyCollectedDataTypeOtherUsageData', {
          linked: false, purposes: ['NSPrivacyCollectedDataTypePurposeAnalytics'],
        }),
        collected('NSPrivacyCollectedDataTypeProductInteraction', {
          purposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality', 'NSPrivacyCollectedDataTypePurposeAnalytics'],
        }),
      ],
    },
    // The App Group the home-screen widget will read the next step from
    // (UC-3.R1 #203). Declared now because EAS syncs capabilities to the App
    // ID at build time, and adding it later re-provisions.
    entitlements: {
      ...config.ios?.entitlements,
      'com.apple.security.application-groups': ['group.com.maybesitter.app'],
      /*
       * Time Sensitive notifications (UC-3.12a, #197).
       *
       * The Must reminder asks for `interruptionLevel: 'timeSensitive'`, and
       * without this entitlement iOS quietly downgrades it to `active` — which
       * is exactly what the Flutter client shipped (the level was requested,
       * `Runner.entitlements` lacked it). With it, the notification carries
       * the Time Sensitive label and breaks through a Focus the user has
       * allowed MaybeSitter to break through; it never breaks through one they
       * have not.
       *
       * This is a self-service capability: EAS syncs it to the App ID at build
       * time, and whether that sync took is an owner check in the Apple
       * Developer portal after the first build.
       *
       * **Not** `com.apple.developer.usernotifications.critical-alerts`. Critical
       * alerts bypass the mute switch and Do Not Disturb, need Apple's approval
       * per app, and are granted to medical, public-safety and home-security
       * apps. MaybeSitter is none of those, and #197 decides not to ask.
       */
      'com.apple.developer.usernotifications.time-sensitive': true,
      /*
       * HealthKit read access for the local readiness bridge. There is no
       * write entitlement: MaybeSitter does not write Health data.
       */
      'com.apple.developer.healthkit': true,
    },
    // Committed on purpose (UC-1.7 #151): these files identify the Firebase
    // project and authorise nothing. The API keys they carry are restricted to
    // this bundle id / package name and to Identity Toolkit, Token Service and
    // Firebase Installations.
    googleServicesFile: './firebase/GoogleService-Info.plist',
  },
  android: {
    ...config.android,
    package: 'com.maybesitter.app',
    googleServicesFile: './firebase/google-services.json',
    /*
     * The one alarm permission this app asks for (UC-3.11, #196).
     *
     * `POST_NOTIFICATIONS` and `RECEIVE_BOOT_COMPLETED` are **not** here
     * because expo-notifications declares both in its own
     * `AndroidManifest.xml` and the merger brings them in; repeating them
     * would be a second place for them to be right. `SCHEDULE_EXACT_ALARM` it
     * does not declare, and it is the user-revocable one — the contrast with
     * `USE_EXACT_ALARM` in `blockedPermissions` below is the whole point.
     *
     * Verified rather than assumed: `ExpoSchedulingDelegate.setupAlarm`
     * (SDK 57) calls `alarmManager.canScheduleExactAlarms()` and falls back to
     * `setAndAllowWhileIdle` when it is denied, rather than throwing. So a
     * soft reminder on an Android 14 phone with "Alarms & reminders" revoked
     * still fires — a few minutes late at worst, which for a heads-up an hour
     * ahead is not a difference anybody can feel.
     *
     * The Must reminder (UC-3.12a, #197) is the case where a few minutes is
     * felt, and it is still this permission rather than `USE_EXACT_ALARM`. The
     * app reads whether it is granted through `modules/exact-alarm`, shows a
     * calm note when it is not, and tells the server so on the receipt, which
     * is what the backup push (#198) keys on.
     */
    permissions: [
      ...(config.android?.permissions ?? []),
      'android.permission.SCHEDULE_EXACT_ALARM',
    ],
    // Nothing on this device is worth restoring: commitments live in
    // Firestore under the uid, and signing in is what brings them back. See
    // plugins/withDataExtractionRules.js for why this alone is not enough.
    allowBackup: false,
    // Permissions Expo's dependencies pull in transitively and this app has
    // no use for. An unexplained permission on a store listing costs trust,
    // and `SYSTEM_ALERT_WINDOW` in particular reads as spyware.
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      /**
       * Blocked before anything can ask for them (UC-4.3b, #179).
       *
       * Nothing requests these today, which is exactly when to block them: a
       * library added six months from now can pull one into the merged
       * manifest without a line of our code changing, and the first anyone
       * would hear of it is a Play policy warning on a release build.
       *
       * `USE_EXACT_ALARM` is the one that matters most. It grants exact alarms
       * without asking the user, and Play restricts it to alarm-clock and
       * calendar apps. MaybeSitter is neither: reminders the user set are
       * `SCHEDULE_EXACT_ALARM` with an honest fallback when it is denied
       * (S3 #196/#197), never a permission that takes the choice away.
       *
       * `USE_FULL_SCREEN_INTENT` lights up a locked phone with a full-screen
       * takeover. A product whose whole premise is that it does not nag has no
       * business holding it.
       */
      'android.permission.USE_EXACT_ALARM',
      'android.permission.USE_FULL_SCREEN_INTENT',
      /**
       * Place reminders are iOS-only for the first Play release
       * (`src/features/places/placeSupport.ts`). expo-location adds these
       * three to the Android manifest whatever the plugin options say about
       * background, and Play asks for a declaration — and, for background, a
       * prominent disclosure and a video — for any of them it finds. Nothing
       * on Android asks for location, so nothing on Android may hold it.
       */
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
      /**
       * Health Connect readiness is iOS-only on screen (`useHealthReadiness`
       * hides the card off iOS), but the local module's Android manifest
       * declares these four. An app that holds Health Connect read access
       * must file Play's health declaration and ship a permissions-rationale
       * activity; one that never reads the data has no case to make. Blocked
       * until Android readiness is built for real.
       */
      'android.permission.health.READ_SLEEP',
      'android.permission.health.READ_RESTING_HEART_RATE',
      'android.permission.health.READ_HEART_RATE_VARIABILITY',
      'android.permission.health.READ_STEPS',
    ],
  },
  plugins: [
    ...(config.plugins ?? []),
    './plugins/withNativeLocaleDefaultStrings',
    // Fix default channel meta-data collision and receiver duplicates (#458)
    './plugins/withAndroidFixups',
    // `disableSPM` is required, not optional. React Native Firebase 26 resolves
    // firebase-ios-sdk through Swift Package Manager, whose products are
    // automatic libraries — so under `useFrameworks: 'static'` every
    // react-native-firebase pod embeds its own copy of Firebase and they
    // collide at link time as duplicate symbols. `pod install` refuses
    // outright. This forces the CocoaPods path, which static linkage supports.
    //
    // UC-1.7 (#151) step 1 asked for static frameworks because older versions
    // needed them; v26 needs static frameworks *and* this. Found by running
    // `expo prebuild`, not by introspecting the config.
    ['@react-native-firebase/app', { ios: { disableSPM: true } }],
    '@react-native-firebase/auth',
    /*
     * Crash reporting (UC-4.4, #180).
     *
     * The plugin adds the iOS dSYM upload build phase and the Android
     * Crashlytics Gradle plugin, both of which run inside EAS Build — so
     * symbols are uploaded by the build rather than by somebody remembering to.
     * A crash report with no symbols is a stack of hex addresses, which is the
     * same as no crash report.
     *
     * What it may contain is decided in `src/lib/crash.ts`, not here: a stack,
     * the build's own facts, and nothing about the person.
     */
    '@react-native-firebase/crashlytics',
    // Reads the reversed client id out of `ios.googleServicesFile`, so no
    // `iosUrlScheme` has to be repeated here.
    '@react-native-google-signin/google-signin',
    // React Native Firebase's iOS SDK needs static frameworks under Expo's
    // prebuild; without this the pods link dynamically and the app crashes on
    // launch. The deployment target follows the Firebase Apple SDK's minimum.
    /*
     * System dictation (UC-2.3, #163).
     *
     * The plugin adds `RECORD_AUDIO` and the Android `<queries>` entry a
     * `RecognitionService` needs to be discoverable at all. Both permission
     * strings describe tap-to-dictate and the system service, which may process
     * speech online when on-device recognition is unavailable. The app receives
     * text; MaybeSitter servers are not sent the audio.
     */
    ['expo-speech-recognition', {
      microphonePermission:
        'MaybeSitter uses the microphone when you choose voice dictation to add a commitment. You can stop dictation with a tap.',
      speechRecognitionPermission:
        'The system dictation service turns your speech into text and may process it online. MaybeSitter servers do not receive the audio.',
      androidSpeechServicePackages: ['com.google.android.googlequicksearchbox', 'com.google.android.as'],
    }],
    /*
     * The phone's calendar (UC-3.1, #185).
     *
     * ── Full access, and why the app pays for it ─────────────────
     *
     * `writeOnlyAccess` is not set, so this writes
     * `NSCalendarsFullAccessUsageDescription` (iOS 17+) and
     * `NSCalendarsUsageDescription` (before it), and asks for both
     * `READ_CALENDAR` and `WRITE_CALENDAR` on Android.
     *
     * Write-only is the smaller ask and it cannot do this feature. It can add
     * an event and can never look one up again, so "reschedule moves the
     * event", "delete removes it" and "an event the user deleted is never
     * recreated" are all impossible under it — three of #185's acceptance
     * criteria. The honest trade is to ask for full access and say in the
     * prompt exactly what is read back, which is what the string below does.
     *
     * ── `remindersPermission: false` ─────────────────────────────
     *
     * The plugin writes `NSRemindersUsageDescription` and
     * `NSRemindersFullAccessUsageDescription` by default, for every app that
     * installs it. MaybeSitter never touches the Reminders store — nothing in
     * `src/features/calendar/` calls `createReminder` or `listReminders` — and
     * a purpose string for a store the app does not open is an unexplained
     * permission on a store listing and a question at review. `false` removes
     * the key; verified by reading the generated `Info.plist` after
     * `expo prebuild`, not by introspecting this file.
     *
     * The Arabic and Hebrew of the string below are in
     * `locales/native/{ar,he}.json`; `appConfig.test.ts` fails if either is
     * missing.
     */
    ['expo-calendar', {
      calendarPermission:
        'MaybeSitter adds the commitments you confirm to a calendar you choose, and uses your busy '
        + 'times to plan around them and warn you about clashes. When reading your busy times, '
        + 'we do not send calendar event titles to our servers.',
      remindersPermission: false,
    }],
    /*
     * Place reminders — "remind me when I arrive / leave" (closure CL4).
     *
     * ── What is watched, and what is not ─────────────────────────
     *
     * Region monitoring only: the OS watches a circle around each place the
     * user saved and wakes the app when they cross it. Nothing here starts
     * continuous tracking (`startLocationUpdatesAsync` is never called), and
     * the coordinates never leave the phone — the server stores only that a
     * commitment has a place reminder (`locationTriggerContracts.ts`). Which
     * is also why `NSPrivacyCollectedDataTypes` above has no location entry:
     * Apple's "collected" means sent off the device, and nothing is.
     *
     * ── `isIosBackgroundLocationEnabled: true`, and why ──────────
     *
     * CoreLocation's region monitoring does not itself need
     * `UIBackgroundModes: location`, and the council asked for it to be left
     * out. expo-location's implementation does need it: `startGeofencingAsync`
     * refuses with `LocationUpdatesUnavailable` unless the mode is declared
     * (`ios/LocationModule.swift`, the `hasBackgroundModeEnabled("location")`
     * guard), and its consumer sets `allowsBackgroundLocationUpdates = YES`
     * (`ios/TaskConsumers/EXGeofencingTaskConsumer.m`), which CoreLocation
     * treats as a fatal inconsistency without the mode. So the mode is the
     * price of using the maintained library rather than a hand-written native
     * module; the behaviour is still regions only.
     *
     * ── Android ──────────────────────────────────────────────────
     *
     * Fine/coarse location and `ACCESS_BACKGROUND_LOCATION`, which Android 10+
     * requires for a geofence to fire while the app is not in front and which
     * needs the Play Console location declaration. No foreground service:
     * geofences are delivered by Play services, so `FOREGROUND_SERVICE_LOCATION`
     * would be a permission held for nothing.
     *
     * ── `motionUsagePermission`, a string the app would rather not need ──
     *
     * Nothing here reads motion, and this was `false` so that no
     * `NSMotionUsageDescription` shipped for a sensor the app never opens.
     * App Store Connect does not allow that: expo-location links CoreMotion
     * for its motion-activity API (`ios/Providers/MotionActivityStreamer.swift`),
     * and the upload of 1.0.0 build 2 (2027-01-02) was rejected at processing
     * with ITMS-90683 for the missing key. So the key is back, with our own
     * sentence in place of the plugin's default "Allow … to detect your
     * current motion activity", which would have promised a use there is not.
     * `watchMotionActivityAsync` is still never called, so the prompt is
     * never shown.
     *
     * The Arabic and Hebrew strings are in `locales/native/{ar,he}.json`.
     */
    ['expo-location', {
      locationWhenInUsePermission:
        'MaybeSitter uses your location to save a place you name, like Home or Work. The location stays on your phone.',
      locationAlwaysAndWhenInUsePermission:
        'MaybeSitter notices when you arrive at or leave a place you saved, so it can remind you even when the app '
        + 'is closed. Your location stays on your phone and is never sent to our servers.',
      locationAlwaysPermission:
        'MaybeSitter notices when you arrive at or leave a place you saved, so it can remind you even when the app '
        + 'is closed. Your location stays on your phone and is never sent to our servers.',
      motionUsagePermission:
        'MaybeSitter does not read your motion or fitness activity. Place reminders only use the places you saved.',
      isIosBackgroundLocationEnabled: true,
      // Android ships without place reminders (see blockedPermissions above).
      isAndroidBackgroundLocationEnabled: false,
      isAndroidForegroundServiceEnabled: false,
    }],
    // The date and time pickers on the capture review sheet (UC-2.4, #164).
    // A config plugin rather than autolinking alone, because the Android side
    // needs its own theme resources merged into the manifest.
    '@react-native-community/datetimepicker',
    ['expo-build-properties', {
      ios: { useFrameworks: 'static', deploymentTarget: '16.4' },
      /*
       * R8 on release builds (UC-4.4, #180 step 5).
       *
       * Crashlytics needs the mapping file to deobfuscate Java and Kotlin
       * frames, and the Gradle plugin above uploads it — but only if there is
       * one, which means minification has to be on. Without this an Android
       * crash arrives as obfuscated class names nobody can act on.
       */
      android: { minSdkVersion: 26, enableMinifyInReleaseBuilds: true },
    }],
    /*
     * The launch screen (UC-4.1, #176 step 3).
     *
     * The plugin generates the iOS storyboard and the Android 12+ splash API
     * resources; without it neither platform has a launch screen at all and the
     * app opens on a white rectangle. `dark` is given its own background rather
     * than left to invert: the brand mark is drawn for a light ground and
     * inverting it is not the same image.
     *
     * Both grounds are the brand's Midnight (`#0B102B`, `color.dark.background`
     * in src/theme/tokens.ts): the app opens dark for anyone who never chose
     * otherwise, so a light launch screen would flash before it. The mark is
     * the 2026-12 brand mark on transparency, which the identity shows on
     * Midnight unchanged (p.9).
     */
    ['expo-splash-screen', {
      image: './assets/splash-icon.png',
      imageWidth: 200,
      resizeMode: 'contain',
      backgroundColor: '#0B102B',
      dark: { image: './assets/splash-icon.png', backgroundColor: '#0B102B' }
    }],
    /*
     * Local notifications, channels and categories (UC-3.11, #196).
     *
     * `defaultChannel` is what anything arriving without a channel lands on,
     * and it is the same id `mobile/src/notifications/channels.ts` creates and
     * `lib/push/pushService.ts` sends to — Android *drops* a notification whose
     * channel does not exist, so the three have to agree and a test checks that
     * they do.
     *
     * `icon` is the monochrome adaptive icon. Android reads only its alpha
     * channel and tints the silhouette itself, which is exactly what that file
     * is: a grey mark on transparent. It carries the adaptive icon's safe-zone
     * padding, so the glyph sits a little small in the status bar — worth a
     * look on a device, and still better than the white square Android draws
     * when no icon is given.
     */
    ['expo-notifications', {
      icon: './assets/android-icon-monochrome.png',
      // Signal Blue: Android tints the small icon and the action row with it.
      color: '#3F5BFF',
      defaultChannel: 'maybesitter_general',
      /*
       * The Must reminder's sound (UC-3.12a, #197). The plugin copies each file
       * into the iOS app bundle and into Android's `res/raw`, which are the
       * only two places either platform looks for a notification sound by
       * name. A file not in this list is silence, not an error — so
       * `channels.test.ts` checks that the name the app schedules with is here.
       * Its provenance and license are in `assets/sounds/LICENSES.md`.
       */
      sounds: ['./assets/sounds/maybesitter_hard.wav'],
    }],
    /*
     * The keychain entry the installation id lives in (UC-3.0b, #184).
     *
     * One value, `installation_id`, written once and never synced — see
     * `src/lib/installationId.ts` for why it is here rather than in
     * AsyncStorage, and why it is not a credential.
     *
     * Both options are off, and both were found by a test rather than guessed:
     *
     * `faceIDPermission: false` because the plugin otherwise writes an English
     * `NSFaceIDUsageDescription` into the Info.plist. Nothing here calls
     * `requireAuthentication`, so that string is a permission this app asks
     * for and never uses — shown untranslated, at the moment somebody decides.
     * `appConfig.test.ts` ("says every permission in Arabic and Hebrew") went
     * red on it.
     *
     * `configureAndroidBackup: false` because the plugin points
     * `android:dataExtractionRules` and `android:fullBackupContent` at its own
     * two files, and `./plugins/withDataExtractionRules` (UC-1.6a, #150)
     * already points them at rules that exclude every domain from cloud backup
     * *and* device transfer. Two plugins writing one manifest attribute is a
     * race decided by plugin order; the stricter rules win it by not being
     * raced.
     */
    ['expo-secure-store', { faceIDPermission: false, configureAndroidBackup: false }],
    /*
     * FCM tokens and message receipt (UC-3.0b, #184).
     *
     * React Native Firebase owns both; expo-notifications owns local
     * notifications, channels, categories and tap responses. That split is not
     * a convention — it is how the two libraries' manifests resolve. Both
     * declare a service for `com.google.firebase.MESSAGING_EVENT`, and
     * expo-notifications declares its intent filter at `android:priority="-1"`
     * while RNFB's is at the default, so the merged manifest picks RNFB.
     */
    '@react-native-firebase/messaging',
    './plugins/withDataExtractionRules',
    /*
     * Local StoreKit testing (payments lane, 2026-12-09): copies the committed
     * `storekit/MaybeSitter.storekit` into `ios/` and points the app scheme's
     * Run action at it. Does nothing unless APP_ENV=development and
     * EXPO_PUBLIC_LOCAL_STOREKIT=true. See plugins/withLocalStoreKit.js.
     */
    './plugins/withLocalStoreKit',
    /*
     * Two corrections to what `expo-share-intent` generates, which is why this
     * is listed *before* it (UC-3.0, #183).
     *
     * Config-plugin mods execute in reverse registration order — each wrapper
     * runs the mod already registered for its key and then its own action — so
     * the plugin that has to see everyone else's work goes first in this array.
     * It de-duplicates the App Group both declarations ask for, and it fixes
     * the share sheet's label, which the dependency ties to the Xcode target
     * name. Both faults are visible only in `expo prebuild`'s output, never in
     * `expo config --type introspect`. See plugins/withShareExtensionFixups.js.
     */
    './plugins/withShareExtensionFixups',
    /*
     * The native share targets (UC-3.0, #183).
     *
     * `expo-share-intent@8` is the choice. It is the only maintained option
     * whose peer range is `expo: ^57` (this app is SDK 57 / RN 0.86 / React
     * 19.2), it generates both sides — the iOS Share Extension target and the
     * Android `SEND` / `SEND_MULTIPLE` intent filters — from this config alone,
     * and it exposes the result to JavaScript. `ios/` and `android/` are
     * generated here (CNG) and `git ls-files mobile/ios` is empty, so a config
     * plugin is the *only* way a share target can exist in this repository at
     * all; an approach needing hand-written Swift in a committed `ios/` folder
     * was never available.
     *
     * ── The Android MIME list ────────────────────────────────────
     *
     * The plugin's own TypeScript narrows `androidIntentFilters` to
     * text/image/video/*-star. That is a hint, not a validator: the
     * implementation writes each string straight into the manifest as a
     * `<data android:mimeType>` (read
     * `plugin/build/android/withAndroidIntentFilters.js`), so `application/pdf`,
     * `application/zip` and `text/calendar` produce exactly the filters #183
     * asks for. They are listed as the issue names them, not narrowed to fit a
     * type that is looser than it looks.
     *
     * ── `singleTask` ─────────────────────────────────────────────
     *
     * The plugin sets the main activity's launch mode. Deep links
     * (`maybesitter://`) and notification taps have to keep working under it;
     * `.maestro/share-deeplink-regression.yaml` is the regression, and it needs
     * a device build.
     *
     * ── `iosShareExtensionName` is the target name, not the label ─
     *
     * #183's sketch sets it to `MaybeSitter`. That value is used for **both**
     * the Xcode target name and the extension's `CFBundleDisplayName`, and the
     * target-creating mod returns early when a target of that name already
     * exists — which it does, because it is the app. Prebuild then logs
     * "MaybeSitter already exists in project. Skipping…", writes the Swift and
     * the plists, and produces no extension target at all: no share sheet
     * entry, and no `com.apple.product-type.app-extension` in the generated
     * `project.pbxproj`. So the target is `ShareExtension`, and
     * `withShareExtensionFixups` puts `MaybeSitter` back as the label.
     *
     * ── The extension's bundle id ────────────────────────────────
     *
     * `com.maybesitter.app.share-extension`, from
     * `getShareExtensionBundledIdentifier` with no override — independent of
     * the name above, and confirmed in the generated `project.pbxproj`.
     * UC-4.3a (#178) and 4.6a need it for the store listing and the
     * provisioning profile.
     */
    ['expo-share-intent', {
      iosActivationRules: {
        NSExtensionActivationSupportsText: true,
        NSExtensionActivationSupportsWebURLWithMaxCount: 1,
        NSExtensionActivationSupportsImageWithMaxCount: 5,
        NSExtensionActivationSupportsFileWithMaxCount: 1,
      },
      // The zip is the iOS WhatsApp export shape (UC-3.5 #189). The extension
      // only hands files over through the App Group; it never uploads.
      androidIntentFilters: ['text/*', 'image/*', 'application/pdf', 'application/zip', 'text/calendar'],
      androidMultiIntentFilters: ['image/*'],
      iosAppGroupIdentifier: 'group.com.maybesitter.app',
      iosShareExtensionName: 'ShareExtension',
    }],
    /*
     * The home-screen widgets (UC-3.R1, #203).
     *
     * ── iOS: `@bacons/apple-targets` ─────────────────────────────
     *
     * Adds a WidgetKit extension target for every `targets/<name>/expo-target.config.js`
     * — here one, `targets/widget/` — with its own bundle id
     * (`com.maybesitter.app.widget`), its App Group entitlement and its colour
     * assets, and it ships the `ExtensionStorage` module the app writes the
     * snapshot through. Chosen over #203's fallback of a hand-written
     * `withXcodeProject` plugin because it is maintained, its peer range is
     * `expo >=52`, and a WidgetKit target is several hundred lines of pbxproj
     * surgery nobody here should own. `expo-widgets` (SDK 57) was the other
     * candidate: iOS-only as well, and built on `@expo/ui`, a second UI system
     * this app does not otherwise use. A plain SwiftUI widget reading a JSON
     * snapshot keeps the privacy boundary in one place — `buildSnapshot`.
     *
     * ── Android: `react-native-android-widget` ───────────────────
     *
     * Registers an `AppWidgetProvider` receiver and its `appwidget-provider`
     * XML. The widget is drawn from JSX by `src/features/widget/android/`, in a
     * headless task registered in `index.ts`. One resizable widget, 2×2
     * minimum and 4×2 preferred; the launcher wakes it every 30 minutes, which
     * is when an expired snapshot turns "stale" without the app running.
     *
     * The label is the brand, not a sentence, for the same reason
     * `CFBundleDisplayName` is: the widget picker is not translated per app.
     */
    '@bacons/apple-targets',
    ['react-native-android-widget', {
      widgets: [{
        name: 'NextStep',
        label: 'MaybeSitter',
        minWidth: '110dp',
        minHeight: '110dp',
        targetCellWidth: 4,
        targetCellHeight: 2,
        updatePeriodMillis: 1800000,
        resizeMode: 'horizontal|vertical',
      }],
    }],
  ],
  extra: {
    ...config.extra,
    appEnv: APP_ENV,
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? null,
    googleWebClientId: googleWebClientId(),
    // Android's embedded Expo config serializes null extras as {}, which made
    // apiMode().trim() fail before the first API request in a release build.
    apiMode: process.env.EXPO_PUBLIC_API_MODE ?? 'api',
    firebaseAuthEmulatorHost: process.env.EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST ?? null,
  },
});
