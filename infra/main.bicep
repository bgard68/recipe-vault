targetScope = 'resourceGroup'

@description('Azure region for resources. Static Web Apps Free supports: westus2, centralus, eastus2, westeurope, eastasia.')
param location string = resourceGroup().location

@description('Prefix for resource names (lowercase letters, numbers, and hyphens).')
param appName string = 'recipe-vault'

@description('GitHub repository URL for Static Web Apps CI/CD (optional).')
param repositoryUrl string = ''

@description('Microsoft Entra External ID authority URL (e.g. https://<subdomain>.ciamlogin.com/<tenant-id>/v2.0).')
param entraAuthority string

@description('Microsoft Entra External ID Application (client) ID.')
param entraClientId string

@description('Optional custom API audience URI if you exposed a scope (defaults to entraClientId).')
param entraApiAudience string = ''

@description('Delegated scope a bearer token must carry in its scp claim; the one scripts/setup-entra.ps1 creates. Must not be empty.')
@minLength(1)
param entraRequiredScope string = 'recipes.access'

@description('App Service plan SKU for the API. F1 (Free) by default; B1 or higher enables Always On and health checks.')
param appServiceSkuName string = 'F1'

@description('Deploy Log Analytics + Application Insights (with a small daily ingestion cap), an availability test on GET /api/health and alert rules for it and for server errors. Off by default to keep the app at $0: the test and alert rules are billed (check current Azure pricing), and without them outage alerts come from a free uptime monitor set up outside Azure (docs/setup.md), with .github/workflows/keep-warm.yml as a best-effort backup that can be hours late.')
param enableMonitoring bool = false

@secure()
@description('Address the alerts email (only with enableMonitoring). Empty: no action group is created and alerts show only in the portal. Secure so it is not shown in deployment history. Pass it at deploy time (scripts/provision-azure.ps1 -AlertEmail); never commit it to main.bicepparam.')
param alertEmail string = ''

@secure()
@description('Address where readers report a shared recipe; the API shows it to anyone who opens a shared link. Empty: sharing recipes is off. Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does, unless -SharingReportEmail is given); never commit it to main.bicepparam.')
param sharingReportEmail string = ''

@description('False pauses sharing recipes, whatever sharingReportEmail holds. Every deployment sets it, so pass the live value to keep a pause made in the portal (scripts/provision-azure.ps1 does).')
param sharingEnabled bool = true

@secure()
@description('Shared links that were taken down: the SHA-256 hashes of their tokens, separated by commas (docs/setup.md, Take down a reported link). Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does); left out, every blocked link opens again. Never commit it to main.bicepparam.')
param sharingBlockedLinks string = ''

// Off is for a few minutes only: the web app always asks for a delete that can be undone, and the API
// answers that with a 409 while this is off, so nobody can delete a single recipe in it.
@description('False stops keeping deleted recipes for 30 days; those kept already can still be restored. Every deployment sets it, so pass the live value to keep an "off" made in the portal (scripts/provision-azure.ps1 does).')
param deletedRecipesEnabled bool = true

@secure()
@description('User ID of the one account that may make its recipes public, for the demo and for new accounts (docs/setup.md, Public recipes). Empty: nobody may, and nothing is public. Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does). Secure so it is not shown in deployment history; never commit it to main.bicepparam.')
param publishingOwnerUserId string = ''

// No default for either: a deployment that leaves one out has to fail, not move the live API to
// another database or clear its connection.
@description('Which database the API uses. Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does).')
@allowed(['Cosmos', 'Postgres'])
param databaseProvider string

@secure()
@description('PostgreSQL connection string, password included, in Npgsql\'s form (Host=...;Database=...;Username=...;Password=...;SSL Mode=VerifyFull;Channel Binding=Require). Empty only with Cosmos: with Postgres the deployment fails then, because the API would not start. Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does); never commit it to main.bicepparam.')
param postgresConnectionString string

@description('The public key that the API encrypts its own backups of the PostgreSQL database to: the line that RecipeVault.Restore new-key prints (docs/RESTORE.md). Not a secret. Empty: no backups are made, and /api/health says X-Backup: off. Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does).')
param backupPublicKey string = ''

