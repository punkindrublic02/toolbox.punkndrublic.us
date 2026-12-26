using Discord;
using Discord.Interactions;
using Discord.WebSocket;

namespace SWATBot.Services
{
    public class InteractionHandler
    {
        private readonly DiscordSocketClient _client;
        private readonly InteractionService _interactionService;
        private readonly IServiceProvider _services;
        private readonly ILogger<InteractionHandler> _logger;
        private int _initialized;

        public InteractionHandler(
            DiscordSocketClient client,
            InteractionService interactionService,
            IServiceProvider services,
            ILogger<InteractionHandler> logger)
        {
            _client = client;
            _interactionService = interactionService;
            _services = services;
            _logger = logger;
        }

        public Task InitializeAsync()
        {
            if (Interlocked.Exchange(ref _initialized, 1) != 0)
                return Task.CompletedTask;

            _client.InteractionCreated += HandleInteraction;
            _interactionService.SlashCommandExecuted += HandleSlashCommandExecuted;
            WriteInteractionDebug("Interaction handler initialized.");
            return Task.CompletedTask;
        }

        private async Task HandleSlashCommandExecuted(
            SlashCommandInfo command,
            IInteractionContext context,
            IResult result)
        {
            var exception = result is ExecuteResult executeResult
                ? executeResult.Exception
                : null;
            WriteInteractionDebug(
                $"Slash command event command={command.Name} success={result.IsSuccess} " +
                $"error={result.Error} reason={result.ErrorReason} exception={exception}");

            if (result.IsSuccess || context.Interaction.HasResponded)
                return;

            await TryRespondAsync(
                context.Interaction,
                $"Command `{command.Name}` failed: {exception?.GetBaseException().Message ?? result.ErrorReason}");
        }

        private async Task HandleInteraction(SocketInteraction interaction)
        {
            var commandName = GetInteractionName(interaction);

            try
            {
                WriteInteractionDebug(
                    $"Received {interaction.Type} / {interaction.GetType().Name} " +
                    $"command={commandName} user={interaction.User.Id} interaction={interaction.Id} " +
                    $"age_ms={(DateTimeOffset.UtcNow - interaction.CreatedAt).TotalMilliseconds:0}");

                if (interaction is SocketAutocompleteInteraction autocomplete)
                {
                    await autocomplete.RespondAsync(Array.Empty<AutocompleteResult>());
                    WriteInteractionDebug($"Autocomplete command={commandName} responded with empty choices.");
                    return;
                }

                var context = new SocketInteractionContext(_client, interaction);
                WriteInteractionDebug($"Executing command={commandName}.");
                var result = await _interactionService.ExecuteCommandAsync(context, _services);

                if (!result.IsSuccess)
                {
                    _logger.LogError("Command Error: {Error}", result.ErrorReason);
                    WriteInteractionDebug($"Command error: {result.Error} / {result.ErrorReason}");
                    await TryRespondAsync(interaction, $"Command error: {result.ErrorReason}");
                    return;
                }

                WriteInteractionDebug(
                    $"Dispatched command={commandName} responded={interaction.HasResponded}.");
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Interaction failed.");
                WriteInteractionDebug($"Interaction command={commandName} failed: {ex}");

                try
                {
                    await TryRespondAsync(interaction, $"Interaction failed: {ex.Message}");
                }
                catch
                {
                    // Discord may already consider the interaction expired.
                }
            }
        }

        private static async Task TryRespondAsync(IDiscordInteraction interaction, string message)
        {
            if (interaction.HasResponded)
                return;

            try
            {
                await interaction.RespondAsync(message, ephemeral: true);
            }
            catch (TimeoutException)
            {
                WriteInteractionDebug("Could not respond because the Discord interaction had expired.");
            }
            catch (Discord.Net.HttpException ex)
            {
                WriteInteractionDebug($"Could not send interaction error response: {ex.Message}");
            }
        }

        private static string GetInteractionName(SocketInteraction interaction) =>
            interaction switch
            {
                SocketSlashCommand slash => slash.CommandName,
                SocketAutocompleteInteraction autocomplete => autocomplete.Data.CommandName,
                _ => interaction.Type.ToString()
            };

        private static void WriteInteractionDebug(string message)
        {
            try
            {
                File.AppendAllText(
                    Path.Combine(AppContext.BaseDirectory, "interaction-debug.log"),
                    $"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
            }
            catch
            {
                // Debug logging should never break command handling.
            }
        }
    }
}