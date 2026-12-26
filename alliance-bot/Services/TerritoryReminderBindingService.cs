using DbConnection = Microsoft.Data.Sqlite.SqliteConnection;
using DbReader = Microsoft.Data.Sqlite.SqliteDataReader;

namespace SWATBot.Services
{
    public sealed class TerritoryReminderBinding
    {
        public ulong GuildId { get; set; }
        public ulong ChannelId { get; set; }
        public ulong CreatedByDiscordUserId { get; set; }
        public string StfcApiBaseUrl { get; set; } = "";
        public string StfcApiKey { get; set; } = "";
        public bool Enabled { get; set; } = true;
        public string UpdatedAt { get; set; } = "";
    }

    public sealed class TerritoryReminderBindingService
    {
        private readonly BotConfig _config;
        private readonly string _dbPath;

        public TerritoryReminderBindingService(BotConfig config)
        {
            _config = config;
            _dbPath = Path.GetFullPath(config.DbFilePath);
            EnsureDatabase();
        }

        public void SaveBinding(
            ulong guildId,
            ulong channelId,
            ulong createdByDiscordUserId,
            string stfcApiKey,
            string? stfcApiBaseUrl = null)
        {
            if (guildId == 0) throw new ArgumentException("Guild id is required.", nameof(guildId));
            if (channelId == 0) throw new ArgumentException("Channel id is required.", nameof(channelId));
            if (string.IsNullOrWhiteSpace(stfcApiKey)) throw new ArgumentException("STFC API token is required.", nameof(stfcApiKey));

            var apiBaseUrl = NormalizeApiBaseUrl(stfcApiBaseUrl ?? FirstNonEmpty(_config.StfcApiBaseUrl, _config.LocalSyncBaseUrl));

            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                INSERT INTO tc_discord_bindings (
                    guild_id, channel_id, created_by_discord_user_id,
                    stfc_api_base_url, stfc_api_key, enabled, created_at, updated_at
                )
                VALUES ($guild_id, $channel_id, $created_by, $api_base_url, $api_key, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT(guild_id) DO UPDATE SET
                    channel_id = excluded.channel_id,
                    created_by_discord_user_id = excluded.created_by_discord_user_id,
                    stfc_api_base_url = excluded.stfc_api_base_url,
                    stfc_api_key = excluded.stfc_api_key,
                    enabled = 1,
                    updated_at = CURRENT_TIMESTAMP
                """;
            command.Parameters.AddWithValue("$guild_id", guildId.ToString());
            command.Parameters.AddWithValue("$channel_id", channelId.ToString());
            command.Parameters.AddWithValue("$created_by", createdByDiscordUserId.ToString());
            command.Parameters.AddWithValue("$api_base_url", apiBaseUrl);
            command.Parameters.AddWithValue("$api_key", stfcApiKey.Trim());
            command.ExecuteNonQuery();
        }

        public TerritoryReminderBinding? GetBinding(ulong guildId)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT guild_id, channel_id, created_by_discord_user_id,
                       stfc_api_base_url, stfc_api_key, enabled, updated_at
                FROM tc_discord_bindings
                WHERE guild_id = $guild_id
                LIMIT 1
                """;
            command.Parameters.AddWithValue("$guild_id", guildId.ToString());

            using var reader = command.ExecuteReader();
            return reader.Read() ? ReadBinding(reader) : null;
        }

        public IReadOnlyList<TerritoryReminderBinding> GetEnabledBindings()
        {
            var bindings = new List<TerritoryReminderBinding>();
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT guild_id, channel_id, created_by_discord_user_id,
                       stfc_api_base_url, stfc_api_key, enabled, updated_at
                FROM tc_discord_bindings
                WHERE enabled = 1
                ORDER BY updated_at DESC
                """;

            using DbReader reader = command.ExecuteReader();
            while (reader.Read())
            {
                bindings.Add(ReadBinding(reader));
            }

            return bindings;
        }

        public void DisableBinding(ulong guildId)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                UPDATE tc_discord_bindings
                SET enabled = 0, updated_at = CURRENT_TIMESTAMP
                WHERE guild_id = $guild_id
                """;
            command.Parameters.AddWithValue("$guild_id", guildId.ToString());
            command.ExecuteNonQuery();
        }

        private void EnsureDatabase()
        {
            var directory = Path.GetDirectoryName(_dbPath);
            if (!string.IsNullOrWhiteSpace(directory))
            {
                Directory.CreateDirectory(directory);
            }

            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE IF NOT EXISTS tc_discord_bindings (
                    guild_id TEXT PRIMARY KEY,
                    channel_id TEXT NOT NULL,
                    created_by_discord_user_id TEXT NOT NULL,
                    stfc_api_base_url TEXT NOT NULL,
                    stfc_api_key TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_tc_discord_bindings_enabled
                    ON tc_discord_bindings(enabled, updated_at DESC);
                """;
            command.ExecuteNonQuery();
        }

        private DbConnection OpenConnection()
        {
            var connection = new DbConnection($"Data Source={_dbPath}");
            connection.Open();
            return connection;
        }

        private static TerritoryReminderBinding ReadBinding(DbReader reader)
        {
            return new TerritoryReminderBinding
            {
                GuildId = ParseUlong(reader.GetString(0)),
                ChannelId = ParseUlong(reader.GetString(1)),
                CreatedByDiscordUserId = ParseUlong(reader.GetString(2)),
                StfcApiBaseUrl = reader.GetString(3).TrimEnd('/'),
                StfcApiKey = reader.GetString(4),
                Enabled = reader.GetInt32(5) == 1,
                UpdatedAt = reader.IsDBNull(6) ? "" : reader.GetString(6)
            };
        }

        private static ulong ParseUlong(string value)
        {
            return ulong.TryParse(value, out var parsed) ? parsed : 0;
        }

        private static string NormalizeApiBaseUrl(string? value)
        {
            var apiBaseUrl = string.IsNullOrWhiteSpace(value)
                ? "http://127.0.0.1:8787"
                : value.Trim();
            return apiBaseUrl.TrimEnd('/');
        }

        private static string? FirstNonEmpty(params string?[] values)
        {
            foreach (var value in values)
            {
                if (!string.IsNullOrWhiteSpace(value)) return value.Trim();
            }

            return null;
        }
    }
}