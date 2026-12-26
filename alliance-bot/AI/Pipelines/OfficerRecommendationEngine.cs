using SWATBot.AI.Features;
using SWATBot.AI.Inference;
using SWATBot.AI.Models;

namespace SWATBot.AI.Pipelines
{
    public class OfficerRecommendationEngine
    {
        private readonly OpenVinoModel _model;
        private readonly FeatureBuilder _features;

        public OfficerRecommendationEngine(OpenVinoModel model, FeatureBuilder features)
        {
            _model = model;
            _features = features;
        }

        public OfficerScoreResult ScoreOfficer(int shipId, int targetId, int officerId, PlayerState state)
        {
            var input = _features.BuildOfficerFeatureVector(shipId, targetId, officerId, state);
            var output = _model.RunInference(input);
            return OfficerScoreResult.FromOutput(output);
        }
    }
}