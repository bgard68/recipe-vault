using System.Net;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// Two requests at the same moment. Writes are held in the database until both stand there, each past its own
/// reads, and then let go; which of them comes first is then up to the database, so each race is run several times.
/// </summary>
public sealed class RaceTests : IAsyncLifetime
{
    private const int Times = 8;

    private TestDatabase _database = null!;
    private PostgresApi _api = null!;

    public async Task InitializeAsync()
    {
        _database = await TestDatabase.CreateAsync();
        _api = await StartAsync(_database);
    }

    public async Task DisposeAsync()
    {
        _api.AssertLogsTellNothing();
        Assert.DoesNotContain(_api.Logs, r => r.Level >= Microsoft.Extensions.Logging.LogLevel.Warning);
        _api.Dispose();
        await _database.DisposeAsync();
    }

    /// <summary>Sends both, lets go once <paramref name="held"/> of them wait for the database, and gives the answers.</summary>
    private async Task<HttpResponseMessage[]> AtOnceAsync(Func<Task<HttpResponseMessage>> one, Func<Task<HttpResponseMessage>> other, int held = 2)
    {
        Task<HttpResponseMessage>[] both;
        await using (await _database.HoldWritesAsync())
        {
            both = [Task.Run(one), Task.Run(other)];
            await _database.UntilBlockedAsync(held);
        }

        return await Task.WhenAll(both);
    }

    private static HttpStatusCode[] Statuses(IEnumerable<HttpResponseMessage> answers) => [.. answers.Select(a => a.StatusCode).Order()];

    [Fact]
    public async Task Of_two_edits_of_one_version_one_is_saved_and_the_other_is_told()
    {
        for (var i = 0; i < Times; i++)
        {
            var (id, version) = await _api.CreateAsync(Alice);

            var answers = await AtOnceAsync(() => Edit("SECRET-A"), () => Edit("SECRET-B"));

            Assert.Equal([HttpStatusCode.OK, HttpStatusCode.PreconditionFailed], Statuses(answers));
            var saved = answers.Single(a => a.IsSuccessStatusCode);
            Assert.Equal(saved.ETag(), answers.Single(a => !a.IsSuccessStatusCode).ETag());
            Assert.Equal((await saved.JsonAsync()).Text("title"), (await _api.GetAsync($"/api/recipes/{id}", Alice)).Text("title"));

            Task<HttpResponseMessage> Edit(string title) => _api.SendAsync("PUT", $"/api/recipes/{id}", Alice, RecipeJson(title), ifMatch: version);
        }
    }

    /// <summary>As the web app's hearts and stars are sent: each changes its own field, and neither is lost.</summary>
    [Fact]
    public async Task Two_edits_without_a_version_of_different_fields_are_both_kept()
    {
        for (var i = 0; i < Times; i++)
        {
            var (id, _) = await _api.CreateAsync(Alice);

            var answers = await AtOnceAsync(() => Edit("""{"rating":5}"""), () => Edit("""{"favorite":true}"""));

            Assert.Equal([HttpStatusCode.OK, HttpStatusCode.OK], Statuses(answers));
            var recipe = await _api.GetAsync($"/api/recipes/{id}", Alice);
            Assert.Equal((5, true, "SECRET-TITLE"), (recipe.GetProperty("rating").GetInt32(), recipe.GetProperty("favorite").GetBoolean(), recipe.Text("title")));

            Task<HttpResponseMessage> Edit(string change) => _api.SendAsync("PUT", $"/api/recipes/{id}", Alice, change);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Of_two_deletes_one_deletes_and_one_copy_is_kept(bool withVersion)
    {
        for (var i = 0; i < Times; i++)
        {
            var (id, version) = await _api.CreateAsync(Alice, $"SECRET-{i}");

            var answers = await AtOnceAsync(Delete, Delete);

            Assert.Equal([HttpStatusCode.OK, HttpStatusCode.NotFound], Statuses(answers));
            var kept = (await _api.GetAsync("/api/deleted-recipes", Alice)).GetProperty("recipes").EnumerateArray();
            Assert.Single(kept, r => r.Text("recipeId") == id);

            Task<HttpResponseMessage> Delete() => _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice, ifMatch: withVersion ? version : null);
        }
    }

    /// <summary>Never both, and never a deleted recipe that the edit brings back.</summary>
    [Fact]
    public async Task Of_a_delete_and_an_edit_of_one_version_one_wins()
    {
        for (var i = 0; i < Times; i++)
        {
            var (id, version) = await _api.CreateAsync(Alice);

            var answers = await AtOnceAsync(
                () => _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice, ifMatch: version),
                () => _api.SendAsync("PUT", $"/api/recipes/{id}", Alice, RecipeJson("SECRET-EDITED"), ifMatch: version));

            var (deleted, edited) = (answers[0], answers[1]);
            var expected = deleted.IsSuccessStatusCode
                ? (HttpStatusCode.OK, HttpStatusCode.NotFound)
                : (HttpStatusCode.PreconditionFailed, HttpStatusCode.OK);
            Assert.Equal(expected, (deleted.StatusCode, edited.StatusCode));
            await _api.GetAsync($"/api/recipes/{id}", Alice, deleted.IsSuccessStatusCode ? HttpStatusCode.NotFound : HttpStatusCode.OK);
        }
    }

