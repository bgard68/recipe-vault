// =============================================================================
// RecipeVault - the Microsoft Entra External ID tenant that users sign in to
// =============================================================================
// Kept apart from main.bicep on purpose: a tenant is created once, its sub-domain can
// never change, and it outlives redeploys of the app. scripts/new-entra-tenant.ps1
// deploys this file; scripts/setup-entra.ps1 then configures sign-in inside the tenant.
//
// The resource type is a preview API (2023-05-17-preview is the newest documented
// version). It creates a real, separate directory whose usage is billed to this
// subscription: the first 50,000 monthly active users are free.
//
// No secrets: every value here is a public identifier.
// =============================================================================

targetScope = 'resourceGroup'

@description('Initial sub-domain: <tenantSubdomain>.onmicrosoft.com. Globally unique, letters and digits only, and permanent.')
@minLength(1)
@maxLength(26)
param tenantSubdomain string

@description('Display name of the tenant.')
param tenantDisplayName string = 'RecipeVault'

@description('Two-letter country code. Decides where the directory data is kept, and cannot be changed later.')
@minLength(2)
@maxLength(2)
param countryCode string = 'US'

@description('Data location for the tenant.')
@allowed([
  'United States'
  'Europe'
  'Asia Pacific'
  'Australia'
])
param dataLocation string = 'United States'

resource tenant 'Microsoft.AzureActiveDirectory/ciamDirectories@2023-05-17-preview' = {
  // The service wants the whole domain as the name: a bare sub-domain is rejected with
  // "The domain suffix specified '' and correct value is 'onmicrosoft.com'".
  // BCP335 is a false positive: the type's 26-character limit is the sub-domain's, which
  // the parameter already enforces; the service itself requires the longer full domain.
  #disable-next-line BCP335
  name: '${tenantSubdomain}.onmicrosoft.com'
  location: dataLocation
  // The service accepts only Base/A0, whatever the template reference lists: Standard is
  // rejected with "Please use SKU name: 'Base', SKU tier: 'A0'".
  sku: {
    name: 'Base'
    tier: 'A0'
  }
  properties: {
    createTenantProperties: {
      displayName: tenantDisplayName
      countryCode: countryCode
    }
  }
}

output tenantId string = tenant.properties.tenantId
output domainName string = tenant.properties.domainName
