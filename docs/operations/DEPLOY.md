# Deploying the backend

Issue: UC-1.0d (#143). Bootstrap and identities come from UC-1.0a (#140).

> **Status (2026-11-08):** integration and deployment are separate. A push or
> merge to `main` runs CI only and deploys nothing. Production is an explicit
> manual dispatch of `deploy.yml` through the protected `production`
> environment. The legacy staging service is no longer deployed by any
> workflow, and the isolated staging project is not provisioned yet.

## Environments

| | Service | Firestore database | How it changes |
|---|---|---|---|
| Production | `maybesitter-api` (`maybesitter-app`) | `(default)` | manual dispatch of `deploy.yml`; GitHub environment `production` requires the owner's approval and accepts `main` only |
| Legacy staging | `maybesitter-api-staging` (`maybesitter-app`) | `staging` | **not deployed by any workflow** since 2026-11-08 |
| Isolated staging | `maybesitter-api-staging` in its own project | `staging` | manual dispatch of `deploy-staging.yml`; **not provisioned** |

Production and legacy staging run in `europe-west1` in the same project and
share Firebase Auth, so **legacy staging is for test accounts only**.

### Integration is not deployment (2026-11-08)

What runs after a push or merge to `main`: `ci.yml` only. It has
`contents: read`, no `id-token`, no secrets, no environment and no deploy
command. `dependency-review.yml` runs on pull requests only.

Every workflow that can mint a cloud credential or deploys (`deploy.yml`,
`deploy-staging.yml`, `infra-staging.yml`) has `workflow_dispatch` as its only
trigger. `tests/infra/deploymentIsolation.test.ts` enforces this for every file
in `.github/workflows/`, including future ones:
- no push, pull-request, schedule, `workflow_run`, `workflow_call` or
  `repository_dispatch` trigger on a credential-bearing workflow;
- no `pull_request_target` anywhere;
- no reusable-workflow calls;
- only `deploy.yml` may name the production deployer.

Mutations that turn it red: restoring the old `deploy.yml`, adding `id-token`
to `ci.yml`, adding a deploying workflow on push, pointing a staging workflow
at the production deployer, adding `workflow_run`, and an inline `on: [push]`
with `id-token`.

Further layers, none of them relied on alone:
- the GitHub `production` and `staging` environments require the owner's
  approval and accept `main` only;
- the production Workload Identity provider accepts only
  `refs/heads/main` of this repository.

**Residual risk (owner action, production IAM):**
- The production Workload Identity provider does not check the GitHub
  environment. Any workflow file *on `main`* that requests `id-token: write`
  could obtain the production deployer. The workflow test above blocks that
  in review and CI. The IAM-level fix is to add
  `assertion.environment=='production'` to the provider condition.
- The deployer itself still holds project-level `run.admin`,
  `datastore.indexAdmin` and `firebaserules.admin`.

### Isolated staging (Phase 5.8, Option A)

- `infra/staging-project/bootstrap.sh` creates it. It prints its plan unless
  given `--apply`, links billing only with `--billing-account`, and refuses
  `maybesitter-app`. `verify-isolation.sh` checks the CAN/CANNOT IAM matrix
  read-only. Runbook and cost estimate: `infra/staging-project/README.md`.
- `.github/workflows/deploy-staging.yml` (app) and `infra-staging.yml`
  (indexes and rules) are manual-only, bound to the `staging` environment,
  read every GCP value from `STAGING_*` environment variables, and fail closed
  on production's project id or number before authenticating.
- **Not provisioned.** The owner declined billing for a new project on
  2026-11-07, so none of this has run against real cloud resources.

## M5a durable activation and kill procedure

M5a is production-pinned-off. In local/test/staging, do not enable either
durable control until the M5a revision has served **100 %** of traffic for at
least **10 minutes**. This drains every pre-M5a writer before selection and
Google certificates can be trusted.

### Prerequisites on each service (#810)

Production needs all of these before M5a is enabled there; staging has them
since 2026-10-24. `infra/scheduler.sh --check <staging|production>` reports
each one missing.

1. **`MAYBESITTER_DEPLOYER_SA_EMAIL=maybesitter-deployer@<project>.iam.gserviceaccount.com`**
   on the service. `/api/internal/m5a-controls` accepts that caller and no
   other; without the variable, init, enable **and kill** answer 503
   `not_configured`. `infra/cloudrun/flags.sh` sets it on both services, so
   any deploy from this revision on carries it. A service last deployed before
   then needs a redeploy. The check prints
   `FAIL <service> MAYBESITTER_DEPLOYER_SA_EMAIL is missing`.
2. **`MAYBESITTER_INTERNAL_AUDIENCE`** (the service URL), which
   `infra/scheduler.sh` sets. The route checks the token's audience against
   it, just as the scheduled jobs do.
3. **The Cloud Scheduler job `intelligence-gmail-sweep-<staging|prod>`**,
   which `infra/scheduler.sh` creates. It continues Gmail scans page by page.
   Without it, a manual M5a scan lists its first page and never advances (its
   count stays at 0). Staging lacked it until it was created on 2026-10-24. Applying
   `infra/scheduler.sh` is idempotent, but it creates recurring-cost jobs, so
   it needs the owner's approval (see [Scheduled work](#scheduled-work)).

### Running the control scripts as the deployer

Only GitHub's Workload Identity Federation can impersonate
`maybesitter-deployer` by default, so an operator who runs the scripts by hand
needs a **temporary** grant, removed as soon as the step is done:

```bash
DEPLOYER=maybesitter-deployer@maybesitter-app.iam.gserviceaccount.com
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER" \
  --project=maybesitter-app \
  --member="user:<operator e-mail>" --role=roles/iam.serviceAccountTokenCreator

export MAYBESITTER_INTERNAL_AUDIENCE="$(gcloud run services describe <service> \
  --region=europe-west1 --project=maybesitter-app --format='value(status.url)')"
# --include-email: the route needs the token's email and email_verified
# claims, and an impersonated token has neither without it.
export M5A_CONTROLS_ID_TOKEN="$(gcloud auth print-identity-token \
  --impersonate-service-account="$DEPLOYER" \
  --audiences="$MAYBESITTER_INTERNAL_AUDIENCE" --include-email)"
# … run the script(s) below. The token lasts about an hour …

gcloud iam service-accounts remove-iam-policy-binding "$DEPLOYER" \
  --project=maybesitter-app \
  --member="user:<operator e-mail>" --role=roles/iam.serviceAccountTokenCreator
unset M5A_CONTROLS_ID_TOKEN
```

Removing the binding stops new tokens, not the ones already minted: the ID
token (and the deployer access token gcloud cached while impersonating) stays
valid until it expires, about an hour. Don't paste it anywhere or keep it in a
file.

Never leave the binding in place: whoever holds it can deploy both services.
For an incident kill, grant it, run the kill, and remove it in the same
session.

### Activation

With `MAYBESITTER_INTERNAL_AUDIENCE` and the deployer token from the previous
section in the environment, on first deployment run
`node --loader ./scripts/ts-resolver.mjs scripts/m5a-controls-init.ts`; this is
create-only and provisions both controls disabled at epoch zero. After the
traffic precondition, enable one capability with
`scripts/m5a-enable.ts calendar <expectedEpoch>` or
`scripts/m5a-enable.ts email <expectedEpoch>`.

For an incident, first run `scripts/m5a-kill.ts <calendar|email>`. The internal
endpoint atomically disables that control, advances its epoch, and appends the
new epoch to `system/m5aControlsLog`; only then change the revision flag. This
order fences work admitted before the flag revision.

If `system/m5aControls` is missing or corrupt, stop both Gmail jobs, drain the
M5a revision, and wait past every lease (at least 120 seconds). Read the highest
epoch per capability from `system/m5aControlsLog`, recover a document whose
epochs are strictly greater and whose two controls are disabled, then repeat
the 10-minute activation precondition and explicit enable steps. Never reuse
an epoch and never give the deployer direct Firestore access.

## How a deploy works

1. GitHub Actions authenticates through Workload Identity Federation. There is
   no service-account key anywhere: the pool is pinned to this repository on
   `refs/heads/main`.
2. **Staging** (`deploy-staging.yml`, isolated project) builds the image from the repository `Dockerfile` and pushes it
   to Artifact Registry as `…/maybesitter/api:<sha>`.
3. It deploys **without traffic**, behind the revision tag `sha-<short>`.
4. The tagged revision is probed: `/api/health/ready` must return `ready:true`,
   and `/api/health` must report the same commit that was built.
5. Only then does traffic move to the new revision.
6. Firestore rules and indexes are deployed from `firestore.rules` and
   `firestore.indexes.json`.

**Production never builds.** A rebuild from the same commit is not guaranteed
to reproduce the same image digest — Docker layer timestamps and base-image
resolution are not pinned bit-for-bit — so "rebuild on promote" could silently
deploy bytes staging never ran or smoke-tested. Instead, a production run:

- resolves the digest of `…/maybesitter/api:<sha>` — the tag the staging
  deploy of this exact commit already pushed — and fails with a clear message
  if no such tag exists ("deploy staging for this commit first");
- checks that staging's service is **currently serving** that digest at 100%
  traffic (not merely that the tag was pushed once — a staging deploy can push
  an image and then fail its own smoke test, or be superseded by a later push
  before the production run starts) and fails the same way if it is not;
- deploys that exact, already-tested digest, unchanged.

So a production dispatch always deploys the bytes staging is currently
running for that commit — never a fresh build, and never an untested digest.

**Promotion gap (since 2026-11-08).** The checks above read the *legacy*
staging service and the `maybesitter-app` registry, and nothing deploys legacy
staging any more. So a production dispatch of any commit newer than the one
legacy staging serves (`sha-b8f2c61`) stops at "deploy staging for this commit
first". That is deliberate: production cannot receive an image that no staging
ran. Re-pointing promotion at the isolated staging project's registry (a
cross-project read grant or a copy step) is a separate owner decision.

