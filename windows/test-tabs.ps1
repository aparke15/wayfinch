# SPDX-License-Identifier: MPL-2.0
# Read or select the native tabs opened by test-tabs.mjs. Every command prints
# one JSON object. Only windows of the given test process are inspected, and
# selection uses UI Automation patterns rather than system input.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable,
    [ValidateSet('State', 'SelectGarden', 'SelectOrchard', 'EditAddress')]
    [string]$CommandName = 'State'
)
$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $BrowserProcess).Path -ne (Resolve-Path -LiteralPath $Executable).Path) {
    throw 'The browser process changed'
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class WayfinchTabWindows {
    private delegate bool Callback(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr handle, StringBuilder name, int count);

    public static IntPtr[] Get(int pid) {
        var windows = new List<IntPtr>();
        EnumWindows((window, unused) => {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != pid) return true;
            var name = new StringBuilder(256);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() == "Chrome_WidgetWin_1") windows.Add(window);
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
}
'@

# The control type finds the role. The class suffix keeps web content out while
# accepting both Chromium's views and subclasses of them.
function Find-NativeControls($Root, $Type, [string]$Class) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
    foreach ($item in $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($item.Current.ProcessId -eq $BrowserProcess -and $item.Current.ClassName -like $Class) {
            $item
        }
    }
}
function Get-Layout($Element) {
    $bounds = $Element.Current.BoundingRectangle
    $visible = -not $Element.Current.IsOffscreen -and -not $bounds.IsEmpty -and
        $bounds.Width -gt 0 -and $bounds.Height -gt 0
    # An empty rectangle holds infinities, which JSON cannot represent.
    if ($bounds.IsEmpty) { $bounds = @{Left = 0; Top = 0; Right = 0; Bottom = 0; Width = 0} }
    [ordered]@{
        visible = $visible
        left = $bounds.Left
        top = $bounds.Top
        right = $bounds.Right
        bottom = $bounds.Bottom
        width = $bounds.Width
    }
}

$types = [System.Windows.Automation.ControlType]
$selection = [System.Windows.Automation.SelectionItemPattern]::Pattern
$prefix = 'Field notes '
$problem = 'no window was found'
$deadline = [DateTime]::UtcNow.AddSeconds(5)
do {
    try {
        $found = @(foreach ($handle in [WayfinchTabWindows]::Get($BrowserProcess)) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
            $tabs = @(Find-NativeControls $window $types::TabItem '*Tab')
            if (@($tabs | Where-Object { $_.Current.Name.StartsWith($prefix) }).Count) {
                @{window = $window; tabs = $tabs}
            }
        })
        if ($found.Count -ne 1) {
            $problem = "$($found.Count) windows contained the test tabs"
        } elseif ($CommandName.StartsWith('Select')) {
            $title = $prefix + $CommandName.Substring('Select'.Length).ToLowerInvariant()
            $match = @($found[0].tabs | Where-Object { $_.Current.Name.StartsWith($title) })
            if ($match.Count -eq 1) {
                $match[0].GetCurrentPattern($selection).Select()
                [ordered]@{requested = $title} | ConvertTo-Json -Compress
                exit 0
            }
            $problem = "$($match.Count) tabs matched '$title'"
        } else {
            $toolbars = @(Find-NativeControls $found[0].window $types::ToolBar '*ToolbarView')
            $fields = @(foreach ($toolbar in $toolbars) {
                foreach ($edit in Find-NativeControls $toolbar $types::Edit '*OmniboxViewViews') {
                    @{toolbar = $toolbar; edit = $edit}
                }
            })
            if ($fields.Count -eq 1) {
                $edit = $fields[0].edit
                $value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                if ($CommandName -eq 'EditAddress') {
                    # Change the test field without sending keystrokes or navigating.
                    $value.SetValue('garden.example.invalid/wayfinch')
                    [ordered]@{edited = $true} | ConvertTo-Json -Compress
                    exit 0
                }
                $chips = @(Find-NativeControls $fields[0].toolbar $types::Button '*LocationIconView' |
                    Where-Object { (Get-Layout $_).visible })
                $shields = @(Find-NativeControls $fields[0].toolbar $types::Button 'BraveShieldsActionView' |
                    Where-Object { (Get-Layout $_).visible })
                $state = [ordered]@{
                    tabs = @(foreach ($tab in $found[0].tabs) {
                        [ordered]@{
                            name = $tab.Current.Name
                            selected = $tab.GetCurrentPattern($selection).Current.IsSelected
                            layout = Get-Layout $tab
                        }
                    })
                    toolbar = Get-Layout $fields[0].toolbar
                    settings = [bool]@(Find-NativeControls $fields[0].toolbar $types::Button 'SettingsButton' |
                        Where-Object { (Get-Layout $_).visible }).Count
                    # Each tab layout has its own button, and only one is shown.
                    tabSearch = [bool]@(Find-NativeControls $found[0].window $types::Button 'TabStripFlatEdgeButton' |
                        Where-Object { (Get-Layout $_).visible }).Count
                    address = [ordered]@{
                        shields = $shields.Count -eq 1
                        identity = $(if ($chips.Count -eq 1) { $chips[0].Current.Name } else { '' })
                        value = $value.Current.Value
                        editable = $edit.Current.IsEnabled -and -not $value.Current.IsReadOnly
                        layout = Get-Layout $edit
                    }
                }
                $state | ConvertTo-Json -Depth 5 -Compress
                exit 0
            }
            $problem = "$($fields.Count) native address fields were found"
        }
    } catch {
        # A tab or window may be replaced while its properties are being read.
        $cause = $_.Exception.GetBaseException()
        if ($cause -isnot [System.Windows.Automation.ElementNotAvailableException]) { throw }
        $problem = $cause.Message
    }
    Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
throw "$CommandName failed: $problem"
