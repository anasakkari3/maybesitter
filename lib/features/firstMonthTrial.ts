/**
 * The first month free (owner decision, 2026-12-09): "People who sign up and
 * enter their email get free access to everything for their first month."
 *
 * The trial is the gate's third entitlement source, beside the store
 * (`revenuecat`) and the development store (`local_store`), and the only one
 * nobody reports: the server alone starts it and the server alone reads it.
 * The app never says "I am on a trial"; it is told.
 *
 * ── When it starts, once per account ─────────────────────────────
 *
 * Only while the add-on gate is `enforce`. Production and staging run
 * `shadow`, which refuses nothing: a month started there would run out before
 * anything was locked (and before payments exist), so under `shadow` and `off`
 * nothing starts and the app is not told about a trial.
 *
 * Under `enforce`, `startFirstMonthTrial` stores `startedAt` in
 * `users/{uid}/features/trial`, in a transaction that writes only when the
 * document is not there:
 *   - at sign-up: the request that first creates the account's trust record
 *     (`requireMobileUser` → `startTrialAtSignUp`) anchors the month to that
 *     moment — "the first month after they enter their email";
 *   - otherwise on the account's first read of its features under `enforce` —
 *     the feature list or the gate's read on any add-on route
 *     (`featureLockedResponse` → `readAccountFeatureState`). That is the start
 *     for an account created before `enforce`, or one whose sign-up start
 *     could not be written.
 * The start never moves afterwards:
 *   - it is never reset and never extended — nothing in this file rewrites a
 *     stored start;
 *   - two first reads at once commit one start: the loser of the race re-reads
 *     inside its retried transaction, finds the winner's document and returns
 *     it untouched.
 * Firestore rules deny every client write under `users/{uid}`, so a device
 * cannot move it either.
 *
 * ── A verified email required ────────────────────────────────────
 *
 * Only a sign-in with a verified email starts a trial: Firebase says the email
 * is verified, or the sign-in came from Google or Apple (an Apple
 * private-relay address counts). `trialEligibleEmailFromToken` in
 * `lib/auth/tokenVerifier.ts` decides; only its yes/no leaves the verifier.
 * The email itself is never stored and never hashed here: the trial is kept
 * per uid only.
 *
 * ACCEPTED RISK (owner, 2026-12-09): because nothing ties a trial to an email,
 * deleting the account and signing up again with the same email gives a new
 * uid and a new month. Closing that needs a per-email record, which this
 * deliberately does not keep. Revisit if abuse shows up in the spend numbers.
 *
 * ── What it covers, and what it never lifts ──────────────────────
 *
 * For `FIRST_MONTH_TRIAL_DAYS` from the start, measured on the server clock,
 * the account holds every add-on's grant (`TRIAL_GRANTS`; Gmail at its light
 * tier), exactly as if it had bought each one: an add-on that needs a purchase opens, and each
 * feature's monthly budget is the purchased one. The budgets are still budgets
 * — `spendLedger` holds every feature to its monthly cents and `usageGuard`
 * holds every account to its daily and global call caps during the trial.
 * The trial unlocks features; it never removes a ceiling.
 *
 * Combined with purchases by union (`accountFeatures.ts`): a feature is held if
 * a trusted purchase grants it OR an active trial covers it. When the trial
 * ends, what was bought still counts.
 */
import { FEATURES, getStorage, userCol, type StorageAdapter } from '../storage';
import { requireLiveAccount } from '../account/accountLiveness';
import { GRANT_IDS, type GrantId } from './catalog';

/** How long the first-month trial lasts, from its start, in days. */
export const FIRST_MONTH_TRIAL_DAYS = 30;

const DAY_MS = 86_400_000;

/**
 * "Free access to everything": every grant the catalog sells, with Gmail at
 * its light tier rather than full (coordinator decision, 2026-12-09). Gmail
 * reading is still open; its monthly budget is the light one (135¢, not 270¢),
 * which holds a trial month's worst case near $3.35 instead of $4.70.
 */
