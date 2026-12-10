/**
 * The first deploy of each Cloud Run service can succeed (UC-1.0d #143).
 *
 * Three things would have failed the very first staging deploy, and none of
 * them could be seen until it ran against real GCP:
 *
 *   - `--no-traffic` is rejected when Cloud Run is creating a service;
 *   - the smoke test read its URL from `status.traffic[0].url`, which is empty
 *     when no revision carries a tag, so it probed a URL with no host;
 *   - flags.sh deploys `--allow-unauthenticated`, which needs
 *     `run.services.setIamPolicy`, and the deployer only had `run.developer`.
 *
 * These are static checks, the only kind possible without a project. They pin
 * the fixes so a later edit cannot quietly reintroduce any of the three.
 */
import { shareIntakeEnabled } from '../../lib/services/share/shareFlags.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleEarlyAccessEvent } from '../../lib/earlyAccess/service.ts';
import { icsFeedsEnabled } from '../../lib/calendar/icsFeeds.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file: string) => readFileSync(join(repoRoot, file), 'utf8');
const workflow = read('.github/workflows/deploy.yml');

test('--no-traffic is only used once the service already exists', () => {
  const guarded = /if gcloud run services describe "\$\{SERVICE\}"[^\n]*\n\s*TRAFFIC_FLAGS=\(--no-traffic --tag /;
  assert.match(workflow, guarded, 'the --no-traffic/--tag flags are not behind an "exists" check');
  const unguarded = workflow.split('\n').filter((line) => /^\s*--no-traffic\b/.test(line));
  assert.deepEqual(unguarded, [], 'a bare --no-traffic line would fail the first deploy');
});

test('the smoke test falls back to the service URL, not a traffic entry that may be empty', () => {
  assert.doesNotMatch(workflow, /status\.traffic\[0\]\.url/);
  assert.match(workflow, /jq -r '\.status\.url \/\/ empty'/);
  assert.match(workflow, /PROBE="\$\{TAG_URL:-\$URL\}"/);
  assert.match(workflow, /\[ -n "\$\{PROBE\}" \] \|\| \{/, 'an unresolved URL must fail loudly, not probe "/api/health"');
});

test('the tagged revision URL is found with jq, not a gcloud filter() projection', () => {
  // `--format="value(status.traffic.filter(tag=...).url)"` is not valid gcloud
  // syntax: "Transform function expected". It failed the first real deploy.
  assert.doesNotMatch(workflow, /traffic\.filter\(/);
  assert.match(workflow, /select\(\.tag == \$tag\)/);
});

test('deploying does not erase the environment scheduler.sh set on the service', () => {
  // infra/scheduler.sh sets MAYBESITTER_SCHEDULER_SA_EMAIL and
  // MAYBESITTER_INTERNAL_AUDIENCE, which cannot be static flags: the audience
  // is the service's own URL. --set-env-vars replaces the whole set, so a
  // deploy would erase them and the internal job routes would answer 503.
  const flags = read('infra/cloudrun/flags.sh');
  assert.match(flags, /--update-env-vars=/);
  assert.doesNotMatch(flags, /--set-env-vars=/);
});

test('a public service is deployed by an identity that may make it public', () => {
  const flags = read('infra/cloudrun/flags.sh');
  const bootstrap = read('infra/bootstrap.sh');
  if (flags.includes('--allow-unauthenticated')) {
    assert.match(bootstrap, /add_role "\$\{DEPLOYER_SA\}" roles\/run\.admin/, 'the deployer cannot set the allUsers invoker binding');
  }
  assert.doesNotMatch(bootstrap, /add_role "\$\{DEPLOYER_SA\}" roles\/run\.developer/);
});

test('a merge to main no longer deploys with the production deployer identity', () => {
  // UC-1.0d (#143) added a push-to-main staging deploy, but it authenticated
  // as the same deployer production uses, which can change production
  // (Phase 5.7/5.8). It was removed on purpose; the isolated staging project
  // deploys from deploy-staging.yml with its own identity.
  assert.doesNotMatch(workflow, /^\s*push:/m, 'deploy.yml deploys on a push again');
  assert.match(read('.github/workflows/deploy-staging.yml'), /service_account: \$\{\{ vars\.STAGING_DEPLOYER_SA \}\}/);
});

test('the deploy target is fixed, and an unknown one is refused rather than sent to production', () => {
  // The old selection was
  //   SERVICE="maybesitter-api"; [ "${{ inputs.target }}" = "staging" ] && SERVICE=…
  // which reached production whenever the target was not exactly "staging" —
  // an empty string included. deploy.yml is production-only now, so the
  // target is a constant; every step still chooses by an explicit case that
  // refuses anything else, staging included.
  assert.match(workflow, /^      TARGET: production$/m, 'the target is not fixed to production');
  assert.doesNotMatch(workflow, /^\s*staging\) /m, 'deploy.yml can still select a staging service or database');
  assert.match(workflow, /case "\$\{TARGET\}" in/, 'the service is not chosen by an explicit case');
  assert.match(workflow, /\*\) echo "refusing to deploy: unknown target/, 'an unknown target is not refused');

  // Nothing below the job header may read the raw input again: that is the
  // value that is empty on a push.
  const steps = workflow.slice(workflow.indexOf('    steps:'));
  assert.doesNotMatch(steps, /inputs\.target/, 'a step still reads inputs.target instead of TARGET');
});

test('the hosted model is on in both environments, pinned to the EU, with a tighter global cap in production', () => {
  // Owner spend decision (closure/prod-ai-on): production calls the paid model
  // too. What keeps it bounded is the global cap, set lower than staging's so
  // the ceiling is a known, small daily amount, and the kill switch being
  // present and false rather than absent.
  const staging = execFileSync('bash', [join(repoRoot, 'infra/cloudrun/flags.sh'), 'staging'], { encoding: 'utf8' });
  const production = execFileSync('bash', [join(repoRoot, 'infra/cloudrun/flags.sh'), 'production'], { encoding: 'utf8' });

  assert.match(staging, /MAYBESITTER_LLM_PROVIDER=gemini/);
  assert.match(production, /MAYBESITTER_LLM_PROVIDER=gemini/);
  assert.match(production, /MAYBESITTER_AI_DISABLED=false/, 'the kill switch must be present, and off');
  assert.match(production, /MAYBESITTER_LLM_GLOBAL_DAILY_CALL_CAP=2000(?:;|\s)/, 'production global cap is not 2000/day');
  assert.match(staging, /MAYBESITTER_LLM_GLOBAL_DAILY_CALL_CAP=3000(?:;|\s)/);

  // The EU, never `global`: capture text is processed where the consent
  // screen says it is.
  for (const [name, flags] of [['staging', staging], ['production', production]] as const) {
    assert.match(flags, /MAYBESITTER_VERTEX_LOCATION=eu(?:;|\s)/, `${name} has no EU location pinned`);
    // The model answers only on `eu`: the two values move together.
    assert.match(flags, /MAYBESITTER_LLM_MODEL=gemini-3\.5-flash-lite(?:;|\s)/);
    assert.doesNotMatch(flags, /MAYBESITTER_VERTEX_LOCATION=global/, `${name} routes anywhere with capacity`);
  }
});

test('the deployer may pass firebase-tools\' API-enabled check before deploying rules and indexes', () => {
  // ensureApiEnabled.check() does not catch a 403, so a missing
  // serviceusage.services.get/.use fails the whole Firestore step.
  const workflow = read('.github/workflows/deploy.yml');
  if (/firebase-tools[^\n]*deploy --only firestore/.test(workflow)) {
    assert.match(read('infra/bootstrap.sh'), /add_role "\$\{DEPLOYER_SA\}" roles\/serviceusage\.serviceUsageConsumer/);
  }
});

test('the memory module is on in both environments, with its kill switch present and off', () => {
  // UC-2.7a (#167). Staging since 2026-09-25; production with the model
  // (closure/prod-ai-on). The switch is set to `false` rather than left
  // unset, so turning memory off in an incident is a one-value change.
  const staging = execFileSync('bash', [join(repoRoot, 'infra/cloudrun/flags.sh'), 'staging'], { encoding: 'utf8' });
  const production = execFileSync('bash', [join(repoRoot, 'infra/cloudrun/flags.sh'), 'production'], { encoding: 'utf8' });

  for (const [name, flags] of [['staging', staging], ['production', production]] as const) {
    assert.match(flags, /MAYBESITTER_FEATURE_MEMORY=true/, `${name} does not enable memory`);
    assert.match(flags, /MAYBESITTER_KILL_SWITCH_MEMORY=false/, `${name} leaves no explicit kill switch for an incident`);
  }
});

test('capture kinds are staging-only and keep an explicit kill switch', () => {
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));

  assert.equal(staging.get('MAYBESITTER_FEATURE_CAPTURE_KINDS'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_CAPTURE_KINDS'), 'false');
  assert.equal(production.get('MAYBESITTER_FEATURE_CAPTURE_KINDS'), 'false');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_CAPTURE_KINDS'), 'false');
  assert.equal(staging.get('MAYBESITTER_FEATURE_FREE_SLOTS'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_FREE_SLOTS'), 'false');
  assert.equal(production.get('MAYBESITTER_FEATURE_FREE_SLOTS'), 'false');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_FREE_SLOTS'), 'false');
});

test('M4b capabilities are staging-only and keep explicit kill switches', () => {
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));
  for (const name of ['EXTERNAL_CLASH_HOLD', 'EVENING_IMPACT', 'SMART_POSTPONE']) {
    assert.equal(staging.get(`MAYBESITTER_FEATURE_${name}`), 'true', `${name} is not enabled in staging`);
    assert.equal(staging.get(`MAYBESITTER_KILL_SWITCH_${name}`), 'false', `${name} staging kill switch is not explicit`);
    assert.equal(production.get(`MAYBESITTER_FEATURE_${name}`), 'false', `${name} escaped the production release lock`);
    assert.equal(production.get(`MAYBESITTER_KILL_SWITCH_${name}`), 'false', `${name} production kill switch is not explicit`);
  }
});

test('M5a capabilities are staging-only and keep explicit kill switches', () => {
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));
  for (const name of ['CALENDAR_CHOICE', 'EMAIL_SOURCES']) {
    assert.equal(staging.get(`MAYBESITTER_FEATURE_${name}`), 'true', `${name} is not enabled in staging`);
    assert.equal(staging.get(`MAYBESITTER_KILL_SWITCH_${name}`), 'false', `${name} staging kill switch is not explicit`);
    assert.equal(production.get(`MAYBESITTER_FEATURE_${name}`), 'false', `${name} escaped the production release lock`);
    assert.equal(production.get(`MAYBESITTER_KILL_SWITCH_${name}`), 'false', `${name} production kill switch is not explicit`);
  }
});

