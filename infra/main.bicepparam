using 'main.bicep'

// Deploy-time values come from environment variables, so this file holds none and is safe to
// commit to a public repository. Set them in the shell that runs the deployment:
//   $env:RV_ENTRA_AUTHORITY    = 'https://<tenant-subdomain>.ciamlogin.com/<tenant-id>/v2.0'
//   $env:RV_ENTRA_CLIENT_ID    = '<spa-client-id>'
//   $env:RV_ENTRA_API_AUDIENCE = '<api-audience>'   (optional; defaults to the client ID)
//   $env:RV_GITHUB_REPOSITORY  = '<owner>@<owner-id>/<repo>@<repo-id>'   (optional; creates the GitHub deploy identity)
//   $env:RV_ENABLE_MONITORING  = 'true'             (optional; Application Insights, health check and alerts - billed, so off by default)
//   $env:RV_ALERT_EMAIL        = '<address>'        (optional, with monitoring; who the alerts email - never write it into this file)
//   $env:RV_SHARING_REPORT_EMAIL = '<address>'      (where readers report a shared recipe; not set or empty turns sharing OFF, also when it is on now - never write it into this file)
//   $env:RV_SHARING_ENABLED      = 'false'          (keeps sharing recipes paused; not set ends a pause)
//   $env:RV_SHARING_BLOCKED_LINKS = '<hashes>'      (the shared links that were taken down; not set or empty opens them all again - never write it into this file)
//   $env:RV_DELETED_RECIPES_ENABLED = 'false'       (keeps Recently deleted switched off; not set switches it on)
//   $env:RV_PUBLISHING_OWNER_USER_ID = '<user-id>'  (the one account that may make recipes public; not set or empty turns public recipes OFF, also when they are on now - never write it into this file)
// scripts/provision-azure.ps1 sets all of these itself.
// Subscription, tenant and region come from the az login session and the resource group.

param entraAuthority = readEnvironmentVariable('RV_ENTRA_AUTHORITY')
param entraClientId = readEnvironmentVariable('RV_ENTRA_CLIENT_ID')
param entraApiAudience = readEnvironmentVariable('RV_ENTRA_API_AUDIENCE', '')
param githubRepository = readEnvironmentVariable('RV_GITHUB_REPOSITORY', '')
param enableMonitoring = bool(readEnvironmentVariable('RV_ENABLE_MONITORING', 'false'))
param alertEmail = readEnvironmentVariable('RV_ALERT_EMAIL', '')
param sharingReportEmail = readEnvironmentVariable('RV_SHARING_REPORT_EMAIL', '')
param sharingEnabled = bool(readEnvironmentVariable('RV_SHARING_ENABLED', 'true'))
param sharingBlockedLinks = readEnvironmentVariable('RV_SHARING_BLOCKED_LINKS', '')
param deletedRecipesEnabled = bool(readEnvironmentVariable('RV_DELETED_RECIPES_ENABLED', 'true'))
param publishingOwnerUserId = readEnvironmentVariable('RV_PUBLISHING_OWNER_USER_ID', '')
