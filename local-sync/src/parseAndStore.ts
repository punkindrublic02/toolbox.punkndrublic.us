import { db, getSourceEvent, type SourceEventRow } from "./db";
import { parseWithFrontendParser } from "./frontendParser";
import { loadGameData } from "./loadGameData";
import { normalizeRawJson } from "./normalizeRawJson";
import { ParseCandidates } from "./parseCandidates";

const PARSE_VERSION = "ts-parser-v11-polaron-infusion";
const gameData: any = loadGameData();

type ParsedResult =
    | { id: number; ok: true; battleId: string | null; rounds: number; subRounds: number; attacks: number }
    | { id: number; ok: false; reason: string };

function safeJsonidStringify(value: unknown): string {
    try {
        return JSON.stringify(value);
    } catch {
        return "{}";
    }
}

function countAttacks(battleLog: any[]): number {
    let attackCount = 0;
    for (const round of battleLog) {
        const subRounds = Array.isArray(round?.subRounds)
            ? round.subRounds
            : Array.isArray(round?.sub_rounds)
                ? round.sub_rounds
                : [];

        for (const sub of subRounds) {
            const events = Array.isArray(sub?.events) ? sub.events : [];
            for (const evt of events) {
                const eventType = normalizeVerb(evt);
                if (eventType === "attack") attackCount += 1;
            }
        }
    }
    return attackCount;
}

function deleteExistingBreakout(eventId: number) {
    const childTables = [
        "stfc_battle_hostile_matches",
        "stfc_hostile_rep_gains",
        "stfc_parsed_battle_targets",
        "stfc_parsed_events",
        "stfc_parsed_officers",
        "stfc_parsed_ships",
    ];

    for (const table of childTables) {
        try {
            db.prepare(`DELETE FROM ${table} WHERE event_id = ?`).run(eventId);
        } catch {
            // ignore
        }
    }

    try {
        db.prepare(`DELETE FROM stfc_parsed_battles WHERE event_id = ?`).run(eventId);
    } catch {
        // ignore
    }
}

function countSubRounds(battleLog: any[]): number {
    let total = 0;
    for (const round of battleLog) {
        const subRounds = Array.isArray(round?.subRounds)
            ? round.subRounds
            : Array.isArray(round?.sub_rounds)
                ? round.sub_rounds
                : [];
        total += subRounds.length;
    }
    return total;
}

function inferBattleId(row: SourceEventRow, normalized: any): string | null {
    return (
        (row as any).battle_id?.toString?.() ??
        normalized?.battleId?.toString?.() ??
        normalized?.battle_id?.toString?.() ??
        normalized?.journal?.id?.toString?.() ??
        normalized?.journal?.battle_id?.toString?.() ??
        null
    );
}

function inferBattleTime(row: SourceEventRow, normalized: any): string | null {
    return (
        (row as any).timestamp ??
        (row as any).battle_time ??
        normalized?.battleTime ??
        normalized?.battle_time ??
        normalized?.journal?.battle_time ??
        null
    );
}

function inferRoundCount(battleLog: any[]): number {
    if (!Array.isArray(battleLog)) return 0;

    const structuredRounds = battleLog.filter((round) =>
        Array.isArray(round?.subRounds) || Array.isArray(round?.sub_rounds)
    );

    if (structuredRounds.length > 0) {
        return structuredRounds.length;
    }

    return battleLog.length;
}

function normalizeSubject(evt: any): string | null {
    return evt?.subject ?? evt?.source ?? null;
}

function normalizeVerb(evt: any): string | null {
    return evt?.type ?? evt?.verb ?? null;
}

function normalizeObjectId(evt: any): number | string | null {
    return evt?.object ?? evt?.target ?? null;
}

function normalizeWeaponId(evt: any): number | string | null {
    return evt?.weapon ?? evt?.weapon_id ?? null;
}

function normalizeValue(evt: any): number | null {
    const candidates = [
        evt?.value,
        evt?.damage_taken_hull,
        evt?.damage_taken_shield,
        evt?.damage_std,
        evt?.damage_std_mitigated,
        evt?.damage_iso,
        evt?.damage_iso_mitigated,
        evt?.damage_apex_mitigated,
    ];

    for (const v of candidates) {
        if (typeof v === "number" && Number.isFinite(v)) return v;
    }
    return null;
}

function normalizeCrit(evt: any): number | null {
    if (evt?.crit === true) return 1;
    if (evt?.crit === false) return 0;
    return null;
}

function getBattleLog(journalOrNormalized: any): any[] {
    const journal = journalOrNormalized?.journal ?? journalOrNormalized;
    const battleLog = journal?.battle_log ?? journal?.battleLog ?? [];
    return Array.isArray(battleLog) ? battleLog : [];
}

