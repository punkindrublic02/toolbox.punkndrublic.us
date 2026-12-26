using Discord;
using Discord.Interactions;
using Discord.WebSocket;
using SWATBot.Services;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace SWATBot.Modules
{
    public class STFCModule : InteractionModuleBase<SocketInteractionContext>
    {
        private readonly IMcpService _mcpService;
        private readonly OpenAiChatService _openAiChatService;
        private readonly AllianceKnowledgeService _allianceKnowledge;
        private readonly BotSettingsService _botSettings;
        private readonly TerritoryReminderBindingService _territoryBindings;
        private readonly BotConfig _config;
        private readonly ILogger<STFCModule> _logger;
        private readonly HttpClient _httpClient;

        private sealed record TournamentCategory(
            string Name,
            int Points,
            int Credits,
            int LegendaryCredits,
            int Rerolls,
            string Grade,
            string Notes);

        private sealed record TournamentTaskInfo(
            string Task,
            string Category,
            string Grade,
            string SpendType,
            string Prep);

        private const string AllianceTournamentPageUrl = "https://toolbox.punkndrublic.us/alliance-tournaments";
        private const string AllianceTournamentSourceUrl = "https://startrekfleetcommand.com/news/alliance-tournaments-updates/";

        private static readonly TournamentCategory[] AllianceTournamentCategories =
        [
            new("Legacy Standard", 5000, 275, 0, 0, "G2+", "Regular gameplay and saved resources. Best participation floor for mixed alliances."),
            new("Legacy Heroic", 10000, 4400, 0, 0, "G2+", "Existing heroic tasks return mostly unchanged, with some grade limits."),
            new("Seasonal Standard", 10000, 550, 220, 0, "Usually G3+", "Gameplay tasks tied to newer systems such as Ascension and Academy."),
            new("Seasonal Advanced", 15000, 550, 550, 1, "Usually G3+", "Higher engagement with newer loops. Save resources or coordinate first."),
            new("Seasonal Elite", 20000, 3300, 1100, 2, "Usually G3+", "Longer accumulation tasks. Some may not be completable from zero in one tournament."),
            new("Premium", 20000, 4400, 4400, 3, "Segmented", "Purchase-oriented tasks remain. Re-roll these when avoiding spend."),
        ];

        private static readonly TournamentTaskInfo[] AllianceTournamentTasks =
        [
            new("Acquire 6,600 Maverick Credits", "Seasonal Standard", "G5, G6, G7", "No purchase", "Save Maverick credit income before tournament."),
            new("Defeat 3 Uncommon Conqueror Borg Solo Armadas", "Seasonal Advanced", "G5, G6, G7", "No purchase, prep needed", "Save directives and confirm solo armada crews."),
            new("Defeat 1 Uncommon Conqueror Borg Solo Armada", "Seasonal Standard", "G5, G6, G7", "No purchase", "Keep at least one run ready."),
            new("Acquire 150 Borg Sphere Parts", "Seasonal Advanced", "G5, G6, G7", "No purchase, prep needed", "Save Sphere part claims."),
            new("Earn 800 points by defeating Conqueror Borg Suppressor Hostiles", "Seasonal Elite", "G5, G6, G7", "No purchase, prep needed", "Time-heavy hostile grind; use higher-level targets when safe."),
            new("Defeat 400 points worth of Academy Training Drones", "Seasonal Standard", "G6, G7", "No purchase", "Use hostile scoring to estimate kill count."),
            new("Acquire 150 Academy Engineering Credits", "Seasonal Standard", "G6, G7", "No purchase", "Hold credit claims if possible."),
            new("Acquire 1,800 Academy Engineering Credits", "Seasonal Standard", "G6, G7", "No purchase", "Save a larger credit bundle before accepting."),
            new("Acquire 200 Class Honors", "Seasonal Advanced", "G6, G7", "No purchase, prep needed", "Save Class Honors claims."),
            new("Defeat 400 points worth of Venari Ral Hostiles", "Seasonal Standard", "G6, G7", "No purchase", "Use hostile scoring to estimate kill count."),
            new("Defeat 20 Duo Wave Defense Waves", "Seasonal Advanced", "G6, G7", "No purchase, prep needed", "Coordinate partner timing before tournament."),
            new("Acquire 200 Athena Ship Parts", "Seasonal Elite", "G6, G7", "No purchase, prep needed", "May need saved progress from multiple days."),
            new("Spend 15,000 Consulate Quantum Cores", "Seasonal Elite", "G6, G7", "No purchase, prep needed", "In-game spend. Save cores and spend only after task appears."),
            new("Spend 21,000 Consulate Quantum Cores", "Seasonal Elite", "G6, G7", "No purchase, prep needed", "In-game spend. Save cores and spend only after task appears."),
            new("Defeat 400 points worth of Federation Elite Assassins", "Seasonal Standard", "G3, G4", "No purchase", "Use hostile scoring to estimate kill count."),
            new("Defeat 400 points worth of Klingon Elite Assassins", "Seasonal Standard", "G3, G4", "No purchase", "Use hostile scoring to estimate kill count."),
            new("Defeat 400 points worth of Romulan Elite Assassins", "Seasonal Standard", "G3, G4", "No purchase", "Use hostile scoring to estimate kill count."),
            new("Acquire 225 Ascension Particles", "Seasonal Advanced", "G3, G4", "No purchase, prep needed", "Save Ascension particle claims."),
            new("Acquire 240 Ascension Particles", "Seasonal Advanced", "G3, G4", "No purchase, prep needed", "Save Ascension particle claims."),
            new("Acquire 330 Ascension Particles", "Seasonal Advanced", "G3, G4", "No purchase, prep needed", "Save Ascension particle claims."),
            new("Acquire 675 Ascension Particles", "Seasonal Elite", "G3, G4", "No purchase, prep needed", "Longer saved-resource task."),
            new("Acquire 720 Ascension Particles", "Seasonal Elite", "G3, G4", "No purchase, prep needed", "Longer saved-resource task."),
            new("Acquire 990 Ascension Particles", "Seasonal Elite", "G3, G4", "No purchase, prep needed", "Longer saved-resource task."),
            new("Acquire 2,250 Exotic Spirits Shipments", "Premium", "G5, G6, G7", "Premium", "Purchase-oriented. Re-roll if avoiding spend."),
            new("Acquire 6,250 Class Honors", "Premium", "G6, G7", "Premium", "Purchase-oriented. Re-roll if avoiding spend."),
            new("Acquire 6,000 Ascension Particles", "Premium", "G3, G4", "Premium", "Purchase-oriented. Re-roll if avoiding spend."),
        ];

        // SINGLE CONSTRUCTOR: No primary constructor at the top, no duplicates here.
        public STFCModule(
            IMcpService mcpService,
            OpenAiChatService openAiChatService,
            AllianceKnowledgeService allianceKnowledge,
            BotSettingsService botSettings,
            TerritoryReminderBindingService territoryBindings,
            BotConfig config,
            ILogger<STFCModule> logger,
            HttpClient httpClient)
        {
            _mcpService = mcpService;
            _openAiChatService = openAiChatService;
            _allianceKnowledge = allianceKnowledge;
            _botSettings = botSettings;
            _territoryBindings = territoryBindings;
            _config = config;
            _logger = logger;
            _httpClient = httpClient;
        }

        [SlashCommand("battle", "Get deep STFC combat analysis by battle number from /player-battles.")]
        public async Task HandleBattleCommand(
            [Summary("battle_number", "Pick a recent battle. Use /player-battles for player-specific history.")]
            int id)
        {
            await DeferAsync();

            try
            {
                // This calls your 1,000-line Python logic via the MCP domain
                var analysis = await _mcpService.CallAnalyzeTool(id);

                var embed = new EmbedBuilder()
                    .WithTitle($"Combat Report: {id}")
                    .WithDescription(analysis.Length > 2000 ? analysis.Substring(0, 1997) + "..." : analysis)
                    .WithColor(Color.Blue)
                    .Build();

                await FollowupAsync(embed: embed);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP Battle analysis failed.");
                await FollowupAsync($"Error fetching data from MCP: {ex.Message}");
            }
        }

        [SlashCommand("recent-battles", "List the newest parsed STFC battles.")]
        public async Task HandleRecentBattlesCommand(
            [Summary("limit", "How many battles to list, from 1 to 10.")] int limit = 5)
        {
            await DeferAsync();

            try
            {
                var result = await _mcpService.CallToolAsync("recent_battles", new { limit = Math.Clamp(limit, 1, 10) });
                await FollowupAsync(embed: BuildTextEmbed("Recent Battles", result, Color.Teal));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP recent battles failed.");
                await FollowupAsync($"Error fetching recent battles from MCP: {ex.Message}");
            }
        }

        [SlashCommand("player-battles", "List recent STFC battles for a player name or player id.")]
        public async Task HandlePlayerBattlesCommand(
            [Summary("player", "Player name or player id to search for.")] string player,
            [Summary("limit", "How many battles to list, from 1 to 10.")] int limit = 5)
        {
            await DeferAsync();

            try
            {
                var clampedLimit = Math.Clamp(limit, 1, 10);
                var result = await _mcpService.CallToolAsync("player_battles", new { player, limit = clampedLimit });

                var embed = new EmbedBuilder()
                    .WithTitle($"Recent Battles: {player}")
                    .WithDescription(TrimForDiscord(result))
                    .WithColor(Color.Teal)
                    .Build();

                await FollowupAsync(embed: embed);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP player battle list failed.");
                await FollowupAsync($"Error fetching player battles from MCP: {ex.Message}");
            }
        }

        [SlashCommand("player-battle", "Analyze the latest STFC battle for a player name or player id.")]
        public async Task HandlePlayerBattleCommand(
            [Summary("player", "Player name or player id to search for.")] string player)
        {
            await SendLatestPlayerBattleAsync(player, "Latest Battle");
        }

        [SlashCommand("my-battle", "Analyze the latest visible battle for a player name.")]
        public async Task HandleMyBattleCommand(
            [Summary("player", "Player name.")] string player)
        {
            await SendLatestPlayerBattleAsync(player, "My Latest Battle");
        }

        private async Task SendLatestPlayerBattleAsync(string player, string titlePrefix)
        {
            await DeferAsync();

            try
            {
                var analysis = await _mcpService.CallToolAsync("player_latest_battle", new { player });

                var embed = new EmbedBuilder()
                    .WithTitle($"{titlePrefix}: {player}")
                    .WithDescription(TrimForDiscord(analysis))
                    .WithColor(Color.Blue)
                    .Build();

                await FollowupAsync(embed: embed);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP latest player battle analysis failed.");
                await FollowupAsync($"Error fetching latest player battle from MCP: {ex.Message}");
            }
        }

        [SlashCommand("battle-facts", "Get the compact MCP fact packet for one visible battle number.")]
        public async Task HandleBattleFactsCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId)
        {
            await RunMcpEmbedAsync("battle_facts", new { event_id = eventId }, $"Battle Facts: {eventId}", Color.DarkBlue);
        }

        [SlashCommand("battle-ships", "Show per-ship damage, mitigation, repair, crit, and HP stats.")]
        public async Task HandleBattleShipsCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId)
        {
            await RunMcpEmbedAsync("ship_battle_summary", new { event_id = eventId }, $"Ship Summary: {eventId}", Color.Green);
        }

        [SlashCommand("battle-repairs", "Show hull repair totals or individual repair events for a battle.")]
        public async Task HandleBattleRepairsCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId,
            [Summary("details", "True shows individual repair events instead of totals.")] bool details = false)
        {
            var tool = details ? "hull_repair_events" : "hull_repair_summary";
            var args = details
                ? new { event_id = eventId, limit = 100 }
                : new { event_id = eventId, limit = 10 };

            await RunMcpEmbedAsync(tool, args, details ? $"Repair Events: {eventId}" : $"Repair Summary: {eventId}", Color.Orange);
        }

        [SlashCommand("battle-officers", "Show which officers triggered during a battle and how often.")]
        public async Task HandleBattleOfficersCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId)
        {
            await RunMcpEmbedAsync("officer_trigger_summary", new { event_id = eventId }, $"Officer Triggers: {eventId}", Color.Purple);
        }

        [SlashCommand("battle-mitigation", "Show attack-level mitigation rows for a battle.")]
        public async Task HandleBattleMitigationCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId,
            [Summary("limit", "How many attack rows to show, from 1 to 50.")] int limit = 20)
        {
            await RunMcpEmbedAsync(
                "attack_mitigation",
                new { event_id = eventId, limit = Math.Clamp(limit, 1, 50) },
                $"Mitigation: {eventId}",
                Color.LightGrey);
        }

        [SlashCommand("stfc-expect", "Get source-backed expectations and recommended crews for an encounter type.")]
        public async Task HandleStfcExpectCommand(
            [Summary("encounter", "Examples: vger silent, outposts, pve, pvp, armada, mining.")] string encounter,
            [Summary("applies_to", "Optional target or ship context, like silent, hurak, gorn, or outposts.")] string appliesTo = "")
        {
            var context = PickExpectationContext($"{encounter} {appliesTo}");
            var args = BuildExpectationArgs(context);

            await RunMcpEmbedAsync("expectation_profile", args, $"STFC Expectations: {context.Display}", Color.Gold);
        }

        [SlashCommand("stfc-stat", "Look up known STFC mechanics sources for a stat.")]
        public async Task HandleStfcStatCommand(
            [Summary("stat", "Example: critical_mitigation.")] string stat)
        {
            await RunMcpEmbedAsync("stat_sources", new { stat_name = stat }, $"Stat Sources: {stat}", Color.Gold);
        }

        [SlashCommand("daily-claim-on", "Enable the daily claim reminder in this Discord channel.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleDailyClaimOnCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("Run this command inside the Discord server/channel that should receive daily claim reminders.", ephemeral: true);
                return;
            }

            _botSettings.SaveDailyClaimReminderBinding(Context.Guild.Id, Context.Channel.Id, Context.User.Id);
            await RespondAsync($"Daily claim reminders are enabled for <#{Context.Channel.Id}> in this server.", ephemeral: true);
        }

        [SlashCommand("daily-claim-off", "Disable the daily claim reminder for this Discord server.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleDailyClaimOffCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("Daily claim reminders only work inside a Discord server.", ephemeral: true);
                return;
            }

            _botSettings.DisableDailyClaimReminderBinding(Context.Guild.Id);
            await RespondAsync("Daily claim reminders are disabled for this server.", ephemeral: true);
        }

        [SlashCommand("daily-claim-status", "Show whether daily claim reminders are enabled for this server.")]
        public async Task HandleDailyClaimStatusCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("Daily claim reminders only work inside a Discord server.", ephemeral: true);
                return;
            }

            var binding = _botSettings.GetDailyClaimReminderBinding(Context.Guild.Id);
            if (binding == null || !binding.Enabled)
            {
                await RespondAsync("Daily claim reminders are off for this server. A server admin can run `/daily-claim-on` in the channel that should receive them.", ephemeral: true);
                return;
            }

            await RespondAsync($"Daily claim reminders are on for <#{binding.ChannelId}>.", ephemeral: true);
        }

        [SlashCommand("tc-bind", "Bind this channel to your STFC Toolbox website token for TC reminders.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleTcBindCommand(
            [Summary("api_token", "Your STFC Toolbox website/API token. This is stored privately by the bot.")]
            string apiToken,
            [Summary("api_base_url", "Optional. Default is the configured local-sync URL.")]
            string apiBaseUrl = "")
        {
            if (Context.Guild == null)
            {
                await RespondAsync("Run this command inside the Discord server/channel that should receive TC reminders.", ephemeral: true);
                return;
            }

            try
            {
                _territoryBindings.SaveBinding(
                    Context.Guild.Id,
                    Context.Channel.Id,
                    Context.User.Id,
                    apiToken,
                    string.IsNullOrWhiteSpace(apiBaseUrl) ? null : apiBaseUrl);

                await RespondAsync(
                    $"TC reminders are bound to <#{Context.Channel.Id}> for this server. Save reminders on the website with the same token and SwatBot will post them here.",
                    ephemeral: true);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "TC bind failed.");
                await RespondAsync($"Could not bind TC reminders: {ex.Message}", ephemeral: true);
            }
        }

        [SlashCommand("tc-bind-code", "Bind this channel with a one-time website code instead of exposing a token.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleTcBindCodeCommand(
            [Summary("code", "The 6 digit one-time code generated on the Territory Refresh page.")]
            string code)
        {
            if (Context.Guild == null)
            {
                await RespondAsync("Run this command inside the Discord server/channel that should receive TC reminders.", ephemeral: true);
                return;
            }

            var apiBaseUrl = FirstNonEmpty(_config.StfcApiBaseUrl, _config.LocalSyncBaseUrl) ?? "http://127.0.0.1:8787";
            apiBaseUrl = apiBaseUrl.TrimEnd('/');

            try
            {
                var response = await _httpClient.PostAsJsonAsync(
                    $"{apiBaseUrl}/discord/bind-codes/claim",
                    new
                    {
                        code = code.Trim(),
                        guild_id = Context.Guild.Id.ToString(),
                        channel_id = Context.Channel.Id.ToString(),
                        user_id = Context.User.Id.ToString()
                    });

                var json = await response.Content.ReadFromJsonAsync<JsonNode>();
                if (!response.IsSuccessStatusCode)
                {
                    var error = json?["error"]?.GetValue<string>() ?? $"HTTP {(int)response.StatusCode}";
                    await RespondAsync($"Could not bind TC reminders: {error}", ephemeral: true);
                    return;
                }

                var apiKey = json?["api_key"]?.GetValue<string>();
                var claimedApiBaseUrl = json?["api_base_url"]?.GetValue<string>() ?? apiBaseUrl;
                if (string.IsNullOrWhiteSpace(apiKey))
                {
                    await RespondAsync("The bind code was accepted, but no API token was returned.", ephemeral: true);
                    return;
                }

                _territoryBindings.SaveBinding(
                    Context.Guild.Id,
                    Context.Channel.Id,
                    Context.User.Id,
                    apiKey,
                    claimedApiBaseUrl);

                await RespondAsync(
                    $"TC reminders are bound to <#{Context.Channel.Id}> for this server. The code is now used up.",
                    ephemeral: true);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "TC bind code failed.");
                await RespondAsync($"Could not bind TC reminders: {ex.Message}", ephemeral: true);
            }
        }

        [SlashCommand("tc-status", "Show whether this Discord server has TC reminders bound.")]
        public async Task HandleTcStatusCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("TC bindings only work inside a Discord server.", ephemeral: true);
                return;
            }

            var binding = _territoryBindings.GetBinding(Context.Guild.Id);
            if (binding == null || !binding.Enabled)
            {
                await RespondAsync("No TC reminder binding is active for this server. A server admin can run `/tc-bind-code` or `/tc-bind` in the target channel.", ephemeral: true);
                return;
            }

            await RespondAsync(
                $"TC reminders are active for <#{binding.ChannelId}> using `{binding.StfcApiBaseUrl}`. Token stored: yes.",
                ephemeral: true);
        }

        [SlashCommand("tc-test", "Send a test TC reminder to the bound Discord channel.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleTcTestCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("TC bindings only work inside a Discord server.", ephemeral: true);
                return;
            }

            var binding = _territoryBindings.GetBinding(Context.Guild.Id);
            if (binding == null || !binding.Enabled)
            {
                await RespondAsync("No TC reminder binding is active for this server. Run `/tc-bind-code` first.", ephemeral: true);
                return;
            }

            if (Context.Client.GetChannel(binding.ChannelId) is not ISocketMessageChannel channel)
            {
                await RespondAsync($"SwatBot cannot see the bound channel `{binding.ChannelId}`. Re-run `/tc-bind-code` in the target channel.", ephemeral: true);
                return;
            }

            try
            {
                await channel.SendMessageAsync($"TC reminder test: SwatBot can post to <#{binding.ChannelId}> for this server.");
                await RespondAsync($"Sent a test TC reminder to <#{binding.ChannelId}>.", ephemeral: true);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "TC test failed for guild {GuildId} channel {ChannelId}.", binding.GuildId, binding.ChannelId);
                await RespondAsync(
                    $"SwatBot can see `<#{binding.ChannelId}>`, but Discord refused the send. Give the bot View Channel and Send Messages there, or re-run `/tc-bind-code` in a channel it can post to.",
                    ephemeral: true);
            }
        }

        [SlashCommand("tc-unbind", "Disable TC reminder delivery for this Discord server.")]
        [DefaultMemberPermissions(GuildPermission.ManageGuild)]
        [RequireUserPermission(GuildPermission.ManageGuild)]
        public async Task HandleTcUnbindCommand()
        {
            if (Context.Guild == null)
            {
                await RespondAsync("TC bindings only work inside a Discord server.", ephemeral: true);
                return;
            }

            _territoryBindings.DisableBinding(Context.Guild.Id);
            await RespondAsync("TC reminder delivery is disabled for this server.", ephemeral: true);
        }

        [SlashCommand("stfc-crews", "Show MCP crews plus alliance-saved setups for a target.")]
        public async Task HandleStfcCrewsCommand(
            [Summary("target", "Examples: vger silent, hurak, gorn, outposts, academy drone.")] string target,
            [Summary("include_alliance", "Include alliance-saved setups after MCP recommendations.")] bool includeAlliance = true)
        {
            await DeferAsync();

            try
            {
                var context = PickExpectationContext(target);
                var mechanics = await _mcpService.CallToolAsync("expectation_profile", BuildExpectationArgs(context));
                var response = BuildCrewRecommendationAnswer(context.Display, mechanics);

                if (includeAlliance)
                {
                    var setups = _allianceKnowledge.GetSetups(context.AppliesTo ?? context.EncounterType, 10);
                    response += "\n\n" + AllianceKnowledgeService.FormatSetups(context.AppliesTo ?? context.EncounterType, setups);
                }

                await FollowupAsync(embed: BuildTextEmbed($"Crews: {context.Display}", response, Color.Gold));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "STFC crews command failed.");
                await FollowupAsync($"Error fetching crew recommendations: {ex.Message}");
            }
        }

        [SlashCommand("stfc-save-setup", "Save an alliance-proven crew setup for a target.")]
        public async Task HandleSaveSetupCommand(
            [Summary("target", "Example: vger silent, outposts, armada.")] string target,
            [Summary("name", "Short name, like Revenant Silent or Lorca Outpost.")] string name,
            [Summary("crew", "Crew string, like Trip / Annorax / Ensign Suder.")] string crew,
            [Summary("notes", "Optional notes: boosts, below deck, ship, limits.")] string notes = "")
        {
            await DeferAsync();

            try
            {
                var key = AllianceKnowledgeService.NormalizeTarget(target);
                _allianceKnowledge.SaveSetup(key, name, crew, notes, Context.User.Username);
                await FollowupAsync(embed: BuildTextEmbed("Setup Saved", $"Saved `{name}` for `{key}`.\nCrew: {crew}", Color.Green));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Save setup failed.");
                await FollowupAsync($"Error saving setup: {ex.Message}");
            }
        }

        [SlashCommand("stfc-setups", "List alliance-saved setups for a target.")]
        public async Task HandleSetupsCommand(
            [Summary("target", "Example: vger silent, outposts, armada.")] string target,
            [Summary("limit", "How many setups to show, from 1 to 25.")] int limit = 10)
        {
            await DeferAsync();

            try
            {
                var key = AllianceKnowledgeService.NormalizeTarget(target);
                var setups = _allianceKnowledge.GetSetups(key, Math.Clamp(limit, 1, 25));
                await FollowupAsync(embed: BuildTextEmbed($"Alliance Setups: {key}", AllianceKnowledgeService.FormatSetups(key, setups), Color.Teal));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "List setups failed.");
                await FollowupAsync($"Error listing setups: {ex.Message}");
            }
        }

        [SlashCommand("stfc-profile-set", "Save a lightweight alliance member STFC profile.")]
        public async Task HandleProfileSetCommand(
            [Summary("player", "Player name.")] string player,
            [Summary("ops", "Ops level, if known.")] string ops = "",
            [Summary("ships", "Ships/unlocks, like Revenant, Pilum, Cube.")] string ships = "",
            [Summary("officers", "Officer unlock notes, like no Annorax, has Janeway.")] string officers = "",
            [Summary("notes", "Other useful alliance notes.")] string notes = "")
        {
            await DeferAsync(ephemeral: true);

            try
            {
                _allianceKnowledge.SaveProfile(player, ops, ships, officers, notes, Context.User.Username);
                await FollowupAsync($"Saved profile for `{player}`.", ephemeral: true);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Save profile failed.");
                await FollowupAsync($"Error saving profile: {ex.Message}", ephemeral: true);
            }
        }

        [SlashCommand("stfc-profile", "Show an alliance member STFC profile.")]
        public async Task HandleProfileCommand(
            [Summary("player", "Player name.")] string player)
        {
            await DeferAsync(ephemeral: true);

            try
            {
                var profile = _allianceKnowledge.GetProfile(player);
                var text = profile is null
                    ? $"No profile saved for `{player}` yet. Use `/stfc-profile-set` to add one."
                    : AllianceKnowledgeService.FormatProfile(profile);
                await FollowupAsync(embed: BuildTextEmbed($"Profile: {player}", text, Color.DarkTeal), ephemeral: true);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Get profile failed.");
                await FollowupAsync($"Error reading profile: {ex.Message}", ephemeral: true);
            }
        }

        [SlashCommand("stfc-diagnose", "Diagnose a battle against a target using battle facts and mechanics expectations.")]
        public async Task HandleDiagnoseCommand(
            [Summary("battle_number", "Pick a recent battle.")]
            int eventId,
            [Summary("target", "Example: vger silent, outposts, academy drone.")] string target,
            [Summary("player", "Optional player profile name for unlock/ship notes.")] string player = "")
        {
            await DeferAsync();

            try
            {
                var context = PickExpectationContext(target);
                var mechanics = await _mcpService.CallToolAsync("expectation_profile", BuildExpectationArgs(context));
                var battleFacts = await _mcpService.CallToolAsync("battle_facts", new { event_id = eventId });
                var shipSummary = await _mcpService.CallToolAsync("ship_battle_summary", new { event_id = eventId });
                var repairs = await _mcpService.CallToolAsync("hull_repair_summary", new { event_id = eventId, limit = 10 });

                var profileText = "";
                if (!string.IsNullOrWhiteSpace(player))
                {
                    var profile = _allianceKnowledge.GetProfile(player);
                    if (profile is not null)
                        profileText = AllianceKnowledgeService.FormatProfile(profile);
                }

                var facts = new StringBuilder();
                facts.AppendLine("Mechanics expectations:");
                facts.AppendLine(mechanics);
                facts.AppendLine();
                facts.AppendLine("Battle facts:");
                facts.AppendLine(battleFacts);
                facts.AppendLine();
                facts.AppendLine("Ship summary:");
                facts.AppendLine(shipSummary);
                facts.AppendLine();
                facts.AppendLine("Repair summary:");
                facts.AppendLine(repairs);
                if (!string.IsNullOrWhiteSpace(profileText))
                {
                    facts.AppendLine();
                    facts.AppendLine("Player profile:");
                    facts.AppendLine(profileText);
                }

                var question = $"Diagnose battle {eventId} for {context.Display}. Give likely problems, useful checks, and next setup suggestions.";
                var answer = await BuildGroundedAnswerAsync(
                    question,
                    TrimForDiscord(facts.ToString()),
                    BuildLocalDiagnosis(context.Display, battleFacts, shipSummary, repairs, mechanics));

                await FollowupAsync(embed: BuildTextEmbed($"Diagnosis: {eventId} vs {context.Display}", answer, Color.Orange));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "STFC diagnose command failed.");
                await FollowupAsync($"Error diagnosing battle: {ex.Message}");
            }
        }

        [SlashCommand("stfc-ask", "Ask a plain-English STFC question using MCP battle/mechanics data.")]
        public async Task HandleStfcAskCommand(
            [Summary("question", "Ask about a player, battle, repairs, mitigation, officers, crews, or stats.")] string question,
            [Summary("player", "Optional player name, like ExamplePlayer.")] string player = "",
            [Summary("battle_number", "Optional battle picker. Type a player first for player-specific suggestions.")]
            int eventId = 0)
        {
            await DeferAsync();

            try
            {
                var q = question.ToLowerInvariant();
                var inferredEventId = eventId > 0 ? eventId : ExtractEventId(question);
                string title;
                string result;

                if (LooksLikeMechanicsExpectationQuestion(q) && !LooksLikeObservedDataQuestion(q))
                {
                    var context = PickExpectationContext(q);
                    title = $"STFC Ask: {context.Display}";
                    result = await _mcpService.CallToolAsync("expectation_profile", BuildExpectationArgs(context));
                }
                else if (LooksLikeCrewComparisonQuestion(q))
                {
                    title = "STFC Ask: Observed Crew Performance";
                    result = await _mcpService.CallToolAsync("observed_crew_performance", BuildObservedCrewArgs(question));
                    result = McpFactCompactor.Compact("observed_crew_performance", result);
                }
                else if (LooksLikeOfficerImpactQuestion(q))
                {
                    title = "STFC Ask: Officer Observed Impact";
                    result = await _mcpService.CallToolAsync("officer_observed_impact", BuildOfficerImpactArgs(question));
                    result = McpFactCompactor.Compact("officer_observed_impact", result);
                }
                else if (LooksLikeBuildDifferenceQuestion(q))
                {
                    title = inferredEventId > 0
                        ? $"STFC Ask: Build Differences #{inferredEventId}"
                        : "STFC Ask: Build Differences";
                    result = await _mcpService.CallToolAsync("build_differences", BuildBuildDifferenceArgs(question, inferredEventId, player));
                    result = McpFactCompactor.Compact("build_differences", result);
                }
                else if (inferredEventId > 0)
                {
                    var tool = PickBattleTool(q);
                    var args = tool == "attack_mitigation"
                        ? new { event_id = inferredEventId, limit = 25 }
                        : (object)new { event_id = inferredEventId };

                    title = $"STFC Ask: Battle #{inferredEventId}";
                    result = await _mcpService.CallToolAsync(tool, args);
                    result = McpFactCompactor.Compact(tool, result);
                }
                else if (!string.IsNullOrWhiteSpace(player))
                {
                    var wantsList = q.Contains("list") || q.Contains("recent") || q.Contains("last ") || q.Contains("history");
                    if (wantsList)
                    {
                        title = $"STFC Ask: {player}";
                        result = await _mcpService.CallToolAsync("player_battles", new { player, limit = 5 });
                    }
                    else
                    {
                        var latestEventId = await GetLatestBattleNumberForPlayerAsync(player);
                        if (latestEventId > 0)
                        {
                            var tool = PickBattleTool(q);
                            var args = tool == "attack_mitigation"
                                ? new { event_id = latestEventId, limit = 25 }
                                : (object)new { event_id = latestEventId };

                            title = $"STFC Ask: {player} battle #{latestEventId}";
                            result = await _mcpService.CallToolAsync(tool, args);
                            result = McpFactCompactor.Compact(tool, result);
                        }
                        else
                        {
                            title = $"STFC Ask: {player}";
                            result = await _mcpService.CallToolAsync("player_latest_battle", new { player });
                        }
                    }
                }
                else if (LooksLikeExpectationQuestion(q))
                {
                    var context = PickExpectationContext(q);
                    title = $"STFC Ask: {context.Display}";
                    result = await _mcpService.CallToolAsync("expectation_profile", BuildExpectationArgs(context));
                }
                else if (q.Contains("catalog") || q.Contains("what can") || q.Contains("tools"))
                {
                    title = "STFC Ask: MCP Tools";
                    result = await _mcpService.ListToolsAsync();
                }
                else
                {
                    title = "STFC Ask";
                    result = "Give me a player name and I can answer from MCP data.\n\nExamples:\n/stfc-ask question:why did I lose player:ExamplePlayer\n/player-battles player:ExamplePlayer limit:5\n/stfc-ask question:show repairs battle_number:3982\n/stfc-ask question:which officers triggered battle_number:3982";
                }

                var answer = await BuildGroundedAnswerAsync(
                    question,
                    result,
                    BuildAskAnswer(question, result));

                await FollowupAsync(embed: BuildTextEmbed(title, answer, Color.Blue));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP STFC ask failed.");
                await FollowupAsync($"Error answering through MCP: {ex.Message}");
            }
        }

        [SlashCommand("stfc-ai-help", "Show how to use SWATBOT STFC Discord commands.")]
        public async Task HandleStfcAiHelpCommand(
        [Summary("topic", "Optional: battles, ask, crews, reminders, profiles, examples.")] string topic = "")
        {
            await RespondAsync(embed: BuildTextEmbed("SWATBOT Help", BuildHelpText(topic), Color.DarkTeal), ephemeral: true);
        }

        [SlashCommand("swatbot-help", "Alias for /stfc-ai-help.")]
        public async Task HandleSwatbotHelpCommand(
        [Summary("topic", "Optional: battles, ask, crews, reminders, profiles, examples.")] string topic = "")
        {
            await RespondAsync(embed: BuildTextEmbed("SWATBOT Help", BuildHelpText(topic), Color.DarkTeal), ephemeral: true);
        }

        [SlashCommand("stfc-examples", "Show practical STFC command examples for beta testers.")]
        public async Task HandleStfcExamplesCommand()
        {
            await RespondAsync(embed: BuildTextEmbed("STFC Command Examples", BuildExamplesText(), Color.Gold), ephemeral: true);
        }

        [SlashCommand("alliance-tournaments", "Show Alliance Tournament prep, no-spend tasks, rewards, and hostile scoring.")]
        public async Task HandleAllianceTournamentsCommand(
            [Summary("grade", "Optional grade filter: All, G3, G4, G5, G6, or G7.")] string grade = "All",
            [Summary("free_only", "Hide premium/purchase-oriented tasks.")] bool freeOnly = true,
            [Summary("player_level", "Your ops/player level for hostile task scoring.")] int playerLevel = 70,
            [Summary("hostile_level", "Hostile level for point-per-kill math.")] int hostileLevel = 73)
        {
            var text = BuildAllianceTournamentText(grade, freeOnly, playerLevel, hostileLevel);
            await RespondAsync(embed: BuildTextEmbed("Alliance Tournament Planner", text, Color.Gold));
        }

        private static string TrimForDiscord(string text)
        {
            return text.Length > 3900 ? text.Substring(0, 3897) + "..." : text;
        }

        private static string? FirstNonEmpty(params string?[] values)
        {
            foreach (var value in values)
            {
                if (!string.IsNullOrWhiteSpace(value)) return value.Trim();
            }

            return null;
        }

        private static string BuildCrewRecommendationAnswer(string display, string mechanicsJson)
        {
            try
            {
                var root = JsonNode.Parse(mechanicsJson);
                var profiles = root?["profiles"]?.AsArray();
                var rules = root?["rules"]?.AsArray();
                var crews = root?["recommended_crews"]?.AsArray();

                var sb = new StringBuilder();
                sb.AppendLine($"MCP crew guidance for **{display}**");
                sb.AppendLine();

                if (profiles is { Count: > 0 })
                {
                    var profile = profiles[0];
                    var expectation = profile?["expectation_text"]?.GetValue<string>();
                    if (!string.IsNullOrWhiteSpace(expectation))
                    {
                        sb.AppendLine("Expectation:");
                        sb.AppendLine(expectation);
                        sb.AppendLine();
                    }

                    var keyStats = profile?["key_stats"]?.GetValue<string>();
                    if (!string.IsNullOrWhiteSpace(keyStats))
                        sb.AppendLine($"Key stats: {keyStats}");
                }

                if (crews is { Count: > 0 })
                {
                    sb.AppendLine();
                    sb.AppendLine("Recommended crews:");
                    foreach (var crew in crews.Take(6))
                    {
                        var captain = crew?["captain"]?.GetValue<string>() ?? "unknown";
                        var officer1 = crew?["officer_1"]?.GetValue<string>();
                        var officer2 = crew?["officer_2"]?.GetValue<string>();
                        var purpose = crew?["purpose"]?.GetValue<string>();
                        var belowDeck = crew?["below_deck"]?.GetValue<string>();

                        sb.Append("- ");
                        sb.Append(captain);
                        if (!string.IsNullOrWhiteSpace(officer1)) sb.Append($" / {officer1}");
                        if (!string.IsNullOrWhiteSpace(officer2)) sb.Append($" / {officer2}");
                        sb.AppendLine();
                        if (!string.IsNullOrWhiteSpace(purpose)) sb.AppendLine($"  Purpose: {purpose}");
                        if (!string.IsNullOrWhiteSpace(belowDeck)) sb.AppendLine($"  Below deck: {belowDeck}");
                    }
                }
                else
                {
                    sb.AppendLine("No MCP recommended crews are saved for this target yet.");
                }

                if (rules is { Count: > 0 })
                {
                    sb.AppendLine();
                    sb.AppendLine("Rules/checks:");
                    foreach (var rule in rules.Take(5))
                    {
                        var text = rule?["rule_text"]?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(text))
                            sb.AppendLine($"- {text}");
                    }
                }

                return sb.ToString();
            }
            catch
            {
                return mechanicsJson;
            }
        }

        private static string BuildLocalDiagnosis(string display, string battleFacts, string shipSummary, string repairs, string mechanics)
        {
            var sb = new StringBuilder();
            sb.AppendLine($"Local MCP diagnosis for **{display}**");
            sb.AppendLine();
            sb.AppendLine("What to check:");
            sb.AppendLine("- Compare the battle against the mechanics expectation for this target.");
            sb.AppendLine("- Check ship damage, mitigation, crits, and repair sustain before blaming only crew.");
            sb.AppendLine("- If the target is VGER Silent, pay special attention to Apex Shred, crit reduction, Apex Barrier, and HHP/SHP repair.");
            sb.AppendLine();
            sb.AppendLine("Mechanics:");
            sb.AppendLine(TrimForDiscord(mechanics));
            sb.AppendLine();
            sb.AppendLine("Battle facts:");
            sb.AppendLine(TrimForDiscord(battleFacts));
            sb.AppendLine();
            sb.AppendLine("Ship summary:");
            sb.AppendLine(TrimForDiscord(shipSummary));
            sb.AppendLine();
            sb.AppendLine("Repairs:");
            sb.AppendLine(TrimForDiscord(repairs));
            return sb.ToString();
        }

        private async Task RunMcpEmbedAsync(string tool, object arguments, string title, Color color)
        {
            await DeferAsync();

            try
            {
                var result = await _mcpService.CallToolAsync(tool, arguments);
                await FollowupAsync(embed: BuildTextEmbed(title, result, color));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "MCP tool {Tool} failed.", tool);
                await FollowupAsync($"MCP tool {tool} failed: {ex.Message}");
            }
        }

        private static Embed BuildTextEmbed(string title, string text, Color color)
        {
            return new EmbedBuilder()
                .WithTitle(title)
                .WithDescription(TrimForDiscord(text))
                .WithColor(color)
                .Build();
        }

        private static string BuildAllianceTournamentText(string grade, bool freeOnly, int playerLevel, int hostileLevel)
        {
            var normalizedGrade = NormalizeTournamentGrade(grade);
            var safePlayerLevel = Math.Clamp(playerLevel, 1, 99);
            var safeHostileLevel = Math.Clamp(hostileLevel, 1, 99);
            var pointsPerKill = AllianceTournamentHostilePoints(safePlayerLevel, safeHostileLevel);
            var kills400 = (int)Math.Ceiling(400d / pointsPerKill);
            var kills800 = (int)Math.Ceiling(800d / pointsPerKill);

            var filteredTasks = AllianceTournamentTasks
                .Where(task => normalizedGrade == "All" || task.Grade.Contains(normalizedGrade, StringComparison.OrdinalIgnoreCase))
                .Where(task => !freeOnly || !task.SpendType.Equals("Premium", StringComparison.OrdinalIgnoreCase))
                .ToList();

            var freeCount = filteredTasks.Count(task => !task.SpendType.Equals("Premium", StringComparison.OrdinalIgnoreCase));
            var premiumCount = filteredTasks.Count - freeCount;

            var sb = new StringBuilder();
            sb.AppendLine("No-spend rule: take Seasonal Standard first, keep Advanced/Elite only if the player already has the loop unlocked and saved resources, and re-roll Premium tasks.");
            sb.AppendLine("Return date: July 16, 2026. Stored re-roll cap: 60.");
            sb.AppendLine();
            sb.AppendLine($"Hostile scoring: L{safePlayerLevel} player vs L{safeHostileLevel} hostile = {pointsPerKill} points/kill.");
            sb.AppendLine($"400-point task: {kills400} kills. 800-point task: {kills800} kills.");
            sb.AppendLine();
            sb.AppendLine("Reward structure:");
            foreach (var category in AllianceTournamentCategories)
            {
                sb.AppendLine($"- {category.Name}: {category.Points:N0} points, {category.Credits:N0} credits, {category.LegendaryCredits:N0} legendary, {category.Rerolls} rerolls, {category.Grade}.");
            }

            sb.AppendLine();
            sb.AppendLine($"Tasks shown: grade={normalizedGrade}, free_only={freeOnly}, no-spend={freeCount}, premium={premiumCount}.");
            foreach (var task in filteredTasks.Take(12))
            {
                sb.AppendLine($"- [{task.Category}] {task.Task} ({task.Grade}) - {task.SpendType}. {task.Prep}");
            }

            if (filteredTasks.Count > 12)
                sb.AppendLine($"- Plus {filteredTasks.Count - 12} more. Use a grade filter or see the page for the full table.");

            sb.AppendLine();
            sb.AppendLine("Still useful heroic prep: Uncommon Ex-Borg Credits, Forbidden Tech Protomatter, Temporal Disruptors, Uncommon Skill Points, Galactic Recruit Tokens.");
            sb.AppendLine("G4-G5 limited heroic: Epic Borg Solo Directives and Epic Dominion Solo Directives.");
            sb.AppendLine();
            sb.AppendLine($"Planner: {AllianceTournamentPageUrl}");
            sb.AppendLine($"Official source: {AllianceTournamentSourceUrl}");

            return sb.ToString();
        }

        private static string NormalizeTournamentGrade(string grade)
        {
            var value = (grade ?? "").Trim().ToUpperInvariant();
            if (value is "G3" or "G4" or "G5" or "G6" or "G7")
                return value;

            return "All";
        }

        private static int AllianceTournamentHostilePoints(int playerLevel, int hostileLevel)
        {
            var diff = hostileLevel - playerLevel;
            return diff switch
            {
                >= 3 => 21,
                2 => 13,
                1 => 8,
                0 => 5,
                -1 => 3,
                -2 => 2,
                _ => 1,
            };
        }

        private static string BuildHelpText(string topic)
        {
            var key = (topic ?? "").Trim().ToLowerInvariant();

            if (key.Contains("battle"))
            {
                return """
                    Battle commands:
                    `/recent-battles limit:5` lists the newest parsed battles.
                    `/player-battles player:ExamplePlayer limit:5` lists recent battles for one player.
                    `/player-battle player:ExamplePlayer` analyzes that player's newest visible battle.
                    `/battle battle_number:18032` opens a deeper report for a battle number from the list.

                    Detail commands:
                    `/battle-facts battle_number:18032`
                    `/battle-ships battle_number:18032`
                    `/battle-repairs battle_number:18032 details:false`
                    `/battle-officers battle_number:18032`
                    `/battle-mitigation battle_number:18032 limit:20`
                    """;
            }

            if (key.Contains("ask") || key.Contains("question"))
            {
                return """
                    Ask commands:
                    `/stfc-ask question:why did I lose player:ExamplePlayer`
                    `/stfc-ask question:which officers triggered battle_number:18032`
                    `/stfc-ask question:show repairs battle_number:18032`
                    `/stfc-ask question:rank my observed Revenant crews`

                    `/stfc-ask` is the public MCP-backed question command. It uses the battle database and hides the raw MCP/admin tools from normal servers.
                    """;
            }

            if (key.Contains("crew") || key.Contains("setup"))
            {
                return """
                    Crew and setup commands:
                    `/stfc-crews target:vger silent`
                    `/stfc-crews target:outposts`
                    `/stfc-expect encounter:pve applies_to:vger silent`
                    `/stfc-setups target:outposts`
                    `/stfc-save-setup target:outposts name:Lorca outpost crew:Lorca / Five / Khan notes:max boosts`

                    Saved setups are alliance notes. Use them for proven crews, boost notes, below-deck reminders, and "this worked for me" setups.
                    """;
            }

            if (key.Contains("tournament") || key.Contains("alliance"))
            {
                return """
                    Alliance Tournament commands:
                    `/alliance-tournaments`
                    `/alliance-tournaments grade:G6 free_only:true player_level:70 hostile_level:73`

                    This is free/static guide data from the toolbox planner. It shows no-spend prep, premium tasks to re-roll, reward structure, and hostile kill estimates.
                    """;
            }

            if (key.Contains("profile"))
            {
                return """
                    Profile commands:
                    `/stfc-profile-set player:Name ops:72 ships:Revenant officers:has Janeway notes:needs outpost crew`
                    `/stfc-profile player:Name`

                    Profiles are lightweight alliance notes for unlocks, ships, officer gaps, and setup reminders.
                    """;
            }

            if (key.Contains("reminder") || key.Contains("tc") || key.Contains("daily"))
            {
                return """
                    Reminder commands:
                    `/daily-claim-on` enables the daily claim reminder in the current channel.
                    `/daily-claim-off` disables daily claim reminders for this server.
                    `/daily-claim-status` shows the current daily claim channel.

                    TC commands:
                    `/tc-bind-code code:123456` binds TC reminders from the website to the current channel.
                    `/tc-bind api_token:...` binds manually with a website token.
                    `/tc-status` shows the bound TC channel.
                    `/tc-test` sends a test reminder.
                    `/tc-unbind` turns TC reminders off for this server.

                    Setup commands require a server admin. Normal users can check status.
                    """;
            }

            if (key.Contains("example"))
                return BuildExamplesText();

            return """
                SWATBOT can answer STFC questions from battle logs, mechanics notes, observed crew performance, officer triggers, repairs, mitigation, and alliance-saved setups.

                Start here:
                `/stfc-examples`
                `/recent-battles limit:5`
                `/player-battles player:YourName limit:5`
                `/stfc-ask question:why did I win player:YourName`
                `/stfc-crews target:vger silent`
                `/alliance-tournaments grade:G6 free_only:true`

                Help topics:
                `/stfc-ai-help topic:battles`
                `/stfc-ai-help topic:ask`
                `/stfc-ai-help topic:crews`
                `/stfc-ai-help topic:tournaments`
                `/stfc-ai-help topic:reminders`
                `/stfc-ai-help topic:profiles`
                """;
        }

        private static string BuildExamplesText()
        {
            return """
                Good beta tests:
                `/player-battles player:ExamplePlayer limit:5`
                `/stfc-ask question:explain my latest battle player:ExamplePlayer`
                `/stfc-ask question:why did I lose player:ExamplePlayer`
                `/stfc-ask question:which officers triggered battle_number:18032`
                `/stfc-ask question:show repair summary battle_number:18032`
                `/stfc-ask question:compare build differences battle_number:18032`
                `/stfc-ask question:rank observed crews for SS Revenant against level 70 hostiles`
                `/stfc-crews target:outposts`
                `/stfc-crews target:vger silent`
                `/alliance-tournaments grade:G6 free_only:true player_level:70 hostile_level:73`
                `/stfc-save-setup target:outposts name:Tested Lorca crew crew:Lorca / Five / Khan notes:Ceritos + Defiant boosted`

                Useful feedback to report:
                command used, battle number/player, whether the answer was wrong, too vague, too long, or missing the next action.
                """;
        }

        private static string BuildAskAnswer(string question, string mcpResult)
        {
            var sb = new StringBuilder();
            sb.AppendLine($"Question: {question}");
            sb.AppendLine();
            sb.AppendLine("MCP-grounded response:");
            sb.AppendLine(mcpResult);
            return sb.ToString();
        }

        private async Task<string> BuildGroundedAnswerAsync(
            string question,
            string mcpResult,
            string fallback)
        {
            var localAnswer = await TryLocalGroundedAnswerAsync(question, mcpResult);
            if (!string.IsNullOrWhiteSpace(localAnswer))
                return localAnswer;

            if (!_openAiChatService.IsConfigured)
                return fallback;

            var answer = await _openAiChatService.SummarizeStfcAnswerAsync(question, mcpResult);

            if (answer.StartsWith("OpenAI summarizer failed", StringComparison.OrdinalIgnoreCase)
                || answer.StartsWith("OpenAI is not configured", StringComparison.OrdinalIgnoreCase))
            {
                return fallback;
            }

            return answer;
        }

        private async Task<string?> TryLocalGroundedAnswerAsync(string question, string mcpResult)
        {
            try
            {
                using var response = await _httpClient.PostAsJsonAsync(
                    _config.LocalAiChatUrl,
                    new
                    {
                        prompt = question,
                        facts = mcpResult.Length > 7000 ? mcpResult[..7000] : mcpResult,
                    });

                if (!response.IsSuccessStatusCode)
                    return null;

                var result = await response.Content.ReadFromJsonAsync<AskResponse>();
                return result?.Source?.Contains("local", StringComparison.OrdinalIgnoreCase) == true
                    && !string.IsNullOrWhiteSpace(result.Response)
                        ? result.Response
                        : null;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Local grounded STFC model is unavailable.");
                return null;
            }
        }

        private static int ExtractEventId(string question)
        {
            var match = Regex.Match(question, @"\b(?:event|battle)?\s*(\d{3,})\b", RegexOptions.IgnoreCase);
            return match.Success && int.TryParse(match.Groups[1].Value, out var id) ? id : 0;
        }

        private static string PickBattleTool(string question)
        {
            if (question.Contains("why")
                || question.Contains("win")
                || question.Contains("won")
                || question.Contains("lose")
                || question.Contains("lost")
                || question.Contains("trust")
                || question.Contains("quality"))
            {
                return "battle_evidence";
            }

            if (question.Contains("repair") || question.Contains("hull")) return "hull_repair_summary";
            if (question.Contains("officer")
                || question.Contains("trigger")
                || question.Contains("ability")
                || question.Contains("compile")
                || question.Contains("proc")
                || question.Contains("worked"))
            {
                return "officer_trigger_summary";
            }

            if (question.Contains("mitigation") || question.Contains("crit") || question.Contains("iso") || question.Contains("apex")) return "attack_mitigation";
            if (question.Contains("ship") || question.Contains("damage") || question.Contains("health")) return "ship_battle_summary";
            return "battle_facts";
        }

        private static bool LooksLikeCrewComparisonQuestion(string question)
        {
            return (question.Contains("crew") || question.Contains("captain"))
                && (question.Contains("rank")
                    || question.Contains("best")
                    || question.Contains("observed")
                    || question.Contains("performance")
                    || question.Contains("compare"));
        }

        private static bool LooksLikeOfficerImpactQuestion(string question)
        {
            return question.Contains("officer")
                && (question.Contains("impact")
                    || question.Contains("help")
                    || question.Contains("hurt")
                    || question.Contains("best")
                    || question.Contains("rank")
                    || question.Contains("observed"));
        }

        private static bool LooksLikeBuildDifferenceQuestion(string question)
        {
            return question.Contains("compare")
                || question.Contains("difference")
                || question.Contains("delta")
                || question.Contains("build")
                || question.Contains("snapshot")
                || question.Contains("similar");
        }

        private static Dictionary<string, object?> BuildObservedCrewArgs(string question)
        {
            var args = new Dictionary<string, object?>
            {
                ["ship"] = ExtractNamedValue(question, "ship") ?? ExtractKnownShip(question),
                ["opponent"] = ExtractNamedValue(question, "opponent") ?? ExtractNamedValue(question, "target") ?? ExtractNamedValue(question, "hostile"),
                ["captain"] = ExtractNamedValue(question, "captain"),
                ["bridge_contains"] = ExtractNamedValue(question, "bridge") ?? ExtractNamedValue(question, "officer"),
                ["battle_type"] = ExtractBattleType(question),
                ["min_sample"] = ExtractIntValue(question, "min_sample") ?? ExtractIntValue(question, "sample") ?? 1,
                ["limit"] = ExtractIntValue(question, "limit") ?? 10,
            };

            return RemoveNullValues(args);
        }

        private static Dictionary<string, object?> BuildOfficerImpactArgs(string question)
        {
            var role = question.Contains("captain")
                ? "captain"
                : question.Contains("below")
                    ? "below_deck"
                    : question.Contains("bridge")
                        ? "bridge"
                        : null;

            var args = new Dictionary<string, object?>
            {
                ["officer"] = ExtractNamedValue(question, "officer"),
                ["ship"] = ExtractNamedValue(question, "ship") ?? ExtractKnownShip(question),
                ["opponent"] = ExtractNamedValue(question, "opponent") ?? ExtractNamedValue(question, "target") ?? ExtractNamedValue(question, "hostile"),
                ["role"] = role,
                ["battle_type"] = ExtractBattleType(question),
                ["min_sample"] = ExtractIntValue(question, "min_sample") ?? ExtractIntValue(question, "sample") ?? 1,
                ["limit"] = ExtractIntValue(question, "limit") ?? 10,
            };

            return RemoveNullValues(args);
        }

        private static Dictionary<string, object?> BuildBuildDifferenceArgs(string question, int eventId, string player)
        {
            var args = new Dictionary<string, object?>
            {
                ["event_id"] = eventId > 0 ? eventId : null,
                ["player"] = string.IsNullOrWhiteSpace(player) ? ExtractNamedValue(question, "player") : player,
                ["ship"] = ExtractNamedValue(question, "ship") ?? ExtractKnownShip(question),
                ["opponent"] = ExtractNamedValue(question, "opponent") ?? ExtractNamedValue(question, "target") ?? ExtractNamedValue(question, "hostile"),
                ["comparison_key"] = ExtractNamedValue(question, "comparison_key"),
                ["min_sample"] = ExtractIntValue(question, "min_sample") ?? ExtractIntValue(question, "sample") ?? 2,
                ["limit"] = ExtractIntValue(question, "limit") ?? 10,
            };

            return RemoveNullValues(args);
        }

        private static Dictionary<string, object?> RemoveNullValues(Dictionary<string, object?> args)
        {
            return args
                .Where(pair => pair.Value is not null && !string.IsNullOrWhiteSpace(Convert.ToString(pair.Value)))
                .ToDictionary(pair => pair.Key, pair => pair.Value);
        }

        private static string? ExtractNamedValue(string question, string name)
        {
            var match = Regex.Match(question, $@"\b{name}\s*[:=]\s*(?<value>[A-Za-z0-9_. '\-]+)", RegexOptions.IgnoreCase);
            return match.Success ? match.Groups["value"].Value.Trim() : null;
        }

        private static int? ExtractIntValue(string question, string name)
        {
            var match = Regex.Match(question, $@"\b{name}\s*[:=]\s*(?<value>\d+)", RegexOptions.IgnoreCase);
            return match.Success && int.TryParse(match.Groups["value"].Value, out var value) ? value : null;
        }

        private static string? ExtractBattleType(string question)
        {
            if (question.Contains("pvp")) return "pvp";
            if (question.Contains("pve")) return "pve";
            if (question.Contains("armada")) return "armada";
            return null;
        }

        private static string? ExtractKnownShip(string question)
        {
            var knownShips = new[]
            {
                "Revenant",
                "Vengeance",
                "Enterprise-E",
                "Enterprise E",
                "Scimitar",
                "Borg Cube",
                "Velox",
                "Relativity",
            };

            return knownShips.FirstOrDefault(ship => question.Contains(ship, StringComparison.OrdinalIgnoreCase));
        }

        private async Task<int> GetLatestBattleNumberForPlayerAsync(string player)
        {
            var battles = await _mcpService.CallToolAsync("player_battles", new { player, limit = 1 });
            return ExtractBattleNumberFromMcpText(battles);
        }

        private static int ExtractBattleNumberFromMcpText(string text)
        {
            var match = Regex.Match(text, @"\bbattle\s*#(?<id>\d{3,})\b", RegexOptions.IgnoreCase);
            if (!match.Success)
                match = Regex.Match(text, @"\bBattle\s+event\s+(?<id>\d{3,})\b", RegexOptions.IgnoreCase);

            return match.Success && int.TryParse(match.Groups["id"].Value, out var id) ? id : 0;
        }

        private static bool LooksLikeExpectationQuestion(string question)
        {
            return question.Contains("crew")
                || question.Contains("expect")
                || question.Contains("should")
                || question.Contains("armada")
                || question.Contains("pve")
                || question.Contains("pvp")
                || question.Contains("mining")
                || question.Contains("wave")
                || LooksLikeMechanicsExpectationQuestion(question);
        }

        private static bool LooksLikeMechanicsExpectationQuestion(string question)
        {
            return question.Contains("vger")
                || question.Contains("v'ger")
                || question.Contains("silent")
                || question.Contains("hurak")
                || question.Contains("gorn")
                || question.Contains("orion")
                || question.Contains("fighter")
                || question.Contains("outpost")
                || question.Contains("retaliation")
                || question.Contains("academy drone");
        }

        private static bool LooksLikeObservedDataQuestion(string question)
        {
            return question.Contains("observed")
                || question.Contains("rank")
                || question.Contains("compare")
                || question.Contains("comparison")
                || question.Contains("performance")
                || question.Contains("impact")
                || question.Contains("difference")
                || question.Contains("better in my battles")
                || question.Contains("worked");
        }

        private static string PickEncounterType(string question)
        {
            if (question.Contains("armada")) return "armada";
            if (question.Contains("pvp")) return "pvp";
            if (question.Contains("mining")) return "mining";
            if (question.Contains("wave")) return "wave_defense";
            return "pve";
        }

        private static ExpectationContext PickExpectationContext(string question)
        {
            var q = question.ToLowerInvariant();

            if (q.Contains("outpost") || q.Contains("retaliation"))
                return new ExpectationContext("pvp", "outposts", "pvp outposts");

            if (q.Contains("silent"))
                return new ExpectationContext("pve", "vger_silent", "pve vger silent");
            if (q.Contains("hurak"))
                return new ExpectationContext("pve", "vger_hurak", "pve vger hurak");
            if (q.Contains("gorn"))
                return new ExpectationContext("pve", "vger_gorn", "pve vger gorn");
            if (q.Contains("orion"))
                return new ExpectationContext("pve", "vger_orion", "pve vger orion");
            if (q.Contains("fighter"))
                return new ExpectationContext("pve", "vger_fighters", "pve vger fighters");
            if (q.Contains("vger") || q.Contains("v'ger"))
                return new ExpectationContext("pve", null, "pve vger");

            if (q.Contains("academy drone"))
                return new ExpectationContext("pve", "academy_drone_hostiles", "pve academy drone");
            if (q.Contains("energy"))
                return new ExpectationContext("pve", "energy_weapon_hostiles", "pve energy hostiles");
            if (q.Contains("kinetic"))
                return new ExpectationContext("pve", "kinetic_weapon_hostiles", "pve kinetic hostiles");

            var encounter = PickEncounterType(q);
            return new ExpectationContext(encounter, null, encounter);
        }

        private static Dictionary<string, object?> BuildExpectationArgs(ExpectationContext context)
        {
            var args = new Dictionary<string, object?>
            {
                ["encounter_type"] = context.EncounterType,
                ["applies_to"] = context.AppliesTo,
            };

            return RemoveNullValues(args);
        }

        private sealed class AskResponse
        {
            public string? Response { get; set; }
            public string? Source { get; set; }
        }

        private sealed record ExpectationContext(string EncounterType, string? AppliesTo, string Display);
    }
}
