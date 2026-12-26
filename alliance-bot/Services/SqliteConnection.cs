// Services/DataService.cs

namespace SWATBot.Services
{
    internal class SqliteConnection
    {
        private string connectionString;

        public SqliteConnection(string connectionString)
        {
            this.connectionString = connectionString;
        }

        internal object CreateCommand()
        {
            throw new NotImplementedException();
        }
    }
}