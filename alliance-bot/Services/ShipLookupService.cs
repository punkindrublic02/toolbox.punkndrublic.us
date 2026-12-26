namespace SWATBot.Services
{
    public class ShipLookupService
    {
        public ShipLookupService()
        {
        }
    }

    public class ShipRecord
    {
        public long ShipId { get; set; }
        public string Name { get; set; } = "";
        public string JsonRaw { get; set; } = "";
        public string? Summary { get; set; }
    }
}