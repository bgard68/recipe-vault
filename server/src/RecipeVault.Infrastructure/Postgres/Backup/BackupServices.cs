using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>Registers the backups, beside the stores of <see cref="PostgresServices"/>.</summary>
internal static class BackupServices
{
    /// <summary>
    /// Without a key no backup is made and the <see cref="BackupStatus"/> says "off", but those that are there
    /// still go when they are too old. Settings that cannot be used do not stop the app: the first run fails, which
    /// the log and the health page show, and the recipes stay within reach.
    /// </summary>
    public static IServiceCollection AddPostgresBackup(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        var options = BackupOptionsReader.Read(configuration, out var notNumbers);
        var diskRoot = BackupDisk.Root(configuration, options);
        var isOff = string.IsNullOrWhiteSpace(options.PublicKey);
        services.AddSingleton(_ => new BackupStatus(isOff ? BackupReport.Off : BackupReport.Pending));
        services.AddSingleton(sp => Sweep(sp, options, diskRoot));
        services.AddSingleton(sp =>
        {
            Tell(sp, notNumbers);
            return isOff && string.IsNullOrWhiteSpace(diskRoot)
                ? BackupHousekeeping.None()
                : new BackupHousekeeping(
                    sp.GetRequiredService<BackupSweep>(),
                    sp.GetService<BackupRenewal>(),
                    sp.GetRequiredService<TimeProvider>(),
                    LoggerOf<BackupHousekeeping>(sp));
        });
        if (isOff)
        {
            return services;
        }

        services.AddSingleton(sp => new BackupRun(
            options,
            diskRoot,
            sp.GetRequiredService<NpgsqlDataSource>(),
            sp.GetRequiredService<PostgresPurge>(),
            sp.GetRequiredService<BackupSweep>(),
            sp.GetRequiredService<TimeProvider>(),
            sp.GetRequiredService<BackupStatus>(),
            LoggerOf<BackupRun>(sp)));
        services.AddSingleton(sp => new BackupTrigger(
            sp.GetRequiredService<BackupRun>(),
            sp.GetRequiredService<BackupStatus>(),
            sp.GetRequiredService<TimeProvider>(),
            LoggerOf<BackupTrigger>(sp)));
        services.AddSingleton(sp => new BackupRenewal(
            options,
            diskRoot,
            sp.GetRequiredService<BackupTrigger>(),
            sp.GetRequiredService<TimeProvider>(),
            LoggerOf<BackupRenewal>(sp)));
        return services;
    }

    /// <summary>
    /// For an app that keeps its recipes elsewhere: no backup is made, but those from a time with PostgreSQL still go
    /// when they are too old. Without such a folder this is one look a day whether it is there.
    /// </summary>
    public static BackupHousekeeping SweepAlone(IServiceProvider app)
    {
        var configuration = app.GetRequiredService<IConfiguration>();
        var options = BackupOptionsReader.Read(configuration, out var notNumbers);
        Tell(app, notNumbers);
        var diskRoot = BackupDisk.Root(configuration, options);
        return string.IsNullOrWhiteSpace(diskRoot)
            ? BackupHousekeeping.None()
            : new BackupHousekeeping(
                Sweep(app, options, diskRoot), renewal: null, app.GetRequiredService<TimeProvider>(), LoggerOf<BackupHousekeeping>(app));
    }

    /// <summary>The names only: what somebody put into the wrong setting may be a secret.</summary>
    private static void Tell(IServiceProvider services, IReadOnlyList<string> notNumbers)
    {
        foreach (var setting in notNumbers)
        {
            LoggerOf<BackupHousekeeping>(services).LogError(
                "The setting {Setting} is not a whole number, so what depends on it does not work. Correct it in the app settings", setting);
        }
    }

    private static BackupSweep Sweep(IServiceProvider services, BackupOptions options, string diskRoot) =>
        new(
            options,
            diskRoot,
            services.GetRequiredService<TimeProvider>(),
            services.GetRequiredService<BackupStatus>(),
            LoggerOf<BackupSweep>(services));

    private static ILogger<T> LoggerOf<T>(IServiceProvider services) => services.GetService<ILogger<T>>() ?? NullLogger<T>.Instance;
}
