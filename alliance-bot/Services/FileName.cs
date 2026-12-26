using Discord.WebSocket;
using Newtonsoft.Json;
using System.Globalization;

namespace SWATBot.Services
{
    public class DbManager
    {
        private readonly DiscordSocketClient _client;
        private readonly BotConfig _config;
        private readonly Microsoft.Extensions.Logging.ILogger<DbManager> _logger;
        private readonly HashSet<string> _sentTerritoryAlerts = new();   // track sent alerts
        private ulong _discordChannelId;

        private string TerritoriesFilePath => Path.Combine(AppContext.BaseDirectory, "Data", "territories.json");
        private string NoticesFilePath => Path.Combine(AppContext.BaseDirectory, "Data", "notices.json");

        // ✅ Proper constructor for DI
        public DbManager(ILogger<DbManager> logger,
                         BotConfig config,
                         DiscordSocketClient client)
        {
            _logger = logger;
            _config = config;
            _client = client;
            _discordChannelId = config.DiscordChannelId;
        }

        public async Task InitializeAsync()
        {
            _logger.LogInformation("Starting DbManager tasks on ready event.");

            if (_client.GetChannel(_discordChannelId) is ISocketMessageChannel channel)
            {
                await channel.SendMessageAsync("Ship data import completed.");
                _logger.LogInformation("Sent ship data import status message.");
            }
        }

        public async Task<Dictionary<string, DateTime>> GetTerritoryTakeoverTimes()
        {
            if (!File.Exists(TerritoriesFilePath))
                return new Dictionary<string, DateTime>();
            try
            {
                var jsonContent = await File.ReadAllTextAsync(TerritoriesFilePath);
                var territories = JsonConvert.DeserializeObject<List<Territory>>(jsonContent);

                if (territories == null || !territories.Any())
                    return new Dictionary<string, DateTime>();

                var result = new Dictionary<string, DateTime>();
                foreach (var territory in territories)
                {
                    if (DateTime.TryParse(territory.TakeoverTime, CultureInfo.InvariantCulture,
                        DateTimeStyles.RoundtripKind, out var parsedTime))
                    {
                        result[territory.TerritoryName] = parsedTime.ToUniversalTime();
                    }
                }

                return result;
            }
            catch (Exception)
            {
                return new Dictionary<string, DateTime>();
            }
        }

        internal async Task SendDailyClaimReminder(ISocketMessageChannel channel)
        {
            string message = "@everyone 🔑 Don't forget to claim your **Daily Mission Key Drop**!\n" +
                             "Check the official STFC store here: <https://home.startrekfleetcommand.com/store>";
            await channel.SendMessageAsync(message);
        }

        internal async Task CheckAndSendTerritoryReminders(ISocketMessageChannel channel)
        {
            var takeoverTimes = await GetTerritoryTakeoverTimes();
            var nowUtc = DateTime.UtcNow;

            foreach (var kvp in takeoverTimes)
            {
                string name = kvp.Key;
                DateTime takeoverTime = kvp.Value;
                TimeSpan diff = takeoverTime - nowUtc;

                if (diff <= TimeSpan.Zero) continue;

                string keyPrefix = $"{name}:{takeoverTime:yyyy-MM-ddTHH:mm}";

                if (IsWithin(diff, TimeSpan.FromHours(24)) && _sentTerritoryAlerts.Add($"{keyPrefix}:24h"))
                    await channel.SendMessageAsync($"⏳ 24h until **{name}** territory takeover!");
                else if (IsWithin(diff, TimeSpan.FromHours(8)) && _sentTerritoryAlerts.Add($"{keyPrefix}:8h"))
                    await channel.SendMessageAsync($"⚠️ 8h until **{name}** territory takeover!");
                else if (IsWithin(diff, TimeSpan.FromHours(1)) && _sentTerritoryAlerts.Add($"{keyPrefix}:1h"))
                    await channel.SendMessageAsync($"🚨 1h until **{name}** territory takeover!");
                else if (IsWithin(diff, TimeSpan.FromMinutes(30)) && _sentTerritoryAlerts.Add($"{keyPrefix}:30m"))
                    await channel.SendMessageAsync($"🕒 30min until **{name}** territory takeover!");
                else if (IsWithin(diff, TimeSpan.FromMinutes(10)) && _sentTerritoryAlerts.Add($"{keyPrefix}:10m"))
                    await channel.SendMessageAsync($"🔔 10min until **{name}** territory takeover!");
                else if (IsWithin(diff, TimeSpan.FromMinutes(0)) && _sentTerritoryAlerts.Add($"{keyPrefix}:now"))
                    await channel.SendMessageAsync($"🔥 **{name}** territory takeover is happening now!");
            }
        }

        private static bool IsWithin(TimeSpan diff, TimeSpan target)
        {
            if (target.TotalMinutes > 0)
                return diff.TotalMinutes >= target.TotalMinutes - 1 && diff.TotalMinutes <= target.TotalMinutes + 1;
            else
                return diff.TotalMinutes >= -5 && diff.TotalMinutes <= 5;
        }

        internal async Task SendNotices(ISocketMessageChannel channel)
        {
            if (!File.Exists(NoticesFilePath))
                return;

            try
            {
                var json = await File.ReadAllTextAsync(NoticesFilePath);
                var notices = JsonConvert.DeserializeObject<List<Notice>>(json);

                if (notices == null) return;

                foreach (var notice in notices.Where(n => n != null))
                {
                    if (DateTime.TryParse(notice.Timestamp, CultureInfo.InvariantCulture,
                        DateTimeStyles.RoundtripKind, out var time) &&
                        time.ToUniversalTime() <= DateTime.UtcNow)
                    {
                        await channel.SendMessageAsync(notice.Message);
                    }
                }
            }
            catch (Exception)
            {
            }
        }

        internal record Territory
        {
            [JsonProperty(nameof(TerritoryName))]
            public string TerritoryName { get; init; } = string.Empty;

            [JsonProperty(nameof(TakeoverTime))]
            public string TakeoverTime { get; init; } = string.Empty;
        }

        internal class Notice
        {
            public string Message { get; set; } = string.Empty;
            public string Timestamp { get; set; } = string.Empty;
        }
    }
}