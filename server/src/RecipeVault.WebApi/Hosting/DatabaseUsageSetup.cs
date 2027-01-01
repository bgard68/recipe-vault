using Microsoft.Extensions.Options;
using RecipeVault.Application.Freshness;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.PostgresUsage;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Registers what keeps the app inside the allowance of a hosted PostgreSQL (<see cref="DatabaseUsageOptions"/>).
/// With Cosmos DB or the local file, the public recipes are read and links are looked up as they always were.
/// </summary>
internal static class DatabaseUsageSetup
{
    public static IServiceCollection AddRecipeVaultDatabaseUsage(this IServiceCollection services)
    {
        services.AddOptions<DatabaseUsageOptions>()
            .Configure<IServiceProvider>(ReadSettings)
            .Validate(o => o.AllInRange, "A DatabaseUsage setting is out of its range.")
            .Validate(
                o => o.OneCallerEndsFirst,
                "DatabaseUsage:CallerSaveMegabytes must be at least 22 above CallerReadMegabytes and 22 below RefusePhotosMegabytes.")
            .Validate(
                o => o.OneAddressEndsFirst,
                "DatabaseUsage:SharedMegabytes must be at least 2 above CallerReadMegabytes, and not above DailyReadMegabytes.")
            .Validate(o => o.InOrder, "DatabaseUsage must refuse photos, then lists, then reach its daily limit.")
            .Validate(o => o.FitsInTheMonth, "31 days of DatabaseUsage:DailyReadMegabytes, or of RefuseListsMegabytes with SharedMegabytes, are more than MonthlyReadMegabytes.")
            .ValidateOnStart();
        services.AddPostgresUsage();
        services.AddSingleton<DatabaseTraffic>();
        services.AddSingleton<CallerTraffic>();
        services.AddSingleton<CallerTurns>();
        services.AddSingleton(sp => new DatabaseStorageCheck(
            sp.GetRequiredService<PostgresDatabaseSize>().ReadAsync,
            sp.GetRequiredService<TimeProvider>(),
            sp.GetRequiredService<IOptions<DatabaseUsageOptions>>(),
            sp.GetRequiredService<ILogger<DatabaseStorageCheck>>()));
        services.AddSingleton(sp =>
        {
            var traffic = sp.GetRequiredService<DatabaseTraffic>();
            var callers = sp.GetRequiredService<CallerTraffic>();
            var answers = sp.GetRequiredService<StoreAnswerSignal>();
            var storage = sp.GetRequiredService<DatabaseStorageCheck>();
            return new PostgresTrafficMeter(bytes =>
            {
                var caller = DatabaseCaller.Current;
                traffic.Add(bytes, forSharedLink: caller is { ByAddress: true });
                if (caller is not null)
                {
                    callers.Add(caller, bytes);
                }

                answers.Heard();
                storage.AfterUse();
            });
        });
        services.AddSingleton(sp => new ChangeMarkFolder(FileChangeMark.Folder(sp.GetRequiredService<IConfiguration>())));
        services.AddSingleton(Upkeep);
        services.AddSingleton(Filter);
        return services;
    }

    /// <summary>
    /// Only with PostgreSQL. With another database the defaults stand, which are valid: a bad value in settings
    /// that mean nothing there must not keep the app from starting, or there is no way back from PostgreSQL.
    /// </summary>
    private static void ReadSettings(DatabaseUsageOptions options, IServiceProvider services)
    {
        if (IsPostgres(services))
        {
            services.GetRequiredService<IConfiguration>().GetSection(DatabaseUsageOptions.SectionName).Bind(options);
        }
    }

    private static PublicRecipeUpkeep Upkeep(IServiceProvider services) =>
        IsPostgres(services)
            ? new PublicRecipeUpkeep(Mark(services, "public-recipes.changed"), TimeSpan.FromHours(Options(services).PublicRecipesHours))

            // Kept for no longer than it is good for anyway, which is to read again every time.
            : new PublicRecipeUpkeep(new ProcessChangeMark(services.GetRequiredService<TimeProvider>()), PublicRecipeCache.Lifetime);

    private static ShareLinkFilter Filter(IServiceProvider services) =>
        IsPostgres(services)
            ? new KnownShareLinks(
                services.GetRequiredService<PostgresShareHashes>().ReadAsync,
                Mark(services, "share-links.changed"),
                TimeSpan.FromHours(Options(services).UnknownLinksHours),
                services.GetRequiredService<TimeProvider>())
            : new ShareLinkFilter();

    /// <summary>On App Service on the disk that all instances share; anywhere else the app runs once.</summary>
    private static ChangeMark Mark(IServiceProvider services, string file)
    {
        var clock = services.GetRequiredService<TimeProvider>();
        if (!AppServiceHost.IsHosted(services.GetRequiredService<IConfiguration>()))
        {
            return new ProcessChangeMark(clock);
        }

        var folder = services.GetRequiredService<ChangeMarkFolder>().Path;
        return new FileChangeMark(
            folder is null ? null : new MarkFile(Path.Combine(folder, file)),
            clock,
            services.GetRequiredService<ILogger<FileChangeMark>>());
    }

    private static DatabaseUsageOptions Options(IServiceProvider services) =>
        services.GetRequiredService<IOptions<DatabaseUsageOptions>>().Value;

    private static bool IsPostgres(IServiceProvider services) =>
        services.GetRequiredService<DatabaseChoice>().Provider == DatabaseProvider.Postgres;
}
