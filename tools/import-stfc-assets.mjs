import Database from "better-sqlite3";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import fetch from "node-fetch";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function argValue(name) {
  const index = args.indexOf(name);
  if (index >= 0) return args[index + 1] ?? null;
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

function hasArg(name) {
  return args.includes(name);
}

function loadDotEnv(filePath) {
  if (!existsSync(filePath)) return;

  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex <= 0) continue;

    const key = trimmed.slice(0, equalsIndex).trim();
    let value = trimmed.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(uss|u s s|the)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function folderForType(type) {
  return type === "ship" ? "ships" : "officers";
}

function extensionForPath(path) {
  const ext = extname(path).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".webp"].includes(ext) ? ext : ".png";
}

function listFiles(folder) {
  const out = [];
  for (const entry of readdirSync(folder)) {
    const fullPath = join(folder, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      out.push(...listFiles(fullPath));
    } else if (/\.(png|jpe?g|webp)$/i.test(entry)) {
      out.push(fullPath);
    }
  }
  return out;
}

function loadManifest(filePath) {
  const text = readFileSync(filePath, "utf8").trim();
  if (!text) return [];

  if (filePath.toLowerCase().endsWith(".json")) {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : parsed.assets ?? [];
  }

  const [headerLine, ...lines] = text.split(/\r?\n/);
  const headers = headerLine.split(",").map((header) => header.trim());
  return lines
    .map((line) => {
      const values = line.split(",").map((value) => value.trim());
      return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
    })
    .filter((row) => row.entity_type && (row.url || row.local_path || row.path));
}

function buildAssetLookup(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const refs = db.prepare(`
    SELECT entity_type, entity_id, display_name, art_id, local_path
    FROM stfc_asset_refs
    WHERE entity_type IN ('officer', 'ship')
  `).all();
  db.close();

  const byArtId = new Map();
  const byName = new Map();

  for (const ref of refs) {
    if (ref.art_id !== null && ref.art_id !== undefined) {
      byArtId.set(`${ref.entity_type}:${ref.art_id}`, ref);
      byArtId.set(String(ref.art_id), ref);
    }
    const key = normalize(ref.display_name);
    if (key) byName.set(key, ref);
  }

  return { refs, byArtId, byName };
}

function matchLocalFile(filePath, lookup) {
  const name = basename(filePath, extname(filePath));
  const folderName = normalize(basename(dirname(filePath)));
  const typeHint = folderName.includes("ship") ? "ship" : folderName.includes("officer") ? "officer" : null;
  const numeric = name.match(/\d+/)?.[0] ?? null;

  if (numeric) {
    const typed = typeHint ? lookup.byArtId.get(`${typeHint}:${numeric}`) : null;
    if (typed) return typed;
    const untyped = lookup.byArtId.get(numeric);
    if (untyped) return untyped;
  }

  return lookup.byName.get(normalize(name)) ?? null;
}

async function copyAsset(sourcePath, ref, cacheRoot) {
  const folder = folderForType(ref.entity_type);
  const ext = extensionForPath(sourcePath);
  const target = join(cacheRoot, folder, `${ref.art_id}${ext}`);
  mkdirSync(dirname(target), { recursive: true });
  await copyFile(sourcePath, target);

  if (ext !== ".png") {
    console.warn(`[asset] Imported ${basename(sourcePath)} as ${target}. Browser support is OK, but PNG filenames are preferred.`);
  }

  return target;
}

async function downloadAsset(url, ref, cacheRoot) {
  const folder = folderForType(ref.entity_type);
  const ext = extensionForPath(new URL(url).pathname);
  const target = join(cacheRoot, folder, `${ref.art_id}${ext}`);
  mkdirSync(dirname(target), { recursive: true });

  const response = await fetch(url, {
    headers: {
      "User-Agent": "STFC Toolbox local asset cache",
    },
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed ${response.status} ${response.statusText}: ${url}`);
  }

  await pipeline(response.body, createWriteStream(target));
  return target;
}

function audit(cacheRoot, refs) {
  const missing = [];
  const present = [];

  for (const ref of refs) {
    const folder = folderForType(ref.entity_type);
    const hasImage = [".png", ".jpg", ".jpeg", ".webp"].some((ext) =>
      existsSync(join(cacheRoot, folder, `${ref.art_id}${ext}`)),
    );
    (hasImage ? present : missing).push(ref);
  }

  console.log(`[asset] Present: ${present.length}`);
  console.log(`[asset] Missing: ${missing.length}`);
  console.log(`[asset] Officers missing: ${missing.filter((row) => row.entity_type === "officer").length}`);
  console.log(`[asset] Ships missing: ${missing.filter((row) => row.entity_type === "ship").length}`);

  for (const row of missing.slice(0, 20)) {
    console.log(`[asset] Missing ${row.entity_type}: ${row.display_name ?? row.entity_id} -> ${folderForType(row.entity_type)}/${row.art_id}.png`);
  }
}

loadDotEnv(join(root, ".env"));
loadDotEnv(join(root, "local-sync", ".env"));

const dbPath = resolve(process.env.STFC_DB_PATH ?? "data/combatlogs.db");
const cacheRoot = resolve(argValue("--cache") ?? join(root, "assets", "stfc-cache"));
const sourceFolder = argValue("--from");
const manifestPath = argValue("--manifest");
const shouldAudit = hasArg("--audit") || (!sourceFolder && !manifestPath);
const lookup = buildAssetLookup(dbPath);

mkdirSync(join(cacheRoot, "officers"), { recursive: true });
mkdirSync(join(cacheRoot, "ships"), { recursive: true });

if (shouldAudit) {
  audit(cacheRoot, lookup.refs);
  process.exit(0);
}

let imported = 0;
let skipped = 0;
let failed = 0;

if (sourceFolder) {
  for (const filePath of listFiles(resolve(sourceFolder))) {
    const ref = matchLocalFile(filePath, lookup);
    if (!ref?.art_id) {
      skipped += 1;
      continue;
    }

    try {
      await copyAsset(filePath, ref, cacheRoot);
      imported += 1;
    } catch (error) {
      failed += 1;
      console.warn(`[asset] Failed ${filePath}: ${error.message}`);
    }
  }
}

if (manifestPath) {
  for (const row of loadManifest(resolve(manifestPath))) {
    const type = row.entity_type === "ship" ? "ship" : "officer";
    const ref =
      (row.art_id ? lookup.byArtId.get(`${type}:${row.art_id}`) : null) ??
      (row.display_name ? lookup.byName.get(normalize(row.display_name)) : null);

    if (!ref?.art_id) {
      skipped += 1;
      continue;
    }

    try {
      if (row.url) {
        await downloadAsset(row.url, ref, cacheRoot);
      } else {
        await copyAsset(resolve(row.local_path ?? row.path), ref, cacheRoot);
      }
      imported += 1;
    } catch (error) {
      failed += 1;
      console.warn(`[asset] Failed ${row.display_name ?? row.art_id}: ${error.message}`);
    }
  }
}

console.log(`[asset] Imported: ${imported}`);
console.log(`[asset] Skipped: ${skipped}`);
console.log(`[asset] Failed: ${failed}`);
audit(cacheRoot, lookup.refs);
