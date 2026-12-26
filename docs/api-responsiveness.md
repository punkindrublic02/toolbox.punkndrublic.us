# API Responsiveness

The local API uses synchronous SQLite. A large query on its request thread stalls
all other requests, including authentication and crew transfers. A batch size of
one does not bound the database work needed to find that row.

The observed database was approximately 145 GB. `EXPLAIN QUERY PLAN` showed
`SCAN e` for the former automatic catch-up query over `stfc_events`; it also
searched historical JSON and retried malformed early events indefinitely.

Automatic parsing and derived-table refresh now run in one separate maintenance
process. Jobs are serialized, overlapping parse requests share a job, and queued
derived IDs are coalesced. New imported event IDs receive priority over historical
catch-up. Catch-up examines indexed windows of 128 IDs and advances past failures;
the end of a pass resets the cursor so failed records may be retried later.

The maintenance process opens the same SQLite database; it does not copy, delete
or replace it. Jobs time out after two minutes. A failed job leaves the original
imported events available for catch-up; it does not report parsing success.

Authentication still checks active tokens against the database on every request.
Its informational `last_seen_at` update is now queued off-thread and throttled
to once a minute per client, so a writer lock cannot stall login just to record activity.

Crew-result statistics and recent ship-build queries also execute in a separate,
read-only process pool (two simultaneous jobs, eight waiting, 15-second total
deadline). Account/alliance query parameters are unchanged. An overlong query
returns HTTP 503 rather than blocking authentication and preset transfers.
Native SQLite calls are stopped by terminating only their read-only child process;
each child also has an independent watchdog for API-parent shutdown.

Recent-build permissions now use correlated indexed event lookups rather than
materializing every authorized historical event ID. Crew scores use an additive
per-event cache populated from the existing scoring views, not a different formula.
On first use, HTTP 202 reports the number of remaining events; Ship Comparison polls
and displays progress. Incomplete cache contents are never returned as complete rankings.
Subsequent requests aggregate the cached numeric rows. Reparsed or changed raw events
invalidate their cached rows via triggers. Revision checks prevent a concurrent reparse
from publishing stale scores. Existing source battles and token mappings are preserved.
The cache's schema version must be bumped when the scoring formulas or source view
schema change; parser/source-data edits are invalidated automatically.

Manual bulk parsing and other expensive analytics endpoints can still block
their request handler. Slow responses emit `[api-slow]` with their route
pattern and elapsed time, without tokens or query strings. SQLite writer
contention is still possible; isolation does not remove the single-writer limit.

Verification:

```sh
node --import tsx scripts/test-maintenance.mjs
node --import tsx scripts/test-read-queries.mjs
node scripts/test-score-cache.cjs
node scripts/test-sync-ingestion.cjs
node scripts/test-crew-transfer.cjs
node --import tsx scripts/test-crew-finder.cjs
node scripts/inspect-api-query-plans.cjs
```

The query-plan command opens the configured database read-only. The maintenance
test uses a temporary database and verifies that HTTP stays responsive while a
fixture child is blocked, job deduplication, timeouts, indexed candidate scans,
progress past malformed events, and priority imports.
