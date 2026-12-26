using Discord;

namespace SWATBot.Services
{
    public class BotConfig
    {
        // General bot settings
        public string RequiredRoleName { get; set; } = "AI Access";

        public string DiscordToken { get; set; } = string.Empty;
        public ulong DiscordChannelId { get; set; } = 0;
        public ulong TestGuildId { get; set; } = 0;

        // Optional multi-tenant identifiers
        public string? AllianceId { get; set; }

        public string? FederationId { get; set; }

        // Networking
        public int FlaskPort { get; set; } = 5000;

        public int TcpPort { get; set; } = 9000;
        public string? TcpHost { get; set; }

        // Multi-Tenant Channels and Roles Maps
        public ulong StatsUpdateChannelId { get; set; }

        public Dictionary<string, ulong> ChannelRoutes { get; set; } = new(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, ulong> RoleMentions { get; set; } = new(StringComparer.OrdinalIgnoreCase);

        // Logging and gateway
        public LogSeverity LogLevel { get; set; } = LogSeverity.Info;

        public GatewayIntents GatewayIntents { get; set; } = GatewayIntents.AllUnprivileged | GatewayIntents.GuildMembers;
        public bool AlwaysDownloadUsers { get; set; } = true;
        public RetryMode DefaultRetryMode { get; set; } = RetryMode.AlwaysRetry;

        // Database paths
        public static string DbPath =>
            Environment.GetEnvironmentVariable("DB_FILE_PATH")
            ?? Environment.GetEnvironmentVariable("STFC_DB_PATH")
            ?? throw new InvalidOperationException("Configure DB_FILE_PATH or STFC_DB_PATH.");

        public static string ConnectionString => $"Data Source={DbPath}";
        public static string DatabasePath => Path.GetDirectoryName(DbPath) ?? AppContext.BaseDirectory;
        public string DbFilePath { get; set; } = DbPath;

        // External APIs
        public string? StfcApiBaseUrl { get; set; }

        public string? StfcApiKey { get; set; }
        public string? StfcSocketUrl { get; set; }
        public string McpBaseUrl { get; set; } = "http://127.0.0.1:8085/mcp";
        public string? McpAuthToken { get; set; }
        public string LocalAiChatUrl { get; set; } = "http://127.0.0.1:8082/chat";
        public string? OpenAiApiKey { get; set; }
        public string? Status_Update_Channel_Id { get; set; }
        public string OpenAiModel { get; set; } = "gpt-4-turbo";
        public int OpenAiMaxFactChars { get; set; } = 6000;
        public int OpenAiMaxOutputTokens { get; set; } = 2000;
        public string LocalSyncBaseUrl { get; set; } = "http://127.0.0.1:8787";
        public string? LocalSyncApiToken { get; set; }
        public int LocalAiMaxFactChars { get; set; } = 2200;
        public string WebsiteAiBridgeUrl { get; set; } = "http://127.0.0.1:8091/";
        public string? WebsiteAiBridgeToken { get; set; }
        public bool WebsiteAiBridgeEnabled { get; set; } = true;
        public bool WebsiteAiBridgeAllowOpenAiFallback { get; set; } = false;
    }
}
