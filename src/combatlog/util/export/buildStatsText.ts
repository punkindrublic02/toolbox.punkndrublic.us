function text(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return Number.isFinite(value) ? value.toLocaleString() : "";
    return String(value);
}

function pct(value: unknown): string {
    if (typeof value !== "number" || !Number.isFinite(value)) return "";
    return `${value.toFixed(2)}%`;
}

function num(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function sumEvents(parsedData: any, predicate: (event: any) => boolean, valueGetter: (event: any) => number): number {
    let total = 0;
    const battleLog = parsedData?.battleLog ?? [];

    for (const round of battleLog) {
        for (const subRound of round?.subRounds ?? []) {
            for (const event of subRound?.events ?? []) {
                if (predicate(event)) total += valueGetter(event);
            }
        }
    }

    return total;
}

function countEvents(parsedData: any, predicate: (event: any) => boolean): number {
    let total = 0;
    const battleLog = parsedData?.battleLog ?? [];

    for (const round of battleLog) {
        for (const subRound of round?.subRounds ?? []) {
            for (const event of subRound?.events ?? []) {
                if (predicate(event)) total += 1;
            }
        }
    }

    return total;
}

export function buildStatsText(parsedData: any, _gameData?: any): string {
    const battleLog = parsedData?.battleLog ?? [];
    const ships = parsedData?.allShips ?? [];

    const attackEvents = countEvents(parsedData, (event) => event?.type === "attack");
    const critEvents = countEvents(parsedData, (event) => event?.type === "attack" && Boolean(event?.crit ?? event?.isCrit));

    const stdMitigated = sumEvents(
        parsedData,
        (event) => event?.type === "attack",
        (event) => num(event?.stdDamageMitigated ?? event?.damageStdMitigated ?? event?.damage_std_mitigated)
    );

    const isoMitigated = sumEvents(
        parsedData,
        (event) => event?.type === "attack",
        (event) => num(event?.isoDamageMitigated ?? event?.damageIsoMitigated ?? event?.damage_iso_mitigated)
    );

    const apexMitigated = sumEvents(
        parsedData,
        (event) => event?.type === "attack",
        (event) => num(event?.apexDamageMitigated ?? event?.damageApexMitigated ?? event?.damage_apex_mitigated)
    );

    const damageToShp = sumEvents(
        parsedData,
        (event) => event?.type === "attack",
        (event) => num(event?.damage_taken_shield ?? event?.damageToShp ?? event?.damageSHP ?? event?.damage_shp)
    );

    const damageToHhp = sumEvents(
        parsedData,
        (event) => event?.type === "attack",
        (event) => num(event?.damage_taken_hull ?? event?.damageToHhp ?? event?.damageHHP ?? event?.damage_hhp)
    );

    const polaronDamage = sumEvents(parsedData, (event) => event?.type === "attack", (event) => num(event.damage_polaron));
    const polaronMitigated = sumEvents(parsedData, (event) => event?.type === "attack", (event) => num(event.damage_polaron_mitigated));
    const infusionDamage = sumEvents(parsedData, (event) => event?.type === "attack", (event) => num(event.damage_infusion));
    const infusionMitigated = sumEvents(parsedData, (event) => event?.type === "attack", (event) => num(event.damage_infusion_mitigated));
    const melts = battleLog.flatMap((round: any) => round.hullMelts ?? []);
    const meltGenerated = melts.reduce((sum: number, x: any) => sum + num(x.melt_hhp), 0);
    const meltMitigated = melts.reduce((sum: number, x: any) => sum + num(x.melt_mitigated_hhp), 0);
    const meltLanded = melts.reduce((sum: number, x: any) => sum + num(x.damage_taken_hhp), 0);
    const totalKnownDamage = damageToShp + damageToHhp + stdMitigated + isoMitigated + apexMitigated + polaronMitigated + infusionMitigated + meltGenerated;

    const lines: string[] = [];

    lines.push("Metric\tValue");
    lines.push(`Ships involved\t${text(ships.length)}`);
    lines.push(`Rounds\t${text(battleLog.length)}`);
    lines.push(`Attack events\t${text(attackEvents)}`);
    lines.push(`Crit events\t${text(critEvents)}`);
    lines.push(`Crit rate\t${attackEvents ? pct((critEvents / attackEvents) * 100) : ""}`);
    lines.push(`Std damage mitigated\t${text(stdMitigated)}`);
    lines.push(`Iso damage mitigated\t${text(isoMitigated)}`);
    lines.push(`Apex damage mitigated\t${text(apexMitigated)}`);
    lines.push(`Polaron damage\t${text(polaronDamage)}`);
    lines.push(`Polaron damage mitigated\t${text(polaronMitigated)}`);
    lines.push(`Infusion damage\t${text(infusionDamage)}`);
    lines.push(`Infusion damage mitigated\t${text(infusionMitigated)}`);
    lines.push(`Damage to SHP\t${text(damageToShp)}`);
    lines.push(`Hull melt events\t${text(melts.length)}`);
    lines.push(`Hull melt generated\t${text(meltGenerated)}`);
    lines.push(`Hull melt mitigated\t${text(meltMitigated)}`);
    lines.push(`Hull melt damage to HHP\t${text(meltLanded)}`);
    lines.push(`Damage to HHP\t${text(damageToHhp + meltLanded)}`);
    lines.push(`Total known damage/mitigation\t${text(totalKnownDamage)}`);
    lines.push(`Apex share of known total\t${totalKnownDamage ? pct((apexMitigated / totalKnownDamage) * 100) : ""}`);

    return lines.join("\n");
}
