/**
 * Patch Porter CLI demo — the "normal supported entry point", end to end.
 *
 * Spawns the real CLI (`src/cli.ts`) as separate processes over the checked-in
 * fixtures in `./fixtures/` and asserts the lifecycle guarantees:
 *
 *   1. `--version` / `help` carry the unofficial-fork notice (branding).
 *   2. Triage labels + comments an in-scope PR (head validation passes).
 *   3. A stale head produces no write.
 *   4. A duplicate delivery emits one set of writes.
 *   5. An interrupted maintenance run resumes in a NEW process without repeats.
 *   6. `--dry-run` writes nothing.
 *
 * Every write goes to a per-scenario copy of the fixture forge-state JSON —
 * never to a real repository. Run with:
 *
 *     npm run smoke
 *
 * Expected output ends with "ALL CLI SCENARIOS PASSED".
 */

import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const fixturesDir = fileURLToPath(new URL("./fixtures", import.meta.url));

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string): RunResult {
  const res = spawnSync(
    process.execPath,
    ["--experimental-strip-types", cliPath, ...args],
    { cwd, encoding: "utf8" },
  );
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

async function freshScenario(root: string, name: string): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await copyFile(join(fixturesDir, "config.json"), join(dir, "config.json"));
  await copyFile(join(fixturesDir, "forge-state.json"), join(dir, "forge-state.json"));
  await copyFile(join(fixturesDir, "pr-event.json"), join(dir, "pr-event.json"));
  // The checked-in fixture dates are fixed; re-anchor them to "now" so the
  // demo's stale/fresh expectations hold on any run date. PR #42 is the fresh
  // triage subject; #99 and #100 are the stale maintenance subjects.
  const forgePath = join(dir, "forge-state.json");
  const forge = JSON.parse(await readFile(forgePath, "utf8"));
  for (const pr of Object.values(forge.prs) as { number: number; updatedAt: string }[]) {
    const ageDays = pr.number === 42 ? 1 : 30;
    pr.updatedAt = new Date(Date.now() - ageDays * 86_400_000).toISOString();
  }
  await writeFile(forgePath, JSON.stringify(forge, null, 2));
  return dir;
}

let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  — ${detail}`);
  if (!ok) failures += 1;
}

const root = await mkdtemp(join(tmpdir(), "patch-porter-cli-demo-"));

try {
  // 1. Branding: version + help carry the unofficial notice.
  {
    const v = runCli(["--version"], root);
    check(
      "--version carries the unofficial-fork notice",
      v.status === 0 && v.stdout.includes("patch-porter 0.1.0") && v.stdout.includes("unofficial fork of T3 Code"),
      v.stdout.trim().split("\n")[0] ?? "",
    );
    const h = runCli(["help"], root);
    check(
      "help carries the unofficial-fork notice",
      h.status === 0 && h.stdout.includes("UNOFFICIAL fork of T3 Code") && h.stdout.includes("Not affiliated"),
      h.stdout.includes("UNOFFICIAL fork of T3 Code") ? "notice present" : "notice missing",
    );
  }

  // 2. Triage an in-scope PR: label by size + DO-NOT-MERGE comment.
  {
    const dir = await freshScenario(root, "triage");
    const r = runCli(
      ["triage", "--config", "config.json", "--event", "pr-event.json", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"],
      dir,
    );
    const report = JSON.parse(r.stdout);
    const forge = JSON.parse(await readFile(join(dir, "forge-state.json"), "utf8"));
    check(
      "triage labels + comments an in-scope PR",
      r.status === 0 && report.stale === false && report.appliedWrites === 2 && forge.writes.length === 2,
      `stale=${report.stale} applied=${report.appliedWrites} writes=${forge.writes.length}`,
    );
  }

  // 3. Stale head: no write.
  {
    const dir = await freshScenario(root, "stale");
    const event = JSON.parse(await readFile(join(dir, "pr-event.json"), "utf8"));
    event.headSha = "0000000000000000000000000000000000000000";
    await writeFile(join(dir, "stale-event.json"), JSON.stringify(event));
    const r = runCli(
      ["triage", "--config", "config.json", "--event", "stale-event.json", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"],
      dir,
    );
    const report = JSON.parse(r.stdout);
    const forge = JSON.parse(await readFile(join(dir, "forge-state.json"), "utf8"));
    check(
      "stale head writes nothing",
      r.status === 0 && report.stale === true && forge.writes.length === 0,
      `stale=${report.stale} writes=${forge.writes.length}`,
    );
  }

  // 4. Duplicate delivery: one set of writes.
  {
    const dir = await freshScenario(root, "dedupe");
    const args = ["maintain", "--config", "config.json", "--run", "daily", "--delivery-id", "2026-12-05", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"];
    const first = JSON.parse(runCli(args, dir).stdout);
    const second = JSON.parse(runCli(args, dir).stdout);
    const forge = JSON.parse(await readFile(join(dir, "forge-state.json"), "utf8"));
    check(
      "duplicate delivery -> one set of writes",
      first.completed === true && first.appliedWrites === 4 && second.deduped === true && second.appliedWrites === 0 && forge.writes.length === 4,
      `first applied=${first.appliedWrites} second deduped=${second.deduped} writes=${forge.writes.length}`,
    );
  }

  // 5. Interrupted run resumes in a separate process, no repeats.
  {
    const dir = await freshScenario(root, "resume");
    const deliver = ["maintain", "--config", "config.json", "--run", "daily", "--delivery-id", "2026-12-06", "--interrupt-after", "1", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"];
    const interrupted = JSON.parse(runCli(deliver, dir).stdout);
    const resume = ["maintain", "--config", "config.json", "--run", "daily", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"];
    const resumed = JSON.parse(runCli(resume, dir).stdout);
    const forge = JSON.parse(await readFile(join(dir, "forge-state.json"), "utf8"));
    const labels = forge.writes.filter((w: { op: string }) => w.op === "label").length;
    const comments = forge.writes.filter((w: { op: string }) => w.op === "comment").length;
    check(
      "interrupted run resumes without repeating side effects",
      interrupted.interrupted === true && resumed.completed === true && labels === 2 && comments === 2 && forge.writes.length === 4,
      `labels=${labels} comments=${comments} writes=${forge.writes.length}`,
    );
  }

  // 6. Dry run writes nothing.
  {
    const dir = await freshScenario(root, "dryrun");
    const r = runCli(
      ["maintain", "--config", "config.json", "--run", "daily", "--delivery-id", "x", "--dry-run", "--adapter", "file", "--forge-state", "forge-state.json", "--state-dir", "state"],
      dir,
    );
    const report = JSON.parse(r.stdout);
    const forge = JSON.parse(await readFile(join(dir, "forge-state.json"), "utf8"));
    check(
      "dry run writes nothing",
      r.status === 0 && report.dryRunActions === 4 && report.appliedWrites === 0 && forge.writes.length === 0,
      `dryRunActions=${report.dryRunActions} writes=${forge.writes.length}`,
    );
  }

  console.log("");
  if (failures === 0) {
    console.log("ALL CLI SCENARIOS PASSED");
  } else {
    console.log(`${failures} CLI SCENARIO(S) FAILED`);
    process.exitCode = 1;
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
