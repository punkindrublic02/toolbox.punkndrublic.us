using Newtonsoft.Json;

namespace SWATBot.Models
{
    // Corresponds to the 'parts' object in the Gemini request payload
    public class Part
    {
        // For text input
        [JsonProperty("text", NullValueHandling = NullValueHandling.Ignore)]
        public string? Text { get; set; }

        // For image/document/audio input (inline data)
        [JsonProperty("inlineData", NullValueHandling = NullValueHandling.Ignore)]
        public InlineData? InlineData { get; set; }
    }

    // Corresponds to the 'inlineData' object for file attachments
    public class InlineData
    {
        // Base64 encoded file data (the contents of the file)
        [JsonProperty("data")]
        public string Data { get; set; } = string.Empty;

        // The MIME type of the file (e.g., 'application/pdf', 'text/plain', 'image/jpeg')
        [JsonProperty("mimeType")]
        public string MimeType { get; set; } = string.Empty;
    }
}