using RecipeVault.Application.Idempotency;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The Idempotency-Key rules: which keys are accepted, and what is derived from one.</summary>
public sealed class IdempotencyKeyTests
{
    [Theory]
    [InlineData("test-key-aaaaaaaa")] // 16, the shortest
    [InlineData("00000000-0000-4000-8000-000000000001")] // crypto.randomUUID()
    [InlineData("abababababababababababababababab")] // the web client's hex fallback
    [InlineData("A_b-C_d-E_f-G_h-")]
    [InlineData("1234567890123456789012345678901234567890123456789012345678901234")] // 64, the longest
    public void Accepts_16_to_64_letters_digits_dashes_and_underscores(string key) =>
        Assert.True(IdempotencyKey.IsValid(key));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0123456789abcde")] // 15
    [InlineData("12345678901234567890123456789012345678901234567890123456789012345")] // 65
    [InlineData("has spaces in it, sixteen+")]
    [InlineData("\"0123456789abcdef\"")] // quotes are the header's business, not the key's
    [InlineData("0123456789abcdef\n")]
    [InlineData("0123456789abcdef\r\nX-Injected: 1")]
    [InlineData("0123456789abcdé")]
    [InlineData("0123456789abcdef/../x")]
    public void Refuses_anything_else(string? key) => Assert.False(IdempotencyKey.IsValid(key));

    [Fact]
    public void Record_id_is_prefixed_hex_sha256_and_never_contains_the_key()
    {
        const string key = "00000000-0000-4000-8000-000000000001";
        var id = IdempotencyKey.RecordId("user-1", IdempotentOperation.Create, key);

        Assert.StartsWith(IdempotencyKey.RecordIdPrefix, id);
        Assert.Matches("^idem-[0-9a-f]{64}$", id);
        Assert.DoesNotContain(key, id);
        Assert.Equal(id, IdempotencyKey.RecordId("user-1", IdempotentOperation.Create, key));
    }

    [Fact]
    public void Record_id_is_scoped_by_user_and_operation()
    {
        const string key = "test-key-aaaaaaaa";
        var ids = new[]
        {
            IdempotencyKey.RecordId("user-1", IdempotentOperation.Create, key),
            IdempotencyKey.RecordId("user-2", IdempotentOperation.Create, key),
            IdempotencyKey.RecordId("user-1", IdempotentOperation.Import, key),
            IdempotencyKey.RecordId("user-1", IdempotentOperation.Create, "test-key-aaaaaaaA"),
        };

        Assert.Equal(ids.Length, ids.Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public void Request_hash_is_the_same_for_equal_input_and_differs_for_any_change()
    {
        var a = IdempotencyKey.RequestHash(new RecipeInput(Title: "Soup", Tags: ["hot"]));
        var same = IdempotencyKey.RequestHash(new RecipeInput(Title: "Soup", Tags: ["hot"]));
        var other = IdempotencyKey.RequestHash(new RecipeInput(Title: "Soup", Tags: ["cold"]));

        Assert.Matches("^[0-9a-f]{64}$", a);
        Assert.Equal(a, same);
        Assert.NotEqual(a, other);
    }

    [Fact]
    public void Id_sequence_is_deterministic_distinct_and_version_8_guids()
    {
        const string key = "test-key-aaaaaaaa";
        var first = IdempotencyKey.IdSequence("user-1", IdempotentOperation.Import, key, "hash");
        var again = IdempotencyKey.IdSequence("user-1", IdempotentOperation.Import, key, "hash");

        var ids = Enumerable.Range(0, 5).Select(_ => first()).ToList();
        var repeat = Enumerable.Range(0, 5).Select(_ => again()).ToList();

        Assert.Equal(ids, repeat);
        Assert.Equal(ids.Count, ids.Distinct(StringComparer.Ordinal).Count());
        Assert.All(ids, id =>
        {
            Assert.True(Guid.TryParse(id, out var guid));
            Assert.Equal(8, guid.Version);
            Assert.Equal(id, guid.ToString());
        });
    }

    [Fact]
    public void Id_sequence_differs_by_user_operation_key_and_request()
    {
        const string key = "test-key-aaaaaaaa";
        var firstIds = new[]
        {
            IdempotencyKey.IdSequence("user-1", IdempotentOperation.Create, key, "hash")(),
            IdempotencyKey.IdSequence("user-2", IdempotentOperation.Create, key, "hash")(),
            IdempotencyKey.IdSequence("user-1", IdempotentOperation.Import, key, "hash")(),
            IdempotencyKey.IdSequence("user-1", IdempotentOperation.Create, "0123456789abcdeX", "hash")(),
            IdempotencyKey.IdSequence("user-1", IdempotentOperation.Create, key, "other-hash")(),
        };

        Assert.Equal(firstIds.Length, firstIds.Distinct(StringComparer.Ordinal).Count());
    }
}
