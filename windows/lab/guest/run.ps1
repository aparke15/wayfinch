# SPDX-License-Identifier: MPL-2.0
# Runs one scenario on the tester's desktop and writes result.json. Refuses any PC that is not a test environment.
param(
    [Parameter(Mandatory)][ValidateSet('Install', 'Update', 'Uninstall', 'Brave', 'Snapshot')][string]$Scenario,
    [string]$Package = (Join-Path $PSScriptRoot '..\package'),
    [string]$Results = (Join-Path $PSScriptRoot '..\results')
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'guest.psm1') -Force
$kind = Assert-LabGuest
$products = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\products.json') -Raw | ConvertFrom-Json
$result = [ordered]@{
    scenario = $Scenario; kind = $kind; started = [DateTime]::UtcNow.ToString('o'); passed = $false
    error = $null; package = $null; browser = $null; checks = @(); before = $null; after = $null
}

# Every Setup in this environment belongs to this test.
$find = { @(Get-Process -Name 'WayfinchSetup*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }

function Test-Browser([string]$Path) {
    # The default profile is safe here because the whole environment is disposable.
    $process = Start-Process -FilePath $Path -ArgumentList '--no-first-run', '--no-default-browser-check' -PassThru
    $null = $process.Handle # Keeps the exit code readable.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not $process.HasExited -and $process.MainWindowHandle -eq 0 -and $clock.Elapsed.TotalSeconds -lt 90) {
        Start-Sleep -Milliseconds 500
        $process.Refresh()
    }
    if ($process.HasExited) { throw "The browser exited with code $($process.ExitCode) before showing a window" }
    if ($process.MainWindowHandle -eq 0) { $process.Kill(); throw 'The browser showed no window within 90 seconds' }
    $seconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    $null = $process.CloseMainWindow()
    if (-not $process.WaitForExit(60000)) { $process.Kill(); throw 'The browser did not close' }
    return [ordered]@{ windowAfterSeconds = $seconds; exitCode = $process.ExitCode }
}

function Save-Screen([string]$Path) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [Windows.Forms.SystemInformation]::VirtualScreen
    $image = New-Object Drawing.Bitmap $area.Width, $area.Height
    $graphics = [Drawing.Graphics]::FromImage($image)
    try { $graphics.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size); $image.Save($Path) }
    finally { $graphics.Dispose(); $image.Dispose() }
}

try {
    $result.before = Get-LabSnapshot $products
    $root = Join-Path $env:LOCALAPPDATA $products.preview.installFolder
    $version = $null
    if ($Scenario -in 'Install', 'Update') {
        $wfu = (Resolve-Path -LiteralPath (Join-Path $Package 'Wayfinch.wfu')).ProviderPath
        $setup = (Resolve-Path -LiteralPath (Join-Path $Package 'WayfinchSetup.exe')).ProviderPath
        # Setup is a window program. The pipe makes PowerShell wait for it.
        $verified = & $setup --verify $wfu | Out-String
        if ($LASTEXITCODE -or $verified -notmatch 'Valid Wayfinch package (\S+)') { throw "The package did not verify: $verified" }
        $version = $Matches[1]
        $result.package = [ordered]@{
            version = $version
            setupSha256 = (Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant()
            wfuSha256 = (Get-FileHash -LiteralPath $wfu).Hash.ToLowerInvariant()
        }
    }
    if ($Scenario -eq 'Install' -and $result.before.products.preview.folder) { throw 'Wayfinch is already installed. Reset the environment first.' }
    if ($Scenario -in 'Update', 'Uninstall' -and -not $result.before.products.preview.browser) { throw 'Wayfinch is not installed yet.' }

    switch ($Scenario) {
        'Install'   { $null = Start-Process -FilePath $setup -PassThru }
        'Update'    { $null = Start-Process -FilePath (Join-Path $root $products.preview.setup) -ArgumentList "`"$wfu`"" -PassThru }
        'Uninstall' { $null = Start-Process -FilePath (Join-Path $root $products.preview.setup) -ArgumentList '--uninstall' -PassThru }
        'Brave' {
            $installer = @(Get-ChildItem -LiteralPath $Package -Filter 'Brave*.exe')
            if ($installer.Count -ne 1) { throw 'Expected one Brave installer' }
            $process = Start-Process -FilePath $installer[0].FullName -ArgumentList '/silent', '/install' -PassThru
            $null = $process.Handle
            # An unexpected elevation prompt would otherwise wait forever.
            if (-not $process.WaitForExit(600000)) { throw 'The Brave installer did not finish within 10 minutes' }
            if ($process.ExitCode) { throw "The Brave installer returned $($process.ExitCode)" }
        }
    }
    if ($Scenario -in 'Install', 'Update', 'Uninstall') { Invoke-SetupScenario $find $Scenario }
    if ($Scenario -in 'Install', 'Update') { $result.browser = Test-Browser (Join-Path $root $products.preview.browser) }
    if ($Scenario -eq 'Uninstall') {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while ((Test-Path -LiteralPath $root) -and $clock.Elapsed.TotalSeconds -lt 30) { Start-Sleep -Milliseconds 500 }
    }
    $result.after = Get-LabSnapshot $products
    if ($Scenario -eq 'Brave') {
        $result.checks = @(
            [ordered]@{ name = 'Brave installed for the tester'; passed = $result.after.products.brave.browser }
            [ordered]@{ name = 'Wayfinch left alone'; passed = (ConvertTo-Json $result.before.products.preview) -ceq (ConvertTo-Json $result.after.products.preview) }
        )
    } elseif ($Scenario -ne 'Snapshot') {
        $result.checks = @(Compare-LabSnapshot $result.before $result.after $Scenario $kind $version)
    }
    $result.passed = @($result.checks | Where-Object { -not $_.passed }).Count -eq 0
} catch {
    $result.error = $_.Exception.Message
    try { Save-Screen (Join-Path $Results 'failure.png') } catch { }
} finally {
    $result.finished = [DateTime]::UtcNow.ToString('o')
    # The host waits for the final name, so it never reads half a file.
    $partial = Join-Path $Results 'result.partial'
    [IO.File]::WriteAllText($partial, (ConvertTo-Json $result -Depth 8))
    Move-Item -LiteralPath $partial -Destination (Join-Path $Results 'result.json') -Force
}
