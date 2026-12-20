namespace RecipeVault.WebApi.Auth;

/// <summary>
/// The <c>Entra</c> configuration section: the Microsoft Entra External ID tenant whose tokens the
/// API accepts. Both <see cref="Authority"/> and <see cref="ClientId"/> must be set; otherwise no
/// bearer token is accepted at all.
/// </summary>
public sealed class EntraOptions
{
    public const string SectionName = "Entra";

    /// <summary>For example <c>https://{tenant}.ciamlogin.com/{tenantId}/v2.0</c>.</summary>
    public string? Authority { get; set; }

    /// <summary>The SPA's app registration (client) id; tokens for it, or for <c>api://{ClientId}</c>, are accepted.</summary>
    public string? ClientId { get; set; }

    /// <summary>Optional extra accepted audience, for an access token issued to a separate API registration.</summary>
    public string? ApiAudience { get; set; }

    /// <summary>
    /// The delegated scope the SPA requests for this API (scripts/setup-entra.ps1 creates it). A
    /// token must carry it in its space-separated <c>scp</c> claim: that is what makes it an
    /// access token for this API, rather than, say, the SPA's own ID token (whose audience is
    /// also the client id).
    /// </summary>
    public const string DefaultRequiredScope = "recipes.access";

    /// <summary>
    /// Overrides <see cref="DefaultRequiredScope"/>. A blank value does not switch the check off;
    /// it falls back to the default (see <see cref="EffectiveRequiredScope"/>).
    /// </summary>
    public string? RequiredScope { get; set; }

    public string EffectiveRequiredScope =>
        string.IsNullOrWhiteSpace(RequiredScope) ? DefaultRequiredScope : RequiredScope.Trim();

    public bool IsConfigured => !string.IsNullOrWhiteSpace(Authority) && !string.IsNullOrWhiteSpace(ClientId);

    public string NormalizedAuthority => (Authority ?? string.Empty).Trim().TrimEnd('/');

    /// <summary>The same set the original API accepted: client id, api://client id, and the API audience if set.</summary>
    public IReadOnlyList<string> AllowedAudiences
    {
        get
        {
            var audiences = new List<string>();
            var clientId = ClientId?.Trim();
            if (!string.IsNullOrEmpty(clientId))
            {
                audiences.Add(clientId);
                audiences.Add($"api://{clientId}");
            }

            var apiAudience = ApiAudience?.Trim();
            if (!string.IsNullOrEmpty(apiAudience))
            {
                audiences.Add(apiAudience);
            }

            return audiences;
        }
    }
}
