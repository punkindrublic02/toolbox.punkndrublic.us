/** Restrict both the selected battle and its comparison cohort to the caller's event scope. */
export function parsedCrewSql(
  scope: string,
  paging = false,
  indexedAccess = false,
  combat = false,
  useTargetIndex = false,
) {
  return `
 WITH focal AS MATERIALIZED (
 SELECT t.loca_id,t.hull_id,t.parsed_level,t.side,t.event_id,t.target_family,t.parsed_name
 FROM stfc_parsed_battle_targets t ${indexedAccess ? "" : "JOIN stfc_events e ON e.id=t.event_id"}
 WHERE t.event_id=? AND t.side='target' AND t.loca_id>0 ${scope}
 LIMIT 1
 ), recent AS MATERIALIZED (
 SELECT DISTINCT t.event_id
 FROM stfc_parsed_battle_targets t ${useTargetIndex ? "INDEXED BY idx_stfc_crew_target" : ""}
 ${indexedAccess ? "" : "CROSS JOIN stfc_events e ON e.id=t.event_id"}
 WHERE (t.loca_id,t.hull_id,t.parsed_level,t.side) =
       (SELECT loca_id,hull_id,parsed_level,side FROM focal)
 AND t.event_id <> (SELECT event_id FROM focal) ${scope} ${paging ? "AND t.event_id < ?" : ""}
 ORDER BY t.event_id DESC LIMIT max(0,?-1)
 ), matched AS MATERIALIZED (
 SELECT event_id,target_family,parsed_name,hull_id,parsed_level,loca_id FROM focal
 UNION ALL
 SELECT r.event_id,f.target_family,f.parsed_name,f.hull_id,f.parsed_level,f.loca_id
 FROM recent r CROSS JOIN focal f
 ), ships AS MATERIALIZED (
 SELECT m.*,s.player_id,s.side,CAST(s.ship_id AS TEXT) ship_id,s.ship_name,s.ship_level,
 s.hull_id player_hull,s.initial_hhp,s.final_hhp,s.max_hhp,s.max_shp,b.battle_id,
 (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN typeof(x.final_hhp) IN ('integer','real') THEN 1 END)=COUNT(*)
   THEN SUM(max(x.final_hhp,0)) END
   FROM stfc_parsed_ships x WHERE x.event_id=s.event_id AND x.side='target') target_final_hhp,
 (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN typeof(x.initial_hhp) IN ('integer','real') AND typeof(x.max_hhp) IN ('integer','real') AND x.max_hhp>0 THEN 1 END)=COUNT(*)
   THEN min(1.0*x.initial_hhp/x.max_hhp) END
   FROM stfc_parsed_ships x WHERE x.event_id=s.event_id AND x.side='target') target_start,
 (SELECT count(*) FROM stfc_parsed_ships x WHERE x.event_id=s.event_id AND x.side=s.side) fleet_size
 FROM matched m CROSS JOIN stfc_parsed_ships s ON s.event_id=m.event_id AND s.side='initiator'
 CROSS JOIN stfc_parsed_battles b ON b.event_id=m.event_id
 WHERE s.player_id IS NOT NULL AND s.ship_name IS NOT NULL
 ${
   combat
     ? ""
     : `AND EXISTS(SELECT 1 FROM focal f CROSS JOIN stfc_parsed_ships own ON own.event_id=f.event_id
 WHERE own.player_id=s.player_id AND own.hull_id=s.hull_id AND own.side=s.side)`
 }
 ), totals AS MATERIALIZED (
 SELECT s.event_id,s.ship_id,max(a.round_num) rounds,
 sum(CASE WHEN a.attacker_ship_id=s.ship_id THEN a.actual_damage_taken ELSE 0 END) dealt,
 sum(CASE WHEN a.defender_ship_id=s.ship_id THEN a.actual_damage_taken ELSE 0 END) taken,
 avg(CASE WHEN a.defender_ship_id=s.ship_id THEN a.overall_mitigation_pct END) mitigation
 FROM ships s CROSS JOIN stfc_attack_mitigation a ON a.event_id=s.event_id
 GROUP BY s.event_id,s.ship_id
 )
 SELECT (SELECT min(event_id) FROM recent) crew_cursor,(SELECT count(*) FROM recent) crew_page_size,s.event_id,s.battle_id,s.ship_id,s.player_id,s.ship_name,s.ship_level,s.side,s.player_hull hull_id,
 s.target_start,s.initial_hhp,s.final_hhp,s.target_final_hhp,s.max_hhp,s.max_shp,s.fleet_size,s.loca_id,s.hull_id opponent_hull_id,
 CASE WHEN s.initial_hhp IS NOT NULL AND s.final_hhp IS NOT NULL THEN max(0,s.initial_hhp-s.final_hhp) END net_hull_damage_after_repairs,
 s.parsed_level opponent_ship_level,s.parsed_name opponent_ship_name,s.target_family,
 'parsed' battle_type,a.rounds,a.mitigation avg_overall_mitigation_pct,a.dealt*1.0/nullif(a.rounds,0) damage_dealt_per_round,
 a.taken*1.0/nullif(a.rounds,0) damage_taken_per_round,a.dealt*1.0/nullif(a.taken,0) damage_exchange_ratio,
 max(CASE WHEN o.is_captain=1 THEN o.officer_name END) captain_name,
 group_concat(CASE WHEN o.is_bridge=1 THEN o.officer_name END,' | ') bridge_crew,
 group_concat(CASE WHEN o.is_bridge=0 THEN o.officer_name END,' | ') below_deck_crew
 ${combat ? combatEvidenceColumns : ""}
 FROM ships s CROSS JOIN totals a USING(event_id,ship_id)
 CROSS JOIN stfc_parsed_officers o ON o.event_id=s.event_id AND o.ship_id=CAST(s.ship_id AS INTEGER) AND o.side=s.side
 GROUP BY s.event_id,s.ship_id ORDER BY s.event_id DESC`;
}

