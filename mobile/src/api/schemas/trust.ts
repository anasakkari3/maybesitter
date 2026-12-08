import { z } from 'zod';
import { isoDateTime } from './common';

/** Mirrors `trust.state.json` and `trust.updated.json` — the same shape. */
export const trustResponseSchema = z.object({
  success: z.boolean(),
  participantId: z.string(),
  trust: z.object({
    version: z.string(),
    participantId: z.string(),
    recommendationConsent: z.boolean(),
    analyticsConsent: z.boolean(),
    calendarConsent: z.boolean(),
    // The shared links' own switch (owner decision 2026-12-08); absent from an
    // older server, where the phone calendar's switch covered the links too.
    // The server answers a boolean; null (stored for links that follow the
    // calendar) is accepted so a route that forgets the conversion never
    // blanks the screen, and reads as absent (`linksConsentOf`).
    icsConsent: z.boolean().nullish(),
    firstValueAt: isoDateTime.nullable(),
    quietMode: z.boolean(),
    revokedAt: isoDateTime.nullable(),
    deletedAt: isoDateTime.nullable(),
    updatedAt: isoDateTime,
  }),
  exposure: z.object({ allowed: z.boolean(), reason: z.string() }),
  whatKnows: z.object({
    version: z.string(),
    participantId: z.string(),
    confirmedCommitmentCount: z.number(),
    recommendationConsent: z.boolean(),
    analyticsConsent: z.boolean(),
    calendarConnected: z.boolean(),
    privateMessageIngestion: z.boolean(),
    sensitiveInference: z.boolean(),
    medicalProfile: z.boolean(),
  }),
});

export type TrustResponse = z.infer<typeof trustResponseSchema>;

type CalendarSwitches = { readonly calendarConsent: boolean; readonly icsConsent?: boolean | null | undefined };

/**
 * The shared links' switch (owner decision 2026-12-08): its own when the
 * server reports it, and the phone calendar's on an older server, where one
 * switch covered both.
 */
export function linksConsentOf(trust: CalendarSwitches | undefined): boolean {
  if (!trust) return false;
  return typeof trust.icsConsent === 'boolean' ? trust.icsConsent : trust.calendarConsent === true;
}

/** The action that moves the links' switch, on the server this account talks to. */
export function linksConsentAction(trust: CalendarSwitches | undefined, granted: boolean): TrustAction {
  return typeof trust?.icsConsent !== 'boolean'
    ? { type: 'set_calendar_consent', granted }
    : { type: 'set_ics_consent', granted };
}

export const pilotIncidentResponseSchema = z.object({
  success: z.literal(true),
  incidentId: z.string(),
  status: z.literal('open'),
});

export type PilotIncidentInput = {
  surface: 'capture' | 'recommendation' | 'calendar' | 'analytics' | 'account';
  category: 'reliability' | 'privacy' | 'safety' | 'consent' | 'other';
};

/** Every action `POST /api/mobile/pilot/trust` accepts. */
export type TrustAction =
  | { type: 'grant_recommendation_consent' }
  | { type: 'set_recommendation_consent'; granted: boolean }
  | { type: 'set_analytics_consent'; granted: boolean }
  /** `keepLinks`: added by `useTrustAction` on every send, never by a screen. */
  | { type: 'set_calendar_consent'; granted: boolean; keepLinks?: true }
  | { type: 'set_ics_consent'; granted: boolean }
  | { type: 'set_quiet_mode'; enabled: boolean }
  | { type: 'revoke' }
  | { type: 'delete' };
