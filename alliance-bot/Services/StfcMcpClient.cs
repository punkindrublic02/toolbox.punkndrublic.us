using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SWATBot.Services
{
    public class McpService : IMcpService
    {
        private static readonly TimeSpan HealthTimeout = TimeSpan.FromSeconds(5);
        private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(20);
        private readonly HttpClient _http;
        private readonly string _baseUrl;
        private readonly string? _authToken;
        private string? _workingJsonRpcUrl;
        private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

        public McpService(HttpClient http, BotConfig config)
        {
            _http = http;
            _baseUrl = config.McpBaseUrl.TrimEnd('/');
            _authToken = string.IsNullOrWhiteSpace(config.McpAuthToken) ? null : config.McpAuthToken.Trim();
        }

        public async Task<string> CallAnalyzeTool(int id)
        {
            return await CallToolAsync("enrich_battle", new { pk_id = id, id });
        }

        public async Task<string> CallToolAsync(string name, object arguments)
        {
            var payload = new
            {
                jsonrpc = "2.0",
                id = Guid.NewGuid().ToString("N"),
                method = "tools/call",
                @params = new
                {
                    name,
                    arguments
                }
            };

            var json = await PostJsonRpcAsync(payload, RequestTimeout, $"MCP tool {name}");
            return ExtractText(json) ?? "No data returned.";
        }

        public async Task<string> ListToolsAsync()
        {
            var payload = new
            {
                jsonrpc = "2.0",
                id = Guid.NewGuid().ToString("N"),
                method = "tools/list"
            };

            var json = await PostJsonRpcAsync(payload, RequestTimeout, "MCP tools/list");
            return ExtractTools(json) ?? json?.ToJsonString(JsonOptions) ?? "No tools returned.";
        }

        public async Task<string> HealthAsync()
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{_baseUrl}/health");
            AddAuthHeaders(request);
            using var response = await SendAsync(request, HealthTimeout, "MCP health");
            return response.IsSuccessStatusCode
                ? $"MCP is reachable at {_baseUrl} ({(int)response.StatusCode})."
                : $"MCP returned {(int)response.StatusCode} {response.ReasonPhrase}.";
        }

        private HttpRequestMessage BuildJsonRequest(string url, object payload)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = JsonContent.Create(payload, options: JsonOptions)
            };
            AddAuthHeaders(request);
            return request;
        }

        private async Task<JsonNode?> PostJsonRpcAsync(object payload, TimeSpan timeout, string operation)
        {
            Exception? lastError = null;

            foreach (var url in JsonRpcUrlCandidates())
            {
                try
                {
                    using var request = BuildJsonRequest(url, payload);
                    using var response = await SendAsync(request, timeout, $"{operation} at {url}");

                    if ((int)response.StatusCode == 404 || (int)response.StatusCode == 405)
                    {
                        lastError = new HttpRequestException($"{operation} returned {(int)response.StatusCode} at {url}.");
                        continue;
                    }

                    response.EnsureSuccessStatusCode();
                    _workingJsonRpcUrl = url;
                    return await response.Content.ReadFromJsonAsync<JsonNode>(JsonOptions);
                }
                catch (Exception ex) when (
                    ex is HttpRequestException ||
                    ex is TaskCanceledException ||
                    ex is TimeoutException)
                {
                    lastError = ex;
                }
            }

            throw new HttpRequestException(
                $"{operation} failed against MCP JSON-RPC endpoints for {_baseUrl}: {lastError?.Message}",
                lastError);
        }

        private IEnumerable<string> JsonRpcUrlCandidates()
        {
            if (!string.IsNullOrWhiteSpace(_workingJsonRpcUrl))
            {
                yield return _workingJsonRpcUrl;
            }

            var normalized = _baseUrl.TrimEnd('/');
            if (normalized.EndsWith("/post", StringComparison.OrdinalIgnoreCase) ||
                normalized.EndsWith("/sse", StringComparison.OrdinalIgnoreCase))
            {
                yield return normalized;
            }

            if (normalized.EndsWith("/mcp", StringComparison.OrdinalIgnoreCase))
            {
                yield return normalized[..^4] + "/post";
            }

            yield return $"{normalized}/post";
            yield return $"{normalized}/sse";

            if (Uri.TryCreate(normalized, UriKind.Absolute, out var uri) &&
                uri.IsLoopback &&
                uri.Port == 8084)
            {
                var builder = new UriBuilder(uri)
                {
                    Port = 8086,
                    Path = uri.AbsolutePath.TrimEnd('/')
                };
                var bridgeBase = builder.Uri.ToString().TrimEnd('/');
                yield return $"{bridgeBase}/post";
                yield return $"{bridgeBase}/sse";
            }
        }

        private void AddAuthHeaders(HttpRequestMessage request)
        {
            if (string.IsNullOrWhiteSpace(_authToken))
                return;

            request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _authToken);
            request.Headers.TryAddWithoutValidation("x-api-key", _authToken);
        }

        private async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            TimeSpan timeout,
            string operation)
        {
            using var cancellation = new CancellationTokenSource(timeout);

            try
            {
                return await _http.SendAsync(request, cancellation.Token);
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
            {
                throw new TimeoutException(
                    $"{operation} timed out after {timeout.TotalSeconds:0} seconds at {_baseUrl}.");
            }
            catch (HttpRequestException ex)
            {
                throw new HttpRequestException(
                    $"{operation} could not reach {_baseUrl}: {ex.Message}",
                    ex);
            }
        }

        private static string? ExtractText(JsonNode? json)
        {
            var content = json?["result"]?["content"] ?? json?["content"];
            if (content is JsonArray items)
            {
                var chunks = items
                    .Select(item => item?["text"]?.GetValue<string>())
                    .Where(text => !string.IsNullOrWhiteSpace(text));

                var joined = string.Join("\n", chunks);
                if (!string.IsNullOrWhiteSpace(joined))
                    return joined;
            }

            return json?["result"]?["text"]?.GetValue<string>()
                ?? json?["text"]?.GetValue<string>()
                ?? json?["result"]?.ToJsonString(JsonOptions);
        }

        private static string? ExtractTools(JsonNode? json)
        {
            var tools = json?["result"]?["tools"] as JsonArray
                ?? json?["tools"] as JsonArray;

            if (tools is null || tools.Count == 0)
                return null;

            return string.Join("\n", tools.Select(tool =>
            {
                var name = tool?["name"]?.GetValue<string>() ?? "(unnamed)";
                var description = tool?["description"]?.GetValue<string>();
                return string.IsNullOrWhiteSpace(description) ? $"- {name}" : $"- {name}: {description}";
            }));
        }
    }

    public interface IMcpService
    {
        Task<string> CallAnalyzeTool(int pkId);

        Task<string> CallToolAsync(string name, object arguments);

        Task<string> ListToolsAsync();

        Task<string> HealthAsync();
    }
}