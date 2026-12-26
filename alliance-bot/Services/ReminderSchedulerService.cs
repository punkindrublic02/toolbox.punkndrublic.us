using Discord.WebSocket;
using Newtonsoft.Json;
using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json.Serialization;

namespace SWATBot.Services
{
    public class ReminderSchedulerService : BackgroundService
    {
        private readonly DbManager _dbManager;
        private readonly DiscordSocketClient _client;
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly TerritoryReminderBindingService _territoryBindings;
        private readonly BotSettingsService _botSettings;
        private readonly ILogger<ReminderSchedulerService> _logger;
        private readonly TimeZoneInfo _mstZone;
        private readonly HashSet<string> _sentTerritoryAlerts = new();
        private readonly HashSet<int> _sentZeroNodeAlerts = new();
        private readonly Dictionary<string, DateTime> _lastDailyReminderDates = new();

        public ReminderSchedulerService(
            ILogger<ReminderSchedulerService> logger,
            DbManager dbManager,
            DiscordSocketClient client,
            IHttpClientFactory httpClientFactory,
            TerritoryReminderBindingService territoryBindings,
            BotSettingsService botSettings)
        {
            _logger = logger;
            _dbManager = dbManager;
            _client = client;
            _httpClientFactory = httpClientFactory;
            _territoryBindings = territoryBindings;
            _botSettings = botSettings;
            _mstZone = TimeZoneInfo.FindSystemTimeZoneById("Mountain Standard Time");
        }

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    if (_client.ConnectionState != Discord.ConnectionState.Connected)
                    {
                        await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
                        continue;
                    }

                    var nowUtc = DateTime.UtcNow;
                    var nowMst = TimeZoneInfo.ConvertTimeFromUtc(nowUtc, _mstZone);
                    await SendDailyClaimReminders(nowMst);
                    await SendApiTerritoryAlerts();
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Reminder scheduler loop failed.");
                }

