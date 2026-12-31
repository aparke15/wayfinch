# SPDX-License-Identifier: MPL-2.0
<#
.SYNOPSIS
Create, reset and collect results from clean Windows test environments. See docs/windows-lab.md.
.EXAMPLE
.\windows\lab\lab.ps1 Check
.EXAMPLE
.\windows\lab\lab.ps1 Build -Root E:\WayfinchLab -WindowsIso E:\iso\windows11.iso -AcceptWindowsLicense
.EXAMPLE
.\windows\lab\lab.ps1 New -Root E:\WayfinchLab -Name clean-1
.EXAMPLE
.\windows\lab\lab.ps1 Run -Root E:\WayfinchLab -Name clean-1 -Scenario Install -Package .\dist\0.1.0.3
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('Check', 'Build', 'New', 'List', 'Reset', 'Run', 'Collect', 'Remove', 'Sandbox')][string]$Action,
    [string]$Root,
    [string]$Name,
    # Build
    [string]$WindowsIso,
    [string]$Edition,
    [string]$Locale = 'en-US',
    [switch]$AcceptWindowsLicense,
    # New. Any of these three makes a coexistence environment.
    [string]$Preview,
    [string]$Beta,
    [string]$Brave,
    [string]$NetworkSwitch,
    [ValidateRange(4, 64)][int]$MemoryGB = 8,
    # Run
    [ValidateSet('Install', 'Update', 'Uninstall')][string]$Scenario,
    [string]$Package,
    # Sandbox: write the configuration without opening it.
    [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lab.psm1') -Force

function Need([string[]]$Names) {
    foreach ($item in $Names) { if (-not (Get-Variable -Name $item -ValueOnly)) { throw "$Action needs -$item." } }
}

if ($Action -ne 'Check') { Need 'Root' }
switch ($Action) {
    'Check' { ConvertTo-Json (Get-LabHost) -Depth 4 }
    'Build' {
        Need 'WindowsIso'
        if (-not $AcceptWindowsLicense) { throw 'Read the Windows license terms that came with the ISO, then add -AcceptWindowsLicense. Setup will not show them again.' }
        New-LabImage $Root $WindowsIso $Edition $Locale $NetworkSwitch $MemoryGB
    }
    'New' { Need 'Name'; New-LabEnvironment $Root $Name $Preview $Beta $Brave $NetworkSwitch $MemoryGB }
    'List' {
        Assert-LabHyperV
        $owner = Get-LabOwner (Assert-LabRoot $Root)
        Get-VM | Where-Object { $_.Notes -ceq $owner } | Select-Object Name, State, Uptime
    }
    'Reset' { Need 'Name'; Reset-LabEnvironment $Root $Name }
    'Run' {
        Need 'Name', 'Scenario'
        if ($Scenario -ne 'Uninstall') { Need 'Package' }
        (Invoke-LabScenario $Root $Name $Scenario $Package).checks
    }
    'Collect' { Need 'Name'; $null = Invoke-LabScenario $Root $Name 'Snapshot' '' }
    'Remove' { Need 'Name'; Assert-LabHyperV; Remove-LabVM (Assert-LabRoot $Root) $Name }
    'Sandbox' {
        Need 'Package'
        $file = New-LabSandbox $Root $Package
        if ($NoStart) { $file }
        elseif (-not (Test-Path -LiteralPath "$env:SystemRoot\System32\WindowsSandbox.exe")) { throw "Windows Sandbox is not enabled. The configuration is ready at $file" }
        else { Start-Process -FilePath "$env:SystemRoot\System32\WindowsSandbox.exe" -ArgumentList "`"$file`""; "Results: $(Split-Path $file -Parent)\results" }
    }
}
