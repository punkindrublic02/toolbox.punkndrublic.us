# Running STFC Toolbox from source

Use a local, untracked environment file. Never commit player databases, Discord IDs, upload tokens, private keys, logs, exported battles or model weights.

1. Install the root workspaces with 'npm ci' and install the Python dependencies from 'stfc-backend/requirements.txt' in a virtual environment.
2. Supply 'game-data/all.json' from your own catalog export before using the ship, officer and hostile selectors. To generate the catalog, install dependencies in 'tools/stfc.space' and 'tools/transform', then run 'npm run update:game-data' from the root with the intended local database configured. That command also updates the entity database. Optional local models belong in 'assets/replay-models'. The full replay integration test uses both the catalog and these models.
3. Set DB_PATH, STFC_DB_PATH and STFC_PARSED_DB_PATH in the root .env to the same absolute SQLite path. Configure STFC_LOCAL_SYNC_URL_DEV=http://127.0.0.1:8787 and STFC_MCP_REQUIRE_API_CLIENT_AUTH=true. Set STFC_PYTHON_PATH to your Python executable. Use individual API clients and grant write access only when required. Set STFC_DEFAULT_PLAYER locally if you need a default MCP player.
4. Run 'npm run build' for the website or 'npm run dev' for local development. See website-crew-transfer.md for individual mod configuration. Battle AI can show database comparisons when the optional local model is offline.
5. The separate .NET 9 Discord project lives under 'alliance-bot'. Build with 'dotnet build alliance-bot/SWATBot.csproj'. Configure DISCORD_BOT_TOKEN, REQUIRED_ROLE_NAME, DISCORD_CHANNEL_ID, GUILD_ID and STFC_DB_PATH locally. Inspect Program.cs for optional services. Do not run a second bot against a production account while testing.
