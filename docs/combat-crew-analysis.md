# Combat Crew Analysis

Crew Finder reads the existing parsed target, ship, officer and event tables.
`combat=1` on the authorized parsed-history endpoint adds ordered firing events,
round damage channels, recorded repairs, officer-rank context and ability triggers.
It uses read-only query workers and pages at most 16 historical events plus the
selected event per request. Paging continues to the end; this is not a sample cap.
No new tables, indexes, migrations or background write jobs are introduced.

## Evidence

The target must match location ID, hull ID and level exactly. All accessible
players and crews are considered, without an officer-similarity filter. Duplicate
battle/ship/side observations are counted once. Authorization remains the existing
account/alliance event-access policy.

Full-target solo groups retain separate player, ship hull/level, maximum hull and
shield, starting-health class and recorded officer-rank/level context. Wins,
losses, incomplete and unknown outcomes remain in each group's denominator.
Partial and assisted battles are not ranked as full-target solo kills.

The observed farming pick prefers the selected hull/level, then repeatable clean
wins and the same player. The user selects lower hull cost or faster kills;
that metric orders candidates before sample-size confidence. A 16-win clean
sample must not override a more efficient three-win clean sample on sample size
alone. Competing groups remain visible. This is an
observed farming result, not an officer-only causal effect. A different player's
result is explicitly labeled. The explanation shows the winning example, group
averages, the selected attempt's largest hull-damage round, damage channels and
ordered shots/activations. A trigger preceding a shot does not establish a
numeric bonus. Examples are labeled separately from group averages. Catalog
ability IDs match triggers to specific abilities rather than double-counting
all of a captain's triggers for their bridge ability. Missing shield repair or
trigger data is not proof of zero effect. Zero blocked Polaron damage is not
interpreted as zero effective Polaron survivability.

## Proposed Crew

A could-try crew preserves a complete observed baseline (or the selected crew)
and tests one role-correct change. Candidates must have encounter-compatible
catalog abilities addressing the observed weakness and actual full-target solo
wins in that role on the same hull/level. Losses and unknown attempts also affect
candidate evidence weight. Explicit Armada-, Outpost- and Squadron-only
restrictions are flagged for ordinary hostile encounters. Replacing such a slot
with an encounter-compatible ability takes priority over a generic offensive or
defensive change; its stats are not assumed worthless. Zero blocked Polaron
fields do not veto Polaron-related tests. Existing-mitigation multipliers
are not treated as base sources from an officer in an incompatible role. Other unverified conditions, ranks, ownership,
research, equipment and synergy remain explicit limitations, not simulated facts.
If there is no supporting candidate, no trial crew is manufactured.

Both crews can be copied or submitted through the existing personal-token crew
transfer. The destination is the requesting player, not the observed player.
Confirmation and native Preset Slot 1 Save/Apply remain necessary. This work does
not change the mod DLL or touch the official game installation.

## Checks

- `node --import tsx scripts/test-combat-crews.mjs`
- `node scripts/test-combat-crews-ui.cjs` (Playwright runtime environment required)
- Existing crew outcomes, authorization, parsed history and crew-transfer tests.
