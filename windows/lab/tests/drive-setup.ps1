# SPDX-License-Identifier: MPL-2.0
# Started by SetupHost.cs on its hidden desktop.
param([int]$Setup, [string]$Scenario, [string]$Log)
$ErrorActionPreference = 'Stop'
$find = { $Setup }.GetNewClosure()
try {
    Import-Module (Join-Path $PSScriptRoot '..\guest\guest.psm1')
    $run = if ($Scenario -eq 'Fail') { 'Install' } else { $Scenario }
    Invoke-SetupScenario $find $run 30
    [IO.File]::WriteAllText($Log, 'done')
    exit 0
} catch {
    [IO.File]::WriteAllText($Log, $_.Exception.Message)
    if ($Scenario -eq 'Fail') { exit 0 }
    exit 1
}
