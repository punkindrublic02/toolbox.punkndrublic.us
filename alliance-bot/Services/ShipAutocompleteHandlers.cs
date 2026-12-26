using Discord;
using Discord.Interactions;

namespace SWATBot.Services;

public class ShipAutocompleteHandler : AutocompleteHandler
{
    private static readonly string[] ShipNames = new[]
    {
        "Jellyfish", "Saladin", "Enterprise-A", "Mayflower", "D'Vor", "Franklin", "Botany Bay", "USS Discovery"
    };

    public override async Task<AutocompletionResult> GenerateSuggestionsAsync(
        IInteractionContext context,
        IAutocompleteInteraction autocompleteInteraction,
        IParameterInfo parameter,
        IServiceProvider services)
    {
        var userInput = autocompleteInteraction.Data.Current.Value?.ToString() ?? "";

        var suggestions = ShipNames
            .Where(name => name.StartsWith(userInput, StringComparison.OrdinalIgnoreCase))
            .Take(5)
            .Select(name => new AutocompleteResult(name, name))
            .ToList();

        return AutocompletionResult.FromSuccess(suggestions);
    }
}