# The GitHub environment that the deploy workflows run in, and the sign-in values stored at GitHub.
# Dot-source it after common.ps1. It defines functions only and changes nothing when run.

function Read-SignInVariable {
    <# The VITE_ENTRA_* repository variables that an earlier run set, as Read-EnvFile returns them. #>
    param([Parameter(Mandatory)][string]$Repository)
    $values = @{}
    $json = Invoke-Native gh variable list --repo $Repository --json 'name,value'
    foreach ($variable in @($json | ConvertFrom-Json | Where-Object { $_.name -like 'VITE_ENTRA_*' })) { $values[$variable.name] = [string]$variable.value }
    $values
}

function Confirm-ProductionEnvironment {
    <#
        Creates the repository's production environment, which only main may deploy to, when there is
        none. An existing one is never changed: its rules are the owner's. Azure trusts every job that
        runs in it, so rules other than "only main" are pointed out.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Mandatory)][string]$Repository)
    $path = "repos/$Repository/environments/production"
    # Every page: a production environment missed here would have its rules replaced by the PUT below.
    # gh runs the --jq on each page and prints a name a line.
    $list = Invoke-Native gh api --paginate "repos/$Repository/environments?per_page=100" --jq '.environments[].name'
    # A script block, not `ForEach-Object Trim`: that form obeys -WhatIf and -Confirm, and would skip names.
    $names = @($list -split '\r?\n' | ForEach-Object { $_.Trim() })
    if ($names -notcontains 'production') {
        if (-not $PSCmdlet.ShouldProcess($Repository, "create the 'production' environment, for the main branch only")) {
            if ($WhatIfPreference) { return }
            throw "Without the 'production' environment there is no place for the deployment's secrets, and its creation was refused. Nothing was changed."
        }
        # In this order a failure in between leaves an environment that no branch may deploy to.
        Invoke-Native gh api --method PUT $path --field 'deployment_branch_policy[protected_branches]=false' `
            --field 'deployment_branch_policy[custom_branch_policies]=true' | Out-Null
        Invoke-Native gh api --method POST "$path/deployment-branch-policies" --raw-field name=main | Out-Null
        Write-Ok "'production' environment created, for the main branch only"
        return
    }
    Write-Ok "'production' environment exists"
    $rule = Invoke-Native gh api $path --jq 'if .deployment_branch_policy == null then "any" elif .deployment_branch_policy.custom_branch_policies then "custom" else "protected" end'
    if ($rule -eq 'any') {
        Write-Warning "Every branch may deploy to 'production'. Limit it to main: Settings > Environments > production."
    } elseif ($rule -eq 'protected') {
        Write-Info 'every protected branch may deploy to it'
    } elseif ($rule -eq 'custom') {
        $list = Invoke-Native gh api --paginate "$path/deployment-branch-policies?per_page=100" --jq '.branch_policies[] | (.type // "branch") + " " + .name'
        $allowed = @($list -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if ($allowed.Count -eq 0) {
            Write-Warning "No branch may deploy to 'production'. Add main: Settings > Environments > production."
        } elseif ($allowed.Count -ne 1 -or $allowed[0] -cne 'branch main') {
            Write-Warning "More or other than the main branch may deploy to 'production': $($allowed -join ', '). Limit it to main: Settings > Environments > production."
        }
    }
}
