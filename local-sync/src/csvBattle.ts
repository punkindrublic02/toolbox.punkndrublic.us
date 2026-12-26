export type CsvBattleParse = {
    file_name: string;
    player_name: string;
    target_name: string;
    ship_name: string;
    ship_level: number | null;
    outcome: string;
    captain: string | null;
    bridge_officers: string | null;
    below_deck_officers: string | null;
    rounds: number;
    attacks: number;
    damage_dealt: number;
    damage_taken: number;
    crit_rate: number | null;
    officer_triggers: number;
    score: number;
    parsed_json: any;
};

export function parseBattleCsv(text: string, fileName = "battle.csv"): CsvBattleParse {
    const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const sections = normalized
        .split(/\n\s*\n/g)
        .map((section) => section.trim())
        .filter(Boolean);
    const summary = parseTableSection(findCsvSection(sections, ["Player Name", "Ship Name"]) ?? "");
    const fleetStats = parseTableSection(findCsvSection(sections, ["Fleet Type"]) ?? "");
    const events = parseTableSection(findCsvSection(sections, ["Round", "Attacker Name", "Target Name"]) ?? "");

    if (summary.length < 2 && events.length === 0) {
        throw new Error(`${fileName}: could not find the player/enemy summary or round event section`);
    }

    const { player, enemy } = inferCsvParticipants(summary, events);
    const playerName = player["Player Name"] || "Unknown player";
    const targetName = enemy["Player Name"] || enemy["Ship Name"] || "Unknown target";
    const shipName = player["Ship Name"] || "Unknown ship";
    const shipLevel = nullableNumber(player["Ship Level"]);
    const captain = cleanCsvValue(player["Officer One"]);
    const bridgeOfficers = [cleanCsvValue(player["Officer Two"]), cleanCsvValue(player["Officer Three"])]
        .filter(Boolean)
        .join(", ") || null;
    let belowDeckOfficers: string | null = null;

    let rounds = 0;
    let attacks = 0;
    let crits = 0;
    let damageDealt = 0;
    let damageTaken = 0;
    let officerTriggers = 0;
    const officerTriggerCounts = new Map<string, number>();

    for (const event of events) {
        const round = nullableNumber(event["Round"]);
        if (round) rounds = Math.max(rounds, round);
        const type = event["Type"] || event["Battle Event"] || "";
        if (type.toLowerCase().includes("officer")) {
            officerTriggers += 1;
            const owner = cleanCsvValue(event["Ability Owner Name"]);
            if (owner && sameCsvName(event["Attacker Name"], playerName)) {
                officerTriggerCounts.set(owner, (officerTriggerCounts.get(owner) ?? 0) + 1);
            }
        }
        if (type !== "Attack") continue;

        const totalDamage =
            nullableNumber(event["Total Damage"]) ??
            (nullableNumber(event["Hull Damage"]) ?? 0) + (nullableNumber(event["Shield Damage"]) ?? 0);
        const attacker = event["Attacker Name"] ?? "";
        const target = event["Target Name"] ?? "";
        if (sameCsvName(attacker, playerName)) {
            attacks += 1;
            damageDealt += totalDamage;
            if ((event["Critical Hit?"] ?? "").toUpperCase() === "YES") crits += 1;
        } else if (sameCsvName(target, playerName)) {
            damageTaken += totalDamage;
        }
    }

    if (!rounds) rounds = 1;
    if (!captain && !bridgeOfficers && officerTriggerCounts.size) {
        belowDeckOfficers = [...officerTriggerCounts.entries()]
            .sort((left, right) => right[1] - left[1])
            .map(([name]) => name)
            .slice(0, 8)
            .join(", ") || null;
    } else if (officerTriggerCounts.size) {
        const knownBridge = [captain, ...splitCrewNames(bridgeOfficers)];
        belowDeckOfficers = [...officerTriggerCounts.keys()]
            .filter((name) => !knownBridge.some((known) => sameCsvName(known, name)))
            .slice(0, 8)
            .join(", ") || null;
    }

    const playerFleet = fleetStats.find((row) => (row["Fleet Type"] ?? "").toLowerCase().includes("player"));
    const score = scoreCsvBattle(player, enemy, playerFleet, rounds, damageDealt, damageTaken, attacks);

    return {
        file_name: fileName,
        player_name: playerName,
        target_name: targetName,
        ship_name: shipName,
        ship_level: shipLevel,
        outcome: player["Outcome"] || "UNKNOWN",
        captain,
        bridge_officers: bridgeOfficers,
        below_deck_officers: belowDeckOfficers,
        rounds,
        attacks,
        damage_dealt: damageDealt,
        damage_taken: damageTaken,
        crit_rate: attacks > 0 ? crits / attacks : null,
        officer_triggers: officerTriggers,
        score,
        parsed_json: {
            file_name: fileName,
            summary,
            fleet_stats: fleetStats,
            event_count: events.length,
            player,
            enemy,
        },
    };
}

