# What is in the resource group already, so that a run leaves it there. Dot-source it after common.ps1.
# It defines functions only and changes nothing when run.

function Get-ResourceName {
    <# The names of one kind of resource in the group that this app's template could have made. #>
    param([Parameter(Mandatory)][string]$ResourceGroup, [Parameter(Mandatory)][string]$Kind, [Parameter(Mandatory)][string]$Like)
    $json = Invoke-Native az $Kind list --resource-group $ResourceGroup --query '[].name' --output json
    if (-not $json) { throw "Azure did not say what 'az $Kind list' finds in $ResourceGroup. Nothing was deployed; re-run." }
    @($json | ConvertFrom-Json | Where-Object { $_ -like $Like })
}

function Get-LiveResource {
    <#
        Whether the group has the Cosmos DB account, the name and address of its Static Web App, and the size
        of its App Service plan ('' when there is none).
        A failed read stops the script: taken for "nothing there", it would create a second one, or
        take the Cosmos settings away from the API.
    #>
    param([Parameter(Mandatory)][string]$ResourceGroup)
    $sites = @(Get-ResourceName $ResourceGroup staticwebapp 'recipe-vault-web-*')
    if ($sites.Count -gt 1) { throw "There is more than one Static Web App of this app in $ResourceGroup. Nothing was deployed." }
    $plans = Invoke-Native az appservice plan list --resource-group $ResourceGroup --query '[].{name: name, size: sku.name}' --output json
    if (-not $plans) { throw "Azure did not say which App Service plans are in $ResourceGroup. Nothing was deployed; re-run." }
    @{
        HasCosmos    = @(Get-ResourceName $ResourceGroup cosmosdb 'recipe-vault-cosmos-*').Count -gt 0
        StaticWebApp = if ($sites) { [string]$sites[0] } else { '' }
        WebOrigin    = if ($sites) { "https://$(Invoke-Native az staticwebapp show --resource-group $ResourceGroup --name $sites[0] --query defaultHostname --output tsv)" } else { '' }
        PlanSize     = @($plans | ConvertFrom-Json | Where-Object { $_.name -like 'recipe-vault-plan-*' } | ForEach-Object { $_.size }) -join ', '
    }
}
