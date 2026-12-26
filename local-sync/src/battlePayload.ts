/** The same canonical envelope is used by detection, storage and parsing. */
export function normalizeBattlePayload(input: any): any | null {
    const outer = Array.isArray(input) ? input[0] : input;
    if (!outer || typeof outer !== "object" || Buffer.isBuffer(outer)) return null;
    const envelope = outer.data?.journal ? outer.data : outer;
    const journal = envelope.journal ?? envelope;
    const log = journal.battle_log ?? journal.battleLog;
    if (!Array.isArray(log)) return null;
    return {
        ...outer,
        ...envelope,
        journal: { ...journal, battle_log: log },
    };
}

export function summarizeSubmitResults(results: any[]) {
    return {
        ok: results.length > 0 && results.every((result) => result.ok),
        accepted: results.some((result) => result.ok && (
            result.accepted === true || Number(result.count ?? result.inserted ?? result.saved ?? 0) > 0
        )),
        count: results.reduce((total, result) => total + Number(result.count ?? result.inserted ?? result.saved ?? 0), 0),
        results,
    };
}
