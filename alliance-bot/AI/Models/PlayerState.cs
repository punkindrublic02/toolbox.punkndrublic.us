namespace SWATBot.AI.Models
{
    public class PlayerState
    {
        // A compressed vector of research multipliers (normalized 0–1)
        public float[] ResearchVector { get; set; } = Array.Empty<float>();

        // Optional: Player level (normalized)
        public float PlayerLevel { get; set; }

        // Optional: Which officers the player actually owns
        public HashSet<int> OwnedOfficers { get; set; } = new();
    }
}