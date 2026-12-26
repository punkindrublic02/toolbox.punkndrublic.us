using Discord;
using Discord.Interactions;
using Discord.WebSocket;
using SWATBot.Modules;

namespace SWATBot.Services
{
    public class BotStartupService : IHostedService
    {
        private readonly DiscordSocketClient _client;
        private readonly InteractionService _interactionService;
        private readonly IServiceProvider _services;
        private readonly BotConfig _config;
        private readonly ILogger<BotStartupService> _logger;
        private readonly InteractionHandler _interactionHandler;
        private bool _commandsRegistered;

        public BotStartupService(
            DiscordSocketClient client,
            InteractionService interactionService,
            IServiceProvider services,
            BotConfig config,
            ILogger<BotStartupService> logger,
            InteractionHandler interactionHandler)
        {
            _client = client;
            _interactionService = interactionService;
            _services = services;
            _config = config;
            _logger = logger;
            _interactionHandler = interactionHandler;
        }

        public async Task StartAsync(CancellationToken cancellationToken)
        {
            _logger.LogInformation("BotService is starting.");
            WriteStartupDebug("BotService is starting.");

            _client.Ready += OnClientReady;
            _client.Log += OnClientLog;

            await _interactionHandler.InitializeAsync();

            await _client.LoginAsync(TokenType.Bot, _config.DiscordToken);
            await _client.StartAsync();
        }

        public async Task StopAsync(CancellationToken cancellationToken)
        {
            _logger.LogInformation("BotService is stopping.");
            await _client.StopAsync();
        }

        private async Task OnClientReady()
        {
            try
            {
                _logger.LogInformation("Bot is ready! Logged in as {User}", _client.CurrentUser);
                WriteStartupDebug($"Bot is ready as {_client.CurrentUser}.");

                if (_commandsRegistered)
                {
                    _logger.LogInformation("Slash commands already loaded; skipping duplicate Ready registration.");
                    WriteStartupDebug("Slash commands already loaded; skipping duplicate Ready registration.");
                    return;
                }

                if (!_interactionService.Modules.Any())
                    await _interactionService.AddModulesAsync(typeof(STFCModule).Assembly, _services);

                foreach (var module in _interactionService.Modules)
                {
                    _logger.LogInformation("Loaded module: {Module}", module.Name);
                    WriteStartupDebug($"Loaded module: {module.Name}.");
                }

                // Register commands
                if (_config.TestGuildId != 0)
                {
                    await _interactionService.RegisterCommandsToGuildAsync(_config.TestGuildId, true);
                    _logger.LogInformation("Slash commands registered to test guild {GuildId}", _config.TestGuildId);
                    WriteStartupDebug("Slash commands registered to configured test guild.");
                }
                else
                {
                    await _interactionService.RegisterCommandsGloballyAsync(true);
                    _logger.LogInformation("Slash commands registered globally.");
                    WriteStartupDebug("Slash commands registered globally.");
                }

                _commandsRegistered = true;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error during OnClientReady");
                WriteStartupDebug($"Error during OnClientReady: {ex}");
            }
        }

        private Task OnClientLog(LogMessage msg)
        {
            _logger.Log(MapSeverity(msg.Severity), "{Source}: {Message}", msg.Source, msg.Message);
            return Task.CompletedTask;
        }

        private static LogLevel MapSeverity(LogSeverity severity) =>
            severity switch
            {
                LogSeverity.Critical => LogLevel.Critical,
                LogSeverity.Error => LogLevel.Error,
                LogSeverity.Warning => LogLevel.Warning,
                LogSeverity.Info => LogLevel.Information,
                LogSeverity.Verbose => LogLevel.Debug,
                LogSeverity.Debug => LogLevel.Trace,
                _ => LogLevel.Information
            };

        private static void WriteStartupDebug(string message)
        {
            try
            {
                File.AppendAllText(
                    Path.Combine(AppContext.BaseDirectory, "startup-debug.log"),
                    $"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
            }
            catch
            {
                // Startup debug logging should never prevent the bot from running.
            }
        }
    }
}
