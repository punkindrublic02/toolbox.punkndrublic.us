import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env");

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const [key, ...rest] = line.split("=");
    if (process.env[key] === undefined || key === "STFC_DB_PATH" || key === "STFC_PARSED_DB_PATH") {
      process.env[key] = rest.join("=").trim().replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv(envPath);

const args = new Set(process.argv.slice(2));
const dbPath = path.resolve(process.env.STFC_DB_PATH ?? "data/combatlogs.db");
const backupDir = path.resolve(process.env.STFC_DB_BACKUP_DIR ?? "backups");
const maxLiveGb = Number(process.env.STFC_DB_MAX_LIVE_GB ?? "20");
const maxLiveBytes = Math.max(1, maxLiveGb) * 1024 ** 3;
const pruneSafety = Math.min(0.98, Math.max(0.5, Number(process.env.STFC_DB_PRUNE_SAFETY_RATIO ?? "0.92")));
const maxBackupMinutes = Math.max(5, Number(process.env.STFC_DB_BACKUP_MAX_MINUTES ?? "480"));
const backupPagesPerStep = Math.max(1, Number(process.env.STFC_DB_BACKUP_PAGES_PER_STEP ?? "50000"));
const backupSleepSeconds = Math.max(0, Number(process.env.STFC_DB_BACKUP_SLEEP_SECONDS ?? "0"));
const backupEngine = (process.env.STFC_DB_BACKUP_ENGINE ?? "python").toLowerCase();
const minLiveEvents = Math.max(0, Number(process.env.STFC_DB_MIN_LIVE_EVENTS ?? "0"));
const maxPrunePasses = Math.max(1, Number(process.env.STFC_DB_MAX_PRUNE_PASSES ?? "6"));
const backupOnly = args.has("--backup-only");
const pruneOnly = args.has("--prune-only");
const dryRun = args.has("--dry-run");
const skipVacuum = args.has("--skip-vacuum");
const skipBackupCheckpoint = args.has("--skip-backup-checkpoint");

function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function fileSize(filePath) {
  return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
}

function liveDatabaseBytes() {
  return fileSize(dbPath) + fileSize(`${dbPath}-wal`) + fileSize(`${dbPath}-shm`);
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  return `${bytes} bytes`;
}

function writeManifest(entry) {
  fs.mkdirSync(backupDir, { recursive: true });
  const manifestPath = path.join(backupDir, "manifest.jsonl");
  fs.appendFileSync(manifestPath, `${JSON.stringify(entry)}\n`, "utf8");
}

async function backupDatabase(db) {
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `combatlogs-${nowStamp()}.db`);
  if (dryRun) {
    console.log(`[dry-run] Would backup ${dbPath} -> ${backupPath}`);
    return { backupPath, backupBytes: 0, dryRun: true };
  }

  if (!skipBackupCheckpoint) {
    console.log("[backup] Checkpointing live WAL before backup.");
    db.pragma("wal_checkpoint(PASSIVE)");
  }

  console.log(`[backup] Starting SQLite online backup -> ${backupPath}`);
  const startedAt = Date.now();

  if (backupEngine === "python") {
    const helperPath = path.join(root, "tools", "sqlite-online-backup.py");
    const result = spawnSync("python", [
      helperPath,
      dbPath,
      backupPath,
      String(maxBackupMinutes),
      String(backupPagesPerStep),
      String(backupSleepSeconds),
    ], {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
    });

    if (result.error) {
      throw result.error;
    }

    if (result.status !== 0) {
      throw new Error(`Python SQLite backup failed with exit code ${result.status}`);
    }
  } else {
    let lastLogAt = 0;
    await db.backup(backupPath, {
      progress({ totalPages, remainingPages }) {
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs > maxBackupMinutes * 60_000) {
          throw new Error(`Backup exceeded ${maxBackupMinutes} minutes; partial file left at ${backupPath}`);
        }

        if (Date.now() - lastLogAt > 10_000 || remainingPages === 0) {
          const copiedPages = totalPages - remainingPages;
          const percent = totalPages > 0 ? ((copiedPages / totalPages) * 100).toFixed(1) : "0.0";
          console.log(`[backup] ${percent}% (${copiedPages}/${totalPages} pages)`);
          lastLogAt = Date.now();
        }

        return 500;
      },
    });
  }

  console.log(`[backup] Finished in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`);
  const backupBytes = fileSize(backupPath);
  if (backupBytes <= 0) {
    throw new Error(`Backup finished but produced an empty file: ${backupPath}`);
  }

  const entry = {
    created_at: new Date().toISOString(),
    source_db: dbPath,
    backup_db: backupPath,
    backup_bytes: backupBytes,
  };
  writeManifest(entry);
  console.log(`[backup] ${backupPath} (${formatBytes(backupBytes)})`);
  return entry;
}

