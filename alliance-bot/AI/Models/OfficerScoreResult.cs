namespace SWATBot.AI.Models
{
    public class OfficerScoreResult
    {
        public float Score { get; set; }
        public string Role { get; set; } = string.Empty;
        public float DamageImpact { get; set; }
        public float MitigationImpact { get; set; }
        public float SurvivabilityImpact { get; set; }

        public static OfficerScoreResult FromOutput(float[] output)
        {
            // TODO: Map model outputs to fields
            return new OfficerScoreResult();
        }
    }
}