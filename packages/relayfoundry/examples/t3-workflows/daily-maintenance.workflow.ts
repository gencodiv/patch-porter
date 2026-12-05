/**
 * REFERENCE — daily-maintenance workflow (the "normal supported entry point").
 *
 * This file documents how the RelayFoundry maintenance engine is wired into a
 * T3 Code durable workflow. It is illustrative: it runs inside the T3 Code
 * server (`~/.t3/workflows/*.ts`), which injects the `T3`, `Effect` and
 * `Schema` globals and executes each step durably (checkpointed, resumable).
 * It is NOT runnable under plain `node`; run `../demo.ts` instead for a
 * self-contained demonstration of the same engine.
 *
 * The heavy lifting (dedupe, checkpoints, bounded writes) lives in the engine,
 * which IS unit-tested. The workflow is the declarative schedule + steps.
 */

// @ts-nocheck — T3/Effect/Schema are injected globals; not resolvable here.

const { workflow, daily } = T3;

workflow(
  "relayfoundry-daily-maintenance",
  { version: 1, payload: Tick, triggers: [daily("06:30")] },
  Effect.fn(function* (tick) {
    yield* title(`RelayFoundry maintenance ${tick.scheduledAt.slice(0, 10)}`);

    // Steps run in order and are checkpointed after each; a restart resumes
    // from the first unchecked step, so no side effect repeats.
    const report = yield* step("triage-stale-prs", () =>
      Effect.sync(() => {
        // Delegate to the tested engine:
        //   const sink = new ActionSink(policy.maxWritesPerRun);
        //   const scheduler = new MaintenanceScheduler(sink);
        //   scheduler.deliver({ id: tick.scheduledAt.slice(0, 10), runId: "triage" });
        return { prs: 0, comments: 0 };
      }),
    );

    return yield* stop(`triaged ${report.prs} PRs, wrote ${report.comments} comments`);
  }),
);
