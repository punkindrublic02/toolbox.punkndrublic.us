# Database Refresh and History Coverage

The existing database remains authoritative. No additional database or replacement
parsed tables are required by this refresh pipeline.

## Existing Tables

- `stfc_parsed_battles`, `stfc_parsed_ships`, `stfc_parsed_officers`,
  `stfc_parsed_events` and `stfc_parsed_battle_targets` supply the parsed evidence.
- `stfc_battle_quick_facts` and `stfc_recent_ship_builds` hold derived results.
- `stfc_crew_scored_cache_v1` and its existing state/revision tables hold exact
  scored results and coverage, using the existing scoring views and formulas.

Successful automatic parsing now refreshes derived results and scores. Reparsed
battles invalidate their quick facts/builds and scores. Background catch-up finds
missing or stale completion rows and retries them without reparsing valid history.
Its scan cursor may reset on restart; committed completion rows prevent lost work.
Large score requests yield between small maintenance batches.

## Recommendations

Crew Finder defaults to all matching parsed history and follows the cursor until
the final page. Page size is a transport limit, not a history cutoff. The explicit
Recent option remains a limited view. Failed all-history loads do not fall back
to recent evidence and present it as complete history.

Statistics default to all time. Explicit player, encounter, ship, target, date and
account-access filters still apply. Scored endpoints return HTTP 202 with coverage
counts until all requested parsed events have scores. The website polls this
status rather than presenting partially populated rankings as final.

## Connections and Operations

API heavy reads have two process slots and a bounded queue. MCP SQL background
reads have one slot and a bounded queue. Python database calls are serialized.
These are per-service admission limits, not one global SQLite connection pool;
existing direct MCP helpers still use request-local read-only connections.
Reader slots are released after child exit, not merely after requesting a kill.
Independent watchdogs stop native queries/orphaned maintenance processes.

`GET /analysis/refresh-status` uses the same existing personal API token and
reports maintenance activity. Scored responses report account-scoped pending and
total event counts. Catch-up can take time; token rotation is not part of it.
