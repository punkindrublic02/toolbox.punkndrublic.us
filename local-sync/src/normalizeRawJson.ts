import type { JournalsGetMessage } from "../../src/combatlog/util/inputTypes";
import { normalizeBattlePayload } from "./battlePayload";

export function normalizeRawJson(raw: string): JournalsGetMessage | null {
    try {
        return normalizeBattlePayload(JSON.parse(raw)) as JournalsGetMessage | null;
    } catch {
        return null;
    }
}
