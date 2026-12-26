namespace SWATBot
{
    public static class TextSplitter
    {
        public static IEnumerable<string> Split(string text, int maxLength)
        {
            for (int i = 0; i < text.Length; i += maxLength)
                yield return text.Substring(i, Math.Min(maxLength, text.Length - i));
        }
    }
}