function insertShips(eventId: number, journal: any) {
    const insertShip = db.prepare(`
        INSERT INTO stfc_parsed_ships (
            event_id,
            side,
            ship_index,
            hull_id,
            initial_hhp,
            final_hhp,
            max_hhp,
            initial_shp,
            final_shp,
            max_shp,
            officers_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    function addSide(side: "initiator" | "target", fleet: any) {
        if (!fleet) return;

        const hullIds = Array.isArray(fleet.hull_ids) ? fleet.hull_ids : [];
        const officersJson = fleet.fleets_officers
            ? JSON.stringify(fleet.fleets_officers)
            : null;

        for (let i = 0; i < hullIds.length; i += 1) {
            insertShip.run(
                eventId,
                side,
                i + 1,
                hullIds[i] ?? null,
                fleet.initial_ship_hps?.[i] ?? null,
                fleet.final_ship_hps?.[i] ?? null,
                fleet.max_ship_hps?.[i] ?? null,
                fleet.initial_ship_shps?.[i] ?? null,
                fleet.final_ship_shps?.[i] ?? null,
                fleet.max_ship_shps?.[i] ?? null,
                officersJson
            );
        }
    }

    addSide("initiator", journal?.initiator_fleet_data);
    addSide("target", journal?.target_fleet_data);
}

function insertOfficers(eventId: number, journal: any) {
    const insertOfficer = db.prepare(`
        INSERT INTO stfc_parsed_officers (
            event_id,
            side,
            fleet_key,
            slot_index,
            officer_id,
            level,
            rank,
            is_bridge
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    function addSide(side: "initiator" | "target", fleet: any) {
        const fleetsOfficers = fleet?.fleets_officers;
        if (!fleetsOfficers || typeof fleetsOfficers !== "object") return;

        for (const [fleetKey, officers] of Object.entries(fleetsOfficers)) {
            if (!Array.isArray(officers)) continue;

            officers.forEach((officer: any, index: number) => {
                if (!officer) return;

                insertOfficer.run(
                    eventId,
                    side,
                    fleetKey,
                    index + 1,
                    officer.id ?? null,
                    officer.level ?? null,
                    officer.rank ?? null,
                    index < 3 ? 1 : 0
                );
            });
        }
    }

    addSide("initiator", journal?.initiator_fleet_data);
    addSide("target", journal?.target_fleet_data);
}

function insertBattleEvents(eventId: number, journal: any) {
    const insertEvent = db.prepare(`
        INSERT INTO stfc_parsed_events (
            event_id,
            round_num,
            subround_num,
            event_index,
            subject,
            verb,
            object_id,
            weapon_id,
            value,
            damage_std,
            damage_std_mitigated,
            damage_iso,
            damage_iso_mitigated,
            damage_apex_mitigated,
            damage_polaron,
            damage_polaron_mitigated,
            damage_infusion,
            damage_infusion_mitigated,
            damage_to_shp,
            damage_to_hhp,
            crit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const battleLog = getBattleLog(journal);

    for (let r = 0; r < battleLog.length; r += 1) {
        const round = battleLog[r];
        for (const [index, melt] of (round?.hullMelts ?? []).entries()) {
            insertEvent.run(eventId, r + 1, 0, 1001 + index, dbId(melt.ship), "hull_melt", dbId(melt.target), null,
                melt.melt_hhp ?? null, null, null, null, null, null, null, null, null, null, 0, melt.damage_taken_hhp ?? null, null);
        }
        const subRounds = Array.isArray(round?.subRounds)
            ? round.subRounds
            : Array.isArray(round?.sub_rounds)
                ? round.sub_rounds
                : [];

        for (let s = 0; s < subRounds.length; s += 1) {
            const sub = subRounds[s];
            const events = Array.isArray(sub?.events) ? sub.events : [];

            for (let e = 0; e < events.length; e += 1) {
                const evt = events[e];

                insertEvent.run(
                    eventId,
                    r + 1,
                    s + 1,
                    e + 1,
                    normalizeSubject(evt),
                    normalizeVerb(evt),
                    normalizeObjectId(evt),
                    normalizeWeaponId(evt),
                    normalizeValue(evt),
                    evt?.damage_std ?? null,
                    evt?.damage_std_mitigated ?? null,
                    evt?.damage_iso ?? null,
                    evt?.damage_iso_mitigated ?? null,
                    evt?.damage_apex_mitigated ?? null,
                    evt?.damage_polaron ?? null,
                    evt?.damage_polaron_mitigated ?? null,
                    evt?.damage_infusion ?? null,
                    evt?.damage_infusion_mitigated ?? null,
                    evt?.damage_to_shp ?? evt?.damage_taken_shield ?? null,
                    evt?.damage_to_hhp ?? evt?.damage_taken_hull ?? null,
                    normalizeCrit(evt)
                );
            }
        }
    }
}

export function populateParsedBreakouts(eventId: number, normalizedOrJournal: any, parsedData?: any) {
    const journal = normalizedOrJournal?.journal ?? normalizedOrJournal;

    if (!journal && !parsedData) {
        throw new Error(`No journal found for event ${eventId}`);
    }

    const tx = db.transaction(() => {
        db.prepare(`DELETE FROM stfc_hostile_rep_gains WHERE event_id = ?`).run(eventId);
        db.prepare(`DELETE FROM stfc_battle_hostile_matches WHERE event_id = ?`).run(eventId);
        db.prepare(`DELETE FROM stfc_parsed_battle_targets WHERE event_id = ?`).run(eventId);
        db.prepare(`DELETE FROM stfc_parsed_events WHERE event_id = ?`).run(eventId);
        db.prepare(`DELETE FROM stfc_parsed_officers WHERE event_id = ?`).run(eventId);
        db.prepare(`DELETE FROM stfc_parsed_ships WHERE event_id = ?`).run(eventId);

        if (parsedData?.allShips) {
            insertParsedBattleTargets(eventId, parsedData);
            insertShipsFromParsed(eventId, parsedData, normalizedOrJournal);
            insertOfficersFromParsed(eventId, parsedData, normalizedOrJournal);
        } else {
            insertShips(eventId, journal);
            insertOfficers(eventId, journal);
        }

        if (parsedData?.battleLog) {
            insertBattleEventsFromParsed(eventId, parsedData);
        } else {
            insertBattleEvents(eventId, journal);
        }

        insertHostileRepGains(eventId, normalizedOrJournal);
        insertBattleHostileMatch(eventId, normalizedOrJournal);
    });

    tx();
}

export function parseAndStoreRow(row: SourceEventRow): ParsedResult {
    if (!row?.raw_json) {
        return { id: row.id, ok: false, reason: "raw_json missing" };
    }

    const normalized = normalizeRawJson(row.raw_json);
    if (!normalized) {
        deleteExistingBreakout(row.id);
        return { id: row.id, ok: false, reason: "invalid shape" };
    }

    const journal = normalized?.journal ?? normalized;
    const battleLog = getBattleLog(normalized);
    const roundCount = inferRoundCount(battleLog);
    const subRoundCount = countSubRounds(battleLog);
    const battleId = inferBattleId(row, normalized);
    const battleTime = inferBattleTime(row, normalized);

    let attackCount = 0;
    for (const round of battleLog) {
        const subRounds = Array.isArray(round?.subRounds)
            ? round.subRounds
            : Array.isArray(round?.sub_rounds)
                ? round.sub_rounds
                : [];

        for (const sub of subRounds) {
            const events = Array.isArray(sub?.events) ? sub.events : [];
            for (const evt of events) {
                const eventType = normalizeVerb(evt);
                if (eventType === "attack") attackCount += 1;
            }
        }
    }

    const insertParsedBattle = db.prepare(`
        INSERT INTO stfc_parsed_battles (
            event_id,
            battle_id,
            battle_time,
            initiator_id,
            target_id,
            initiator_wins,
            parsed_json,
            parse_error,
            parse_version,
            battle_log_len,
            rounds,
            sub_rounds,
            attacks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tx = db.transaction(() => {
        deleteExistingBreakout(row.id);

        insertParsedBattle.run(
            row.id,
            battleId,
            battleTime,
            (row as any).attacker || null,
            (row as any).defender || null,
            0,
            safeJsonidStringify(normalized),
            null,
            PARSE_VERSION,
            battleLog.length,
            roundCount,
            subRoundCount,
            attackCount
        );

        populateParsedBreakouts(row.id, journal);

        if (battleLog.length === 0) {
            db.prepare(`
                UPDATE stfc_parsed_battles
                SET parse_error = ?
                WHERE event_id = ?
            `).run("no battleLog found after normalization", row.id);
        }
    });

    try {
        tx();
        return {
            id: row.id,
            ok: true,
            battleId,
            rounds: roundCount,
            subRounds: subRoundCount,
            attacks: attackCount,
        };
    } catch (error) {
        deleteExistingBreakout(row.id);
        return {
            id: row.id,
            ok: false,
            reason: error instanceof Error ? error.message : "unknown parse error",
        };
    }
}

export function pruneOrphanParsedRows() {
    const childTables = [
        "stfc_parsed_events",
        "stfc_parsed_officers",
        "stfc_parsed_ships",
    ];

    db.prepare(`
        DELETE FROM stfc_parsed_battles
        WHERE event_id NOT IN (SELECT id FROM stfc_events)
    `).run();

    for (const table of childTables) {
        db.prepare(`
            DELETE FROM ${table}
            WHERE event_id NOT IN (SELECT event_id FROM stfc_parsed_battles)
        `).run();
    }
}

export function saveFrontendParse(eventId: number, frontendData: any) {
    const source = getSourceEvent(eventId);
    const normalized = source?.raw_json ? normalizeRawJson(source.raw_json) : null;
    const journal = normalized?.journal ?? normalized;
    const battleLog = Array.isArray(frontendData?.parsed_json?.battleLog)
        ? frontendData.parsed_json.battleLog
        : getBattleLog(normalized);
    const battleId = source && normalized ? inferBattleId(source, normalized) : null;
    const battleTime = source && normalized ? inferBattleTime(source, normalized) : null;
    const roundCount = inferRoundCount(battleLog);
    const subRoundCount = countSubRounds(battleLog);
    const attackCount = countAttacks(battleLog);
    const parsedJson = safeJsonidStringify(frontendData.parsed_json);
    const sectionsJson = frontendData.sections ? safeJsonidStringify(frontendData.sections) : null;
    const analysisJson = frontendData.analysis_json ? safeJsonidStringify(frontendData.analysis_json) : null;

    const tx = db.transaction(() => {
        db.prepare(`
            INSERT INTO stfc_parsed_battles (
                event_id,
                battle_id,
                battle_time,
                initiator_id,
                target_id,
                initiator_wins,
                parsed_json,
                summary_text,
                export_text,
                sections_json,
                analysis_json,
                parse_error,
                parse_version,
                battle_log_len,
                rounds,
                sub_rounds,
                attacks
            ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
            ON CONFLICT(event_id) DO UPDATE SET
                battle_id = excluded.battle_id,
                battle_time = excluded.battle_time,
                initiator_id = excluded.initiator_id,
                target_id = excluded.target_id,
                parsed_json = excluded.parsed_json,
                summary_text = excluded.summary_text,
                export_text = excluded.export_text,
                sections_json = excluded.sections_json,
                analysis_json = excluded.analysis_json,
                parse_error = NULL,
                parse_version = excluded.parse_version,
                battle_log_len = excluded.battle_log_len,
                rounds = excluded.rounds,
                sub_rounds = excluded.sub_rounds,
                attacks = excluded.attacks,
                parsed_at = CURRENT_TIMESTAMP
        `).run(
            eventId,
            battleId,
            battleTime,
            (source as any)?.attacker ?? (journal as any)?.initiator_id ?? null,
            (source as any)?.defender ?? (journal as any)?.target_id ?? null,
            parsedJson,
            frontendData.summary ?? null,
            frontendData.export_text ?? null,
            sectionsJson,
            analysisJson,
            PARSE_VERSION,
            battleLog.length,
            roundCount,
            subRoundCount,
            attackCount
        );

        if (normalized) {
            populateParsedBreakouts(eventId, normalized, frontendData.parsed_json);
        }
    });

    return tx();
}

function lookupTranslation(group: any, id: unknown, key: string): string | null {
    if (!group || id === undefined || id === null) return null;

    for (const entry of Object.values(group) as any[]) {
        if (entry?.id === id && entry?.key === key && entry?.text) return entry.text;
    }

    const direct = group[String(id)] ?? group[id as any];
    if (typeof direct === "string") return direct;
    if (direct?.id === id && direct?.text && (!direct.key || direct.key === key)) return direct.text;

    return null;
}

function lookupOfficerName(officerId: unknown): string | null {
    const id = Number(officerId);
    if (!Number.isFinite(id)) return null;
    const officer = gameData?.officer?.[id];
    return lookupTranslation(gameData?.translations?.officer_names, officer?.loca_id, "officer_name");
}

function lookupShipName(hullId: unknown): string | null {
    const id = Number(hullId);
    if (!Number.isFinite(id)) return null;
    const ship = gameData?.ship?.[id];
    return lookupTranslation(gameData?.translations?.ships, ship?.loca_id, "ship_name");
}

function lookupParsedShipName(hullId: unknown, locaId: unknown, level: unknown): { name: string | null; nameWithLevel: string | null } {
    const loca = Number(locaId);
    const parsedLevel = Number(level);

    if (Number.isFinite(loca) && loca > 0) {
        const hostileName =
            lookupTranslation(gameData?.translations?.ships, loca, "ship_name") ??
            lookupTranslation(gameData?.translations?.officer_names, loca, "officer_name");
        return {
            name: hostileName,
            nameWithLevel: hostileName && Number.isFinite(parsedLevel) ? `${hostileName} (${parsedLevel})` : hostileName,
        };
    }

    const shipName = lookupShipName(hullId);
    return { name: shipName, nameWithLevel: shipName };
}

function normalizeTargetFamily(name: string | null, playerId: unknown): string | null {
    const raw = name ?? (typeof playerId === "string" ? playerId : null);
    if (!raw) return null;
    return raw
        .toLowerCase()
        .replace(/\s*\(\d+\)\s*$/g, "")
        .replace(/[↿⇂↾⇃]+/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ") || null;
}

function compactParsedShipJson(ship: any): string {
    return safeJsonidStringify({
        displayName: ship?.displayName ?? null,
        side: ship?.side ?? null,
        shipId: dbId(ship?.shipId),
        fleetId: dbId(ship?.fleetId),
        playerId: ship?.playerId ?? null,
        infoIndex: ship?.infoIndex ?? null,
        hullIds: ship?.fleetData?.hull_ids ?? ship?.fleetInfo?.hull_ids ?? null,
        refIds: ship?.fleetData?.ref_ids ?? ship?.fleetInfo?.ref_ids ?? null,
    });
}

function insertParsedBattleTargets(eventId: number, parsedData: any) {
    const insertTarget = db.prepare(`
        INSERT OR REPLACE INTO stfc_parsed_battle_targets (
            event_id,
            side,
            ship_index,
            ship_id,
            fleet_id,
            player_id,
            display_name,
            parsed_name,
            parsed_name_with_level,
            parsed_level,
            hull_id,
            loca_id,
            target_family,
            source,
            raw_json,
            updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'frontend_parser', ?, CURRENT_TIMESTAMP)
    `);

    for (const ship of parsedData?.allShips ?? []) {
        const shipIndex = Number(ship?.infoIndex ?? 0) + 1;
        const hullId =
            ship?.fleetData?.hull_ids?.[ship?.infoIndex ?? 0] ??
            ship?.fleetInfo?.hull_ids?.[ship?.infoIndex ?? 0] ??
            null;
        const level =
            ship?.fleetData?.initial_ship_levels?.[ship?.infoIndex ?? 0] ??
            ship?.fleetInfo?.ship_levels?.[ship?.infoIndex ?? 0] ??
            null;
        const locaId =
            ship?.fleetData?.ref_ids?.loca_id ??
            ship?.fleetInfo?.ref_ids?.loca_id ??
            null;
        const parsed = lookupParsedShipName(hullId, locaId, level);

        insertTarget.run(
            eventId,
            ship?.side ?? "unknown",
            Number.isFinite(shipIndex) ? shipIndex : 1,
            dbId(ship?.shipId),
            dbId(ship?.fleetId),
            ship?.playerId ?? null,
            ship?.displayName ?? null,
            parsed.name,
            parsed.nameWithLevel,
            Number.isFinite(Number(level)) ? Number(level) : null,
            Number.isFinite(Number(hullId)) ? Number(hullId) : null,
            Number.isFinite(Number(locaId)) ? Number(locaId) : null,
            normalizeTargetFamily(parsed.name, ship?.playerId),
            compactParsedShipJson(ship)
        );
    }
}

function lookupResourceName(resourceId: unknown): string | null {
    const id = Number(resourceId);
    if (!Number.isFinite(id)) return null;
    const resource = gameData?.resource_summary?.find?.((row: any) => Number(row?.id) === id);
    return lookupTranslation(gameData?.translations?.materials, resource?.loca_id, "resource_name");
}

function isReputationResource(resourceId: unknown, resourceName: string | null): boolean {
    const id = Number(resourceId);
    const knownRepResourceIds = new Set([
        970475396,  // Federation Points
        156323681,  // Klingon Points
        4135751670, // Romulan Points
        598150761,  // Augment Points
        850817193,  // Rogue Reputation
        1148260134, // Bajoran Reputation
        129835460,  // Ex-Borg Reputation
    ]);
    return knownRepResourceIds.has(id) || /\b(points|reputation)\b/i.test(resourceName ?? "");
}

function factionFromResourceName(resourceName: string | null): string | null {
    if (!resourceName) return null;
    return resourceName.replace(/\s+(Points|Reputation)$/i, "").trim() || null;
}

function isHostileBattle(journal: any): boolean {
    if (Number(journal?.battle_type) !== 2) return false;
    const targetFleet = journal?.target_fleet_data;
    const deployedFleet = targetFleet?.deployed_fleet;
    return !targetFleet?.armada_owner_id && !deployedFleet?.armada_owner_id;
}

function targetLevelFromJournal(journal: any): number | null {
    const level =
        journal?.target_fleet_data?.initial_ship_levels?.[0] ??
        journal?.target_fleet_data?.deployed_fleet?.ship_level ??
        journal?.target_fleet_data?.deployed_fleet?.level ??
        null;
    const numeric = Number(level);
    return Number.isFinite(numeric) ? numeric : null;
}

function targetNameFromJournal(journal: any): string | null {
    const targetFleet = journal?.target_fleet_data;
    const hullId =
        targetFleet?.hull_ids?.[0] ??
        targetFleet?.deployed_fleet?.hull_id ??
        targetFleet?.deployed_fleet?.hull_ids?.[0] ??
        null;
    return lookupShipName(hullId) ?? journal?.chest_drop?.loot_roll_key ?? null;
}

function insertHostileRepGains(eventId: number, rawOrJournal: any) {
    const root = rawOrJournal?.journal ? rawOrJournal : { journal: rawOrJournal };
    const journal = root.journal;
    if (!journal || !isHostileBattle(journal)) return;

    const resources = journal.resources_dropped ?? {};
    if (!resources || typeof resources !== "object") return;

    const insertRepGain = db.prepare(`
        INSERT INTO stfc_hostile_rep_gains (
            event_id,
            battle_id,
            battle_time,
            player_id,
            player_name,
            target_id,
            target_name,
            target_level,
            target_family,
            hostile_key,
            battle_type,
            resource_id,
            resource_name,
            faction_name,
            amount,
            direction,
            source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'resources_dropped')
        ON CONFLICT(event_id, resource_id, source) DO UPDATE SET
            battle_id = excluded.battle_id,
            battle_time = excluded.battle_time,
            player_id = excluded.player_id,
            player_name = excluded.player_name,
            target_id = excluded.target_id,
            target_name = excluded.target_name,
            target_level = excluded.target_level,
            target_family = excluded.target_family,
            hostile_key = excluded.hostile_key,
            battle_type = excluded.battle_type,
            resource_name = excluded.resource_name,
            faction_name = excluded.faction_name,
            amount = excluded.amount,
            direction = excluded.direction
    `);

    const hostileKey = journal?.chest_drop?.loot_roll_key ?? null;
    const targetFamily = hostileKey ? String(hostileKey).split("_").slice(0, 3).join("_") : null;
    const playerId = journal?.initiator_id ?? null;

    for (const [resourceIdText, rawAmount] of Object.entries(resources)) {
        const resourceId = Number(resourceIdText);
        const amount = Number(rawAmount);
        const resourceName = lookupResourceName(resourceId);
        if (!Number.isFinite(resourceId) || !Number.isFinite(amount) || amount === 0) continue;
        if (!isReputationResource(resourceId, resourceName)) continue;

        insertRepGain.run(
            eventId,
            journal?.id?.toString?.() ?? null,
            journal?.battle_time ?? null,
            playerId?.toString?.() ?? null,
            lookupPlayerName(root, playerId),
            journal?.target_id?.toString?.() ?? null,
            targetNameFromJournal(journal),
            targetLevelFromJournal(journal),
            targetFamily,
            hostileKey,
            Number(journal?.battle_type) || null,
            resourceId,
            resourceName,
            factionFromResourceName(resourceName),
            amount,
            amount >= 0 ? "gained" : "lost",
        );
    }
}

function insertBattleHostileMatch(eventId: number, rawOrJournal: any) {
    const root = rawOrJournal?.journal ? rawOrJournal : { journal: rawOrJournal };
    const journal = root.journal;
    if (!journal || !isHostileBattle(journal)) return;

    const targetFleet = journal.target_fleet_data ?? {};
    const targetLevel = targetLevelFromJournal(journal);
    const targetHullHp = Number(targetFleet.max_ship_hps?.[0] ?? targetFleet.final_ship_hps?.[0] ?? null);
    const targetShieldHp = Number(targetFleet.max_ship_shps?.[0] ?? targetFleet.final_ship_shps?.[0] ?? null);
    if (!Number.isFinite(targetLevel) || (!Number.isFinite(targetHullHp) && !Number.isFinite(targetShieldHp))) return;

    const candidate = db.prepare(`
        SELECT
            hostile_id,
            hostile_name,
            hostile_family,
            level AS hostile_level,
            ship_type_name AS hostile_ship_type,
            hull_type_name AS hostile_hull_type,
            strength AS hostile_strength,
            warp AS hostile_warp,
            systems_json,
            rewards_json,
            ABS(COALESCE(CAST(json_extract(raw_json, '$.stats.hull_hp') AS REAL), 0) - COALESCE(CAST(? AS REAL), 0)) AS hull_hp_delta,
            ABS(COALESCE(CAST(json_extract(raw_json, '$.stats.shield_hp') AS REAL), 0) - COALESCE(CAST(? AS REAL), 0)) AS shield_hp_delta,
            CASE
              WHEN CAST(json_extract(raw_json, '$.stats.hull_hp') AS REAL) = CAST(? AS REAL)
               AND CAST(json_extract(raw_json, '$.stats.shield_hp') AS REAL) = CAST(? AS REAL)
              THEN 1
              ELSE 0
            END AS exact_hp_match
        FROM stfc_hostile_catalog
        WHERE level = ?
          AND (
            CAST(json_extract(raw_json, '$.stats.hull_hp') AS REAL) = CAST(? AS REAL)
            OR CAST(json_extract(raw_json, '$.stats.shield_hp') AS REAL) = CAST(? AS REAL)
          )
        ORDER BY
          exact_hp_match DESC,
          hull_hp_delta + shield_hp_delta ASC,
          CASE WHEN systems_json = '[]' THEN 0 ELSE 1 END,
          hostile_name ASC
        LIMIT 1
    `).get(
        targetHullHp,
        targetShieldHp,
        targetHullHp,
        targetShieldHp,
        targetLevel,
        targetHullHp,
        targetShieldHp,
    ) as any;

    if (!candidate) return;

    db.prepare(`
        INSERT INTO stfc_battle_hostile_matches (
            event_id,
            battle_id,
            battle_time,
            target_id,
            target_player_id,
            target_display_name,
            target_level,
            target_hull_id,
            target_hull_hp,
            target_shield_hp,
            loot_roll_key,
            raw_battle_type,
            hostile_id,
            hostile_name,
            hostile_family,
            hostile_level,
            hostile_ship_type,
            hostile_hull_type,
            hostile_strength,
            hostile_warp,
            systems_json,
            rewards_json,
            exact_hp_match,
            hull_hp_delta,
            shield_hp_delta,
            match_method,
            matched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(event_id) DO UPDATE SET
            battle_id = excluded.battle_id,
            battle_time = excluded.battle_time,
            target_id = excluded.target_id,
            target_player_id = excluded.target_player_id,
            target_display_name = excluded.target_display_name,
            target_level = excluded.target_level,
            target_hull_id = excluded.target_hull_id,
            target_hull_hp = excluded.target_hull_hp,
            target_shield_hp = excluded.target_shield_hp,
            loot_roll_key = excluded.loot_roll_key,
            raw_battle_type = excluded.raw_battle_type,
            hostile_id = excluded.hostile_id,
            hostile_name = excluded.hostile_name,
            hostile_family = excluded.hostile_family,
            hostile_level = excluded.hostile_level,
            hostile_ship_type = excluded.hostile_ship_type,
            hostile_hull_type = excluded.hostile_hull_type,
            hostile_strength = excluded.hostile_strength,
            hostile_warp = excluded.hostile_warp,
            systems_json = excluded.systems_json,
            rewards_json = excluded.rewards_json,
            exact_hp_match = excluded.exact_hp_match,
            hull_hp_delta = excluded.hull_hp_delta,
            shield_hp_delta = excluded.shield_hp_delta,
            match_method = excluded.match_method,
            matched_at = CURRENT_TIMESTAMP
    `).run(
        eventId,
        journal?.id?.toString?.() ?? null,
        journal?.battle_time ?? null,
        journal?.target_id?.toString?.() ?? null,
        targetFleet?.deployed_fleet?.uid?.toString?.() ?? journal?.target_id?.toString?.() ?? null,
        targetNameFromJournal(journal),
        targetLevel,
        targetFleet?.hull_ids?.[0] ?? targetFleet?.deployed_fleet?.hull_id ?? null,
        Number.isFinite(targetHullHp) ? targetHullHp : null,
        Number.isFinite(targetShieldHp) ? targetShieldHp : null,
        journal?.chest_drop?.loot_roll_key ?? null,
        Number(journal?.battle_type) || null,
        candidate.hostile_id,
        candidate.hostile_name,
        candidate.hostile_family,
        candidate.hostile_level,
        candidate.hostile_ship_type,
        candidate.hostile_hull_type,
        candidate.hostile_strength,
        candidate.hostile_warp,
        candidate.systems_json,
        candidate.rewards_json,
        candidate.exact_hp_match,
        candidate.hull_hp_delta,
        candidate.shield_hp_delta,
        candidate.exact_hp_match ? "exact_level_hull_shield_hp" : "nearest_level_hull_or_shield_hp",
    );
}

function extractAbilityTitle(text: string | null): string | null {
    if (!text) return null;
    const match = text.match(/<color=[^>]+>([^<]+)<\/color>/);
    return match?.[1] ?? text.split("\n").find(Boolean) ?? null;
}

function lookupAbilityName(abilityId: unknown, officerId?: unknown): string | null {
    const id = Number(abilityId);
    if (!Number.isFinite(id)) return null;

    const officer = Number.isFinite(Number(officerId)) ? gameData?.officer?.[Number(officerId)] : null;
    for (const ability of [officer?.ability, officer?.captain_ability, officer?.below_decks_ability]) {
        if (ability?.id === id) {
            return extractAbilityTitle(
                lookupTranslation(
                    gameData?.translations?.officers,
                    ability.loca_id,
                    "officer_tooltip_description",
                )
            );
        }
    }

    return (
        lookupTranslation(gameData?.translations?.officer_abilities, id, "officer_ability_name") ??
        lookupTranslation(gameData?.translations?.officer_abilities, id, "officer_ability_description")
    );
}

function lookupBattleLogAbilitySource(abilityId: unknown, sourceId: unknown): { source: string | null; sourceName: string | null; abilityName: string | null } {
    const ability = Number(abilityId);
    const source = Number(sourceId);
    if (!Number.isFinite(ability)) {
        return { source: null, sourceName: null, abilityName: null };
    }

    const officer = Number.isFinite(source) ? gameData?.officer?.[source] : null;
    if (officer) {
        const officerName = lookupOfficerName(source);
        return {
            source: "OFFICER ABILITY",
            sourceName: officerName,
            abilityName: lookupAbilityName(ability, source),
        };
    }

    const forbiddenTech = Number.isFinite(source) ? gameData?.forbidden_tech?.[source] : null;
    if (forbiddenTech) {
        const sourceName =
            lookupTranslation(gameData?.translations?.forbidden_tech, forbiddenTech?.loca_id, "forbidden_tech_name")
            ?? String(source);
        const sourceType = Number(forbiddenTech?.tech_type) === 1 ? "CHAOS TECH" : "FORBIDDEN TECH";
        const buff = Array.isArray(forbiddenTech?.buffs)
            ? forbiddenTech.buffs.flatMap((group: any) => Array.isArray(group?.buffs) ? group.buffs : [])
                .find((entry: any) => Number(entry?.id) === ability)
            : null;
        const abilityName =
            lookupTranslation(gameData?.translations?.forbidden_tech, buff?.loca_id, "forbidden_tech_buff_name")
            ?? lookupTranslation(gameData?.translations?.forbidden_tech, ability, "forbidden_tech_buff_name")
            ?? String(ability);
        return { source: sourceType, sourceName, abilityName };
    }

    return {
        source: null,
        sourceName: null,
        abilityName: lookupAbilityName(ability, sourceId),
    };
}

function lookupPlayerName(rawOrJournal: any, playerId: unknown): string | null {
    if (!playerId) return null;
    const root = rawOrJournal?.journal ? rawOrJournal : { journal: rawOrJournal };
    const names = root?.names ?? root?.journal?.names ?? {};
    const entry = names[String(playerId)] ?? names[playerId as any];
    if (!entry) return String(playerId);
    if (typeof entry === "string") return entry;
    if (entry.alliance_tag && entry.name) return `[${entry.alliance_tag}] ${entry.name}`;
    return entry.name ?? String(playerId);
}

function firstFleetValue(fleetData: any, fleetKey: string) {
    const fleets = fleetData?.deployed_fleets;
    return fleets?.[fleetKey] ?? fleetData?.deployed_fleet ?? null;
}

function insertShipsFromParsed(eventId: number, parsedData: any, rawOrJournal: any) {
    const insertShip = db.prepare(`
        INSERT INTO stfc_parsed_ships (
            event_id,
            side,
            ship_index,
            ship_id,
            player_id,
            display_name,
            player_name,
            ship_name,
            ship_level,
            hull_id,
            initial_hhp,
            final_hhp,
            max_hhp,
            initial_shp,
            final_shp,
            max_shp,
            officers_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const ship of parsedData?.allShips ?? []) {
        const fleetKey = String(ship.fleetId ?? "");
        const fleet = firstFleetValue(ship.fleetData, fleetKey);
        const hullId = ship.fleetData?.hull_ids?.[ship.infoIndex] ?? ship.fleetInfo?.hull_ids?.[ship.infoIndex] ?? null;
        const level = ship.fleetData?.initial_ship_levels?.[ship.infoIndex] ?? ship.fleetInfo?.ship_levels?.[ship.infoIndex] ?? null;
        const locaId = ship.fleetData?.ref_ids?.loca_id ?? ship.fleetInfo?.ref_ids?.loca_id ?? null;
        const parsedShip = lookupParsedShipName(hullId, locaId, level);
        const officers = ship.fleetData?.fleets_officers?.[fleetKey] ?? [];

        insertShip.run(
            eventId,
            ship.side ?? null,
            (ship.infoIndex ?? 0) + 1,
            dbId(ship.shipId),
            ship.playerId ?? fleet?.uid ?? null,
            ship.displayName ?? null,
            lookupPlayerName(rawOrJournal, ship.playerId ?? fleet?.uid),
            parsedShip.nameWithLevel ?? parsedShip.name ?? lookupShipName(hullId),
            level,
            hullId,
            ship.fleetData?.initial_ship_hps?.[ship.infoIndex] ?? null,
            ship.fleetData?.final_ship_hps?.[ship.infoIndex] ?? null,
            ship.fleetData?.max_ship_hps?.[ship.infoIndex] ?? null,
            ship.fleetData?.initial_ship_shps?.[ship.infoIndex] ?? null,
            ship.fleetData?.final_ship_shps?.[ship.infoIndex] ?? null,
            ship.fleetData?.max_ship_shps?.[ship.infoIndex] ?? null,
            officers.length ? JSON.stringify(officers) : null
        );
    }
}

function insertOfficersFromParsed(eventId: number, parsedData: any, rawOrJournal: any) {
    const insertOfficer = db.prepare(`
        INSERT INTO stfc_parsed_officers (
            event_id,
            ship_id,
            player_id,
            side,
            fleet_key,
            slot_index,
            officer_id,
            officer_name,
            officer_level,
            officer_rank,
            level,
            rank,
            is_captain,
            is_bridge
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const ship of parsedData?.allShips ?? []) {
        const fleetKey = String(ship.fleetId ?? "");
        const officers = ship.fleetData?.fleets_officers?.[fleetKey] ?? [];
        officers.forEach((officer: any, index: number) => {
            if (!officer) return;
            insertOfficer.run(
                eventId,
                dbId(ship.shipId),
                ship.playerId ?? null,
                ship.side ?? null,
                fleetKey,
                index + 1,
                officer.id ?? null,
                lookupOfficerName(officer.id),
                officer.level ?? null,
                officer.rank ?? null,
                officer.level ?? null,
                officer.rank ?? null,
                index === 0 ? 1 : 0,
                index < 3 ? 1 : 0
            );
        });
    }
}

function shipDisplay(parsedData: any, shipId: unknown): string | null {
    const ship = parsedData?.shipById?.[String(shipId)];
    return ship?.displayName ?? (shipId !== undefined && shipId !== null ? String(shipId) : null);
}

function eventText(evt: any, parsedData: any): string | null {
    const subject = shipDisplay(parsedData, evt?.ship);
    const object = shipDisplay(parsedData, evt?.target ?? evt?.object);
    if (evt?.type === "ability") {
        const ability = lookupBattleLogAbilitySource(evt.ability, evt.officer);
        const sourceName = ability.sourceName ?? String(evt.officer ?? "");
        const abilityName = ability.abilityName ?? String(evt.ability ?? "");
        const source = ability.source ? ` ${ability.source.toLowerCase()}` : " ability";
        return `${subject ?? "Unknown ship"}${source} ${sourceName} applied ${abilityName}`;
    }
    if (evt?.type === "attack") {
        return `${subject ?? "Unknown ship"} attacked ${object ?? "Unknown target"}`;
    }
    return evt?.type ? String(evt.type) : null;
}

function formatAmount(value: unknown): string {
    return typeof value === "number" && Number.isFinite(value)
        ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
        : String(value ?? "");
}

function dbId(value: unknown): string | number | null {
    if (value === undefined || value === null) return null;
    return typeof value === "bigint" ? value.toString() : String(value);
}

function insertBattleEventsFromParsed(eventId: number, parsedData: any) {
    const insertEvent = db.prepare(`
        INSERT INTO stfc_parsed_events (
            event_id,
            round_num,
            subround_num,
            event_index,
            subject,
            subject_name,
            verb,
            object_id,
            object_name,
            weapon_id,
            weapon_name,
            value,
            damage_std,
            damage_std_mitigated,
            damage_iso,
            damage_iso_mitigated,
            damage_apex_mitigated,
            damage_to_shp,
            damage_to_hhp,
            crit,
            officer_id,
            officer_name,
            ability_id,
            ability_name,
            event_text,
            damage_polaron,
            damage_polaron_mitigated,
            damage_infusion,
            damage_infusion_mitigated
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const battleLog = Array.isArray(parsedData?.battleLog) ? parsedData.battleLog : [];
    for (let r = 0; r < battleLog.length; r += 1) {
        const round = battleLog[r];
        const hullRepairs = Array.isArray(round?.hullRepairs) ? round.hullRepairs : [];
        const hullMelts = Array.isArray(round?.hullMelts) ? round.hullMelts : [];

        for (let h = 0; h < hullRepairs.length; h += 1) {
            const repair = hullRepairs[h];
            const shipId = repair?.ship ?? null;
            const amount = typeof repair?.hull_repaired === "number" && Number.isFinite(repair.hull_repaired)
                ? repair.hull_repaired
                : null;
            const subjectName = shipDisplay(parsedData, shipId);

            insertEvent.run(
                eventId,
                r + 1,
                0,
                h + 1,
                dbId(shipId),
                subjectName,
                "hull_repair",
                null,
                null,
                null,
                null,
                amount,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                `${subjectName ?? "Unknown ship"} repaired ${formatAmount(amount)} hull`,
                null, null, null, null
            );
        }

        for (let h = 0; h < hullMelts.length; h += 1) {
            const melt = hullMelts[h];
            const shipId = melt?.ship ?? null;
            const targetId = melt?.target ?? melt?.object ?? null;
            const amount = melt?.damage_taken_hhp ?? normalizeValue(melt);
            const subjectName = shipDisplay(parsedData, shipId);
            const objectName = shipDisplay(parsedData, targetId);

            insertEvent.run(
                eventId,
                r + 1,
                0,
                1001 + h,
                dbId(shipId),
                subjectName,
                "hull_melt",
                dbId(targetId),
                objectName,
                null,
                null,
                melt?.melt_hhp ?? amount,
                melt?.damage_std ?? null,
                melt?.damage_std_mitigated ?? null,
                melt?.damage_iso_unmitigated ?? melt?.damage_iso ?? null,
                melt?.damage_iso_mitigated ?? null,
                melt?.damage_apex_mitigated ?? null,
                melt?.damage_taken_shield ?? melt?.damage_to_shp ?? null,
                melt?.damage_taken_hull ?? melt?.damage_to_hhp ?? amount,
                normalizeCrit(melt),
                null,
                null,
                null,
                null,
                `${subjectName ?? "Unknown ship"} hull melt${objectName ? ` against ${objectName}` : ""}${amount !== null ? ` for ${formatAmount(amount)}` : ""}`,
                null, null, null, null
            );
        }

        const subRounds = Array.isArray(round?.subRounds) ? round.subRounds : [];
        for (let s = 0; s < subRounds.length; s += 1) {
            const events = Array.isArray(subRounds[s]?.events) ? subRounds[s].events : [];
            for (let e = 0; e < events.length; e += 1) {
                const evt = events[e];
                const objectId = evt?.target ?? evt?.object ?? null;
                const abilityId = evt?.ability ?? null;
                const ability = evt?.type === "ability"
                    ? lookupBattleLogAbilitySource(abilityId, evt?.officer)
                    : { sourceName: null, abilityName: null };
                insertEvent.run(
                    eventId,
                    r + 1,
                    s + 1,
                    e + 1,
                    dbId(evt?.ship ?? evt?.subject),
                    shipDisplay(parsedData, evt?.ship),
                    evt?.type ?? evt?.verb ?? null,
                    dbId(objectId),
                    shipDisplay(parsedData, objectId),
                    evt?.weapon ?? evt?.weapon_id ?? null,
                    evt?.weapon ? String(evt.weapon) : null,
                    normalizeValue(evt),
                    evt?.damage_std ?? null,
                    evt?.damage_std_mitigated ?? null,
                    evt?.damage_iso_unmitigated ?? evt?.damage_iso ?? null,
                    evt?.damage_iso_mitigated ?? null,
                    evt?.damage_apex_mitigated ?? null,
                    evt?.damage_taken_shield ?? evt?.damage_to_shp ?? null,
                    evt?.damage_taken_hull ?? evt?.damage_to_hhp ?? null,
                    normalizeCrit(evt),
                    evt?.officer ?? null,
                    ability.sourceName ?? lookupOfficerName(evt?.officer),
                    abilityId,
                    ability.abilityName ?? lookupAbilityName(abilityId, evt?.officer),
                    eventText(evt, parsedData),
                    evt?.damage_polaron ?? null,
                    evt?.damage_polaron_mitigated ?? null,
                    evt?.damage_infusion ?? null,
                    evt?.damage_infusion_mitigated ?? null
                );
            }
        }
    }
}

const backgroundCandidates = new ParseCandidates(db);
export async function parseBatch(limit = 25, bounded = false, eventIds?:number[]) {
    const safeLimit = Math.max(1, Math.min(limit, 500));
    const candidates = eventIds ? {hasMore:false, rows: db.prepare(`SELECT e.id,e.raw_json FROM stfc_events e
        WHERE e.id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM stfc_parsed_battles pb WHERE pb.event_id=e.id)
        AND (e.type='battlelog' OR e.battle_id IS NOT NULL
            OR e.raw_json LIKE '%"battle_log"%' OR e.raw_json LIKE '%"battleLog"%')
        ORDER BY e.id LIMIT ?`).all(JSON.stringify(eventIds),safeLimit) as SourceEventRow[]}
        : bounded ? backgroundCandidates.next(safeLimit) : null;
    const rows = candidates ? candidates.rows : db.prepare(`
        SELECT e.id, e.raw_json
        FROM stfc_events e
        LEFT JOIN stfc_parsed_battles pb
          ON pb.event_id = e.id
        WHERE pb.event_id IS NULL
          AND (
            e.type = 'battlelog'
            OR e.battle_id IS NOT NULL
            OR e.raw_json LIKE '%"battle_log"%'
            OR e.raw_json LIKE '%"battleLog"%'
          )
        ORDER BY e.id ASC
        LIMIT ?
    `).all(safeLimit) as SourceEventRow[];

    const results: ParsedResult[] = [];

    for (const row of rows) {
        try {
            const raw = JSON.parse(row.raw_json ?? "{}");
            const parsedJson = await parseWithFrontendParser(raw);
            saveFrontendParse(Number(row.id), { parsed_json: parsedJson });
            results.push({
                id: Number(row.id),
                ok: true,
                battleId: parsedJson?.battleId?.toString?.() ?? null,
                rounds: Array.isArray(parsedJson?.battleLog) ? parsedJson.battleLog.length : 0,
                subRounds: 0,
                attacks: 0,
            });
        } catch (error) {
            results.push({
                id: Number(row.id),
                ok: false,
                reason: error instanceof Error ? error.message : "unknown parse error",
            });
        }
    }

    return {
        scanned: rows.length,
        parsed: results.filter((row) => row.ok).length,
        failed: results.filter((row) => !row.ok).length,
        disabled: false,
        message: "Frontend parser catch-up completed.",
        hasMore: candidates?.hasMore ?? false,
        results,
    };
}

export function backfillHostileRepGains(limit = 0) {
    const rows = db.prepare(`
        SELECT id, raw_json
        FROM stfc_events
        WHERE raw_json IS NOT NULL
        ORDER BY id ASC
        ${limit > 0 ? "LIMIT ?" : ""}
    `).all(...(limit > 0 ? [Math.max(1, limit)] : [])) as SourceEventRow[];

    let scanned = 0;
    let populated = 0;
    let failed = 0;

    const tx = db.transaction(() => {
        for (const row of rows) {
            scanned += 1;
            try {
                const normalized = row.raw_json ? normalizeRawJson(row.raw_json) : null;
                if (!normalized) continue;
                db.prepare(`DELETE FROM stfc_hostile_rep_gains WHERE event_id = ?`).run(row.id);
                db.prepare(`DELETE FROM stfc_battle_hostile_matches WHERE event_id = ?`).run(row.id);
                insertHostileRepGains(row.id, normalized);
                insertBattleHostileMatch(row.id, normalized);
                const count = db.prepare(`
                    SELECT COUNT(1) AS count
                    FROM stfc_hostile_rep_gains
                    WHERE event_id = ?
                `).get(row.id) as { count: number };
                if (count.count > 0) populated += 1;
            } catch {
                failed += 1;
            }
        }
    });

    tx();
    return { scanned, populated, failed };
}
