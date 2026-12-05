/**
 * Patch Porter bots: the wiring between the engine and the forge adapter.
 *
 * `runTriage` handles one PR event (label by size, honor a DO-NOT-MERGE
 * marker) with stale-head rejection enforced by `PullRequestManager`.
 *
 * `runMaintenance` delivers or resumes a durable maintenance run. Run steps are
 * *data* (`StepSpec`), re-planned on every invocation from the adapter's read
 * state; only the checkpoints persist, so a separate process can resume a run
 * that was interrupted mid-flight without repeating any step's side effect.
 */

import type { RuntimeMode } from "./contracts.ts";
import type { OperatorPolicy } from "./policy.ts";
import type { ExternalAction } from "./actions.ts";
import { ActionSink } from "./actions.ts";
import type { DurableState } from "./state.ts";
import type { ForgeAdapter, PullRequestInfo } from "./forge.ts";
import { applyActions, type ApplySummary } from "./run.ts";
import {
  PullRequestManager,
  type PrActionResult,
} from "./pr-manager.ts";
import {
  MaintenanceScheduler,
  type MaintenanceStep,
  type TurnResult,
} from "./maintenance.ts";

export interface BotRuntime {
  adapter: ForgeAdapter;
  policy: OperatorPolicy;
  runtimeMode: RuntimeMode;
  repos: readonly string[];
  staleAfterDays: number;
  dryRun: boolean;
  log: (msg: string) => void;
}

export interface StepSpec {
  id: string;
  name: string;
  actions: ExternalAction[];
}

export interface TriageReport {
  repository: string;
  number: number;
  expectedHeadSha: string;
  currentHeadSha: string;
  stale: boolean;
  labelResult: SummarizedResult | undefined;
  commentResult: SummarizedResult | undefined;
  emittedActions: number;
  appliedWrites: number;
  skippedWrites: number;
  dryRunActions: number;
}

export interface MaintenanceReport {
  runId: string;
  deduped: boolean;
  completed: boolean;
  interrupted: boolean;
  ranSteps: string[];
  emittedActions: number;
  appliedWrites: number;
  skippedWrites: number;
  dryRunActions: number;
}

export interface PrTriageEvent {
  action: string;
  repository: string;
  number: number;
  /** The head SHA the event claims; compared against the adapter's current head. */
  headSha: string;
  title: string;
  body: string;
  additions: number;
  deletions: number;
}

interface SummarizedResult {
  ok: boolean;
  code?: string;
  emitted: boolean;
  reason?: string;
}

function summarize(result: PrActionResult): SummarizedResult {
  if (result.ok) {
    return { ok: true, emitted: result.emitted };
  }
  return { ok: false, code: result.code, reason: result.reason, emitted: false };
}

export function triageSizeLabel(additions: number): string {
  if (additions >= 500) return "size/l";
  if (additions >= 150) return "size/m";
  return "size/s";
}

/** Wire a single PR event through the engine and executor. */
export async function runTriage(
  runtime: BotRuntime,
  state: DurableState,
  event: PrTriageEvent,
): Promise<TriageReport> {
  // The current head comes from the adapter; `event.headSha` is untrusted.
  const current = await runtime.adapter.getPullRequest(event.repository, event.number);
  const pr = {
    repository: event.repository,
    number: event.number,
    headSha: current.headSha,
    title: current.title,
    body: current.body,
  };

  const sink = new ActionSink(runtime.policy.maxWritesPerRun);
  const manager = new PullRequestManager(sink, runtime.policy, runtime.runtimeMode);

  const label = triageSizeLabel(event.additions);
  const labelResult = manager.label(pr, { expectedHeadSha: event.headSha, label });

  let commentResult: PrActionResult | undefined;
  if (event.body.includes("DO NOT MERGE")) {
    commentResult = manager.comment(pr, {
      expectedHeadSha: event.headSha,
      text: "Blocked by author: this PR carries a DO NOT MERGE marker.",
    });
  }

  const summary = await applyActions({
    adapter: runtime.adapter,
    state,
    actions: sink.actions,
    dryRun: runtime.dryRun,
    log: runtime.log,
  });

  return {
    repository: event.repository,
    number: event.number,
    expectedHeadSha: event.headSha,
    currentHeadSha: current.headSha,
    stale: current.headSha !== event.headSha,
    labelResult: summarize(labelResult),
    commentResult: commentResult ? summarize(commentResult) : undefined,
    emittedActions: sink.actions.length,
    appliedWrites: summary.appliedWrites,
    skippedWrites: summary.skippedWrites,
    dryRunActions: summary.dryRunActions,
  };
}

