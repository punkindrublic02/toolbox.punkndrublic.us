import { loadGameData } from "./loadGameData";
import { normalizeBattlePayload } from "./battlePayload";

type FrontendCombatLogModule = {
    parseAllData: (input: any, data: any) => any;
};

const gameData = loadGameData();
let combatLogModulePromise: Promise<FrontendCombatLogModule> | null = null;

async function loadCombatLogModule(): Promise<FrontendCombatLogModule> {
    if (!combatLogModulePromise) {
        combatLogModulePromise = import("../../src/combatlog/util/combatLog.js").then((mod: any) => (
            mod.default ?? mod["module.exports"] ?? mod
        ));
    }
    return combatLogModulePromise;
}

export function normalizeFrontendInput(raw: any) {
    return normalizeBattlePayload(raw) ?? raw;
}

export async function parseWithFrontendParser(raw: any) {
    const input = normalizeFrontendInput(raw);
    if (!input?.journal?.battle_log) {
        throw new Error("raw combat log does not contain journal.battle_log");
    }

    const { parseAllData } = await loadCombatLogModule();
    if (typeof parseAllData !== "function") {
        throw new Error("frontend parseAllData export was not found");
    }

    return parseAllData(input, gameData as any);
}
