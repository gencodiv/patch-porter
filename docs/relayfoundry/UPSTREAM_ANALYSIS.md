# RelayFoundry — verified upstream analysis

This document records what the fork verified against the actual upstream
`pingdotgg/t3code` source at commit **`8ab9412720`** (the pinned revision this
fork was cut from), corrects claims that were stale in the original ADR, and
cites primary sources for every fact. It exists so a reviewer can reproduce the
"upstream vs. new" boundary without re-reading the whole monorepo.

## 1. License and trademark (verified)

- The repository is **MIT-licensed**; `LICENSE` reads "Copyright (c) 2026 T3
  Tools Inc." *[LICENSE, repository root]*
- `TRADEMARK.md` states the MIT license applies **only to source code**, not to
  T3 Tools, Inc.'s marks ("T3 Code", "T3 Connect", "T3 Tools", the T3 wordmark,
  logos, application icons, trade dress). A fork must (a) use its own branding,
  (b) be unmistakably unofficial, (c) keep references strictly factual, and
  (d) never imply official status. *[TRADEMARK.md]*

**Consequence applied by this fork:** RelayFoundry name + own icon
(`assets/relayfoundry-icon.svg`), a prominent unofficial banner in `README.md`,
and this notice in `RELAYFOUNDRY.md`. The upstream MIT `LICENSE` is preserved.

## 2. Directory map (verified against AGENTS.md)

The upstream `AGENTS.md` directory map is accurate with these counts as of
`8ab9412720`:

- `apps/server` — WebSocket server; event-sourced orchestration
  (`Orchestrator` → `EventSink` → `EffectWorker`); providers; checkpointing.
- `packages/contracts` — Effect/Schema wire contracts; no heavy runtime logic.
- `packages/shared`, `packages/client-runtime` — shared runtime utils; client
  connection/domain state.
- `packages/source-control-*` — 11 directories (azure-devops, bitbucket, core,
  cursor-origin, definitions, forgejo, gitcafe, github, gitlab,
  tanstack-source, testing). Forge-neutral core:
  `packages/source-control-core/src/server/SourceControlHost.ts`.
- `packages/provider-*` — 10 directories (core + 9 adapters), **not** the "core
  + 11" the original ADR stated.
- `packages/secret-provider-*` — 3 (core, definitions, onepassword); there is
  no separate "registry" package.
- `.repos/` — vendored read-only references; never edited or imported.

## 3. Permission model (verified, with corrections)

Verified in `packages/contracts/src/providerPolicy.ts`:

- `RuntimeMode = approval-required | auto-accept-edits | auto | full-access`
  (default `full-access`).
- `ProviderApprovalPolicy = untrusted | on-failure | on-request | never`.
- `ProviderSandboxMode = read-only | workspace-write | danger-full-access`.
- `isRuntimeModeAbove(mode, ceiling)` — the rank comparison the ceiling uses.

Verified in `packages/contracts/src/managedPolicy.ts`:

- `ManagedPolicyLimits.maxRuntimeMode` — "the broadest runtime mode any thread
  may be created in, switched to, or run turns in".
- Ceiling enforcement is `managedRuntimeModeDenial` (why a mode is denied) and
  `clampManagedRuntimeMode` (where an above-ceiling thread switches down to).

**ADR corrections:**

- ❌ "`RuntimeMode` shipped in `packages/contracts/src/orchestration.ts`" →
  ✅ it is in `packages/contracts/src/providerPolicy.ts`.
- ❌ "`refuseAboveRuntimeModeCeiling` / `RuntimePolicyAboveCeilingError`" →
  ✅ replaced by `isRuntimeModeAbove` + `managedRuntimeModeDenial` /
  `clampManagedRuntimeMode`. `apps/server/src/orchestration-v2/RuntimePolicy.ts`
  still exists (verified in-tree).

## 4. Source-control / PR boundary (verified, with corrections)

Verified in `packages/source-control-core/src/server/` and
`packages/source-control-github/src/server/`:

- `SourceControlHost` (class) and `defineSourceControlDriver` exist as the ADR
  described.
- The GitHub driver exposes `GitHubPullRequestApi`, `GitHubPullRequestProvider`,
  `GitHubIssueTracker`, a shared quota reserve, and rate-limit pause.
- ❌ "registered via `SourceControlProviderRegistry.make` /
  `PullRequestProviderRegistry.make`" → ✅ the current seams are
  `SourceControlProvider` and `PullRequestProvider` in
  `packages/source-control-core/src/server/` (no `Registry.make` names remain).

## 5. Bot entry points (verified)

Two distinct, supported entry points exist upstream:

1. **Durable workflows** (`docs/user/workflows.md`, `skills/t3-workflows`):
   - Triggers `every` (interval) and `daily` (local time; "skipped if missed by
     >10 minutes while offline").
   - Webhooks dedupe by delivery header (e.g. `X-GitHub-Delivery`), reject
     bodies >1 MiB, rate-limit to 60/min (`429`).
   - Each step is checkpointed; runs survive server restarts.
2. **Scheduled tasks** (`packages/contracts/src/scheduledTask.ts`):
   - Schedule union: `interval` (min 60 000 ms), `fixed_time` (HH:MM + optional
     weekdays), `once`, `webhook`.
   - Webhook dedupe via `replayKey`/`coalesceKey` templates (e.g. `{{body.id}}`,
     coalesce window default 120 s), `maxDeliveryAgeMinutes` (≤ 24 h), optional
     HMAC signature, and up to 16 path filters.

**ADR correction:** the original ADR described the *workflow* trigger facts
correctly but conflated them with scheduled tasks. Scheduled tasks use the
`interval`/`fixed_time`/`webhook` + `replayKey`/`coalesceKey` shape, not the
"`every`/`daily`/`X-GitHub-Delivery`" shape.

## 6. How RelayFoundry maps onto these boundaries

- **PR management** → `packages/relayfoundry/src/pr-manager.ts`, which consumes
  the same shapes the `SourceControlHost`/`PullRequestProvider` boundary uses,
  and enforces stale-head rejection + idempotent, policy-gated writes.
- **Daily maintenance bots** → `packages/relayfoundry/src/maintenance.ts`
  (delivery dedupe + checkpoint/resume), invoked from the durable-workflow /
  scheduled-task entry points. Reference wiring:
  `packages/relayfoundry/examples/t3-workflows/*.workflow.ts`.

## 7. Primary sources

- Repository: https://github.com/pingdotgg/t3code (pinned commit `8ab9412720`)
- `LICENSE`, `TRADEMARK.md`, `README.md`, `AGENTS.md` (repo root)
- `packages/contracts/src/providerPolicy.ts` — RuntimeMode, sandbox, approval,
  `isRuntimeModeAbove`
- `packages/contracts/src/managedPolicy.ts` — `ManagedPolicyLimits`,
  `managedRuntimeModeDenial`, `clampManagedRuntimeMode`
- `packages/contracts/src/scheduledTask.ts` — schedule union, webhook dedupe,
  filters, delivery age
- `packages/source-control-core/src/server/SourceControlHost.ts`,
  `.../driver.ts` (`defineSourceControlDriver`), `.../SourceControlProvider.ts`,
  `.../PullRequestProvider.ts`
- `packages/source-control-github/src/server/driver.ts`,
  `.../GitHubPullRequestProvider.ts`, `.../GitHubIssueTracker.ts`
- `docs/user/workflows.md` — workflow triggers, dedupe, checkpointing
- `skills/t3-workflows/SKILL.md` — workflow authoring surface