function findCsvSection(sections: string[], requiredHeaders: string[]) {
    return sections.find((section) => {
        const firstLine = section.split("\n").find((line) => line.trim());
        if (!firstLine) return false;
        const delimiter = firstLine.includes("\t") ? "\t" : ",";
        const headers = parseDelimitedLine(firstLine, delimiter).map((header) => header.toLowerCase());
        return requiredHeaders.every((required) => headers.includes(required.toLowerCase()));
    });
}

function inferCsvParticipants(summary: Record<string, string>[], events: Record<string, string>[]) {
    if (summary.length >= 2) {
        const player = summary.find((row) => row["Outcome"]?.toUpperCase() === "VICTORY") ?? summary[0];
        const enemy = summary.find((row) => row !== player) ?? summary[1];
        return { player, enemy };
    }

    const namedSides = new Map<string, { name: string; ships: Map<string, number>; friendlyEvents: number; damageDealt: number }>();
    const addSide = (name: string, alliance: string, ship: string, damage = 0) => {
        const cleanedName = cleanCsvValue(name);
        if (!cleanedName) return;
        const key = cleanedName.toLowerCase();
        const current = namedSides.get(key) ?? { name: cleanedName, ships: new Map<string, number>(), friendlyEvents: 0, damageDealt: 0 };
        if (cleanCsvValue(alliance)) current.friendlyEvents += 1;
        const cleanedShip = cleanCsvValue(ship);
        if (cleanedShip) current.ships.set(cleanedShip, (current.ships.get(cleanedShip) ?? 0) + Math.max(1, damage));
        current.damageDealt += damage;
        namedSides.set(key, current);
    };

    for (const event of events) {
        const damage =
            nullableNumber(event["Total Damage"]) ??
            (nullableNumber(event["Hull Damage"]) ?? 0) + (nullableNumber(event["Shield Damage"]) ?? 0);
        addSide(event["Attacker Name"] ?? "", event["Attacker Alliance"] ?? "", event["Attacker Ship"] ?? "", event["Type"] === "Attack" ? damage : 0);
        addSide(event["Target Name"] ?? "", event["Target Alliance"] ?? "", event["Target Ship"] ?? "");
    }

    const sides = [...namedSides.values()].filter((side) => side.name !== "--");
    const playerSide = sides.sort((a, b) => b.friendlyEvents - a.friendlyEvents || b.damageDealt - a.damageDealt)[0];
    const summaryEnemy = summary[0];
    const enemySide =
        (summaryEnemy ? { name: summaryEnemy["Player Name"] || summaryEnemy["Ship Name"] || "Unknown target" } : null) ??
        sides.find((side) => !sameCsvName(side.name, playerSide?.name ?? ""));
    const playerShip = mostWeightedCsvValue(playerSide?.ships) ?? "Unknown ship";
    const enemyOutcome = summaryEnemy?.["Outcome"]?.toUpperCase();

    return {
        player: {
            "Player Name": playerSide?.name ?? "Unknown player",
            "Outcome": enemyOutcome === "DEFEAT" ? "VICTORY" : enemyOutcome === "VICTORY" ? "DEFEAT" : "UNKNOWN",
            "Ship Name": playerShip,
            "Timestamp": summaryEnemy?.["Timestamp"] ?? "",
        },
        enemy: summaryEnemy ?? {
            "Player Name": enemySide?.name ?? "Unknown target",
            "Ship Name": enemySide?.name ?? "Unknown target",
            "Outcome": "UNKNOWN",
        },
    };
}

