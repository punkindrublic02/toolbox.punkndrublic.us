using System.Text;
using System.Text.Json;

namespace SWATBot.Services
{
    public static class McpFactCompactor
    {
        public static string Compact(string tool, string facts)
        {
            return tool switch
            {
                "observed_crew_performance" => CompactObservedCrewPerformance(facts),
                "officer_observed_impact" => CompactOfficerObservedImpact(facts),
                "build_differences" => CompactBuildDifferences(facts),
                "battle_evidence" => CompactBattleEvidence(facts),
                "battle_quality" => CompactBattleEvidence(facts),
                _ => facts,
            };
        }

        private static string CompactBattleEvidence(string facts)
        {
            var rows = ParseRows(facts);
            if (rows.Count == 0)
                return facts;

            var sb = new StringBuilder();
            sb.AppendLine("Evidence-ready battle rows.");
            sb.AppendLine("Use player_damage_taken_actual for player survivability. actual_damage_taken is battle-wide.");
            sb.AppendLine("Do not infer causes or rate metrics without a supplied baseline/delta.");

            foreach (var row in rows.Take(5))
            {
                sb.Append("battle=").Append(Format(Number(row, "event_id")));
                sb.Append(" | time=").Append(Text(row, "battle_time") ?? "unknown");
                sb.Append(" | type=").Append(Text(row, "battle_type") ?? "unknown");
                sb.Append(" | encounter=").Append(Text(row, "encounter_family") ?? "unknown");
                sb.Append(" | ").Append(Text(row, "initiator_name") ?? "unknown");
                sb.Append(" [").Append(Text(row, "initiator_ship_name") ?? "unknown ship").Append(']');
                sb.Append(" vs ").Append(Text(row, "target_name") ?? "unknown");
                sb.Append(" [").Append(Text(row, "target_ship_name") ?? "unknown ship").Append(']');
                sb.Append(" | winner=").Append(Winner(row));
                sb.Append(" | rounds=").Append(Format(Number(row, "rounds")));
                sb.Append(" | attacks=").Append(Format(Number(row, "attack_events")));
                sb.Append(" | dealt=").Append(Format(Number(row, "player_damage_dealt_actual")));
                sb.Append(" | player_taken=").Append(Format(Number(row, "player_damage_taken_actual")));
                sb.Append(" | exchange=").Append(Format(Number(row, "player_damage_exchange_ratio")));
                sb.Append(" | mitigation=").Append(Percent(Number(row, "player_avg_overall_mitigation_pct")));
                sb.Append(" | repaired=").Append(Format(Number(row, "player_hull_repaired")));
                sb.Append(" | player_hull=").Append(Format(Number(row, "player_initial_hhp")));
                sb.Append("->").Append(Format(Number(row, "player_final_hhp")));
                sb.Append(" | target_hull=").Append(Format(Number(row, "target_initial_hhp")));
                sb.Append("->").Append(Format(Number(row, "target_final_hhp")));
                sb.Append(" | crits_dealt=").Append(Format(Number(row, "player_crits_dealt")));
                sb.Append(" | crits_taken=").Append(Format(Number(row, "player_crits_taken")));
                sb.Append(" | quality=").Append(Text(row, "quality_bucket") ?? "unknown");
                sb.Append('/').Append(Format(Number(row, "quality_score")));

                var warnings = Text(row, "quality_warnings");
                if (!string.IsNullOrWhiteSpace(warnings))
                    sb.Append(" | warnings=").Append(warnings);

                var note = Text(row, "evidence_note");
                if (!string.IsNullOrWhiteSpace(note))
                    sb.Append(" | evidence_note=").Append(note);

                sb.AppendLine();
            }

            return sb.ToString();
        }

        private static string CompactObservedCrewPerformance(string facts)
        {
            var rows = ParseRows(facts);
            if (rows.Count == 0)
                return facts;

            var ranked = rows
                .OrderByDescending(row => Number(row, "avg_damage_dealt_per_round"))
                .ThenByDescending(row => Number(row, "avg_damage_exchange_ratio"))
                .ThenByDescending(row => Number(row, "sample_size"))
                .Take(12)
                .ToList();

            var sb = new StringBuilder();
            sb.AppendLine("Observed crew performance rows sorted by avg_damage_dealt_per_round descending.");
            sb.AppendLine("Use sample_size when judging confidence. Do not say JSON was truncated.");

            for (var i = 0; i < ranked.Count; i++)
            {
                var row = ranked[i];
                sb.Append(i + 1).Append(". ");
                sb.Append(Text(row, "bridge_crew") ?? "(unknown crew)");
                sb.Append(" | captain=").Append(Text(row, "captain_name") ?? "unknown");
                sb.Append(" | ship=").Append(Text(row, "ship_name") ?? "unknown");
                sb.Append(" L").Append(Format(Number(row, "ship_level")));
                sb.Append(" vs ").Append(Text(row, "opponent_ship_name") ?? Text(row, "opponent_name") ?? "unknown");
                sb.Append(" L").Append(Format(Number(row, "opponent_ship_level")));
                sb.Append(" | n=").Append(Format(Number(row, "sample_size")));
                sb.Append(" | rounds=").Append(Format(Number(row, "avg_rounds")));
                sb.Append(" | dmg_round=").Append(Format(Number(row, "avg_damage_dealt_per_round")));
                sb.Append(" | dmg_attack=").Append(Format(Number(row, "avg_damage_dealt_per_attack")));
                sb.Append(" | exchange=").Append(Format(Number(row, "avg_damage_exchange_ratio")));
                sb.Append(" | mit=").Append(Percent(Number(row, "avg_overall_mitigation_pct")));
                sb.Append(" | crit=").Append(Percent(Number(row, "avg_crit_rate_dealt")));
                sb.AppendLine();
            }

            return sb.ToString();
        }

