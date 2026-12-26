using Discord;
using Discord.Interactions;
using System.Text.RegularExpressions;

namespace SWATBot.Services;

public class BattleAutocompleteHandler : AutocompleteHandler
{
    private static readonly TimeSpan CacheTtl = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan AutocompleteTimeout = TimeSpan.FromMilliseconds(1200);
    private static readonly object CacheLock = new();
    private static DateTime _recentCacheTime = DateTime.MinValue;
    private static IReadOnlyList<AutocompleteResult> _recentCache = Array.Empty<AutocompleteResult>();
    private static readonly Dictionary<string, (DateTime CachedAt, IReadOnlyList<AutocompleteResult> Choices)> PlayerCache = new(StringComparer.OrdinalIgnoreCase);

    private static readonly Regex BattleLinePattern = new(
        @"battle #(?<id>\d+): (?<label>.+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public override async Task<AutocompletionResult> GenerateSuggestionsAsync(
        IInteractionContext context,
        IAutocompleteInteraction autocompleteInteraction,
        IParameterInfo parameter,
        IServiceProvider services)
    {
        var mcpService = services.GetService<IMcpService>();
        if (mcpService is null)
            return AutocompletionResult.FromSuccess(Array.Empty<AutocompleteResult>());

        var current = autocompleteInteraction.Data.Current.Value?.ToString() ?? "";
        var player = FindOptionValue(autocompleteInteraction, "player");

        try
        {
            var cached = GetCachedChoices(player);
            if (cached.Count > 0)
                return AutocompletionResult.FromSuccess(FilterChoices(cached, current));

            var fetchTask = string.IsNullOrWhiteSpace(player)
                ? mcpService.CallToolAsync("recent_battles", new { limit = 15 })
                : mcpService.CallToolAsync("player_battles", new { player, limit = 15 });

            var completed = await Task.WhenAny(fetchTask, Task.Delay(AutocompleteTimeout));
            if (completed != fetchTask)
                return AutocompletionResult.FromSuccess(Array.Empty<AutocompleteResult>());

            var text = await fetchTask;
            var choices = ParseBattleChoices(text).Take(15).ToList();
            SetCachedChoices(player, choices);

            return AutocompletionResult.FromSuccess(FilterChoices(choices, current));
        }
        catch
        {
            return AutocompletionResult.FromSuccess(Array.Empty<AutocompleteResult>());
        }
    }

    private static string? FindOptionValue(IAutocompleteInteraction interaction, string optionName)
    {
        foreach (var option in interaction.Data.Options)
        {
            if (string.Equals(option.Name, optionName, StringComparison.OrdinalIgnoreCase))
                return option.Value?.ToString();
        }

        return null;
    }

    private static IEnumerable<AutocompleteResult> ParseBattleChoices(string text)
    {
        foreach (var line in text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var match = BattleLinePattern.Match(line);
            if (!match.Success || !int.TryParse(match.Groups["id"].Value, out var battleNumber))
                continue;

            var label = $"#{battleNumber} {match.Groups["label"].Value}";
            if (label.Length > 100)
                label = label.Substring(0, 97) + "...";

            yield return new AutocompleteResult(label, battleNumber);
        }
    }

    private static IReadOnlyList<AutocompleteResult> FilterChoices(IReadOnlyList<AutocompleteResult> choices, string current)
    {
        return choices
            .Where(choice => string.IsNullOrWhiteSpace(current)
                || choice.Name.Contains(current, StringComparison.OrdinalIgnoreCase)
                || choice.Value.ToString()?.Contains(current, StringComparison.OrdinalIgnoreCase) == true)
            .Take(10)
            .ToList();
    }

    private static IReadOnlyList<AutocompleteResult> GetCachedChoices(string? player)
    {
        lock (CacheLock)
        {
            var now = DateTime.UtcNow;
            if (string.IsNullOrWhiteSpace(player))
                return now - _recentCacheTime <= CacheTtl ? _recentCache : Array.Empty<AutocompleteResult>();

            return PlayerCache.TryGetValue(player, out var cached) && now - cached.CachedAt <= CacheTtl
                ? cached.Choices
                : Array.Empty<AutocompleteResult>();
        }
    }

    private static void SetCachedChoices(string? player, IReadOnlyList<AutocompleteResult> choices)
    {
        lock (CacheLock)
        {
            if (string.IsNullOrWhiteSpace(player))
            {
                _recentCacheTime = DateTime.UtcNow;
                _recentCache = choices;
            }
            else
            {
                PlayerCache[player] = (DateTime.UtcNow, choices);
            }
        }
    }
}