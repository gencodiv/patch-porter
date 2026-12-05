/**
 * REFERENCE — PR-triage workflow (the "normal supported entry point").
 *
 * Documents wiring the PR manager into a T3 Code durable workflow triggered by
 * pull-request events. Illustrative only: runs inside the T3 Code server.
 * The stale-head and idempotency invariants are enforced by the engine, which
 * is unit-tested; this file shows the declarative trigger + steps.
 */

// @ts-nocheck — T3/Effect/Schema are injected globals; not resolvable here.

const { workflow, pullRequests, step, stop, title } = T3;

workflow(
  "relayfoundry-pr-triage",
  { version: 1, payload: PullRequest, triggers: [pullRequests.onOpen()] },
  Effect.fn(function* (pr) {
    yield* title(`Triage PR #${pr.number}`);

    yield* step("label-by-size", () =>
      Effect.sync(() => {
        // const manager = new PullRequestManager(sink, policy, "auto-accept-edits");
        // manager.label(pr, { expectedHeadSha: pr.headSha, label: "size/m" });
      }),
    );

    if (pr.body.includes("DO NOT MERGE")) {
      return yield* stop("blocked by author");
    }
    return yield* stop("labeled");
  }),
);
