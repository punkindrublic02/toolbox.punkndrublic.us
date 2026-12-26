using Microsoft.Data.Sqlite;

namespace SWATBot
{
    public class Officer
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";

        public int Rarity { get; set; }          // 1–5
        public int Class { get; set; }           // 0–3
        public int AbilityType { get; set; }     // 0–2
        public int ScalingStat { get; set; }     // 0–2
        public int TriggerType { get; set; }     // 0–5

        public int MaxLevel { get; set; }        // from CSV
        public int MaxTier { get; set; }         // from CSV

        public static Officer FromReader(SqliteDataReader r) => new()
        {
            Id = r.GetInt32(r.GetOrdinal("id")),
            Name = r.GetString(r.GetOrdinal("name")),
            Rarity = r.GetInt32(r.GetOrdinal("rarity")),
            Class = r.GetInt32(r.GetOrdinal("class")),
            AbilityType = r.GetInt32(r.GetOrdinal("ability_type")),
            ScalingStat = r.GetInt32(r.GetOrdinal("scaling_stat")),
            TriggerType = r.GetInt32(r.GetOrdinal("trigger_type")),
            MaxLevel = r.GetInt32(r.GetOrdinal("max_level")),
            MaxTier = r.GetInt32(r.GetOrdinal("max_tier"))
        };
    }
}