import { createHash } from "node:crypto";
import { db } from "./db";

export type NormalizedTerritorySlot = {
    slot_id?: string;
    alliance_id?: string | null;
    zone_number?: number | null;
    system_id?: string | null;
    system_name?: string | null;
    territory_name?: string | null;
    territory_type?: string | null;
    starts_at?: string | null;
    ends_at?: string | null;
    state?: string | null;
    source?: string | null;
    raw_json?: unknown;
};

function textOrNull(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    return String(value).trim() || null;
}

function numberOrNull(value: unknown) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function dateOrNull(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value === "number" && Number.isFinite(value)) {
        const milliseconds = value > 10_000_000_000 ? value : value * 1000;
        const date = new Date(milliseconds);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }
    const date = new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function cleanSource(value: unknown, fallback = "territory_slots") {
    return (textOrNull(value) ?? fallback).slice(0, 80);
}

function stableSlotId(slot: NormalizedTerritorySlot) {
    const input = [
        slot.alliance_id ?? "",
        slot.zone_number ?? "",
        slot.system_id ?? "",
        slot.system_name ?? "",
        slot.territory_name ?? "",
        slot.starts_at ?? "",
        JSON.stringify(slot.raw_json ?? {}),
    ].join("|");
    return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

function firstText(...values: unknown[]) {
    for (const value of values) {
        const text = textOrNull(value);
        if (text) return text;
    }
    return null;
}

function firstNumber(...values: unknown[]) {
    for (const value of values) {
        const number = numberOrNull(value);
        if (number !== null) return number;
    }
    return null;
}

function firstDate(...values: unknown[]) {
    for (const value of values) {
        const date = dateOrNull(value);
        if (date) return date;
    }
    return null;
}

function objectValues(value: unknown) {
    if (!value || typeof value !== "object") return [];
    return Array.isArray(value) ? value : Object.values(value);
}

function requestUrl(root: any) {
    return firstText(
        root?.url,
        root?.path,
        root?.endpoint,
        root?.request_url,
        root?.requestUrl,
        root?.request?.url,
        root?.request?.path,
        root?.request?.endpoint,
        root?.meta?.url,
    ) ?? "";
}

function requestBody(root: any) {
    return root?.request_body
        ?? root?.requestBody
        ?? root?.request?.body
        ?? root?.body?.request
        ?? root?.payload?.request
        ?? root?.data?.request
        ?? null;
}

function looksLikeSlot(value: any) {
    if (!value || typeof value !== "object") return false;
    return Boolean(
        firstText(
            value.system_name,
            value.systemName,
            value.star_system,
            value.starSystem,
            value.star_system_name,
            value.system?.name,
            value.node?.system_name,
            value.territory_name,
            value.territoryName,
            value.territory?.name,
            value.slot_name,
            value.node_name,
            value.name,
        )
        || firstDate(
            value.starts_at,
            value.start_at,
            value.start_time,
            value.start,
            value.startAt,
            value.takeover_time,
            value.next_takeover_at,
            value.window_start,
        )
        || firstText(value.slot_id, value.slotId, value.id, value.uid),
    );
}

function findSlotArrays(root: any) {
    const candidates = [
        root?.slots,
        root?.territory_slots,
        root?.territorySlots,
        root?.alliance_territory_slots,
        root?.allianceTerritorySlots,
        root?.alliance_territory_slot,
        root?.allianceTerritorySlot,
        root?.territories,
        root?.alliance_territories,
        root?.allianceTerritories,
        root?.nodes,
        root?.windows,
        root?.takeovers,
        root?.data?.slots,
        root?.data?.territory_slots,
        root?.data?.territorySlots,
        root?.data?.alliance_territory_slots,
        root?.data?.allianceTerritorySlots,
        root?.data?.territories,
        root?.data?.nodes,
        root?.data?.windows,
        root?.payload?.slots,
        root?.payload?.territory_slots,
        root?.payload?.territorySlots,
        root?.payload?.alliance_territory_slots,
        root?.payload?.allianceTerritorySlots,
        root?.payload?.territories,
        root?.payload?.nodes,
        root?.payload?.windows,
        root?.response?.slots,
        root?.response?.territory_slots,
        root?.response?.territorySlots,
        root?.response?.alliance_territory_slots,
        root?.response?.allianceTerritorySlots,
        root?.response?.territories,
        root?.response?.nodes,
        root?.response?.windows,
        root?.body?.slots,
        root?.body?.territory_slots,
        root?.body?.territorySlots,
        root?.body?.alliance_territory_slots,
        root?.body?.allianceTerritorySlots,
        root?.body?.territories,
        root?.body?.nodes,
        root?.body?.windows,
        root?.decoded?.slots,
        root?.decoded?.territory_slots,
        root?.decoded?.territorySlots,
        root?.decoded?.alliance_territory_slots,
        root?.decoded?.allianceTerritorySlots,
        root?.decoded?.territories,
        root?.decoded?.nodes,
        root?.decoded?.windows,
        root?.result?.slots,
        root?.result?.territory_slots,
        root?.result?.territorySlots,
        root?.result?.alliance_territory_slots,
        root?.result?.allianceTerritorySlots,
        root?.result?.territories,
        root?.result?.nodes,
        root?.result?.windows,
    ];

    for (const candidate of candidates) {
        const values = objectValues(candidate);
        if (values.some(looksLikeSlot)) return values;
    }

    if (Array.isArray(root)) return root;
    return [];
}

function normalizeSlot(value: any, root: any, source: string): NormalizedTerritorySlot | null {
    if (!value || typeof value !== "object") return null;

    const originalRequestBody = requestBody(root);
    const allianceId = firstText(
        value.alliance_id,
        value.allianceId,
        root?.alliance_id,
        root?.allianceId,
        root?.payload?.alliance_id,
        root?.data?.alliance_id,
        originalRequestBody?.alliance_id,
        originalRequestBody?.allianceId,
    );
    const systemName = firstText(
        value.system_name,
        value.systemName,
        value.star_system,
        value.starSystem,
        value.star_system_name,
        value.starSystemName,
        value.system_name_localized,
        value.node?.system_name,
        value.node?.systemName,
        value.system?.name,
        value.system?.display_name,
        value.name,
    );
    const systemId = firstText(
        value.system_id,
        value.systemId,
        value.star_system_id,
        value.starSystemId,
        value.system?.id,
        value.node?.system_id,
        value.node?.systemId,
        value.node_address?.system,
    );
    const territoryName = firstText(
        value.territory_name,
        value.territoryName,
        value.territory?.name,
        value.slot_name,
        value.slotName,
        value.node_name,
    );

    const slot: NormalizedTerritorySlot = {
        alliance_id: allianceId,
        zone_number: firstNumber(value.zone_number, value.zone, value.tier, value.stars),
        system_id: systemId,
        system_name: systemName,
        territory_name: territoryName,
        territory_type: firstText(value.territory_type, value.territoryType, value.type, value.slot_type, value.node_type),
        starts_at: firstDate(
            value.starts_at,
            value.start_at,
            value.start_time,
            value.start,
            value.startAt,
            value.windowStart,
            value.takeover_time,
            value.takeoverTime,
            value.takeover_starts_at,
            value.takeoverStartsAt,
            value.next_takeover_at,
            value.nextTakeoverAt,
            value.capture_time,
            value.captureTime,
            value.window_start,
            value.territory?.starts_at,
            value.territory?.start_time,
        ),
        ends_at: firstDate(
            value.ends_at,
            value.end_at,
            value.end_time,
            value.end,
            value.endAt,
            value.window_end,
            value.windowEnd,
            value.territory?.ends_at,
            value.territory?.end_time,
        ),
        state: firstText(value.state, value.status, value.phase),
        source,
        raw_json: value,
    };

    if (!slot.system_name && !slot.system_id && !slot.territory_name) return null;
    slot.slot_id = firstText(value.slot_id, value.slotId, value.id, value.uid) ?? stableSlotId(slot);
    return slot;
}

export function isTerritorySlotsPayload(body: any) {
    const type = String(body?.type ?? body?.sync_type ?? body?.syncType ?? body?.endpoint ?? "").toLowerCase();
    if (type.includes("territory") && (type.includes("slot") || type.includes("takeover"))) return true;
    if (requestUrl(body).toLowerCase().includes("get_alliance_territory_slots")) return true;
    return findSlotArrays(body).length > 0;
}

export function normalizeTerritorySlotsPayload(payload: unknown, source = "territory_slots") {
    const root = payload as any;
    const url = requestUrl(root).toLowerCase();
    const payloadSource = cleanSource(
        root?.source
            ?? root?.type
            ?? root?.endpoint
            ?? (url.includes("get_alliance_territory_slots") ? "game_get_alliance_territory_slots" : source),
        source,
    );
    const values = findSlotArrays(root);
    return values
        .map((entry) => normalizeSlot(entry, root, payloadSource))
        .filter(Boolean) as NormalizedTerritorySlot[];
}

export function saveTerritorySlots(slots: NormalizedTerritorySlot[]) {
    const stmt = db.prepare(`
        INSERT INTO stfc_territory_slots (
            slot_id, alliance_id, zone_number, system_id, system_name,
            territory_name, territory_type, starts_at, ends_at, state,
            source, raw_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(slot_id) DO UPDATE SET
            alliance_id = excluded.alliance_id,
            zone_number = excluded.zone_number,
            system_id = excluded.system_id,
            system_name = excluded.system_name,
            territory_name = excluded.territory_name,
            territory_type = excluded.territory_type,
            starts_at = excluded.starts_at,
            ends_at = excluded.ends_at,
            state = excluded.state,
            source = excluded.source,
            raw_json = excluded.raw_json,
            updated_at = CURRENT_TIMESTAMP
    `);

    const ids: string[] = [];
    const transaction = db.transaction(() => {
        for (const input of slots) {
            const slot = { ...input, slot_id: input.slot_id ?? stableSlotId(input) };
            stmt.run(
                slot.slot_id,
                slot.alliance_id ?? null,
                slot.zone_number ?? null,
                slot.system_id ?? null,
                slot.system_name ?? null,
                slot.territory_name ?? null,
                slot.territory_type ?? null,
                slot.starts_at ?? null,
                slot.ends_at ?? null,
                slot.state ?? null,
                slot.source ?? "territory_slots",
                JSON.stringify(slot.raw_json ?? slot),
            );
            ids.push(slot.slot_id);
        }
    });

    transaction();
    return { received: slots.length, saved: ids.length, ids };
}
