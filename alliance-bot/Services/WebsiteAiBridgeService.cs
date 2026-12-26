using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SWATBot.Services
{
    public sealed class WebsiteAiBridgeService : BackgroundService
    {
        private static readonly JsonSerializerOptions JsonOptions =
            new(JsonSerializerDefaults.Web);

        private sealed record LocalAiResult(
            string Source,
            string Answer);

        private sealed record McpResult(
            string Tool,
            JsonNode Result);

        private readonly BotConfig _config;
        private readonly HttpClient _httpClient;
        private readonly OpenAiChatService _openAiChatService;
        private readonly ILogger<WebsiteAiBridgeService> _logger;

        private TcpListener? _listener;

        public WebsiteAiBridgeService(
            BotConfig config,
            HttpClient httpClient,
            OpenAiChatService openAiChatService,
            ILogger<WebsiteAiBridgeService> logger)
        {
            _config = config;
            _httpClient = httpClient;
            _openAiChatService = openAiChatService;
            _logger = logger;
        }




        protected override async Task ExecuteAsync(
            CancellationToken stoppingToken)
        {
            if (!_config.WebsiteAiBridgeEnabled)
            {
                _logger.LogInformation(
                    "Website AI bridge is disabled.");

                return;
            }

            var uri = ParseBridgeUri(
                _config.WebsiteAiBridgeUrl);

            _listener = new TcpListener(
                IPAddress.Loopback,
                uri.Port);

            _listener.Start();

            _logger.LogInformation(
                "Website AI bridge listening at http://127.0.0.1:{Port}/",
                uri.Port);

            while (!stoppingToken.IsCancellationRequested)
            {
                TcpClient client;

                try
                {
                    client =
                        await _listener.AcceptTcpClientAsync(
                            stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(
                        ex,
                        "Website AI bridge accept failed.");

                    continue;
                }

                _ = Task.Run(
                    () => HandleClientAsync(
                        client,
                        stoppingToken),
                    stoppingToken);
            }
        }

        public override Task StopAsync(
            CancellationToken cancellationToken)
        {
            _listener?.Stop();

            return base.StopAsync(
                cancellationToken);
        }

        private async Task HandleClientAsync(
            TcpClient client,
            CancellationToken cancellationToken)
        {
            using var clientLifetime = client;

            try
            {
                using var stream =
                    client.GetStream();

                using var reader =
                    new StreamReader(
                        stream,
                        Encoding.UTF8,
                        leaveOpen: true);

                var requestLine =
                    await reader.ReadLineAsync(
                        cancellationToken);

                if (string.IsNullOrWhiteSpace(
                    requestLine))
                {
                    return;
                }

                var parts = requestLine.Split(
                    ' ',
                    3,
                    StringSplitOptions.RemoveEmptyEntries);

                var method =
                    parts.Length > 0
                        ? parts[0].ToUpperInvariant()
                        : "";

                var path =
                    parts.Length > 1
                        ? parts[1].Split('?', 2)[0]
                        : "/";

                var headers =
                    await ReadHeadersAsync(
                        reader,
                        cancellationToken);

                if (method == "OPTIONS")
                {
                    await WriteJsonAsync(
                        stream,
                        204,
                        new { ok = true },
                        cancellationToken);

                    return;
                }

                if (method == "GET" &&
                    path.Equals(
                        "/health",
                        StringComparison.OrdinalIgnoreCase))
                {
                    await WriteJsonAsync(
                        stream,
                        200,
                        new
                        {
                            status = "ok",
                            service =
                                "swatbot-website-ai-bridge"
                        },
                        cancellationToken);

                    return;
                }

                if (method != "POST" ||
                    !path.Equals(
                        "/stfc/ask",
                        StringComparison.OrdinalIgnoreCase))
                {
                    await WriteJsonAsync(
                        stream,
                        404,
                        new
                        {
                            error = "Not found"
                        },
                        cancellationToken);

                    return;
                }

                if (!IsAuthorized(headers))
                {
                    await WriteJsonAsync(
                        stream,
                        401,
                        new
                        {
                            error = "Unauthorized"
                        },
                        cancellationToken);

                    return;
                }

                var body =
                    await ReadBodyAsync(
                        reader,
                        headers,
                        cancellationToken);

                JsonNode? payload;

                try
                {
                    payload = JsonNode.Parse(
                        string.IsNullOrWhiteSpace(body)
                            ? "{}"
                            : body);
                }
                catch
                {
                    await WriteJsonAsync(
                        stream,
                        400,
                        new
                        {
                            error =
                                "Request body must be valid JSON"
                        },
                        cancellationToken);

                    return;
                }

                var question =
                    payload?["question"]
                        ?.GetValue<string>()
                        ?.Trim();

                var contextNode =
                    payload?["context"];

                var context =
                    contextNode?.ToJsonString(
                        JsonOptions)
                    ?? payload?["facts"]
                        ?.GetValue<string>()
                    ?? payload?["evidence"]
                        ?.GetValue<string>()
                    ?? body;

                if (string.IsNullOrWhiteSpace(
                    question))
                {
                    await WriteJsonAsync(
                        stream,
                        400,
                        new
                        {
                            error =
                                "Question is required"
                        },
                        cancellationToken);

                    return;
                }

                /*
                 * Enrich the website context with deterministic
                 * MCP battle evidence when the UI supplied enough
                 * ship/target information.
                 *
                 * If MCP is unavailable, the existing website
                 * evidence still goes to the local NPU.
                 */
                var mcpEvidence =
                    await TryBuildMcpEvidenceAsync(
                        question,
                        contextNode,
                        cancellationToken);

                var groundedFacts =
                    BuildGroundedFacts(
                        context,
                        mcpEvidence);
                /*
                 * The NPU remains the first answer generator.
                 * It now receives both website aggregate evidence
                 * and optional MCP battle evidence.
                 */
                var localAnswer =
                    await TryLocalAiAsync(
                        question,
                        groundedFacts,
                        cancellationToken);

                if (localAnswer is not null)
                {
                    await WriteJsonAsync(
                        stream,
                        200,
                        new
                        {
                            source =
                                localAnswer.Source,

                            answer =
                                localAnswer.Answer,

                            mcp_enriched =
                                mcpEvidence is not null
                        },
                        cancellationToken);

                    return;
                }

                if (!_config
                    .WebsiteAiBridgeAllowOpenAiFallback)
                {
                    await WriteJsonAsync(
                        stream,
                        503,
                        new
                        {
                            source =
                                "local-ai-unavailable",

                            error =
                                "Local AI did not return an answer. OpenAI fallback is disabled for website requests.",

                            local_ai_url =
                                _config.LocalAiChatUrl,

                            mcp_enriched =
                                mcpEvidence is not null
                        },
                        cancellationToken);

                    return;
                }

                /*
                 * OpenAI fallback gets the same grounded packet
                 * rather than the old raw website context.
                 */
                var answer =
                    await _openAiChatService
                        .SummarizeStfcAnswerAsync(
                            question,
                            $"Grounded STFC evidence:\n{groundedFacts}");

                await WriteJsonAsync(
                    stream,
                    200,
                    new
                    {
                        source =
                            answer.StartsWith(
                                "OpenAI",
                                StringComparison.OrdinalIgnoreCase)
                                ? "swatbot-openai"
                                : "swatbot",

                        answer,

                        mcp_enriched =
                            mcpEvidence is not null
                    },
                    cancellationToken);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(
                    ex,
                    "Website AI bridge request failed.");

                try
                {
                    await using var stream =
                        client.GetStream();

                    await WriteJsonAsync(
                        stream,
                        500,
                        new
                        {
                            error = ex.Message
                        },
                        cancellationToken);
                }
                catch
                {
                    // Client already disconnected.
                }
            }
        }

        private async Task<McpResult?>
            TryBuildMcpEvidenceAsync(
                string question,
                JsonNode? websiteContext,
                CancellationToken cancellationToken)
        {
            var mcpUrl =
                Environment
                    .GetEnvironmentVariable(
                        "MCP_BASE_URL")
                    ?.Trim();

            var mcpToken =
                Environment
                    .GetEnvironmentVariable(
                        "MCP_AUTH_TOKEN")
                    ?.Trim();

            if (string.IsNullOrWhiteSpace(
                mcpUrl))
            {
                _logger.LogDebug(
                    "MCP_BASE_URL is not configured; using website evidence only.");

                return null;
            }

            try
            {
                /*
                 * Pull explicit UI selections first.
                 *
                 * Do not try to guess a ship/target from the
                 * natural-language question when the page has
                 * already supplied structured selections.
                 */
                var ship =
                    GetString(
                        websiteContext,
                        "selected_setup",
                        "player_ship",
                        "name")
                    ?? GetString(
                        websiteContext,
                        "filters",
                        "ship");

                var target =
                    GetString(
                        websiteContext,
                        "filters",
                        "evidence_target")
                    ?? GetString(
                        websiteContext,
                        "selected_setup",
                        "hostile_or_target",
                        "name")
                    ?? GetString(
                        websiteContext,
                        "filters",
                        "target");

                var targetLevel =
                    GetInt(
                        websiteContext,
                        "selected_setup",
                        "hostile_or_target",
                        "level")
                    ?? GetInt(
                        websiteContext,
                        "filters",
                        "target_level");

                var encounter =
                    GetString(
                        websiteContext,
                        "filters",
                        "encounter");

                /*
                 * No selected ship or target:
                 *
                 * do NOT inject unrelated MCP evidence. The
                 * broad website aggregates remain the source.
                 */
                if (string.IsNullOrWhiteSpace(ship) ||
                    string.IsNullOrWhiteSpace(target))
                {
                    return null;
                }

                var arguments =
                    new JsonObject
                    {
                        ["ship"] = ship,
                        ["target_family"] =
                            target,
                        ["min_quality_score"] =
                            50,
                        ["limit"] = 20
                    };

                if (targetLevel.HasValue)
                {
                    arguments[
                        "target_level"] =
                        targetLevel.Value;
                }

                if (!string.IsNullOrWhiteSpace(
                        encounter) &&
                    !encounter.Equals(
                        "all",
                        StringComparison.OrdinalIgnoreCase))
                {
                    arguments[
                        "encounter_family"] =
                        encounter;
                }

                _logger.LogInformation(
                    "Enriching website AI question with MCP battle_evidence ship={Ship} target={Target} level={Level} encounter={Encounter}",
                    ship,
                    target,
                    targetLevel,
                    encounter);

                return await CallMcpToolAsync(
                    mcpUrl,
                    mcpToken,
                    "battle_evidence",
                    arguments,
                    cancellationToken);
            }
            catch (Exception ex)
            {
                /*
                 * MCP enrichment should never make the website
                 * AI unavailable.
                 */
                _logger.LogWarning(
                    ex,
                    "MCP evidence enrichment failed. Continuing with website evidence.");

                return null;
            }
        }

        private async Task<McpResult?>
            CallMcpToolAsync(
                string mcpUrl,
                string? token,
                string tool,
                JsonObject arguments,
                CancellationToken cancellationToken)
        {
            using var request =
                new HttpRequestMessage(
                    HttpMethod.Post,
                    mcpUrl);

            request.Headers.TryAddWithoutValidation(
                "Accept",
                "application/json");

            if (!string.IsNullOrWhiteSpace(
                token))
            {
                request.Headers.Authorization =
                    new System.Net.Http.Headers
                        .AuthenticationHeaderValue(
                            "Bearer",
                            token);
            }

            var rpcRequest =
                new JsonObject
                {
                    ["jsonrpc"] = "2.0",

                    ["id"] =
                        Guid.NewGuid()
                            .ToString("N"),

                    ["method"] =
                        "tools/call",

                    ["params"] =
                        new JsonObject
                        {
                            ["name"] = tool,
                            ["arguments"] =
                                arguments
                        }
                };

            request.Content =
                JsonContent.Create(
                    rpcRequest,
                    options: JsonOptions);

            using var response =
                await _httpClient.SendAsync(
                    request,
                    cancellationToken);

            var responseText =
                await response.Content
                    .ReadAsStringAsync(
                        cancellationToken);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning(
                    "MCP tool {Tool} returned HTTP {Status}: {Body}",
                    tool,
                    (int)response.StatusCode,
                    Trim(responseText, 800));

                return null;
            }

            JsonNode? root;

            try
            {
                root =
                    JsonNode.Parse(
                        responseText);
            }
            catch
            {
                _logger.LogWarning(
                    "MCP tool {Tool} returned invalid JSON: {Body}",
                    tool,
                    Trim(
                        responseText,
                        800));

                return null;
            }

            if (root?["error"] is not null)
            {
                _logger.LogWarning(
                    "MCP tool {Tool} returned JSON-RPC error: {Error}",
                    tool,
                    Trim(
                        root["error"]!
                            .ToJsonString(),
                        800));

                return null;
            }

            /*
             * MCP server wraps its tool result as:
             *
             * result.content[0].text
             */
            var content =
                root?["result"]?["content"]?[0]?["text"];

            if (content is null)
            {
                _logger.LogWarning(
                    "MCP tool {Tool} returned no text content.",
                    tool);

                return null;
            }

            var text =
                content.GetValue<string>();

            if (string.IsNullOrWhiteSpace(
                text))
            {
                return null;
            }

            JsonNode result;

            try
            {
                result =
                    JsonNode.Parse(text)
                    ?? JsonValue.Create(
                        text)!;
            }
            catch
            {
                result =
                    JsonValue.Create(
                        text)!;
            }

            return new McpResult(
                tool,
                result);
        }

        private string BuildGroundedFacts(
    string websiteContext,
    McpResult? mcpEvidence)
        {
            var packet = new JsonObject
            {
                ["instructions"] = new JsonArray
        {
            "Answer only from supplied STFC evidence.",
            "Do not invent game mechanics or causes.",
            "Critical hit rate is not hit chance.",
            "Mitigation is not hit chance.",
            "Net hull damage after repairs is hull damage cost after repairs, not damage dealt minus damage taken.",
            "Use deterministic evidence when present.",
            "If evidence is insufficient, say so."
        }
            };

            if (mcpEvidence is not null)
            {
                packet["deterministic_analysis"] =
                    new JsonObject
                    {
                        ["tool"] = mcpEvidence.Tool,
                        ["result"] = mcpEvidence.Result.DeepClone()
                    };
            }
            else
            {
                try
                {
                    packet["website_context"] =
                        JsonNode.Parse(websiteContext);
                }
                catch
                {
                    packet["website_context"] =
                        websiteContext;
                }
            }

            return packet.ToJsonString(JsonOptions);
        }
        private async Task<LocalAiResult?>
            TryLocalAiAsync(
                string question,
                string facts,
                CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(
                _config.LocalAiChatUrl))
            {
                return null;
            }

            try
            {
                using var response =
                    await _httpClient
                        .PostAsJsonAsync(
                            _config.LocalAiChatUrl,

                            new
                            {
                                prompt =
                                    question,

                                facts =
                                    TrimGroundedPacket(
                                        facts,
                                        _config.LocalAiMaxFactChars)
                            },

                            JsonOptions,
                            cancellationToken);

                if (!response.IsSuccessStatusCode)
                {
                    var errorText =
                        await response.Content
                            .ReadAsStringAsync(
                                cancellationToken);

                    _logger.LogWarning(
                        "Local AI returned {Status}: {Body}",
                        (int)response.StatusCode,
                        Trim(
                            errorText,
                            500));

                    return null;
                }

                var result =
                    await response.Content
                        .ReadFromJsonAsync<JsonNode>(
                            JsonOptions,
                            cancellationToken);

                var answer =
                    result?["response"]
                        ?.GetValue<string>()
                    ?? result?["answer"]
                        ?.GetValue<string>()
                    ?? result?["message"]
                        ?.GetValue<string>();

                if (string.IsNullOrWhiteSpace(
                    answer))
                {
                    return null;
                }

                var source =
                    result?["source"]
                        ?.GetValue<string>()
                    ?? "local-ai";

                return new LocalAiResult(
                    source,
                    answer);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(
                    ex,
                    "Local AI chat endpoint is unavailable.");

                return null;
            }
        }

        private static string Trim(
            string value,
            int maxChars)
        {
            if (string.IsNullOrEmpty(
                    value) ||
                value.Length <= maxChars)
            {
                return value;
            }

            return value[..maxChars];
        }

        private static string TrimGroundedPacket(
            string value,
            int maxChars)
        {
            if (string.IsNullOrEmpty(
                    value) ||
                value.Length <= maxChars)
            {
                return value;
            }

            /*
             * The old code simply did:
             *
             * value[..maxChars]
             *
             * which could hand the model malformed JSON.
             *
             * Keep a valid JSON envelope instead.
             */
            var reserve = 300;

            var available =
                Math.Max(
                    100,
                    maxChars - reserve);

            var clipped =
                value[..Math.Min(
                    value.Length,
                    available)];

            return JsonSerializer.Serialize(
                new
                {
                    warning =
                        "The full evidence packet exceeded the local AI context limit. The evidence below is clipped; do not infer missing content.",

                    evidence =
                        clipped
                },
                JsonOptions);
        }

        private static string? GetString(
            JsonNode? node,
            params string[] path)
        {
            JsonNode? current = node;

            foreach (var segment in path)
            {
                if (current is null)
                {
                    return null;
                }

                current =
                    current[segment];
            }

            if (current is null)
            {
                return null;
            }

            try
            {
                var value =
                    current.GetValue<string>()
                        ?.Trim();

                return string.IsNullOrWhiteSpace(
                    value)
                    ? null
                    : value;
            }
            catch
            {
                var value =
                    current.ToString()
                        .Trim();

                return string.IsNullOrWhiteSpace(
                    value)
                    ? null
                    : value;
            }
        }

        private static int? GetInt(
            JsonNode? node,
            params string[] path)
        {
            JsonNode? current = node;

            foreach (var segment in path)
            {
                if (current is null)
                {
                    return null;
                }

                current =
                    current[segment];
            }

            if (current is null)
            {
                return null;
            }

            try
            {
                return current
                    .GetValue<int>();
            }
            catch
            {
                return int.TryParse(
                    current.ToString(),
                    out var value)
                    ? value
                    : null;
            }
        }

        private bool IsAuthorized(
            IReadOnlyDictionary<string, string>
                headers)
        {
            if (string.IsNullOrWhiteSpace(
                _config.WebsiteAiBridgeToken))
            {
                return true;
            }

            if (!headers.TryGetValue(
                "authorization",
                out var authorization))
            {
                return false;
            }

            const string bearer =
                "Bearer ";

            return authorization.StartsWith(
                       bearer,
                       StringComparison.OrdinalIgnoreCase)
                   &&
                   string.Equals(
                       authorization[bearer.Length..]
                           .Trim(),

                       _config.WebsiteAiBridgeToken
                           .Trim(),

                       StringComparison.Ordinal);
        }

        private static async Task<
            Dictionary<string, string>>
            ReadHeadersAsync(
                StreamReader reader,
                CancellationToken cancellationToken)
        {
            var headers =
                new Dictionary<string, string>(
                    StringComparer.OrdinalIgnoreCase);

            while (true)
            {
                var line =
                    await reader.ReadLineAsync(
                        cancellationToken);

                if (line == null ||
                    line.Length == 0)
                {
                    return headers;
                }

                var separator =
                    line.IndexOf(':');

                if (separator > 0)
                {
                    headers[
                        line[..separator]
                            .Trim()] =
                        line[(separator + 1)..]
                            .Trim();
                }
            }
        }

        private static async Task<string>
            ReadBodyAsync(
                StreamReader reader,
                IReadOnlyDictionary<string, string>
                    headers,
                CancellationToken cancellationToken)
        {
            if (!headers.TryGetValue(
                    "content-length",
                    out var lengthText)
                ||
                !int.TryParse(
                    lengthText,
                    out var length)
                ||
                length <= 0)
            {
                return "";
            }

            var buffer =
                new char[length];

            var offset = 0;

            while (offset < length)
            {
                var read =
                    await reader.ReadAsync(
                        buffer.AsMemory(
                            offset,
                            length - offset),
                        cancellationToken);

                if (read == 0)
                {
                    break;
                }

                offset += read;
            }

            return new string(
                buffer,
                0,
                offset);
        }

        private static async Task
            WriteJsonAsync(
                Stream stream,
                int statusCode,
                object payload,
                CancellationToken cancellationToken)
        {
            var body =
                statusCode == 204
                    ? ""
                    : JsonSerializer.Serialize(
                        payload,
                        JsonOptions);

            var statusText =
                statusCode switch
                {
                    200 => "OK",
                    204 => "No Content",
                    400 => "Bad Request",
                    401 => "Unauthorized",
                    404 => "Not Found",
                    500 => "Internal Server Error",
                    503 => "Service Unavailable",
                    _ => "OK"
                };

            var responseHeaders =
                Encoding.UTF8.GetBytes(
                    $"HTTP/1.1 {statusCode} {statusText}\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Headers: authorization, content-type\r\n"
                    + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                    + $"Content-Length: {Encoding.UTF8.GetByteCount(body)}\r\n"
                    + "Connection: close\r\n\r\n");

            await stream.WriteAsync(
                responseHeaders,
                cancellationToken);

            if (body.Length > 0)
            {
                await stream.WriteAsync(
                    Encoding.UTF8.GetBytes(
                        body),
                    cancellationToken);
            }
        }

        private static Uri ParseBridgeUri(
            string? value)
        {
            if (Uri.TryCreate(
                    value,
                    UriKind.Absolute,
                    out var uri)
                &&
                uri.Port > 0)
            {
                return uri;
            }

            return new Uri(
                "http://127.0.0.1:8091/");
        }


    }
}