        private static string CompactOfficerObservedImpact(string facts)
        {
            var rows = ParseRows(facts);
            if (rows.Count == 0)
                return facts;

            var ranked = rows
                .OrderByDescending(row => Number(row, "avg_damage_exchange_ratio"))
                .ThenByDescending(row => Number(row, "sample_size"))
                .Take(12)
                .ToList();

            var sb = new StringBuilder();
            sb.AppendLine("Officer observed impact rows sorted by avg_damage_exchange_ratio descending.");
            sb.AppendLine("Use sample_size when judging confidence. Do not say JSON was truncated.");

            for (var i = 0; i < ranked.Count; i++)
            {
                var row = ranked[i];
                sb.Append(i + 1).Append(". ");
                sb.Append(Text(row, "officer_name") ?? "(unknown officer)");
                sb.Append(" | role=").Append(Text(row, "officer_role") ?? "unknown");
                sb.Append(" | ship=").Append(Text(row, "ship_name") ?? "unknown");
                sb.Append(" vs ").Append(Text(row, "opponent_ship_name") ?? Text(row, "opponent_name") ?? "unknown");
                sb.Append(" | n=").Append(Format(Number(row, "sample_size")));
                sb.Append(" | trigger_avg=").Append(Format(Number(row, "avg_trigger_count")));
                sb.Append(" | dmg_round=").Append(Format(Number(row, "avg_damage_dealt_per_round")));
                sb.Append(" | exchange=").Append(Format(Number(row, "avg_damage_exchange_ratio")));
                sb.Append(" | mit=").Append(Percent(Number(row, "avg_overall_mitigation_pct")));
                sb.AppendLine();
            }

            return sb.ToString();
        }

        private static string CompactBuildDifferences(string facts)
        {
            var rows = ParseRows(facts);
            if (rows.Count == 0)
                return facts;

            var sb = new StringBuilder();
            sb.AppendLine("Build difference rows. Deltas are versus comparable battle averages.");
            sb.AppendLine("Positive damage_exchange_ratio_delta is better; negative damage_taken_per_round_delta is better.");
            sb.AppendLine("Do not say JSON was truncated.");

            foreach (var row in rows.Take(10))
            {
                sb.Append("battle=").Append(Format(Number(row, "event_id")));
                sb.Append(" | ").Append(Text(row, "display_name") ?? Text(row, "player_name") ?? "unknown");
                sb.Append(" | ship=").Append(Text(row, "ship_name") ?? "unknown");
                sb.Append(" L").Append(Format(Number(row, "ship_level")));
                sb.Append(" | captain=").Append(Text(row, "captain_name") ?? "unknown");
                sb.Append(" | bridge=").Append(Text(row, "bridge_crew") ?? "unknown");
                sb.Append(" | comparable_n=").Append(Format(Number(row, "comparable_sample_size")));
                sb.Append(" | dmg_round=").Append(Format(Number(row, "damage_dealt_per_round")));
                sb.Append(" | dmg_round_delta=").Append(Format(Number(row, "damage_dealt_per_round_delta")));
                sb.Append(" | taken_round_delta=").Append(Format(Number(row, "damage_taken_per_round_delta")));
                sb.Append(" | exchange_delta=").Append(Format(Number(row, "damage_exchange_ratio_delta")));
                sb.Append(" | crit_delta=").Append(Percent(Number(row, "crit_rate_dealt_delta")));
                sb.AppendLine();
            }

            return sb.ToString();
        }

        private static List<JsonElement> ParseRows(string facts)
        {
            try
            {
                using var doc = JsonDocument.Parse(facts);
                if (doc.RootElement.ValueKind != JsonValueKind.Array)
                    return new List<JsonElement>();

                return doc.RootElement.EnumerateArray().Select(row => row.Clone()).ToList();
            }
            catch
            {
                return new List<JsonElement>();
            }
        }

        private static string? Text(JsonElement row, string property)
        {
            return row.TryGetProperty(property, out var value) && value.ValueKind != JsonValueKind.Null
                ? value.ToString()
                : null;
        }

        private static double Number(JsonElement row, string property)
        {
            if (!row.TryGetProperty(property, out var value) || value.ValueKind == JsonValueKind.Null)
                return double.NaN;

            return value.TryGetDouble(out var number) ? number : double.NaN;
        }

        private static string Format(double value)
        {
            if (double.IsNaN(value))
                return "n/a";

            var abs = Math.Abs(value);
            if (abs >= 1_000_000_000_000_000) return $"{value / 1_000_000_000_000_000:0.##}Qa";
            if (abs >= 1_000_000_000_000) return $"{value / 1_000_000_000_000:0.##}T";
            if (abs >= 1_000_000_000) return $"{value / 1_000_000_000:0.##}B";
            if (abs >= 1_000_000) return $"{value / 1_000_000:0.##}M";
            if (abs >= 1_000) return $"{value / 1_000:0.##}k";
            return $"{value:0.##}";
        }

        private static string Percent(double value)
        {
            return double.IsNaN(value) ? "n/a" : $"{value * 100:0.##}%";
        }

        private static string Winner(JsonElement row)
        {
            var initiatorWon = Number(row, "analytics_initiator_wins");
            if (double.IsNaN(initiatorWon))
                initiatorWon = Number(row, "inferred_initiator_wins");

            if (double.IsNaN(initiatorWon))
                return "unknown";

            return initiatorWon != 0
                ? Text(row, "initiator_name") ?? "initiator"
                : Text(row, "target_name") ?? "target";
        }
    }
}