export const TRIAL_GRANTS: readonly GrantId[] = Object.freeze(GRANT_IDS.filter(grant => grant !== 'gmail_full'));

export interface StoredTrial {
  readonly v: 1;
  /** ISO time on the server clock; written once, never moved. */
  readonly startedAt: string;
}

/** What the app is told: whether the month is running, when it ends, and how many days are left. */
export interface TrialStatus {
  readonly active: boolean;
  readonly endsAt: string;
  /** Whole days left, counted up (a trial that ends in 3 hours has 1 day left); 0 once it ended. */
  readonly daysLeft: number;
}

interface Options {
  readonly now?: Date;
  readonly storage?: StorageAdapter;
}

export function trialPath(uid: string): string {
  return `${userCol(uid, FEATURES)}/trial`;
}

function startMs(stored: StoredTrial | null | undefined): number | null {
  if (!stored || typeof stored.startedAt !== 'string') return null;
  const ms = Date.parse(stored.startedAt);
  return Number.isFinite(ms) ? ms : null;
}

/** When a stored trial ends, or `null` when there is none (or it cannot be read as one). */
export function trialEndsAt(stored: StoredTrial | null | undefined): Date | null {
  const start = startMs(stored);
  return start === null ? null : new Date(start + FIRST_MONTH_TRIAL_DAYS * DAY_MS);
}

/**
 * Whether the trial covers `now`: from its start (inclusive) to its end
 * (exclusive). A start in the future — a clock that moved backwards — is not
 * yet a running trial rather than a longer one.
 */
export function trialActive(stored: StoredTrial | null | undefined, now: Date): boolean {
  const start = startMs(stored);
  if (start === null) return false;
  const end = start + FIRST_MONTH_TRIAL_DAYS * DAY_MS;
  return now.getTime() >= start && now.getTime() < end;
}

/** The grants an active trial holds at `now`; none otherwise. */
export function trialGrants(stored: StoredTrial | null | undefined, now: Date): Set<GrantId> {
  return trialActive(stored, now) ? new Set(TRIAL_GRANTS) : new Set();
}

export function trialStatus(stored: StoredTrial | null | undefined, now: Date): TrialStatus | null {
  const ends = trialEndsAt(stored);
  if (ends === null) return null;
  const active = trialActive(stored, now);
  return {
    active,
    endsAt: ends.toISOString(),
    daysLeft: active ? Math.max(1, Math.ceil((ends.getTime() - now.getTime()) / DAY_MS)) : 0,
  };
}

/** The stored trial, or `null`. Throws when storage cannot be read. */
export async function readFirstMonthTrial(uid: string, options: Options = {}): Promise<StoredTrial | null> {
  const storage = options.storage ?? getStorage();
  return storage.get<StoredTrial>(trialPath(uid));
}

/**
 * Starts the account's trial if it has none and the sign-in is eligible;
 * returns the stored trial either way (`null`: none, and none started).
 * Callers decide when it may run (`enforce` only) and read the document first,
 * so this is the write path alone.
 *
 * The start is written once, inside a transaction that reads the document
 * first: an existing start — however old, running or ended — is returned as
 * it is. Writing only when absent is what makes the start idempotent and
 * unmovable; a second concurrent first read retries, sees the first one's
 * document and writes nothing.
 */
export async function startFirstMonthTrial(
  uid: string,
  account: { readonly trialEligibleEmail: boolean },
  options: Options = {},
): Promise<StoredTrial | null> {
  if (!account.trialEligibleEmail) return null;
  const storage = options.storage ?? getStorage();
  const path = trialPath(uid);
  const now = options.now ?? new Date();
  return storage.runTransaction(async tx => {
    const current = await tx.get<StoredTrial>(path);
    if (current) return current;
    // The deletion fence every user-content writer keeps (#772): a first read
    // in flight while the account is deleted must not recreate its tree.
    await requireLiveAccount(tx, uid);
    const started: StoredTrial = { v: 1, startedAt: now.toISOString() };
    tx.create<StoredTrial>(path, started);
    return started;
  });
}