function mostWeightedCsvValue(values: Map<string, number> | undefined) {
    if (!values?.size) return null;
    return [...values.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function parseTableSection(section: string): Record<string, string>[] {
    const lines = section.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const delimiter = lines[0].includes("\t") ? "\t" : ",";
    const headers = parseDelimitedLine(lines[0], delimiter);
    return lines.slice(1).map((line) => {
        const values = parseDelimitedLine(line, delimiter);
        return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
    });
}

function parseDelimitedLine(line: string, delimiter: string) {
    if (delimiter === "\t") return line.split("\t").map((value) => value.trim());
    const values: string[] = [];
    let value = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
        const char = line[i];
        if (char === '"' && line[i + 1] === '"') {
            value += '"';
            i += 1;
        } else if (char === '"') {
            quoted = !quoted;
        } else if (char === delimiter && !quoted) {
            values.push(value.trim());
            value = "";
        } else {
            value += char;
        }
    }
    values.push(value.trim());
    return values;
}

function nullableNumber(value: unknown): number | null {
    const cleaned = String(value ?? "").replace(/,/g, "").trim();
    if (!cleaned || cleaned === "--") return null;
    const number = Number(cleaned);
    return Number.isFinite(number) ? number : null;
}

function cleanCsvValue(value: unknown): string | null {
    const text = String(value ?? "").trim();
    return text && text !== "--" ? text : null;
}

function sameCsvName(left: unknown, right: unknown) {
    const a = String(left ?? "").trim().toLowerCase();
    const b = String(right ?? "").trim().toLowerCase();
    return Boolean(a && b && a === b);
}

function splitCrewNames(value: string | null | undefined) {
    return String(value ?? "")
        .split(/[|,/]/g)
        .map((entry) => entry.trim())
        .filter(Boolean);
}

function scoreCsvBattle(
    player: Record<string, string>,
    enemy: Record<string, string>,
    playerFleet: Record<string, string> | undefined,
    rounds: number,
    damageDealt: number,
    damageTaken: number,
    attacks: number,
) {
    const outcome = (player["Outcome"] ?? "").toUpperCase();
    const remainingHull = nullableNumber(player["Hull Health Remaining"]) ?? 0;
    const maxHull = nullableNumber(player["Hull Health"]) ?? 0;
    const enemyStrength = nullableNumber(enemy["Ship Strength"]) ?? 0;
    const playerStrength = nullableNumber(player["Ship Strength"]) ?? 0;
    const dpr = damageDealt / Math.max(rounds, 1);
    const trade = damageTaken > 0 ? damageDealt / damageTaken : outcome === "VICTORY" ? 3 : 0.5;
    const hullSurvival = maxHull > 0 ? remainingHull / maxHull : outcome === "VICTORY" ? 0.75 : 0;
    const punchRatio = enemyStrength > 0 && playerStrength > 0 ? enemyStrength / playerStrength : 1;
    const fleetDpr = nullableNumber(playerFleet?.["Damage Per Round"]) ?? dpr;

    return Math.round(Math.max(0, Math.min(100,
        (outcome === "VICTORY" ? 24 : 4) +
        curve(dpr / 1_000_000_000) * 0.24 +
        curve(fleetDpr / 1_000_000_000) * 0.16 +
        Math.min(22, trade * 8) +
        hullSurvival * 18 +
        Math.min(12, Math.log10(Math.max(punchRatio, 1)) * 8) +
        Math.min(8, attacks),
    )));
}

function curve(value: number) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.max(0, Math.min(100, Math.log10(value + 1) * 34));
}