function staleComment(runtime: BotRuntime, pr: PullRequestInfo): ExternalAction {
  return {
    kind: "pr.comment",
    target: `${pr.repository}#${pr.number}`,
    idempotencyKey: `${pr.repository}#${pr.number}@pr.comment@stale`,
    meta: {
      text: `This PR has been inactive for ${runtime.staleAfterDays}+ days and was flagged as stale.`,
    },
  };
}

function staleLabel(pr: PullRequestInfo): ExternalAction {
  return {
    kind: "pr.label",
    target: `${pr.repository}#${pr.number}`,
    idempotencyKey: `${pr.repository}#${pr.number}@pr.label@stale`,
    meta: { label: "stale" },
  };
}

/**
 * Plan the daily-maintenance run from the adapter's current read state. Re-run
 * on every invocation (including resume) so the plan is always derived from the
 * live forge, while idempotent action keys keep writes exactly-once.
 */
export async function planMaintenance(
  runtime: BotRuntime,
): Promise<StepSpec[]> {
  const cutoff = Date.now() - runtime.staleAfterDays * 86_400_000;
  const stale: PullRequestInfo[] = [];
  for (const repo of runtime.repos) {
    const prs = await runtime.adapter.listOpenPullRequests(repo);
    for (const pr of prs) {
      if (Date.parse(pr.updatedAt) < cutoff) stale.push(pr);
    }
  }
  return [
    {
      id: "label-stale-prs",
      name: "Label stale PRs",
      actions: stale.map((pr) => staleLabel(pr)),
    },
    {
      id: "comment-stale-prs",
      name: "Comment stale PRs",
      actions: stale.map((pr) => staleComment(runtime, pr)),
    },
  ];
}

export interface RunMaintenanceOptions {
  runId: string;
  deliveryId?: string;
  interruptAfter?: number;
}

/** Deliver or resume a maintenance run, persisting checkpoints into `state`. */
export async function runMaintenance(
  runtime: BotRuntime,
  state: DurableState,
  opts: RunMaintenanceOptions,
): Promise<MaintenanceReport> {
  const plan = await planMaintenance(runtime);
  const steps: MaintenanceStep[] = plan.map((spec) => ({
    id: spec.id,
    name: spec.name,
    run: (sink) => {
      for (const action of spec.actions) sink.emit(action);
    },
  }));

  const seedRuns = new Map(
    Object.entries(state.runs).map(([id, r]) => [
      id,
      { checkpoints: new Set(r.checkpoints), completed: r.completed },
    ]),
  );
  const seedDeliveries = new Map(Object.entries(state.deliveries));

  const sink = new ActionSink(runtime.policy.maxWritesPerRun);
  const scheduler = new MaintenanceScheduler(sink, {
    deliveries: seedDeliveries,
    runs: seedRuns,
  });
  scheduler.register(opts.runId, steps);

  const turn: TurnResult = opts.deliveryId !== undefined
    ? scheduler.deliver(
        { id: opts.deliveryId, runId: opts.runId },
        { interruptAfter: opts.interruptAfter },
      )
    : scheduler.advance(opts.runId, { interruptAfter: opts.interruptAfter });

  const summary = await applyActions({
    adapter: runtime.adapter,
    state,
    actions: sink.actions,
    dryRun: runtime.dryRun,
    log: runtime.log,
  });

  const snapshot = scheduler.snapshot();
  state.deliveries = snapshot.deliveries;
  state.runs = snapshot.runs;

  return {
    runId: opts.runId,
    deduped: turn.deduped,
    completed: turn.completed,
    interrupted: turn.interrupted,
    ranSteps: turn.ranSteps,
    emittedActions: sink.actions.length,
    appliedWrites: summary.appliedWrites,
    skippedWrites: summary.skippedWrites,
    dryRunActions: summary.dryRunActions,
  };
}