    /// <summary>A photo saved while its recipe is deleted must not be left without one.</summary>
    [Fact]
    public async Task A_photo_saved_beside_a_delete_leaves_no_picture_without_its_recipe()
    {
        for (var i = 0; i < Times; i++)
        {
            var (id, _) = await _api.CreateAsync(Alice);

            var answers = await AtOnceAsync(
                () => _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice),
                () => _api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo()));

            Assert.Equal(HttpStatusCode.OK, answers[0].StatusCode);
            Assert.Contains(answers[1].StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.NotFound });
            (await _api.SendAsync("DELETE", "/api/deleted-recipes", Alice, confirm: DeleteChosen)).EnsureSuccessStatusCode();
            Assert.Equal(0, await _database.ValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE data IS NOT NULL"));
        }
    }

    [Theory]
    [InlineData("/api/recipes", false)]
    [InlineData("/api/recipes/import", true)]
    public async Task One_key_sent_twice_at_once_saves_once(string url, bool import)
    {
        for (var i = 0; i < Times; i++)
        {
            var key = $"at-once-{import}-{i:0000}-key";
            var title = $"SECRET-{i}";
            var body = import ? $"[{RecipeJson(title)}]" : RecipeJson(title);

            var answers = await AtOnceAsync(Save, Save);

            // The second finds the first still running, or done.
            var second = answers.Where(a => a.StatusCode == HttpStatusCode.Conflict || a.Headers.Contains("Idempotent-Replayed"));
            Assert.Single(second);
            Assert.Contains(answers, a => a.StatusCode == HttpStatusCode.Created && !a.Headers.Contains("Idempotent-Replayed"));
            Assert.Single(await _api.TitlesAsync(Alice), title);

            using var later = await Save();
            await later.AssertStatusAsync(HttpStatusCode.Created);
            Assert.Equal("true", Assert.Single(later.Headers.GetValues("Idempotent-Replayed")));
            Assert.Single(await _api.TitlesAsync(Alice), title);

            Task<HttpResponseMessage> Save() => _api.SendAsync("POST", url, Alice, body, key: key);
        }
    }

    [Fact]
    public async Task Two_first_visits_at_once_add_the_samples_once_and_both_see_them()
    {
        for (var i = 0; i < Times; i++)
        {
            var user = $"SECRET-NEW-{i}";

            var answers = await AtOnceAsync(Visit, Visit);

            foreach (var answer in answers)
            {
                Assert.Equal(7, (await answer.JsonAsync()).GetProperty("recipes").GetArrayLength());
            }

            // The seven and the mark that they were given.
            Assert.Equal(8, await _database.CountAsync(user));

            Task<HttpResponseMessage> Visit() => _api.SendAsync("GET", "/api/recipes", user);
        }
    }

    /// <summary>Many at once, more than the app has connections: none fails and none is lost.</summary>
    [Fact]
    public async Task Forty_saves_at_once_are_all_saved()
    {
        var answers = await Task.WhenAll(Enumerable.Range(0, 40).Select(i => Task.Run(
            () => _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson($"SECRET-{i:00}")))));

        Assert.All(answers, a => Assert.Equal(HttpStatusCode.Created, a.StatusCode));
        Assert.Equal(47, (await _api.TitlesAsync(Alice)).Length);
    }
}
