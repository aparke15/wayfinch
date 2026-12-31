# SPDX-License-Identifier: MPL-2.0
# Inspect only the browser child started by test-browser.mjs. A negative
# result is meaningful only if we can see the base DLL in that same process.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable
)
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $Executable).ProviderPath
$app = Split-Path -Parent $path
$process = Get-Process -Id $BrowserProcess
$null = $process.Handle
if ($process.HasExited -or $process.Path -ne $path) {
    throw 'The browser process changed'
}

# The first check can run just after spawn, before Windows loads the base.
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
