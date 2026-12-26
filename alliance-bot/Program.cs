using Discord;
using Discord.Interactions;
using Discord.WebSocket;
using DotNetEnv;
using SWATBot.Services;

namespace SWATBot
{
    public class Program
    {
        public static async Task Main(string[] args)
        {
            // 1. Load Environment Variables
            Env.Load();

            string discordToken = Environment.GetEnvironmentVariable("DISCORD_BOT_TOKEN") ?? "";
            if (string.IsNullOrEmpty(discordToken))
            {
                Console.WriteLine("FATAL: DISCORD_BOT_TOKEN is missing.");
                return;
            }

            // 2. Build the Host
            var host = Host.CreateDefaultBuilder(args)
                .ConfigureServices((context, services) =>
                {
                    // --- CONFIGURATION ---
                    var sharedDbFilePath =
                        Environment.GetEnvironmentVariable("DB_FILE_PATH")
                        ?? Environment.GetEnvironmentVariable("STFC_DB_PATH")
            ?? throw new InvalidOperationException("Configure DB_FILE_PATH or STFC_DB_PATH.");

                    var botConfig = new BotConfig
                    {
                        DiscordToken = discordToken,
                        RequiredRoleName = Environment.GetEnvironmentVariable("REQUIRED_ROLE_NAME") ?? "Alliance Member",
                        DbFilePath = sharedDbFilePath,
                        DiscordChannelId = ulong.Parse(Environment.GetEnvironmentVariable("DISCORD_CHANNEL_ID") ?? "0"),
                        TestGuildId = ulong.Parse(
                            Environment.GetEnvironmentVariable("TEST_GUILD_ID")
                            ?? Environment.GetEnvironmentVariable("GUILD_ID")
                            ?? "0"),
                        AllianceId = Environment.GetEnvironmentVariable("ALLIANCE_ID"),
                        FlaskPort = int.Parse(Environment.GetEnvironmentVariable("FLASK_PORT") ?? "5000"),
                        TcpPort = int.Parse(Environment.GetEnvironmentVariable("TCP_PORT") ?? "6000"),
                        TcpHost = Environment.GetEnvironmentVariable("TCP_HOST") ?? "localhost",
                        StatsUpdateChannelId = ulong.Parse(Environment.GetEnvironmentVariable("STATS_UPDATE_CHANNEL_ID") ?? "0"),
                        LogLevel = LogSeverity.Debug,
                        GatewayIntents = GatewayIntents.Guilds | GatewayIntents.GuildMessages | GatewayIntents.GuildMembers,
                        AlwaysDownloadUsers = false,
                        DefaultRetryMode = RetryMode.AlwaysRetry,
                        StfcApiBaseUrl = Environment.GetEnvironmentVariable("STFC_API_BASE_URL"),
                        StfcApiKey = Environment.GetEnvironmentVariable("STFC_API_KEY"),
                        StfcSocketUrl = Environment.GetEnvironmentVariable("STFC_SOCKET_URL"),
                        McpBaseUrl = Environment.GetEnvironmentVariable("MCP_BASE_URL") ?? "http://127.0.0.1:8085/mcp",
                        McpAuthToken = Environment.GetEnvironmentVariable("MCP_AUTH_TOKEN"),
                        LocalAiChatUrl = Environment.GetEnvironmentVariable("LOCAL_AI_CHAT_URL") ?? "http://127.0.0.1:8082/chat",
                        OpenAiApiKey = Environment.GetEnvironmentVariable("OPENAI_API_KEY"),
                        OpenAiModel = Environment.GetEnvironmentVariable("OPENAI_MODEL") ?? "gpt-5.4-nano",
                        OpenAiMaxFactChars = int.Parse(Environment.GetEnvironmentVariable("OPENAI_MAX_FACT_CHARS") ?? "6000"),
                        OpenAiMaxOutputTokens = int.Parse(Environment.GetEnvironmentVariable("OPENAI_MAX_OUTPUT_TOKENS") ?? "350"),
                        LocalSyncBaseUrl = Environment.GetEnvironmentVariable("LOCAL_SYNC_BASE_URL") ?? "http://127.0.0.1:8787",
                        LocalSyncApiToken = Environment.GetEnvironmentVariable("LOCAL_SYNC_API_TOKEN") ?? Environment.GetEnvironmentVariable("STFC_API_KEY"),
                        LocalAiMaxFactChars = int.Parse(Environment.GetEnvironmentVariable("LOCAL_AI_MAX_FACT_CHARS") ?? "2200"),
                        WebsiteAiBridgeUrl = Environment.GetEnvironmentVariable("WEBSITE_AI_BRIDGE_URL") ?? "http://127.0.0.1:8091/",
                        WebsiteAiBridgeToken = Environment.GetEnvironmentVariable("WEBSITE_AI_BRIDGE_TOKEN"),
                        WebsiteAiBridgeEnabled = !string.Equals(
                            Environment.GetEnvironmentVariable("WEBSITE_AI_BRIDGE_ENABLED"),
                            "false",
                            StringComparison.OrdinalIgnoreCase),
                        WebsiteAiBridgeAllowOpenAiFallback = string.Equals(
                            Environment.GetEnvironmentVariable("WEBSITE_AI_BRIDGE_ALLOW_OPENAI_FALLBACK"),
                            "true",
                            StringComparison.OrdinalIgnoreCase),
                    };
                    services.AddSingleton(botConfig);

                    // --- DISCORD CORE (Registered ONLY ONCE) ---
                    services.AddSingleton(sp =>
                    {
                        var cfg = sp.GetRequiredService<BotConfig>();
                        return new DiscordSocketClient(new DiscordSocketConfig
                        {
                            LogLevel = cfg.LogLevel,
                            GatewayIntents = cfg.GatewayIntents,
                            AlwaysDownloadUsers = cfg.AlwaysDownloadUsers,
                            DefaultRetryMode = cfg.DefaultRetryMode
                        });
                    });

                    // Explicitly inject the client into the InteractionService to prevent the "No constructor" crash
                    services.AddSingleton(sp =>
                    {
                        var client = sp.GetRequiredService<DiscordSocketClient>();
                        return new InteractionService(client, new InteractionServiceConfig
                        {
                            DefaultRunMode = RunMode.Async,
                            LogLevel = LogSeverity.Debug
                        });
                    });

                    // --- YOUR CUSTOM SERVICES ---
                    services.AddHttpClient(); // Required for MCP and grounded answer services.
                    services.AddSingleton<IMcpService, McpService>();
                    services.AddSingleton<McpService>();
                    services.AddSingleton<OpenAiChatService>();
                    services.AddSingleton<AllianceKnowledgeService>();
                    services.AddSingleton<BotSettingsService>();
                    services.AddSingleton<TerritoryReminderBindingService>();
                    services.AddSingleton<DbManager>();
                    services.AddSingleton<Services.InteractionHandler>();

                    // --- HOSTED BACKGROUND SERVICES ---
                    services.AddHostedService<BotStartupService>();
                    services.AddHostedService<ReminderSchedulerService>();
                    services.AddHostedService<WebsiteAiBridgeService>();
                })
                .ConfigureLogging(logging =>
                {
                    logging.ClearProviders();
                    logging.AddConsole();
                })
                .Build();

            // 3. Run the Bot
            await host.RunAsync();
        }

    }
}
