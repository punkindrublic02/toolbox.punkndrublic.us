using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SWATBot.Services
{
    public class OpenAiChatService
    {
        private const string ResponsesUrl = "https://api.openai.com/v1/responses";
        private readonly HttpClient _http;
        private readonly BotConfig _config;
        private readonly ILogger<OpenAiChatService> _logger;
        private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

        public OpenAiChatService(HttpClient http, BotConfig config, ILogger<OpenAiChatService> logger)
        {
            _http = http;
            _config = config;
            _logger = logger;
        }

        public bool IsConfigured => !string.IsNullOrWhiteSpace(_config.OpenAiApiKey);

        public async Task<string> SummarizeStfcAnswerAsync(string question, string evidence)
        {
            if (!IsConfigured)
                return "OpenAI is not configured. Set OPENAI_API_KEY to enable conversational STFC answers.";

            using var request = new HttpRequestMessage(HttpMethod.Post, ResponsesUrl);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _config.OpenAiApiKey);

            var facts = Trim(evidence, Math.Clamp(_config.OpenAiMaxFactChars, 1000, 12000));
            var payload = new
            {
                model = _config.OpenAiModel,
                instructions = """
                    You are SWATBOT's STFC battle analyst. Answer only from the evidence provided.
                    Evidence may come from MCP tool results or from the website's compact run-analysis context.
                    If the evidence says "Website supplied compact STFC evidence", treat that as valid observed run data.
                    Never say "No MCP data was returned" when website evidence is present.
                    For run insights, prioritize win rate, survival, losses, and deaths before hull delta, rounds, or score.
                    A setup that died, lost, or has unsafe survival must not be recommended as best for grinding.
                    Be direct, Discord-friendly, and useful to an STFC player.
                    If the facts are raw JSON, interpret the important numbers into plain English.
                    If the facts do not support an answer, say what is missing and suggest the next command.
                    Keep the answer under 1,000 characters.
                    """,
                input = $"""
                    User question:
                    {question}

                    Evidence:
                    {facts}
                    """,
                max_output_tokens = Math.Clamp(_config.OpenAiMaxOutputTokens, 100, 1000),
            };

            request.Content = JsonContent.Create(payload, options: JsonOptions);

            try
            {
                using var response = await _http.SendAsync(request);
                var body = await response.Content.ReadAsStringAsync();

                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("OpenAI response failed with {Status}: {Body}", response.StatusCode, Trim(body, 500));
                    return $"OpenAI summarizer failed with {(int)response.StatusCode}. Returning MCP facts instead.";
                }

                var json = JsonNode.Parse(body);
                return ExtractOutputText(json) ?? "OpenAI returned no text.";
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "OpenAI summarizer failed.");
                return $"OpenAI summarizer failed: {ex.Message}";
            }
        }

        public async Task<string> AnswerGenericAsync(string prompt)
        {
            if (!IsConfigured)
                return "OpenAI is not configured. Set OPENAI_API_KEY to enable optional conversational STFC summaries.";

            using var request = new HttpRequestMessage(HttpMethod.Post, ResponsesUrl);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _config.OpenAiApiKey);

            var payload = new
            {
                model = _config.OpenAiModel,
                instructions = """
                    You are SWATBOT, a Discord assistant connected to an STFC database through an MCP tool server.
                    Never claim that SWATBOT lacks database access, battle-log access, or MCP access.
                    This generic fallback does not receive live MCP facts itself, so do not invent database results.
                    For STFC data questions, say SWATBOT can query live MCP data and ask for a player name,
                    battle number, ship, hostile, officer, or encounter when the request lacks one.
                    Answer naturally and concisely for Discord.
                    """,
                input = Trim(prompt, 4000),
                max_output_tokens = Math.Clamp(_config.OpenAiMaxOutputTokens, 100, 1000),
            };

            request.Content = JsonContent.Create(payload, options: JsonOptions);

            try
            {
                using var response = await _http.SendAsync(request);
                var body = await response.Content.ReadAsStringAsync();

                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("OpenAI generic response failed with {Status}: {Body}", response.StatusCode, Trim(body, 500));
                    return $"OpenAI failed with {(int)response.StatusCode}.";
                }

                var json = JsonNode.Parse(body);
                return ExtractOutputText(json) ?? "OpenAI returned no text.";
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "OpenAI generic answer failed.");
                return $"OpenAI failed: {ex.Message}";
            }
        }

        private static string? ExtractOutputText(JsonNode? json)
        {
            var outputText = json?["output_text"]?.GetValue<string>();
            if (!string.IsNullOrWhiteSpace(outputText))
                return outputText;

            if (json?["output"] is not JsonArray output)
                return null;

            var parts = new List<string>();
            foreach (var item in output)
            {
                if (item?["content"] is not JsonArray content)
                    continue;

                foreach (var contentItem in content)
                {
                    var text = contentItem?["text"]?.GetValue<string>();
                    if (!string.IsNullOrWhiteSpace(text))
                        parts.Add(text);
                }
            }

            return parts.Count > 0 ? string.Join("\n", parts) : null;
        }

        private static string Trim(string text, int maxLength)
        {
            return text.Length <= maxLength ? text : text.Substring(0, maxLength - 3) + "...";
        }
    }
}
