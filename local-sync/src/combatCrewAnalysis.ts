import { crewOutcome } from "./crewFinder";
import { candidates, encounter, type Ability, type Vessel } from "./crewAbilities";

type Row = Record<string, any>;
export type CrewSetup = { captain: string; bridge: string; below: string };
const split = (s: string) => (s || "").split(/\s*[|\u00b7]\s*/).filter(Boolean);
const sum = (rows: Row[], key: string) => rows.reduce((n, r) => n + (Number(r[key]) || 0), 0);
function array(value: any): Row[] {
  if (Array.isArray(value)) return value;
  try {
    const a = JSON.parse(value || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}
function setup(r: Row): CrewSetup | null {
  const captain = r.captain_name;
  const bridge = split(r.bridge_crew)
    .filter((n) => n !== captain)
    .sort();
  const below = split(r.below_deck_crew).sort();
  const names = [captain, ...bridge, ...below];
  return captain && bridge.length === 2 && new Set(names).size === names.length
    ? { captain, bridge: bridge.join(" · "), below: below.join(" · ") }
    : null;
}
const num = (n: number) =>
  n.toLocaleString("en-US", { notation: "compact", maximumSignificantDigits: 4 });
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const full = (r: Row) => r.target_start != null && Number(r.target_start) >= 1;
const healthy = (r: Row) =>
  Number(r.max_hhp) > 0 && Number(r.initial_hhp) / Number(r.max_hhp) >= 0.99;
const sameHull = (a: Row, b: Row) =>
  a.hull_id != null && String(a.hull_id) === String(b.hull_id) && a.ship_level === b.ship_level;
function context(r: Row) {
  return JSON.stringify([
    r.player_id,
    r.hull_id,
    r.ship_level,
    r.max_hhp,
    r.max_shp,
    healthy(r),
    array(r.officer_context)
      .map((o) => [o.name, o.rank, o.level])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}
function wilson(wins: number, total: number) {
  if (!total) return 0;
  const z = 1.96,
    p = wins / total;
  return (
    (p + (z * z) / (2 * total) - z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) /
    (1 + (z * z) / total)
  );
}

export function abilityRestriction(a: Ability, target: string) {
  const text = a.ability_text.replace(/<[^>]*>/g, " ").toLowerCase();
  const kind = encounter(target);
  if (kind === "Hostile" || kind === "FKR hostile") {
    if (/against\s+(?:fkr\s+)?armadas?\b/.test(text) && !/hostiles?/.test(text))
      return "Restricted to Armadas, not this non-Armada hostile.";
    if (
      /(?:against|versus|vs\.?|on)\s+(?:solo\s+)?outposts?\b/.test(text) &&
      !/hostiles?/.test(text)
    )
      return "Restricted to Outposts or Retaliation Attackers, not this hostile.";
    if (
      /against\s+(?:fkr\s+)?(?:solo\s+|raid\s+)?squadrons?\b/.test(text) &&
      !/hostiles?/.test(text)
    )
      return "Restricted to Squadrons, not this hostile.";
  }
  return null;
}

export function explainCombat(row: Row, catalog: Ability[]) {
  const rounds = array(row.combat_rounds),
    firing = array(row.firing_pattern),
    triggers = array(row.ability_triggers);
  const observations: string[] = [];
  const officerAbilities: {
    name: string;
    role: string;
    text: string;
    activations: number;
    firstRound: number | null;
    restriction: string | null;
    identified: boolean;
  }[] = [];
  if (!rounds.length)
    return {
      rounds,
      officerAbilities,
      firing,
      triggers,
      observations: [
        "Round evidence is missing; no firing or officer-effect explanation is available.",
      ],
      weakness: "unknown",
    };
  const outcome = crewOutcome(row);
  observations.push(
    outcome === "win"
      ? "The ship survived and destroyed the target alone."
      : outcome === "loss"
        ? `The ship was destroyed.${Number(row.target_final_hhp) > 0 ? ` Target hull remaining: ${num(Number(row.target_final_hhp))}.` : ""}`
        : outcome === "assisted_win"
          ? "The target was destroyed with other ships present; this is not solo crew evidence."
          : "A surviving solo kill is not confirmed by the recorded hull values.",
  );
  const hull = sum(rounds, "hull"),
    repair = sum(rounds, "repair"),
    taken = sum(rounds, "taken"),
    dealt = sum(rounds, "dealt");
  observations.push(
    `${rounds.length} recorded rounds: ${num(dealt)} damage dealt; ${num(taken)} received; ${num(hull)} hull damage; ${num(repair)} recorded hull repair.`,
  );
  const burst = [...rounds].sort((a, b) => b.hull - a.hull)[0];
  if (burst?.hull > 0)
    observations.push(
      `Largest hull hit window: round ${burst.round}, ${num(burst.hull)} hull damage and ${num(burst.repair)} repair.`,
    );
  const shots = sum(rounds, "shots");
  if (shots)
    observations.push(
      `${shots} outgoing shots; ${sum(rounds, "crits")} critical hits (${pct(sum(rounds, "crits") / shots)}).`,
    );
  const first = firing[0];
  if (first)
    observations.push(
      `First recorded shot: ${first.direction}, ${first.weapon}, round ${first.round}, sequence ${first.index}.`,
    );
  const opening = [] as Row[];
  for (const shot of firing) {
    if (shot.direction === "outgoing") break;
    opening.push(shot);
  }
  if (opening.length)
    observations.push(
      `${num(sum(opening, "damage"))} incoming damage was recorded before this ship's first outgoing shot${firing.some((s) => s.direction === "outgoing") ? "." : "; no outgoing shot was recorded."}`,
    );
  const weapons = new Map<string, Row[]>();
  for (const shot of firing.filter((s) => s.direction === "outgoing")) {
    const name = String(shot.weapon);
    if (!weapons.has(name)) weapons.set(name, []);
    weapons.get(name)!.push(shot);
  }
  for (const [weapon, shots] of weapons)
    observations.push(
      `${weapon}: ${shots.length} shots in rounds ${[...new Set(shots.map((s) => s.round))].join(", ")}; ${num(sum(shots, "damage"))} landed damage.`,
    );
  const quiet = rounds.filter((r) => Number(r.taken) > 0 && Number(r.shots) === 0);
  if (quiet.length)
    observations.push(
      `Incoming damage with no recorded outgoing shots in rounds ${quiet.map((r) => r.round).join(", ")}. The log alone does not distinguish cooldown, disable effects or destruction before firing.`,
    );
  const polaron = sum(rounds, "polaron"),
    blocked = sum(rounds, "polaronBlocked");
  if (polaron > 0)
    observations.push(
      blocked > 0
        ? `Recorded Polaron damage field: ${num(polaron)}; recorded blocked-damage ratio ${pct(blocked / polaron)}. This is not the effective Polaron survivability bonus.`
        : `Recorded Polaron damage field: ${num(polaron)}; no blocked Polaron damage recorded. Effective Polaron mitigation cannot be inferred as 0% from that field.`,
    );
  const infusion = sum(rounds, "infusion");
  if (infusion > 0)
    observations.push(
      `Outgoing Infusion damage channel: ${num(infusion)} before channel mitigation; not additional damage to add to the dealt total.`,
    );
  const weakness =
    outcome !== "win" && hull > repair
      ? taken > 0 && (polaron - blocked) / taken >= 0.35
        ? "polaron"
        : "survival"
      : "damage";
  const active = setup(row);
  if (active) {
    for (const name of [active.captain, ...split(active.bridge), ...split(active.below)]) {
      const logged = triggers.filter((t) => t.officer === name);
      const applicable = catalog.filter(
        (a) =>
          a.officer_name === name &&
          (a.ability_role ===
            (name === active.captain
              ? "captain"
              : split(active.bridge).includes(name)
                ? "bridge"
                : "below_decks") ||
            (name === active.captain && a.ability_role === "bridge")),
      );
      for (const ability of applicable) {
        const identified = ability.ability_id != null;
        const matched = identified
          ? logged.filter((t) => String(t.abilityId) === String(ability.ability_id))
          : [];
        officerAbilities.push({
          name,
          role: ability.ability_role,
          text: (ability.ability_text || "")
            .replace(/<[^>]*>/g, " ")
            .replace(/\{[^}]*\}/g, "[rank-dependent value]")
            .replace(/\s+/g, " ")
            .trim(),
          activations: sum(matched, "count"),
          firstRound: matched[0]?.round ?? null,
          identified,
          restriction: abilityRestriction(ability, row.opponent_ship_name || ""),
        });
      }
      if (logged.length) {
        const firstTrigger = logged[0];
        const nextShot = firing.find(
          (s) =>
            s.round === firstTrigger.round &&
            (Number(s.subround ?? 0) > Number(firstTrigger.subround ?? 0) ||
              (Number(s.subround ?? 0) === Number(firstTrigger.subround ?? 0) &&
                Number(s.index) > Number(firstTrigger.firstIndex))),
        );
        observations.push(
          `${name}: ${sum(logged, "count")} recorded activations, rounds ${[...new Set(logged.map((t) => t.round))].join(", ")}${applicable.length ? `; catalog: ${applicable.map((a) => a.ability_name || a.ability_role).join(", ")}` : ""}.${nextShot ? ` First logged activation precedes an ${nextShot.direction} shot in round ${nextShot.round}.` : ""}`,
        );
      }
    }
  }
  for (const ability of officerAbilities.filter((a) => a.restriction))
    observations.push(
      `${ability.name} (${ability.role.replace("_", " ")}): ${ability.restriction} This slot's listed ability is not credited to this win; officer stats may still contribute.`,
    );
  return { rounds, firing, triggers, observations, weakness, officerAbilities };
}

/** Full observed crews first; mechanism-guided changes are explicitly untested hypotheses. */
export function analyzeCombatCrews(
  current: Row,
  history: Row[],
  catalog: Ability[],
  vessel?: Vessel,
  goal: "hull" | "speed" = "hull",
) {
  const seen = new Set<string>();
  const rows: Row[] = [current, ...history]
    .filter((r) => {
      if (
        r.side !== current.side ||
        r.opponent_ship_level !== current.opponent_ship_level ||
        String(r.loca_id) !== String(current.loca_id) ||
        String(r.opponent_hull_id) !== String(current.opponent_hull_id)
      )
        return false;
      const key = JSON.stringify([r.battle_id || r.event_id, r.ship_id, r.side]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((r) => ({
      ...r,
      combat_rounds: array(r.combat_rounds),
      firing_pattern: array(r.firing_pattern),
      ability_triggers: array(r.ability_triggers),
      officer_context: array(r.officer_context),
    }));
  const groups = new Map<string, { crew: CrewSetup; rows: Row[] }>();
  for (const r of rows) {
    const crew = setup(r);
    if (!crew || !full(r) || Number(r.fleet_size) !== 1 || !array(r.combat_rounds).length) continue;
    const key = JSON.stringify([crew, context(r)]);
    if (!groups.has(key)) groups.set(key, { crew, rows: [] });
    groups.get(key)!.rows.push(r);
  }
  const observed = [...groups.values()].map((g) => {
    const wins = g.rows.filter((r) => crewOutcome(r) === "win");
    const sample =
      [...wins].sort(
        (a, b) =>
          (a.initial_hhp - a.final_hhp) / a.initial_hhp -
          (b.initial_hhp - b.final_hhp) / b.initial_hhp,
      )[Math.floor(wins.length / 2)] || g.rows[0];
    const costs = wins.map((r) =>
      Number(r.initial_hhp) > 0
        ? Math.max(0, (Number(r.initial_hhp) - Number(r.final_hhp)) / Number(r.initial_hhp))
        : null,
    );
    const hullCost =
      costs.length && costs.every((n) => n !== null)
        ? costs.reduce<number>((a, b) => a + b!, 0) / costs.length
        : null;
    return {
      ...g,
      wins: wins.length,
      attempts: g.rows.length,
      confidence: wilson(wins.length, g.rows.length),
      hullCost,
      averageRounds: wins.length
        ? wins.reduce((n, r) => n + array(r.combat_rounds).length, 0) / wins.length
        : null,
      sample,
      sameHull: sameHull(current, sample),
      samePlayer: String(current.player_id) === String(sample.player_id),
      repeatable: wins.length >= 3 && wins.length === g.rows.length,
    };
  });
  const ranked = observed
    .filter((g) => g.wins > 0)
    .sort(
      (a, b) =>
        Number(b.sameHull) - Number(a.sameHull) ||
        Number(b.repeatable) - Number(a.repeatable) ||
        Number(b.samePlayer) - Number(a.samePlayer) ||
        (goal === "hull"
          ? (a.hullCost ?? Infinity) - (b.hullCost ?? Infinity)
          : (a.averageRounds ?? Infinity) - (b.averageRounds ?? Infinity)) ||
        (goal === "hull"
          ? (a.averageRounds ?? Infinity) - (b.averageRounds ?? Infinity)
          : (a.hullCost ?? Infinity) - (b.hullCost ?? Infinity)) ||
        b.confidence - a.confidence,
    );
  const best = ranked[0] ?? null;
  const selected = explainCombat(current, catalog);
  const baseline = best?.sample ?? current,
    baselineCrew = best?.crew ?? setup(current);
  const baselineExplanation = explainCombat(baseline, catalog);
  const comparisons: string[] = [];
  if (best && String(best.sample.event_id) !== String(current.event_id)) {
    const wins = best.rows.filter((r) => crewOutcome(r) === "win");
    const mean = (key: string) =>
      wins.reduce((n, r) => n + sum(array(r.combat_rounds), key), 0) / wins.length;
    const currentRounds = selected.rounds.length;
    const winningRounds = best.averageRounds!;
    if (currentRounds)
      comparisons.push(
        `Winning crew averaged ${winningRounds.toFixed(1)} rounds versus ${currentRounds} in the selected attempt. Its observed outgoing damage per round averaged ${num(mean("dealt") / winningRounds)} versus ${num(sum(selected.rounds, "dealt") / currentRounds)}; incoming damage per round ${num(mean("taken") / winningRounds)} versus ${num(sum(selected.rounds, "taken") / currentRounds)}.`,
      );
    if (sum(selected.rounds, "polaron") > 0 && mean("polaron") > 0)
      comparisons.push(
        `Recorded blocked-Polaron ratios in winning runs: ${pct(mean("polaronBlocked") / mean("polaron"))}; selected attempt: ${pct(sum(selected.rounds, "polaronBlocked") / sum(selected.rounds, "polaron"))}. These fields do not establish effective Polaron survival bonuses or an officer-only gain.`,
      );
    const burstRound = selected.rounds.reduce(
      (best, r) => (Number(r.hull) > Number(best?.hull ?? -1) ? r : best),
      undefined as Row | undefined,
    )?.round;
    if (burstRound != null) {
      const windows = wins
        .map((r) => array(r.combat_rounds).find((x) => x.round === burstRound))
        .filter(Boolean) as Row[];
      if (windows.length)
        comparisons.push(
          `At the selected attempt's largest hull-damage round (${burstRound}), ${windows.length} winning runs reached the same round: mean hull damage ${num(sum(windows, "hull") / windows.length)}, repairs ${num(sum(windows, "repair") / windows.length)}. Runs ending earlier are not counted as zero-damage rounds.`,
        );
    }
  }
  let trial: {
    crew: CrewSetup;
    reason: string;
    ability: Ability;
    evidence: number;
    examples: number[];
    removed: string;
  } | null = null;
  if (baselineCrew && vessel && sameHull(current, baseline)) {
    const focus = selected.weakness;
    const restricted = baselineExplanation.officerAbilities.filter((a) => a.restriction);
    const existing = new Set([
      baselineCrew.captain,
      ...split(baselineCrew.bridge),
      ...split(baselineCrew.below),
    ]);
    const eligible = candidates(
      catalog,
      vessel,
      encounter(current.opponent_ship_name || ""),
      restricted.length ? "balanced" : focus === "damage" ? "damage" : "survival",
    );
    const suggestions = eligible
      .flatMap((a) => {
        if (existing.has(a.officer_name) || focus === "unknown") return [];
        if (abilityRestriction(a, current.opponent_ship_name || "")) return [];
        const role = a.ability_role === "below_decks" ? "below" : a.ability_role;
        const restrictedSeats = restricted
          .filter((f) => f.role === a.ability_role)
          .map((f) => f.name);
        if (focus === "polaron" && !restrictedSeats.length && !/polaron mitigation/i.test(a.text))
          return [];
        // Multipliers of an existing source cannot be assumed to supply that source.
        if (
          /existing.*polaron mitigation/i.test(a.text) &&
          !baselineExplanation.officerAbilities.some(
            (c) =>
              !c.restriction && /polaron mitigation/i.test(c.text) && !/existing/i.test(c.text),
          )
        )
          return [];
        const attempts = rows.filter(
          (r) =>
            sameHull(current, r) &&
            full(r) &&
            Number(r.fleet_size) === 1 &&
            array(r.combat_rounds).length &&
            (() => {
              const c = setup(r);
              return (
                c &&
                (role === "captain"
                  ? c.captain === a.officer_name
                  : split(c[role as "bridge" | "below"]).includes(a.officer_name))
              );
            })(),
        );
        const evidence = attempts.filter((r) => crewOutcome(r) === "win");
        if (!evidence.length) return [];
        const seats =
          role === "captain"
            ? [baselineCrew.captain]
            : split(baselineCrew[role as "bridge" | "below"]);
        if (!seats.length) return [];
        const relevance = (name: string) =>
          eligible.filter((c) => c.officer_name === name && c.ability_role === a.ability_role)
            .length;
        const removed = [...seats].sort(
          (a, b) =>
            Number(restrictedSeats.includes(b)) - Number(restrictedSeats.includes(a)) ||
            relevance(a) - relevance(b),
        )[0];
        const crew = { ...baselineCrew };
        if (role === "captain") crew.captain = a.officer_name;
        else
          crew[role as "bridge" | "below"] = seats
            .map((n) => (n === removed ? a.officer_name : n))
            .join(" · ");
        return [
          {
            crew,
            ability: a,
            evidence: evidence.length,
            examples: evidence.map((r) => r.event_id),
            removed,
            score:
              (restrictedSeats.includes(removed) ? 1000 : 0) +
              100 * wilson(evidence.length, attempts.length) +
              a.score,
            reason: `Test ${a.officer_name} instead of ${removed} in ${role}. ${restrictedSeats.includes(removed) ? `${removed}'s listed ability is restricted to another encounter; this replacement has an ability compatible with this hostile.` : focus === "polaron" ? "The selected loss contains incoming Polaron damage and unrepaired hull damage; this ability addresses Polaron survival. A zero blocked-damage field does not disqualify that benefit." : focus === "survival" ? "The selected attempt lost hull faster than recorded repairs restored it; this ability addresses defense or recovery." : "Test an offensive ability against the recorded firing and damage profile."} Observed in this role in ${evidence.length} solo wins out of ${attempts.length} attempts on the same ship hull and level. This is an association, not an isolated officer effect.`,
          },
        ];
      })
      .sort((a, b) => b.score - a.score);
    trial = suggestions[0] ?? null;
  }
  return {
    selected,
    comparisons,
    ranking: ranked,
    selectionReason: `Observed ${goal === "hull" ? "lowest average hull cost, then fewest rounds" : "fewest rounds, then lowest average hull cost"}, after matching hull/level, requiring repeatable clean wins where available, and preferring your player's results. Sample count breaks performance ties; it does not override efficiency. Not a universal best crew or a prediction.`,
    best: best ? { ...best, explanation: baselineExplanation } : null,
    trial,
    coverage: {
      encounters: rows.length,
      crews: observed.length,
      otherShips: rows.filter((r) => !sameHull(current, r)).length,
    },
    limitations:
      "Officer ranks, research, buffs and equipment can change outcomes. Separate player, hull, level and recorded officer-rank cohorts are retained. Missing triggers do not prove an ability was inactive. Proposed crews are untested; ownership and synergy must be checked in game.",
  };
}
