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
