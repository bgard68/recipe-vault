#Requires -Version 7.2
#Requires -Modules Microsoft.Graph.Authentication
<#
.SYNOPSIS
    Sets up sign-in for RecipeVault in a Microsoft Entra External ID tenant: the app
    registration, its API scope and admin consent, and the sign-up/sign-in user flow.

.DESCRIPTION
    Run once after creating the external tenant (scripts/new-entra-tenant.ps1, or the
    portal), and again whenever a
    redirect URI is added (for example the Static Web App's address after the first
    deploy). Every value is discovered from the tenant; nothing is hardcoded, and the
    script is safe to re-run: it updates what exists instead of creating duplicates.

    What it creates, in the external tenant only:
      * One app registration that is both the single-page app and the API it calls:
        SPA redirect URIs, Application ID URI api://<client-id>, scope recipes.access,
        v2 access tokens. No client secret and no certificate - the SPA uses PKCE.
      * Its service principal, and tenant-wide (admin) consent for recipes.access,
        openid and offline_access, so users are not asked to consent.
      * A sign-up/sign-in user flow (email and password, collecting a display name),
        linked to the app.

    SECRETS: there are none. The values it prints - tenant id, client id, authority
    URL and scope - are public identifiers that end up in the browser bundle anyway.
    With -WriteEnvFile they go into the repository's .env, which git ignores; the
    script checks that before writing.

    Sign-in uses the Microsoft Graph PowerShell module because the Azure CLI's Graph
    token does not carry EventListener.ReadWrite.All, which creating a user flow needs.
    The first run asks you, as the tenant's admin, to consent to the scopes below.

.PARAMETER TenantId
    The external tenant's id (Entra admin center > Overview, while in that tenant).

.PARAMETER AppName
    Display name of the app registration. Default: RecipeVault.

.PARAMETER RedirectUri
    Site addresses that may sign users in. Each one is registered as
    <address>/redirect.html, MSAL 5's redirect bridge page. Pass the Static Web App URL
    after the first deploy. None is registered by default.

.PARAMETER IncludeLocalhostRedirect
    Also register http://localhost:5173, the local web dev server, so you can sign in while
    developing. Off by default: the live site uses this same app registration, and with a
    localhost address registered, sign-in results can also be sent to whatever listens on that
    port of the user's own computer.

    Leaving it out does not remove a localhost address that is already registered. The
    script never removes one by itself, since someone may be using it; it lists what it
    finds and prints the steps to remove it by hand.

.PARAMETER UserFlowName
    Display name of the user flow. Default: RecipeVault sign-up and sign-in.

.PARAMETER UseDeviceCode
    Sign in with a code entered at https://login.microsoft.com/device instead of a
    sign-in window. Use it when the window does not appear, as happens in terminals
    embedded in other apps.

.PARAMETER WriteEnvFile
    Write the VITE_ENTRA_* values into .env at the repository root (git-ignored),
    keeping any other lines already there.

.EXAMPLE
    ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -WhatIf
    ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -WriteEnvFile
    ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -RedirectUri https://<swa-host>
    ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -IncludeLocalhostRedirect
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)]
    [guid]$TenantId,

    [ValidateNotNullOrEmpty()]
    [string]$AppName = 'RecipeVault',

    [ValidatePattern('^(https://[^\s/]+|http://localhost(:\d+)?)/?$')]
    [string[]]$RedirectUri = @(),

    [switch]$IncludeLocalhostRedirect,

    [ValidateNotNullOrEmpty()]
    [string]$UserFlowName = 'RecipeVault sign-up and sign-in',

    [switch]$WriteEnvFile,

    [switch]$UseDeviceCode
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ScopeName = 'recipes.access'
$GraphAppId = '00000003-0000-0000-c000-000000000000'
$LocalRedirectUri = 'http://localhost:5173'
$RepoRoot = Split-Path -Parent $PSScriptRoot

. (Join-Path $PSScriptRoot 'common.ps1')

