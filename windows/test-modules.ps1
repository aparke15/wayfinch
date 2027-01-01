# SPDX-License-Identifier: MPL-2.0
# Inspect only the test browser and the renderers it reported over DevTools.
# Require a known engine image before concluding that a library is absent.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable,
    [string]$Renderers,
    [switch]$ExpectNoCore
)
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $Executable).ProviderPath
$app = Split-Path -Parent $path
$process = Get-Process -Id $BrowserProcess
$null = $process.Handle
if ($process.HasExited -or $process.Path -ne $path) {
    throw 'The browser process changed'
}

$rustModules = 'wayfinch.dll', 'blocking.dll', 'recall.dll'
if ($Renderers) {
    $checked = 0
    foreach ($childId in $Renderers.Split(',')) {
        # A spare renderer can exit while the list crosses the pipe.
        $child = Get-Process -Id ([int]$childId) -ErrorAction SilentlyContinue
        if (!$child -or $child.HasExited) { continue }
        $null = $child.Handle
        if ($child.Path -ne $path) { throw 'The renderer process changed' }
        $images = $child.Modules
        if ($images.ModuleName | Where-Object { $_ -in $rustModules }) {
            throw 'A renderer loaded a browser-only Wayfinch DLL'
        }
        if ($images.FileName -contains (Join-Path $app 'chrome.dll')) { $checked++ }
    }
    if (!$checked) { throw 'No live renderer with the expected engine' }
}
if ($ExpectNoCore) {
    $images = $process.Modules
    if ($images.FileName -notcontains (Join-Path $app 'chrome.dll')) { throw 'Missing browser engine' }
    if ($images.ModuleName | Where-Object { $_ -in $rustModules }) {
        throw 'The browser loaded Rust code with an unverified core'
    }
    return
}

# A check just after spawn can run before the profile worker loads the core.
$deadline = [DateTime]::UtcNow.AddSeconds(5)
do {
    $process.Refresh()
    if ($process.HasExited) { throw 'The browser process exited' }
    $modules = $process.Modules
    if ($modules.FileName -contains (Join-Path $app 'wayfinch.dll')) { break }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Missing Wayfinch base module' }
    Start-Sleep -Milliseconds 35
} while ($true)

$installed = Join-Path $app 'wayfinch-modules'
foreach ($module in $modules) {
    if ($module.ModuleName -in 'blocking.dll', 'recall.dll') {
        if ($module.FileName -ne (Join-Path $installed $module.ModuleName)) {
            throw 'Package loaded from an unexpected directory'
        }
        [System.IO.Path]::GetFileNameWithoutExtension($module.ModuleName).ToLowerInvariant()
    }
}
