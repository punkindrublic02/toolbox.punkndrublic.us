using Microsoft.Data.Sqlite;

namespace SWATBot
{
    public class GameDataRepository
    {
        private readonly string _connectionString;

        public GameDataRepository(string dbPath)
        {
            _connectionString = $"Data Source={dbPath}";
        }

        public Officer GetOfficer(int id)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();

            var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT * FROM officers WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);

            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) throw new Exception($"Officer {id} not found");

            return Officer.FromReader(reader);
        }

        public Ship GetShip(int id)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();

            var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT * FROM ships WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);

            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) throw new Exception($"Ship {id} not found");

            return Ship.FromReader(reader);
        }

        public Target GetTarget(int id)
        {
            using var conn = new SqliteConnection(_connectionString);
            conn.Open();

            var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT * FROM targets WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);

            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) throw new Exception($"Target {id} not found");

            return Target.FromReader(reader);
        }
    }
}