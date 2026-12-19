#Requires -Version 7.2
<#
.SYNOPSIS
    Deploys RecipeVault's Azure resources with infra/main.bicep and wires up GitHub to
    deploy them - without storing a credential anywhere.

.DESCRIPTION
    Run after scripts/setup-entra.ps1, signed in (az login) to the tenant that holds your
    Azure subscription. Everything is discovered: the subscription and tenant from the az
    session, the repository from the git remote, the Entra values from the git-ignored .env
    that setup-entra.ps1 wrote. Safe to re-run: Bicep updates what exists.

    What it does:
      * Creates the resource group if needed, in a region that offers Static Web Apps.
      * Deploys infra/main.bicep: Cosmos DB (free tier, keys disabled), the API on App
        Service F1 with a managed identity, the Static Web App (Free), and the GitHub deploy
        identity, which trusts only this repository's `production` environment and may
        deploy to the API web app and nothing else.
      * Sets the repository variables the deploy workflows read, and the `production`
        environment's secrets.

    SECRETS: one real secret exists, the Static Web Apps deployment token. It goes from az
    straight into `gh secret set` and is never written to disk or printed. The deploy
    identity uses OIDC, so Azure has no password or key for it at all. The client, tenant
    and subscription ids are identifiers, stored as environment secrets only because the
    workflows read them from there.

.PARAMETER ResourceGroup
    Resource group to deploy into. Default: rg-recipevaultapp.

.PARAMETER Location
    Region for a new resource group. Default: eastus2. Must offer Static Web Apps.

.PARAMETER EnvFile
    The .env file to read VITE_ENTRA_* from. Default: .env at the repository root.

.PARAMETER EnableMonitoring
    Also deploy Application Insights. Off by default: ingestion past the free allowance
    is billed.

.EXAMPLE
    ./scripts/provision-azure.ps1 -WhatIf
    ./scripts/provision-azure.ps1
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidatePattern('^[-\w._()]{1,90}$')]
    [string]$ResourceGroup = 'rg-recipevaultapp',

    [ValidateNotNullOrEmpty()]
    [string]$Location = 'eastus2',

    [string]$EnvFile,

    [switch]$EnableMonitoring
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $RepoRoot '.env' }

