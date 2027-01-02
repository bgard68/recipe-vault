#Requires -Version 7.2
<#
.SYNOPSIS
    Deploys RecipeVault's Azure resources with infra/main.bicep and wires up GitHub to
    deploy them - without storing a credential anywhere.

.DESCRIPTION
    Run after scripts/setup-entra.ps1, signed in (az login) to the tenant that holds your
    Azure subscription. Everything is discovered: the subscription and tenant from the az
    session, the repository from the git remote, the Entra values from the git-ignored .env
    that setup-entra.ps1 wrote, or without one from the repository variables that an earlier run
    set. Safe to re-run: what is missing is created, and what the API is set to now is read and kept.

    What it does:
      * Creates the resource group if needed, in a region that offers Static Web Apps.
      * Deploys infra/main.bicep: Cosmos DB (free tier, keys disabled), the API on App
        Service F1 with a managed identity, the Static Web App (Free), and the GitHub deploy
        identity, which trusts only this repository's `production` environment and may
        deploy to the API web app and nothing else. A Static Web App that is there stays as it is.
        Cosmos DB is left out only for an API on PostgreSQL in a group that has no account.
      * Cosmos DB gets continuous (7-day point-in-time) backup and a CanNotDelete lock.
        On an account that already exists the switch from periodic backup is ONE-WAY.
      * Turns off session affinity on the API web app, new or existing. App Service has it
        on by default, and it adds two cookies that the API does not need.
      * Keeps the database that the API uses (Database__Provider and Postgres__ConnectionString),
        and stops when it is not clear. It never moves an API to another database. A new API uses
        Cosmos DB, or with -Database Postgres a database at Neon, which this script then sets up.
      * Keeps every other app setting of the API too, and names those, and any that it removes.
      * Keeps the name of the Cosmos DB container that the API uses (Cosmos__ContainerId); Recipes
        when it has none. It creates no container of another name and deletes none.
      * Keeps the public key that the API encrypts its own backups of PostgreSQL to
        (Backup__PublicKey). Without one it makes none (docs/RESTORE.md). -Database Postgres makes the key.
      * Keeps the account that may make recipes public (Publishing__OwnerUserId), or finds and
        sets it with -SetPublishingOwner.
      * Creates the repository's `production` environment, limited to the main branch, if there
        is none. One that exists is left as it is.
      * Sets the repository variables the deploy workflows read, and the `production`
        environment's secrets.

    SECRETS: two real secrets exist. The Static Web Apps deployment token goes from az straight
    into `gh secret set` and is never written to disk or printed. The PostgreSQL connection string,
    when the API has one, is read from the API's settings and sent back in the deployment through an
    environment variable, cleared right after; it is never printed or an argument. Settings that the
    template does not know go the same way, because one could hold a secret. The deploy
    identity uses OIDC, so Azure has no password or key for it at all. The client, tenant
    and subscription ids are identifiers, stored as environment secrets only because the
    workflows read them from there.

.PARAMETER ResourceGroup
    Resource group to deploy into. Default: rg-recipevaultapp.

.PARAMETER Location
    Region for a new resource group. Default: centralus. Must offer Static Web Apps, and
    the subscription needs free (F1) App Service quota there.

.PARAMETER EnvFile
    The .env file to read VITE_ENTRA_* from. Default: .env at the repository root, or without one the
    repository variables at GitHub. If it names another sign-in tenant or app than the live API trusts,
    the script stops, unless the file was given here.

.PARAMETER Database
    Cosmos or Postgres: the database of a new API. Left out, a new one uses Cosmos DB, and an API that is
    there keeps its own; naming the other one stops. It has to be given when a Cosmos DB account is there but
    no API that says which database holds the recipes.

    With Postgres, first make a project and a database at https://console.neon.tech (docs/NEON-SETUP.md).
    The script asks for the line from Neon's Connect window and for the passphrase of a new key for the
    backups, shows neither, makes the table and the app's role with a random password, and gives the API its
    connection. Needs the .NET SDK. To prepare PostgreSQL for an API on Cosmos DB, or to change the
    password later: setup-neon.ps1.

