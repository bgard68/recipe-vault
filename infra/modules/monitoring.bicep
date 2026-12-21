// Telemetry store for the API: a Log Analytics workspace and a workspace-based Application
// Insights component (Entra-only ingestion). Deployed by main.bicep only with enableMonitoring.
//
// This half of the monitoring has no dependency on the web app, because the web app's app
// settings need its connection string. Everything that does depend on the web app (the
// telemetry role assignment, the availability test and the alerts) is in alerts.bicep, which
// main.bicep deploys after the web app. One module for both would be a dependency cycle.

@description('Azure region for the workspace and the component.')
param location string

@description('Name of the Log Analytics workspace.')
param logAnalyticsName string

@description('Name of the Application Insights component.')
param appInsightsName string

// Ingestion beyond the free allowance is billed per GB, so the workspace has a hard daily cap.
// With monitoring off, none of this exists and the API sends no telemetry (it skips it when
// APPLICATIONINSIGHTS_CONNECTION_STRING is unset); App Service's own log stream and metrics
// remain available either way.
resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsName
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    // Hard daily ingestion cap: 0.15 GB/day is about 4.5-4.7 GB a month, meant to stay within
    // Log Analytics' monthly free ingestion allowance (check current Azure pricing; the
    // allowance and its terms can change). Ingestion stops for the rest of the day at the cap.
    // Bicep has no decimal literal, hence json(); the property is a number, not an int.
    workspaceCapping: {
      dailyQuotaGb: json('0.15')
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

// Identifies the component only; ingestion is authorized by the web app's managed identity.
output connectionString string = appInsights.properties.ConnectionString
output appInsightsId string = appInsights.id