test('M6a search history is staging-only and keeps an explicit kill switch', () => {
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));
  assert.equal(staging.get('MAYBESITTER_FEATURE_SEARCH_HISTORY'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_SEARCH_HISTORY'), 'false');
  assert.equal(production.get('MAYBESITTER_FEATURE_SEARCH_HISTORY'), 'false');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_SEARCH_HISTORY'), 'false');
});

test('M6a-2 memory translation is staging-only and keeps an explicit kill switch', () => {
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));
  assert.equal(staging.get('MAYBESITTER_FEATURE_MEMORY_TRANSLATION'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION'), 'false');
  assert.equal(production.get('MAYBESITTER_FEATURE_MEMORY_TRANSLATION'), 'false');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_MEMORY_TRANSLATION'), 'false');
});

test('goal plans are on in staging only, with the kill switch written out off (QA CXA12.2)', () => {
  // «الميزات» lists goal plans in staging, and every goal-plan route checks
  // the module gate; unset, staging showed the feature and answered 404.
  const staging = envVarsOf(flagsFor('staging'));
  const production = envVarsOf(flagsFor('production'));
  assert.equal(staging.get('MAYBESITTER_FEATURE_GOAL_PLAN'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_GOAL_PLAN'), 'false');
  assert.equal(production.get('MAYBESITTER_FEATURE_GOAL_PLAN'), 'false');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_GOAL_PLAN'), 'false');
});

/** `--set-secrets` as KEY → secret:version; gcloud splits it on `,`. */
function secretsOf(printed: string): Map<string, string> {
  const flag = printed.trim().split(/\s+/).filter((word) => word.startsWith('--set-secrets='));
  assert.equal(flag.length, 1, 'exactly one --set-secrets word (a second one would replace the first)');
  const secrets = new Map<string, string>();
  for (const pair of flag[0]!.slice('--set-secrets='.length).split(',')) {
    const at = pair.indexOf('=');
    assert.ok(at > 0, `"${pair}" is not a KEY=secret:version pair`);
    const key = pair.slice(0, at);
    assert.ok(!secrets.has(key), `${key} is mounted twice`);
    secrets.set(key, pair.slice(at + 1));
  }
  return secrets;
}

test('both services mount the same secrets, including the postpone-slot signing key', () => {
  // Owner decision 2026-09-29: production gets the same features as staging,
  // football fixtures included; and the uid salt the production model spend
  // decision required, so model log lines never carry an unsalted uid hash.
  const mounts: Array<[string, string]> = [
    ['MAYBESITTER_DELETION_RECEIPT_PEPPER', 'maybesitter-deletion-receipt-pepper:latest'],
    ['MAYBESITTER_LLM_UID_SALT', 'maybesitter-llm-uid-salt:latest'],
    ['FOOTBALL_DATA_API_KEY', 'maybesitter-football-data-api-key:latest'],
    ['MAYBESITTER_POSTPONE_SLOT_HMAC_KEY', 'maybesitter-postpone-slot-hmac-key:latest'],
  ];
  const expected = new Map(mounts);
  for (const target of ['staging', 'production'] as const) {
    const printed = flagsFor(target);
    assert.deepEqual(secretsOf(printed), expected, target);
    // A secret is never passed as a plain env value.
    const env = envVarsOf(printed);
    for (const [key] of mounts) assert.equal(env.has(key), false, `${target} passes ${key} as a plain env value`);
  }
  // The consumer reads exactly the name flags.sh mounts.
  assert.match(read('lib/llm/llmLog.ts'), /process\.env\.MAYBESITTER_LLM_UID_SALT/);
});

// ── The env list gcloud actually receives ───────────────────────────────

const flagsFor = (target: 'staging' | 'production') =>
  execFileSync('bash', [join(repoRoot, 'infra/cloudrun/flags.sh'), target], { encoding: 'utf8' });

/**
 * `--update-env-vars` parsed the way gcloud's ArgDict does (`gcloud topic
 * escaping`): an optional `^D^` prefix picks the pair delimiter, else `,`;
 * each pair splits on its first `=`. The workflow expands flags.sh unquoted,
 * so words are what bash would split on whitespace.
 */
function envVarsOf(printed: string): Map<string, string> {
  const words = printed.trim().split(/\s+/);
  const flag = words.filter((word) => word.startsWith('--update-env-vars='));
  assert.equal(flag.length, 1, 'exactly one --update-env-vars word (a second one would replace the first)');
  let value = flag[0]!.slice('--update-env-vars='.length);
  let delimiter = ',';
  const custom = /^\^([^^]+)\^/.exec(value);
  if (custom) {
    delimiter = custom[1]!;
    value = value.slice(custom[0].length);
  }
  const vars = new Map<string, string>();
  for (const pair of value.split(delimiter)) {
    const at = pair.indexOf('=');
    const key = at < 0 ? pair : pair.slice(0, at);
    // A comma-separated value split on the default delimiter shows up here as
    // a "key" like `https://maybesitter-app.web.app`, which gcloud rejects.
    assert.match(key, /^[A-Z_][A-Z0-9_]*$/, `"${pair}" is not a KEY=VALUE pair: the delimiter is splitting a value`);
    assert.ok(!vars.has(key), `${key} is set twice`);
    vars.set(key, pair.slice(at + 1));
  }
  return vars;
}

const PRODUCTION_SITE_ORIGINS = [
  'https://maybesitter.com',
  'https://maybesitter-app.web.app',
  'https://maybesitter-app.firebaseapp.com',
];
const KMS_KEY = 'projects/maybesitter-app/locations/europe-west1/keyRings/maybesitter/cryptoKeys/user-secrets';

test('production allows exactly the live site origins, the custom domain included, as one env value', () => {
  // Before this the value lived on the service only because someone set it by
  // hand, without maybesitter.com: sign-ups from the custom domain got a 403.
  const production = envVarsOf(flagsFor('production'));
  assert.deepEqual(production.get('MAYBESITTER_SITE_ORIGINS')?.split(','), PRODUCTION_SITE_ORIGINS);
  for (const origin of PRODUCTION_SITE_ORIGINS) {
    // The service compares the Origin header exactly: no path, no trailing slash.
    assert.equal(new URL(origin).origin, origin);
  }
  // No website posts to staging's sign-up.
  assert.equal(envVarsOf(flagsFor('staging')).has('MAYBESITTER_SITE_ORIGINS'), false);
});

test('each production site origin passes the sign-up\'s own origin check with the value flags.sh sets', async () => {
  const env = { K_SERVICE: 'maybesitter-api', MAYBESITTER_SITE_ORIGINS: envVarsOf(flagsFor('production')).get('MAYBESITTER_SITE_ORIGINS') } as unknown as NodeJS.ProcessEnv;
  const ping = (origin: string) => handleEarlyAccessEvent(
    new Request('https://maybesitter-api.example/api/early-access/events', { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } }),
    { env },
  );
  for (const origin of PRODUCTION_SITE_ORIGINS) assert.equal((await ping(origin)).status, 204, origin);
  assert.equal((await ping('https://www.maybesitter.com')).status, 403, 'www redirects at Hosting and is not listed');
});

test('calendar links (ICS feeds) are on for staging and production', () => {
  // Owner's Redmi, 2026-09-29: Settings → calendar links led to «Calendar
  // links are not available in this version.» because ICS_FEEDS_ENABLED was
  // set on neither service, so every route answered 404 `feature_disabled`.
  // The same day the owner decided production gets the same features as
  // staging, so both are on, each written out so an operator can turn it off.
  for (const target of ['staging', 'production'] as const) {
    const env = envVarsOf(flagsFor(target));
    assert.equal(env.get('ICS_FEEDS_ENABLED'), 'true', `${target} leaves calendar links off`);
    // Where it is on, the key that seals each feed URL is there too.
    assert.equal(env.get('MAYBESITTER_KMS_KEY_NAME'), KMS_KEY, target);
    // And the server reads it exactly the way flags.sh writes it.
    assert.equal(icsFeedsEnabled({ ICS_FEEDS_ENABLED: env.get('ICS_FEEDS_ENABLED') } as unknown as NodeJS.ProcessEnv), true, target);
  }
});

test('share intake is on for staging and production', () => {
  // Owner's Redmi, 2026-09-30: text shared from another app reached the phone,
  // and POST /api/mobile/capture/share answered 404 `feature_unavailable` in
  // 4 ms three times, because SHARE_INTAKE_ENABLED was set on neither service.
  for (const target of ['staging', 'production'] as const) {
    const env = envVarsOf(flagsFor(target));
    assert.equal(env.get('SHARE_INTAKE_ENABLED'), 'true', `${target} leaves share intake off`);
    assert.equal(shareIntakeEnabled({ SHARE_INTAKE_ENABLED: env.get('SHARE_INTAKE_ENABLED') } as unknown as NodeJS.ProcessEnv), true, target);
  }
});

test('both services are deployed with the KMS key that seals per-user secrets', () => {
  // Staging had it by hand and production not at all, so Google connect on
  // production answered `not_configured`. A deploy must carry it.
  for (const target of ['staging', 'production'] as const) {
    assert.equal(envVarsOf(flagsFor(target)).get('MAYBESITTER_KMS_KEY_NAME'), KMS_KEY, target);
  }
});

test('switching the env list to a custom delimiter dropped none of the existing settings', () => {
  const production = envVarsOf(flagsFor('production'));
  const staging = envVarsOf(flagsFor('staging'));
  for (const [key, value] of [
    ['MAYBESITTER_ENV', 'production'],
    ['MAYBESITTER_STORAGE_BACKEND', 'firestore'],
    ['MAYBESITTER_FIRESTORE_DATABASE_ID', '(default)'],
    ['GOOGLE_CLOUD_PROJECT', 'maybesitter-app'],
    ['MAYBESITTER_LLM_PROVIDER', 'gemini'],
    ['MAYBESITTER_AI_DISABLED', 'false'],
    ['MAYBESITTER_LLM_GLOBAL_DAILY_CALL_CAP', '2000'],
    ['MAYBESITTER_FEATURE_MEMORY', 'true'],
    ['MAYBESITTER_KILL_SWITCH_MEMORY', 'false'],
    ['MAYBESITTER_LLM_DAILY_CALL_CAP', '60'],
    ['MAYBESITTER_LLM_DAILY_TOKEN_CAP', '150000'],
    ['MAYBESITTER_LLM_MINUTE_CALL_CAP', '8'],
    ['ICS_FEEDS_ENABLED', 'true'],
    ['SHARE_INTAKE_ENABLED', 'true'],
    ['MAYBESITTER_FEATURE_PROACTIVE_LOOP', 'true'],
    ['MAYBESITTER_KILL_SWITCH_PROACTIVE_LOOP', 'false'],
    ['MAYBESITTER_DEPLOYER_SA_EMAIL', 'maybesitter-deployer@maybesitter-app.iam.gserviceaccount.com'],
  ] as const) {
    assert.equal(production.get(key), value, `production ${key}`);
  }
  assert.equal(staging.get('MAYBESITTER_FIRESTORE_DATABASE_ID'), 'staging');
  assert.equal(staging.get('MAYBESITTER_LLM_PROVIDER'), 'gemini');
  assert.equal(staging.get('MAYBESITTER_LLM_GLOBAL_DAILY_CALL_CAP'), '3000');
  assert.equal(staging.get('MAYBESITTER_FEATURE_PROACTIVE_LOOP'), 'true');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_PROACTIVE_LOOP'), 'false');
  // M5b-1: one flag and its kill switch, pinned off in production.
  assert.equal(production.get('MAYBESITTER_FEATURE_MEMORY_LEARNING'), 'false');
  assert.equal(staging.get('MAYBESITTER_FEATURE_MEMORY_LEARNING'), 'true');
  // #798: the pepper writer selector is always written out, `current` while no
  // rotation is active (tests/infra/pepperRotation798.test.ts covers the rest).
  assert.equal(production.get('MAYBESITTER_DELETION_RECEIPT_PEPPER_WRITE'), 'current');
  assert.equal(staging.get('MAYBESITTER_DELETION_RECEIPT_PEPPER_WRITE'), 'current');
  // Feature add-ons and email triage (2026-11-10): staging decides in shadow
  // and keeps triage off. Production reads the gate in shadow since the
  // owner's go on 2026-11-15, so a feature a person switched off stops there
  // too (wave A2, C12.2); entitlement and budget refusals stay log-only.
  assert.equal(production.get('MAYBESITTER_ADDON_GATE_MODE'), 'shadow');
  assert.equal(production.get('MAYBESITTER_EMAIL_TRIAGE_MODE'), 'off');
  assert.equal(staging.get('MAYBESITTER_ADDON_GATE_MODE'), 'shadow');
  assert.equal(staging.get('MAYBESITTER_EMAIL_TRIAGE_MODE'), 'off');
  assert.equal(production.get('MAYBESITTER_GMAIL_SENDER_FILTER'), 'off');
  assert.equal(staging.get('MAYBESITTER_GMAIL_SENDER_FILTER'), 'off');
  // Missed work's new plan (lane E4) follows free slots: on in staging, off in
  // production, where the code refuses it anyway.
  assert.equal(production.get('MAYBESITTER_FEATURE_MISSED_RESCHEDULE'), 'false');
  assert.equal(staging.get('MAYBESITTER_FEATURE_MISSED_RESCHEDULE'), 'true');
  // Capture's gentle follow-up (lane E3): on in staging, off in production,
  // where the code refuses it anyway; its kill switch is written out off.
  assert.equal(production.get('MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP'), 'false');
  assert.equal(staging.get('MAYBESITTER_FEATURE_CAPTURE_FOLLOW_UP'), 'true');
  assert.equal(production.get('MAYBESITTER_KILL_SWITCH_CAPTURE_FOLLOW_UP'), 'false');
  assert.equal(staging.get('MAYBESITTER_KILL_SWITCH_CAPTURE_FOLLOW_UP'), 'false');
  assert.equal(production.size, 60);
  assert.equal(staging.size, 59);
});

// ── Same-digest production promotion ────────────────────────────────────

const resolveStep = () => {
  const start = workflow.indexOf('Resolve the staging image');
  const end = workflow.indexOf('Smoke test the new revision');
  return workflow.slice(start, end);
};

const deployStep = () => {
  const start = workflow.indexOf('Deploy (behind a tag');
  const end = workflow.indexOf('Smoke test the new revision');
  return workflow.slice(start, end);
};

test('production does not rebuild the image', () => {
  // A rebuild from the same commit is not guaranteed byte-identical to what
  // staging already pushed and smoke-tested — Docker layer timestamps and
  // base-image resolution are not pinned bit-for-bit — so rebuilding on
  // promote can silently deploy bytes staging never ran.
  // deploy.yml is production-only, so it has no build step at all.
  assert.doesNotMatch(workflow, /docker build/, 'deploy.yml builds an image');
  assert.equal(workflow.indexOf('Build and push the image'), -1, 'deploy.yml has a build step again');

  assert.notEqual(workflow.indexOf('Resolve the staging image'), -1, 'there is no production digest-resolution step');
  assert.match(resolveStep(), /if:\s*env\.TARGET == 'production'/, 'the resolve step is not gated to production');
  assert.doesNotMatch(resolveStep(), /docker build/, 'production still builds its own image');
});

test('production resolves the digest of the commit tag staging pushed', () => {
  assert.match(
    resolveStep(),
    /IMAGE_URI="\$\{REGION\}-docker\.pkg\.dev\/\$\{PROJECT_ID\}\/\$\{REPOSITORY\}\/\$\{IMAGE\}:\$\{GITHUB_SHA\}"/,
    'production does not resolve the commit tag staging pushed',
  );
  assert.match(
    resolveStep(),
    /gcloud artifacts docker images describe "\$\{IMAGE_URI\}"/,
    'production does not look up the pushed image by its commit tag',
  );
});

test('production fails with a clear message when no staging image exists for this commit', () => {
  assert.match(resolveStep(), /Deploy staging for this commit first/i, 'a missing staging image does not tell the operator what to do');
  assert.match(resolveStep(), /exit 1/, 'a missing staging image does not fail the run');
});

test('production verifies staging is actually serving the digest it promotes, not merely that one was pushed', () => {
  // A tag can be pushed by a staging deploy that then failed its own smoke
  // test, or be superseded by a later push before this run started. Promotion
  // must check what staging is serving, not just what once reached the
  // registry.
  assert.match(resolveStep(), /maybesitter-api-staging/, 'production never looks at the staging service');
  assert.match(resolveStep(), /select\(\.percent == 100\)/, 'production does not find the revision actually serving traffic');
  assert.match(resolveStep(), /"\$\{STAGING_IMAGE\}"\s*!=\s*"\$\{IMAGE_DIGEST\}"/, 'production does not compare against the resolved digest');
});

test('the deploy step deploys the digest the resolve step found', () => {
  // It used to read `steps.build… || steps.resolve…`; `build` ran only for
  // staging, so on a production run this is the same value.
  assert.match(
    deployStep(),
    /--image "\$\{\{ steps\.resolve\.outputs\.image_digest \}\}"/,
    'the deploy step cannot get an image on a production run',
  );
});

// ── The production image survives registry cleanup ──────────────────────

test('the cleanup policy keeps every version tagged prod-*', () => {
  // The Delete rule removes anything older than 30 days outside the newest
  // 10, and staging pushes on every merge, so without this the digest
  // production runs becomes deletable within days of being promoted.
  const policy = JSON.parse(read('infra/artifact-cleanup.json')) as Array<{
    action: { type: string };
    condition?: { tagState?: string; tagPrefixes?: string[] };
  }>;
  const keepProd = policy.filter((rule) => rule.action.type === 'Keep'
    && rule.condition?.tagState === 'tagged'
    && (rule.condition.tagPrefixes ?? []).includes('prod-'));
  assert.equal(keepProd.length, 1, 'no Keep rule protects prod-* tags');
});

test('a production run tags the promoted digest prod-<sha> before any revision uses it or traffic moves', () => {
  const start = workflow.indexOf('Protect the production image from registry cleanup');
  assert.notEqual(start, -1, 'there is no step that tags the production image');
  const step = workflow.slice(start, workflow.indexOf('- name:', workflow.indexOf('\n', start)));
  assert.match(step, /if:\s*env\.TARGET == 'production'/, 'the prod- tag must only be written by a production run');
  assert.match(step, /IMAGE_DIGEST: \$\{\{ steps\.resolve\.outputs\.image_digest \}\}/, 'the tag must go on the digest staging is serving');
  assert.match(step, /TAG_URI="\$\{REGION\}-docker\.pkg\.dev\/\$\{PROJECT_ID\}\/\$\{REPOSITORY\}\/\$\{IMAGE\}:prod-\$\{GITHUB_SHA\}"/);
  assert.match(step, /gcloud artifacts docker tags add "\$\{IMAGE_DIGEST\}" "\$\{TAG_URI\}"/);
  // Order: resolve → tag → deploy → smoke → traffic.
  assert.ok(workflow.indexOf('Resolve the staging image') < start);
  assert.ok(start < workflow.indexOf('Deploy (behind a tag'));
  assert.ok(start < workflow.indexOf('Send traffic to the new revision'));
  // Tagging needs artifactregistry.tags.create/update, which the writer role
  // the deployer already has on the repository includes.
  assert.match(read('infra/bootstrap.sh'), /--member="serviceAccount:\$\{DEPLOYER_SA\}" --role=roles\/artifactregistry\.writer/);
});

test('re-running a production deploy for the same commit does not need tags.delete', () => {
  // `gcloud artifacts docker tags add` on an existing tag is delete + create
  // (docker_util.AddDockerTag), and roles/artifactregistry.writer has no
  // tags.delete. So the step looks first, and adds only when the tag is absent.
  const start = workflow.indexOf('Protect the production image from registry cleanup');
  const step = workflow.slice(start, workflow.indexOf('- name:', workflow.indexOf('\n', start)));
  const lookup = step.indexOf('gcloud artifacts docker images describe "${TAG_URI}"');
  const add = step.indexOf('gcloud artifacts docker tags add "${IMAGE_DIGEST}"');
  assert.notEqual(lookup, -1, 'the step does not look the tag up before adding it');
  assert.ok(lookup < add, 'the lookup must come before the add');
  assert.match(step, /WANT="\$\{IMAGE_DIGEST#\*@\}"/, 'the comparison must be against the bare sha256 digest');
  assert.match(step, /if \[ "\$\{CURRENT\}" = "\$\{WANT\}" \]; then\n\s*echo "[^"]*nothing to do"/, 'an identical tag must be a no-op');
  // A tag on another digest fails loudly; it is never silently moved.
  assert.match(step, /else\n\s*echo "::error::[^"]*Refusing to move a production tag[^"]*"\n\s*exit 1\n\s*fi\n\s*else\n\s*gcloud artifacts docker tags add/);
  assert.equal(step.split('gcloud artifacts docker tags add "').length - 1, 1, 'exactly one add, in the absent branch');
});

test('the tag step, run against a stand-in gcloud: adds when absent, no-op when same, fails when different', () => {
  const start = workflow.indexOf('Protect the production image from registry cleanup');
  const step = workflow.slice(start, workflow.indexOf('- name:', workflow.indexOf('\n', start)));
  const body = step.slice(step.indexOf('run: |\n') + 'run: |\n'.length);
  const script = body.split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');

  const digest = 'sha256:' + 'a'.repeat(64);
  const dir = mkdtempSync(join(tmpdir(), 'prod-tag-'));
  try {
    const log = join(dir, 'calls.log');
    // `describe` answers from $TAG_STATE: absent → exit 1, else prints that digest.
    writeFileSync(join(dir, 'gcloud'), [
      '#!/usr/bin/env bash',
      `echo "$*" >>"${log}"`,
      'if [ "$1 $2 $3 $4" = "artifacts docker images describe" ]; then',
      '  [ "${TAG_STATE}" = absent ] && { echo "NOT_FOUND" >&2; exit 1; }',
      '  echo "${TAG_STATE}"; exit 0',
      'fi',
      'exit 0',
    ].join('\n'));
    chmodSync(join(dir, 'gcloud'), 0o755);

    const run = (tagState: string) => {
      rmSync(log, { force: true });
      let status = 0;
      let output = '';
      try {
        output = execFileSync('bash', ['-e', '-c', script], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            TAG_STATE: tagState,
            REGION: 'europe-west1', PROJECT_ID: 'p', REPOSITORY: 'r', IMAGE: 'api', GITHUB_SHA: 'c0ffee',
            IMAGE_DIGEST: `europe-west1-docker.pkg.dev/p/r/api@${digest}`,
          } as unknown as NodeJS.ProcessEnv,
        });
      } catch (error) {
        status = (error as { status: number }).status;
        output = String((error as { stdout: string }).stdout);
      }
      let calls: string[] = [];
      try { calls = readFileSync(log, 'utf8').trim().split('\n'); } catch { /* no calls */ }
      return { status, output, adds: calls.filter((call) => call.startsWith('artifacts docker tags add')) };
    };

    const absent = run('absent');
    assert.equal(absent.status, 0);
    assert.deepEqual(absent.adds, [`artifacts docker tags add europe-west1-docker.pkg.dev/p/r/api@${digest} europe-west1-docker.pkg.dev/p/r/api:prod-c0ffee`]);

    const same = run(digest);
    assert.equal(same.status, 0, 'a re-run for the same digest must succeed');
    assert.deepEqual(same.adds, [], 'a re-run must not call tags add (it would need tags.delete)');

    const other = run('sha256:' + 'b'.repeat(64));
    assert.notEqual(other.status, 0, 'a tag on another digest must fail the run');
    assert.deepEqual(other.adds, [], 'a production tag is never silently moved');
    assert.match(other.output, /::error::.*Refusing to move a production tag/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the production deployer is trusted only from deploy.yml, in the production environment, by repository id', () => {
  // Security audit 2026-12-09: the condition was "this repository name, on
  // main", so any workflow job on main that asked for an id token became the
  // deployer without the protected environment's approval.
  const bootstrap = read('infra/bootstrap.sh');
  const condition = /WIF_CONDITION="([^"]+)"/.exec(bootstrap)?.[1] ?? '';
  assert.match(condition, /assertion\.repository_id=='\$\{GITHUB_REPOSITORY_ID\}'/);
  assert.match(condition, /assertion\.environment=='production'/);
  assert.match(condition, /assertion\.job_workflow_ref=='\$\{GITHUB_REPOSITORY\}\/\.github\/workflows\/deploy\.yml@refs\/heads\/main'/);
  assert.match(condition, /assertion\.ref=='refs\/heads\/main'/);
  assert.doesNotMatch(condition, /assertion\.repository=='/, 'a repository name alone can be taken over');
  // A rerun must converge an existing provider, not skip it.
  assert.match(bootstrap, /providers update-oidc github-actions[\s\S]*--attribute-condition="\$\{WIF_CONDITION\}"/);
  // And the one workflow the condition names really runs in that environment.
  assert.match(workflow, /^\s+environment: production$/m);
});
