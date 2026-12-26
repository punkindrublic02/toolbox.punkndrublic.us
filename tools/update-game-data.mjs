import { mkdirSync, copyFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const loaderDir = join(root, "tools", "stfc.space");
const dataDir = join(root, "tools", "data");
const target = join(root, "game-data", "all.json");

const run = spawnSync(process.execPath, ["src/index.js"], {
  cwd: loaderDir,
  stdio: "inherit",
  env: {
    ...process.env,
    STFC_DETAIL_CONCURRENCY: process.env.STFC_DETAIL_CONCURRENCY ?? "24",
  },
});

if (run.status !== 0) {
  process.exit(run.status ?? 1);
}

const latest = readdirSync(dataDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const allJson = join(dataDir, entry.name, "all.json");
    try {
      return {
        version: entry.name,
        allJson,
        mtimeMs: statSync(allJson).mtimeMs,
      };
    } catch {
      return undefined;
    }
  })
  .filter(Boolean)
  .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];

if (!latest) {
  throw new Error(`No generated all.json found under ${dataDir}`);
}

mkdirSync(dirname(target), {recursive: true});
copyFileSync(latest.allJson, target);
console.log(`Copied ${latest.version}/all.json to game-data/all.json`);

const registry = spawnSync(process.execPath, ["tools/replay-registry.mjs", target], {cwd:root,stdio:"inherit"});
if (registry.status !== 0) process.exit(registry.status ?? 1);

const sync = spawnSync(process.execPath, ["tools/sync-entities-db.mjs", target], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});

if (sync.status !== 0) {
  process.exit(sync.status ?? 1);
}
