/**
 * Forge adapter boundary.
 *
 * Patch Porter never talks to a Git host directly from the engine. Every read
 * and write goes through a `ForgeAdapter`, so the same code path serves:
 *
 *   - `HttpForgeAdapter`   — the production adapter (GitHub REST v3).
 *   - `FileForgeAdapter`   — a fixture adapter backed by a JSON file, used by
 *     the integration tests so no test ever writes to a real repository.
 *
 * `ScopedForgeAdapter` wraps either and enforces the operator-configured repo
 * allowlist: any call for a repository outside `repos` throws
 * `ScopeViolationError` before the inner adapter is touched. This is the
 * "explicit repo-limited mutations" guarantee.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface PullRequestInfo {
  repository: string;
  number: number;
  headSha: string;
  title: string;
  body: string;
  state: "open" | "closed";
  /** ISO-8601 timestamp of the last update; used for stale detection. */
  updatedAt: string;
  labels: string[];
}

export type WriteOp =
  | { op: "comment"; repository: string; number: number; body: string; idempotencyKey: string }
  | { op: "label"; repository: string; number: number; labels: string[]; idempotencyKey: string }
  | { op: "close"; repository: string; number: number; idempotencyKey: string }
  | { op: "merge"; repository: string; number: number; expectedHeadSha: string; idempotencyKey: string }
  | { op: "deleteBranch"; repository: string; branch: string; idempotencyKey: string }
  | { op: "createPullRequest"; repository: string; base: string; head: string; title: string; body: string; idempotencyKey: string };

export interface ForgeAdapter {
  getPullRequest(repository: string, number: number): Promise<PullRequestInfo>;
  listOpenPullRequests(repository: string): Promise<PullRequestInfo[]>;
  applyWrite(op: WriteOp): Promise<void>;
}

export class ScopeViolationError extends Error {
  readonly repository: string;
  readonly allowed: readonly string[];
  constructor(repository: string, allowed: readonly string[]) {
    super(
      `repository "${repository}" is outside the configured scope (allowed: ${allowed.join(", ")})`,
    );
    this.name = "ScopeViolationError";
    this.repository = repository;
    this.allowed = allowed;
  }
}

export class ForgeNotFoundError extends Error {
  readonly repository: string;
  readonly number: number;
  constructor(repository: string, number: number) {
    super(`pull request ${repository}#${number} not found`);
    this.name = "ForgeNotFoundError";
    this.repository = repository;
    this.number = number;
  }
}

export class ScopedForgeAdapter implements ForgeAdapter {
  private readonly inner: ForgeAdapter;
  private readonly repos: readonly string[];
  constructor(inner: ForgeAdapter, repos: readonly string[]) {
    this.inner = inner;
    this.repos = repos;
  }
  private assertScope(repository: string): void {
    if (!this.repos.includes(repository)) {
      throw new ScopeViolationError(repository, this.repos);
    }
  }
  async getPullRequest(repository: string, number: number): Promise<PullRequestInfo> {
    this.assertScope(repository);
    return this.inner.getPullRequest(repository, number);
  }
  async listOpenPullRequests(repository: string): Promise<PullRequestInfo[]> {
    this.assertScope(repository);
    return this.inner.listOpenPullRequests(repository);
  }
  async applyWrite(op: WriteOp): Promise<void> {
    this.assertScope(op.repository);
    await this.inner.applyWrite(op);
  }
}

export interface ForgeState {
  /** PRs keyed by `"owner/name#number"`. */
  prs: Record<string, PullRequestInfo>;
  /** Append-only, deduped by `idempotencyKey`. */
  writes: WriteOp[];
  /** `"owner/name#branch"` entries for deleted branches. */
  deletedBranches: string[];
}

function prKey(repository: string, number: number): string {
  return `${repository}#${number}`;
}

function emptyForgeState(): ForgeState {
  return { prs: {}, writes: [], deletedBranches: [] };
}

function normalizeForgeState(raw: unknown): ForgeState {
  const s = (raw ?? {}) as Partial<ForgeState>;
  return {
    prs: s.prs && typeof s.prs === "object" ? s.prs : {},
    writes: Array.isArray(s.writes) ? s.writes : [],
    deletedBranches: Array.isArray(s.deletedBranches) ? s.deletedBranches : [],
  };
}

/**
 * Fixture adapter: reads PR state from a JSON file and records writes into it.
 * Writes are idempotent by `idempotencyKey` — a repeated key is a no-op — so
 * the fixture itself models the "one external write per idempotency key"
 * guarantee the production host must provide.
 */
export class FileForgeAdapter implements ForgeAdapter {
  private readonly filePath: string;
  private readonly state: ForgeState;
  private constructor(filePath: string, state: ForgeState) {
    this.filePath = filePath;
    this.state = state;
  }

