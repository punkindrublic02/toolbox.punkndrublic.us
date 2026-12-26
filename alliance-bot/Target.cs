using Microsoft.Data.Sqlite;

namespace SWATBot
{
    public class Target
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";

        public int Type { get; set; }            // 0–4
        public int Level { get; set; }

        public int Faction { get; set; }         // 0–3

        public float Mitigation { get; set; }
        public float CritChance { get; set; }
        public float CritDamage { get; set; }

        public static Target FromReader(SqliteDataReader r) => new()
        {
            Id = r.GetInt32(r.GetOrdinal("id")),
            Name = r.GetString(r.GetOrdinal("name")),
            Type = r.GetInt32(r.GetOrdinal("type")),
            Level = r.GetInt32(r.GetOrdinal("level")),
            Faction = r.GetInt32(r.GetOrdinal("faction")),
            Mitigation = r.GetFloat(r.GetOrdinal("mitigation")),
            CritChance = r.GetFloat(r.GetOrdinal("crit_chance")),
            CritDamage = r.GetFloat(r.GetOrdinal("crit_damage"))
        };
    }
}