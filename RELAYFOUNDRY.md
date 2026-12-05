# RelayFoundry

**RelayFoundry is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code).**

> **RelayFoundry is not affiliated with, endorsed by, sponsored by, or
> maintained by T3 Tools, Inc.** "T3 Code", "T3 Connect", and "T3 Tools" are
> trademarks of T3 Tools, Inc. RelayFoundry uses its own name and branding and
> does not imply any official relationship. The upstream MIT-licensed source is
> preserved with its copyright and license notices.

This fork adds two capabilities that upstream does not provide out of the box:

1. **PR management** — automation-friendly pull-request lifecycle control with
   stale-head rejection and idempotent external writes.
2. **Daily maintenance bots** — unattended, scheduled automation (dependency
   bumps, stale-PR triage, branch hygiene) that runs reliably on a headless
   server.

## Upstream vs. RelayFoundry

| Area | Upstream (pingdotgg/t3code) | RelayFoundry (this fork) |
| --- | --- | --- |
| Name / branding | T3 Code, T3 wordmark, official icons | RelayFoundry, own icon (`assets/relayfoundry-icon.svg`) |
| Server core | `apps/server` event-sourced orchestrator | **unmodified** |
| Contracts | `packages/contracts` (Effect/Schema) | re-mirrored (typed) in `packages/relayfoundry/src/contracts.ts` |
| PR control | one button → commit/push/PR | `PullRequestManager` (stale-head + idempotent + policy-gated) |
| Scheduled automation | scheduled tasks + durable workflows | `MaintenanceScheduler` (delivery dedupe + checkpoint/resume) wired through those same entry points |
| CI | full monorepo CI + deploy/release/preview jobs | only `RelayFoundry CI` runs; upstream jobs are gated to `pingdotgg/t3code` and their `schedule:` triggers removed |

Everything RelayFoundry adds lives in:

- `packages/relayfoundry/` — the typed engine, tests, runnable example, reference workflows.
- `docs/relayfoundry/` — verified upstream analysis and ADR corrections.
- `assets/relayfoundry-icon.svg` — fork branding.

## Permissions and bounded writes

Bots and PR actions never exceed an operator-set ceiling. The engine mirrors
upstream's typed permission model (`packages/contracts/src/providerPolicy.ts`
and `packages/contracts/src/managedPolicy.ts`):

- `RuntimeMode` — `approval-required | auto-accept-edits | auto | full-access`.
- `ProviderSandboxMode` — `read-only | workspace-write | danger-full-access`.
- `ManagedPolicyLimits.maxRuntimeMode` — the broadest mode any thread may run.

RelayFoundry's `OperatorPolicy` adds:

- `maxRuntimeMode` — bots are pinned to `auto-accept-edits` (never `full-access`).
- `sandboxMode` — `read-only` forbids every write.
- `allowedWriteKinds` — an allowlist of external-action kinds.
- `maxWritesPerRun` — a hard ceiling on distinct external writes per run,
  enforced by the idempotent `ActionSink`.

`authorizeWrite(policy, action, { runtimeMode })` never receives untrusted text
(a PR title/body, a webhook payload), so untrusted content cannot authorize a
write. This is asserted by tests.

## Lifecycle guarantees

See `packages/relayfoundry/README.md` and `test/lifecycle.test.ts`. The three
acceptance scenarios are:

1. **Duplicate delivery → one external action.**
2. **Stale-head rejection** (a moved PR head yields no write).
3. **Interrupted-run recovery** (checkpoints mean each step runs exactly once).

## Corrected ADR claims

The original ADR (`architecture/relayfoundry.md` in the portfolio repo) was
written against an earlier upstream revision. The following claims were checked
against upstream at commit `8ab9412720` and corrected here:

| ADR claim | Verification |
| --- | --- |
| `RuntimeMode` is in `packages/contracts/src/orchestration.ts` | **Stale.** It is now in `packages/contracts/src/providerPolicy.ts`. |
| Ceiling enforcement is `refuseAboveRuntimeModeCeiling` / `RuntimePolicyAboveCeilingError` | **Stale.** Now `isRuntimeModeAbove` (`providerPolicy.ts`) plus `managedRuntimeModeDenial` / `clampManagedRuntimeMode` (`managedPolicy.ts`). `apps/server/src/orchestration-v2/RuntimePolicy.ts` still exists. |
| PR drivers registered via `SourceControlProviderRegistry.make` / `PullRequestProviderRegistry.make` | **Stale names.** Now `SourceControlProvider` and `PullRequestProvider` in `packages/source-control-core/src/server/`. `SourceControlHost` and `defineSourceControlDriver` still exist as described. |
| "provider-core + 11 provider packages" | **Stale count.** Now 10 provider packages (provider-core + 9). |
| secret-provider has a "registry" package | **Stale.** Now `secret-provider-core`, `secret-provider-definitions`, `secret-provider-onepassword`. |
| Workflow triggers: `every` / `daily` / webhook dedupe by `X-GitHub-Delivery`, 1 MiB cap, 60/min | **Accurate for durable workflows** (`docs/user/workflows.md`). Scheduled tasks use a different shape: `interval` / `fixed_time` / `once` / `webhook` with `replayKey`/`coalesceKey` templates, `maxDeliveryAgeMinutes`, and up to 16 filters (`packages/contracts/src/scheduledTask.ts`). |

Full evidence with primary-source citations is in
[`docs/relayfoundry/UPSTREAM_ANALYSIS.md`](./docs/relayfoundry/UPSTREAM_ANALYSIS.md).

## CI changes

- Removed `schedule:` (cron) triggers from all five scheduled workflows:
  `mobile-android-apk`, `pr-limits`, `relay-preview-cleanup`, `release`,
  `stale-needs-more-info`.
- Gated every upstream workflow to `github.repository == 'pingdotgg/t3code'`,
  so no deploy/release/preview/publish job runs on this fork.
- Added `.github/workflows/relayfoundry-ci.yml`, the only CI that runs here
  (tests + strict typecheck + runnable example, no secrets, no side effects).

## License

The upstream source remains under the [MIT License](./LICENSE) (copyright T3
Tools, Inc.). RelayFoundry's additions in `packages/relayfoundry` are likewise
MIT-licensed. See [TRADEMARK.md](./TRADEMARK.md) for the trademark policy this
fork follows.
