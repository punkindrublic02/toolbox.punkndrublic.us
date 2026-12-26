using SWATBot.AI.Models;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace SWATBot.AI.Features
{
    public class FeatureBuilder
    {
        private readonly GameDataRepository _repo;

        public FeatureBuilder(GameDataRepository repo)
        {
            _repo = repo;
        }

        public float[] BuildOfficerFeatureVector(int shipId, int targetId, int officerId, PlayerState state)
        {
            var ship = _repo.GetShip(shipId);
            var target = _repo.GetTarget(targetId);
            var officer = _repo.GetOfficer(officerId);

            var features = new List<float>(65);

            // 1. Officer features (22 floats)
            features.AddRange(BuildOfficerFeatures(officer));

            // 2. Ship features (10 floats)
            features.AddRange(BuildShipFeatures(ship));

            // 3. Target features (13 floats)
            features.AddRange(BuildTargetFeatures(target));

            // 4. Player research vector (20 floats)
            features.AddRange(BuildPlayerStateFeatures(state));

            return features.ToArray();
        }

        // ------------------------------
        // OFFICER FEATURES (22 floats)
        // ------------------------------
        private IEnumerable<float> BuildOfficerFeatures(Officer o)
        {
            var list = new List<float>();

            // rarity, level, tier
            list.Add(o.Rarity / 5f);
            list.Add(o.MaxLevel / 30f);
            list.Add(o.MaxTier / 5f);

            // ability_type → one-hot (3)
            list.AddRange(OneHot(o.AbilityType, 3));

            // scaling_stat → one-hot (3)
            list.AddRange(OneHot(o.ScalingStat, 3));

            // trigger_type → one-hot (6)
            list.AddRange(OneHot(o.TriggerType, 6));

            // officer class → one-hot (4)
            list.AddRange(OneHot(o.Class, 4));

            return list;
        }

        // ------------------------------
        // SHIP FEATURES (10 floats)
        // ------------------------------
        private IEnumerable<float> BuildShipFeatures(Ship s)
        {
            var list = new List<float>();

            // ship class → one-hot (3)
            list.AddRange(OneHot(s.Class, 3));

            list.Add(s.Level / 60f);
            list.Add(s.Tier / 12f);
            list.Add(s.Hull / 1_000_000f);
            list.Add(s.Shield / 1_000_000f);

            list.Add(s.EnergyWeapons / 10f);
            list.Add(s.KineticWeapons / 10f);
            list.Add(s.IsolyticWeapons / 10f);

            return list;
        }

        // ------------------------------
        // TARGET FEATURES (13 floats)
        // ------------------------------
        private IEnumerable<float> BuildTargetFeatures(Target t)
        {
            var list = new List<float>();

            // target type → one-hot (5)
            list.AddRange(OneHot(t.Type, 5));

            list.Add(t.Level / 60f);

            // faction → one-hot (4)
            list.AddRange(OneHot(t.Faction, 4));

            list.Add(t.Mitigation / 100f);
            list.Add(t.CritChance / 100f);
            list.Add(t.CritDamage / 300f);

            return list;
        }

        // ------------------------------
        // PLAYER STATE FEATURES (20 floats)
        // ------------------------------
        private IEnumerable<float> BuildPlayerStateFeatures(PlayerState state)
        {
            // Already normalized 0–1
            return state.ResearchVector;
        }

        // ------------------------------
        // Utility: One-hot encoding
        // ------------------------------
        private IEnumerable<float> OneHot(int index, int size)
        {
            var arr = new float[size];
            if (index >= 0 && index < size)
                arr[index] = 1f;
            return arr;
        }
    }
}