namespace SWATBot.Modules
{
    public class ChatMessage
    {
        public string role { get; set; } = string.Empty; // "system", "user", or "assistant"
        public string content { get; set; } = string.Empty;
    }
}