                await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken);
            }
        }

        private async Task SendDailyClaimReminders(DateTime nowMst)
        {
            if (!IsDailyClaimReminderTimeReached(nowMst))
            {
                return;
            }

            foreach (var binding in _botSettings.GetEnabledDailyClaimReminderBindings())
            {
                var key = $"{binding.GuildId}:{binding.ChannelId}";
                if (_lastDailyReminderDates.TryGetValue(key, out var sentDate) && sentDate == nowMst.Date)
                {
                    continue;
                }

                if (_client.GetChannel(binding.ChannelId) is not ISocketMessageChannel channel)
                {
                    _logger.LogWarning("Daily claim reminder channel {ChannelId} is not visible to SwatBot.", binding.ChannelId);
                    continue;
                }

                try
                {
                    await _dbManager.SendDailyClaimReminder(channel);
                    _lastDailyReminderDates[key] = nowMst.Date;
                    _logger.LogInformation(
                        "Sent daily claim reminder for {ReminderDate} to channel {ChannelId}.",
                        nowMst.Date,
                        binding.ChannelId);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(
                        ex,
                        "Daily claim reminder failed for guild {GuildId} channel {ChannelId}. Re-run /daily-claim-on in a channel SwatBot can view and send to.",
                        binding.GuildId,
                        binding.ChannelId);
                }
            }
        }

        private async Task SendTerritoryAlerts(ISocketMessageChannel channel)
        {
            var takeoverTimes = await _dbManager.GetTerritoryTakeoverTimes();
            var now = DateTime.UtcNow;

            foreach (var kvp in takeoverTimes)
            {
                var name = kvp.Key;
                var takeoverTime = kvp.Value;
                var diff = takeoverTime - now;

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

        private async Task<bool> SendApiTerritoryAlerts()
        {
            var bindings = _territoryBindings.GetEnabledBindings();
            if (bindings.Count == 0)
            {
                return false;
            }

            var handledAny = false;
            foreach (var binding in bindings)
            {
                var channel = _client.GetChannel(binding.ChannelId) as ISocketMessageChannel;
                if (channel == null)
                {
                    _logger.LogWarning("TC reminder binding channel {ChannelId} is not visible to SwatBot.", binding.ChannelId);
                    handledAny = true;
                    continue;
                }

                try
                {
                    var client = _httpClientFactory.CreateClient();
                    client.BaseAddress = new Uri(binding.StfcApiBaseUrl.TrimEnd('/') + "/");
                    client.DefaultRequestHeaders.Remove("Authorization");
                    client.DefaultRequestHeaders.Add("Authorization", $"Bearer {binding.StfcApiKey}");

                    var duePath = $"territory/reminders/due?limit=20&guild_id={binding.GuildId}&channel_id={binding.ChannelId}";
                    var due = await client.GetFromJsonAsync<TerritoryDueResponse>(duePath);
                    handledAny = true;
                    _logger.LogInformation(
                        "TC reminder poll from {ApiBaseUrl} returned {DueCount} due reminder(s) for channel {ChannelId}.",
                        binding.StfcApiBaseUrl,
                        due?.Due?.Count ?? 0,
                        binding.ChannelId);
                    if (due?.Due != null)
                    {
                        foreach (var reminder in due.Due)
                        {
                            try
                            {
                                await channel.SendMessageAsync(BuildTerritoryMessage(reminder));
                                var markPath = $"territory/reminders/{reminder.ReminderId}/deliveries/{reminder.OffsetMinutes}/mark-sent";
                                await client.PostAsJsonAsync(markPath, new
                                {
                                    delivered_by = "swatbot",
                                    discord_guild_id = binding.GuildId.ToString(),
                                    discord_channel_id = binding.ChannelId.ToString()
                                });
                            }
                            catch (Exception ex)
                            {
                                var markPath = $"territory/reminders/{reminder.ReminderId}/deliveries/{reminder.OffsetMinutes}/mark-error";
                                await client.PostAsJsonAsync(markPath, new
                                {
                                    error = ex.Message,
                                    discord_guild_id = binding.GuildId.ToString(),
                                    discord_channel_id = binding.ChannelId.ToString()
                                });
                            }
                        }
                    }

                    await SendZeroNodeAlerts(client, channel, binding.ChannelId);
                }
                catch (Exception ex)
                {
                    handledAny = true;
                    _logger.LogWarning(ex, "Could not poll TC reminders from {ApiBaseUrl}.", binding.StfcApiBaseUrl);
                }
            }

            return handledAny;
        }

        private bool IsDailyClaimReminderTimeReached(DateTime nowMst)
        {
            var hour = GetBoundedEnvInt("SWATBOT_DAILY_CLAIM_HOUR_MST", 10, 0, 23);
            var minute = GetBoundedEnvInt("SWATBOT_DAILY_CLAIM_MINUTE_MST", 0, 0, 59);
            var dueAt = nowMst.Date.AddHours(hour).AddMinutes(minute);

            return nowMst >= dueAt;
        }

        private static int GetBoundedEnvInt(string name, int fallback, int min, int max)
        {
            return int.TryParse(Environment.GetEnvironmentVariable(name), out var value)
                ? Math.Clamp(value, min, max)
                : fallback;
        }

        private async Task SendZeroNodeAlerts(HttpClient client, ISocketMessageChannel channel, ulong discordChannelId)
        {
            var response = await client.GetFromJsonAsync<ZeroNodeAlertResponse>("territory/zero-node-alerts?limit=50");
            if (response?.Alerts == null || response.Alerts.Count == 0)
            {
                _logger.LogDebug("TC zero-node poll returned no alerts for channel {ChannelId}.", discordChannelId);
                return;
            }

            var recentMinutes = int.TryParse(Environment.GetEnvironmentVariable("SWATBOT_TC_ZERO_NODE_RECENT_MINUTES"), out var configured)
                ? Math.Clamp(configured, 1, 240)
                : 30;
            var cutoff = DateTimeOffset.UtcNow.AddMinutes(-recentMinutes);
            var sent = 0;
            var skipped = 0;

            foreach (var alert in response.Alerts)
            {
                if (alert.AlertId <= 0 || _sentZeroNodeAlerts.Contains(alert.AlertId))
                {
                    skipped += 1;
                    continue;
                }

                if (!string.IsNullOrWhiteSpace(alert.LastAnnouncedAt))
                {
                    skipped += 1;
                    continue;
                }

                if (!TryParseUtc(alert.LastSeenAt, out var lastSeen) || lastSeen < cutoff)
                {
                    skipped += 1;
                    continue;
                }

                await channel.SendMessageAsync(BuildZeroNodeMessage(alert));
                _sentZeroNodeAlerts.Add(alert.AlertId);
                sent += 1;

                await client.PostAsJsonAsync(
                    $"territory/zero-node-alerts/{alert.AlertId}/mark-sent",
                    new { delivered_by = "swatbot", discord_channel_id = discordChannelId.ToString() });
            }

            _logger.LogInformation(
                "TC zero-node poll saw {AlertCount} alert(s), sent {SentCount}, skipped {SkippedCount} for channel {ChannelId}.",
                response.Alerts.Count,
                sent,
                skipped,
                discordChannelId);
        }

        private static string BuildTerritoryMessage(TerritoryDueReminder reminder)
        {
            var offset = reminder.OffsetMinutes switch
            {
                0 => "is active now",
                15 => "starts in 15 minutes",
                30 => "starts in 30 minutes",
                60 => "starts in 1 hour",
                1440 => "starts in 24 hours",
                _ => $"starts in {reminder.OffsetMinutes} minutes"
            };

            var territory = string.IsNullOrWhiteSpace(reminder.TerritoryName)
                ? ""
                : $" - {reminder.TerritoryName}";
            var type = string.IsNullOrWhiteSpace(reminder.TerritoryType)
                ? ""
                : $" ({reminder.TerritoryType})";
            var note = string.IsNullOrWhiteSpace(reminder.Note)
                ? ""
                : $"\nNotes: {reminder.Note}";
            var when = string.IsNullOrWhiteSpace(reminder.LocalTimeLabel)
                ? reminder.StartsAt
                : reminder.LocalTimeLabel;

            return $"TC reminder: Zone {reminder.ZoneNumber} **{reminder.SystemName}**{territory}{type} {offset}.\nWindow: {when}{note}";
        }

        private static string BuildZeroNodeMessage(ZeroNodeAlert alert)
        {
            var player = string.IsNullOrWhiteSpace(alert.PlayerName)
                ? alert.PlayerId ?? "Unknown miner"
                : alert.PlayerName;
            var system = string.IsNullOrWhiteSpace(alert.SystemName)
                ? alert.SystemId ?? "unknown system"
                : alert.SystemName;
            var territory = string.IsNullOrWhiteSpace(alert.TerritoryName)
                ? ""
                : $" / {alert.TerritoryName}";
            var coords = alert.CoordsX.HasValue && alert.CoordsY.HasValue
                ? $" @ {Math.Round(alert.CoordsX.Value)}, {Math.Round(alert.CoordsY.Value)}"
                : "";

            return $"TC zero-node alert: **{player}** appears to be sitting on a {alert.NodeAmount} node in **{system}**{territory}{coords}. Please reset or move the miner.";
        }

        private static bool TryParseUtc(string? value, out DateTimeOffset parsed)
        {
            return DateTimeOffset.TryParse(
                value,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out parsed);
        }

        private async Task SendDynamicNotices(ISocketMessageChannel channel)
        {
            string path = Path.Combine(AppContext.BaseDirectory, "notices.json");
            if (!File.Exists(path)) return;

            var json = await File.ReadAllTextAsync(path);
            var notices = JsonConvert.DeserializeObject<List<Notice>>(json) ?? new List<Notice>();
            var nowUtc = DateTime.UtcNow;
            var nowMst = TimeZoneInfo.ConvertTimeFromUtc(nowUtc, _mstZone);
            bool updated = false;

            foreach (var notice in notices)
            {
                DateTime? eventTimeUtc = null;

                if (!string.IsNullOrEmpty(notice.Timestamp))
                {
                    if (DateTime.TryParse(notice.Timestamp, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var parsed))
                        eventTimeUtc = parsed;
                }
                else if (!string.IsNullOrEmpty(notice.Weekday) && !string.IsNullOrEmpty(notice.Time))
                {
                    if (Enum.TryParse<DayOfWeek>(notice.Weekday, true, out var targetDay) && TimeSpan.TryParse(notice.Time, out var timeOfDay))
                    {
                        var nextDate = nowMst.Date.AddDays((7 + targetDay - nowMst.DayOfWeek) % 7);
                        if (nextDate == nowMst.Date && timeOfDay <= nowMst.TimeOfDay)
                            nextDate = nextDate.AddDays(7);

                        var localEventTime = nextDate.Add(timeOfDay);
                        eventTimeUtc = TimeZoneInfo.ConvertTimeToUtc(localEventTime, _mstZone);
                    }
                }

                if (eventTimeUtc == null || notice.Sent) continue;

                var diff = eventTimeUtc.Value - nowUtc;

                if (diff > TimeSpan.Zero)
                {
                    if (IsWithin(diff, TimeSpan.FromHours(24)) && !notice.Sent24h)
                    {
                        await channel.SendMessageAsync($"📅 24h until: {notice.Message}");
                        notice.Sent24h = true;
                        updated = true;
                    }
                    else if (IsWithin(diff, TimeSpan.FromHours(1)) && !notice.Sent1h)
                    {
                        await channel.SendMessageAsync($"⏰ 1h until: {notice.Message}");
                        notice.Sent1h = true;
                        updated = true;
                    }
                    else if (IsWithin(diff, TimeSpan.FromMinutes(0)) && !notice.Sent)
                    {
                        await channel.SendMessageAsync($"🚀 Event starting now: {notice.Message}");
                        notice.Sent = true;
                        updated = true;
                    }
                }
            }

            if (updated)
            {
                string updatedJson = JsonConvert.SerializeObject(notices, Formatting.Indented);
                await File.WriteAllTextAsync(path, updatedJson);
            }
        }

        private bool IsWithin(TimeSpan diff, TimeSpan target)
        {
            if (target.TotalMinutes > 0)
                return diff.TotalMinutes >= target.TotalMinutes - 1 && diff.TotalMinutes <= target.TotalMinutes + 1;
            else
                return diff.TotalMinutes >= -5 && diff.TotalMinutes <= 5;
        }

        internal class Notice
        {
            public string Message { get; set; } = string.Empty;
            public string Timestamp { get; set; } = string.Empty;
            public string Weekday { get; set; } = string.Empty;
            public string Time { get; set; } = string.Empty;
            public bool Sent { get; set; }
            public bool Sent24h { get; set; }
            public bool Sent1h { get; set; }
        }

        internal sealed class TerritoryDueResponse
        {
            [JsonPropertyName("due")]
            public List<TerritoryDueReminder> Due { get; set; } = new();
        }

        internal sealed class TerritoryDueReminder
        {
            [JsonPropertyName("reminder_id")]
            public int ReminderId { get; set; }

            [JsonPropertyName("zone_number")]
            public int ZoneNumber { get; set; }

            [JsonPropertyName("system_name")]
            public string SystemName { get; set; } = "";

            [JsonPropertyName("territory_name")]
            public string? TerritoryName { get; set; }

            [JsonPropertyName("territory_type")]
            public string? TerritoryType { get; set; }

            [JsonPropertyName("starts_at")]
            public string StartsAt { get; set; } = "";

            [JsonPropertyName("local_time_label")]
            public string? LocalTimeLabel { get; set; }

            [JsonPropertyName("offset_minutes")]
            public int OffsetMinutes { get; set; }

            [JsonPropertyName("note")]
            public string? Note { get; set; }
        }

        internal sealed class ZeroNodeAlertResponse
        {
            [JsonPropertyName("alerts")]
            public List<ZeroNodeAlert> Alerts { get; set; } = new();
        }

        internal sealed class ZeroNodeAlert
        {
            [JsonPropertyName("alert_id")]
            public int AlertId { get; set; }

            [JsonPropertyName("player_id")]
            public string? PlayerId { get; set; }

            [JsonPropertyName("player_name")]
            public string? PlayerName { get; set; }

            [JsonPropertyName("system_id")]
            public string? SystemId { get; set; }

            [JsonPropertyName("system_name")]
            public string? SystemName { get; set; }

            [JsonPropertyName("territory_name")]
            public string? TerritoryName { get; set; }

            [JsonPropertyName("coords_x")]
            public double? CoordsX { get; set; }

            [JsonPropertyName("coords_y")]
            public double? CoordsY { get; set; }

            [JsonPropertyName("node_amount")]
            public double NodeAmount { get; set; }

            [JsonPropertyName("last_seen_at")]
            public string? LastSeenAt { get; set; }

            [JsonPropertyName("last_announced_at")]
            public string? LastAnnouncedAt { get; set; }
        }
    }
}
