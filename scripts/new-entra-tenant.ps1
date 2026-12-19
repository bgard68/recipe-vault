#Requires -Version 7.2
<#
.SYNOPSIS
    Creates RecipeVault's Microsoft Entra External ID tenant - the directory users sign in
    to - by deploying infra/entra-tenant.bicep.

.DESCRIPTION
    Run signed in (az login) to the tenant that holds your Azure subscription. Safe to
    re-run: if the tenant already exists in the resource group, it is reported, not
    created again.

    What it does:
      * Registers the Microsoft.AzureActiveDirectory resource provider on the subscription
        if it is not registered yet (free; it only makes the resource type available).
      * Creates the resource group if needed.
      * Deploys infra/entra-tenant.bicep, which creates the tenant. This takes a few
        minutes. The tenant is a preview resource type (2023-05-17-preview).

    The tenant's sub-domain (<TenantSubdomain>.onmicrosoft.com) is permanent and must be
    unique across all of Microsoft Entra. Deleting the tenant later is done in the Entra
    admin center, which may ask you to remove its apps and users first.

    SECRETS: there are none. The tenant id and domain it prints are public identifiers.

.PARAMETER TenantSubdomain
    Letters and digits, 1-26 characters. Becomes <TenantSubdomain>.onmicrosoft.com.

.PARAMETER TenantDisplayName
    Display name of the tenant. Default: RecipeVault.

.PARAMETER ResourceGroup
    Resource group that holds the tenant resource. Default: rg-recipevaultapp.

.PARAMETER Location
    Region for a new resource group. Default: centralus. Use the same group and region
    as the app (provision-azure.ps1): one resource group holds everything.

.PARAMETER DataLocation
    Where the directory data is kept. Default: United States. Cannot be changed later.

.PARAMETER CountryCode
    Two-letter country code for the tenant. Default: US. Cannot be changed later.

.OUTPUTS
    An object with TenantId and DomainName. Under -WhatIf, nothing.

.EXAMPLE
    ./scripts/new-entra-tenant.ps1 -TenantSubdomain myrecipevault -WhatIf
    ./scripts/new-entra-tenant.ps1 -TenantSubdomain myrecipevault
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9]{1,26}$')]
    [string]$TenantSubdomain,

    [ValidateNotNullOrEmpty()]
    [string]$TenantDisplayName = 'RecipeVault',

    [ValidatePattern('^[-\w._()]{1,90}$')]
    [string]$ResourceGroup = 'rg-recipevaultapp',

    [ValidateNotNullOrEmpty()]
    [string]$Location = 'centralus',

    [ValidateSet('United States', 'Europe', 'Asia Pacific', 'Australia')]
    [string]$DataLocation = 'United States',

    [ValidatePattern('^[A-Za-z]{2}$')]
    [string]$CountryCode = 'US'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot 'common.ps1')

$RepoRoot = Split-Path -Parent $PSScriptRoot
$Provider = 'Microsoft.AzureActiveDirectory'
$ResourceType = "$Provider/ciamDirectories"
$ApiVersion = '2023-05-17-preview'
$TenantSubdomain = $TenantSubdomain.ToLowerInvariant()

# ---------------------------------------------------------------- preflight
Write-Step 'Preflight'
if (-not (Get-Command az -ErrorAction Ignore)) { throw 'az is not installed.' }
$account = Invoke-Native az account show --output json | ConvertFrom-Json
Write-Ok "subscription '$($account.name)' in tenant $($account.tenantId)"

# ----------------------------------------------------------------- provider
Write-Step "Resource provider $Provider"
$state = Invoke-Native az provider show --namespace $Provider --query registrationState --output tsv
if ($state -eq 'Registered') {
    Write-Ok 'registered'
} elseif ($PSCmdlet.ShouldProcess($account.name, "register resource provider $Provider")) {
    Invoke-Native az provider register --namespace $Provider --wait | Out-Null
    Write-Ok 'registered'
} else {
    Write-Step "Stopping here: -WhatIf, and Azure cannot preview the tenant until $Provider is registered"
    return
}

# ----------------------------------------------------------- resource group
Write-Step "Resource group $ResourceGroup"
$existingGroup = Invoke-Native az group list --query "[?name=='$ResourceGroup'].location | [0]" --output tsv
if ($existingGroup) {
    Write-Ok "exists, in $existingGroup"
} elseif ($PSCmdlet.ShouldProcess($ResourceGroup, "create resource group in $Location")) {
    Invoke-Native az group create --name $ResourceGroup --location $Location --output none | Out-Null
    Write-Ok "created in $Location"
} else {
    Write-Step 'Stopping here: -WhatIf, and Azure cannot preview a deployment into a resource group that does not exist yet'
    return
}

# ------------------------------------------------------------------- tenant
Write-Step "Tenant $TenantSubdomain.onmicrosoft.com"
$existingId = Invoke-Native az resource list --resource-group $ResourceGroup --resource-type $ResourceType `
    --name "$TenantSubdomain.onmicrosoft.com" --query '[0].id' --output tsv
if ($existingId) {
    $properties = Invoke-Native az resource show --ids $existingId --api-version $ApiVersion `
        --query properties --output json | ConvertFrom-Json
    Write-Ok "exists: $($properties.domainName), tenant id $($properties.tenantId)"
    return [pscustomobject]@{ TenantId = $properties.tenantId; DomainName = $properties.domainName }
}

$deployArgs = @(
    'deployment', 'group', 'create',
    '--resource-group', $ResourceGroup,
    '--name', 'recipe-vault-tenant',
    '--template-file', (Join-Path $RepoRoot 'infra/entra-tenant.bicep'),
    '--parameters',
    "tenantSubdomain=$TenantSubdomain",
    "tenantDisplayName=$TenantDisplayName",
    "countryCode=$($CountryCode.ToUpperInvariant())",
    "dataLocation=$DataLocation"
)
if (-not $PSCmdlet.ShouldProcess("$TenantSubdomain.onmicrosoft.com", 'create External ID tenant')) {
    Invoke-Native az @deployArgs --what-if | Write-Host
    Write-Step 'Stopping here: -WhatIf (the Azure what-if above shows the tenant it would create)'
    return
}
Write-Info 'creating the tenant; this takes a few minutes'
$outputs = Invoke-Native az @deployArgs --query properties.outputs --output json | ConvertFrom-Json
Write-Ok "created: $($outputs.domainName.value), tenant id $($outputs.tenantId.value)"

[pscustomobject]@{ TenantId = $outputs.tenantId.value; DomainName = $outputs.domainName.value }
