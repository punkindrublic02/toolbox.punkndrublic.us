export type Ability = {
  officer_id: number;
  officer_name: string;
  ability_role: string;
  ability_text: string;
  ability_name?: string;
  ability_id?: number;
};
export type Vessel = { name: string; faction: number; art: number };
export const encounters = [
  "Unknown",
  "Hostile",
  "FKR hostile",
  "Armada",
  "Squadron",
  "FKR Solo Squadron",
  "FKR Raid Squadron",
  "FKR Squadron",
  "Stronghold",
];
export function encounter(target: string) {
  const fkr = /\b(federation|klingon|romulan|fkr)\b/i.test(target);
  if (/stronghold/i.test(target)) return "Stronghold";
  if (/squadron/i.test(target))
    return !fkr
      ? "Squadron"
      : /solo/i.test(target)
        ? "FKR Solo Squadron"
        : /raid/i.test(target)
          ? "FKR Raid Squadron"
          : "FKR Squadron";
  if (/armada/i.test(target)) return "Armada";
  if (fkr && /polaron|hostile/i.test(target)) return "FKR hostile";
  return /hostile/i.test(target) ? "Hostile" : "Unknown";
}
export function fromGame(data: any): Ability[] {
  const names = new Map<number, string>(),
    descriptions = new Map<number, string>();
  for (const x of data.translations.officer_names)
    if (x.key === "officer_name") names.set(x.id, x.text);
  for (const x of data.translations.officer_buffs)
    if (x.key === "officer_ability_desc") descriptions.set(x.id, x.text);
  for (const x of data.translations.officers)
    if (/^officer_tooltip_description(_short)?$/.test(x.key) && !descriptions.has(x.id))
      descriptions.set(x.id, x.text);
  const rows: Ability[] = [];
  for (const o of Object.values(data.officer) as any[]) {
    for (const [field, role] of Object.entries({
      captain_ability: "captain",
      ability: "bridge",
      below_decks_ability: "below_decks",
    })) {
      const a = o[field],
        text = descriptions.get(a?.loca_id);
      if (text && names.has(o.loca_id))
        rows.push({
          officer_id: o.id,
          ability_id: a.id,
          officer_name: names.get(o.loca_id)!,
          ability_role: role,
          ability_text: text,
        });
    }
  }
  return rows;
}
export function candidates(rows: Ability[], ship: Vessel, kind: string, goal: string) {
  const squad = kind.includes("Squadron"),
    fkr = kind.startsWith("FKR");
  const defensive = goal === "mitigation" || goal === "survival",
    offensive = goal === "damage" || goal === "fleet";
  return rows
    .flatMap((a) => {
      const text = (a.ability_text || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\{[^}]*\}/g, "…")
        .replace(/\s+/g, " ")
        .trim();
      const t = text.toLowerCase();
      if (
        !text ||
        kind === "Unknown" ||
        /\[ph\]|pvp|against players|loot|cargo|quantity of|warp speed|mining|excluding|except |does not|not against/.test(
          t,
        )
      )
        return [];
      if (/fkr/.test(t) && (!fkr || (![1, 2, 3].includes(ship.faction) && ship.art !== 47)))
        return [];
      if (/solo squadrons?/.test(t) && kind !== "FKR Solo Squadron") return [];
      if (/raid squadrons?/.test(t) && kind !== "FKR Raid Squadron") return [];
      if (
        squad
          ? !/squadron/.test(t)
          : kind === "Armada"
            ? !/armada/.test(t)
            : kind === "Stronghold"
              ? !/stronghold/.test(t)
              : !/hostile/.test(t)
      )
        return [];
      if (kind === "Hostile" || kind === "FKR hostile") {
        if (
          !/against (?:fkr |non-player |non-armada )?hostiles?|fighting (?:non-player )?hostiles?|opponent is a hostile|from (?:a )?non-player hostile|versus hostiles|vs\.? hostiles/.test(
            t,
          )
        )
          return [];
      }
      if (
        kind === "Armada" &&
        (!/(?:against|fighting|versus|vs\.?) (?:hostiles and )?armadas?|armadas and squadrons|armada and squadron/.test(
          t,
        ) ||
          /non-armada/.test(t))
      )
        return [];
      if (
        /origin sector|retaliation|solo armada|group armada|borg|swarm|hijacked|dominion|xindi|gorn|eclipse|species 8472|hirogen|freebooter|formation armada|level \d+|interceptor|battleship|explorer|survey ship/.test(
          t,
        )
      )
        return [];
      const reduction = /decreas|reduc|lower/.test(t);
      const penetration =
        /piercing|penetration|decreases? (?:all )?(?:armada and )?squadron (?:base |shield )?mitigation/.test(
          t,
        );
      const defense =
        !penetration &&
        (/polaron mitigation|barrier|defense|armor|dodge|deflection|shield health|repair|shield mitigation/.test(
          t,
        ) ||
          (reduction && /damage|critical|weapon/.test(t)));
      const offense =
        penetration ||
        (!defense &&
          !reduction &&
          /infusion capacitor|weapon damage|critical hit|isolytic damage|cascade damage|weapon shots|damage dealt/.test(
            t,
          ));
      if ((!defense && !offense) || (defensive && !defense) || (offensive && !offense)) return [];
      const score =
        (/fkr/.test(t) ? 4 : 0) +
        (/polaron mitigation/.test(t) ? 3 : 0) +
        (/base polaron/.test(t) ? 2 : 0) +
        (/existing/.test(t) ? -1 : 0);
      return [{ ...a, text, score, effect: defense ? "Defense" : "Offense" }];
    })
    .sort((a, b) => b.score - a.score || a.officer_name.localeCompare(b.officer_name));
}
export function plan(
  rows: Ability[],
  fleet: Vessel[],
  kind: string,
  goal: string,
  evidence: (s: Vessel, a: Ability) => number = () => 0,
) {
  const used = new Set<number>();
  return fleet.map((ship) => {
    const matches = candidates(rows, ship, kind, goal)
      .map((a) => ({ ...a, observed: evidence(ship, a) }))
      .sort((a, b) => b.observed - a.observed);
    const picks: typeof matches = [];
    for (const role of ["captain", "bridge", "bridge", "below_decks"]) {
      const pick = matches.find(
        (a) => a.observed >= 0 && a.ability_role === role && !used.has(a.officer_id),
      );
      if (pick) {
        used.add(pick.officer_id);
        picks.push(pick);
      }
    }
    return { ship, picks, matches };
  });
}
