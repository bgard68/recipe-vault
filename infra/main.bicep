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

@description('Deploy Log Analytics + Application Insights and send the API\'s telemetry there. Off by default so the deployment cannot incur ingestion charges; turn on when you need traces, then off again.')
param enableMonitoring bool = false

@description('GitHub repository whose production environment may deploy the API, as it appears in GitHub\'s OIDC subject: <owner>@<owner-id>/<repo>@<repo-id> (scripts/provision-azure.ps1 builds it). The ids pin the trust to this exact repository even if it is renamed or another is created under the old name. Empty: no deploy identity is created.')
param githubRepository string = ''

var uniqueSuffix = uniqueString(resourceGroup().id)
var cosmosAccountName = toLower('${appName}-cosmos-${uniqueSuffix}')
var hostingPlanName = toLower('${appName}-plan-${uniqueSuffix}')
var webAppName = toLower('${appName}-api-${uniqueSuffix}')
// Free and Shared tiers cannot keep the app loaded (Always On needs Basic or higher).
var isFreeOrSharedSku = contains(['F1', 'D1'], toUpper(appServiceSkuName))
var swaName = toLower('${appName}-web-${uniqueSuffix}')
var logAnalyticsName = toLower('${appName}-logs-${uniqueSuffix}')
var appInsightsName = toLower('${appName}-ai-${uniqueSuffix}')
var databaseName = 'RecipeVaultDb'
var containerName = 'Recipes'

// Built-in RBAC role definition IDs (zero passwords, zero keys, zero connection strings)
var cosmosDataContributorRoleId = '00000000-0000-0000-0000-000000000002'
var monitoringMetricsPublisherRoleId = '3913510d-42f4-4e42-8a64-420c390055eb'
var websiteContributorRoleId = 'de139f84-1756-47ae-9be6-808fbbe84772'
var createDeployIdentity = !empty(githubRepository)

// 1. Azure Cosmos DB for NoSQL — Free Tier (1,000 RU/s & 25 GB free)
// Local key-based authentication is DISABLED (`disableLocalAuth: true`).
resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = {
  name: cosmosAccountName
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableFreeTier: true
    disableLocalAuth: true
    // Both match the live account (read with `az cosmosdb show`), so a redeploy changes
    // neither. Without them the template sends the defaults and turns failover off.
    enableAutomaticFailover: true
    minimalTlsVersion: 'Tls12'
    consistencyPolicy: {
      defaultConsistencyLevel: 'Session'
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

resource cosmosDatabase 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-05-15' = {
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

resource cosmosContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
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
      // Only documents that set their own `ttl` (the 24-hour idempotency-key records planned
      // for stage 2) are deleted, by Cosmos DB itself in the background, using spare
      // provisioned throughput at no extra charge.
      defaultTtl: -1
      indexingPolicy: {
        indexingMode: 'consistent'
        automatic: true
        includedPaths: [
          {
            path: '/*'
          }
        ]
        excludedPaths: [
          {
            path: '/steps/*'
          }
          {
            path: '/notes/?'
          }
        ]
      }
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
resource staticWebApp 'Microsoft.Web/staticSites@2023-12-01' = {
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

// 4b. Log Analytics workspace + workspace-based Application Insights (Entra-only ingestion).
// Only with enableMonitoring: ingestion beyond the free allowance is billed per GB, so by
// default none of this exists and the API sends no telemetry (it skips it when
// APPLICATIONINSIGHTS_CONNECTION_STRING is unset). App Service's own log stream and metrics
// remain available either way.
resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = if (enableMonitoring) {
  name: logAnalyticsName
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    // Hard daily ingestion cap (whole GB; the type is int) to keep costs near the free allowance
    workspaceCapping: {
      dailyQuotaGb: 1
    }
  }
}

// Local (instrumentation-key) ingestion is DISABLED (`DisableLocalAuth: true`); telemetry needs Entra auth.
resource appInsights 'Microsoft.Insights/components@2020-02-02' = if (enableMonitoring) {
  name: appInsightsName
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalytics!.id
    IngestionMode: 'LogAnalytics'
    DisableLocalAuth: true
  }
}

// 5. Keyless ASP.NET Core API on App Service (System-Assigned Managed Identity — zero secrets
// in app settings). Settings use `__` for config sections, which is how ASP.NET Core on Linux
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
    siteConfig: {
      // .NET 11 is listed by App Service's Linux stacks API as 'dotnet|11' (earlier versions used
      // 'DOTNETCORE|<major>.0').
      linuxFxVersion: 'dotnet|11'
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      http20Enabled: true
      // F1/D1 cannot keep the app loaded; .github/workflows/keep-warm.yml pings it instead.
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
          name: 'Cosmos__Endpoint'
          value: cosmosAccount.properties.documentEndpoint
        }
        {
          name: 'Cosmos__DatabaseId'
          value: databaseName
        }
        {
          name: 'Cosmos__ContainerId'
          value: containerName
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
          value: 'https://${staticWebApp.properties.defaultHostname}'
        }
      ], enableMonitoring ? [
        {
          // Connection string identifies the component only; ingestion is authorized by the identity below
          name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
          value: appInsights!.properties.ConnectionString
        }
        {
          name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING'
          value: 'Authorization=AAD'
        }
      ] : [])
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

// 6. RBAC Role Assignments (Passwordless Managed Identity -> Cosmos DB & Application Insights)
resource appInsightsRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (enableMonitoring) {
  name: guid(appInsights.id, webApp.id, monitoringMetricsPublisherRoleId)
  scope: appInsights
  properties: {
    principalId: webApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', monitoringMetricsPublisherRoleId)
  }
}

resource cosmosRoleAssignment 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = {
  parent: cosmosAccount
  name: guid(cosmosAccount.id, webApp.id, cosmosDataContributorRoleId)
  properties: {
    roleDefinitionId: '${cosmosAccount.id}/sqlRoleDefinitions/${cosmosDataContributorRoleId}'
    principalId: webApp.identity.principalId
    scope: cosmosAccount.id
  }
}

// 7. GitHub deploy identity: a user-assigned managed identity that GitHub Actions signs in as
// through OIDC, so no Azure credential is stored anywhere. Its federated credential trusts only
// the repository's `production` environment, which has a required reviewer and allows only
// `main` - a fork, a pull request or another branch cannot get a token. It may deploy to the
// API web app and nothing else (Website Contributor on that one site).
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

output staticWebAppName string = staticWebApp.name
output staticWebAppUrl string = 'https://${staticWebApp.properties.defaultHostname}'
output webAppName string = webApp.name
output apiUrl string = 'https://${webApp.properties.defaultHostName}'
output cosmosAccountName string = cosmosAccount.name
output cosmosEndpoint string = cosmosAccount.properties.documentEndpoint
output deployClientId string = createDeployIdentity ? deployIdentity!.properties.clientId : ''
