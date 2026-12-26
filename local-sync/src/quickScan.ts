import { createHash } from "node:crypto";
import { db } from "./db";

type ProtoField = {
    field: number;
    wireType: number;
    value?: number | string;
    hex?: string;
    float?: number;
    fields?: ProtoField[];
};

type DecodedPair = {
    id: number | null;
    value: number | null;
    float_value?: number | null;
    path?: string;
};

export type NormalizedQuickScan = {
    scan_id?: string;
    source?: string;
    player_id?: string | null;
    player_name?: string | null;
    scan_type?: string | null;
    level?: number | null;
    owner_user_id?: string | null;
    owner_id?: string | null;
    owner_name?: string | null;
    owner_level?: number | null;
    owner_alliance_id?: string | null;
    num_drydocks?: number | null;
    num_defence_platforms?: number | null;
    current_shield_hp?: number | null;
    max_shield_hp?: number | null;
    current_hp?: number | null;
    max_hp?: number | null;
    resources?: unknown;
    shield_triggered_on?: string | null;
    shield_expiry_time?: string | null;
    ceasefire_broken_at?: string | null;
    raw_hex?: string | null;
    decoded_json?: unknown;
    raw_json?: unknown;
};

function cleanHex(value: unknown) {
    if (typeof value !== "string") return null;
    const text = value.trim().replace(/^hex:/i, "").replace(/\s+/g, "");
    if (!text || text.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(text)) return null;
    return text.toLowerCase();
}

function nonHexText(value: unknown) {
    if (value == null) return null;
    const text = String(value).trim();
    if (/^hex:/i.test(text) || cleanHex(text)) return null;
    return text || null;
}

function numberOrNull(value: unknown) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function positiveNumberOrNull(value: unknown) {
    const number = numberOrNull(value);
    return number !== null && number > 0 ? number : null;
}

function timestampText(value: unknown) {
    if (value == null || value === "") return null;
    if (typeof value === "string") {
        const text = value.trim();
        if (!text || text === "0") return null;
        if (!/^-?\d+(\.\d+)?$/.test(text)) return nonHexText(text);
    }

    const number = numberOrNull(value);
    if (number !== null && number > 0) {
        const ms = number > 10_000_000_000 ? number : number * 1000;
        const date = new Date(ms);
        if (!Number.isNaN(date.getTime())) return date.toISOString();
    }

    return nonHexText(value);
}

function objectOrNull(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function readVarint(buffer: Buffer, offset: number, end: number) {
    let value = 0n;
    let shift = 0n;
    let index = offset;

    while (index < end) {
        const byte = buffer[index++];
        value |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) return { value: Number(value), offset: index };
        shift += 7n;
    }

    throw new Error("Unexpected end of varint");
}

function printable(value: Buffer) {
    const text = value.toString("utf8");
    return /^[\x20-\x7e]+$/.test(text) ? text : null;
}

function parseFields(buffer: Buffer, start = 0, end = buffer.length, depth = 0): ProtoField[] {
    const fields: ProtoField[] = [];
    let offset = start;

    while (offset < end) {
        const key = readVarint(buffer, offset, end);
        offset = key.offset;
        const field = key.value >> 3;
        const wireType = key.value & 7;

        if (field <= 0) break;

        if (wireType === 0) {
            const entry = readVarint(buffer, offset, end);
            offset = entry.offset;
            fields.push({ field, wireType, value: entry.value });
            continue;
        }

        if (wireType === 1) {
            if (offset + 8 > end) break;
            const slice = buffer.subarray(offset, offset + 8);
            fields.push({ field, wireType, hex: slice.toString("hex") });
            offset += 8;
            continue;
        }

        if (wireType === 2) {
            const length = readVarint(buffer, offset, end);
            offset = length.offset;
            if (length.value < 0 || offset + length.value > end) {
                fields.push({ field, wireType, hex: buffer.subarray(offset).toString("hex") });
                break;
            }

            const slice = buffer.subarray(offset, offset + length.value);
            const text = printable(slice);
            const nested = !text && depth < 8 ? safeParseFields(slice, depth + 1) : undefined;
            fields.push({ field, wireType, value: text ?? undefined, hex: text ? undefined : slice.toString("hex"), fields: nested });
            offset += length.value;
            continue;
        }

        if (wireType === 5) {
            if (offset + 4 > end) break;
            const slice = buffer.subarray(offset, offset + 4);
            fields.push({
                field,
                wireType,
                hex: slice.toString("hex"),
                float: slice.readFloatLE(0),
                value: slice.readUInt32LE(0),
            });
            offset += 4;
            continue;
        }

        fields.push({ field, wireType, hex: buffer.subarray(offset).toString("hex") });
        break;
    }

    return fields;
}

