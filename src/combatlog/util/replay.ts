import { replayOrder, type CombatLogRound, type ReplayEvent } from "./battleLog";
import type { CombatLogShip } from "./combatLog";
import { attackDamage } from "./attackDamage";

export function makeReplay(rounds: CombatLogRound[], ships: CombatLogShip[]) {
  const initial = ships.map((s) => {
    const f = s.fleetData,
      i = s.infoIndex;
    return {
      id: s.shipId,
      side: s.side,
      hull: f.initial_ship_hps?.[i],
      shield: f.initial_ship_shps?.[i],
      maxHull: f.max_ship_hps?.[i],
      maxShield: f.max_ship_shps?.[i],
      dealt: 0,
    };
  });
  let fleet = initial;
  let start = 0;
  const frames: {
    start: number;
    duration: number;
    round: number;
    event: ReplayEvent;
    before: typeof initial;
    after: typeof initial;
    amount: number;
    mitigated: number;
  }[] = [];
  rounds.forEach((round, i) => {
    const events = replayOrder.get(round) ?? [
      ...round.hullRepairs,
      ...round.subRounds.flatMap((s) => s.events),
      ...(round.hullMelts || []),
    ];
    for (const event of events) {
      const before = fleet;
      const hit = "target" in event;
      const damage = "damage_taken_hull" in event ? attackDamage(event) : null;
      const amount =
        damage?.landed ??
        ("damage_taken_hhp" in event
          ? event.damage_taken_hhp
          : "hull_repaired" in event
            ? event.hull_repaired
            : 0);
      const mitigated =
        damage?.mitigated ?? ("melt_mitigated_hhp" in event ? event.melt_mitigated_hhp : 0);
      if (hit || "hull_repaired" in event)
        fleet = fleet.map((ship) => {
          let s = ship;
          if (hit && ship.id === event.target)
            s = {
              ...s,
              hull: event.remaining_hull,
              shield: "remaining_shield" in event ? event.remaining_shield : s.shield,
            };
          if (ship.id === event.ship) {
            if (hit) s = { ...s, dealt: s.dealt + amount };
            else if ("hull_repaired" in event && Number.isFinite(s.hull))
              s = { ...s, hull: Math.min(s.maxHull || Infinity, s.hull + amount) };
          }
          return s;
        });
      const duration = hit ? 1300 : 650;
      frames.push({
        start,
        duration,
        round: i + 1,
        event,
        before,
        after: fleet,
        amount,
        mitigated,
      });
      start += duration;
    }
  });
  return { frames, total: start };
}
export type Replay = ReturnType<typeof makeReplay>;
export function frameAt(replay: Replay, time: number) {
  let lo = 0,
    hi = replay.frames.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (replay.frames[mid].start <= time) lo = mid;
    else hi = mid;
  }
  return lo;
}
