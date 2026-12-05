#!/usr/bin/env node
/**
 * Patch Porter bin shim.
 *
 * The CLI implementation lives in `../src/cli.ts` (erasable TypeScript, run by
 * Node's native type stripping). This plain-JS shim re-invokes it with the
 * `--experimental-strip-types` flag so `patch-porter` works from a package
 * `bin` and on Node >= 22.6 (where type stripping is available but not yet
 * default).
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "src", "cli.ts");

const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", cli, ...process.argv.slice(2)],
  { stdio: "inherit" },
);

process.exit(result.status ?? (result.error ? 1 : 0));
