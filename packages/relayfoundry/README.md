# RelayFoundry core

PR management and daily-maintenance bots for **RelayFoundry**, an **unofficial
fork of [T3 Code](https://github.com/pingdotgg/t3code)**. This package is the
typed engine; the T3 Code server hosts it through its normal entry points
(durable workflows and scheduled tasks).

> **Unofficial.** RelayFoundry is not affiliated with, endorsed by, or
> maintained by T3 Tools, Inc. It is an independent fork of the MIT-licensed
> T3 Code source. See the repository `RELAYFOUNDRY.md` for the full notice and
> upstream-vs-new summary.

## What it provides

| Capability | Upstream | RelayFoundry |
| --- | --- | --- |
| PR lifecycle / review / merge | one-button commit→push→PR | `PullRequestManager` with stale-head rejection and idempotent writes |
| Scheduled automation | scheduled tasks + durable workflows | `MaintenanceScheduler` with delivery dedupe and checkpoint/resume |
| Write safety | managed runtime-mode ceiling + sandbox | `OperatorPolicy` allowlist + hard per-run write ceiling |

## Lifecycle guarantees (all under test)

1. **Duplicate delivery → one external action.** A replayed webhook or daily
   tick is deduped by delivery id and emits nothing the second time.
2. **Stale-head rejection.** A write requested against a head SHA that is no
   longer the PR's head is refused before any external action.
3. **Interrupted-run recovery.** Each step is checkpointed after it runs; on
   resume, completed steps are skipped, so no side effect repeats.
4. **Untrusted content cannot authorize.** `authorizeWrite` takes
   `(policy, action, { runtimeMode })` — a PR title/body is never an input, so
   hostile text cannot authorize a write.

## Permissions and bounded writes

Bots run under an `OperatorPolicy`:

- `maxRuntimeMode` — a runtime-mode ceiling. The default maintenance policy
  pins bots to `auto-accept-edits` and never `full-access`.
- `sandboxMode` — `read-only` forbids every write.
- `allowedWriteKinds` — an allowlist of external-action kinds (e.g.
  `pr.comment`, `pr.label`, `issue.close`).
- `maxWritesPerRun` — a hard ceiling on distinct external writes per run,
  enforced by `ActionSink` (idempotent by key, and refuses past the ceiling).

These mirror the upstream contracts in `packages/contracts/src/providerPolicy.ts`
and `packages/contracts/src/managedPolicy.ts` (`RuntimeMode`,
`ProviderSandboxMode`, `ManagedPolicyLimits.maxRuntimeMode`).

## Run it

Requires Node ≥ 22.6 (native TypeScript type stripping — the same mechanism T3
Code's own durable workflows use).

```bash
npm ci          # install typescript + @types/node (dev only; zero runtime deps)
npm test        # node --test: 7 lifecycle + 10 CLI integration tests
npm run build   # tsc --noEmit (strict typecheck — the "build" gate)
npm run demo    # engine example: prints the lifecycle scenarios + permissions
npm run smoke   # CLI example: runs the real entry point over file fixtures
```

Expected `demo` output ends with `ALL SCENARIOS PASSED`; expected `smoke`
output ends with `ALL CLI SCENARIOS PASSED`.

## Patch Porter CLI — the runnable entry point

The package ships a `patch-porter` bin — the supported headless entry point for
the PR and maintenance bots. (Patch Porter is the fork's operator brand; the
engine package name remains `@relayfoundry/core` pending the full fork
rebrand.) It runs on plain Node ≥ 22.6 with zero runtime dependencies:

```bash
node bin/patch-porter.mjs --version
node bin/patch-porter.mjs triage   --config config.json --event pr-event.json \
  --adapter file --forge-state forge-state.json --state-dir state
node bin/patch-porter.mjs maintain --config config.json --run daily \
  --delivery-id 2026-12-05 --adapter file --forge-state forge-state.json --state-dir state
node bin/patch-porter.mjs state    --state-dir state
```

- `triage` — handle one PR event: size label + DO-NOT-MERGE comment; a moved
  (stale) head is rejected with no write.
- `maintain` — deliver or resume a durable maintenance run: delivery dedupe,
  per-step checkpoints. `--interrupt-after N` simulates a crash; re-running
  without `--delivery-id` resumes in a new process without repeating steps.
- `state` — print the durable state (deliveries, checkpoints, applied writes).
- `--dry-run` computes and logs actions without writing anything.
- `--adapter http` targets GitHub REST; the token comes from
  `PATCH_PORTER_GITHUB_TOKEN` (or `GITHUB_TOKEN`) — never from the config file.

Every read and write is scoped to the config's `repos` allowlist
(`ScopedForgeAdapter` refuses out-of-scope repositories before touching the
forge), authorized only by the operator policy, and idempotent across processes
through the durable state file. `npm run smoke` and the CLI integration tests
exercise all of this over the checked-in fixtures in `examples/fixtures/` —
no test or demo ever writes to a real repository.

## Normal supported entry point

The engine is invoked through T3 Code's supported automation primitives:

- **Headless CLI** — the `patch-porter` bin above is the runnable entry point
  on plain Node; durable state lives in `--state-dir` (atomic JSON).

- **Durable workflows** — `examples/t3-workflows/daily-maintenance.workflow.ts`
  and `examples/t3-workflows/pr-triage.workflow.ts` show the declarative
  schedule + steps (illustrative; they run inside the T3 Code server, which
  injects the `T3`/`Effect`/`Schema` globals).
- **Scheduled tasks** — a single prompt on a timer/webhook, shaped by
  `packages/contracts/src/scheduledTask.ts`.

The engine itself has zero runtime dependencies so it can be imported from any
workflow or step.