// Only the API's setting. The container that this template creates stays Recipes (containerName), so a
// deployment neither creates the one named here nor deletes the other.
@description('Name of the Cosmos DB container that the API uses. It has to exist. Another one than Recipes only after recipes were copied back from PostgreSQL to a new container (docs/setup.md, Go back to Cosmos DB). Every deployment sets it, so pass the live value to keep it (scripts/provision-azure.ps1 does): left out, the API goes back to Recipes and its old data.')
@minLength(1)
@maxLength(255)
param cosmosContainerId string = 'Recipes'

@description('Create or update the Cosmos DB account, its database, container, lock and the API\'s role. False only for an installation on PostgreSQL that has no Cosmos DB account (scripts/provision-azure.ps1 finds that out). It never deletes an account that is there, but the API then loses its Cosmos settings.')
param deployCosmos bool = true

@secure()
@description('App settings of the API that this template does not know, as an object of names and values. A deployment replaces all app settings, so what is left out is removed: pass the live ones to keep them (scripts/provision-azure.ps1 does). Secure, because a value can be a secret.')
param otherAppSettings object = {}

@description('Name of the Static Web App that is there already. It is then left as it is, its GitHub link included. Empty: one is created.')
param existingStaticWebAppName string = ''

@description('Put a CanNotDelete lock on the Cosmos DB account, so neither it nor its database and container can be deleted until the lock is removed. See docs/setup.md for teardown.')
param enableCosmosDeleteLock bool = true

@description('GitHub repository whose production environment may deploy the API, as it appears in GitHub\'s OIDC subject: <owner>@<owner-id>/<repo>@<repo-id> (scripts/provision-azure.ps1 builds it). The ids pin the trust to this exact repository even if it is renamed or another is created under the old name. Empty: no deploy identity is created.')
param githubRepository string = ''

var uniqueSuffix = uniqueString(resourceGroup().id)
var cosmosAccountName = toLower('${appName}-cosmos-${uniqueSuffix}')
var hostingPlanName = toLower('${appName}-plan-${uniqueSuffix}')
var webAppName = toLower('${appName}-api-${uniqueSuffix}')
// Free and Shared tiers cannot keep the app loaded (Always On needs Basic or higher).
var isFreeOrSharedSku = contains(['F1', 'D1'], toUpper(appServiceSkuName))
var createStaticWebApp = empty(existingStaticWebAppName)
var swaName = createStaticWebApp ? toLower('${appName}-web-${uniqueSuffix}') : existingStaticWebAppName
var logAnalyticsName = toLower('${appName}-logs-${uniqueSuffix}')
var appInsightsName = toLower('${appName}-ai-${uniqueSuffix}')
var healthTestName = toLower('${appName}-health-${uniqueSuffix}')
var actionGroupName = toLower('${appName}-alerts-${uniqueSuffix}')
var databaseName = 'RecipeVaultDb'
var containerName = 'Recipes'

// Built-in RBAC role definition IDs (zero passwords, zero keys, zero connection strings)
var cosmosDataContributorRoleId = '00000000-0000-0000-0000-000000000002'
var websiteContributorRoleId = 'de139f84-1756-47ae-9be6-808fbbe84772'
var createDeployIdentity = !empty(githubRepository)

// 1. Azure Cosmos DB for NoSQL — Free Tier (1,000 RU/s & 25 GB free)
// Local key-based authentication is DISABLED (`disableLocalAuth: true`).
resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = if (deployCosmos) {
  name: cosmosAccountName
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableFreeTier: true
    // Cosmos DB refuses to provision more than this across the whole account, so throughput
    // cannot go past the free tier's 1,000 RU/s and start billing. It does not cap storage.
    capacity: {
      totalThroughputLimit: 1000
    }
    disableLocalAuth: true
    // Both match the live account (read with `az cosmosdb show`), so a redeploy changes
    // neither. Without them the template sends the defaults and turns failover off.
    enableAutomaticFailover: true
    minimalTlsVersion: 'Tls12'
    consistencyPolicy: {
      defaultConsistencyLevel: 'Session'
    }
    // Continuous backup with self-service point-in-time restore to any moment in the last 7
    // days, instead of the Periodic default (interval snapshots with default retention).
    // WARNING - ONE-WAY: on an existing account this migrates Periodic -> Continuous, and the
    // account cannot be moved back to Periodic afterwards. Read docs/setup.md before provisioning.
    backupPolicy: {
      type: 'Continuous'
      continuousModeProperties: {
        tier: 'Continuous7Days'
      }
    }
    locations: [
      {
        locationName: location
        failoverPriority: 0
        isZoneRedundant: false
      }
    ]
    capabilities: []
  }
}

