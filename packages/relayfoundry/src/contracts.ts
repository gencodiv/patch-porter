/**
 * RelayFoundry typed contracts.
 *
 * These mirror the wire contracts the upstream T3 Code server already ships in
 * `packages/contracts` so RelayFoundry's extension code speaks the same shapes
 * at the boundary. They are re-declared here (rather than importing Effect) so
 * this package stays self-contained and buildable on a plain Node toolchain,
 * exactly like T3's own durable workflows run under Node's native type
 * stripping. Upstream source of truth (verified at commit 8ab9412720):
 *
 *   - `RuntimeMode`, `ProviderSandboxMode`, `ProviderApprovalPolicy`:
 *     packages/contracts/src/providerPolicy.ts
 *   - `ManagedPolicyLimits.maxRuntimeMode` + ceiling helpers:
 *     packages/contracts/src/managedPolicy.ts
 *   - scheduled-task schedule/dedupe shapes:
 *     packages/contracts/src/scheduledTask.ts
 */

/** The broadest freedom an agent turn may run with. Default is `full-access`. */
export type RuntimeMode =
  | "approval-required"
  | "auto-accept-edits"
  | "auto"
  | "full-access";

/** What part of the machine an agent's sandbox may touch. */
export type ProviderSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

/** How often an approval is surfaced for a provider turn. */
export type ProviderApprovalPolicy =
  | "untrusted"
  | "on-failure"
  | "on-request"
  | "never";

export const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

/** Mirrors `providerPolicy.ts`'s `isRuntimeModeAbove`. */
export function isRuntimeModeAbove(
  mode: RuntimeMode,
  ceiling: RuntimeMode | undefined,
): boolean {
  return ceiling !== undefined && RUNTIME_MODE_RANK[mode] > RUNTIME_MODE_RANK[ceiling];
}

/**
 * Mirrors `managedPolicy.ts`'s `clampManagedRuntimeMode`: `mode` when the
 * ceiling allows it, else the broadest of `modes` (narrowest first) that it
 * does. `undefined` when nothing is allowed.
 */
export function clampRuntimeMode(
  mode: RuntimeMode,
  ceiling: RuntimeMode | undefined,
  modes: readonly RuntimeMode[] = [
    "approval-required",
    "auto-accept-edits",
    "auto",
    "full-access",
  ],
): RuntimeMode | undefined {
  if (!isRuntimeModeAbove(mode, ceiling)) return mode;
  return modes.findLast((candidate) => !isRuntimeModeAbove(candidate, ceiling));
}
