using System.Text;
using DbConnection = Microsoft.Data.Sqlite.SqliteConnection;

namespace SWATBot.Services
{
    public sealed class AllianceKnowledgeService
    {
        private readonly string _connectionString;

        public AllianceKnowledgeService(BotConfig config)
        {
            var dbPath = Path.GetFullPath(config.DbFilePath);
            var directory = Path.GetDirectoryName(dbPath);
            if (!string.IsNullOrWhiteSpace(directory))
                Directory.CreateDirectory(directory);

            _connectionString = $"Data Source={dbPath}";
            EnsureSchema();
        }

        public void SaveSetup(string target, string name, string crew, string notes, string createdBy)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                INSERT INTO alliance_setups (target_key, name, crew, notes, created_by, updated_at)
                VALUES ($target_key, $name, $crew, $notes, $created_by, CURRENT_TIMESTAMP)
                ON CONFLICT(target_key, name) DO UPDATE SET
                    crew = excluded.crew,
                    notes = excluded.notes,
                    created_by = excluded.created_by,
                    updated_at = CURRENT_TIMESTAMP;
                """;
            command.Parameters.AddWithValue("$target_key", NormalizeTarget(target));
            command.Parameters.AddWithValue("$name", name.Trim());
            command.Parameters.AddWithValue("$crew", crew.Trim());
            command.Parameters.AddWithValue("$notes", notes.Trim());
            command.Parameters.AddWithValue("$created_by", createdBy);
            command.ExecuteNonQuery();
        }

        public IReadOnlyList<AllianceSetup> GetSetups(string target, int limit = 10)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT target_key, name, crew, notes, created_by, updated_at
                FROM alliance_setups
                WHERE target_key = $target_key
                ORDER BY updated_at DESC, name
                LIMIT $limit;
                """;
            command.Parameters.AddWithValue("$target_key", NormalizeTarget(target));
            command.Parameters.AddWithValue("$limit", Math.Clamp(limit, 1, 25));

            var rows = new List<AllianceSetup>();
            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                rows.Add(new AllianceSetup(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.IsDBNull(3) ? "" : reader.GetString(3),
                    reader.IsDBNull(4) ? "" : reader.GetString(4),
                    reader.IsDBNull(5) ? "" : reader.GetString(5)));
            }