  static async load(filePath: string, seed?: ForgeState): Promise<FileForgeAdapter> {
    let state: ForgeState;
    try {
      const raw = await readFile(filePath, "utf8");
      state = normalizeForgeState(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        state = seed ? structuredClone(seed) : emptyForgeState();
      } else {
        throw err;
      }
    }
    return new FileForgeAdapter(filePath, state);
  }

  async getPullRequest(repository: string, number: number): Promise<PullRequestInfo> {
    const pr = this.state.prs[prKey(repository, number)];
    if (pr === undefined) throw new ForgeNotFoundError(repository, number);
    return structuredClone(pr);
  }

  async listOpenPullRequests(repository: string): Promise<PullRequestInfo[]> {
    return Object.values(this.state.prs)
      .filter((p) => p.repository === repository && p.state === "open")
      .map((p) => structuredClone(p));
  }

  async applyWrite(op: WriteOp): Promise<void> {
    if (this.state.writes.some((w) => w.idempotencyKey === op.idempotencyKey)) {
      return; // idempotent: a repeated write is a no-op
    }
    this.state.writes.push(structuredClone(op));
    if (
      op.op === "comment" ||
      op.op === "label" ||
      op.op === "close" ||
      op.op === "merge"
    ) {
      const pr = this.state.prs[prKey(op.repository, op.number)];
      if (pr !== undefined) {
        if (op.op === "label") {
          pr.labels = [...new Set([...pr.labels, ...op.labels])];
        }
        if (op.op === "close" || op.op === "merge") {
          pr.state = "closed";
        }
      }
    }
    if (op.op === "deleteBranch") {
      this.state.deletedBranches.push(`${op.repository}#${op.branch}`);
    }
    await this.persist();
  }

  get writes(): readonly WriteOp[] {
    return this.state.writes;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2), "utf8");
    await rename(tmp, this.filePath);
  }
}

export interface HttpForgeAdapterOptions {
  token?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Production GitHub REST adapter. Never used by the tests. */
export class HttpForgeAdapter implements ForgeAdapter {
  private readonly token: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpForgeAdapterOptions = {}) {
    this.token =
      opts.token ??
      process.env.PATCH_PORTER_GITHUB_TOKEN ??
      process.env.GITHUB_TOKEN;
    this.baseUrl = (
      opts.baseUrl ??
      process.env.PATCH_PORTER_GITHUB_API ??
      "https://api.github.com"
    ).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "patch-porter",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `GitHub ${method} ${path} failed: ${res.status} ${res.statusText}`,
      );
    }
    if (res.status === 204) return undefined;
    return res.json();
  }

  async getPullRequest(repository: string, number: number): Promise<PullRequestInfo> {
    const data = await this.request("GET", `/repos/${repository}/pulls/${number}`);
    return mapPullRequest(data, repository);
  }

  async listOpenPullRequests(repository: string): Promise<PullRequestInfo[]> {
    const data = await this.request(
      "GET",
      `/repos/${repository}/pulls?state=open&per_page=100`,
    );
    return (data as any[]).map((d) => mapPullRequest(d, repository));
  }

  async applyWrite(op: WriteOp): Promise<void> {
    switch (op.op) {
      case "comment":
        await this.request("POST", `/repos/${op.repository}/issues/${op.number}/comments`, {
          body: op.body,
        });
        return;
      case "label":
        await this.request("POST", `/repos/${op.repository}/issues/${op.number}/labels`, {
          labels: op.labels,
        });
        return;
      case "close":
        await this.request("PATCH", `/repos/${op.repository}/pulls/${op.number}`, {
          state: "closed",
        });
        return;
      case "merge":
        await this.request("PUT", `/repos/${op.repository}/pulls/${op.number}/merge`, {
          sha: op.expectedHeadSha,
        });
        return;
      case "deleteBranch":
        await this.request(
          "DELETE",
          `/repos/${op.repository}/git/refs/heads/${encodeURIComponent(op.branch)}`,
        );
        return;
      case "createPullRequest":
        await this.request("POST", `/repos/${op.repository}/pulls`, {
          title: op.title,
          body: op.body,
          head: op.head,
          base: op.base,
        });
        return;
    }
  }
}

function mapPullRequest(d: any, repository: string): PullRequestInfo {
  return {
    repository,
    number: d.number,
    headSha: d.head?.sha ?? "",
    title: d.title ?? "",
    body: d.body ?? "",
    state: d.state === "closed" ? "closed" : "open",
    updatedAt: d.updated_at ?? new Date(0).toISOString(),
    labels: ((d.labels ?? []) as any[])
      .map((l) => (typeof l === "string" ? l : l.name))
      .filter(Boolean) as string[],
  };
}
