/**
 * Operator-set permission policy.
 *
 * The security invariant RelayFoundry must uphold (and tests must prove): a
 * write is authorized **only** by the operator's policy — never by content an
 * untrusted actor supplied (a PR title, a PR body, a webhook payload).
 *
 * Concretely, `authorizeWrite` takes exactly `(policy, action, { runtimeMode })`.
 * Untrusted text is not a parameter and therefore cannot participate in the
 * decision.
 */

import type { ProviderSandboxMode, RuntimeMode } from "./contracts.ts";
import { isRuntimeModeAbove } from "./contracts.ts";
import type { ExternalAction } from "./actions.ts";

export interface OperatorPolicy {
  /** Shown as "Managed by <organization>". */
  organization: string;
  /** Ceiling: the broadest runtime mode any bot turn may run at. */
  maxRuntimeMode: RuntimeMode;
  /** What the bot's sandbox may touch. `read-only` forbids every write. */
  sandboxMode: ProviderSandboxMode;
  /** Allowlist of external-action kinds the operator permits the bot to emit. */
  allowedWriteKinds: readonly string[];
  /** Hard ceiling on distinct external writes per maintenance run. */
  maxWritesPerRun: number;
}

export type AuthorizeResult =
  | { ok: true }
  | { ok: false; reason: string };

export function authorizeWrite(
  policy: OperatorPolicy,
  action: ExternalAction,
  opts: { runtimeMode: RuntimeMode },
): AuthorizeResult {
  if (isRuntimeModeAbove(opts.runtimeMode, policy.maxRuntimeMode)) {
    return {
      ok: false,
      reason: `runtimeMode "${opts.runtimeMode}" exceeds the managed ceiling "${policy.maxRuntimeMode}"`,
    };
  }
  if (policy.sandboxMode === "read-only") {
    return { ok: false, reason: "sandbox is read-only; writes are forbidden" };
  }
  if (!policy.allowedWriteKinds.includes(action.kind)) {
    return {
      ok: false,
      reason: `write kind "${action.kind}" is not in the operator allowlist`,
    };
  }
  return { ok: true };
}

/**
 * An operator policy suitable for unattended maintenance: never above
 * `auto-accept-edits`, sandboxed to the workspace, with an explicit write
 * allowlist and a hard per-run write ceiling.
 */
export function maintenancePolicy(
  organization: string,
  overrides: Partial<OperatorPolicy> = {},
): OperatorPolicy {
  return {
    organization,
    maxRuntimeMode: "auto-accept-edits",
    sandboxMode: "workspace-write",
    allowedWriteKinds: ["pr.comment", "pr.label", "issue.close", "branch.delete"],
    maxWritesPerRun: 20,
    ...overrides,
  };
}
