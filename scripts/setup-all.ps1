#Requires -Version 7.2
<#
.SYNOPSIS
    Sets up RecipeVault from nothing, start to finish: the External ID tenant, sign-in,
    the Azure resources and the GitHub deploy configuration.

.DESCRIPTION
    Runs the other scripts in order, passing each one's results to the next:
      1. new-entra-tenant.ps1  creates the External ID tenant (skipped with -TenantId).
      2. setup-entra.ps1       app registration, API scope, consent and user flow in that
                               tenant, and the VITE_ENTRA_* values into the git-ignored .env.
      3. provision-azure.ps1   deploys infra/main.bicep and sets GitHub variables and secrets.
      4. setup-entra.ps1       again, adding the Static Web App's address as a redirect URI.

    Before you run it:
      * az login, to the tenant that holds your Azure subscription.
      * gh auth login, with access to this repository.
      * The repository has a 'production' environment, limited to the main branch.
      * Install-Module Microsoft.Graph.Authentication -Scope CurrentUser

    Steps 2 and 4 open a browser to sign in to the new tenant, with the same account that
    created it. Every step is safe to re-run. If a later step fails, fix the cause and run
    this again with -TenantId <id> to skip creating the tenant.

    -WhatIf previews only the first step that would change something, because each later
    step needs what the one before it creates.

.PARAMETER TenantSubdomain
    Sub-domain for a new tenant: <TenantSubdomain>.onmicrosoft.com. Permanent, globally
    unique, letters and digits only.

.PARAMETER TenantId
    Use an External ID tenant that already exists instead of creating one.

.PARAMETER ResourceGroup
    Resource group for everything. Default: rg-recipevaultapp.

.PARAMETER Location
    Region for a new resource group. Default: centralus. Must offer Static Web Apps, and
    the subscription needs free (F1) App Service quota there.

.PARAMETER EnableMonitoring
    Also deploy Application Insights, a /api/health availability test and outage alerts.
    Off by default to keep the app at $0: they are billed (see docs/setup.md, Cost).
    Passed to provision-azure.ps1.

.PARAMETER AlertEmail
    With -EnableMonitoring, the address the outage alerts email (optional). Passed to
    provision-azure.ps1.

.PARAMETER UseDeviceCode
    Sign in to the tenant with a code entered at https://login.microsoft.com/device
    instead of a sign-in window, which can stay hidden in embedded terminals.

.EXAMPLE
    ./scripts/setup-all.ps1 -TenantSubdomain myrecipevault -WhatIf
    ./scripts/setup-all.ps1 -TenantSubdomain myrecipevault
    ./scripts/setup-all.ps1 -TenantId <external-tenant-id>
#>
[CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'NewTenant')]
param(
    [Parameter(Mandatory, ParameterSetName = 'NewTenant')]
    [ValidatePattern('^[a-zA-Z0-9]{1,26}$')]
    [string]$TenantSubdomain,

    [Parameter(Mandatory, ParameterSetName = 'ExistingTenant')]
    [guid]$TenantId,

    [ValidatePattern('^[-\w._()]{1,90}$')]
    [string]$ResourceGroup = 'rg-recipevaultapp',

    [ValidateNotNullOrEmpty()]
    [string]$Location = 'centralus',

    [switch]$EnableMonitoring,

    [ValidatePattern('^$|^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$AlertEmail = '',

    [switch]$UseDeviceCode
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot 'common.ps1')

$whatIf = [bool]$WhatIfPreference

# ------------------------------------------------------------- 1. tenant
if ($PSCmdlet.ParameterSetName -eq 'NewTenant') {
    Write-Step '[1/4] External ID tenant'
    $tenant = & (Join-Path $PSScriptRoot 'new-entra-tenant.ps1') -TenantSubdomain $TenantSubdomain `
        -ResourceGroup $ResourceGroup -Location $Location -WhatIf:$whatIf |
        Where-Object { $_ -and $_.PSObject.Properties['TenantId'] } | Select-Object -Last 1
    if (-not $tenant) {
        if ($whatIf) {
            Write-Step 'Stopping here: -WhatIf. The next steps need the tenant this step would create.'
            return
        }
        throw 'new-entra-tenant.ps1 returned no tenant id.'
    }
    $TenantId = [guid]$tenant.TenantId
} else {
    Write-Step "[1/4] External ID tenant: using $TenantId"
}

# -------------------------------------------------------------- 2. sign-in
Write-Step '[2/4] Sign-in setup in the tenant'
& (Join-Path $PSScriptRoot 'setup-entra.ps1') -TenantId $TenantId -WriteEnvFile -UseDeviceCode:$UseDeviceCode -WhatIf:$whatIf
if ($whatIf) {
    Write-Step 'Stopping here: -WhatIf. Provisioning Azure needs the .env values this step would write.'
    return
}

# --------------------------------------------------------------- 3. Azure
Write-Step '[3/4] Azure resources and GitHub configuration'
$provisioned = & (Join-Path $PSScriptRoot 'provision-azure.ps1') -ResourceGroup $ResourceGroup `
    -Location $Location -EnableMonitoring:$EnableMonitoring -AlertEmail $AlertEmail |
    Where-Object { $_ -and $_.PSObject.Properties['StaticWebAppUrl'] } | Select-Object -Last 1
if (-not $provisioned) { throw 'provision-azure.ps1 returned no Static Web App address.' }

# ------------------------------------------------------- 4. redirect URI
Write-Step '[4/4] Add the web address as a sign-in redirect'
& (Join-Path $PSScriptRoot 'setup-entra.ps1') -TenantId $TenantId -RedirectUri $provisioned.StaticWebAppUrl -UseDeviceCode:$UseDeviceCode

# ----------------------------------------------------------------- done
Write-Step 'Done'
Write-Ok "tenant  $TenantId"
Write-Ok "API     $($provisioned.ApiUrl)"
Write-Ok "web     $($provisioned.StaticWebAppUrl)"
Write-Info "Last step: run the 'CI' workflow on main with deploy = both (Actions > CI > Run workflow)."
