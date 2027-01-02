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
//   $env:RV_DATABASE_PROVIDER  = '<Cosmos or Postgres>' (required: the database the API uses now, Cosmos or Postgres. The other one moves the live API to another database)
//   $env:RV_POSTGRES_CONNECTION_STRING = '<string>' (required with Postgres. With Cosmos, not set clears the one that is there. It holds a password - never write it into this file)
//   $env:RV_BACKUP_PUBLIC_KEY  = '<public key>'     (with Postgres; not set or empty turns the app's own backups OFF, also when they are on now)
//   $env:RV_COSMOS_CONTAINER_ID = '<container>'     (the Cosmos DB container the API uses now; not set means Recipes, also when the API uses another one now)
//   $env:RV_DEPLOY_COSMOS      = 'false'            (only for an installation on PostgreSQL without a Cosmos DB account; not set, one is created or updated)
//   $env:RV_OTHER_APP_SETTINGS = '{"<name>":"<value>"}'  (app settings of the API that the template does not know; not set REMOVES those that are there now. A value can be a secret - never write it into this file)
//   $env:RV_STATIC_WEB_APP_NAME = '<name>'          (the Static Web App that is there already, which is then left as it is; not set, it is created, or sent again without its GitHub link)
// scripts/provision-azure.ps1 sets all of these itself, except the API audience.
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
param databaseProvider = readEnvironmentVariable('RV_DATABASE_PROVIDER')
// Empty is for Cosmos only: with Postgres, main.bicep refuses it.
param postgresConnectionString = readEnvironmentVariable('RV_POSTGRES_CONNECTION_STRING', '')
param backupPublicKey = readEnvironmentVariable('RV_BACKUP_PUBLIC_KEY', '')
param cosmosContainerId = readEnvironmentVariable('RV_COSMOS_CONTAINER_ID', 'Recipes')
param deployCosmos = bool(readEnvironmentVariable('RV_DEPLOY_COSMOS', 'true'))
param otherAppSettings = json(readEnvironmentVariable('RV_OTHER_APP_SETTINGS', '{}'))
param existingStaticWebAppName = readEnvironmentVariable('RV_STATIC_WEB_APP_NAME', '')
