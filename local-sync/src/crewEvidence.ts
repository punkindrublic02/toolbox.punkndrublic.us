import { SCORE_CACHE } from "./scoredCache";

export const sharedUploads = "SELECT e.id FROM api_clients owner CROSS JOIN stfc_events e ON e.uploader_api_client_id=owner.id WHERE owner.is_active=1 AND owner.battlelogs_shared=1";

export function crewEvidence(filters: any, clientId?: number) {
    const ship = String(filters.ship ?? "").trim().slice(0,120);
    const target = String(filters.target ?? "").trim().slice(0,120);
    const level = Number(filters.level);
    const encounter = String(filters.encounter || "hostile");
    const mine = filters.scope === "mine";
    if (mine && !(clientId && clientId > 0)) throw Error("Verify your personal token in Player Start.");
    if (!target && !ship) throw Error("Choose a ship or a target first.");
    if (!["hostile","armada","solo-armada","outpost","pvp","all"].includes(encounter)) throw Error("Unknown encounter type.");
    const where = ["c.side='initiator'", "c.rounds>0", "c.quality_bucket IN ('good','partial')",
        "c.captain_name IS NOT NULL", "c.bridge_crew IS NOT NULL", "c.battle_time>=date('now','-60 days')"];
    const family = (target || ship).toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
    const params: any[] = target ? [family,level] : [family];
    if (target) {
        if (!Number.isSafeInteger(level) || level <= 0) throw Error("Choose the hostile level.");

        where.push("c.opponent_ship_level=? AND (c.target_family=? OR c.opponent_ship_name=? COLLATE NOCASE OR c.opponent_ship_name=? COLLATE NOCASE)");
        params.push(level,family,target,target+" ("+level+")");
    }
    if (ship) { where.push("c.ship_name=? COLLATE NOCASE"); params.push(ship); }
    if (encounter === "solo-armada") where.push("c.battle_type='armada' AND c.solo_or_group='solo'");
    else if (encounter !== "all") {
        where.push("(c.battle_type=? OR c.encounter_family=?)");
        params.push(encounter,encounter);
    }
    if (mine) { where.push("e.uploader_api_client_id=?"); params.push(clientId); }
    else where.push("EXISTS (SELECT 1 FROM api_clients a WHERE a.id=e.uploader_api_client_id AND a.is_active=1 AND a.battlelogs_shared=1)");
    const objective = filters.goal === "hull" ? "hull" : filters.goal === "damage" ? "damage" : "rounds";
    const order = {rounds:"rounds ASC",hull:"hull ASC",damage:"damage DESC"}[objective];
    // Bound the expensive aggregates. Never treat a surviving target as a kill.
    const sql = `WITH matching AS MATERIALIZED (
        SELECT DISTINCT event_id FROM stfc_parsed_battle_targets INDEXED BY idx_stfc_parsed_battle_targets_family
        WHERE target_family=? AND ${target ? "parsed_level=? AND side='target'" : "side='initiator'"}
    ), sample AS MATERIALIZED (
        SELECT c.event_id,c.ship_name,c.ship_level,c.target_family,c.opponent_ship_level,c.solo_or_group,
          c.captain_name,c.bridge_crew,c.below_deck_crew,c.rounds,c.net_hull_damage_after_repairs,
          c.damage_dealt_per_round,c.crits_dealt,c.attacks_dealt,c.final_hhp,c.opponent_final_hhp
        FROM matching m CROSS JOIN ${SCORE_CACHE} c INDEXED BY idx_crew_scored_event_v1 ON c.event_id=m.event_id
        CROSS JOIN stfc_events e ON e.id=m.event_id WHERE ${where.join(" AND ")}
        ORDER BY c.event_id DESC LIMIT 1000
    ), grouped AS (
        SELECT ship_name AS ship,ship_level,target_family AS target,opponent_ship_level AS level,solo_or_group AS mode,
          captain_name AS captain,bridge_crew AS bridge,below_deck_crew AS below,
          COUNT(*) AS runs, SUM(CASE WHEN final_hhp>0 AND opponent_final_hhp=0 THEN 1 ELSE 0 END) AS survived_kills,
          ROUND(AVG(rounds),2) AS rounds, ROUND(AVG(net_hull_damage_after_repairs)) AS hull,
          ROUND(AVG(damage_dealt_per_round)) AS damage,
          ROUND(100.0*SUM(crits_dealt)/NULLIF(SUM(attacks_dealt),0),1) AS crit_pct,
          ${mine ? "MAX(event_id)" : "NULL"} AS latest
        FROM sample GROUP BY ship_name,ship_level,target_family,opponent_ship_level,solo_or_group,captain_name,bridge_crew,below_deck_crew
    ) SELECT *, SUM(runs) OVER () AS sample_size FROM grouped
      ORDER BY (survived_kills>0) DESC, (runs>=3) DESC, 1.0*survived_kills/runs DESC, ${objective} IS NULL, ${order}, runs DESC,ship,target,captain,bridge,below LIMIT 12`;
    return {sql,params,objective,mine};
}

