/**
 * Durable state for Patch Porter bots.
 *
 * The engine's lifecycle guarantees (delivery dedupe, checkpoint/resume,
 * idempotent external writes) must survive a process restart. This module
 * defines the on-disk shape that makes that possible and two stores:
 *
 *   - `MemoryStateStore` — in-process only (used by fast unit tests).
 *   - `FileStateStore` — atomic JSON persistence (used by the CLI and the
 *     cross-process integration tests).
 *
 * `DurableState` holds:
 *   - `deliveries` — delivery id → run id, so a replayed delivery is deduped.
 *   - `runs` — per-run checkpoint (completed step ids) and a `completed` flag,
 *     so a resumed run skips already-run steps.
 *   - `appliedWrites` — idempotency keys already applied externally, so a
 *     retried action is not written twice even across processes.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface RunCheckpoint {
  completed: boolean;
  checkpoints: string[];
}

export interface DurableState {
  deliveries: Record<string, string>;
  runs: Record<string, RunCheckpoint>;
  appliedWrites: string[];
}

export function emptyState(): DurableState {
  return { deliveries: {}, runs: {}, appliedWrites: [] };
}

export interface StateStore {
  load(): Promise<DurableState>;
  save(state: DurableState): Promise<void>;
}

export class MemoryStateStore implements StateStore {
  private state: DurableState;
  constructor(seed?: DurableState) {
    this.state = seed ? structuredClone(seed) : emptyState();
  }
  async load(): Promise<DurableState> {
    return structuredClone(this.state);
  }
  async save(state: DurableState): Promise<void> {
    this.state = structuredClone(state);
  }
}

export class FileStateStore implements StateStore {
  private readonly filePath: string;
  constructor(filePath: string) {
    this.filePath = filePath;
  }
  async load(): Promise<DurableState> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return normalizeState(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw err;
    }
  }
  async save(state: DurableState): Promise<void> {
    const normalized = normalizeState(state);
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(normalized, null, 2), "utf8");
    await rename(tmp, this.filePath);
  }
}

function normalizeState(raw: unknown): DurableState {
  const s = (raw ?? {}) as Partial<DurableState>;
  const deliveries =
    s.deliveries && typeof s.deliveries === "object" ? s.deliveries : {};
  const runs = s.runs && typeof s.runs === "object" ? s.runs : {};
  const appliedWrites = Array.isArray(s.appliedWrites)
    ? s.appliedWrites.map(String)
    : [];
  return { deliveries, runs, appliedWrites };
}
