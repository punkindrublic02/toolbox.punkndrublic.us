import { createHash } from "node:crypto";
import { db } from "./db";

type NormalizedAllianceEventScoreSnapshot = {
    snapshot_id?: string;
    alliance_id?: string | null;
    event_id?: string | null;
    event_title?: string | null;
    event_type?: string | null;
    starts_at?: string | null;
    ends_at?: string | null;
    captured_at?: string | null;
    source?: string | null;
    raw_json?: unknown;
    players: NormalizedAllianceEventPlayerScore[];
};

type NormalizedAllianceEventPlayerScore = {
    player_id?: string | null;
    player_name?: string | null;
    alliance_tag?: string | null;
    rank?: number | null;
    score?: number | null;
    level?: number | null;
    ops_level?: number | null;
    raw_json?: unknown;
};

function textOrNull(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    return String(value).trim() || null;
}

function numberOrNull(value: unknown) {
    if (typeof value === "string" && value.trim() === "") return null;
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
    return String(
        root?.url ??
        root?.path ??
        root?.endpoint ??
        root?.request?.url ??
        root?.request_url ??
        root?.requestUrl ??
        "",
    );
}

function rankingEventIdFromUrl(value: unknown) {
    const url = String(value ?? "");
    const match = url.match(/\/content\/v1\/products\/prime\/event\/rankings\/[^/]+\/([^/?#]+)/i);
    return match?.[1] ?? null;
}

function accountIdFromUrl(value: unknown) {
    const url = String(value ?? "");
    const match = url.match(/[?&]account_id=([^&#]+)/i);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function cleanSource(value: unknown, fallback = "alliance_event_scores") {
    return (textOrNull(value) ?? fallback).slice(0, 80);
}

function looksLikePlayerScore(value: any) {
    if (!value || typeof value !== "object") return false;
    const hasPlayer = firstText(value.player_id, value.playerId, value.user_id, value.userId, value.name, value.player_name, value.playerName);
    const hasScore = firstNumber(value.score, value.points, value.value, value.contribution, value.event_score, value.eventScore);
    return !!hasPlayer && hasScore !== null;
}

function findPlayerArrays(root: any) {
    const candidates = [
        root?.players,
        root?.player_scores,
        root?.playerScores,
        root?.scores,
        root?.rankings,
        root?.ranking,
        root?.entries,
        root?.results,
        root?.rows,
        root?.leaderboard,
        root?.leaderboards,
        root?.participants,
        root?.members,
        root?.data?.players,
        root?.data?.scores,
        root?.data?.rankings,
        root?.data?.ranking,
        root?.data?.entries,
        root?.data?.results,
        root?.data?.rows,
        root?.data?.leaderboard,
        root?.payload?.players,
        root?.payload?.scores,
        root?.payload?.rankings,
        root?.payload?.ranking,
        root?.payload?.entries,
        root?.payload?.results,
        root?.payload?.rows,
        root?.payload?.leaderboard,
        root?.response?.players,
        root?.response?.scores,
        root?.response?.rankings,
        root?.response?.ranking,
        root?.response?.entries,
        root?.response?.results,
        root?.response?.rows,
        root?.response?.leaderboard,
        root?.event?.players,
        root?.event?.scores,
        root?.event?.leaderboard,
    ];

    for (const candidate of candidates) {
        const values = objectValues(candidate);
        if (values.some(looksLikePlayerScore)) return values;
    }

    if (Array.isArray(root) && root.some(looksLikePlayerScore)) return root;
    return [];
}

function stableSnapshotId(snapshot: NormalizedAllianceEventScoreSnapshot) {
    const input = [
        snapshot.alliance_id ?? "",
        snapshot.event_id ?? "",
        snapshot.event_title ?? "",
        snapshot.captured_at ?? "",
        JSON.stringify(snapshot.players.map((player) => [
            player.player_id ?? "",
            player.player_name ?? "",
            player.score ?? "",
            player.rank ?? "",
        ])),
    ].join("|");
    return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

function normalizePlayer(value: any): NormalizedAllianceEventPlayerScore | null {
    if (!value || typeof value !== "object") return null;
    const player: NormalizedAllianceEventPlayerScore = {
        player_id: firstText(value.player_id, value.playerId, value.user_id, value.userId, value.id, value.uid),
        player_name: firstText(value.player_name, value.playerName, value.name, value.display_name, value.displayName, value.nickname),
        alliance_tag: firstText(value.alliance_tag, value.allianceTag, value.tag),
        rank: firstNumber(value.rank, value.position, value.place),
        score: firstNumber(value.score, value.points, value.value, value.contribution, value.event_score, value.eventScore),
        level: firstNumber(value.level, value.player_level, value.playerLevel),
        ops_level: firstNumber(value.ops_level, value.opsLevel, value.ops),
        raw_json: value,
    };

    if (!player.player_id && !player.player_name) return null;
    if (player.score === null || player.score === undefined) return null;
    return player;
}

export function isAllianceEventScoresPayload(body: any) {
    const type = String(body?.type ?? body?.sync_type ?? body?.syncType ?? body?.endpoint ?? "").toLowerCase();
    const url = requestUrl(body).toLowerCase();
    if (type.includes("alliance") && type.includes("event") && (type.includes("score") || type.includes("leaderboard"))) return true;
    if (url.includes("alliance") && url.includes("event") && (url.includes("score") || url.includes("leaderboard"))) return true;
    if (url.includes("/content/v1/products/prime/event/rankings/")) return true;
    const hasEventContext = Boolean(body?.event ?? body?.event_id ?? body?.eventId ?? body?.event_title ?? body?.eventTitle);
    return hasEventContext && findPlayerArrays(body).some(looksLikePlayerScore);
}

export function normalizeAllianceEventScoresPayload(payload: unknown, source = "alliance_event_scores") {
    const root = payload as any;
    const players = findPlayerArrays(root).map(normalizePlayer).filter(Boolean) as NormalizedAllianceEventPlayerScore[];
    if (!players.length) return [];

    const event = root?.event ?? root?.data?.event ?? root?.payload?.event ?? root;
    const url = requestUrl(root);
    const snapshot: NormalizedAllianceEventScoreSnapshot = {
        alliance_id: firstText(root?.alliance_id, root?.allianceId, root?.data?.alliance_id, root?.payload?.alliance_id, event?.alliance_id),
        event_id: firstText(event?.event_id, event?.eventId, event?.id, root?.event_id, root?.eventId, rankingEventIdFromUrl(url)),
        event_title: firstText(event?.title, event?.event_title, event?.eventTitle, event?.name, root?.title, root?.event_title),
        event_type: firstText(event?.event_type, event?.eventType, event?.type, root?.event_type, root?.type),
        starts_at: firstDate(event?.starts_at, event?.startsAt, event?.start_time, event?.startTime, event?.start),
        ends_at: firstDate(event?.ends_at, event?.endsAt, event?.end_time, event?.endTime, event?.end),
        captured_at: firstDate(root?.captured_at, root?.capturedAt, root?.timestamp, root?.created_at) ?? new Date().toISOString(),
        source: cleanSource(root?.source ?? root?.type ?? (url ? "prime_event_rankings" : source), source),
        raw_json: root,
        players,
    };
    if (!snapshot.alliance_id) snapshot.alliance_id = firstText(accountIdFromUrl(url));
    snapshot.snapshot_id = firstText(root?.snapshot_id, root?.snapshotId) ?? stableSnapshotId(snapshot);
    return [snapshot];
}

export function saveAllianceEventScoreSnapshots(snapshots: NormalizedAllianceEventScoreSnapshot[]) {
    const snapshotStmt = db.prepare(`
        INSERT INTO stfc_alliance_event_score_snapshots (
            snapshot_id, alliance_id, event_id, event_title, event_type,
            starts_at, ends_at, captured_at, source, raw_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(snapshot_id) DO UPDATE SET
            alliance_id = excluded.alliance_id,
            event_id = excluded.event_id,
            event_title = excluded.event_title,
            event_type = excluded.event_type,
            starts_at = excluded.starts_at,
            ends_at = excluded.ends_at,
            captured_at = excluded.captured_at,
            source = excluded.source,
            raw_json = excluded.raw_json,
            updated_at = CURRENT_TIMESTAMP
    `);

    const playerStmt = db.prepare(`
        INSERT INTO stfc_alliance_event_player_scores (
            snapshot_id, event_id, alliance_id, player_id, player_name, alliance_tag,
            rank, score, level, ops_level, raw_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(snapshot_id, player_id, player_name) DO UPDATE SET
            alliance_tag = excluded.alliance_tag,
            rank = excluded.rank,
            score = excluded.score,
            level = excluded.level,
            ops_level = excluded.ops_level,
            raw_json = excluded.raw_json,
            updated_at = CURRENT_TIMESTAMP
    `);

    let playersSaved = 0;
    const ids: string[] = [];
    const transaction = db.transaction(() => {
        for (const snapshot of snapshots) {
            const snapshotId = snapshot.snapshot_id ?? stableSnapshotId(snapshot);
            snapshotStmt.run(
                snapshotId,
                snapshot.alliance_id ?? null,
                snapshot.event_id ?? null,
                snapshot.event_title ?? null,
                snapshot.event_type ?? null,
                snapshot.starts_at ?? null,
                snapshot.ends_at ?? null,
                snapshot.captured_at ?? new Date().toISOString(),
                snapshot.source ?? "alliance_event_scores",
                JSON.stringify(snapshot.raw_json ?? snapshot),
            );
            ids.push(snapshotId);

            for (const player of snapshot.players) {
                playerStmt.run(
                    snapshotId,
                    snapshot.event_id ?? null,
                    snapshot.alliance_id ?? null,
                    player.player_id ?? null,
                    player.player_name ?? null,
                    player.alliance_tag ?? null,
                    player.rank ?? null,
                    player.score ?? null,
                    player.level ?? null,
                    player.ops_level ?? null,
                    JSON.stringify(player.raw_json ?? player),
                );
                playersSaved += 1;
            }
        }
    });

    transaction();
    return { received: snapshots.length, saved: ids.length, players_saved: playersSaved, ids };
}