## Rollback

```bash
gcloud run revisions list --service maybesitter-api --region europe-west1
gcloud run services update-traffic maybesitter-api \
  --region europe-west1 --to-revisions=<revision>=100
```

Traffic moves immediately; no rebuild is involved.

A rollback needs the old digest to still exist. `infra/artifact-cleanup.json`
deletes versions older than 30 days outside the newest 10, so every production
run first tags the digest it promotes `prod-<sha>`, and the policy's Keep rule
spares `prod-*`. The policy file only takes effect when applied:

```bash
gcloud artifacts repositories set-cleanup-policies maybesitter \
  --location europe-west1 --project maybesitter-app \
  --policy infra/artifact-cleanup.json --no-dry-run
```

## Service settings

They live in `infra/cloudrun/flags.sh` so the workflow and a manual deploy
cannot drift. A manual deploy captures the flags first, exactly as the
workflow does:

```bash
FLAGS="$(bash infra/cloudrun/flags.sh staging)"   # stops here if flags.sh refuses
read -ra FLAG_WORDS <<<"${FLAGS}"
gcloud run deploy maybesitter-api-staging --image <digest> --no-traffic --tag sha-<7> "${FLAG_WORDS[@]}"
```

Never write `gcloud run deploy … $(bash infra/cloudrun/flags.sh staging)`.
Even under `set -e`, a failing `$(…)` inside another command's arguments is
ignored. When `flags.sh` refuses (for example over a malformed
`pepper-rotation.env`), `gcloud` deploys with no flags at all, and the new
revision silently inherits the old env and secrets.

