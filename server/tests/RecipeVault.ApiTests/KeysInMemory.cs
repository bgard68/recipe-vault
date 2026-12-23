using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Xml.Linq;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Microsoft.AspNetCore.DataProtection.XmlEncryption;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.ApiTests;

[assembly: HostingStartup(typeof(KeysInMemory))]

namespace RecipeVault.ApiTests;

/// <summary>
/// Gives every host these tests start data protection keys of its own, in memory. Without it the
/// first host on a machine that has no keys yet makes them and logs a warning about them, so what a
/// test finds in the log would depend on which test starts first. It is a hosting startup, and not
/// part of <see cref="TestApi"/> alone, because a few tests start the app without it.
/// </summary>
internal sealed class KeysInMemory : IHostingStartup
{
    /// <summary>ASP.NET Core applies the hosting startups of the assemblies this variable names.</summary>
    [ModuleInitializer]
    internal static void UseInThisProcess() =>
        Environment.SetEnvironmentVariable("ASPNETCORE_HOSTINGSTARTUPASSEMBLIES", typeof(KeysInMemory).Assembly.GetName().Name);

    // Not UseEphemeralDataProtectionProvider: the host still loads the machine's keys when it starts.
    // Made without a logger, the encryptor does not warn that it does not encrypt.
    public void Configure(IWebHostBuilder builder) =>
        builder.ConfigureServices(services => services.Configure<KeyManagementOptions>(options =>
        {
            options.XmlRepository = new Repository();
            options.XmlEncryptor = new NullXmlEncryptor();
        }));

    internal sealed class Repository : IXmlRepository
    {
        private readonly ConcurrentQueue<XElement> _elements = new();

        public IReadOnlyCollection<XElement> GetAllElements() => [.. _elements.Select(e => new XElement(e))];

        public void StoreElement(XElement element, string friendlyName) => _elements.Enqueue(new XElement(element));
    }
}
