import { Platform } from 'react-native';

/**
 * Whether this build offers place reminders («ذكّرني عند الوصول / المغادرة», closure CL4).
 *
 * iOS only for the first store release (Play readiness, 2026-12-16). On Android
 * a place reminder needs `ACCESS_BACKGROUND_LOCATION`, which Google Play treats
 * as a sensitive permission: a prominent in-app disclosure before the system
 * prompt, a declaration form and a review video. The first Play release ships
 * without it rather than hold the launch on that review.
 *
 * `app.config.ts` blocks the three location permissions on Android to match,
 * so the manifest and the screens say the same thing. To bring the feature to
 * Android, add the disclosure, lift the block there, and flip this answer —
 * all three together.
 */
export function placeRemindersSupported(os: string = Platform.OS): boolean {
  return os !== 'android';
}
