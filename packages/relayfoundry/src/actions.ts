/**
 * Bounded external-action sink.
 *
 * RelayFoundry bots must never perform unbounded external writes (GitHub API
 * calls, comments, merges, labels). Every write goes through this sink, which
 * enforces two guarantees:
 *
 *   1. **Idempotency** — a repeated write with the same `idempotencyKey` is
 *      collapsed to a single emitted action (a retry cannot execute twice).
 *   2. **Bounded writes** — at most `maxActions` distinct writes are emitted;
 *      anything beyond the ceiling is refused.
 */

export interface ExternalAction {
  /** Write kind, e.g. "pr.merge", "pr.comment", "pr.label", "issue.close". */
  kind: string;
  /** Human-readable target, e.g. "gencodiv/relayfoundry#42". */
  target: string;
  /** Dedupe key. Identical keys collapse to one emitted action. */
  idempotencyKey: string;
  /** Extra audit fields; never used to authorize anything. */
  meta?: Record<string, unknown>;
}

export type EmitResult =
  | { ok: true; emitted: boolean }
  | { ok: false; reason: "limit-exceeded" };

export class ActionSink {
  private readonly seen = new Set<string>();
  private readonly emittedActions: ExternalAction[] = [];
  private readonly ceiling: number;
  private emittedCount = 0;

  constructor(maxActions: number) {
    if (!Number.isInteger(maxActions) || maxActions < 0) {
      throw new Error(`maxActions must be a non-negative integer, got ${maxActions}`);
    }
    this.ceiling = maxActions;
  }

  emit(action: ExternalAction): EmitResult {
    if (this.seen.has(action.idempotencyKey)) {
      return { ok: true, emitted: false };
    }
    if (this.emittedCount >= this.ceiling) {
      return { ok: false, reason: "limit-exceeded" };
    }
    this.seen.add(action.idempotencyKey);
    this.emittedActions.push(action);
    this.emittedCount += 1;
    return { ok: true, emitted: true };
  }

  get actions(): readonly ExternalAction[] {
    return this.emittedActions;
  }

  get count(): number {
    return this.emittedActions.length;
  }

  /** Distinct writes emitted so far. */
  get writeCount(): number {
    return this.emittedCount;
  }

  get limitReached(): boolean {
    return this.emittedCount >= this.ceiling;
  }
}
