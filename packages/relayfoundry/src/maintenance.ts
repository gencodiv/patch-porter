/**
 * Daily-maintenance scheduler.
 *
 * The two lifecycle guarantees a maintenance bot must hold:
 *
 *   1. **Duplicate delivery → one run** — a trigger (webhook delivery, daily
 *      tick) that arrives more than once must not start a second run or emit a
 *      second set of external actions. Delivery ids are deduped.
 *   2. **Interrupted-run recovery** — a run is checkpointed after each step.
 *      If the process dies mid-run and resumes, already-checkpointed steps are
 *      skipped, so each step's side effects happen exactly once.
 *
 * Steps are plain data (a name plus a `run(sink)` function). This mirrors
 * upstream's doctrine: bot prompts/steps are data, not new scheduler code, and
 * the durability comes from checkpoints rather than bespoke state.
 */

import type { ActionSink } from "./actions.ts";

export interface MaintenanceStep {
  id: string;
  name: string;
  /** Performs the step's work; may emit external actions through `sink`. */
  run: (sink: ActionSink) => void;
}

export interface Delivery {
  /** Dedupe key, e.g. a webhook delivery id or a daily `YYYY-MM-DD`. */
  id: string;
  /** The run this delivery is bound to. */
  runId: string;
}

export type TurnResult = {
  deduped: boolean;
  runId: string;
  /** Steps that actually executed during this turn. */
  ranSteps: string[];
  /** External actions emitted during this turn. */
  actionsEmittedThisTurn: number;
  completed: boolean;
  interrupted: boolean;
};

interface RunState {
  steps: MaintenanceStep[];
  checkpoints: Set<string>;
  completed: boolean;
}

/** Seed data used to reconstruct a scheduler from durable state. */
export interface SchedulerSeed {
  deliveries?: ReadonlyMap<string, string>;
  runs?: ReadonlyMap<string, { checkpoints: ReadonlySet<string>; completed: boolean }>;
}

export interface SchedulerSnapshot {
  deliveries: Record<string, string>;
  runs: Record<string, { checkpoints: string[]; completed: boolean }>;
}

export class MaintenanceScheduler {
  private readonly sink: ActionSink;
  private readonly deliveries = new Map<string, string>();
  private readonly runs = new Map<string, RunState>();

  constructor(sink: ActionSink, seed?: SchedulerSeed) {
    this.sink = sink;
    if (seed?.deliveries) {
      for (const [k, v] of seed.deliveries) this.deliveries.set(k, v);
    }
    if (seed?.runs) {
      for (const [k, v] of seed.runs) {
        this.runs.set(k, {
          steps: [],
          checkpoints: new Set(v.checkpoints),
          completed: v.completed,
        });
      }
    }
  }

  register(runId: string, steps: MaintenanceStep[]): void {
    const existing = this.runs.get(runId);
    if (existing !== undefined) {
      // Preserve durable checkpoints while (re)attaching this invocation's steps.
      this.runs.set(runId, {
        steps,
        checkpoints: existing.checkpoints,
        completed: existing.completed,
      });
      return;
    }
    this.runs.set(runId, { steps, checkpoints: new Set(), completed: false });
  }

  /** Serialize deliveries + checkpoints for durable persistence. */
  snapshot(): SchedulerSnapshot {
    const deliveries: Record<string, string> = Object.fromEntries(this.deliveries);
    const runs: Record<string, { checkpoints: string[]; completed: boolean }> = {};
    for (const [id, run] of this.runs) {
      runs[id] = { checkpoints: [...run.checkpoints], completed: run.completed };
    }
    return { deliveries, runs };
  }

  /**
   * Handle one scheduled delivery. A duplicate `delivery.id` is ignored and
   * emits nothing; otherwise the bound run advances from its checkpoint.
   */
  deliver(delivery: Delivery, opts: { interruptAfter?: number } = {}): TurnResult {
    if (this.deliveries.has(delivery.id)) {
      return {
        deduped: true,
        runId: delivery.runId,
        ranSteps: [],
        actionsEmittedThisTurn: 0,
        completed: false,
        interrupted: false,
      };
    }
    this.deliveries.set(delivery.id, delivery.runId);
    if (!this.runs.has(delivery.runId)) {
      this.register(delivery.runId, []);
    }
    return this.advance(delivery.runId, opts);
  }

  /** Advance a run from its checkpoint, optionally interrupting after N steps. */
  advance(runId: string, opts: { interruptAfter?: number } = {}): TurnResult {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new Error(`unknown maintenance run: ${runId}`);
    }
    if (run.completed) {
      return {
        deduped: false,
        runId,
        ranSteps: [],
        actionsEmittedThisTurn: 0,
        completed: true,
        interrupted: false,
      };
    }

    const startCount = this.sink.count;
    const ranSteps: string[] = [];
    let executed = 0;

    for (const step of run.steps) {
      if (run.checkpoints.has(step.id)) continue;
      step.run(this.sink);
      run.checkpoints.add(step.id);
      ranSteps.push(step.id);
      executed += 1;
      if (opts.interruptAfter !== undefined && executed >= opts.interruptAfter) {
        return {
          deduped: false,
          runId,
          ranSteps,
          actionsEmittedThisTurn: this.sink.count - startCount,
          completed: false,
          interrupted: true,
        };
      }
    }

    run.completed = true;
    return {
      deduped: false,
      runId,
      ranSteps,
      actionsEmittedThisTurn: this.sink.count - startCount,
      completed: true,
      interrupted: false,
    };
  }

  /** Whether a delivery id has already been handled. */
  hasDelivery(id: string): boolean {
    return this.deliveries.has(id);
  }

  /** Whether a run has completed all of its steps. */
  isCompleted(runId: string): boolean {
    return this.runs.get(runId)?.completed ?? false;
  }
}