.PARAMETER EnableMonitoring
    Also deploy Application Insights, a /api/health availability test and outage alerts.
    Off by default to keep the app at $0: they are billed (see docs/setup.md, Cost).

.PARAMETER AlertEmail
    With -EnableMonitoring, the address the alerts email. Optional: without it no action
    group is created and alerts show only in the Azure portal. Passed to the deployment
    through an environment variable, never written to a file in the repository.

.PARAMETER SharingReportEmail
    The address where readers report a shared recipe. Sharing recipes is on only when it is set.
    Left out, the address the API has now is kept; '' removes it, which turns sharing off. Passed
    like -AlertEmail, and never printed. Sharing paused in the portal (Sharing__Enabled) stays
    paused either way, and shared links that were taken down (Sharing__BlockedLinks) stay down.

.PARAMETER SetPublishingOwner
    Find the one account that may make recipes public, and set it. Asks for its email address,
    signs in to the site's own External ID tenant (Microsoft Graph, read only) to look up its user
    ID, and shows that once for you to compare with Account > User ID on the live site. Anything but
    exactly one enabled account, or no "yes", stops before a change. Left out, the account that is
    set now stays. On a new site nobody has an account yet: the rest is set up, and the script ends
    with the command to run after the first sign-in.

    With -WhatIf it does not sign in or look anything up, because a first sign-in can record a
    consent in the tenant. The preview then shows the account that is set now.

    Do not run it with Start-Transcript on: the transcript would hold the address and the ID.

.PARAMETER ClearPublishingOwner
    Nobody may make recipes public any more, and none is public. Nothing stored is deleted.

.PARAMETER PublishingOwnerOnly
    With -SetPublishingOwner or -ClearPublishingOwner: change only that setting of the API that is
    live, and deploy nothing. Needs no GitHub sign-in and no .env. Restarts the API.

.PARAMETER UseDeviceCode
    With -SetPublishingOwner: sign in to the tenant with a code, as in setup-entra.ps1.

