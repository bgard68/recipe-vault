using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>The connection settings, which ones are refused, and the registration.</summary>
[Collection(PostgresCollection.Name)]
public sealed class SettingsTests(PostgresFixture fixture)
{
    private const string Safe = "Host=db.example.com;Database=d;Username=u;Password=SECRET;SSL Mode=VerifyFull;Channel Binding=Require";

    private static NpgsqlConnectionStringBuilder Settings(string connectionString) =>
        PostgresConnections.Settings(new PostgresOptions { ConnectionString = connectionString });

    [Fact]
    public void The_settings_hold_whatever_the_connection_string_says()
    {
        var settings = Settings(
            Safe + ";Maximum Pool Size=99;Minimum Pool Size=5;Keepalive=5;Include Error Detail=true;Log Parameters=true;Persist Security Info=true;Command Timeout=0");

        Assert.Equal((0, 10, 60, 0), (settings.MinPoolSize, settings.MaxPoolSize, settings.ConnectionIdleLifetime, settings.KeepAlive));
        Assert.Equal((false, false, false), (settings.IncludeErrorDetail, settings.LogParameters, settings.PersistSecurityInfo));
        Assert.Equal((SslMode.VerifyFull, ChannelBinding.Require), (settings.SslMode, settings.ChannelBinding));
        Assert.InRange(settings.CommandTimeout, 1, (int)PostgresCallLimit.MaxTime.TotalSeconds - 1);
        Assert.InRange(settings.CommandTimeout + settings.Timeout, 2, (int)PostgresCallLimit.MaxTime.TotalSeconds - 2);
    }

    [Theory]
    [InlineData("Options=-c search_path=elsewhere")]
    [InlineData("No Reset On Close=true")]
    [InlineData("Max Auto Prepare=20")]
    public void What_would_change_the_session_is_left_out(string setting)
    {
        var settings = Settings($"{Safe};{setting}");

        Assert.Equal((null, false, 0), (settings.Options, settings.NoResetOnClose, settings.MaxAutoPrepare));
    }

    /// <summary>On a real connection: no setting comes from the connection string, and none stays for the next call.</summary>
    [Fact]
    public async Task A_connection_starts_with_the_servers_settings_each_time_it_is_used()
    {
        await using var source = PostgresConnections.Create(new PostgresOptions
        {
            ConnectionString = fixture.Options.ConnectionString + ";Options=-c work_mem=77MB;No Reset On Close=true",
        });
        int first;
        await using (var connection = await source.OpenConnectionAsync())
        {
            first = connection.ProcessID;
            await using var show = new NpgsqlCommand("SHOW work_mem", connection);
            Assert.Equal("4MB", await show.ExecuteScalarAsync());
            await using var change = new NpgsqlCommand("SET work_mem = '88MB'", connection);
            await change.ExecuteNonQueryAsync();
        }

        await using var again = await source.OpenConnectionAsync();
        Assert.Equal(first, again.ProcessID);
        await using var showAgain = new NpgsqlCommand("SHOW work_mem", again);
        Assert.Equal("4MB", await showAgain.ExecuteScalarAsync());
    }

    [Theory]
    [InlineData("Host=db.example.com;Database=d;Username=u;Password=SECRET")]
    [InlineData("Host=db.example.com;Database=d;Username=u;Password=SECRET;SSL Mode=Require;Channel Binding=Require")]
    [InlineData("Host=db.example.com;Database=d;Username=u;Password=SECRET;SSL Mode=VerifyCA;Channel Binding=Require")]
    [InlineData("Host=db.example.com;Database=d;Username=u;Password=SECRET;SSL Mode=VerifyFull")]
    [InlineData("Host=127.0.0.1,db.example.com;Database=d;Username=u;Password=SECRET")]
    [InlineData("Host=localhost.example.com;Database=d;Username=u;Password=SECRET")]
    [InlineData("Host=db.example.com;Password=SECRET")]
    [InlineData("postgresql://u:SECRET@db.example.com/d?sslmode=require")]
    [InlineData("SECRET")]
    [InlineData("SECRET=1")]
    [InlineData("Host=db.example.com;Port=SECRET")]
    [InlineData("")]
    public void Settings_that_are_weaker_or_unreadable_are_refused_without_repeating_them(string connectionString)
    {
        var refused = Assert.Throws<InvalidOperationException>(() => Settings(connectionString));

        Assert.StartsWith("Postgres:ConnectionString ", refused.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("SECRET", refused.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("::1")]
    [InlineData("localhost")]
    public void This_machine_needs_no_encryption(string host) =>
        Assert.Equal(host, Settings($"Host={host};Database=d;Username=u;Password=p").Host);

    [Fact]
    public async Task The_registered_stores_work_together()
    {
        await using var services = new ServiceCollection()
            .AddSingleton(TimeProvider.System)
            .AddPostgresStores(fixture.Options)
            .BuildServiceProvider(new ServiceProviderOptions { ValidateOnBuild = true, ValidateScopes = true });
        var user = TestRecipes.NewUserId("services");

        await services.GetRequiredService<IRecipeRepository>().UpsertAsync(TestRecipes.Make(user, "r-1"), default);

        Assert.Single((await services.GetRequiredService<IRecipePageReader>().ReadPageAsync(user, RecipeQuery.None, 5, null, default))!.Recipes);
        Assert.Equal(0, await services.GetRequiredService<IRecipePhotoStore>().CountAsync(user, default));
        Assert.Null(await services.GetRequiredService<IUserDocumentStore>().GetAsync<MealPlan>(user, "meal-plan", default));
        Assert.Equal(1, await services.GetRequiredService<IRecipeEraser>().DeleteAllRecipesAsync(user, default));
    }
}
