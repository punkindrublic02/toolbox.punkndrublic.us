import { db } from "./db";
import { sendGameChatMessage } from "./gameChatBridge";

type TerritorySlot = {
    alliance_id?: string | null;
    zone_number?: number | null;
    system_id?: string | null;
    system_name?: string | null;
    territory_name?: string | null;
};

function textOrNull(value: unknown, max = 160) {
    const text = String(value ?? "").trim();
    if (!text) return null;
    return text.slice(0, max);
}

function numberOrNull(value: unknown) {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

function boolishFalse(value: unknown) {
    return value === false || value === 0 || String(value ?? "").toLowerCase() === "false";
}

function cooldownMinutes() {
    const configured = Number(process.env.STFC_TC_ZERO_NODE_ALERT_COOLDOWN_MINUTES ?? 30);
    return Number.isFinite(configured) && configured > 0 ? configured : 30;
}

function zeroNodeThreshold() {
    const configured = Number(process.env.STFC_TC_ZERO_NODE_ALERT_THRESHOLD ?? 0);
    return Number.isFinite(configured) ? configured : 0;
}

function alertsEnabled() {
    return String(process.env.STFC_TC_ZERO_NODE_ALERTS ?? "true").toLowerCase() !== "false";
}

function findTerritorySlot(systemId: string | null, systemName: string | null): TerritorySlot | null {
    if (systemId) {
        const byId = db.prepare(`
            SELECT alliance_id, zone_number, system_id, system_name, territory_name
            FROM stfc_territory_slots
            WHERE system_id = ?
            ORDER BY updated_at DESC
            LIMIT 1
        `).get(systemId) as TerritorySlot | undefined;
        if (byId) return byId;
    }

    if (systemName) {
        const byName = db.prepare(`
            SELECT alliance_id, zone_number, system_id, system_name, territory_name
            FROM stfc_territory_slots
            WHERE lower(system_name) = lower(?)
            ORDER BY updated_at DESC
            LIMIT 1
        `).get(systemName) as TerritorySlot | undefined;
        if (byName) return byName;
    }

    return null;
}

function stableDedupeKey(input: {
    playerId: string | null;
    playerName: string | null;
    systemId: string | null;
    systemName: string | null;
    nodeId: string | null;
    coordsX: number | null;
    coordsY: number | null;
}) {
    return [
        input.playerId ?? input.playerName ?? "unknown_player",
        input.systemId ?? input.systemName ?? "unknown_system",
        input.nodeId ?? `${input.coordsX ?? "x"}:${input.coordsY ?? "y"}`,
    ].join("|").toLowerCase();
}

function formatCoords(x: number | null, y: number | null) {
    if (x === null || y === null) return null;
    return `${Math.round(x)}, ${Math.round(y)}`;
}

function shouldAnnounce(alert: any) {
    if (!alert?.last_announced_at) return true;
    const last = new Date(alert.last_announced_at).getTime();
    if (!Number.isFinite(last)) return true;
    return Date.now() - last >= cooldownMinutes() * 60 * 1000;
}

function buildAnnouncement(input: {
    playerName: string | null;
    systemName: string | null;
    systemId: string | null;
    territoryName: string | null;
    coordsX: number | null;
    coordsY: number | null;
    nodeAmount: number;
}) {
    const player = input.playerName ?? "Unknown miner";
    const system = input.systemName ?? (input.systemId ? `system ${input.systemId}` : "unknown system");
    const coords = formatCoords(input.coordsX, input.coordsY);
    const territory = input.territoryName ? ` / ${input.territoryName}` : "";
    const location = coords ? `${system}${territory} @ ${coords}` : `${system}${territory}`;
    return `[TC] ${player} appears to be sitting on a ${input.nodeAmount} node in ${location}. Please reset or move the miner.`;
}

export function isTcZeroNodeObservation(body: any) {
    const type = String(body?.type ?? body?.event ?? "").toLowerCase();
    return type === "tc_zero_node_observation" || type === "territory_zero_node" || type === "zero_node_miner";
}

export function ingestTcZeroNodeObservation(body: any) {
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : body;
    const isMining = payload?.is_mining ?? payload?.isMining ?? payload?.mining;
    if (boolishFalse(isMining)) {
        return { ok: true, type: "tc_zero_node_observation", ignored: "not_mining" };
    }

    const nodeAmount = numberOrNull(
        payload?.node_amount ??
        payload?.nodeAmount ??
        payload?.remaining_amount ??
        payload?.remainingAmount ??
        payload?.resource_amount ??
        payload?.resourceAmount ??
        payload?.amount
    );
    if (nodeAmount === null) {
        return { ok: false, type: "tc_zero_node_observation", error: "node amount is required" };
    }
    if (nodeAmount > zeroNodeThreshold()) {
        return { ok: true, type: "tc_zero_node_observation", ignored: "node_not_empty", node_amount: nodeAmount };
    }

    const systemId = textOrNull(payload?.system_id ?? payload?.systemId ?? payload?.node_address?.system, 80);
    const systemName = textOrNull(payload?.system_name ?? payload?.systemName ?? payload?.system, 120);
    const territorySlot = findTerritorySlot(systemId, systemName);
    if (!territorySlot && payload?.tc_system !== true && payload?.is_tc_system !== true && payload?.territory_system !== true) {
        return { ok: true, type: "tc_zero_node_observation", ignored: "not_tc_system", system_id: systemId, system_name: systemName };
    }

    const playerId = textOrNull(payload?.player_id ?? payload?.playerId ?? payload?.owner_id ?? payload?.ownerId, 120);
    const playerName = textOrNull(payload?.player_name ?? payload?.playerName ?? payload?.owner_name ?? payload?.ownerName, 120);
    const coordsX = numberOrNull(payload?.coords_x ?? payload?.coordsX ?? payload?.x ?? payload?.coordinates?.x);
    const coordsY = numberOrNull(payload?.coords_y ?? payload?.coordsY ?? payload?.y ?? payload?.coordinates?.y);
    const nodeId = textOrNull(payload?.node_id ?? payload?.nodeId ?? payload?.target_id ?? payload?.targetId, 120);
    const nodeResourceId = textOrNull(payload?.node_resource_id ?? payload?.nodeResourceId ?? payload?.resource_id ?? payload?.resourceId, 80);
    const dedupeKey = stableDedupeKey({ playerId, playerName, systemId, systemName, nodeId, coordsX, coordsY });
    const now = new Date().toISOString();

    db.prepare(`
        INSERT INTO stfc_tc_zero_node_alerts (
            dedupe_key, player_id, player_name, alliance_id, system_id, system_name,
            territory_name, zone_number, coords_x, coords_y, node_id, node_resource_id,
            node_amount, source, raw_json, first_seen_at, last_seen_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(dedupe_key) DO UPDATE SET
            player_id = excluded.player_id,
            player_name = excluded.player_name,
            alliance_id = excluded.alliance_id,
            system_id = excluded.system_id,
            system_name = excluded.system_name,
            territory_name = excluded.territory_name,
            zone_number = excluded.zone_number,
            coords_x = excluded.coords_x,
            coords_y = excluded.coords_y,
            node_id = excluded.node_id,
            node_resource_id = excluded.node_resource_id,
            node_amount = excluded.node_amount,
            source = excluded.source,
            raw_json = excluded.raw_json,
            last_seen_at = excluded.last_seen_at
    `).run(
        dedupeKey,
        playerId,
        playerName,
        textOrNull(payload?.alliance_id ?? payload?.allianceId, 80) ?? territorySlot?.alliance_id ?? null,
        systemId ?? territorySlot?.system_id ?? null,
        systemName ?? territorySlot?.system_name ?? null,
        textOrNull(payload?.territory_name ?? payload?.territoryName, 120) ?? territorySlot?.territory_name ?? null,
        numberOrNull(payload?.zone_number ?? payload?.zoneNumber) ?? territorySlot?.zone_number ?? null,
        coordsX,
        coordsY,
        nodeId,
        nodeResourceId,
        nodeAmount,
        textOrNull(body?.source ?? payload?.source, 80) ?? "tc_zero_node_observation",
        JSON.stringify(body),
        now,
        now
    );

    const alert = db.prepare(`
        SELECT *
        FROM stfc_tc_zero_node_alerts
        WHERE dedupe_key = ?
    `).get(dedupeKey) as any;

    if (!alertsEnabled()) {
        return { ok: true, type: "tc_zero_node_observation", saved: true, announced: false, disabled: true };
    }
    if (!shouldAnnounce(alert)) {
        return { ok: true, type: "tc_zero_node_observation", saved: true, announced: false, cooldown: true };
    }

    const message = buildAnnouncement({
        playerName,
        systemName: systemName ?? territorySlot?.system_name ?? null,
        systemId: systemId ?? territorySlot?.system_id ?? null,
        territoryName: textOrNull(payload?.territory_name ?? payload?.territoryName, 120) ?? territorySlot?.territory_name ?? null,
        coordsX,
        coordsY,
        nodeAmount,
    });
    const sent = sendGameChatMessage(message, "tc-zero-node-alert");
    if (sent > 0) {
        db.prepare(`
            UPDATE stfc_tc_zero_node_alerts
            SET last_announced_at = ?, announce_count = announce_count + 1, last_send_count = ?
            WHERE dedupe_key = ?
        `).run(now, sent, dedupeKey);
    }

    return { ok: true, type: "tc_zero_node_observation", saved: true, announced: sent > 0, sent, message };
}

export function recentTcZeroNodeAlerts(limit = 50) {
    return db.prepare(`
        SELECT alert_id, player_id, player_name, alliance_id, system_id, system_name,
               territory_name, zone_number, coords_x, coords_y, node_id, node_resource_id,
               node_amount, source, first_seen_at, last_seen_at, last_announced_at,
               announce_count, last_send_count
        FROM stfc_tc_zero_node_alerts
        ORDER BY last_seen_at DESC
        LIMIT ?
    `).all(Math.max(1, Math.min(limit, 200)));
}
