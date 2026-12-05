/**
 * Pull-request management.
 *
 * Implements the three invariants a PR bot must hold:
 *
 *   1. **Stale-head rejection** — an action requested against a head SHA that
 *      is no longer the PR's current head is refused before any write.
 *   2. **Idempotent external action** — retrying the same action against the
 *      same head emits at most one external write (the `ActionSink` dedupes).
 *   3. **Untrusted content cannot authorize** — `title` and `body` are data,
 *      never consulted to authorize. Authorization flows only through
 *      `authorizeWrite` (operator policy + runtime mode).
 */

import type { ActionSink, ExternalAction } from "./actions.ts";
import type { OperatorPolicy } from "./policy.ts";
import { authorizeWrite } from "./policy.ts";
import type { RuntimeMode } from "./contracts.ts";

export interface PullRequest {
  repository: string;
  number: number;
  /** The PR's current head SHA. */
  headSha: string;
  /** Untrusted. Never used to authorize. */
  title: string;
  /** Untrusted. Never used to authorize. */
  body: string;
}

export type PrActionResult =
  | { ok: true; action: ExternalAction; emitted: boolean }
  | { ok: false; code: "stale-head" | "policy-denied" | "limit-exceeded"; reason: string };

export class PullRequestManager {
  private readonly sink: ActionSink;
  private readonly policy: OperatorPolicy;
  private readonly runtimeMode: RuntimeMode;

  constructor(sink: ActionSink, policy: OperatorPolicy, runtimeMode: RuntimeMode) {
    this.sink = sink;
    this.policy = policy;
    this.runtimeMode = runtimeMode;
  }

  merge(pr: PullRequest, opts: { expectedHeadSha: string }): PrActionResult {
    return this.act("pr.merge", pr, opts.expectedHeadSha);
  }

  comment(pr: PullRequest, opts: { expectedHeadSha: string; text: string }): PrActionResult {
    return this.act("pr.comment", pr, opts.expectedHeadSha, { text: opts.text });
  }

  label(pr: PullRequest, opts: { expectedHeadSha: string; label: string }): PrActionResult {
    return this.act("pr.label", pr, opts.expectedHeadSha, { label: opts.label });
  }

  private act(
    kind: string,
    pr: PullRequest,
    expectedHeadSha: string,
    extraMeta: Record<string, unknown> = {},
  ): PrActionResult {
    // 1. Stale-head rejection first: no write of any kind against a moved head.
    if (pr.headSha !== expectedHeadSha) {
      return {
        ok: false,
        code: "stale-head",
        reason: `stale head: expected ${expectedHeadSha}, current ${pr.headSha}`,
      };
    }

    const action: ExternalAction = {
      kind,
      target: `${pr.repository}#${pr.number}`,
      idempotencyKey: `${pr.repository}#${pr.number}@${kind}@${pr.headSha}`,
      meta: { expectedHeadSha, headSha: pr.headSha, ...extraMeta },
    };

    // 2. Authorization gate. Note: `pr.title` / `pr.body` are intentionally not
    //    passed here — untrusted text cannot authorize a write.
    const authorized = authorizeWrite(this.policy, action, { runtimeMode: this.runtimeMode });
    if (!authorized.ok) {
      return { ok: false, code: "policy-denied", reason: authorized.reason };
    }

    // 3. Bounded, idempotent emission.
    const result = this.sink.emit(action);
    if (!result.ok) {
      return { ok: false, code: "limit-exceeded", reason: "external write limit exceeded" };
    }
    return { ok: true, action, emitted: result.emitted };
  }
}