const metrics = {
    rounds: "average rounds", hull: "average net hull loss", damage: "average damage per round",
    crit_pct: "critical hit rate", survival: "survival with the opposing ship destroyed",
};
type Metric = keyof typeof metrics;
type Crew = {
    ship:string; ship_level:number; target:string; level:number; mode:string;
    captain:string; bridge:string; below:string; runs:number; survived_kills:number;
    rounds:number|null; hull:number|null; damage:number|null; crit_pct:number|null;
};
export const metricPrompt = "Pick exactly one keyword for the battle statistic requested. Allowed words: rounds (speed), hull (repair cost), damage (damage dealt), crit_pct (critical hit rate), survival (surviving kills), default (crew recommendation or test), unsupported (unrelated or missing information). Reply with the keyword only. Question: ";

export function explainComparison(rows:Crew[], goal:string, question:string, modelText="") {
    const metric = modelText.trim().toLowerCase().replace(/[.*`"']/g,"");
    const known = Object.keys(metrics).concat("unsupported","default").includes(metric);
    const explicit:Metric | undefined = /crit(ical)? (rate|chance|hit)|crit[s%]?\b/i.test(question) ? "crit_pct"
        : /fewer rounds|fastest|quickest/i.test(question) ? "rounds"
        : /hull loss|hull damage|repair cost/i.test(question) ? "hull"
        : /damage per round|dpr\b/i.test(question) ? "damage" : undefined;
    const fallback = /surviv|kills|win rate/i.test(question) ? "survival" : /damage dealt|damage output/i.test(question) ? "damage" : goal;
    const key = (explicit || (known && metric !== "default" ? metric : fallback)) as Metric;
    const source = known ? "ai-guided" : "database";
    if (!Object.prototype.hasOwnProperty.call(metrics,key))
        return {source,answer:"These summaries cannot establish that. Open an individual battle for officer triggers and shot order, or ask about rounds, damage, hull loss or critical hits."};
    const value = (r:Crew) => key==="survival" ? 100*r.survived_kills/r.runs : r[key];
    const display = (v:number) => v.toLocaleString("en-US",{maximumFractionDigits:2}) + (key==="crit_pct" || key==="survival" ? "%" : "");
    const mentioned = (r:Crew) => [r.captain,r.bridge,r.below].filter(Boolean).join("|").split("|")
        .some(n=>n.trim().length>=3 && question.toLowerCase().includes(n.trim().toLowerCase()));
    const lead = rows.find(mentioned) || rows[0];
    const group = rows.filter(r=>r.ship===lead.ship && r.ship_level===lead.ship_level &&
        r.mode===lead.mode && r.level===lead.level && r.target===lead.target);
    const other = group.find(r=>r!==lead && mentioned(r)) || group.find(r=>r!==lead);
    const describe = (r:Crew) => "Setup "+(rows.indexOf(r)+1)+" ("+r.captain+")";
    const stats = (r:Crew) => describe(r)+" recorded "+r.survived_kills+" surviving kills in "+r.runs+" ship records.";
    const parts = [lead.ship+" L"+lead.ship_level+" vs "+lead.target+" L"+lead.level+"."];
    const a=value(lead), b=other && value(other);
    if (other && a!=null && b!=null) {
        parts.push(describe(lead)+" had "+(a===b?"the same":a<b?"lower":"higher")+" "+metrics[key]+" than "+describe(other)+
            " ("+display(a)+" vs "+display(b)+").");
    } else {
        parts.push(describe(lead)+" — "+metrics[key]+" "+(a==null?"unavailable":display(a))+". "+
            (other ? "The comparison is missing a measurement." : "No second matching setup is shown."));
    }
    parts.push(stats(lead));
    if (other) parts.push(stats(other));
    if (lead.runs<3 || (other && other.runs<3)) parts.push("Fewer than three observations for at least one setup. Treat this as preliminary.");
    if (other) {
        const difference=(a:Crew,b:Crew)=>[a.captain,a.bridge,a.below].filter(Boolean).join("|").split("|")
            .map(s=>s.trim()).filter(s=>s && ![b.captain,b.bridge,b.below].filter(Boolean).join("|").split("|").map(v=>v.trim()).includes(s));
        const onlyA=difference(lead,other), onlyB=difference(other,lead);
        if (onlyA.length && onlyB.length) parts.push("The differing officers were "+onlyA.join(", ")+" vs "+onlyB.join(", ")+".");
    }
    if (/test|try next|swap/i.test(question)) {
        const seats = (r:Crew)=>String(r.below||"").split("|").map(n=>n.trim()).filter(Boolean);
        const first=seats(lead), second=other ? seats(other) : [];
        const out=first.filter(n=>!second.includes(n)), into=second.filter(n=>!first.includes(n));
        const swap=other && lead.captain===other.captain && lead.bridge===other.bridge && out.length===1 && into.length===1;
        parts.push(swap ? "Test "+out[0]+" against "+into[0]+" below deck. Keep the other seats, system and boosts fixed." :
          "Repeat "+describe(lead)+" against fresh targets in the same system, then change one officer. Keep boosts fixed and compare "+metrics[key]+".");
    }
    return {source,answer:parts.join(" ")};
}
