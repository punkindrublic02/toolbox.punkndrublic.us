import type { ParsedBattleRow } from "./stfcClient";
function safeArray<T>(value: unknown): T[] {
    return Array.isArray(value) ? (value as T[]) : [];
}

function safeObject(value: unknown): Record<string, any> {
    return value && typeof value === "object" ? (value as Record<string, any>) : {};
}

export function buildBattleSummary(row: ParsedBattleRow) {
    const parsed = safeObject(row.parsed_json);

    const allShips = safeArray<any>(parsed.allShips);
    const battleLog = safeArray<any>(parsed.battleLog);
    const stats = safeObject(parsed.stats);

    const ships = allShips.map((ship) => ({
        ship_id: ship?.shipId ?? null,
        player_id: ship?.playerId ?? null,
        side: ship?.side ?? null,
        display_name: ship?.displayName ?? null,
        ship_name: ship?.details?.name ?? null,
        level: ship?.fleetInfo?.ship_levels?.[ship?.infoId] ?? null
    }));

    const eventsByType: Record<string, number> = {};
    let totalSubRounds = 0;
    let totalEvents = 0;
    let totalHullRepairs = 0;
    let totalHullMelts = 0;

    for (const round of battleLog) {
        const subRounds = safeArray<any>(round?.subRounds);
        const hullRepairs = safeArray<any>(round?.hullRepairs);
        const hullMelts = safeArray<any>(round?.hullMelts);

        totalSubRounds += subRounds.length;
        totalHullRepairs += hullRepairs.length;
        totalHullMelts += hullMelts.length;

        for (const subRound of subRounds) {
            const events = safeArray<any>(subRound?.events);
            totalEvents += events.length;

            for (const evt of events) {
                const type = typeof evt?.type === "string" ? evt.type : "unknown";
                eventsByType[type] = (eventsByType[type] ?? 0) + 1;
            }
        }
    }

    return {
        id: row.id,
        battle_id: row.battle_id,
        battle_time: row.battle_time,
        initiator_id: row.initiator_id,
        target_id: row.target_id,
        initiator_wins: !!row.initiator_wins,
        round_count: battleLog.length,
        sub_round_count: totalSubRounds,
        total_event_count: totalEvents,
        hull_repairs: totalHullRepairs,
        hull_melts: totalHullMelts,
        ships,
        stats,
        events_by_type: eventsByType
    };
}