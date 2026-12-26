import fs from "node:fs";
import path from "node:path";

export type GameData = Record<string, unknown>;

let cachedGameData: GameData | null = null;

function tryReadJson(filePath: string): unknown | null {
    try {
        if (!fs.existsSync(filePath)) return null;
        const text = fs.readFileSync(filePath, "utf8");
        return JSON.parse(text);
    } catch {
        return null;
    }
}

export function loadGameData(): GameData {
    if (cachedGameData) return cachedGameData;

    const candidates = [
        path.resolve(process.cwd(), "../game-data/all.json"),
        path.resolve(process.cwd(), "../../game-data/all.json"),
        path.resolve(process.cwd(), "game-data/all.json"),
        path.resolve(process.cwd(), "../all.json"),
    ];

    for (const p of candidates) {
        const data = tryReadJson(p);
        if (data && typeof data === "object") {
            cachedGameData = data as GameData;
            return cachedGameData;
        }
    }

    throw new Error(
        `Could not locate all.json. Tried:\n${candidates.join("\n")}`
    );
}