// Protects the recipes from an accidental delete of the account, its database or its container
// (including through `az group delete`, which fails while the lock exists). It blocks only
// control-plane DELETE: data-plane reads and writes by the API's managed identity are not
// affected, nor are PUTs such as creating the API's Cosmos role assignment or a redeploy.
// Teardown must remove the lock first (docs/setup.md). Turning the param off later does NOT
// remove an existing lock: deployments are incremental.
resource cosmosDeleteLock 'Microsoft.Authorization/locks@2020-05-01' = if (deployCosmos && enableCosmosDeleteLock) {
  name: 'cosmos-cannot-delete'
  scope: cosmosAccount
  properties: {
    level: 'CanNotDelete'
    notes: 'Protects RecipeVault data. Remove this lock before tearing the app down (docs/setup.md).'
  }
}

resource cosmosDatabase 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-05-15' = if (deployCosmos) {
  parent: cosmosAccount
  name: databaseName
  properties: {
    resource: {
      id: databaseName
    }
    options: {
      throughput: 400
    }
  }
}

resource cosmosContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = if (deployCosmos) {
  parent: cosmosDatabase
  name: containerName
  properties: {
    resource: {
      id: containerName
      partitionKey: {
        paths: ['/userId']
        kind: 'Hash'
      }
      // -1 turns time-to-live on without expiring anything by default: recipes never expire.
      // Only documents that set their own `ttl` (the 24-hour idempotency-key records, and the
      // lookup of a shared link that was never finished) are deleted, by Cosmos DB itself in the
      // background, using spare provisioned throughput at no extra charge.
      defaultTtl: -1
      // Only the paths the API's queries filter or sort on are indexed (userId, docType,
      // updatedAt; id and _ts are always indexed by Cosmos DB, which refuses a policy that lists
      // them); everything else (/*) is excluded, so writes cost fewer RU. The policy lives in one
      // file that the Cosmos DB emulator tests also create their container from, and a unit test
      // (CosmosIndexingPolicyTests) fails if a query in server/src filters or sorts on a path it
      // leaves out. Changing it should make Cosmos DB re-index the container in the background on
      // the next deployment (from memory, not tested here; see docs/DATABASE.md).
      indexingPolicy: loadJsonContent('cosmos-indexing-policy.json')
    }
  }
}

// 2. No storage account. The previous storage account, blob service, deployment container and
// its Blob Data Owner / Table Data Contributor role assignments existed only for the Azure
// Functions host (AzureWebJobsStorage) and the Flex Consumption deployment package. An App
// Service web app needs neither: the zip deploy lands on the app's own file system.

// 3. Linux App Service plan — F1 (Free) by default. `reserved: true` makes it a Linux plan.
resource hostingPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: hostingPlanName
  location: location
  sku: {
    name: appServiceSkuName
  }
  kind: 'linux'
  properties: {
    reserved: true
  }
}

// 4. Azure Static Web Apps — Free Tier (frontend hosting + SSL)
// Created once, then left alone. The live one shows a link to the GitHub repository that this template
// does not send, and deploying it again could remove that link; whether it would is not known.
resource newStaticWebApp 'Microsoft.Web/staticSites@2023-12-01' = if (createStaticWebApp) {
  name: swaName
  location: location
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {
    repositoryUrl: !empty(repositoryUrl) ? repositoryUrl : null
    branch: !empty(repositoryUrl) ? 'main' : null
    buildProperties: {
      appLocation: '/'
      outputLocation: 'dist'
    }
  }
}

resource existingStaticWebApp 'Microsoft.Web/staticSites@2023-12-01' existing = {
  name: swaName
}

// 4b. Monitoring, part 1: Log Analytics (daily-capped) + Application Insights. Only with
// enableMonitoring, which is off by default to keep the app at $0. Split from part 2 (6b)
// because the web app's settings need this module's connection string while part 2 needs the
// web app; a single module would be a dependency cycle. See modules/monitoring.bicep.
module monitoring 'modules/monitoring.bicep' = if (enableMonitoring) {
  // Named after the parent deployment, so two deployments running at once do not collide on one
  // nested-deployment name and each keeps its own history entry.
  name: '${deployment().name}-monitoring'
  params: {
    location: location
    logAnalyticsName: logAnalyticsName
    appInsightsName: appInsightsName
  }
}