.EXAMPLE
    ./scripts/provision-azure.ps1 -WhatIf
    ./scripts/provision-azure.ps1
    ./scripts/provision-azure.ps1 -Database Postgres
    ./scripts/provision-azure.ps1 -SetPublishingOwner -PublishingOwnerOnly
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidatePattern('^[-\w._()]{1,90}$')]
    [string]$ResourceGroup = 'rg-recipevaultapp',

    [ValidateNotNullOrEmpty()]
    [string]$Location = 'centralus',

    [string]$EnvFile,

    [ValidateSet('Cosmos', 'Postgres')]
    [string]$Database,

    [switch]$EnableMonitoring,

    [ValidatePattern('^$|^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$AlertEmail = '',

    # The message leaves the value out, which ValidatePattern's own would print.
    [ValidateScript({ $_ -eq '' -or ($_.Length -le 254 -and $_ -cmatch '\A[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z') },
        ErrorMessage = 'It must be a plain email address, or empty.')]
    [string]$SharingReportEmail = '',

    [switch]$SetPublishingOwner,

    [switch]$ClearPublishingOwner,

    [switch]$PublishingOwnerOnly,

    [switch]$UseDeviceCode
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($SetPublishingOwner -and $ClearPublishingOwner) { throw 'Use -SetPublishingOwner or -ClearPublishingOwner, not both.' }
if ($PublishingOwnerOnly -and -not ($SetPublishingOwner -or $ClearPublishingOwner)) {
    throw '-PublishingOwnerOnly needs -SetPublishingOwner or -ClearPublishingOwner.'
}
if ($PublishingOwnerOnly) {
    # Left out without a word, one of these would look done.
    $unused = @('SharingReportEmail', 'EnableMonitoring', 'AlertEmail', 'Location', 'EnvFile', 'Database' | Where-Object { $PSBoundParameters.ContainsKey($_) })
    if ($unused) { throw "-PublishingOwnerOnly changes only the owner, so it cannot be used with -$($unused -join ', -'). Nothing was changed." }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $RepoRoot '.env' }

. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'live-settings.ps1')
. (Join-Path $PSScriptRoot 'live-resources.ps1')
. (Join-Path $PSScriptRoot 'postgres-sql.ps1')
. (Join-Path $PSScriptRoot 'neon.ps1')
. (Join-Path $PSScriptRoot 'publishing-owner.ps1')
. (Join-Path $PSScriptRoot 'github-environment.ps1')

function Read-EnvFile {
    <# KEY=VALUE lines into a hashtable; comments and blank lines are skipped. #>
    param([Parameter(Mandatory)][string]$Path)
    $values = @{}
    foreach ($line in Get-Content $Path) {
        if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$') { $values[$Matches[1]] = $Matches[2].Trim('"', "'") }
    }
    $values
}

if ($PublishingOwnerOnly) {
    Invoke-PublishingOwnerOnly -ResourceGroup $ResourceGroup -SetPublishingOwner:$SetPublishingOwner -UseDeviceCode:$UseDeviceCode
    return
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
# GitHub's OIDC subject names the repository with its owner's and its own numeric ids
# (repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:production); the deploy identity
# must trust exactly that, or Azure sign-in fails with AADSTS700213.
$oidcRepository = Invoke-Native gh api "repos/$repository" `
    --jq '.owner.login + "@" + (.owner.id|tostring) + "/" + .name + "@" + (.id|tostring)'
Write-Ok "GitHub repository $repository (OIDC subject repo:$oidcRepository)"

$entraSource = $EnvFile
if (Test-Path $EnvFile) {
    $entra = Read-EnvFile $EnvFile
} else {
    $entra = if ($PSBoundParameters.ContainsKey('EnvFile')) { @{} } else { Read-SignInVariable $repository }
    if ($entra.Count -eq 0) {
        throw "$EnvFile not found. Run ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -WriteEnvFile first."
    }
    $entraSource = "the variables of $repository"
}
foreach ($key in 'VITE_ENTRA_CLIENT_ID', 'VITE_ENTRA_AUTHORITY', 'VITE_ENTRA_KNOWN_AUTHORITY', 'VITE_ENTRA_API_SCOPE') {
    if (-not $entra[$key]) { throw "$key is missing from $entraSource. Re-run ./scripts/setup-entra.ps1 -WriteEnvFile." }
}
$signInTenant = Get-SignInTenant $entra['VITE_ENTRA_AUTHORITY']
Write-Ok "Entra values read from $entraSource"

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

# Read, and the owner looked up, before the first change: whatever is unclear stops here.
$live = if ($existingGroup) { Get-LiveSettings -ResourceGroup $ResourceGroup } else { $NothingLive.Clone() }
if (($live.Authority -and $live.Authority.TrimEnd('/') -ne $entra['VITE_ENTRA_AUTHORITY'].TrimEnd('/')) -or
    ($live.ClientId -and $live.ClientId -ne $entra['VITE_ENTRA_CLIENT_ID'])) {
    $mismatch = "The live API trusts another sign-in tenant or app than $entraSource names"
    if (-not $PSBoundParameters.ContainsKey('EnvFile')) {
        throw "$mismatch, and nobody could reach their recipes after the change. To change it on purpose, name the file with -EnvFile. Nothing was changed."
    }
    Write-Warning "$mismatch. This run changes it, and users then have new accounts without their recipes."
}
$resources = if ($existingGroup) { Get-LiveResource -ResourceGroup $ResourceGroup } else { @{ HasCosmos = $false; StaticWebApp = ''; WebOrigin = ''; PlanSize = '' } }
if ($live.CosmosEndpoint -and -not $resources.HasCosmos) {
    throw "The API has Cosmos__Endpoint, but $ResourceGroup has no Cosmos DB account of this app. This script would make a new, empty one, or take the setting away. " +
        'If the account is gone for good and the API is on PostgreSQL, remove Cosmos__Endpoint in the portal, then re-run. Nothing was deployed.'
}
$live.DatabaseProvider = Resolve-Database -Live $live -Chosen $Database -HasCosmos $resources.HasCosmos
# A PostgreSQL database for an API that has none yet. What it needs is asked for now, before any change.
$setUpPostgres = $live.DatabaseProvider -eq 'Postgres' -and -not $live.PostgresConnection
$given = $null
try {
    if ($setUpPostgres -and $WhatIfPreference) {
        Write-Info 'without -WhatIf the script now asks for the line from Neon, and sets the database up'
    } elseif ($setUpPostgres) {
        Write-Step 'The PostgreSQL database at Neon'
        $given = Get-DatabaseInput -RepoRoot $RepoRoot -Key:(-not $live.BackupPublicKey) -Line
        $documents = Get-DocumentCount $given.Owner
        if ($documents -gt 0) {
            # For a web app that was deleted and is made again.
            Write-Warning "The database holds $documents documents already. The new API would go on with them, and any other app that uses this database loses its access."
            Clear-TypedInput # a second paste of the line would be taken for the answer, and shown
            if ((Read-Host '    Type "keep" to go on with them') -cne 'keep') { throw 'Not confirmed. Nothing was changed.' }
        }
    }
    $owner = @{ UserId = if ($ClearPublishingOwner) { '' } else { $live.PublishingOwner }; Hidden = @() }
    $ownerLater = $SetPublishingOwner -and -not $live.WebAppName
    if ($ownerLater) {
        Write-Info 'there is no site yet, so nobody has an account: who may make recipes public is set afterwards'
    } elseif ($SetPublishingOwner) {
        if ($live.Authority.TrimEnd('/') -ne $entra['VITE_ENTRA_AUTHORITY'].TrimEnd('/')) {
            throw "The live API trusts another sign-in tenant than $EnvFile names, so its accounts cannot be compared. Nothing was changed."
        }
        if ($WhatIfPreference) {
            Write-Info $LookupSkipped
        } else {
            $owner = Find-PublishingOwner -Tenant $signInTenant -LiveOwner $live.PublishingOwner -UseDeviceCode:$UseDeviceCode
            $live = Update-LiveSettings -ResourceGroup $ResourceGroup -Before $live -OwnerConfirmed
        }
    }

    Confirm-ProductionEnvironment $repository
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
    $env:RV_GITHUB_REPOSITORY = $oidcRepository
    $env:RV_ENABLE_MONITORING = $EnableMonitoring.IsPresent.ToString().ToLowerInvariant()
    # Set every run, even to empty (which removes it), so an address left in this shell by an
    # earlier run is never sent by accident.
    $env:RV_ALERT_EMAIL = $AlertEmail
    if (-not $EnableMonitoring) {
        if ($AlertEmail) { Write-Info '-AlertEmail is ignored without -EnableMonitoring' }
    } elseif ($AlertEmail) {
        Write-Ok 'alerts will email the -AlertEmail address'
    } else {
        Write-Info 'no -AlertEmail: alerts will show only in the Azure portal'
    }
    $deploy = $PSCmdlet.ShouldProcess($ResourceGroup, 'deploy infra/main.bicep')
    # The preview needs some connection, and nothing connects with this one.
    $newConnection = if (-not $setUpPostgres) { '' } elseif (-not $deploy) { 'Host=preview.invalid' } else {
        Initialize-Database -Owner $given.Owner -RepoRoot $RepoRoot
    }
    if ($setUpPostgres -and $deploy) { Write-Ok 'the database is set up, and the app''s role can sign in' }
    # The template sets every app setting, so what the API has now has to be sent again to stay. Read
    # after the last prompt, and nothing slow may come between this and the deployment.
    if ($existingGroup) {
        $live = Update-LiveSettings -ResourceGroup $ResourceGroup -Before $live -OwnerConfirmed:($SetPublishingOwner -or $ClearPublishingOwner)
    }
    $live.DatabaseProvider = Resolve-Database -Live $live -Chosen $Database -HasCosmos $resources.HasCosmos
    if ($setUpPostgres) {
        if ($live.PostgresConnection) { throw 'The API was given a PostgreSQL connection while this script waited. Nothing was deployed; re-run.' }
        $live.PostgresConnection = $newConnection
        if ($given -and $given.PublicKey) { $live.BackupPublicKey = $given.PublicKey }
    }
    if (-not ($SetPublishingOwner -or $ClearPublishingOwner)) { $owner.UserId = $live.PublishingOwner }
    # Running this script never turns sharing on, except by giving -SharingReportEmail.
    $keepReportEmail = -not $PSBoundParameters.ContainsKey('SharingReportEmail')
    $reportEmail = if ($keepReportEmail) { $live.ReportEmail } else { $SharingReportEmail }
    $env:RV_SHARING_REPORT_EMAIL = $reportEmail
    $env:RV_SHARING_ENABLED = $live.Enabled.ToString().ToLowerInvariant()
    $env:RV_SHARING_BLOCKED_LINKS = $live.BlockedLinks
    $hidden = @($reportEmail) + @(Get-HiddenSetting $live) + @($owner.Hidden)
    if (-not $reportEmail) {
        Write-Info 'no report address: sharing recipes will be off (turn it on with -SharingReportEmail)'
    } elseif ($keepReportEmail) {
        Write-Ok 'the report address for shared recipes stays as it is'
    } else {
        Write-Ok 'readers will report shared recipes to the -SharingReportEmail address'
    }
    if (-not $live.Enabled) {
        Write-Info 'sharing recipes is paused and stays paused (Sharing__Enabled on the API web app)'
    }
    if ($live.BlockedLinks) { Write-Ok 'the shared links that were taken down stay down' }
    $env:RV_DELETED_RECIPES_ENABLED = $live.DeletedRecipes.ToString().ToLowerInvariant()
    if (-not $live.DeletedRecipes) {
        Write-Info 'Recently deleted is switched off and stays off (DeletedRecipes__Enabled on the API web app)'
    }
    if ($owner.UserId -cne $live.PublishingOwner) {
        Write-Ok ($owner.UserId ? 'the account you confirmed may make recipes public' : 'nobody may make recipes public, and none is')
    } elseif ($owner.UserId) {
        Write-Ok 'the account that may make recipes public stays as it is'
    }
    $env:RV_DATABASE_PROVIDER = $live.DatabaseProvider
    Write-Ok "the API's database is $($live.DatabaseProvider)"
    $env:RV_COSMOS_CONTAINER_ID = $live.CosmosContainer
    if ($live.CosmosContainer -cne $NothingLive.CosmosContainer) {
        Write-Ok "the API's Cosmos DB container stays $($live.CosmosContainer) (Cosmos__ContainerId)"
    }
    # Not a secret. Set every run, even to empty, so that none left in this shell is sent.
    $env:RV_BACKUP_PUBLIC_KEY = $live.BackupPublicKey
    if ($given -and $given.PublicKey) {
        Write-Ok 'the API gets the public key for its backups'
    } elseif ($live.BackupPublicKey) {
        Write-Ok 'the public key for the backups stays as it is'
    } elseif ($live.DatabaseProvider -eq 'Postgres') {
        Write-Info 'the API makes NO backups of its database: Backup__PublicKey is not set on the API web app (docs/RESTORE.md)'
    }
    $deployCosmos = $resources.HasCosmos -or $live.DatabaseProvider -eq 'Cosmos'
    $env:RV_DEPLOY_COSMOS = $deployCosmos.ToString().ToLowerInvariant()
    if (-not $deployCosmos) { Write-Info 'no Cosmos DB: there is no account, and the API does not need one' }
    $env:RV_STATIC_WEB_APP_NAME = $resources.StaticWebApp
    if ($resources.StaticWebApp) { Write-Ok 'the Static Web App is there and stays as it is, its GitHub link included' }
    $other = Get-OtherSetting -Live $live -EnableMonitoring $EnableMonitoring.IsPresent
    if ($live.WebAppName) {
        $sent = $TemplateSettings + ($deployCosmos ? $CosmosSettings : @()) + ($EnableMonitoring ? $MonitoringSettings : @())
        $audience = if ($env:RV_ENTRA_API_AUDIENCE) { $env:RV_ENTRA_API_AUDIENCE } else { $entra['VITE_ENTRA_CLIENT_ID'] }
        $fixed = @{ Entra__ApiAudience = $audience; Entra__RequiredScope = $TemplateScope; Cors__AllowedOrigins__0 = $resources.WebOrigin }
        Show-SettingsPlan -Live $live -Sent $sent -Other $other -Fixed $fixed
    }
    if ($resources.PlanSize -and $resources.PlanSize -ne $TemplatePlanSize) {
        Write-Warning "The App Service plan is $($resources.PlanSize) now, and this sets it to $TemplatePlanSize (appServiceSkuName in infra/main.bicep)."
    }
    $deployArgs = @(
        'deployment', 'group', 'create',
        '--resource-group', $ResourceGroup,
        '--name', 'recipe-vault',
        '--parameters', (Join-Path $RepoRoot 'infra/main.bicepparam')
    )
    try {
        $env:RV_PUBLISHING_OWNER_USER_ID = $owner.UserId
        $env:RV_POSTGRES_CONNECTION_STRING = $live.PostgresConnection
        $env:RV_OTHER_APP_SETTINGS = ConvertTo-Json -Compress -InputObject $other
        if (-not $deploy) {
            Hide-Text (Invoke-Native az @deployArgs --what-if) $hidden | Write-Host
            Write-Step 'Stopping here: -WhatIf (the Azure what-if above shows what the deployment would change)'
            return
        }
        $deployed = Invoke-Native az @deployArgs --query properties.outputs --output json
    } catch {
        # Azure's message can quote what was sent, so it is shown without the values in $hidden.
        throw (Hide-Text $_.Exception.Message $hidden)
    } finally {
        $env:RV_PUBLISHING_OWNER_USER_ID = $null
        $env:RV_POSTGRES_CONNECTION_STRING = $null
        $env:RV_OTHER_APP_SETTINGS = $null
    }
    $outputs = $deployed | ConvertFrom-Json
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

    # The deployment token is the one real secret that GitHub gets. It goes from az to gh in memory and is never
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
    Write-Info "1. Add the web address as a sign-in redirect, signed in to the external tenant (setup-all.ps1 does it itself):"
    Write-Info "   ./scripts/setup-entra.ps1 -TenantId $($signInTenant.Id) -RedirectUri $swaUrl"
    Write-Info '2. Deploy the app, unless it is live already:'
    Write-Info "   gh workflow run ci.yml --repo $repository --ref main --raw-field deploy=both"
    $ownerCommand = "./scripts/provision-azure.ps1 -ResourceGroup '$ResourceGroup' -SetPublishingOwner -PublishingOwnerOnly"
    if ($ownerLater) { Write-Info "3. After the owner's first sign-in to the site, let that account make recipes public: $ownerCommand" }

    # For scripts/setup-all.ps1 and anyone else who pipes this script.
    [pscustomobject]@{
        ApiUrl          = $apiUrl
        StaticWebAppUrl = $swaUrl
        Repository      = $repository
        OwnerCommand    = if ($ownerLater) { $ownerCommand } else { '' }
    }
} finally {
    # Once the line or a passphrase was asked for: what was pasted a second time while the script was busy. The
    # shell would else run it, and keep it in its history.
    if ($setUpPostgres -and -not $WhatIfPreference) { Clear-TypedInput }
}
