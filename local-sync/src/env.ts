import fs from "node:fs";
import path from "node:path";

const ENV_OVERRIDE_KEYS = new Set([
    "STFC_DB_PATH",
    "STFC_PARSED_DB_PATH",
]);

function loadEnvFile(filePath: string) {
    if (!fs.existsSync(filePath)) return;

    const content = fs.readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;

        const eq = line.indexOf("=");
        if (eq < 0) continue;

        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (
            (value.startsWith("\"") && value.endsWith("\"")) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }

        if (process.env[key] === undefined || ENV_OVERRIDE_KEYS.has(key)) {
            process.env[key] = value;
        }
    }
}

loadEnvFile(path.resolve(process.cwd(), "..", ".env"));
loadEnvFile(path.resolve(process.cwd(), ".env"));

export function envList(name: string, fallback: string[] = []) {
    const value = process.env[name];
    if (!value) return fallback;
    return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}
