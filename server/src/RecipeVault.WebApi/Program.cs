using System.Text.Json.Serialization;
using Azure.Core;
using Azure.Identity;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Endpoints;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

var builder = WebApplication.CreateBuilder(args);

// One credential for every Azure service (Cosmos DB, Application Insights): the managed identity
// in Azure, the developer's az login locally. No keys or connection secrets anywhere.
TokenCredential credential = new DefaultAzureCredential();
builder.Services.AddSingleton(credential);

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<RecipeService>();
builder.Services.AddSingleton<IdempotentRecipeService>();
builder.Services.AddInfrastructure(Path.Combine(builder.Environment.ContentRootPath, ".data", "recipes.json"));

builder.Services.AddRecipeVaultAuthentication();
builder.Services.AddRecipeVaultAuthorization();
builder.Services.AddRecipeVaultCors(builder.Configuration, builder.Environment);
builder.Services.AddRecipeVaultTelemetry(builder.Configuration, credential);
builder.Services.AddRecipeVaultRateLimiting();

// Errors use the API's own { "error": "..." } shape; ProblemDetails is deliberately not registered.
builder.Services.ConfigureHttpJsonOptions(json =>
    json.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull);

var app = builder.Build();

if (app.Services.GetRequiredService<LocalDevAuthGate>().IsEnabled)
{
    app.Logger.LogWarning(
        "Local development sign-in bypass is ON: every request without a bearer token is signed in as the local dev user.");
}

// First, so it wraps everything below: anything that throws becomes a logged, generic 500.
app.UseRecipeVaultExceptionHandler();

// API responses are per-user data: never stored by browsers or shared caches.
app.Use((context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        context.Response.OnStarting(() =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Task.CompletedTask;
        });
    }

    return next(context);
});

app.UseCors();

// After CORS, so preflights are answered without spending a budget and a 429 still carries the
// CORS headers the browser needs to read it; before authentication, so a flood is refused
// before any token is checked (see RateLimitingSetup).
app.UseRecipeVaultRateLimiting();

app.UseAuthentication();

// After authentication, which identifies the user: the same budgets per signed-in user, so one
// account spread over many addresses is bounded too. Anonymous requests skip it.
app.UseRecipeVaultPerUserRateLimiting();

// Sign-in required unless an endpoint is marked AllowAnonymous (see AuthorizationSetup).
app.UseAuthorization();

app.MapHealthAndAuthEndpoints();
app.MapRecipeEndpoints();

app.Run();

/// <summary>Exposed for the API tests (WebApplicationFactory).</summary>
public partial class Program;
