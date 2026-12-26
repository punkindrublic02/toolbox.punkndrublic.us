namespace SWATBot.Services
{
    public interface IMessenger
    {
        Task SendRawAlert(string formatted);
    }
}