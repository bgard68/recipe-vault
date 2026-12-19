using 'main.bicep'

// Deploy-time values come from environment variables, so this file holds none and is safe to
// commit to a public repository. Set them in the shell that runs the deployment:
//   $env:RV_ENTRA_AUTHORITY    = 'https://<tenant-subdomain>.ciamlogin.com/<tenant-id>/v2.0'
//   $env:RV_ENTRA_CLIENT_ID    = '<spa-client-id>'
//   $env:RV_ENTRA_API_AUDIENCE = '<api-audience>'   (optional; defaults to the client ID)
// Subscription, tenant and region come from the az login session and the resource group.

param entraAuthority = readEnvironmentVariable('RV_ENTRA_AUTHORITY')
param entraClientId = readEnvironmentVariable('RV_ENTRA_CLIENT_ID')
param entraApiAudience = readEnvironmentVariable('RV_ENTRA_API_AUDIENCE', '')