function Write-Step { param([string]$Message) Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok { param([string]$Message) Write-Host "    $Message" -ForegroundColor Green }
function Write-Info { param([string]$Message) Write-Host "    $Message" -ForegroundColor Gray }

function Invoke-Native {
    <#
        Runs az or gh and returns stdout, failing loudly on a non-zero exit. stderr is kept
        apart, in memory, so a harmless warning never corrupts the output, and is shown on
        failure. Success is judged by the exit code alone.
    #>
    param(
        [Parameter(Mandatory)][string]$Command,
        [Parameter(ValueFromRemainingArguments)][string[]]$Arguments
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $all = & $Command @Arguments 2>&1
        $stderr = @($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] })
        $stdout = @($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] })
        if ($LASTEXITCODE -ne 0) {
            throw "$Command $($Arguments[0..1] -join ' ') failed (exit $LASTEXITCODE):`n$($stderr -join "`n")"
        }
        return ($stdout -join "`n")
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Read-EnvFile {
    <# KEY=VALUE lines into a hashtable; comments and blank lines are skipped. #>
    param([Parameter(Mandatory)][string]$Path)
    $values = @{}
    foreach ($line in Get-Content $Path) {
        if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$') { $values[$Matches[1]] = $Matches[2].Trim('"', "'") }
    }
    $values
}

# ---------------------------------------------------------------- preflight
Write-Step 'Preflight'
foreach ($tool in 'az', 'gh', 'git') {
    if (-not (Get-Command $tool -ErrorAction Ignore)) { throw "$tool is not installed." }
}

$account = Invoke-Native az account show --output json | ConvertFrom-Json
$subscriptionId = $account.id
$tenantId = $account.tenantId
Write-Ok "subscription '$($account.name)' in tenant $tenantId"

Invoke-Native gh auth status | Out-Null
$repository = Invoke-Native gh repo view --json nameWithOwner --jq .nameWithOwner
Write-Ok "GitHub repository $repository"

$environments = Invoke-Native gh api "repos/$repository/environments" --jq '.environments[].name'
if (($environments -split "`n") -notcontains 'production') {
    throw "The repository has no 'production' environment. Create it (Settings > Environments) " +
        'with a required reviewer and a deployment branch rule for main, then re-run.'
}
Write-Ok "'production' environment exists"

if (-not (Test-Path $EnvFile)) {
    throw "$EnvFile not found. Run ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -WriteEnvFile first."
}
$entra = Read-EnvFile $EnvFile
foreach ($key in 'VITE_ENTRA_CLIENT_ID', 'VITE_ENTRA_AUTHORITY', 'VITE_ENTRA_KNOWN_AUTHORITY', 'VITE_ENTRA_API_SCOPE') {
    if (-not $entra[$key]) { throw "$key is missing from $EnvFile. Re-run ./scripts/setup-entra.ps1 -WriteEnvFile." }
}
Write-Ok "Entra values read from $EnvFile"

# ----------------------------------------------------------- resource group
Write-Step "Resource group $ResourceGroup"
$swaRegions = (Invoke-Native az provider show --namespace Microsoft.Web `
        --query "resourceTypes[?resourceType=='staticSites'].locations | [0]" --output json | ConvertFrom-Json) |
    ForEach-Object { ($_ -replace '\s', '').ToLowerInvariant() }

$existingGroup = Invoke-Native az group list --query "[?name=='$ResourceGroup'].location | [0]" --output tsv
$region = if ($existingGroup) { $existingGroup } else { $Location.ToLowerInvariant() }
if ($swaRegions -notcontains $region) {
    throw "Region '$region' does not offer Static Web Apps, and every resource uses the resource group's region. " +
        "Use one of: $($swaRegions -join ', ')."
}
if ($existingGroup) {
    Write-Ok "exists, in $region"
} elseif ($PSCmdlet.ShouldProcess($ResourceGroup, "create resource group in $region")) {
    Invoke-Native az group create --name $ResourceGroup --location $region --output none | Out-Null
    Write-Ok "created in $region"
} else {
    Write-Step 'Stopping here: -WhatIf, and Azure cannot preview a deployment into a resource group that does not exist yet'
    return
}

# ------------------------------------------------------------------- deploy
Write-Step 'Deploy infra/main.bicep'
$env:RV_ENTRA_AUTHORITY = $entra['VITE_ENTRA_AUTHORITY']
$env:RV_ENTRA_CLIENT_ID = $entra['VITE_ENTRA_CLIENT_ID']
$env:RV_GITHUB_REPOSITORY = $repository
$env:RV_ENABLE_MONITORING = $EnableMonitoring.IsPresent.ToString().ToLowerInvariant()
$deployArgs = @(
    'deployment', 'group', 'create',
    '--resource-group', $ResourceGroup,
    '--name', 'recipe-vault',
    '--parameters', (Join-Path $RepoRoot 'infra/main.bicepparam')
)
if (-not $PSCmdlet.ShouldProcess($ResourceGroup, 'deploy infra/main.bicep')) {
    Invoke-Native az @deployArgs --what-if | Write-Host
    Write-Step 'Stopping here: -WhatIf (the Azure what-if above shows what the deployment would change)'
    return
}
$outputs = (Invoke-Native az @deployArgs --query properties.outputs --output json | ConvertFrom-Json)
$webAppName = $outputs.webAppName.value
$apiUrl = $outputs.apiUrl.value
$swaName = $outputs.staticWebAppName.value
$swaUrl = $outputs.staticWebAppUrl.value
$deployClientId = $outputs.deployClientId.value
Write-Ok "API $apiUrl"
Write-Ok "web $swaUrl"

# ------------------------------------------------------------------- GitHub
Write-Step "GitHub configuration for $repository"
$variables = [ordered]@{
    AZURE_WEBAPP_NAME          = $webAppName
    VITE_API_BASE_URL          = $apiUrl
    VITE_ENTRA_CLIENT_ID       = $entra['VITE_ENTRA_CLIENT_ID']
    VITE_ENTRA_AUTHORITY       = $entra['VITE_ENTRA_AUTHORITY']
    VITE_ENTRA_KNOWN_AUTHORITY = $entra['VITE_ENTRA_KNOWN_AUTHORITY']
    VITE_ENTRA_API_SCOPE       = $entra['VITE_ENTRA_API_SCOPE']
}
foreach ($variable in $variables.GetEnumerator()) {
    Invoke-Native gh variable set $variable.Key --repo $repository --body $variable.Value | Out-Null
    Write-Ok "variable $($variable.Key)"
}

$identifiers = [ordered]@{
    AZURE_CLIENT_ID       = $deployClientId
    AZURE_TENANT_ID       = $tenantId
    AZURE_SUBSCRIPTION_ID = $subscriptionId
}
foreach ($secret in $identifiers.GetEnumerator()) {
    Invoke-Native gh secret set $secret.Key --repo $repository --env production --body $secret.Value | Out-Null
    Write-Ok "production secret $($secret.Key)"
}

# The deployment token is the one real secret. It goes from az to gh in memory and is never
# printed or written to a file. --body passes the exact value: piping a string to a native
# command in PowerShell appends a newline, which would corrupt the token. The value is in this
# machine's process list for the duration of the gh call.
$swaToken = Invoke-Native az staticwebapp secrets list --name $swaName --resource-group $ResourceGroup `
    --query properties.apiKey --output tsv
if ([string]::IsNullOrWhiteSpace($swaToken)) {
    throw "Azure returned no deployment token for $swaName, so the secret was not set. Re-run the script."
}
try {
    Invoke-Native gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN --repo $repository --env production --body $swaToken | Out-Null
} finally {
    Remove-Variable swaToken
}
Write-Ok 'production secret AZURE_STATIC_WEB_APPS_API_TOKEN (never written to disk)'

# --------------------------------------------------------------------- next
Write-Step 'Next'
Write-Info "1. Add the web address as a sign-in redirect, signed in to the external tenant:"
Write-Info "   ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -RedirectUri $swaUrl"
Write-Info "2. Run the 'Deploy API' and 'Deploy web' workflows (Actions > Run workflow) and approve them."
