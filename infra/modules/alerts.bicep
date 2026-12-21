// The parts of the monitoring that depend on the web app: its permission to send telemetry,
// the availability test on its health endpoint, and the outage alerts. Deployed by main.bicep
// only with enableMonitoring, after the web app and monitoring.bicep.

@description('Azure region for the availability test (the Application Insights component\'s region).')
param location string

@description('Name of the Application Insights component monitoring.bicep created.')
param appInsightsName string

@description('Resource id of the API web app.')
param webAppId string

@description('Name of the API web app.')
param webAppName string

@description('Default host name of the API web app.')
param webAppHostName string

@description('Principal id of the API web app\'s system-assigned managed identity.')
param webAppPrincipalId string

@description('Name of the availability test; the health alert is named after it.')
param healthTestName string

@description('Name of the action group.')
param actionGroupName string

@secure()
@description('Address the alerts email. Empty: no action group is created and alerts show only in the portal. Secure so it is not shown in deployment history.')
param alertEmail string = ''

var monitoringMetricsPublisherRoleId = '3913510d-42f4-4e42-8a64-420c390055eb'
var createActionGroup = !empty(alertEmail)

resource appInsights 'Microsoft.Insights/components@2020-02-02' existing = {
  name: appInsightsName
}

// Passwordless telemetry: the web app's managed identity may publish to this component only.
// The name's inputs are the same strings main.bicep used before the module split, so an
// existing assignment is updated in place, not duplicated.
resource appInsightsRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(appInsights.id, webAppId, monitoringMetricsPublisherRoleId)
  scope: appInsights
  properties: {
    principalId: webAppPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', monitoringMetricsPublisherRoleId)
  }
}

// Action group: emails alertEmail. Created, and wired to the alerts, only when an address is
// given; otherwise the alerts still fire and show in the portal, but notify nobody.
resource alertActionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = if (createActionGroup) {
  name: actionGroupName
  location: 'global'
  properties: {
    groupShortName: 'rv-alerts'
    enabled: true
    emailReceivers: [
      {
        name: 'owner-email'
        emailAddress: alertEmail
        useCommonAlertSchema: true
      }
    ]
  }
}

var alertActions = createActionGroup
  ? [
      {
        actionGroupId: alertActionGroup.id
      }
    ]
  : []

// Standard availability test: GET /api/health every 15 minutes from ONE location. One location
// and the longest interval keep it to ~96 requests a day, so the F1 plan's daily CPU quota is
// barely touched (each run may wake an unloaded F1 app, hence the long timeout and retries).
// /api/health is anonymous and does not touch Cosmos DB, so this checks the API is up and
// answering, not that the database is reachable. Executions are billed - check current Azure
// pricing. The hidden-link tag ties the test to the Application Insights component.
resource healthTest 'Microsoft.Insights/webtests@2022-06-15' = {
  name: healthTestName
  location: location
  tags: {
    'hidden-link:${appInsights.id}': 'Resource'
  }
  kind: 'standard'
  properties: {
    SyntheticMonitorId: healthTestName
    Name: 'API health (GET /api/health)'
    Kind: 'standard'
    Enabled: true
    Frequency: 900
    Timeout: 120
    RetryEnabled: true
    Locations: [
      {
        // East US.
        Id: 'us-va-ash-azr'
      }
    ]
    Request: {
      RequestUrl: 'https://${webAppHostName}/api/health'
      HttpVerb: 'GET'
      ParseDependentRequests: false
    }
    ValidationRules: {
      ExpectedHttpStatusCode: 200
      SSLCheck: true
      SSLCertRemainingLifetimeCheck: 7
    }
  }
}

// Fires when the single test location reports a failure (after the test's own retries).
resource healthTestAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  name: '${healthTestName}-failing'
  location: 'global'
  properties: {
    description: 'The API health check (GET /api/health) is failing.'
    severity: 1
    enabled: true
    scopes: [
      healthTest.id
      appInsights.id
    ]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.WebtestLocationAvailabilityCriteria'
      webTestId: healthTest.id
      componentId: appInsights.id
      failedLocationCount: 1
    }
    actions: alertActions
  }
}

// Fires on more than 5 server errors (HTTP 5xx) from the API in 15 minutes. Uses App Service's
// own platform metric, which needs no telemetry ingestion.
resource serverErrorAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  name: '${webAppName}-http5xx'
  location: 'global'
  properties: {
    description: 'The API returned more than 5 server errors (HTTP 5xx) in 15 minutes.'
    severity: 2
    enabled: true
    scopes: [
      webAppId
    ]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'Http5xx'
          metricNamespace: 'Microsoft.Web/sites'
          metricName: 'Http5xx'
          operator: 'GreaterThan'
          threshold: 5
          timeAggregation: 'Total'
        }
      ]
    }
    actions: alertActions
  }
}
