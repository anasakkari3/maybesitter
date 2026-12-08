# MaybeSitter — repository rules

This is the canonical MaybeSitter monorepo. Read this before changing anything.

## 1. React Native under `mobile/**` is the only canonical product

`mobile/**` is the MaybeSitter product client: an Expo (React Native,
TypeScript) app. It is the only user-facing surface that counts as the product.
Product work happens there. Read `mobile/AGENTS.md` before touching it.

The previous Flutter client is retired. Nothing in this repository should
reference it as current; its final state is preserved on the tag
`archive/flutter-final`.

## 2. The design source of truth is the Stitch redesign, in the 2026-12 brand

Since the owner decision of 2026-10-02 the Stitch design is the layout and
component baseline for `mobile/**`:
`docs/design/stitch-2026-10-02/IMPLEMENTATION_SPEC.md` is binding for
structure. Since the owner approval of 2026-12 its colours, fonts and mark are
the new brand identity, recorded in `mobile/src/design/brand-2026-12.source.json`
(`mobile/src/design/stitch.source.json` keeps the Stitch palette as history). The coral/charcoal continuation it replaced is archived at
tag `archive/pre-stitch-design` (`mobile/src/design/coral.source.json`,
`docs/design/coral-continuation.md` are history). The Round-2 Claude Design export in
`design/R2App.dc.html` remains the structural reference for navigation
and motion (type now follows the brand identity). The earlier Round-1 export and teal Round-2 palette are
historical material, not the current product appearance.

## 3. No new product features in the legacy web UI

The Next.js web UI is a **frozen legacy surface**. It is retained for reference
and for the backend routes that share its App Router, but it is not the product.
Do not add features to it, do not extend it, and do not treat its behaviour as a
product requirement.

It is frozen, **not** deleted. Do not remove it in this pass.

## 4. Root Next.js/server code may be changed only for these reasons

Modify root/server code only when required by:

- mobile backend APIs (`/api/mobile/**`)
- persistence
- tests
- evaluation
- analytics
- pilot infrastructure

Any other change to root/server code is out of scope.

## 5. A web implementation never satisfies a mobile acceptance criterion

If an issue's acceptance criteria describe user-facing behaviour, that behaviour
must exist in the React Native client. Implementing it in the web UI does not
close the issue, does not count as evidence, and does not satisfy a gate.

## 6. Stage B engineering and release gates

Stage B engineering may proceed before market evidence only when all work is:

- behind default-off feature flags and kill switches;
- limited to local development and staging;
- excluded from production and general user exposure;
- proposal-only: model output cannot mutate canonical state;
- protected by explicit versioned consent;
- covered by account isolation, deletion, provenance, cost, and fallback tests;
- prevented from enabling recurring paid ingestion without separate approval.

Market Evidence Gate #61 remains mandatory before:

- enabling Stage B for real users;
- production deployment or production feature activation;
- recurring external-source ingestion;
- making product or effectiveness claims;
- closing module review gates as GO.

Engineering completion is not product evidence and does not satisfy #61.

**Owner exception (2026-10-01): the proactive loop is released.** The owner
decided to release the proactive decision loop (`lib/intelligence/**`:
proactive suggestions, outcome learning, opt-in Gmail monitoring; flag
`MAYBESITTER_FEATURE_PROACTIVE_LOOP`) to production for everyone, ahead of
#61. It keeps its kill switch (`MAYBESITTER_KILL_SWITCH_PROACTIVE_LOOP`), the
proposal-only principle, opt-in for Gmail monitoring, and the global and
per-user model caps. This exception covers that loop only; every other Stage B
module stays `RELEASE_LOCKED` under the rules above, and the loop's release is
not product evidence either. Record in
`docs/architecture/adr-stage-b-engineering-unlock.md`.

**Owner exception (2026-10-18): email self-reply commitments.** A commitment
the person agreed to in their own sent Gmail reply may be created without an
in-app confirmation only when every PLAN-M5a R3.1 bound holds: the message has
the SENT label and reply headers (`In-Reply-To` / `References`); the person's
own words are isolated by a recognised quote header or boundary (otherwise the
operation fails closed); the message is fresh; exactly one agreement and one
dated item are extracted from those words alone using the message's own time
anchor; condition 24 finds no clash; and only one idempotency key is spent per
message. Creation still uses the normal deterministic commands, is marked
«انضاف من إيميلك» with the person's own words, and is removable in one tap
while unedited. The person must be told before every scan or monitoring opt-in
that this can happen. Every other model output remains proposal-only.

**Owner approval (2026-10-18): daily Gmail sweep.** While Gmail monitoring is
on and the person is enrolled, the previous day's mail may be swept once a day
under PLAN-M5a R4.2. **Owner approval (2026-10-19): just-in-time Google busy refresh.**
The server may refresh Google busy time solely for an email
auto-add decision, under calendar consent, and never periodically. Both
approvals remain behind default-off flags and kill switches, staging-only and
pinned off in production; release still waits for Market Evidence Gate #61.