function Invoke-Graph {
    <# A Graph v1.0 call with a JSON body. Errors are not caught: a failed call stops the script. #>
    param(
        [Parameter(Mandatory)][ValidateSet('GET', 'POST', 'PATCH')][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [object]$Body
    )
    $request = @{ Method = $Method; Uri = "https://graph.microsoft.com/v1.0/$Path"; OutputType = 'PSObject' }
    if ($null -ne $Body) {
        $request.Body = $Body | ConvertTo-Json -Depth 20 -Compress
        $request.ContentType = 'application/json'
    }
    Invoke-MgGraphRequest @request
}

function ConvertTo-ODataLiteral {
    <# Quotes a value for an OData $filter: a single quote is doubled. #>
    param([Parameter(Mandatory)][string]$Value)
    "'" + $Value.Replace("'", "''") + "'"
}

# ------------------------------------------------------------------ sign in
Write-Step 'Sign in to the external tenant'
$scopes = @(
    'User.Read'                              # read the tenant (organization)
    'Application.ReadWrite.All'              # app registration and service principals
    'DelegatedPermissionGrant.ReadWrite.All' # tenant-wide consent
    'EventListener.ReadWrite.All'            # the user flow and its app link
)
Connect-MgGraph -TenantId $TenantId -Scopes $scopes -ContextScope Process -NoWelcome -UseDeviceCode:$UseDeviceCode
Write-Ok "signed in as $((Get-MgContext).Account)"

$organization = (Invoke-Graph GET 'organization?$select=id,displayName,tenantType,verifiedDomains').value[0]
if ($organization.tenantType -ne 'CIAM') {
    throw "Tenant $TenantId is a '$($organization.tenantType)' tenant, not an External ID ('CIAM') tenant. " +
        'Create an external tenant in the Entra admin center first (Manage tenants > Create > External).'
}
$initialDomain = ($organization.verifiedDomains | Where-Object { $_.isInitial }).name
$subdomain = $initialDomain -replace '\.onmicrosoft\.com$', ''
Write-Ok "external tenant '$($organization.displayName)' ($initialDomain)"

# --------------------------------------------------------- app registration
Write-Step "App registration '$AppName'"
# Each site signs in through its redirect bridge page (redirect.html, MSAL 5). The bare site
# address was the redirect URI before MSAL 5; it is no longer used, so it is removed for the
# sites this run was asked to register.
$siteOrigins = @($RedirectUri | ForEach-Object { $_.TrimEnd('/') })
if ($IncludeLocalhostRedirect) { $siteOrigins += $LocalRedirectUri }
$redirects = @($siteOrigins | ForEach-Object { "$_/redirect.html" })

$app = (Invoke-Graph GET "applications?`$filter=displayName eq $(ConvertTo-ODataLiteral $AppName)").value | Select-Object -First 1
if (-not $app) {
    $scopeId = [guid]::NewGuid().ToString()
    $newApp = @{
        displayName    = $AppName
        signInAudience = 'AzureADMyOrg'
        spa            = @{ redirectUris = @($redirects | Sort-Object -Unique) }
        api            = @{
            requestedAccessTokenVersion = 2
            oauth2PermissionScopes      = @(@{
                    id                      = $scopeId
                    value                   = $ScopeName
                    type                    = 'User'
                    isEnabled               = $true
                    adminConsentDisplayName = 'Access your recipes'
                    adminConsentDescription = 'Lets RecipeVault read and change your recipes.'
                    userConsentDisplayName  = 'Access your recipes'
                    userConsentDescription  = 'Lets RecipeVault read and change your recipes.'
                })
        }
    }
    if ($PSCmdlet.ShouldProcess($AppName, 'create app registration')) {
        $app = Invoke-Graph POST 'applications' $newApp
        Write-Ok "created, client id $($app.appId)"
    } else {
        Write-Info 'would create it with the redirect URIs and the recipes.access scope'
    }
} else {
    Write-Ok "exists, client id $($app.appId)"
    # Filtered: an app registered without any address yet has none to compare.
    $existing = @($app.spa.redirectUris | Where-Object { $_ })
    $obsolete = @($existing | Where-Object { $_.TrimEnd('/') -in $siteOrigins })
    $merged = @(@($existing | Where-Object { $_ -and $_ -notin $obsolete }) + $redirects | Sort-Object -Unique)
    $missing = @($merged | Where-Object { $_ -notin $existing })
    if (($missing.Count -gt 0 -or $obsolete.Count -gt 0) -and
        $PSCmdlet.ShouldProcess($AppName, "set redirect URIs to $($merged -join ', ')")) {
        Invoke-Graph PATCH "applications/$($app.id)" @{ spa = @{ redirectUris = $merged } } | Out-Null
        if ($missing.Count -gt 0) { Write-Ok "added redirect URIs: $($missing -join ', ')" }
        if ($obsolete.Count -gt 0) { Write-Ok "removed redirect URIs no longer used: $($obsolete -join ', ')" }
    }
    # Never removed here: someone may be signing in through it. Say so, and how to remove it.
    $localhostLeft = @($merged | Where-Object { $_ -match '^https?://(localhost|127\.0\.0\.1)([:/]|$)' -and $_ -notin $redirects })
    if ($localhostLeft.Count -gt 0) {
        Write-Info "already registered and left in place, though this run did not ask for it: $($localhostLeft -join ', ')"
        Write-Info 'If nobody develops against this app registration, remove it by hand: Microsoft Entra admin'
        Write-Info "center, in this external tenant > App registrations > '$AppName' > Authentication > Redirect URI"
        Write-Info 'configuration > Single-page application > delete that address > save. Signing in from it stops working.'
    }
    if (-not ($app.api.oauth2PermissionScopes | Where-Object { $_.value -eq $ScopeName })) {
        throw "The existing app '$AppName' has no '$ScopeName' scope. Add it under Expose an API, " +
            'or delete the app registration and re-run this script to recreate it.'
    }
}

if (-not $app) {
    Write-Step 'Stopping here: -WhatIf, and the app registration does not exist yet'
    return
}

$scopeId = ($app.api.oauth2PermissionScopes | Where-Object { $_.value -eq $ScopeName }).id
$identifierUri = "api://$($app.appId)"

$graphSp = Invoke-Graph GET "servicePrincipals(appId='$GraphAppId')?`$select=id,oauth2PermissionScopes"
$graphScopeIds = @('openid', 'offline_access') | ForEach-Object {
    $name = $_
    ($graphSp.oauth2PermissionScopes | Where-Object { $_.value -eq $name }).id
}

$wanted = @{
    identifierUris         = @($identifierUri)
    api                    = @{ requestedAccessTokenVersion = 2 }
    requiredResourceAccess = @(
        @{ resourceAppId = $app.appId; resourceAccess = @(@{ id = $scopeId; type = 'Scope' }) }
        @{ resourceAppId = $GraphAppId; resourceAccess = @($graphScopeIds | ForEach-Object { @{ id = $_; type = 'Scope' } }) }
    )
}
if ($PSCmdlet.ShouldProcess($AppName, "set $identifierUri, v2 tokens and the permissions it requests")) {
    Invoke-Graph PATCH "applications/$($app.id)" $wanted | Out-Null
    Write-Ok "Application ID URI $identifierUri, v2 access tokens, requests $ScopeName + openid + offline_access"
}

# ------------------------------------------------------- service principal
Write-Step 'Service principal and admin consent'
$appSp = (Invoke-Graph GET "servicePrincipals?`$filter=appId eq '$($app.appId)'").value | Select-Object -First 1
if (-not $appSp -and $PSCmdlet.ShouldProcess($AppName, 'create service principal')) {
    $appSp = Invoke-Graph POST 'servicePrincipals' @{ appId = $app.appId }
    Write-Ok 'created service principal'
} elseif ($appSp) {
    Write-Ok 'service principal exists'
}

if ($appSp) {
    $grants = @(
        @{ resourceId = $appSp.id; scope = $ScopeName }
        @{ resourceId = $graphSp.id; scope = 'openid offline_access' }
    )
    foreach ($grant in $grants) {
        $filter = "clientId eq '$($appSp.id)' and resourceId eq '$($grant.resourceId)' and consentType eq 'AllPrincipals'"
        $existing = (Invoke-Graph GET "oauth2PermissionGrants?`$filter=$filter").value | Select-Object -First 1
        if ($existing -and $existing.scope -eq $grant.scope) {
            Write-Ok "consent for '$($grant.scope)' in place"
        } elseif ($existing -and $PSCmdlet.ShouldProcess($AppName, "update consent to '$($grant.scope)'")) {
            Invoke-Graph PATCH "oauth2PermissionGrants/$($existing.id)" @{ scope = $grant.scope } | Out-Null
            Write-Ok "updated consent to '$($grant.scope)'"
        } elseif (-not $existing -and $PSCmdlet.ShouldProcess($AppName, "grant tenant-wide consent for '$($grant.scope)'")) {
            Invoke-Graph POST 'oauth2PermissionGrants' @{
                clientId    = $appSp.id
                consentType = 'AllPrincipals'
                resourceId  = $grant.resourceId
                scope       = $grant.scope
            } | Out-Null
            Write-Ok "granted tenant-wide consent for '$($grant.scope)'"
        }
    }
}

# ---------------------------------------------------------------- user flow
Write-Step "User flow '$UserFlowName'"
$flows = @((Invoke-Graph GET 'identity/authenticationEventsFlows').value)
$flow = $flows | Where-Object { $_.displayName -eq $UserFlowName } | Select-Object -First 1
if (-not $flow) {
    $newFlow = @{
        '@odata.type'               = '#microsoft.graph.externalUsersSelfServiceSignUpEventsFlow'
        displayName                 = $UserFlowName
        onInteractiveAuthFlowStart  = @{
            '@odata.type'   = '#microsoft.graph.onInteractiveAuthFlowStartExternalUsersSelfServiceSignUp'
            isSignUpAllowed = $true
        }
        onAuthenticationMethodLoadStart = @{
            '@odata.type'     = '#microsoft.graph.onAuthenticationMethodLoadStartExternalUsersSelfServiceSignUp'
            identityProviders = @(@{ id = 'EmailPassword-OAUTH' })
        }
        onAttributeCollection       = @{
            '@odata.type'           = '#microsoft.graph.onAttributeCollectionExternalUsersSelfServiceSignUp'
            attributes              = @(
                @{ id = 'email'; displayName = 'Email Address'; userFlowAttributeType = 'builtIn'; dataType = 'string' }
                @{ id = 'displayName'; displayName = 'Display Name'; userFlowAttributeType = 'builtIn'; dataType = 'string' }
            )
            attributeCollectionPage = @{
                views = @(@{
                        inputs = @(
                            @{ attribute = 'email'; label = 'Email Address'; inputType = 'text'; hidden = $true; editable = $false; writeToDirectory = $true; required = $true }
                            @{ attribute = 'displayName'; label = 'Display Name'; inputType = 'text'; hidden = $false; editable = $true; writeToDirectory = $true; required = $false }
                        )
                    })
            }
        }
    }
    if ($PSCmdlet.ShouldProcess($UserFlowName, 'create user flow (email and password)')) {
        $flow = Invoke-Graph POST 'identity/authenticationEventsFlows' $newFlow
        Write-Ok 'created (email and password, collects a display name)'
    }
} else {
    Write-Ok 'exists'
}

if ($flow) {
    $linked = @((Invoke-Graph GET "identity/authenticationEventsFlows/$($flow.id)/conditions/applications/includeApplications").value)
    if ($linked | Where-Object { $_.appId -eq $app.appId }) {
        Write-Ok "linked to $AppName"
    } elseif ($PSCmdlet.ShouldProcess($UserFlowName, "link to $AppName")) {
        # An app can be linked to one user flow only; Graph rejects the call if another flow has it.
        Invoke-Graph POST "identity/authenticationEventsFlows/$($flow.id)/conditions/applications/includeApplications" @{
            '@odata.type' = '#microsoft.graph.authenticationConditionApplication'
            appId         = $app.appId
        } | Out-Null
        Write-Ok "linked to $AppName"
    }
}

# ------------------------------------------------------------------ results
$values = [ordered]@{
    VITE_ENTRA_CLIENT_ID       = $app.appId
    VITE_ENTRA_AUTHORITY       = "https://$subdomain.ciamlogin.com/$TenantId/v2.0"
    VITE_ENTRA_KNOWN_AUTHORITY = "$subdomain.ciamlogin.com"
    VITE_ENTRA_API_SCOPE       = "$identifierUri/$ScopeName"
}

Write-Step 'Values (public identifiers, not secrets)'
$values.GetEnumerator() | ForEach-Object { Write-Info "$($_.Key)=$($_.Value)" }

if ($WriteEnvFile) {
    $envPath = Join-Path $RepoRoot '.env'
    & git -C $RepoRoot check-ignore -q -- '.env'
    if ($LASTEXITCODE -ne 0) {
        throw ".env is not git-ignored in $RepoRoot, so it is not written. Add it to .gitignore first."
    }

    # Keep every other line, and the file's own line endings (CRLF unless it already uses LF).
    $newline = "`r`n"
    $lines = @()
    if (Test-Path $envPath) {
        $text = [System.IO.File]::ReadAllText($envPath)
        if ($text -notmatch "`r`n" -and $text -match "`n") { $newline = "`n" }
        $lines = @($text -split "`r?`n" | Where-Object { $_ -notmatch '^VITE_ENTRA_(CLIENT_ID|AUTHORITY|KNOWN_AUTHORITY|API_SCOPE)=' })
        while ($lines.Count -gt 0 -and $lines[-1] -eq '') { $lines = @($lines | Select-Object -SkipLast 1) }
    }
    $lines += $values.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }

    if ($PSCmdlet.ShouldProcess($envPath, 'write VITE_ENTRA_* values')) {
        [System.IO.File]::WriteAllText($envPath, ($lines -join $newline) + $newline, [System.Text.UTF8Encoding]::new($false))
        Write-Ok "wrote $envPath (git-ignored)"
    }
}

Write-Step 'Next'
if ($IncludeLocalhostRedirect) {
    Write-Info "Local sign-in test: restart the web dev server, open $LocalRedirectUri and sign up."
} else {
    Write-Info "Local sign-in test (optional): this run did not register $LocalRedirectUri. To allow it, re-run"
    Write-Info 'this script with -IncludeLocalhostRedirect; it is added to the same app registration the live site uses.'
}
Write-Info 'Azure: sign back in to your subscription (az login), then run ./scripts/provision-azure.ps1'
Write-Info 'After the first deploy: re-run this script with -RedirectUri <the Static Web App URL>.'
