using Microsoft.Data.Sqlite;

namespace SWATBot
{
    public class Ship
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";

        public int Class { get; set; }           // 0–2
        public int Level { get; set; }
        public int Tier { get; set; }

        public float Hull { get; set; }
        public float Shield { get; set; }

        public int EnergyWeapons { get; set; }
        public int KineticWeapons { get; set; }
        public int IsolyticWeapons { get; set; }

        public static Ship FromReader(SqliteDataReader r) => new()
        {
            Id = r.GetInt32(r.GetOrdinal("id")),
            Name = r.GetString(r.GetOrdinal("name")),
            Class = r.GetInt32(r.GetOrdinal("class")),
            Level = r.GetInt32(r.GetOrdinal("level")),
            Tier = r.GetInt32(r.GetOrdinal("tier")),
            Hull = r.GetFloat(r.GetOrdinal("hull")),
            Shield = r.GetFloat(r.GetOrdinal("shield")),
            EnergyWeapons = r.GetInt32(r.GetOrdinal("energy_weapons")),
            KineticWeapons = r.GetInt32(r.GetOrdinal("kinetic_weapons")),
            IsolyticWeapons = r.GetInt32(r.GetOrdinal("isolytic_weapons"))
        };
    }
}