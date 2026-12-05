/**
 * Executor: turn emitted `ExternalAction`s into observable adapter writes.
 *
 * This is the only place a Patch Porter bot performs a write to the outside
 * world, and it enforces the two cross-process guarantees the lifecycle tests
 * assert:
 *
 *   1. **Idempotency** — an action whose `idempotencyKey` is already recorded
 *      in durable state is skipped (a retry cannot write twice, even after a
 *      restart).
 *   2. **Dry run** — with `dryRun` set, nothing is written; every action is
 *      logged and counted instead.
 */

import type { DurableState } from "./state.ts";
import type { ExternalAction } from "./actions.ts";
import type { ForgeAdapter, WriteOp } from "./forge.ts";

export interface ApplySummary {
  appliedWrites: number;
  skippedWrites: number;
  dryRunActions: number;
}

export interface ApplyOptions {
  adapter: ForgeAdapter;
  state: DurableState;
  actions: readonly ExternalAction[];
  dryRun: boolean;
  log: (msg: string) => void;
}

export async function applyActions(opts: ApplyOptions): Promise<ApplySummary> {
  const { adapter, state, actions, dryRun, log } = opts;
  const applied = new Set(state.appliedWrites);
  let appliedWrites = 0;
  let skippedWrites = 0;
  let dryRunActions = 0;

  for (const action of actions) {
    if (dryRun) {
      log(`[dry-run] ${action.kind} ${action.target}`);
      dryRunActions += 1;
      continue;
    }
    if (applied.has(action.idempotencyKey)) {
      log(`[skip] ${action.kind} ${action.target} (already applied)`);
      skippedWrites += 1;
      continue;
    }
    const op = actionToWrite(action);
    await adapter.applyWrite(op);
    applied.add(action.idempotencyKey);
    log(`[applied] ${action.kind} ${action.target}`);
    appliedWrites += 1;
  }

  state.appliedWrites = [...applied].sort();
  return { appliedWrites, skippedWrites, dryRunActions };
}

function parseTarget(target: string): { repository: string; number?: number } {
  const hash = target.lastIndexOf("#");
  if (hash === -1) return { repository: target };
  const repository = target.slice(0, hash);
  const parsed = Number(target.slice(hash + 1));
  if (Number.isInteger(parsed) && parsed > 0) {
    return { repository, number: parsed };
  }
  return { repository: target };
}

/** Map an engine `ExternalAction` onto a concrete forge write op. */
export function actionToWrite(action: ExternalAction): WriteOp {
  switch (action.kind) {
    case "pr.comment": {
      const { repository, number } = parseTarget(action.target);
      if (number === undefined) {
        throw new Error(`pr.comment target must be "owner/name#number": ${action.target}`);
      }
      return {
        op: "comment",
        repository,
        number,
        body: typeof action.meta?.text === "string" ? action.meta.text : "",
        idempotencyKey: action.idempotencyKey,
      };
    }
    case "pr.label": {
      const { repository, number } = parseTarget(action.target);
      if (number === undefined) {
        throw new Error(`pr.label target must be "owner/name#number": ${action.target}`);
      }
      return {
        op: "label",
        repository,
        number,
        labels: [typeof action.meta?.label === "string" ? action.meta.label : ""],
        idempotencyKey: action.idempotencyKey,
      };
    }
    case "pr.close":
    case "issue.close": {
      const { repository, number } = parseTarget(action.target);
      if (number === undefined) {
        throw new Error(`${action.kind} target must be "owner/name#number": ${action.target}`);
      }
      return { op: "close", repository, number, idempotencyKey: action.idempotencyKey };
    }
    case "pr.merge": {
      const { repository, number } = parseTarget(action.target);
      if (number === undefined) {
        throw new Error(`pr.merge target must be "owner/name#number": ${action.target}`);
      }
      return {
        op: "merge",
        repository,
        number,
        expectedHeadSha: typeof action.meta?.expectedHeadSha === "string" ? action.meta.expectedHeadSha : "",
        idempotencyKey: action.idempotencyKey,
      };
    }
    case "branch.delete": {
      const { repository } = parseTarget(action.target);
      return {
        op: "deleteBranch",
        repository,
        branch: typeof action.meta?.branch === "string" ? action.meta.branch : "",
        idempotencyKey: action.idempotencyKey,
      };
    }
    case "pr.create": {
      const { repository } = parseTarget(action.target);
      return {
        op: "createPullRequest",
        repository,
        base: typeof action.meta?.base === "string" ? action.meta.base : "",
        head: typeof action.meta?.head === "string" ? action.meta.head : "",
        title: typeof action.meta?.title === "string" ? action.meta.title : "",
        body: typeof action.meta?.body === "string" ? action.meta.body : "",
        idempotencyKey: action.idempotencyKey,
      };
    }
    default:
      throw new Error(`unsupported action kind: ${action.kind}`);
  }
}