// 5. ASP.NET Core API on App Service. It reaches every Azure service with its System-Assigned
// Managed Identity; the one secret in its settings is the PostgreSQL connection string. Settings use `__` for config sections, which is how ASP.NET Core on Linux
// maps an environment variable onto a nested key (Cosmos__Endpoint -> Cosmos:Endpoint).
// ASPNETCORE_ENVIRONMENT is deliberately NOT set: unset means Production. LocalDevAuth is
// never enabled here.
resource webApp 'Microsoft.Web/sites@2024-04-01' = {
  name: webAppName
  location: location
  kind: 'app,linux'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: hostingPlan.id
    httpsOnly: true
    // Session affinity is on unless a template says otherwise, and adds two ARRAffinity cookies to
    // responses. It only ties a browser to one of several instances; this API runs on one and
    // keeps no session, so it needs neither.
    clientAffinityEnabled: false
    siteConfig: {
      // .NET 11 is listed by App Service's Linux stacks API as 'dotnet|11' (earlier versions used
      // 'DOTNETCORE|<major>.0').
      linuxFxVersion: 'dotnet|11'
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      http20Enabled: true
      // F1/D1 cannot keep the app loaded; an uptime monitor that asks for /api/health every 5
      // minutes does (docs/setup.md, "Set up the uptime monitor").
      alwaysOn: !isFreeOrSharedSku
      // No platform CORS (siteConfig.cors) on purpose: the API applies its own CORS policy from
      // Cors__AllowedOrigins__0 below, limited to the Static Web App origin. App Service CORS
      // takes precedence over the app's and would silently disable it when both are set
      // (https://learn.microsoft.com/azure/app-service/app-service-web-tutorial-rest-api).
      // Telemetry settings are added only when the monitoring resources exist.
      appSettings: concat([
        {
          // Run from package: each deployment's zip is mounted read-only as wwwroot instead of
          // being unpacked into it, so nothing can be written there at runtime, leftovers from
          // an earlier deployment cannot linger, and a deployment swaps in all at once
          // (https://learn.microsoft.com/azure/app-service/deploy-run-package).
          name: 'WEBSITE_RUN_FROM_PACKAGE'
          value: '1'
        }
        {
          name: 'Database__Provider'
          value: databaseProvider == 'Cosmos' && !deployCosmos
            ? fail('databaseProvider is Cosmos, but deployCosmos is false.')
            : databaseProvider
        }
        {
          name: 'Postgres__ConnectionString'
          value: databaseProvider == 'Postgres' && empty(trim(postgresConnectionString))
            ? fail('databaseProvider is Postgres, but postgresConnectionString is empty.')
            : postgresConnectionString
        }
        {
          name: 'Backup__PublicKey'
          value: backupPublicKey
        }
        {
          name: 'Entra__Authority'
          value: entraAuthority
        }
        {
          name: 'Entra__ClientId'
          value: entraClientId
        }
        {
          name: 'Entra__ApiAudience'
          value: !empty(entraApiAudience) ? entraApiAudience : entraClientId
        }
        {
          name: 'Entra__RequiredScope'
          value: entraRequiredScope
        }
        {
          name: 'Cors__AllowedOrigins__0'
          value: 'https://${createStaticWebApp ? newStaticWebApp!.properties.defaultHostname : existingStaticWebApp.properties.defaultHostname}'
        }
        {
          name: 'Sharing__ReportEmail'
          value: sharingReportEmail
        }
        {
          name: 'Sharing__Enabled'
          value: sharingEnabled ? 'true' : 'false'
        }
        {
          name: 'Sharing__BlockedLinks'
          value: sharingBlockedLinks
        }
        {
          name: 'DeletedRecipes__Enabled'
          value: deletedRecipesEnabled ? 'true' : 'false'
        }
        {
          name: 'Publishing__OwnerUserId'
          value: publishingOwnerUserId
        }
      ], deployCosmos ? [
        {
          // The Cosmos settings stay whichever database is used, so that going back takes one
          // setting. The API goes by Database__Provider, not by these.
          name: 'Cosmos__Endpoint'
          value: cosmosAccount!.properties.documentEndpoint
        }
        {
          name: 'Cosmos__DatabaseId'
          value: databaseName
        }
        {
          name: 'Cosmos__ContainerId'
          // The characters that Cosmos DB refuses in a container's name.
          value: contains(cosmosContainerId, '/') || contains(cosmosContainerId, '\\') || contains(cosmosContainerId, '#') || contains(cosmosContainerId, '?')
            ? fail('cosmosContainerId is not the name of a Cosmos DB container.')
            : cosmosContainerId
        }
      ] : [], enableMonitoring ? [
        {
          // Connection string identifies the component only; ingestion is authorized by the identity below
          name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
          value: monitoring!.outputs.connectionString
        }
        {
          name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING'
          value: 'Authorization=AAD'
        }
      ] : [], map(items(otherAppSettings), setting => {
        name: setting.key
        value: setting.value
      }))
    }
  }
}

