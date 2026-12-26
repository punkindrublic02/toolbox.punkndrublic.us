# Power BI Battle Model

Use `powerbi_battle_facts` as the first imported table for battle-log reporting.

Recommended import source:

```sql
SELECT *
FROM powerbi_battle_facts;
```

Useful companion table:

```sql
SELECT *
FROM powerbi_crew_results_by_encounter;
```

Starter measures:

```DAX
Battle Rows = COUNTROWS(powerbi_battle_facts)

Usable Battle Rows = SUM(powerbi_battle_facts[is_usable_evidence])

Latest Battle Time = MAX(powerbi_battle_facts[battle_time])

Win Rate = AVERAGE(powerbi_battle_facts[side_won])

Average Rounds = AVERAGE(powerbi_battle_facts[rounds])

Average Damage Dealt / Round = AVERAGE(powerbi_battle_facts[damage_dealt_per_round])

Average Damage Taken / Round = AVERAGE(powerbi_battle_facts[damage_taken_per_round])

Average Damage Exchange = AVERAGE(powerbi_battle_facts[damage_exchange_ratio])

Average Mitigation % = AVERAGE(powerbi_battle_facts[mitigation_pct])

Average Crit Rate = AVERAGE(powerbi_battle_facts[crit_rate])

Average Hull Repair / Round = AVERAGE(powerbi_battle_facts[hull_repair_per_round])
```

Suggested first report pages:

1. Battle Freshness: latest battle time, rows by battle date, rows by encounter type, usable rows by evidence quality.
2. Crew Results by Encounter: captain, bridge officers, below deck officers, battle count, win rate, damage exchange, mitigation, crit rate, repair per round.
3. Player Ship Comparison: player name, ship name, ship level, fleet grade, ship ratings, damage output, damage taken, mitigation, repair.
4. Encounter Detail: target family, target level, solo or group, outcomes, recent battles, evidence quality.

Important filters:

- `encounter_type`
- `target_family`
- `target_level`
- `player_name`
- `ship_name`
- `ship_level`
- `captain`
- `bridge_officers`
- `evidence_quality`

