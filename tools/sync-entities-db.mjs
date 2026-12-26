import Database from "better-sqlite3";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const allJsonArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const allJsonPath = resolve(allJsonArg ?? join(root, "game-data", "all.json"));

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

loadDotEnv(join(root, ".env"));
loadDotEnv(join(root, "local-sync", ".env"));

const dbPath = resolve(process.env.STFC_DB_PATH ?? "data/combatlogs.db");

function asInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

function translationLookup(translations, bucket, id, keys) {
  if (!id || !translations?.[bucket]) return null;

  for (const key of keys) {
    const row = translations[bucket].find((item) => item?.id == id && item?.key === key);
    if (row?.text) return row.text;
  }

  const fallback = translations[bucket].find((item) => item?.id == id && item?.text);
  return fallback?.text ?? null;
}

function cleanMarkupText(text) {
  if (!text) return null;
  return String(text)
    .replace(/<color=[^>]+>/gi, "")
    .replace(/<\/color>/gi, "")
    .replace(/<i>/gi, "")
    .replace(/<\/i>/gi, "")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function extractAbilityTitle(text) {
  if (!text) return null;
  const colorMatch = String(text).match(/<color=[^>]+>([^<]+)<\/color>/i);
  if (colorMatch?.[1]) return colorMatch[1].trim();

  const firstLine = cleanMarkupText(text)?.split(/\r?\n/).find((line) => line.trim());
  return firstLine?.trim() ?? null;
}

function entityName(data, type, row, locaId) {
  if (typeof row?.name === "string" && row.name.trim()) return row.name.trim();

  const translations = data.translations ?? {};
  switch (type) {
    case "officer":
      return translationLookup(translations, "officer_names", locaId, ["officer_name", "title", "name"]);
    case "ship":
    case "hostile":
      return (
        translationLookup(translations, "ships", locaId, ["ship_name", "hostile_name", "title", "name"]) ??
        translationLookup(translations, "officer_names", locaId, ["officer_name"])
      );
    case "research":
      return translationLookup(translations, "research", locaId, ["research_name", "title", "name"]);
    case "system":
      return translationLookup(translations, "systems", locaId, ["title", "system_name", "name"]);
    case "forbidden_tech":
      return translationLookup(translations, "forbidden_tech", locaId, ["forbidden_tech_name", "title", "name"]);
    case "consumable":
      return translationLookup(translations, "consumables", locaId, ["consumable_name", "title", "name"]);
    case "resource":
      return translationLookup(translations, "materials", locaId, ["resource_name", "material_name", "title", "name"]);
    default:
      return null;
  }
}

function officerCollection(data) {
  const collection = data.officer;
  if (!collection || typeof collection !== "object") return [];
  return Array.isArray(collection)
    ? collection.map((row, index) => [String(index), row])
    : Object.entries(collection);
}

function buildOfficerRows(data) {
  const translations = data.translations ?? {};

  return officerCollection(data)
    .map(([objectKey, officer]) => {
      if (!officer || typeof officer !== "object") return null;

      const officerId = asInteger(officer.id ?? objectKey);
      if (officerId === null) return null;

      const locaId = asInteger(officer.loca_id);
      const factionId = asInteger(officer.faction?.id);
      const factionLocaId = asInteger(officer.faction?.loca_id);

      return {
        officer_id: officerId,
        officer_name: entityName(data, "officer", officer, locaId),
        faction_id: factionId,
        faction_name: translationLookup(translations, "factions", factionLocaId, ["faction_name", "title", "name"]),
        rarity: asInteger(officer.rarity),
        synergy_id: asInteger(officer.synergy_id),
        max_rank: asInteger(officer.max_rank),
        art_id: asInteger(officer.art_id),
        loca_id: locaId,
        flavor_text: cleanMarkupText(
          translationLookup(translations, "officer_flavor_text", locaId, ["officer_flavor_text"]),
        ),
        raw_json: JSON.stringify(officer),
      };
    })
    .filter(Boolean);
}

function buildOfficerAbilityRows(data) {
  const translations = data.translations ?? {};
  const roles = [
    ["captain_ability", "captain"],
    ["ability", "bridge"],
    ["below_decks_ability", "below_decks"],
  ];

  return officerCollection(data).flatMap(([objectKey, officer]) => {
    if (!officer || typeof officer !== "object") return [];

    const officerId = asInteger(officer.id ?? objectKey);
    if (officerId === null) return [];

    const officerName = entityName(data, "officer", officer, asInteger(officer.loca_id));

    return roles
      .map(([jsonKey, abilityRole]) => {
        const ability = officer[jsonKey];
        if (!ability || typeof ability !== "object") return null;

        const abilityId = asInteger(ability.id);
        if (abilityId === null) return null;

        const abilityLocaId = asInteger(ability.loca_id);
        const abilityName = translationLookup(translations, "officer_buffs", abilityLocaId, ["officer_ability_name"]);
        const abilityText =
          translationLookup(translations, "officer_buffs", abilityLocaId, ["officer_ability_desc"]) ??
          translationLookup(translations, "officers", abilityLocaId, [
            "officer_tooltip_description",
            "officer_tooltip_description_short",
          ]);

        return {
          officer_id: officerId,
          officer_name: officerName,
          ability_role: abilityRole,
          source_field: jsonKey,
          ability_id: abilityId,
          ability_loca_id: abilityLocaId,
          ability_name: abilityName ?? extractAbilityTitle(abilityText),
          ability_text: cleanMarkupText(abilityText),
          ability_title: extractAbilityTitle(abilityText) ?? abilityName,
          value_is_percentage: ability.value_is_percentage ? 1 : 0,
          show_percentage: ability.show_percentage ? 1 : 0,
          value_type: asInteger(ability.value_type),
          ranked_is_value_chance: asInteger(ability.ranked_is_value_chance),
          values_json: JSON.stringify(ability.values ?? []),
          raw_json: JSON.stringify(ability),
        };
      })
      .filter(Boolean);
  });
}

function rowsForCollection(data, type, key, options = {}) {
  const collection = data[key];
  if (!collection || typeof collection !== "object") return [];

  const entries = Array.isArray(collection)
    ? collection.map((row, index) => [String(index), row])
    : Object.entries(collection);

  return entries
    .map(([objectKey, row]) => {
      if (!row || typeof row !== "object") return null;

      const id = asInteger(row.id ?? objectKey);
      if (id === null) return null;

      const locaId = asInteger(row.loca_id ?? options.locaId?.(row, id));
      const name = entityName(data, type, row, locaId);

      return {
        id,
        type,
        loca_id: locaId,
        name,
        raw_json: JSON.stringify(row),
      };
    })
    .filter(Boolean);
}

function buildEntityRows(data) {
  const rows = [
    ...rowsForCollection(data, "officer", "officer"),
    ...rowsForCollection(data, "ship", "ship"),
    ...rowsForCollection(data, "research", "research"),
    ...rowsForCollection(data, "system", "system", { locaId: (_row, id) => id }),
    ...rowsForCollection(data, "building", "building"),
    ...rowsForCollection(data, "hostile", "hostile"),
    ...rowsForCollection(data, "forbidden_tech", "forbidden_tech"),
    ...rowsForCollection(data, "consumable", "consumable_summary"),
    ...rowsForCollection(data, "resource", "resource_summary"),
  ];

  const seen = new Set();
  const deduped = [];
  const duplicates = [];

  for (const row of rows) {
    if (seen.has(row.id)) {
      duplicates.push(row);
      continue;
    }

    seen.add(row.id);
    deduped.push(row);
  }

  return { rows: deduped, duplicateCount: duplicates.length };
}

function assetCollectionRows(data, type, key) {
  const collection = data[key];
  if (!collection || typeof collection !== "object") return [];

  const entries = Array.isArray(collection)
    ? collection.map((row, index) => [String(index), row])
    : Object.entries(collection);

  return entries
    .map(([objectKey, row]) => {
      if (!row || typeof row !== "object") return null;

      const id = asInteger(row.id ?? objectKey);
      if (id === null) return null;

      const locaId = asInteger(row.loca_id);
      const name = entityName(data, type, row, locaId);
      const artId = asInteger(row.art_id);
      const folder = type === "officer" ? "officers" : "ships";

      return {
        entity_type: type,
        entity_id: id,
        display_name: name,
        art_id: artId,
        source: "all_json",
        local_path: artId === null ? null : `assets/stfc-cache/${folder}/${artId}.png`,
        remote_url: remoteAssetUrl(type, artId),
      };
    })
    .filter(Boolean);
}

function buildAssetRows(data) {
  return [
    ...assetCollectionRows(data, "officer", "officer"),
    ...assetCollectionRows(data, "ship", "ship"),
  ];
}

function remoteAssetUrl(entityType, artId) {
  if (!Number.isFinite(Number(artId))) return null;
  const type = entityType === "officer" ? "officer" : "ship";
  return `https://assets.stfc.space/thumbs/${type}/i/${Number(artId)}.png`;
}

if (!existsSync(allJsonPath)) {
  throw new Error(`all.json not found: ${allJsonPath}`);
}

const data = JSON.parse(readFileSync(allJsonPath, "utf8"));
const { rows, duplicateCount } = buildEntityRows(data);
const officerRows = buildOfficerRows(data);
const officerAbilityRows = buildOfficerAbilityRows(data);
const assetRows = buildAssetRows(data);

if (dryRun) {
  console.log(
    `Would sync ${rows.length} entities, ${officerRows.length} officers, ${officerAbilityRows.length} officer abilities, and ${assetRows.length} asset refs from ${allJsonPath} to ${dbPath} (${duplicateCount} duplicate ids skipped).`,
  );
  process.exit(0);
}

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 30000");

db.exec(`
  CREATE TABLE IF NOT EXISTS entities (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    loca_id INTEGER,
    name TEXT,
    raw_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type);
  CREATE INDEX IF NOT EXISTS idx_entities_loca_id ON entities(loca_id);
  CREATE INDEX IF NOT EXISTS idx_entities_name ON entities(name);

  CREATE TABLE IF NOT EXISTS stfc_officer_catalog (
    officer_id INTEGER PRIMARY KEY,
    officer_name TEXT,
    faction_id INTEGER,
    faction_name TEXT,
    rarity INTEGER,
    synergy_id INTEGER,
    max_rank INTEGER,
    art_id INTEGER,
    loca_id INTEGER,
    flavor_text TEXT,
    raw_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_stfc_officer_catalog_name ON stfc_officer_catalog(officer_name);
  CREATE INDEX IF NOT EXISTS idx_stfc_officer_catalog_faction ON stfc_officer_catalog(faction_name);

  CREATE TABLE IF NOT EXISTS stfc_officer_ability_catalog (
    officer_id INTEGER NOT NULL,
    officer_name TEXT,
    ability_role TEXT NOT NULL,
    source_field TEXT,
    ability_id INTEGER NOT NULL,
    ability_loca_id INTEGER,
    ability_name TEXT,
    ability_text TEXT,
    ability_title TEXT,
    value_is_percentage INTEGER,
    show_percentage INTEGER,
    value_type INTEGER,
    ranked_is_value_chance INTEGER,
    values_json TEXT,
    raw_json TEXT,
    PRIMARY KEY (officer_id, ability_role)
  );
  CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_officer ON stfc_officer_ability_catalog(officer_name);
  CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_ability ON stfc_officer_ability_catalog(ability_id, ability_name);
  CREATE INDEX IF NOT EXISTS idx_stfc_officer_ability_catalog_role ON stfc_officer_ability_catalog(ability_role);

  CREATE TABLE IF NOT EXISTS stfc_asset_refs (
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    display_name TEXT,
    art_id INTEGER,
    source TEXT NOT NULL DEFAULT 'all_json',
    local_path TEXT,
    remote_url TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (entity_type, entity_id)
  );
  CREATE INDEX IF NOT EXISTS idx_stfc_asset_refs_name ON stfc_asset_refs(display_name);
  CREATE INDEX IF NOT EXISTS idx_stfc_asset_refs_art ON stfc_asset_refs(art_id);
`);

const sync = db.transaction((entityRows, officers, officerAbilities, assets) => {
  db.prepare("DELETE FROM entities").run();
  db.prepare("DELETE FROM stfc_officer_catalog").run();
  db.prepare("DELETE FROM stfc_officer_ability_catalog").run();
  db.prepare("DELETE FROM stfc_asset_refs").run();

  const insert = db.prepare(`
    INSERT INTO entities (id, type, loca_id, name, raw_json)
    VALUES (@id, @type, @loca_id, @name, @raw_json)
  `);
  const insertOfficer = db.prepare(`
    INSERT INTO stfc_officer_catalog (
      officer_id, officer_name, faction_id, faction_name, rarity, synergy_id, max_rank,
      art_id, loca_id, flavor_text, raw_json
    )
    VALUES (
      @officer_id, @officer_name, @faction_id, @faction_name, @rarity, @synergy_id, @max_rank,
      @art_id, @loca_id, @flavor_text, @raw_json
    )
  `);
  const insertOfficerAbility = db.prepare(`
    INSERT INTO stfc_officer_ability_catalog (
      officer_id, officer_name, ability_role, source_field, ability_id, ability_loca_id,
      ability_name, ability_text, ability_title, value_is_percentage, show_percentage,
      value_type, ranked_is_value_chance, values_json, raw_json
    )
    VALUES (
      @officer_id, @officer_name, @ability_role, @source_field, @ability_id, @ability_loca_id,
      @ability_name, @ability_text, @ability_title, @value_is_percentage, @show_percentage,
      @value_type, @ranked_is_value_chance, @values_json, @raw_json
    )
  `);
  const insertAsset = db.prepare(`
    INSERT INTO stfc_asset_refs (
      entity_type, entity_id, display_name, art_id, source, local_path, remote_url, updated_at
    )
    VALUES (
      @entity_type, @entity_id, @display_name, @art_id, @source, @local_path, @remote_url, CURRENT_TIMESTAMP
    )
  `);

  for (const row of entityRows) {
    insert.run(row);
  }

  for (const row of officers) {
    insertOfficer.run(row);
  }

  for (const row of officerAbilities) {
    insertOfficerAbility.run(row);
  }

  for (const row of assets) {
    insertAsset.run(row);
  }
});

sync(rows, officerRows, officerAbilityRows, assetRows);
db.close();

console.log(
  `Synced ${rows.length} entities, ${officerRows.length} officers, ${officerAbilityRows.length} officer abilities, and ${assetRows.length} asset refs from ${allJsonPath} to ${dbPath} (${duplicateCount} duplicate ids skipped).`,
);
