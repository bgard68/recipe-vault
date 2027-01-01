using System.Text.Json.Serialization;
using Azure.Core;
using Azure.Identity;
using RecipeVault.Application.Account;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Endpoints;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

var builder = WebApplication.CreateBuilder(args);

// One credential for every Azure service (Cosmos DB, Application Insights): the managed identity
// in Azure, the developer's az login locally. No keys. PostgreSQL, which is not an Azure service
// here, is the one exception: its connection string holds a password (PostgresOptions).
TokenCredential credential = new DefaultAzureCredential();
builder.Services.AddSingleton(credential);

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<RecipeService>();
builder.Services.AddSingleton<IdempotentRecipeService>();
builder.Services.AddSingleton<RecipePageService>();
builder.Services.AddSingleton<UserDataService>();
builder.Services.AddRecipeVaultSharing();
builder.Services.AddRecipeVaultPhotos();
builder.Services.AddRecipeVaultPublishing();
builder.Services.AddRecipeVaultDeletedRecipes();
builder.Services.AddSingleton(UserDocumentKinds.MealPlan);
builder.Services.AddSingleton(UserDocumentKinds.ShoppingList);
builder.Services.AddSingleton(typeof(UserDocumentService<,>));
builder.Services.AddInfrastructure(Path.Combine(builder.Environment.ContentRootPath, ".data", "recipes.json"));

builder.Services.AddRecipeVaultAuthentication();
builder.Services.AddRecipeVaultAuthorization();
builder.Services.AddRecipeVaultCors(builder.Configuration, builder.Environment);
builder.Services.AddRecipeVaultTelemetry(builder.Configuration, credential);
builder.Services.AddRecipeVaultRateLimiting();
builder.Services.AddRecipeVaultDailyByteBudget();
builder.Services.AddRecipeVaultCompression();
builder.Services.AddRecipeVaultStoreCheck();
builder.Services.AddRecipeVaultDatabaseUsage();

// Errors use the API's own { "error": "..." } shape; ProblemDetails is deliberately not registered.
builder.Services.ConfigureHttpJsonOptions(json =>
    json.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull);

var app = builder.Build();

// Chooses the stores (recipes, Idempotency-Key records, share links, meal plan and shopping list, photos,
// public recipes, deleted recipes) now rather than on the first request, so a hosted instance without a
// database configured fails to start (DatabaseSelection, and AddInfrastructure, which refuses the local
// file on App Service) instead of looking healthy until someone saves a recipe. Built through the
// Application's services, which between them hold every store: WebApi never takes a store port itself
// (ApplicationPortArchitectureTests).
app.Services.GetRequiredService<IdempotentRecipeService>();
app.Services.GetRequiredService<RecipePageService>();
app.Services.GetRequiredService<UserDataService>();
app.Services.GetRequiredService<RecipePhotoService>();
app.Services.GetRequiredService<PublicationService>();
app.Services.GetRequiredService<DeletedRecipeService>();

if (AppServiceHost.IsHosted(app.Configuration) && app.Services.GetRequiredService<DatabaseChoice>().IsAssumed)
{
    app.Logger.LogWarning(
        "Database:Provider is not set, so Cosmos DB is used because Cosmos:Endpoint is set. Set Database:Provider in the app settings.");
}

if (app.Services.GetRequiredService<LocalDevAuthGate>().IsEnabled)
{
    app.Logger.LogWarning(
        "Local development sign-in bypass is ON: every request without a bearer token is signed in as the local dev user.");
}

// First, so it counts every answer towards the day's bytes, as sent: errors and compression included.
app.UseRecipeVaultByteMeter();

// Outside everything else, so every response carries the header, the generic 500 below included.
app.UseRecipeVaultSecurityHeaders();

// Before the rest, so it wraps everything below: anything that throws becomes a logged, generic 500.
app.UseRecipeVaultExceptionHandler();

// JSON responses compressed when the caller asks (see CompressionSetup, including why BREACH
// does not apply). Inside the exception handler, which then writes its generic 500 uncompressed;
// ahead of everything else that writes a body, the rate limiter's 429 included.
app.UseRecipeVaultCompression();

// API responses are per-user data: never stored by browsers or shared caches. Except what an endpoint
// answers the same for everybody and says so (see PublicCacheControl).
app.Use((context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        context.Response.OnStarting(() =>
        {
            context.Response.Headers.CacheControl = PublicCacheControl.For(context);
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

// Now that the user and the address are known: a 429 once their bytes for the day, or the whole
// app's, are spent (see DailyByteBudgetSetup).
app.UseRecipeVaultDailyByteBudget();

// Sign-in required unless an endpoint is marked AllowAnonymous (see AuthorizationSetup).
app.UseAuthorization();

// With PostgreSQL only: a caller's reads, and later saves, are refused once that caller has read much from the
// database today, and for everybody photos, then lists, then shared links once the day's reads are used up.
// What is marked NeverRefused never is (see CallerTraffic and DatabaseTraffic).
app.UseRecipeVaultDatabaseTrafficLimit();

app.MapHealthAndAuthEndpoints();
app.MapRecipeEndpoints();
app.MapDeletedRecipeEndpoints();
app.MapPhotoEndpoints();
app.MapSharingEndpoints();
app.MapPublicationEndpoints();
app.MapPublicRecipeEndpoints();
app.MapAccountEndpoints();
app.MapKitchenEndpoints();

app.Run();

/// <summary>Exposed for the API tests (WebApplicationFactory).</summary>
public partial class Program;
