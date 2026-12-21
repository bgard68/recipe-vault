using RecipeVault.WebApi.Endpoints;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// CORS for the browser SPA, from <c>Cors:AllowedOrigins</c> only (an array, or one comma-separated
/// string). No origins configured means no cross-origin access, which is right for local
/// development behind the Vite proxy. A wildcard is accepted in Development only; anywhere else
/// it stops the app at startup rather than silently opening the API to every site.
/// </summary>
internal static class CorsSetup
{
    public static IServiceCollection AddRecipeVaultCors(
        this IServiceCollection services,
        IConfiguration configuration,
        IHostEnvironment environment)
    {
        var origins = ReadOrigins(configuration.GetSection("Cors:AllowedOrigins"));
        if (origins.Length == 0)
        {
            return services.AddCors();
        }

        var wildcard = origins.Contains("*");
        if (wildcard && !environment.IsDevelopment())
        {
            throw new InvalidOperationException(
                "Cors:AllowedOrigins contains '*', which is only allowed in Development. List the exact origins instead.");
        }

        return services.AddCors(cors => cors.AddDefaultPolicy(policy =>
        {
            if (wildcard)
            {
                policy.AllowAnyOrigin();
            }
            else
            {
                policy.WithOrigins(origins);
            }

            // If-Match makes an update or delete conditional on the version the client read.
            // Idempotency-Key lets the SPA make a create or import safe to retry: the API saves a
            // repeat of the same keyed request once and replays the first result (see
            // IdempotentRecipeService). The browser can read ETag (that version) and Retry-After
            // (how long to back off after a 429 or 503) only if they are exposed. Idempotent-Replayed
            // is not exposed: the SPA does not need it, and the exposed list is pinned by a test.
            // X-Confirm-Delete-All is the confirmation "delete all my data" requires (AccountEndpoints).
            policy.WithMethods("GET", "POST", "PUT", "DELETE")
                .WithHeaders("Authorization", "Content-Type", "If-Match", "Idempotency-Key", AccountEndpoints.ConfirmHeader)
                .WithExposedHeaders("ETag", "Retry-After")
                .SetPreflightMaxAge(TimeSpan.FromMinutes(10));
        }));
    }

    private static string[] ReadOrigins(IConfigurationSection section)
    {
        var children = section.GetChildren().ToList();
        var values = children.Count > 0
            ? children.Select(c => c.Value ?? string.Empty)
            : (section.Value ?? string.Empty).Split(',');

        return values
            .Select(v => v.Trim().TrimEnd('/'))
            .Where(v => v.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }
}
