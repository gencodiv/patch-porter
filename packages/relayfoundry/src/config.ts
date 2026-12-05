/**
 * Operator configuration for the Patch Porter CLI.
 *
 * The config file is the single source of truth for the operator-set ceiling:
 * which repositories the bot may touch (`repos`, the repo allowlist), the
 * runtime-mode / sandbox / write-kind policy, and the maintenance knobs. The
 * engine never reads untrusted text from here — a PR title/body is never part
 * of this shape.
 */

import { readFile } from "node:fs/promises";
import type { RuntimeMode, ProviderSandboxMode } from "./contracts.ts";
import type { OperatorPolicy } from "./policy.ts";

const RUNTIME_MODES: readonly RuntimeMode[] = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
const SANDBOX_MODES: readonly ProviderSandboxMode[] = [
  "read-only",
  "workspace-write",
  "danger-full-access",
];

export interface MaintenanceConfig {
  /** A PR is "stale" when its `updatedAt` is older than this many days. */
  staleAfterDays: number;
}

export interface PatchPorterConfig {
  organization: string;
  repos: string[];
  policy: OperatorPolicy;
  maintenance: MaintenanceConfig;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function fail(message: string): never {
  throw new ConfigError(message);
}

export function parseConfig(raw: unknown): PatchPorterConfig {
  const o = (raw ?? {}) as Record<string, unknown>;

  const organization = o.organization;
  if (typeof organization !== "string" || organization.trim() === "") {
    fail('config: "organization" must be a non-empty string');
  }

  const repos = o.repos;
  if (
    !Array.isArray(repos) ||
    repos.length === 0 ||
    !repos.every((r) => typeof r === "string" && r.includes("/"))
  ) {
    fail('config: "repos" must be a non-empty array of "owner/name" strings');
  }

  const p = (o.policy ?? {}) as Record<string, unknown>;

  const maxRuntimeMode = p.maxRuntimeMode;
  if (
    typeof maxRuntimeMode !== "string" ||
    !RUNTIME_MODES.includes(maxRuntimeMode as RuntimeMode)
  ) {
    fail(
      `config.policy.maxRuntimeMode must be one of ${RUNTIME_MODES.join(", ")}`,
    );
  }

  const sandboxMode = p.sandboxMode;
  if (
    typeof sandboxMode !== "string" ||
    !SANDBOX_MODES.includes(sandboxMode as ProviderSandboxMode)
  ) {
    fail(`config.policy.sandboxMode must be one of ${SANDBOX_MODES.join(", ")}`);
  }

  const allowedWriteKinds = p.allowedWriteKinds;
  if (
    !Array.isArray(allowedWriteKinds) ||
    allowedWriteKinds.length === 0 ||
    !allowedWriteKinds.every((k) => typeof k === "string" && k.length > 0)
  ) {
    fail('config.policy.allowedWriteKinds must be a non-empty array of strings');
  }

  const maxWritesPerRun = p.maxWritesPerRun;
  if (
    typeof maxWritesPerRun !== "number" ||
    !Number.isInteger(maxWritesPerRun) ||
    maxWritesPerRun < 0
  ) {
    fail("config.policy.maxWritesPerRun must be a non-negative integer");
  }

  const m = (o.maintenance ?? {}) as Record<string, unknown>;
  const staleAfterDays = m.staleAfterDays;
  if (
    typeof staleAfterDays !== "number" ||
    !Number.isFinite(staleAfterDays) ||
    staleAfterDays <= 0
  ) {
    fail('config.maintenance.staleAfterDays must be a positive number');
  }

  return {
    organization: organization.trim(),
    repos: (repos as string[]).map((r) => (r as string).trim()),
    policy: {
      organization: organization.trim(),
      maxRuntimeMode: maxRuntimeMode as RuntimeMode,
      sandboxMode: sandboxMode as ProviderSandboxMode,
      allowedWriteKinds: allowedWriteKinds as string[],
      maxWritesPerRun,
    },
    maintenance: { staleAfterDays },
  };
}

export async function loadConfig(filePath: string): Promise<PatchPorterConfig> {
  const raw = await readFile(filePath, "utf8");
  return parseConfig(JSON.parse(raw));
}