function eventIdTables(db) {
  const tables = db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
      AND name != 'stfc_events'
      AND name != 'api_clients'
      AND name != 'ai_request_log'
    ORDER BY name
  `).all();

  return tables
    .filter((table) => db.prepare(`PRAGMA table_info(${JSON.stringify(table.name)})`).all().some((col) => col.name === "event_id"))
    .map((table) => table.name);
}

function pruneOnce(db, beforeBytes, pass) {
  const totalEvents = db.prepare("SELECT COUNT(*) AS n FROM stfc_events").get().n;
  if (beforeBytes <= maxLiveBytes) {
    return {
      skipped: true,
      reason: `live database is already below ${formatBytes(maxLiveBytes)}`,
      totalEvents,
    };
  }

  if (totalEvents <= 0) {
    return { skipped: true, reason: "no stfc_events rows to prune", totalEvents };
  }

  if (totalEvents <= minLiveEvents) {
    return {
      skipped: true,
      reason: `event count ${totalEvents} is already at or below STFC_DB_MIN_LIVE_EVENTS=${minLiveEvents}`,
      totalEvents,
      minLiveEvents,
    };
  }

  const estimatedKeepRows = Math.floor(totalEvents * (maxLiveBytes / beforeBytes) * pruneSafety);
  const keepRows = Math.max(minLiveEvents, Math.min(totalEvents - 1, estimatedKeepRows));
  const cutoff = db.prepare(`
    SELECT MIN(id) AS cutoff_id
    FROM (
      SELECT id
      FROM stfc_events
      ORDER BY id DESC
      LIMIT ?
    )
  `).get(keepRows).cutoff_id;

  if (!cutoff) {
    return { skipped: true, reason: "could not calculate prune cutoff", totalEvents, keepRows, pass };
  }

  const pruneCount = db.prepare("SELECT COUNT(*) AS n FROM stfc_events WHERE id < ?").get(cutoff).n;
  if (pruneCount <= 0) {
    return { skipped: true, reason: "calculated cutoff would not prune rows", totalEvents, keepRows, cutoff, pass };
  }

  if (dryRun) {
    console.log(`[dry-run] Would prune ${pruneCount} oldest events below id ${cutoff}; keep newest ${keepRows}.`);
    return { dryRun: true, totalEvents, keepRows, cutoff, pruneCount, pass };
  }

  const childTables = eventIdTables(db);
  console.log(`[prune] Pass ${pass}: pruning ${pruneCount} oldest events below id ${cutoff}; keeping newest ${keepRows}.`);
  const deleteTransaction = db.transaction(() => {
    db.prepare("DROP TABLE IF EXISTS temp.stfc_maintenance_prune_ids").run();
    db.prepare("CREATE TEMP TABLE stfc_maintenance_prune_ids (event_id INTEGER PRIMARY KEY)").run();
    db.prepare("INSERT INTO temp.stfc_maintenance_prune_ids SELECT id FROM stfc_events WHERE id < ?").run(cutoff);

    for (const table of childTables) {
      db.prepare(`
        DELETE FROM ${JSON.stringify(table)}
        WHERE event_id IN (SELECT event_id FROM temp.stfc_maintenance_prune_ids)
      `).run();
    }

    db.prepare("DELETE FROM stfc_events WHERE id IN (SELECT event_id FROM temp.stfc_maintenance_prune_ids)").run();
    const hasBattleTags = db.prepare(`
      SELECT 1 AS found
      FROM sqlite_master
      WHERE type = 'table' AND name = 'stfc_battle_tags'
    `).get()?.found;
    if (hasBattleTags) {
      db.prepare("DELETE FROM stfc_battle_tags WHERE event_id NOT IN (SELECT id FROM stfc_events)").run();
    }
    db.prepare("DELETE FROM parser_state").run();
    db.prepare("DROP TABLE IF EXISTS temp.stfc_maintenance_prune_ids").run();
  });

  deleteTransaction();
  db.pragma("wal_checkpoint(TRUNCATE)");
  const afterDeleteBytes = liveDatabaseBytes();

  if (!skipVacuum) {
    console.log(`[prune] Pass ${pass}: vacuuming live database to reclaim disk space. This can take a while.`);
    db.exec("VACUUM");
    db.pragma("wal_checkpoint(TRUNCATE)");
  }

  const afterBytes = liveDatabaseBytes();
  return {
    pass,
    totalEvents,
    keepRows,
    cutoff,
    prunedEvents: pruneCount,
    childTables,
    beforeBytes,
    afterDeleteBytes,
    afterBytes,
  };
}

function pruneDatabase(db, beforeBytes) {
  const passes = [];
  let currentBytes = beforeBytes;

  for (let pass = 1; pass <= maxPrunePasses; pass += 1) {
    const result = pruneOnce(db, currentBytes, pass);
    passes.push(result);

    if (result.dryRun) {
      return {
        dryRun: true,
        complete: null,
        reason: "dry run only; live size is unchanged until prune runs without --dry-run",
        beforeBytes,
        afterBytes: currentBytes,
        passes,
      };
    }

    if (result.skipped) {
      return {
        complete: currentBytes <= maxLiveBytes,
        beforeBytes,
        afterBytes: currentBytes,
        passes,
      };
    }

    currentBytes = result.afterBytes ?? liveDatabaseBytes();
    if (currentBytes <= maxLiveBytes) {
      return {
        complete: true,
        beforeBytes,
        afterBytes: currentBytes,
        passes,
      };
    }

    if (pass < maxPrunePasses) {
      console.log(`[prune] Still above target after pass ${pass}: ${formatBytes(currentBytes)} > ${formatBytes(maxLiveBytes)}. Continuing.`);
    }
  }

  return {
    complete: false,
    reason: `still above target after ${maxPrunePasses} prune pass(es)`,
    beforeBytes,
    afterBytes: currentBytes,
    passes,
  };
}

async function main() {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }

  console.log(`[db] ${dbPath}`);
  console.log(`[backup-dir] ${backupDir}`);
  console.log(`[max-live] ${formatBytes(maxLiveBytes)}`);
  console.log(`[max-backup-time] ${maxBackupMinutes} minutes`);
  console.log(`[backup-engine] ${backupEngine}`);
  console.log(`[backup-pages-per-step] ${backupPagesPerStep}`);
  console.log(`[backup-sleep-seconds] ${backupSleepSeconds}`);
  console.log(`[min-live-events] ${minLiveEvents}`);
  console.log(`[max-prune-passes] ${maxPrunePasses}`);

  const db = new Database(dbPath);
  db.pragma("busy_timeout = 30000");
  db.pragma("foreign_keys = ON");

  try {
    db.pragma("wal_checkpoint(PASSIVE)");
    const beforeBytes = liveDatabaseBytes();
    console.log(`[size-before] ${formatBytes(beforeBytes)}`);

    let backup = null;
    if (!pruneOnly) {
      backup = await backupDatabase(db);
    }

    let prune = null;
    if (!backupOnly) {
      prune = pruneDatabase(db, beforeBytes);
      console.log(`[prune] ${JSON.stringify({
        ...prune,
        beforeBytes: prune?.beforeBytes ? formatBytes(prune.beforeBytes) : undefined,
        afterDeleteBytes: prune?.afterDeleteBytes ? formatBytes(prune.afterDeleteBytes) : undefined,
        afterBytes: prune?.afterBytes ? formatBytes(prune.afterBytes) : undefined,
      }, null, 2)}`);
    }

    const afterBytes = fileSize(dbPath);
    const afterLiveBytes = liveDatabaseBytes();
    console.log(`[size-after-db] ${formatBytes(afterBytes)}`);
    console.log(`[size-after-live] ${formatBytes(afterLiveBytes)}`);
    writeManifest({
      created_at: new Date().toISOString(),
      action: backupOnly ? "backup" : pruneOnly ? "prune" : "backup_and_prune",
      source_db: dbPath,
      max_live_bytes: maxLiveBytes,
      before_bytes: beforeBytes,
      after_bytes: afterLiveBytes,
      backup,
      prune,
    });
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