            return rows;
        }

        public void SaveProfile(string player, string ops, string ships, string officers, string notes, string updatedBy)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                INSERT INTO alliance_player_profiles (player_name, ops, ships, officers, notes, updated_by, updated_at)
                VALUES ($player_name, $ops, $ships, $officers, $notes, $updated_by, CURRENT_TIMESTAMP)
                ON CONFLICT(player_name) DO UPDATE SET
                    ops = excluded.ops,
                    ships = excluded.ships,
                    officers = excluded.officers,
                    notes = excluded.notes,
                    updated_by = excluded.updated_by,
                    updated_at = CURRENT_TIMESTAMP;
                """;
            command.Parameters.AddWithValue("$player_name", player.Trim());
            command.Parameters.AddWithValue("$ops", ops.Trim());
            command.Parameters.AddWithValue("$ships", ships.Trim());
            command.Parameters.AddWithValue("$officers", officers.Trim());
            command.Parameters.AddWithValue("$notes", notes.Trim());
            command.Parameters.AddWithValue("$updated_by", updatedBy);
            command.ExecuteNonQuery();
        }

        public AllianceProfile? GetProfile(string player)
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT player_name, ops, ships, officers, notes, updated_by, updated_at
                FROM alliance_player_profiles
                WHERE lower(player_name) = lower($player_name)
                LIMIT 1;
                """;
            command.Parameters.AddWithValue("$player_name", player.Trim());

            using var reader = command.ExecuteReader();
            if (!reader.Read())
                return null;

            return new AllianceProfile(
                reader.GetString(0),
                reader.IsDBNull(1) ? "" : reader.GetString(1),
                reader.IsDBNull(2) ? "" : reader.GetString(2),
                reader.IsDBNull(3) ? "" : reader.GetString(3),
                reader.IsDBNull(4) ? "" : reader.GetString(4),
                reader.IsDBNull(5) ? "" : reader.GetString(5),
                reader.IsDBNull(6) ? "" : reader.GetString(6));
        }

        public static string FormatSetups(string target, IReadOnlyList<AllianceSetup> setups)
        {
            if (setups.Count == 0)
                return $"No alliance-saved setups yet for `{NormalizeTarget(target)}`. Use `/stfc-save-setup` after someone proves one.";

            var sb = new StringBuilder();
            sb.AppendLine($"Alliance setups for `{NormalizeTarget(target)}`:");
            sb.AppendLine();

            foreach (var setup in setups)
            {
                sb.AppendLine($"**{setup.Name}**");
                sb.AppendLine($"Crew: {setup.Crew}");
                if (!string.IsNullOrWhiteSpace(setup.Notes))
                    sb.AppendLine($"Notes: {setup.Notes}");
                if (!string.IsNullOrWhiteSpace(setup.CreatedBy))
                    sb.AppendLine($"Saved by: {setup.CreatedBy}");
                sb.AppendLine();
            }

            return sb.ToString();
        }

        public static string FormatProfile(AllianceProfile profile)
        {
            var sb = new StringBuilder();
            sb.AppendLine($"Alliance profile: **{profile.PlayerName}**");
            if (!string.IsNullOrWhiteSpace(profile.Ops)) sb.AppendLine($"Ops: {profile.Ops}");
            if (!string.IsNullOrWhiteSpace(profile.Ships)) sb.AppendLine($"Ships: {profile.Ships}");
            if (!string.IsNullOrWhiteSpace(profile.Officers)) sb.AppendLine($"Officer notes: {profile.Officers}");
            if (!string.IsNullOrWhiteSpace(profile.Notes)) sb.AppendLine($"Notes: {profile.Notes}");
            if (!string.IsNullOrWhiteSpace(profile.UpdatedBy)) sb.AppendLine($"Updated by: {profile.UpdatedBy}");
            return sb.ToString();
        }

        public static string NormalizeTarget(string target)
        {
            var q = target.Trim().ToLowerInvariant();
            if (q.Contains("outpost") || q.Contains("retaliation")) return "outposts";
            if (q.Contains("silent")) return "vger_silent";
            if (q.Contains("hurak")) return "vger_hurak";
            if (q.Contains("gorn")) return "vger_gorn";
            if (q.Contains("orion")) return "vger_orion";
            if (q.Contains("fighter")) return "vger_fighters";
            if (q.Contains("academy")) return "academy_drone_hostiles";
            if (q.Contains("energy")) return "energy_weapon_hostiles";
            if (q.Contains("kinetic")) return "kinetic_weapon_hostiles";
            return q.Replace("'", "").Replace(" ", "_").Replace("-", "_");
        }

        private DbConnection OpenConnection()
        {
            var connection = new DbConnection(_connectionString);
            connection.Open();
            return connection;
        }

        private void EnsureSchema()
        {
            using var connection = OpenConnection();
            using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE IF NOT EXISTS alliance_setups (
                    setup_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    target_key TEXT NOT NULL,
                    name TEXT NOT NULL,
                    crew TEXT NOT NULL,
                    notes TEXT NOT NULL DEFAULT '',
                    created_by TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(target_key, name)
                );

                CREATE INDEX IF NOT EXISTS idx_alliance_setups_target ON alliance_setups(target_key);

                CREATE TABLE IF NOT EXISTS alliance_player_profiles (
                    player_name TEXT PRIMARY KEY,
                    ops TEXT NOT NULL DEFAULT '',
                    ships TEXT NOT NULL DEFAULT '',
                    officers TEXT NOT NULL DEFAULT '',
                    notes TEXT NOT NULL DEFAULT '',
                    updated_by TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """;
            command.ExecuteNonQuery();
        }
    }

    public sealed record AllianceSetup(
        string TargetKey,
        string Name,
        string Crew,
        string Notes,
        string CreatedBy,
        string UpdatedAt);

    public sealed record AllianceProfile(
        string PlayerName,
        string Ops,
        string Ships,
        string Officers,
        string Notes,
        string UpdatedBy,
        string UpdatedAt);
}