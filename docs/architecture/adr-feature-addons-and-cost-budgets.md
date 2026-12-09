# ADR: Feature add-ons and monthly cost budgets

Status: accepted for engineering, 2026-11-10. Production reads the gate in shadow since the owner's go on 2026-11-15 (`user_off` obeyed, every other refusal log-only); `enforce` stays release-locked until the owner releases it.
Owner direction: session of 2026-11-10. Implementation plan: `docs/superpowers/plans/2026-11-10-feature-addons.md`.

## Context

The owner wants the subscription to become a bundle of per-feature subscriptions: a core that always works, add-ons that each switch on and off per person, new add-ons pluggable at any time, and no cost the business cannot recover from customers. Before this change every feature switch was a per-environment flag (`infra/cloudrun/flags.sh`, `system/m5aControls`), model caps were the same for everyone (`lib/llm/usageGuard.ts`), and the entitlement judgement (`lib/integrations/revenuecat/entitlements.ts`) was used only by `lib/packs`.

## Decision

1. **One catalog** — `lib/features/catalog.ts` lists every feature: tier (`core` | `addon`), the model purposes it spends through, its free monthly budget in cents (`null` = purchase required), the budget each store grant gives it, and whether the person may switch it off. Nothing else describes a feature.
2. **One decision** — `lib/features/featureGate.ts` combines the stored entitlement projection, the person's own switches (`users/{uid}/features/{entitlements,preferences}`) and this month's spend (`users/{uid}/usage/spend-YYYY-MM`) into one `FeatureDecision`. Nothing else reads those documents to decide.
3. **Four enforcement points** ask it:
   - the model providers (`captureProvider`, `shareProvider`), before the daily reservation, and charge the feature after the call answers (`lib/features/providerGate.ts`);
   - the Gmail jobs and the M5a scan, before a permit is reserved; the football projection and the fixture watchers in the per-minute sweep pass over a person who switched football off (the shared club poll still runs while anyone follows the club);
   - the add-on routes, which answer the existing 404 `feature_unavailable` (`lib/features/featureRoute.ts`) so installed apps already hide them;
   - `GET /api/mobile/capabilities/features` (+ `PUT …/[id]` for the person's switch), which the app reads to show or hide surfaces. It lists only features whose deployment switches are on (`featureAvailable` in `lib/features/featureCapabilities.ts`): a release-locked module never appears as a switch that does nothing.
4. **Rollout mode** — `MAYBESITTER_ADDON_GATE_MODE`: `off` (default; reads and writes nothing, the product behaves exactly as before), `shadow` (decide and log `shadow_deny`, never obey), `enforce`. Staging and production are both `shadow` (production since the owner's go on 2026-11-15). Under `shadow` the person's own switch (`user_off`) is obeyed; not bought, budget spent and free cap spent are only logged.
5. **Money** — integer nano-dollars (1¢ = 10⁷ n$). List prices in `lib/features/pricing.ts`: Gemini 2.5 Flash $0.30/M in, $2.50/M out. GCP Billing stays the source of truth.
6. **Holds, not read-then-charge** — under `enforce` a call holds its worst-case cost (all allowed output tokens, the prompt at two characters a token) in `users/{uid}/usage/spend-YYYY-MM` inside the transaction that checks the budget, then settles to the real cost or releases on failure; holds expire after 15 minutes. Every path that spends on the model holds: both providers and the services that call the gated provider directly (memory summary, memory translation, plan narration). `tests/features/featureSpendCoverage.test.ts` fails on a new direct spender.
7. **The free ceiling holds for everyone** over the features they use on a free allowance; a purchase raises only its own feature. `tests/features/catalog.test.ts` checks each purchase's added budget against its net after 18% VAT and a 30% store fee.
8. **A spent budget** refuses as `cost_cap:user_monthly` (new `QuotaScope 'user_monthly'`, waits until the next UTC month). Capture falls back to rules; M5a ends the scan as a spent day does, and resuming costs nothing because the check runs before any model call. An unreadable gate refuses under `enforce` only (same rule as `usageGuard`).

### Budgets (monthly, cents)

| Feature | Tier | Free | Grants |
|---|---|---|---|
| assistant (capture, chat «احكيها», share, profile, plan narration) | core | 18 | base 100 |
| gmail_reading (M5a scan, monitor, auto-add extraction, triage) | add-on | 15 | gmail_light 135, gmail_full 270 |
| meeting_prep | add-on | 2 | meeting_prep 30 |
| goal_plans | add-on | 3 | goal_plans 30 |
| memory_learning | add-on | 2 | memory_plus 20 |
| memory_translation | add-on | — | memory_plus 20 |
| search_history, football | add-on | free, no model | — |

Free budgets sum to 40¢; an account with no purchase is also held by the account-wide free ceiling `MAYBESITTER_FREE_MONTHLY_CENTS` (default 40, clamped to the owner's 50¢). Every grant's budget is below what its price nets after a 30% store fee (`tests/features/catalog.test.ts` enforces it): base ₪10 ≈ $3, gmail_light $4, gmail_full $5 (owner direction: Gmail is $4–5, never $2), the $1 add-ons.

### Email triage (Gmail cost cut)

Owner idea, 2026-11-10: skim like a person. Stage 1 is the existing free bulk filter. Stage 2 scores From + Subject + the first lines for relevance and skips the full read below a threshold. Stage 3 is the full Gemini read. Stage 4 is the existing post-read filter (verbatim evidence, own text, single agreement sentence). See `lib/intelligence/emailTriage.ts`.

- Scorer: one Gemini call over From, Subject and the first 600 characters (`purpose: 'email_triage'`, its own 600/day action cap so it never eats the capture caps), only while budgets are enforced; no score means a full read. It fails open on quality.
- Self-replies, dated candidates and (rule 2) any reply or forward (`isConversationReply`) are never triaged out. A deterministic audit sample of skipped mail is read anyway, and a miss is logged content-free.
- `MAYBESITTER_EMAIL_TRIAGE_MODE` is `off` in both environments. The threshold defaults to 0.15 and is clamped to at most 0.5.
- **Jev was dropped (owner, 2026-11-11).** Its weights are closed and it is served only from the United States (TypeSafe, or gateways at the same price). jevai.org is a community site with no operator, terms or privacy policy, and it rejected every call. Its open twin Jeff (Qwen3.5-0.8B, English only, no commitment adapter) would beat Gemini only above roughly 230k mails a month, on a Cloud Run GPU batch job with a fixed floor. The client, its flags and its price were removed; Gemini is the only scorer.

### Golden-set run, 2026-11-11 (Gemini header scorer)

`scripts/run-email-triage-eval.ts`, run on 199 inbox mails from the owner's last 60 days (Promotions and Social tabs excluded) at the owner's order. Claude labelled them, not the owner: 9 hold a commitment, 19 are borderline, 171 hold nothing. The set and the per-mail report live outside the repository in `~/.config/maybesitter/golden-mail/` (0600). The scorer saw From, Subject and Gmail's snippet (about 150 characters), which is less than the 600 characters the scan sends, so the recall below is a lower bound.

- **The first run found a defect.** All 199 calls were billed (1.54¢), and none was scored. `maxOutputTokens: 16` cut every answer at `{"relevant_`, so the fallback could never skip a mail. It is now 64 (`TRIAGE_MAX_OUTPUT_TOKENS`, and a test pins ≥ 64).
- Second run cost 1.89¢ for 199 calls (≈ 0.0095¢ a mail):

  | Threshold | Mail skipped | Commitments missed | Borderline missed |
  |---|---|---|---|
  | 0.10 | 5% | 0 | 0 |
  | **0.15 (default)** | **85%** | **0** | 3 |
  | 0.30 | 85% | 1 | 3 |

  The three borderline mails missed at 0.15 are a CI failure notice, a shared course folder and a recruiter's thank-you.
- The one commitment missed at 0.30 was a lecturer's reply with the subject "Re:". It scored 0.2, one coarse step above the default. Rule 2 now reads every reply and forward. With that rule applied, none of the 9 commitments is skipped at any threshold up to 0.5.
- Limits:
  - Nine positives is a small sample.
  - The free bulk rule would already remove many of these job alerts before triage, so the saving on top of it is smaller than 85%.
  - Before enforce, re-run on full 600-character bodies and on the owner's own labels.

## Adding a feature

1. Add a manifest to `FEATURE_CATALOG`, with its purposes, budgets and grants.
2. Call `featureLockedResponse(uid, '<id>')` at the routes where it starts spending or showing.
3. If it spends through a provider, the purpose mapping charges it automatically. Pass `features: featureHooksFor('<id>', storage)` when the purpose alone does not say which feature.
4. Add its copy in the app's features screen.
5. Add a store product with the grant id.

The core never imports an add-on.

## Purchases (payments lane, 2026-12-09)

Owner approval for this phase: the core/add-on split and the gate, and purchase testing locally on the simulator; linking to the real stores waits for the store accounts. Nothing here costs money, and no Apple, Google Play or RevenueCat account was made.

- **Products.** One auto-renewing monthly subscription per grant, `com.maybesitter.app.sub.<grant>.monthly`: base $2.99, Gmail light $3.99, Gmail full $4.99, meeting prep, goal plans and memory plus $0.99 each. These prices are final: approved by the owner on 2026-12-09. Gmail light and full share one subscription group (moving between them is an upgrade or a downgrade); every other add-on is its own group, so they can be held together. `lib/features/storeProducts.ts`, `mobile/src/purchases/products.ts` and `mobile/storekit/MaybeSitter.storekit` hold the same ids, and `tests/features/storeProducts.test.ts` holds them together, with the rule that no price adds more spend than it nets after 18% VAT and a 30% store fee.
- **Where entitlements come from.** The gate reads one projection per account, `users/{uid}/features/entitlements`, written by one of two sources (`lib/features/entitlementSource.ts`):
  - `revenuecat` — the production source. `lib/integrations/revenuecat/webhook.ts` turns a RevenueCat webhook event into the projection (type, account, entitlement ids, expiry, environment; nothing else is read). It is off unless `MAYBESITTER_REVENUECAT_WEBHOOK=on` *and* `MAYBESITTER_REVENUECAT_WEBHOOK_AUTH` is set, refuses a sandbox event in production, and no route mounts it yet.
  - `local_store` — development and staging only. `PUT /api/mobile/purchases/local-store` takes the whole set of product ids the app's local store holds and replaces the projection with it (31-day expiry, so a forgotten grant lapses). Four conditions at once: `MAYBESITTER_LOCAL_STORE_GRANTS=on`; `MAYBESITTER_ENV` not `production` and a value it can name; a Cloud Run revision only when it says `staging`; real Firestore only on a database that is not `(default)` (the emulator is fine). On top of that a production revision with the variable set at all refuses to boot (`validateRuntimeConfiguration`), and the gate ignores a `local_store` projection in production however it got there. It never overwrites a `revenuecat` projection (409). `infra/cloudrun/flags.sh` sets neither switch, and **the local path stays off on staging** (coordinator decision, 2026-12-09): staging shares Firebase Auth with production, so any real account could grant itself add-ons there. It is for a developer's own machine.
- **The app.** A purchase port (`mobile/src/purchases/port.ts`) with two adapters: an in-memory fake store for jest and `EXPO_PUBLIC_API_MODE=mock`, and StoreKit through `expo-iap` for a development iOS build with `EXPO_PUBLIC_LOCAL_STOREKIT=true`, which buys from the committed `.storekit` file (`plugins/withLocalStoreKit.js` writes it and the scheme setting at prebuild). Any other build has no store and shows nothing new: no offers, no subscriptions section. `releaseConfigProblems` refuses a staging or production build that sets `EXPO_PUBLIC_LOCAL_STOREKIT`. The native module is linked only into that development build: the same plugin excludes `expo-iap` from the Podfile's `use_expo_modules!` in every other iOS build (staging and production included), and fails the prebuild if it cannot; `package.json` excludes it on Android until a Play account exists. A StoreKit transaction is finished only after the server has granted it, so a purchase the server never heard of stays open in the store and is reported again; a purchase whose answer never comes settles as pending after three minutes.
- **The surface.** Inside «الميزات»: under each add-on, the store's own name and monthly price and «اشتراك» (or «الاشتراك مفعّل»); after the add-ons, how renewal and cancelling work (said before anyone pays), «استرجاع المشتريات», the store's subscription settings, and a plain notice with a retry when the store cannot be reached. A subscription that raises two features is offered once, under the first; a feature the person switched off is offered nothing. The goal screen, where «suggest other steps» is closed for want of the subscription, says so and leads to «الميزات». No countdowns, no pre-selected plan, no "best value".

## First month free (owner decision, 2026-12-09)

"People who sign up and enter their email get free access to everything for their first month."

- **A third, server-owned source.** `lib/features/firstMonthTrial.ts`. Not a store purchase and not a client claim: the app never says it is on a trial, the server tells it. Its own document, `users/{uid}/features/trial` (`{ v: 1, startedAt }`), which no client can write.
- **Only under `enforce`.** Production and staging run `shadow`, which refuses nothing: a month started there would burn before anything is locked, and before payments exist. Under `shadow` and `off` nothing starts, and the feature list sends no `trial` key. The first month begins when an environment switches to `enforce`.
- **Starts once per account, anchored to sign-up.** Under `enforce`, the request that first creates the account's trust record (`requireMobileUser` → `startTrialAtSignUp`, beside `readOrCreateTrust`) writes `startedAt` = that moment: "their first month after they enter their email". It is best-effort and never refuses a sign-in. An account created before `enforce` (or whose sign-up start could not be written) gets its month from its first feature read under `enforce`: the feature list or the gate's read on any add-on route (`featureLockedResponse` passes the signed-in user to `readAccountFeatureState`), so a person who never opens «الميزات» still gets it. Jobs and model providers read without an account and never start one. Every start is one transaction that writes only when the document is absent: never reset, never extended, never moved; a second concurrent first read finds the first one's start and writes nothing. A start that fails to write never fails the read: the gate decides from the other documents.
- **A verified email required.** Eligible = the token carries a non-blank email AND (`email_verified === true` OR `firebase.sign_in_provider` is `google.com` or `apple.com`; Apple private relay counts) — `trialEligibleEmailFromToken` in `lib/auth/tokenVerifier.ts`. An unverified email/password sign-up is not eligible at sign-up; if it verifies later, its month starts on its first feature read under `enforce`. Only the yes/no (`trialEligibleEmail`) leaves the verifier; the address is never stored or hashed. Accepted risk: delete-and-re-sign-up gets a new uid and a new month.
- **What it covers.** `FIRST_MONTH_TRIAL_DAYS` = 30, on the server clock: every add-on's grant (`TRIAL_GRANTS`), with Gmail at its light tier (`gmail_light`, 135¢ a month, not `gmail_full`), as if each had been bought, so each feature's budget is the purchased one. Worst case about $3.35 of model spend per trial account a month. Budgets stay budgets: the spend ledger and the daily/global call caps apply during the trial.
- **Accepted: a trial can span two budget months.** Budgets reset on the calendar month (`spendLedger`), so a 30-day trial that crosses a month boundary can spend up to two months' budgets. Accepted by the coordinator, 2026-12-09.
- **Trusted everywhere,** production included: the trial document is read beside the projection and its grants are added in every environment. `local_store` stays refused in production; a projection that names `first_month_trial` as its provider grants nothing.
- **How it combines.** Purchase OR trial (union of grants). When the trial ends, purchases still count.
- **What the app is told.** `trial: { active, endsAt, daysLeft }` or `null`, on the feature list, only under `enforce` and only for a build that sends `X-MaybeSitter-Client-Features: trial` — every installed build parses that body strictly and would reject an unknown key. `daysLeft` is counted on the server. «الميزات» shows one line at the top while it runs; add-ons read as on, and the purchase offers stay below.

## Not done yet

- Terms of Use and Privacy Policy links next to the offers, which the App Store requires for auto-renewable subscriptions (guideline 3.1.2), before any real store.
- RevenueCat webhook follow-ups, before mounting it: events can arrive out of order, so an older event must not overwrite a newer state (compare `event_timestamp_ms` per entitlement); and an event with no `expiration_at_ms` (lifetime or non-renewing) projects `expiresAt: null`, which the gate must read deliberately rather than by accident.
- Linking to the real stores, which waits for the store accounts: the App Store Connect and Play Console products (same ids and prices as the table above), the RevenueCat project and its SDK in the app (a third adapter behind the same port, `grantsVia: 'store_webhook'`), the webhook route mounting `applyRevenueCatWebhook` behind a constant-time check of the shared authorization value, the app identifying the RevenueCat customer by the Firebase uid, and removing `expo-iap` from the Android autolinking exclude when Play billing is wired. `scripts/dev-grant-features.mjs` still grants on the local emulator.
- Showing `user_monthly` as its own scan status. M5a reports a spent month as the existing daily-limit state (checked once a day, before any Gmail call), and a switched-off add-on as `monitoring_off`.
- The Gemini triage scorer runs only while budgets are enforced; with the gate off or in shadow, the mail is read fully.

## Review

An independent review on 2026-11-10 found one P0 (three model paths outside the gate), five P1 and six P2 issues; all were fixed on the branch before merge (commits `4cc94528`, `f8556de5`).