function safeParseFields(buffer: Buffer, depth: number) {
    try {
        const fields = parseFields(buffer, 0, buffer.length, depth);
        return fields.length ? fields : undefined;
    } catch {
        return undefined;
    }
}

function firstStringField(fields: ProtoField[], fieldNumber: number) {
    return fields.find((field) => field.field === fieldNumber && typeof field.value === "string")?.value as string | undefined;
}

function firstNumericField(fields: ProtoField[], fieldNumber: number) {
    return fields.find((field) => field.field === fieldNumber && typeof field.value === "number")?.value as number | undefined;
}

function likelyLevel(fields: ProtoField[]) {
    const fixedFloat = fields
        .filter((field) => field.wireType === 5 && typeof field.float === "number")
        .map((field) => field.float as number)
        .find((value) => Number.isInteger(value) && value > 0 && value <= 100);
    const numericLevel = firstNumericField(fields, 11);
    return fixedFloat ?? (typeof numericLevel === "number" && numericLevel > 0 && numericLevel <= 100 ? numericLevel : null);
}

function collectIdValuePairs(fields: ProtoField[], path: number[] = []) {
    const pairs: DecodedPair[] = [];

    for (const field of fields) {
        if (!field.fields?.length) continue;

        const nestedPath = [...path, field.field];
        const id = firstNumericField(field.fields, 1) ?? null;
        const valueField = field.fields.find((child) => child.field === 2 && typeof child.value === "number");
        const value = typeof valueField?.value === "number" ? valueField.value : null;
        const floatValue = typeof valueField?.float === "number" && Number.isFinite(valueField.float)
            ? valueField.float
            : null;

        const usableId = id !== null && Number.isSafeInteger(id) && id >= 0 && id <= 10_000_000;
        if (usableId && (value !== null || floatValue !== null)) {
            pairs.push({
                id,
                value,
                float_value: floatValue,
                path: nestedPath.join("."),
            });
        }

        pairs.push(...collectIdValuePairs(field.fields, nestedPath));
    }

    const seen = new Set<string>();
    return pairs.filter((pair) => {
        const key = `${pair.path}|${pair.id}|${pair.value}|${pair.float_value ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function countFields(fields: ProtoField[]): number {
    return fields.reduce((total, field) => total + 1 + (field.fields ? countFields(field.fields) : 0), 0);
}

function stableScanId(scan: NormalizedQuickScan) {
    const input = [
        scan.source ?? "quick_scan",
        scan.player_id ?? "",
        scan.player_name ?? "",
        scan.raw_hex ?? JSON.stringify(scan.raw_json ?? {}),
    ].join("|");
    return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

function decodeQuickScanHex(hex: string) {
    const buffer = Buffer.from(hex, "hex");
    const fields = safeParseFields(buffer, 0) ?? [];
    const playerId = firstStringField(fields, 1) ?? null;
    const repeatedPairs = collectIdValuePairs(fields);

    return {
        player_id: playerId,
        level: likelyLevel(fields),
        repeated_pairs: repeatedPairs,
        field_count: countFields(fields),
    };
}

function normalizeOne(value: any, source: string): NormalizedQuickScan | null {
    if (!value) return null;

    const item = value?.payload && typeof value.payload === "object" && !cleanHex(value.payload)
        ? value.payload
        : value;

    const rawHex =
        cleanHex(item) ??
        cleanHex(item?.hex) ??
        cleanHex(item?.raw_hex) ??
        cleanHex(item?.rawHex) ??
        cleanHex(item?.payload) ??
        cleanHex(item?.raw) ??
        cleanHex(item?.data) ??
        cleanHex(item?.id) ??
        cleanHex(item?.attributes?.id) ??
        cleanHex(item?.attributes?.payload) ??
        cleanHex(item?.attributes?.raw_hex) ??
        cleanHex(item?.attributes?.rawHex) ??
        cleanHex(item?.attributes?.hex);

    const attributes = item?.attributes ?? item?.scan ?? item?.quick_scan ?? item;
    const ownerUserId =
        nonHexText(attributes?.owner_user_id) ??
        nonHexText(attributes?.ownerUserId) ??
        null;
    const ownerId =
        nonHexText(attributes?.owner_id) ??
        nonHexText(attributes?.ownerId) ??
        null;
    const playerId =
        ownerUserId ??
        ownerId ??
        nonHexText(attributes?.player_id) ??
        nonHexText(attributes?.user_id) ??
        nonHexText(attributes?.uid) ??
        null;
    const ownerName =
        nonHexText(attributes?.owner_name) ??
        nonHexText(attributes?.ownerName) ??
        null;
    const playerName =
        ownerName ??
        nonHexText(attributes?.player_name) ??
        nonHexText(attributes?.name) ??
        null;

    if (!rawHex && !playerId && !playerName) return null;

    const decoded = rawHex ? decodeQuickScanHex(rawHex) : null;
    const attributeLevel = positiveNumberOrNull(attributes?.level);
    const ownerLevel = positiveNumberOrNull(attributes?.owner_level ?? attributes?.ownerLevel);
    const allianceStarbaseLevel = positiveNumberOrNull(attributes?.alliance_starbase_level ?? attributes?.allianceStarbaseLevel);
    const normalizedOwnerLevel = attributeLevel ?? ownerLevel ?? allianceStarbaseLevel ?? decoded?.level ?? null;
    const scan: NormalizedQuickScan = {
        source,
        player_id: String(playerId ?? decoded?.player_id ?? "") || null,
        player_name: playerName ? String(playerName) : null,
        scan_type: String(value?.type ?? item?.scan_type ?? item?.type ?? "quick_scan"),
        level: normalizedOwnerLevel,
        owner_user_id: ownerUserId ?? decoded?.player_id ?? null,
        owner_id: ownerId ?? ownerUserId ?? decoded?.player_id ?? null,
        owner_name: ownerName,
        owner_level: normalizedOwnerLevel,
        owner_alliance_id: nonHexText(attributes?.owner_alliance_id ?? attributes?.ownerAllianceId ?? attributes?.alliance_id ?? attributes?.allianceId),
        num_drydocks: numberOrNull(attributes?.num_drydocks ?? attributes?.numDrydocks),
        num_defence_platforms: numberOrNull(attributes?.num_defence_platforms ?? attributes?.numDefencePlatforms),
        current_shield_hp: numberOrNull(attributes?.current_shield_hp ?? attributes?.currentShieldHp),
        max_shield_hp: numberOrNull(attributes?.max_shield_hp ?? attributes?.maxShieldHp),
        current_hp: numberOrNull(attributes?.current_hp ?? attributes?.currentHp),
        max_hp: numberOrNull(attributes?.max_hp ?? attributes?.maxHp),
        resources: objectOrNull(attributes?.resources),
        shield_triggered_on: timestampText(attributes?.shield_triggered_on ?? attributes?.shieldTriggeredOn),
        shield_expiry_time: timestampText(attributes?.shield_expiry_time ?? attributes?.shieldExpiryTime),
        ceasefire_broken_at: timestampText(attributes?.ceasefire_broken_at ?? attributes?.ceasefireBrokenAt),
        raw_hex: rawHex,
        decoded_json: decoded,
        raw_json: value,
    };
    scan.scan_id = stableScanId(scan);
    return scan;
}

export function isQuickScanPayload(body: any) {
    const type = String(body?.type ?? body?.sync_type ?? body?.syncType ?? "").toLowerCase();
    if (type.includes("quick_scan") || type.includes("quick-scan")) return true;
    if (body?.quick_scan_results || body?.quick_scan || body?.quickScan) return true;
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : body;
    const attributes = payload?.attributes ?? payload?.scan ?? payload?.quick_scan ?? payload;
    if (
        attributes?.owner_user_id !== undefined ||
        attributes?.owner_id !== undefined ||
        attributes?.owner_name !== undefined ||
        attributes?.owner_level !== undefined ||
        attributes?.alliance_starbase_level !== undefined ||
        attributes?.allianceStarbaseLevel !== undefined
    ) {
        return true;
    }
    return !!cleanHex(body) || !!cleanHex(body?.hex) || !!cleanHex(body?.payload) || !!cleanHex(body?.payload?.id);
}

export function normalizeQuickScanPayload(payload: unknown, source = "quick_scan") {
    const root = payload as any;
    const payloadSource = String(root?.source ?? root?.type ?? source).trim() || source;

    if (Array.isArray(payload)) {
        return payload.map((entry) => normalizeOne(entry, payloadSource)).filter(Boolean) as NormalizedQuickScan[];
    }

    const quickScanResults = root?.quick_scan_results ?? root?.quick_scan ?? root?.quickScan;
    if (quickScanResults && typeof quickScanResults === "object") {
        const values = Array.isArray(quickScanResults) ? quickScanResults : Object.values(quickScanResults);
        return values.map((entry) => normalizeOne(entry, payloadSource)).filter(Boolean) as NormalizedQuickScan[];
    }

    if (root?.payload && typeof root.payload === "object" && String(root?.type ?? "").toLowerCase().includes("quick_scan")) {
        const one = normalizeOne(root, payloadSource);
        return one ? [one] : [];
    }

    const one = normalizeOne(payload, payloadSource);
    return one ? [one] : [];
}

export function saveQuickScans(scans: NormalizedQuickScan[]) {
    const stmt = db.prepare(`
        INSERT INTO stfc_quick_scans (
            scan_id, source, player_id, player_name, scan_type, level,
            owner_user_id, owner_id, owner_name, owner_level, owner_alliance_id,
            num_drydocks, num_defence_platforms, current_shield_hp, max_shield_hp,
            current_hp, max_hp, resources_json, shield_triggered_on, shield_expiry_time,
            ceasefire_broken_at,
            raw_hex, decoded_json, raw_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(scan_id) DO UPDATE SET
            source = excluded.source,
            player_id = excluded.player_id,
            player_name = excluded.player_name,
            scan_type = excluded.scan_type,
            level = excluded.level,
            owner_user_id = excluded.owner_user_id,
            owner_id = excluded.owner_id,
            owner_name = excluded.owner_name,
            owner_level = excluded.owner_level,
            owner_alliance_id = excluded.owner_alliance_id,
            num_drydocks = excluded.num_drydocks,
            num_defence_platforms = excluded.num_defence_platforms,
            current_shield_hp = excluded.current_shield_hp,
            max_shield_hp = excluded.max_shield_hp,
            current_hp = excluded.current_hp,
            max_hp = excluded.max_hp,
            resources_json = excluded.resources_json,
            shield_triggered_on = excluded.shield_triggered_on,
            shield_expiry_time = excluded.shield_expiry_time,
            ceasefire_broken_at = excluded.ceasefire_broken_at,
            raw_hex = excluded.raw_hex,
            decoded_json = excluded.decoded_json,
            raw_json = excluded.raw_json,
            updated_at = CURRENT_TIMESTAMP
    `);

    const ids: string[] = [];
    const transaction = db.transaction(() => {
        for (const input of scans) {
            const scan = { ...input, scan_id: input.scan_id ?? stableScanId(input), source: input.source ?? "quick_scan" };
            stmt.run(
                scan.scan_id,
                scan.source,
                scan.player_id ?? null,
                scan.player_name ?? null,
                scan.scan_type ?? null,
                scan.level ?? null,
                scan.owner_user_id ?? null,
                scan.owner_id ?? null,
                scan.owner_name ?? null,
                scan.owner_level ?? null,
                scan.owner_alliance_id ?? null,
                scan.num_drydocks ?? null,
                scan.num_defence_platforms ?? null,
                scan.current_shield_hp ?? null,
                scan.max_shield_hp ?? null,
                scan.current_hp ?? null,
                scan.max_hp ?? null,
                JSON.stringify(scan.resources ?? null),
                scan.shield_triggered_on ?? null,
                scan.shield_expiry_time ?? null,
                scan.ceasefire_broken_at ?? null,
                scan.raw_hex ?? null,
                JSON.stringify(scan.decoded_json ?? null),
                JSON.stringify(scan.raw_json ?? scan),
            );
            ids.push(scan.scan_id);
        }
    });

    transaction();
    return { received: scans.length, saved: ids.length, ids };
}
