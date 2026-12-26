import type { ReplayEvent } from "./battleLog";
import type { GameData } from "./gameData";
import type { CombatLogShip } from "./combatLog";

export type Cue = { ship: number; name: "BURNING" | "MORALE" | "HULL BREACH" };

// Ability descriptions identify applications, not their actual expiry or removal.
export function statusCues(
  event: ReplayEvent | undefined,
  ships: CombatLogShip[],
  data: GameData,
): Cue[] {
  if (!event || !("type" in event)) return [];
  const triggers =
    event.type === "attack" ? (event.triggers ?? []) : event.type === "ability" ? [event] : [];
  const cues: Cue[] = [];
  for (const a of triggers) {
    const source = ships.find((s) => s.shipId === a.ship);
    if (!source) continue;
    const officer = data.officer[a.officer] ?? data.officer[a.ability];
    if (!officer) continue;
    const ability = [officer.ability, officer.captain_ability, officer.below_decks_ability].find(
      (b) => b && (b.id === a.ability || b.id === a.officer),
    );
    if (!ability) continue;
    const desc =
      data.translations.officer_buffs
        .find(
          (x) =>
            x.id === ability.loca_id &&
            (x.key === "officer_ability_desc" || x.key === "officer_ability"),
        )
        ?.text?.replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ") ?? "";
    const match =
      /\b(?:chance of|dealing|appl(?:y|ies|ying)|inspir(?:e|es|ing)|inflict(?:s|ing)?|caus(?:e|es|ing)|grant(?:s|ing)?) (?:a )?(burning|morale|hull breach)\b/i.exec(
        desc,
      );
    if (!match) continue;
    const name = match[1].toUpperCase() as Cue["name"];
    const enemies = ships.filter((s) => s.side !== source.side);
    const opponent =
      event.type === "attack"
        ? enemies.find((s) => s.shipId === (source.shipId === event.target ? event.ship : event.target))
        : enemies.length === 1
          ? enemies[0]
          : undefined;
    const ship =
      name === "MORALE" || /(?:his|her|their|your|its) own ship/i.test(desc)
        ? source.shipId
        : opponent?.shipId;
    if (ship != null && !cues.some((c) => c.ship === ship && c.name === name))
      cues.push({ ship, name });
  }
  return cues;
}