**Owner go (2026-11-15): the feature add-on gate reads in shadow in production.**
`MAYBESITTER_ADDON_GATE_MODE` is `shadow` on both services
(`infra/cloudrun/flags.sh`). A feature the person switched off (`user_off`) is
obeyed; every other refusal — not bought, budget or free allowance spent — is
only logged. `enforce` stays Stage B under the rules above until the owner
releases it. The «الميزات» list (`/api/mobile/capabilities/features`) holds only
features whose deployment switches are on, so production shows none of the
release-locked modules (memory learning, memory translation, search history).

The sprint dates on those milestones are historical planning assumptions, not
approved execution commitments.

---

## 7. Turn off emulators and simulators when your job ends

This laptop is shared by several agents, and leftover emulators froze it once (2026-10-09). Owner order, repeated 2026-10-22, for every agent (Claude, Codex, agy, subagents):
- **Stop everything you started.** That means every Android emulator, iOS simulator, Firebase emulator, Metro bundler and dev server, the moment your job ends. Never leave one running for the next task.
- **Verify it is off,** and say so in your report: `xcrun simctl list devices booted`, `pgrep -fl qemu-system`, and a port check of what you used.
- **Before heavy work,** check memory first: `memory_pressure | grep "free percentage"` and `sysctl vm.swapusage`. Run at most one Android emulator and one booted simulator.

## Architecture

The intended runtime path is:

```
React Native (mobile/**)
  → /api/mobile/**
    → domain/application services (lib/services/**, src/domain/**)
      → persistence
        → pilot/analytics infrastructure
```

### `/api/mobile/**` is the mobile backend boundary

The React Native client talks to `/api/mobile/**`. Keep that boundary current
when product-facing backend behaviour is required by the client, and adapt
through existing domain/application services rather than restoring historical
backend-agent contracts.

The root `tsconfig.json` excludes `mobile/`; the app has its own toolchain and
`package.json`.

## History

This repository has two unrelated roots, joined by an explicit merge:

- `70570c8d` (2026-04-08) — backend/shared line
- `30fe87b8` (2026-07-28) — the former Flutter product line

The Flutter client was replaced by React Native in September 2026. Its last
state, including uncommitted font work at the time of the switch, is on the tag
`archive/flutter-final`; its original separate-repository history is on
`backup/flutter-canonical-d0c865c`. Dated plans, specs and reviews under
`docs/` that mention Flutter are historical records of that period.

---

## Mandatory implementation skill routing

For every implementation, debugging, review, regression-fix, or integration
lane, determine the affected surface BEFORE editing code and invoke the
applicable installed Skills.

### React / Next.js

Use `vercel-react-best-practices` when modifying or reviewing React/Next.js
rendering, components, client/server boundaries, data fetching,
performance-sensitive frontend code, or other relevant React/Next.js behavior.
Do not blindly apply web-specific recommendations to unrelated backend code.

### User-facing UI

Use `design-design-system` and `design-accessibility-review` whenever modifying
or creating a user-visible screen, component, interaction, form, state,
navigation surface, or visual pattern. For React Native / Expo work, adapt
generic/web recommendations to the actual mobile platform; never introduce
web-only APIs into React Native.

Before merging a meaningful user-facing UI change, also use
`design-design-critique` as a final review pass after the feature works — not
as a replacement for functional testing.

### Product copy / localization

Use `design-ux-copy` whenever changing buttons, CTAs, errors, warnings,
onboarding text, empty states, settings descriptions, notification copy,
explanatory text, or user-visible Arabic, Hebrew, or English strings. Preserve
MaybeSitter's existing product voice and localization contracts; do not rewrite
unrelated copy merely because the skill suggests alternatives.

### CI / GitHub Actions

Use `github-actions-sparen` ONLY when modifying, debugging, or reviewing
`.github/workflows/**`, GitHub Actions behavior, or CI execution structure. Do
not optimize CI merely because an implementation lane exists.

### Figma / explicit design handoff

Use `figma-to-code` and `design-design-handoff` ONLY when an actual
Figma/design artifact or explicit visual handoff is part of the task.

### Skills that must not auto-pollute implementation

Do NOT automatically invoke marketing, SEO, sales, brand,
document-generation, presentation, spreadsheet, Notion, website-builder, or
other unrelated Skills during normal engineering work, nor Claude/Anthropic
operational Skills merely because they are installed. They remain available
when a task genuinely requires them.

### Precedence

Skills are advisory implementation aids. They NEVER override, in descending
order of authority:

1. security/privacy/account-isolation requirements;
2. repository AGENTS.md contracts;
3. current source-code architecture and invariants;
4. GitHub issue acceptance criteria;
5. current tests and API contracts;
6. explicit orchestration ownership/dependency constraints.

If a Skill recommendation conflicts with the repository architecture, ignore
that recommendation and follow the repository. Never perform unrelated
refactoring just because a Skill identifies an improvement.

### Sub-agents

The orchestrator is responsible for Skill routing. Whenever a lane is
delegated to a sub-agent, state explicitly which of the above Skills apply to
its task; never assume a sub-agent remembered a Skill from another lane.

- Backend-only domain/service change: usually no UI Skill.
- Next.js/React change: `vercel-react-best-practices`.
- React Native screen: `design-design-system` + `design-accessibility-review`,
  plus `design-ux-copy` if strings change, plus `design-design-critique`
  before final merge review.
- CI change: `github-actions-sparen`.
