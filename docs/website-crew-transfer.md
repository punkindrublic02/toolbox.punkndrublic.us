# Website Crew Transfer

The clean mod's website-crews build uses `/submit` for JSON battlelogs and a separate authenticated crew queue.
No Python bridge or shared TCP socket is needed. Each player uses their existing individual TOML token.
The API resolves that token through the same `api_clients` authorization used for battlelogs;
the API-client ID owns the crew library and transfer queue. No second token or manual player-link setup is required.
Environment-wide tokens without an individual API-client row cannot own a crew queue.

Crew Finder maps its captain, two bridge officers and below-deck names against the game catalog.
Saved Ship Comparison builds send explicit officer IDs. Ambiguous names, unknown IDs, duplicate officers,
more than seven below-deck seats and inexact numeric IDs are rejected. IDs cross the wire as decimal strings.

The user confirms replacement of native preset Slot 1 on the website. Their mod claims the request, and only
their in-game Slot 1 Save consumes it. They then apply that preset through the normal game UI.
Locked below-deck presets and other native restrictions are not bypassed. This is a preset import workflow,
not remote fleet automation. `submitted` is not proof of server-side save success.

## Saved Crews

The Save crew icon beside a crew transfer stores the captain, bridge and below-deck officer IDs
under your personal website account. The Saved crews folder opens that library; selecting Send to mod
still requires confirmation before a transfer is queued. Stored crews do not expire with transfers.
Delete removes a library entry only, not a game preset or an already queued transfer.
Names must be unique within your own library; each account can store up to 100 crews.
Saving a crew from another player's Crew Finder results is rejected rather than silently changing its owner.

## Setup

Deploy the updated API and frontend together. API startup creates only the new `stfc_crew_transfer_requests` table/index;
existing battlelog tables are unchanged. Restart the API using its usual deployment process.
The saved library also creates `stfc_saved_crews` and its owner index. Both migrations are additive.
Install the matching mod DLL with this configuration, inserting your personal token:

```toml
[control]
website_crews = true
website_sync_target = "alliance"

[sync.targets.alliance]
url = "https://battleapi.punkndrublic.us/submit"
token = "YOUR_PERSONAL_TOKEN"
battlelogs = true
verify_ssl = true
```

Any existing nonempty `api_clients.player_id` is enforced. Otherwise, a queued request
is bound to the mod's current native game player ID when that same token claims it.
An explicitly selected player must match that native identity. Acknowledgements must
match both the API-client owner and the delivered player. Tokens and API-client mappings
are never changed by crew transfer. No credentials are included in the release package.

## API

- `POST /mod/crew-requests`: personal authentication, matching `player_id`, `crew`, `preset_name`, `confirm_replace_slot1: true`.
- `POST /mod/crew-requests/claim`: same authentication plus matching `player_id`; returns a queued request once.
- `POST /mod/crew-requests/status`: same owner plus request ID; only delivered requests may become submitted or rejected.
- `GET /mod/crew-requests/latest`: only the token's own latest request.
- `GET /mod/crews`: your saved crew library with officer names and exact IDs.
- `POST /mod/crews`: save `name` and `crew` to your personal library.
- `DELETE /mod/crews/:id`: delete only your own saved entry.

Requests expire after five minutes. A second pending request is rejected with HTTP 409.
Delivery is at-most-once: reconnect/reload never silently reapplies an old crew. A lost response may require
waiting for expiry and sending again. No game data is touched from a network worker.

## Verification

Run `node scripts/test-crew-transfer.cjs`, `node --import tsx scripts/test-crew-finder.cjs`, and
`node scripts/test-sync-ingestion.cjs`. These use in-memory/test fixtures, not the production database.
Live save/apply validation with the current client is still required before broad release.