// Basic-auth (username/password) publishing is turned off for both FTP and the SCM site
// (Web Deploy, Git). Deployments go through GitHub Actions with OIDC, which these do not
// affect. See https://learn.microsoft.com/azure/app-service/configure-basic-auth-disable
resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: webApp
  name: 'ftp'
  properties: {
    allow: false
  }
}

resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: webApp
  name: 'scm'
  properties: {
    allow: false
  }
}

// 6. RBAC Role Assignments (Passwordless Managed Identity -> Cosmos DB; the Application Insights
// one is in modules/alerts.bicep)
resource cosmosRoleAssignment 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = if (deployCosmos) {
  parent: cosmosAccount
  name: guid(cosmosAccount.id, webApp.id, cosmosDataContributorRoleId)
  properties: {
    roleDefinitionId: '${cosmosAccount.id}/sqlRoleDefinitions/${cosmosDataContributorRoleId}'
    principalId: webApp.identity.principalId
    scope: cosmosAccount.id
  }
}

// 6b. Monitoring, part 2 (only with enableMonitoring): the web app's telemetry role assignment,
// an availability test on GET /api/health, and alerts for it failing and for API 5xx errors,
// emailed through an action group only when alertEmail is given. See modules/alerts.bicep.
module alerts 'modules/alerts.bicep' = if (enableMonitoring) {
  name: '${deployment().name}-alerts' // per parent deployment, as the monitoring module
  // Runs after the monitoring module without an explicit dependsOn: it uses the web app, whose
  // settings already wait for that module's connection string.
  params: {
    location: location
    appInsightsName: appInsightsName
    webAppId: webApp.id
    webAppName: webApp.name
    webAppHostName: webApp.properties.defaultHostName
    webAppPrincipalId: webApp.identity.principalId
    healthTestName: healthTestName
    actionGroupName: actionGroupName
    alertEmail: alertEmail
  }
}

// 7. GitHub deploy identity: a user-assigned managed identity that GitHub Actions signs in as
// through OIDC, so no Azure credential is stored anywhere. Its federated credential trusts only
// the repository's `production` environment, which allows only `main` - a fork, a pull request
// or another branch cannot get a token. It may deploy to the API web app and nothing else
// (Website Contributor on that one site).
resource deployIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (createDeployIdentity) {
  name: toLower('${appName}-deploy-${uniqueSuffix}')
  location: location
}

resource deployFederation 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = if (createDeployIdentity) {
  parent: deployIdentity
  name: 'github-production'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepository}:environment:production'
    audiences: [
      'api://AzureADTokenExchange'
    ]
  }
}

resource deployRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createDeployIdentity) {
  name: guid(webApp.id, toLower('${appName}-deploy-${uniqueSuffix}'), websiteContributorRoleId)
  scope: webApp
  properties: {
    principalId: deployIdentity!.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', websiteContributorRoleId)
  }
}

output staticWebAppName string = swaName
output staticWebAppUrl string = 'https://${createStaticWebApp ? newStaticWebApp!.properties.defaultHostname : existingStaticWebApp.properties.defaultHostname}'
output webAppName string = webApp.name
output apiUrl string = 'https://${webApp.properties.defaultHostName}'
output cosmosAccountName string = deployCosmos ? cosmosAccount.name : ''
output cosmosEndpoint string = deployCosmos ? cosmosAccount!.properties.documentEndpoint : ''
output deployClientId string = createDeployIdentity ? deployIdentity!.properties.clientId : ''
