/** The API supplies alliance-scoped rows for one player's matching ship builds. */
type Row = Record<string, any>;

function crew(row: Row) {
  const names = (value: string) =>
    (value || "")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean)
      .sort();
  const bridge = names(row.bridge_crew);
  if (row.captain_name && bridge.length === 2 && !bridge.includes(row.captain_name))
    bridge.push(row.captain_name);
  if (
    !row.captain_name ||
    new Set(bridge).size !== 3 ||
    bridge.length !== 3 ||
    !bridge.includes(row.captain_name)
  )
    return null;
  return {
    captain: row.captain_name,
    bridge: bridge.filter((n) => n !== row.captain_name).join(" · "),
    below: names(row.below_deck_crew).join(" · "),
  };
}

function targetState(row: Row) {
  const max = finite(row.opponent_max_hhp),
    initial = finite(row.opponent_initial_hhp);
  const fraction = Object.hasOwn(row, "target_start")
    ? finite(row.target_start)
    : max !== null && max > 0 && initial !== null
      ? initial / max
      : null;
  return fraction === null || fraction < 0 ? "unknown" : fraction >= 1 ? "full" : "partial";
}

function finite(value: unknown): number | null {
  if (
    value == null ||
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !value.trim())
  )
    return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function targetHull(row: Row) {
  // An explicitly unknown fleet total must not fall back to one dead opponent.
  return finite(
    Object.hasOwn(row, "target_final_hhp") ? row.target_final_hhp : row.opponent_final_hhp,
  );
}

export function crewOutcome(row: Row) {
  const own = finite(row.final_hhp ?? row.player_final_hhp);
  if (own !== null && own <= 0) return "loss";
  const target = targetHull(row);
  if (own === null || target === null) return "unknown";
  if (target > 0) return "unfinished";
  const fleet = finite(row.fleet_size);
  if (fleet === null || !Number.isInteger(fleet) || fleet < 1) return "unknown";
  return fleet === 1 ? "win" : "assisted_win";
}

export function findCrews(current: Row, history: Row[]) {
  const setup = crew(current);
  const base = {
    player_id: current.player_id,
    ship: current.ship_name,
    target: current.opponent_ship_name || current.target_family,
    level: current.opponent_ship_level,
    targetState: targetState(current),
    currentOutcome: crewOutcome(current),
    targetFinalHull: targetHull(current),
    setup,
  };
  const groups = new Map<string, { setup: ReturnType<typeof crew>; rows: Row[] }>();
  const seen = new Set<string>();
  if (
    setup &&
    current.ship_name &&
    current.ship_level != null &&
    base.target &&
    base.level != null
  ) {
    for (const r of [current, ...history]) {
      if (
        r.comparison_key !== current.comparison_key ||
        r.side !== current.side ||
        r.ship_name !== current.ship_name ||
        r.ship_level !== current.ship_level ||
        r.opponent_ship_level !== base.level ||
        targetState(r) !== base.targetState ||
        r.battle_type !== current.battle_type ||
        r.player_id !== current.player_id ||
        r.opponent_hull_id !== current.opponent_hull_id ||
        r.opponent_ship_name !== current.opponent_ship_name ||
        r.fleet_size !== current.fleet_size ||
        !(r.rounds > 0)
      )
        continue;
      const build = crew(r);
      const event = String(r.battle_id || r.event_id);
      if (!build || seen.has(event)) continue;
      seen.add(event);
      const key = JSON.stringify(build);
      if (!groups.has(key)) groups.set(key, { setup: build, rows: [] });
      groups.get(key)!.rows.push(r);
    }
  }
  const options = Array.from(groups, ([key, group]) => {
    const outcomes = group.rows.map(crewOutcome);
    const wins = group.rows.filter((r) => crewOutcome(r) === "win");
    const losses = outcomes.filter((o) => o === "loss").length;
    const unfinished = outcomes.filter((o) => o === "unfinished").length;
    const unknown = outcomes.filter((o) => o === "unknown").length;
    const assisted = outcomes.filter((o) => o === "assisted_win").length;
    function average(field: string) {
      const values = wins.map((r) => r[field]).filter(Number.isFinite);
      return wins.length && values.length === wins.length
        ? values.reduce((a, b) => a + b, 0) / values.length
        : null;
    }
    return {
      ...group.setup,
      current: key === JSON.stringify(setup),
      count: group.rows.length,
      wins: wins.length,
      losses,
      unfinished,
      unknown,
      assisted,
      recommendable:
        base.targetState === "full" && wins.length >= 3 && wins.length === group.rows.length,
      example: wins[0]?.event_id ?? group.rows[0].event_id,
      damage: average("damage_dealt_per_round"),
      survival: average("net_hull_damage_after_repairs"),
      mitigation: average("avg_overall_mitigation_pct"),
      farming: average("damage_exchange_ratio"),
      fleet: average("damage_dealt_actual"),
      balanced: average(current.cached ? "balance" : "encounter_score"),
    };
  });
  return { ...base, options };
}

type Option = ReturnType<typeof findCrews>["options"][number];
type Metric = "damage" | "survival" | "mitigation" | "farming" | "fleet" | "balanced";

export function winningCrews(options: Option[], metric: Metric) {
  const direction = metric === "survival" ? -1 : 1;
  return options
    .filter((option) => !option.current && option.recommendable && Number.isFinite(option[metric]))
    .sort((a, b) => direction * (b[metric] - a[metric]) || b.wins - a.wins);
}

/** Only compare a single replacement in the same role, keeping all other seats fixed. */
export function swaps(options: Option[], metric: Metric) {
  const baseline = options.find((o) => o.current);
  if (!baseline?.recommendable || !Number.isFinite(baseline[metric])) return [];
  const split = (names: string) => names.split(/\s*[\u00b7\u2022|]\s*/).filter(Boolean);
  return options
    .flatMap((option) => {
      if (option.current || !option.recommendable || !Number.isFinite(option[metric])) return [];
      const changes = (["captain", "bridge", "below"] as const)
        .map((role) => {
          const before = split(baseline[role]);
          const after = split(option[role]);
          return {
            role,
            out: before.filter((n) => !after.includes(n)),
            into: after.filter((n) => !before.includes(n)),
          };
        })
        .filter((change) => change.out.length || change.into.length);
      if (changes.length !== 1 || changes[0].out.length !== 1 || changes[0].into.length !== 1)
        return [];
      return [
        {
          ...changes[0],
          delta: option[metric] - baseline[metric],
          samples: option.count,
          base: baseline.count,
          example: option.example,
        },
      ];
    })
    .sort((a, b) => (metric === "survival" ? a.delta - b.delta : b.delta - a.delta));
}