The settings:

- `--service-account=maybesitter-run@…`, `--allow-unauthenticated` — the app
  authenticates every request itself (UC-1.0e #144), so Cloud Run's IAM check
  would only duplicate it.
- `--port=8080 --cpu=1 --memory=1Gi --execution-environment=gen2 --cpu-boost
  --timeout=60`
- `--concurrency=40 --min-instances=0 --max-instances=3` (staging: 2). Min 0
  keeps the bill near zero; max doubles as a cost circuit-breaker.
- `--startup-probe=httpGet.path=/api/health/ready,periodSeconds=5,failureThreshold=6`
- Secrets only through `--set-secrets`, never plain env.
- **One product (owner decision, 2026-09-29).** Production gets the same
  features as staging: the hosted model, memory, football fixtures and
  calendar links. What still differs is deliberate: the Firestore database,
  `--max-instances`, the global model cap and `MAYBESITTER_SITE_ORIGINS`.
- The hosted model (`MAYBESITTER_LLM_PROVIDER=gemini`) and the memory module
  (`MAYBESITTER_FEATURE_MEMORY=true`) are on in both environments (production:
  the owner approved the spend on 2026-09-29). Both kill switches,
  `MAYBESITTER_AI_DISABLED` and `MAYBESITTER_KILL_SWITCH_MEMORY`, are set to
  `false` rather than left unset, so turning either off in an incident is a
  one-value change on the service. Production's global cap,
  `MAYBESITTER_LLM_GLOBAL_DAILY_CALL_CAP`, is 2000 calls/day (staging 3000;
  the owner raised it from 500 on 2026-12-10).
  Worst case at that cap is about $16–32/day (~$480–960/month): 20,000-character
  inputs, 2,048-token outputs and one billed retry per call. The two
  prerequisites the spend decision named are in the repository: a
  production-scoped alert, "Production model calls above 1600/day" (80% of the
  cap, counted from production's own `llm_call` log lines; the "Vertex AI
  requests above 1500/day" alert counts the whole project, which staging alone
  can exceed), which an operator creates with `ai-cost-alerts.sh apply`; and
  `MAYBESITTER_LLM_UID_SALT`, mounted from Secret Manager on both services, so
  model logs carry a salted hash of each uid. About 33 heavy users exhaust
  2000/day, after which everyone falls back to the rule-based path until UTC
  midnight.
- `MAYBESITTER_KMS_KEY_NAME` (the `user-secrets` key) on both services. It
  seals Google refresh tokens and ICS feed URLs; without it Google connect
  answers `not_configured`. It used to be set on staging by hand only.
- `ICS_FEEDS_ENABLED` (calendar links, UC-3.4 #188): `true` on both services
  (production by the owner decision of 2026-09-29), written explicitly so an
  operator turns it off with one value. It gates
  `/api/mobile/calendar/ics/**` and the `ics-feed-refresh` job; unset, every
  call answers 404 `feature_disabled` and the app has nothing to offer
  (owner's phone, 2026-09-29). Feed URLs are sealed with
  `MAYBESITTER_KMS_KEY_NAME`, so no other variable is needed.
- `MAYBESITTER_SITE_ORIGINS` on production only: `https://maybesitter.com`,
  `https://maybesitter-app.web.app`, `https://maybesitter-app.firebaseapp.com`,
  the exact origins the early-access form may post from. `www` redirects to
  the apex at Hosting, so it is not listed.
- `MAYBESITTER_DEPLOYER_SA_EMAIL` (`maybesitter-deployer@<project>…`) on both
  services: the only caller `/api/internal/m5a-controls` accepts (#810). See
  [M5a](#m5a-durable-activation-and-kill-procedure).
- The env list is passed as `--update-env-vars=^;^A=1;B=2;…` (gcloud's custom
  delimiter, `gcloud topic escaping`), because `MAYBESITTER_SITE_ORIGINS` is
  itself comma-separated. Add a variable with `;`, never `,`.

## Adding a secret

```bash
gcloud secrets create <name> --replication-policy=user-managed --locations=europe-west1
printf '%s' "<value>" | gcloud secrets versions add <name> --data-file=-
gcloud secrets add-iam-policy-binding <name> \
  --member=serviceAccount:maybesitter-run@maybesitter-app.iam.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor
```

Then add it to `infra/cloudrun/flags.sh` as `--set-secrets NAME=<name>:latest`.
Grant the accessor role on that one secret, never project-wide.

Both services mount the same four secrets (the runtime SA has
`secretAccessor` on each, checked 2026-09-29), plus the pepper's previous
version while a rotation is active:

| Env var | Secret | Used by |
| --- | --- | --- |
| `MAYBESITTER_DELETION_RECEIPT_PEPPER` | `maybesitter-deletion-receipt-pepper` | deletion receipts and the deletion tombstone (#794) |
| `MAYBESITTER_DELETION_RECEIPT_PEPPER_PREVIOUS` | `maybesitter-deletion-receipt-pepper` (the old version) | mounted only while a rotation is active (#798) |
| `MAYBESITTER_LLM_UID_SALT` | `maybesitter-llm-uid-salt` | the uid hash in model log lines (`lib/llm/llmLog.ts`) |
| `FOOTBALL_DATA_API_KEY` | `maybesitter-football-data-api-key` | football fixtures (football-data.org) |
| `MAYBESITTER_POSTPONE_SLOT_HMAC_KEY` | `maybesitter-postpone-slot-hmac-key` | signs short-lived postpone offers |

The pepper's versions, the `PREVIOUS` mapping and the plain env value
`MAYBESITTER_DELETION_RECEIPT_PEPPER_WRITE` come from
`infra/cloudrun/pepper-rotation.env`. Every deploy therefore carries the
rotation state that is committed. Rotate only by `GCP_BOOTSTRAP.md`,
"Rotating the deletion-receipt pepper".

The football credential was first synced on staging (2026-09-28); production
mounts it by the owner decision of 2026-09-29. `--set-secrets` replaces the
service's whole secret set, so a secret added by hand and not listed in
`flags.sh` is removed by the next deploy.

## Scheduled work

There is no worker process beside the server. Cloud Run throttles CPU on idle
instances and scales to zero, so an in-process `setInterval` would not run
reliably, and a worker process beside the server would have to be kept alive
and paid for. Cloud Scheduler calls the service instead, and each call carries
an OIDC token the route verifies (`lib/auth/schedulerOidc`): Google's
signature, `aud` pinned to the service's own URL, and the caller's email.

| Job | Schedule | Endpoint |
|---|---|---|
| `jobs-tick-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/run` |
| `daily-plan-tick-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/daily-plan` |
| `hard-reminders-tick-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/hard-reminders` |
| `watcher-sweep-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/watchers` |
| `replan-tick-{staging,prod}` | `*/5 * * * *` UTC | `/api/internal/jobs/replan` |
| `ics-feed-refresh-{staging,prod}` | `*/30 * * * *` UTC | `/api/internal/calendar/ics/refresh` |
| `football-sync-daily-{staging,prod}` | `0 1 * * *` Asia/Jerusalem | `/api/internal/jobs/football-sync` |
| `maintenance-daily-{staging,prod}` | `17 3 * * *` Asia/Jerusalem | `/api/internal/jobs/maintenance` |
| `intelligence-gmail-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/intelligence-gmail` |
| `intelligence-gmail-sweep-{staging,prod}` | `* * * * *` UTC | `/api/internal/jobs/intelligence-gmail-sweep` |

`infra/scheduler.sh <staging|production>` creates all ten jobs idempotently, and
sets the two variables the routes need:

| Variable | Value | Why it is set there and not in `flags.sh` |
|---|---|---|
| `MAYBESITTER_SCHEDULER_SA_EMAIL` | `maybesitter-scheduler@<project>.iam.gserviceaccount.com` | the only caller these routes accept |
| `MAYBESITTER_INTERNAL_AUDIENCE` | the service's own URL | Cloud Run only assigns the URL at the first deploy, so it cannot be a static flag — and the URL embeds the project number, which is not committed |

Every job has a 60-second attempt deadline. The frequent sweeps have zero
immediate retries because the next scheduled sweep is the retry and overlapping
retries can skip that next cadence. The two daily jobs retry up to three times
inside 15 minutes, with 30–300 second backoff, because otherwise one transient
5xx would defer the work for a full day.

The M5a controls route takes a third, `MAYBESITTER_DEPLOYER_SA_EMAIL`, which
is static and therefore set by `infra/cloudrun/flags.sh` (see
[M5a](#m5a-durable-activation-and-kill-procedure)). `tests/infra/internalRouteEnv.test.ts`
fails when an internal route reads a variable that neither script sets.

Before applying anything, the read-only check verifies the Cloud Run identity
variables (including `MAYBESITTER_DEPLOYER_SA_EMAIL`) plus every job's enabled state, schedule, target, method, OIDC caller,
audience, deadline and retry policy:

```bash
infra/scheduler.sh --check staging
infra/scheduler.sh --check production
```

The checks never update a service or create/update a job. Applying a Scheduler
manifest creates recurring-cost jobs and invokes Cloud Run, so do not run the
non-`--check` form without the owner's financial approval.

**The order is: deploy the service, then run `infra/scheduler.sh`.** Until
that has run, the routes answer `503` and nothing is executed: they fail
closed, so skipping this step stops scheduled work rather than leaving it
open. Reading a failed `gcloud scheduler jobs run`: `503` means the
revision serving traffic predates those variables. `401` means the call was
refused — deliberately the same answer whatever the reason, so the response
never tells a prober which check it failed. The reason is in the service's
logs as `[internal/jobs] refused: <reason>` (`missing_token`,
`invalid_token`, `wrong_audience` or `wrong_caller`).

One minute is Cloud Scheduler's floor. It is worth being precise about what
that replaces: the `Scheduler` class that polled every 30 seconds was only
ever constructed from tests, and `/api/reminders/run` returns a snapshot
without advancing any reminder. This closes a gap rather than replacing a
mechanism that was running in production.

## Firestore TTL

The retention manifest is `infra/firestore-ttl.sh`. Verify each database
without changing it:

```bash
infra/firestore-ttl.sh --project maybesitter-app --database staging --check
infra/firestore-ttl.sh --project maybesitter-app --database '(default)' --check
```

The apply form enables every missing policy. Firestore bills TTL-driven deletes,
and enabling a policy can make already-expired documents eligible for bulk
deletion, so a failed check is a financial gate rather than permission to apply.

## Monitoring preparation

`bash infra/cloudrun/ai-cost-alerts.sh print` emits the notification-channel,
Cloud Run 5xx-ratio, max-instance saturation, Vertex usage, global-refusal,
production model calls (above 1600/day on `maybesitter-api`), budget-threshold
and TTL commands without changing cloud state. The generated
policies are regression-tested by `tests/infra/aiCostAlerts.test.ts`. The
`apply` form creates two user-defined log metrics and related monitoring resources;
run it only after approving the possible Observability charges and supplying an
owner-controlled notification email.
