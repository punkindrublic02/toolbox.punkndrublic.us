import * as combatLogModule from "../../src/combatlog/components/CombatLog";

import type { JournalsGetMessage } from "../../src/combatlog/util/inputTypes";
import type { GameData } from "../../src/combatlog/util/gameData.ts";
import type { CombatLogParsedData } from "../../src/combatlog/util/combatLog";

export type { JournalsGetMessage, GameData, CombatLogParsedData };

export function parseAllData(
    input: JournalsGetMessage,
    data: GameData,
): CombatLogParsedData {
    const fn =
        (combatLogModule as any).parseAllData ??
        (combatLogModule as any).default?.parseAllData;

    if (typeof fn !== "function") {
        console.error("combatLogModule keys:", Object.keys(combatLogModule));
        throw new Error("parseAllData not found in combatLog module");
    }

    return fn(input, data);
}