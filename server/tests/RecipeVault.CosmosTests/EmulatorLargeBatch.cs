namespace RecipeVault.CosmosTests;

/// <summary>
/// Marks a test whose large transactional batch (about 100 documents, or close to the 2 MB limit)
/// the Linux emulator sometimes cuts off mid-request on GitHub's runners: "response ended
/// prematurely": 7 failures in 6 of 20 runs of the second Cosmos DB soak (2026-12-21; 5 of the
/// under-limit test, 2 of the cap test), with nothing in the emulator's log. We found no change
/// on our side that prevents it.
/// <para>
/// The owner chose (2026-12-21) to keep these tests out of CI's blocking Cosmos DB check. They
/// still run, unchanged, in CI's non-blocking large-batch check, in the soak workflow and in a
/// plain local run (scripts/cosmos-tests-in-batches.sh runs every test unless told otherwise).
/// What they protect is also covered, without the emulator, by tests that do block: the recipe
/// cap (RecipeLimitTests, RecipeLimitEndpointTests) and the batch size check (RecipeBatchLimitTests).
/// </para>
/// </summary>
public static class EmulatorLargeBatch
{
    public const string Trait = "EmulatorLargeBatch";

    public const string Value = "true";
}