// Every subquery is bound to a ship in the authorized, paginated target cohort.
const combatEvidenceColumns = `,
 (SELECT json_group_array(json_object('name',officer_name,'rank',coalesce(officer_rank,rank),
 'level',coalesce(officer_level,level),'captain',is_captain,'bridge',is_bridge))
 FROM stfc_parsed_officers x WHERE x.event_id=s.event_id AND x.ship_id=CAST(s.ship_id AS INTEGER) AND x.side=s.side) officer_context,
 (SELECT json_group_array(json_object('round',round_num,'dealt',dealt,'taken',taken,'hull',hull,
 'polaron',polaron,'polaronBlocked',polaronBlocked,'infusion',infusion,'repair',repair,
 'shieldRepair',shieldRepair,'shots',shots,'crits',crits)) FROM (
 SELECT p.round_num,
 sum(CASE WHEN p.verb='attack' AND p.subject=s.ship_id THEN coalesce(p.damage_to_shp,0)+coalesce(p.damage_to_hhp,0) ELSE 0 END) dealt,
 sum(CASE WHEN p.verb='attack' AND p.object_id=s.ship_id THEN coalesce(p.damage_to_shp,0)+coalesce(p.damage_to_hhp,0) ELSE 0 END) taken,
 sum(CASE WHEN p.verb='attack' AND p.object_id=s.ship_id THEN coalesce(p.damage_to_hhp,0) ELSE 0 END) hull,
 sum(CASE WHEN p.verb='attack' AND p.object_id=s.ship_id THEN coalesce(p.damage_polaron,0) ELSE 0 END) polaron,
 sum(CASE WHEN p.verb='attack' AND p.object_id=s.ship_id THEN coalesce(p.damage_polaron_mitigated,0) ELSE 0 END) polaronBlocked,
 sum(CASE WHEN p.verb='attack' AND p.subject=s.ship_id THEN coalesce(p.damage_infusion,0) ELSE 0 END) infusion,
 sum(CASE WHEN p.verb='hull_repair' AND p.subject=s.ship_id THEN coalesce(p.value,0) ELSE 0 END) repair,
 CASE WHEN sum(p.verb='shield_repair' AND p.subject=s.ship_id)>0
 THEN sum(CASE WHEN p.verb='shield_repair' AND p.subject=s.ship_id THEN p.value END) END shieldRepair,
 sum(p.verb='attack' AND p.subject=s.ship_id) shots,
 sum(p.verb='attack' AND p.subject=s.ship_id AND p.crit=1) crits
 FROM stfc_parsed_events p WHERE p.event_id=s.event_id AND (p.subject=s.ship_id OR p.object_id=s.ship_id)
 GROUP BY p.round_num ORDER BY p.round_num)) combat_rounds,
 (SELECT json_group_array(json_object('round',round_num,'subround',subround_num,'index',event_index,
 'direction',CASE WHEN subject=s.ship_id THEN 'outgoing' ELSE 'incoming' END,
 'weapon',coalesce(weapon_name,weapon_id,'Unknown weapon'),'damage',coalesce(damage_to_shp,0)+coalesce(damage_to_hhp,0),'critical',crit))
 FROM (SELECT * FROM stfc_parsed_events p WHERE p.event_id=s.event_id AND p.verb='attack'
 AND (p.subject=s.ship_id OR p.object_id=s.ship_id) ORDER BY round_num,subround_num,event_index)) firing_pattern,
 (SELECT json_group_array(json_object('officer',officer_name,'ability',ability_name,'abilityId',CAST(ability_id AS TEXT),
 'round',round_num,'subround',subround_num,'count',n,'firstIndex',firstIndex)) FROM (
 SELECT officer_name,ability_name,ability_id,round_num,subround_num,count(*) n,min(event_index) firstIndex
 FROM stfc_parsed_events p WHERE p.event_id=s.event_id AND p.subject=s.ship_id AND p.verb='ability'
 GROUP BY officer_name,ability_name,ability_id,round_num,subround_num ORDER BY round_num,subround_num,min(event_index))) ability_triggers`;
