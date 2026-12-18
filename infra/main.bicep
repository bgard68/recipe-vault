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

var uniqueSuffix = uniqueString(resourceGroup().id)
var cosmosAccountName = toLower('${appName}-cosmos-${uniqueSuffix}')
var storageAccountName = take(toLower(replace('${appName}st${uniqueSuffix}', '-', '')), 24)
var hostingPlanName = toLower('${appName}-plan-${uniqueSuffix}')
var functionAppName = toLower('${appName}-api-${uniqueSuffix}')
var swaName = toLower('${appName}-web-${uniqueSuffix}')
var logAnalyticsName = toLower('${appName}-logs-${uniqueSuffix}')
var appInsightsName = toLower('${appName}-ai-${uniqueSuffix}')
var databaseName = 'RecipeVaultDb'
var containerName = 'Recipes'
// Blob container that holds the Flex Consumption deployment package (read via managed identity, no keys)
var deploymentContainerName = 'app-package-${take(functionAppName, 32)}'

// Built-in RBAC role definition IDs (zero passwords, zero keys, zero connection strings)
var storageBlobDataOwnerRoleId = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
var storageTableDataContributorRoleId = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
var cosmosDataContributorRoleId = '00000000-0000-0000-0000-000000000002'
var monitoringMetricsPublisherRoleId = '3913510d-42f4-4e42-8a64-420c390055eb'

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

// 2. Azure Storage Account for Functions runtime — Shared Key access DISABLED
resource storageAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storageAccount
  name: 'default'
}

resource deploymentContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: deploymentContainerName
  properties: {
    publicAccess: 'None'
  }
}

// 3. Azure Functions Flex Consumption Plan (Linux only, one app per plan) with Managed Identity
resource hostingPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: hostingPlanName
  location: location
  sku: {
    name: 'FC1'
    tier: 'FlexConsumption'
  }
  kind: 'functionapp'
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

// 4b. Log Analytics workspace + workspace-based Application Insights (Entra-only ingestion)
resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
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
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: appInsightsName
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalytics.id
    IngestionMode: 'LogAnalytics'
    DisableLocalAuth: true
  }
}

// 5. Keyless Azure Functions API (System-Assigned Managed Identity — zero secrets in app settings)
resource functionApp 'Microsoft.Web/sites@2024-04-01' = {
  name: functionAppName
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: hostingPlan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storageAccount.properties.primaryEndpoints.blob}${deploymentContainer.name}'
          authentication: {
            type: 'SystemAssignedIdentity'
          }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 100
        instanceMemoryMB: 2048
      }
      // Flex Consumption supports Node.js 22/24 (20 is not offered on Flex)
      runtime: {
        name: 'node'
        version: '22'
      }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      cors: {
        allowedOrigins: [
          'https://${staticWebApp.properties.defaultHostname}'
        ]
        supportCredentials: false
      }
      appSettings: [
        {
          name: 'AzureWebJobsStorage__accountName'
          value: storageAccount.name
        }
        {
          name: 'COSMOS_ENDPOINT'
          value: cosmosAccount.properties.documentEndpoint
        }
        {
          name: 'COSMOS_DATABASE_ID'
          value: databaseName
        }
        {
          name: 'COSMOS_CONTAINER_ID'
          value: containerName
        }
        {
          name: 'ENTRA_AUTHORITY'
          value: entraAuthority
        }
        {
          name: 'ENTRA_CLIENT_ID'
          value: entraClientId
        }
        {
          name: 'ENTRA_API_AUDIENCE'
          value: !empty(entraApiAudience) ? entraApiAudience : entraClientId
        }
        {
          // Connection string identifies the component only; ingestion is authorized by the identity below
          name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
          value: appInsights.properties.ConnectionString
        }
        {
          name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING'
          value: 'Authorization=AAD'
        }
      ]
    }
  }
}

// Basic-auth (username/password) publishing is turned off for both FTP and the SCM site
// (Web Deploy, Git). Deployments go through GitHub Actions with OIDC, which these do not
// affect. See https://learn.microsoft.com/azure/app-service/configure-basic-auth-disable
// (Flex Consumption's own docs do not mention these policies; unproven until first deploy.)
resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: functionApp
  name: 'ftp'
  properties: {
    allow: false
  }
}

resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: functionApp
  name: 'scm'
  properties: {
    allow: false
  }
}

// 6. RBAC Role Assignments (Passwordless Managed Identity -> Storage, Cosmos DB & Application Insights)
// Storage roles follow the documented minimum for identity-based host storage
// (https://learn.microsoft.com/azure/azure-functions/manage-connections?pivots=functions-auth-identity&tabs=host):
// - Blob Data Owner on the account: the host keeps its own blobs (keys, leases) there, and the
//   deployment package container is in the same account. Not narrowed: Owner is the minimum.
// - Table Data Contributor: the host writes diagnostic events; without it it logs warnings.
// - No Queue Data Contributor: only blob triggers and Durable Functions need it, and this API
//   has HTTP triggers only. Add it back if either is introduced.
resource blobRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storageAccount.id, functionApp.id, storageBlobDataOwnerRoleId)
  scope: storageAccount
  properties: {
    principalId: functionApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataOwnerRoleId)
  }
}

resource tableRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storageAccount.id, functionApp.id, storageTableDataContributorRoleId)
  scope: storageAccount
  properties: {
    principalId: functionApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageTableDataContributorRoleId)
  }
}

resource appInsightsRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(appInsights.id, functionApp.id, monitoringMetricsPublisherRoleId)
  scope: appInsights
  properties: {
    principalId: functionApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', monitoringMetricsPublisherRoleId)
  }
}

resource cosmosRoleAssignment 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = {
  parent: cosmosAccount
  name: guid(cosmosAccount.id, functionApp.id, cosmosDataContributorRoleId)
  properties: {
    roleDefinitionId: '${cosmosAccount.id}/sqlRoleDefinitions/${cosmosDataContributorRoleId}'
    principalId: functionApp.identity.principalId
    scope: cosmosAccount.id
  }
}

output staticWebAppName string = staticWebApp.name
output staticWebAppUrl string = 'https://${staticWebApp.properties.defaultHostname}'
output functionAppName string = functionApp.name
output functionAppUrl string = 'https://${functionApp.properties.defaultHostName}'
output cosmosAccountName string = cosmosAccount.name
output cosmosEndpoint string = cosmosAccount.properties.documentEndpoint
