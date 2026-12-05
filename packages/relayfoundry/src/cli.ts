/**
 * Patch Porter CLI — the runnable, supported fork entry point.
 *
 * Commands:
 *   patch-porter triage    handle a single PR event (label by size, DO-NOT-MERGE)
 *   patch-porter maintain  deliver or resume a durable maintenance run
 *   patch-porter state     print the durable state (deliveries, checkpoints, applied writes)
 *
 * Branding: Patch Porter (formerly RelayFoundry) is an UNOFFICIAL fork of
 * T3 Code. It is not affiliated with, endorsed by, or maintained by
 * T3 Tools, Inc. See ../../RELAYFOUNDRY.md.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { clampRuntimeMode } from "./contracts.ts";
import { loadConfig, ConfigError, type PatchPorterConfig } from "./config.ts";
import {
  ScopedForgeAdapter,
  FileForgeAdapter,
  HttpForgeAdapter,
  ScopeViolationError,
  ForgeNotFoundError,
  type ForgeAdapter,
} from "./forge.ts";
import { FileStateStore, type DurableState, type StateStore } from "./state.ts";
import { runTriage, runMaintenance, type BotRuntime, type PrTriageEvent } from "./bots.ts";

const VERSION = "0.1.0";

const HELP = `Patch Porter — PR management + daily-maintenance bots
An UNOFFICIAL fork of T3 Code (https://github.com/pingdotgg/t3code).
Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Usage:
  patch-porter <command> [options]

Commands:
  triage     Handle a single PR event (label by size, honor DO-NOT-MERGE).
  maintain   Deliver or resume a durable maintenance run.
  state      Print durable state (deliveries, checkpoints, applied writes).
  help       Show this help.

Options:
  --config <file>       Patch Porter config JSON (required for triage/maintain).
  --state-dir <dir>     Durable state directory (required for triage/maintain).
  --adapter <kind>      Forge adapter: "file" (fixture, default) or "http".
  --forge-state <file>  Fixture forge-state JSON (required when --adapter file).
  --dry-run             Compute and print actions; write nothing externally.
  --event <file>        PR event JSON (triage only).
  --run <id>            Maintenance run id (maintain only).
  --delivery-id <id>    Delivery id to dedupe (maintain only; omit to resume).
  --interrupt-after <n> Stop after n steps (simulates a crash; maintain only).
  --version             Print the version and exit.
  --help                Show this help.
`;

function versionString(): string {
  return `patch-porter ${VERSION} (unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.)`;
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

interface Parsed {
  command: string | undefined;
  flags: Map<string, string | true>;
}

function parseArgv(argv: string[]): Parsed {
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags.set(arg.slice(0, eq), arg.slice(eq + 1));
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags.set(arg, true);
      } else {
        flags.set(arg, next);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      flags.set(arg, true);
      continue;
    }
    positionals.push(arg);
  }
  return { command: positionals[0], flags };
}

function requireString(flags: Map<string, string | true>, key: string): string {
  const value = flags.get(key);
  if (typeof value !== "string" || value === "") {
    throw new UsageError(`${key} <value> is required`);
  }
  return value;
}

interface Context {
  runtime: BotRuntime;
  store: StateStore;
  state: DurableState;
}

async function buildContext(
  flags: Map<string, string | true>,
  config: PatchPorterConfig,
): Promise<Context> {
  const kind = flags.get("--adapter");
  const adapterKind = typeof kind === "string" ? kind : "file";

  let base: ForgeAdapter;
  if (adapterKind === "file") {
    const forgeState = requireString(flags, "--forge-state");
    base = await FileForgeAdapter.load(forgeState);
  } else if (adapterKind === "http") {
    base = new HttpForgeAdapter();
  } else {
    throw new UsageError(`unknown --adapter "${adapterKind}" (expected "file" or "http")`);
  }

  const adapter = new ScopedForgeAdapter(base, config.repos);

  const stateDir = requireString(flags, "--state-dir");
  const store = new FileStateStore(join(stateDir, "state.json"));
  const state = await store.load();

  const runtimeMode =
    clampRuntimeMode("auto-accept-edits", config.policy.maxRuntimeMode) ??
    "approval-required";

  const runtime: BotRuntime = {
    adapter,
    policy: config.policy,
    runtimeMode,
    repos: config.repos,
    staleAfterDays: config.maintenance.staleAfterDays,
    dryRun: flags.has("--dry-run"),
    log: (msg: string) => console.error(msg),
  };

  return { runtime, store, state };
}

function parseEvent(raw: unknown): PrTriageEvent {
  const e = (raw ?? {}) as Record<string, unknown>;
  const repository = e.repository;
  const number = e.number;
  const headSha = e.headSha;
  if (typeof repository !== "string" || repository === "") {
    throw new UsageError("event: \"repository\" must be a non-empty string");
  }
  if (typeof number !== "number" || !Number.isInteger(number) || number <= 0) {
    throw new UsageError("event: \"number\" must be a positive integer");
  }
  if (typeof headSha !== "string" || headSha === "") {
    throw new UsageError("event: \"headSha\" must be a non-empty string");
  }
  const additions = typeof e.additions === "number" ? e.additions : 0;
  const deletions = typeof e.deletions === "number" ? e.deletions : 0;
  return {
    action: typeof e.action === "string" ? e.action : "opened",
    repository,
    number,
    headSha,
    title: typeof e.title === "string" ? e.title : "",
    body: typeof e.body === "string" ? e.body : "",
    additions,
    deletions,
  };
}

async function triageCommand(flags: Map<string, string | true>): Promise<number> {
  const config = await loadConfig(requireString(flags, "--config"));
  const eventPath = requireString(flags, "--event");
  const ctx = await buildContext(flags, config);
  const event = parseEvent(JSON.parse(await readFile(eventPath, "utf8")));
  const report = await runTriage(ctx.runtime, ctx.state, event);
  await ctx.store.save(ctx.state);
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

function parseInterruptAfter(flags: Map<string, string | true>): number | undefined {
  const value = flags.get("--interrupt-after");
  if (value === undefined || value === true) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new UsageError("--interrupt-after must be a non-negative integer");
  }
  return n;
}

async function maintainCommand(flags: Map<string, string | true>): Promise<number> {
  const config = await loadConfig(requireString(flags, "--config"));
  const ctx = await buildContext(flags, config);
  const runId = requireString(flags, "--run");
  const deliveryValue = flags.get("--delivery-id");
  const deliveryId = typeof deliveryValue === "string" ? deliveryValue : undefined;
  const interruptAfter = parseInterruptAfter(flags);

  const report = await runMaintenance(ctx.runtime, ctx.state, {
    runId,
    deliveryId,
    interruptAfter,
  });
  await ctx.store.save(ctx.state);
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

async function stateCommand(flags: Map<string, string | true>): Promise<number> {
  const stateDir = requireString(flags, "--state-dir");
  const store = new FileStateStore(join(stateDir, "state.json"));
  const state = await store.load();
  console.log(JSON.stringify(state, null, 2));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const { command, flags } = parseArgv(argv);

  if (flags.has("--version")) {
    console.log(versionString());
    return 0;
  }
  if (command === undefined || flags.has("--help") || command === "help") {
    console.log(HELP);
    return 0;
  }

  switch (command) {
    case "triage":
      return triageCommand(flags);
    case "maintain":
      return maintainCommand(flags);
    case "state":
      return stateCommand(flags);
    default:
      console.error(`patch-porter: unknown command "${command}"\n`);
      console.error(HELP);
      return 2;
  }
}

async function run(): Promise<void> {
  let code: number;
  try {
    code = await main(process.argv.slice(2));
  } catch (err) {
    if (
      err instanceof UsageError ||
      err instanceof ConfigError ||
      err instanceof ScopeViolationError ||
      err instanceof ForgeNotFoundError
    ) {
      console.error(`patch-porter: ${err.message}`);
      code = 2;
    } else {
      console.error(`patch-porter: ${err instanceof Error ? err.message : String(err)}`);
      code = 1;
    }
  }
  process.exitCode = code;
}

void run();
