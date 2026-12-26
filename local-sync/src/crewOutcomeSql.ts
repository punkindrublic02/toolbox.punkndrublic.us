// Outcome facts come from parsed ships, not the damage score or battle header.
export const crewOutcomeColumns = `
  (SELECT COUNT(*) FROM stfc_parsed_ships f
    WHERE f.event_id=cb.event_id AND f.side=cb.side) AS fleet_size,
  (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN typeof(t.final_hhp) IN ('integer','real') THEN 1 END)=COUNT(*)
    THEN SUM(max(t.final_hhp,0)) END
    FROM stfc_parsed_ships t WHERE t.event_id=cb.event_id
      AND t.side=CASE cb.side WHEN 'initiator' THEN 'target' WHEN 'target' THEN 'initiator' END) AS target_final_hhp,
  (SELECT CASE WHEN COUNT(*)>0 AND COUNT(CASE WHEN typeof(t.initial_hhp) IN ('integer','real') AND typeof(t.max_hhp) IN ('integer','real') AND t.max_hhp>0 THEN 1 END)=COUNT(*)
    THEN MIN(1.0*t.initial_hhp/t.max_hhp) END FROM stfc_parsed_ships t WHERE t.event_id=cb.event_id
      AND t.side=CASE cb.side WHEN 'initiator' THEN 'target' WHEN 'target' THEN 'initiator' END) AS target_start`;
