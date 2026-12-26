using DbConnection = Microsoft.Data.Sqlite.SqliteConnection;
using DbReader = Microsoft.Data.Sqlite.SqliteDataReader;

namespace SWATBot.Services
{
    public sealed class DailyClaimReminderBinding
    {
        public ulong GuildId { get; set; }
        public ulong ChannelId { get; set; }
        public ulong CreatedByDiscordUserId { get; set; }
        public bool Enabled { get; set; }
        public string UpdatedAt { get; set; } = "";
    }

    public sealed class BotSettingsService
    {
        private readonly string _dbPath;

        public BotSettingsService(BotConfig config)
        {
            _dbPath = Path.GetFullPath(config.DbFilePath);
            EnsureDatabase();
        }

        public ulong GetUlong(string key, ulong fallback = 0)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT value FROM bot_settings WHERE key = $key LIMIT 1";
            command.Parameters.AddWithValue("$key", key);
            var value = command.ExecuteScalar()?.ToString();
            return ulong.TryParse(value, out var parsed) ? parsed : fallback;
        }

        public void SetUlong(string key, ulong value)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                INSERT INTO bot_settings (key, value, updated_at)
                VALUES ($key, $value, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = CURRENT_TIMESTAMP
                """;
            command.Parameters.AddWithValue("$key", key);
            command.Parameters.AddWithValue("$value", value.ToString());
            command.ExecuteNonQuery();
        }

        public void SaveDailyClaimReminderBinding(ulong guildId, ulong channelId, ulong createdByDiscordUserId)
        {
            if (guildId == 0) throw new ArgumentException("Guild id is required.", nameof(guildId));
            if (channelId == 0) throw new ArgumentException("Channel id is required.", nameof(channelId));

            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                INSERT INTO daily_claim_reminder_bindings (
                    guild_id, channel_id, created_by_discord_user_id, enabled, created_at, updated_at
                )
                VALUES ($guild_id, $channel_id, $created_by, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT(guild_id) DO UPDATE SET
                    channel_id = excluded.channel_id,
                    created_by_discord_user_id = excluded.created_by_discord_user_id,
                    enabled = 1,
                    updated_at = CURRENT_TIMESTAMP
                """;
            command.Parameters.AddWithValue("$guild_id", guildId.ToString());
            command.Parameters.AddWithValue("$channel_id", channelId.ToString());
            command.Parameters.AddWithValue("$created_by", createdByDiscordUserId.ToString());
            command.ExecuteNonQuery();
        }

        public DailyClaimReminderBinding? GetDailyClaimReminderBinding(ulong guildId)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT guild_id, channel_id, created_by_discord_user_id, enabled, updated_at
                FROM daily_claim_reminder_bindings
                WHERE guild_id = $guild_id
                LIMIT 1
                """;
            command.Parameters.AddWithValue("$guild_id", guildId.ToString());

            using var reader = command.ExecuteReader();
            return reader.Read() ? ReadDailyClaimBinding(reader) : null;
        }

        public IReadOnlyList<DailyClaimReminderBinding> GetEnabledDailyClaimReminderBindings()
        {
            var bindings = new List<DailyClaimReminderBinding>();
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT guild_id, channel_id, created_by_discord_user_id, enabled, updated_at
                FROM daily_claim_reminder_bindings
                WHERE enabled = 1
                ORDER BY updated_at DESC
                """;

            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                bindings.Add(ReadDailyClaimBinding(reader));
            }

            return bindings;
        }

        public void DisableDailyClaimReminderBinding(ulong guildId)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                UPDATE daily_claim_reminder_bindings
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
                CREATE TABLE IF NOT EXISTS bot_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS daily_claim_reminder_bindings (
                    guild_id TEXT PRIMARY KEY,
                    channel_id TEXT NOT NULL,
                    created_by_discord_user_id TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_daily_claim_reminder_bindings_enabled
                    ON daily_claim_reminder_bindings(enabled, updated_at DESC);
                """;
            command.ExecuteNonQuery();
        }

        private DbConnection OpenConnection()
        {
            var connection = new DbConnection($"Data Source={_dbPath}");
            connection.Open();
            return connection;
        }

        private static DailyClaimReminderBinding ReadDailyClaimBinding(DbReader reader)
        {
            return new DailyClaimReminderBinding
            {
                GuildId = ParseUlong(reader.GetString(0)),
                ChannelId = ParseUlong(reader.GetString(1)),
                CreatedByDiscordUserId = ParseUlong(reader.GetString(2)),
                Enabled = reader.GetInt32(3) == 1,
                UpdatedAt = reader.IsDBNull(4) ? "" : reader.GetString(4)
            };
        }

        private static ulong ParseUlong(string value)
        {
            return ulong.TryParse(value, out var parsed) ? parsed : 0;
        }
    }
}