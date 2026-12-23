param(
    [int]$MaxNodes = 4000,
    [int]$MaxMs = 6000,
    [int]$TargetPid = 0,
    [string]$ProcessName = 'rekordbox',
    [switch]$Watch
)
# Read-only rekordbox UI Automation rich probe (rbprobe-tree/v1, platform=uia).
#   One-shot : powershell -File rekordbox-probe.ps1 [-TargetPid N] [-MaxNodes N] [-MaxMs N]
#   Watch    : powershell -File rekordbox-probe.ps1 -Watch
#              stdin commands: "scan [pid]" | "detect [pid]" | "quit"
#              stdout: one JSON object per command
# Does not inject, click or modify rekordbox. Read errors are reported, never thrown to stdout.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}

$script:ProcessName = $ProcessName
$script:UiaReady = $false
$script:Win32Ready = $false
$script:UiaFastReady = $false
$script:UiaFastFailed = $false
$script:Walker = $null

function Add-Win32Helpers {
    if ($script:Win32Ready) { return }
    $code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class YinshuWinInfo {
    public IntPtr Hwnd;
    public int Pid;
    public bool Visible;
    public bool Minimized;
    public bool ToolWindow;
    public string Title;
    public string ClassName;
    public int X;
    public int Y;
    public int W;
    public int H;
}

public static class YinshuWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int maxCount);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hWnd, int index);

    public static List<YinshuWinInfo> WindowsForPid(int pid) {
        var list = new List<YinshuWinInfo>();
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            uint wp;
            GetWindowThreadProcessId(h, out wp);
            if ((int)wp != pid) return true;
            var info = new YinshuWinInfo();
            info.Hwnd = h;
            info.Pid = pid;
            info.Visible = IsWindowVisible(h);
            info.Minimized = IsIconic(h);
            info.ToolWindow = (GetWindowLong(h, -20) & 0x80) != 0;
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            info.Title = sb.ToString();
            var cls = new StringBuilder(256);
            GetClassName(h, cls, cls.Capacity);
            info.ClassName = cls.ToString();
            RECT r;
            if (GetWindowRect(h, out r)) {
                info.X = r.Left;
                info.Y = r.Top;
                info.W = r.Right - r.Left;
                info.H = r.Bottom - r.Top;
            }
            list.Add(info);
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
'@
    Add-Type -TypeDefinition $code -Language CSharp
    $script:Win32Ready = $true
}

function Initialize-Uia {
    Add-Win32Helpers
    if ($script:UiaReady) { return }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    try { Add-Type -AssemblyName System.Windows.Forms } catch {}
    $script:Walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $script:UiaReady = $true
}

function Get-MonotonicSeconds {
    try {
        $freq = [double][System.Diagnostics.Stopwatch]::Frequency
        if ($freq -gt 0) {
            return ([double][System.Diagnostics.Stopwatch]::GetTimestamp()) / $freq
        }
    } catch {}
    try { return ([Environment]::TickCount64) / 1000.0 } catch {}
    return 0.0
}

function Get-ScreenBounds {
    $out = New-Object 'System.Collections.Generic.List[object]'
    try {
        $screens = [System.Windows.Forms.Screen]::AllScreens
        foreach ($s in $screens) {
            $b = $s.Bounds
            if ($b.Width -gt 0 -and $b.Height -gt 0) {
                $out.Add(@{ x = [double]$b.X; y = [double]$b.Y; width = [double]$b.Width; height = [double]$b.Height })
            }
        }
    } catch {}
    return $out.ToArray()
}

function Get-RekordboxProcesses {
    $list = @()
    try { $list = @(Get-Process -Name $script:ProcessName -ErrorAction SilentlyContinue) } catch { $list = @() }
    return $list
}

function Find-RekordboxProcess([int]$wantedPid) {
    $list = @(Get-RekordboxProcesses)
    if ($list.Count -eq 0) { return $null }
    if ($wantedPid -gt 0) {
        $hit = @($list | Where-Object { $_.Id -eq $wantedPid })
        if ($hit.Count -gt 0) { return $hit[0] }
    }
    $withWin = @($list | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($withWin.Count -gt 0) {
        $titled = @($withWin | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
        if ($titled.Count -gt 0) { return $titled[0] }
        return $withWin[0]
    }
    return $list[0]
}

function Get-ProcessVersion($p) {
    if ($null -eq $p) { return $null }
    try {
        $vi = $p.MainModule.FileVersionInfo
        $v = $null
        try { $v = [string]$vi.ProductVersion } catch {}
        if (-not $v) { try { $v = [string]$vi.FileVersion } catch {} }
        if ($v) {
            $v = $v.Trim()
            $m = [regex]::Match($v, '^\d+(?:\.\d+){0,3}')
            if ($m.Success) { return $m.Value }
        }
    } catch {}
    return $null
}

function Get-BaseResult([string]$status, [string]$platform, [int]$procId, [bool]$permission) {
    $nowMs = 0
    try { $nowMs = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() } catch {}
    return @{
        schema = 'rbprobe-tree/v1'
        platform = 'uia'
        status = $status
        reason = ''
        reason_code = $status
        instance_id = $(if ($procId -gt 0) { "pid:$procId" } else { $null })
        app_version = $null
        captured_at_monotonic = (Get-MonotonicSeconds)
        observed_at_ms = $nowMs
        permission = $permission
        truncated = $false
        errors = @()
        roots = @()
        displays = @()
        nodesScanned = 0
        elapsedMs = 0
    }
}

function New-CaptureContext([int]$maxNodesIn, [int]$maxMsIn) {
    return @{
        MaxNodes = $(if ($maxNodesIn -gt 50) { $maxNodesIn } else { 4000 })
        MaxMs = $(if ($maxMsIn -gt 200) { $maxMsIn } else { 6000 })
        Watch = [System.Diagnostics.Stopwatch]::StartNew()
        Scanned = 0
        Truncated = $false
        Denied = $false
        Errors = New-Object 'System.Collections.Generic.HashSet[string]'
    }
}

function Add-ContextError($ctx, [string]$code) {
    if ($null -eq $ctx -or -not $code) { return }
    try { [void]$ctx.Errors.Add($code) } catch {}
}

function Get-NumericText([double]$v) {
    if ([double]::IsNaN($v) -or [double]::IsInfinity($v)) { return $null }
    return $v.ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

function Get-UiaFrame($cur) {
    if ($null -eq $cur) { return $null }
    try {
        $r = $cur.BoundingRectangle
        if ($null -eq $r) { return $null }
        $x = [double]$r.X; $y = [double]$r.Y; $w = [double]$r.Width; $h = [double]$r.Height
        if ([double]::IsNaN($x) -or [double]::IsNaN($y) -or [double]::IsNaN($w) -or [double]::IsNaN($h)) { return $null }
        if ([double]::IsInfinity($x) -or [double]::IsInfinity($y) -or [double]::IsInfinity($w) -or [double]::IsInfinity($h)) { return $null }
        if ($w -le 0 -or $h -le 0) { return $null }
        return @{ x = $x; y = $y; width = $w; height = $h }
    } catch {}
    return $null
}

function Get-ControlTypeName($cur) {
    try {
        $ct = $cur.ControlType
        if ($null -ne $ct) {
            $pn = [string]$ct.ProgrammaticName
            if ($pn.StartsWith('ControlType.')) { return $pn.Substring(12) }
            return $pn
        }
    } catch {}
    return ''
}

function Map-ControlToAxRole([string]$ctrl, [string]$className) {
    switch ($ctrl) {
        'Window' { if ($className -eq '#32770') { return 'AXDialog' } return 'AXWindow' }
        'Pane' { return 'AXPane' }
        'Group' { return 'AXGroup' }
        'Custom' { return 'AXGroup' }
        'Document' { return 'AXGroup' }
        'Text' { return 'AXStaticText' }
        'Edit' { return 'AXTextField' }
        'Button' { return 'AXButton' }
        'Slider' { return 'AXSlider' }
        'ComboBox' { return 'AXComboBox' }
        'CheckBox' { return 'AXCheckBox' }
        'RadioButton' { return 'AXRadioButton' }
        'MenuItem' { return 'AXMenuItem' }
        'MenuBar' { return 'AXMenuBar' }
        'Menu' { return 'AXMenu' }
        'List' { return 'AXList' }
        'ListItem' { return 'AXRow' }
        'DataGrid' { return 'AXTable' }
        'DataItem' { return 'AXRow' }
        'Tree' { return 'AXOutline' }
        'TreeItem' { return 'AXRow' }
        'Tab' { return 'AXTabGroup' }
        'TabItem' { return 'AXButton' }
        'Spinner' { return 'AXIncrementor' }
        'ScrollBar' { return 'AXScrollBar' }
        'ToolBar' { return 'AXToolbar' }
        'Image' { return 'AXImage' }
        'Hyperlink' { return 'AXLink' }
        'ProgressBar' { return 'AXProgressIndicator' }
        'Separator' { return 'AXSplitter' }
        default { return 'AXUnknown' }
    }
}

function Test-LibraryOrMenuRole([string]$role) {
    return ($role -eq 'AXMenuBar' -or $role -eq 'AXTable' -or $role -eq 'AXOutline' -or
        $role -eq 'AXList' -or $role -eq 'AXRow' -or $role -eq 'AXCell' -or $role -eq 'AXBrowser')
}

function Test-UiaModalWindow($el, [string]$className) {
    if ($className -eq '#32770') { return $true }
    try {
        $wp = $el.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
        if ($null -ne $wp) { return [bool]$wp.Current.IsModal }
    } catch {}
    return $false
}

function Visit-UiaElement($el, [int]$depth, $ctx, [bool]$isRoot, $winInfo) {
    if ($null -eq $el) { return $null }
    if ($depth -gt 24) { $ctx.Truncated = $true; return $null }
    if ($ctx.Scanned -ge $ctx.MaxNodes -or $ctx.Watch.ElapsedMilliseconds -ge $ctx.MaxMs) {
        $ctx.Truncated = $true
        return $null
    }
    $ctx.Scanned++

    $cur = $null
    try { $cur = $el.Current } catch {
        try {
            if ($_.Exception -is [System.UnauthorizedAccessException] -or ([string]$_.Exception.Message) -match 'Access is denied|拒绝访问|0x80070005') { $ctx.Denied = $true }
        } catch {}
        Add-ContextError $ctx 'uia_read_current_failed'
        return $null
    }
    if ($null -eq $cur) { return $null }

    $ctrl = Get-ControlTypeName $cur
    $className = ''
    if ($isRoot -and $null -ne $winInfo) { $className = [string]$winInfo.ClassName }
    $role = Map-ControlToAxRole $ctrl $className

    if (Test-LibraryOrMenuRole $role) { return $null }
    if ($isRoot -and $ctx.Truncated) { return $null }

    $localErrors = New-Object 'System.Collections.Generic.List[string]'
    $name = ''
    try { $name = [string]$cur.Name } catch { $localErrors.Add('uia_read_name_failed') }
    if ($null -eq $name) { $name = '' }
    $name = $name.Trim()

    # Windows 自定义控件（JUCE/WinForms 旧桥）常被 UIA 标成 Pane/Custom：
    # 按可用 Pattern + 是否有子节点推断真实语义角色，保证和 macOS 解析层同一口径。
    $preFrame = $null
    $inferredLeaf = $false
    if (-not $isRoot -and ($ctrl -eq 'Pane' -or $ctrl -eq 'Custom' -or $ctrl -eq 'Unknown' -or $ctrl -eq '')) {
        # 先看子节点：有子节点的 Pane 基本都是布局容器，省掉每个容器 3 次 Pattern 探测，降低真实 UIA 扫描耗时
        $hasChildPeek = $false
        try { $hasChildPeek = ($null -ne $script:Walker.GetFirstChild($el)) } catch {}
        if ($hasChildPeek) {
            $role = 'AXPane'
        } else {
            $inferredLeaf = $true
            # 叶子 Pane 先取一次矩形：大面积无字容器不是滑块，直接跳过 3 次跨进程 Pattern 探测（UIA 扫描耗时主要来源）
            $preFrame = Get-UiaFrame $cur
            $bigDecorative = ($null -ne $preFrame -and $preFrame.width -gt 300 -and $preFrame.height -gt 100)
            $isSlider = $false
            $isButton = $false
            if (-not $bigDecorative) {
                try {
                    $rp0 = $el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
                    if ($null -ne $rp0) { $isSlider = $true }
                } catch {}
                if (-not $isSlider) {
                    try {
                        $tp0 = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                        if ($null -ne $tp0) { $isButton = $true }
                    } catch {}
                }
                if (-not $isSlider -and -not $isButton) {
                    try {
                        $ip0 = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                        if ($null -ne $ip0) { $isButton = $true }
                    } catch {}
                }
            }
            if ($isSlider) {
                $role = 'AXSlider'
            } elseif ($isButton) {
                $role = 'AXButton'
            } elseif ($name.Length -gt 0) {
                $role = 'AXStaticText'
            } elseif ($ctrl -eq 'Pane' -or $ctrl -eq 'Custom') {
                $role = 'AXPane'
            }
        }
    }
    # 布局/模式选择器在 JUCE 里可能只是带文字的 Pane：提升为 Popup 语义，供布局识别读取
    if ($role -eq 'AXStaticText' -and $name -match '^(?i)(performance|export|edit|lighting|[24]deck(\s+(horizontal|vertical))?)$') {
        $role = 'AXPopUpButton'
    }

    # 只读取下游解析真正会用到的属性，减少跨进程 UIA 调用：
    # - HelpText 只给推子/分组/弹窗（推子描述、字段标签）
    # - BoundingRectangle 对布局容器 AXPane 与无关按钮没有意义
    # - 按钮只在「主控/播放暂停」时才读 Toggle 状态
    $automationId = ''
    try { $automationId = [string]$cur.AutomationId } catch {}
    if ($null -eq $automationId) { $automationId = '' }
    $isTransportId = ($automationId -match '(?i)(play.?pause|playpause|transport.?play|playback)')
    $relevantButton = ($role -eq 'AXButton' -and (($name -match '(?i)^(master|播放\s*[／/]?\s*暂停|播放|暂停|play\s*[／/]?\s*pause|playpause|play_pause|play|pause)$') -or $isTransportId))
    $help = ''
    if ($role -eq 'AXSlider' -or $role -eq 'AXGroup' -or $role -eq 'AXSplitGroup' -or $role -eq 'AXWindow' -or $role -eq 'AXDialog' -or $role -eq 'AXPopUpButton' -or $role -eq 'AXMenuButton' -or $role -eq 'AXComboBox' -or $relevantButton) {
        try { $help = [string]$cur.HelpText } catch {}
        if ($null -eq $help) { $help = '' }
    }

    $frame = $null
    if ($null -ne $preFrame) {
        $frame = $preFrame
    } elseif ($role -ne 'AXPane' -and $role -ne 'AXImage' -and $role -ne 'AXScrollBar' -and -not ($role -eq 'AXButton' -and -not $relevantButton)) {
        if (-not ($isRoot -and $winInfo -and $winInfo.Minimized)) {
            $frame = Get-UiaFrame $cur
        }
    }
    if ($isRoot -and $null -ne $winInfo) {
        if ($winInfo.Minimized) {
            $frame = $null
        } elseif ($winInfo.W -gt 0 -and $winInfo.H -gt 0) {
            $frame = @{ x = [double]$winInfo.X; y = [double]$winInfo.Y; width = [double]$winInfo.W; height = [double]$winInfo.H }
        }
    }

    $title = ''
    $value = ''
    $valuePresent = $false
    $minValue = $null
    $maxValue = $null

    if ($role -eq 'AXStaticText') {
        $value = $name
        $valuePresent = ($name.Length -gt 0)
    } elseif ($role -eq 'AXWindow' -or $role -eq 'AXDialog') {
        $title = $name
        $valuePresent = $false
    } else {
        $title = $name
        if ($relevantButton -or $role -eq 'AXCheckBox' -or $role -eq 'AXRadioButton') {
            try {
                $tp = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                if ($null -ne $tp) {
                    $ts = $tp.Current.ToggleState
                    $tn = [string]$ts
                    if ($tn -eq 'On') { $value = '1'; $valuePresent = $true }
                    elseif ($tn -eq 'Off') { $value = '0'; $valuePresent = $true }
                }
            } catch {}
        }
        if ($role -eq 'AXSlider' -or $role -eq 'AXIncrementor') {
            try {
                $rp = $el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
                if ($null -ne $rp) {
                    $rv = [double]$rp.Current.Value
                    $lo = [double]$rp.Current.Minimum
                    $hi = [double]$rp.Current.Maximum
                    $rvText = Get-NumericText $rv
                    if ($null -ne $rvText) { $value = $rvText; $valuePresent = $true }
                    $loText = Get-NumericText $lo
                    if ($null -ne $loText) { $minValue = $lo }
                    $hiText = Get-NumericText $hi
                    if ($null -ne $hiText) { $maxValue = $hi }
                }
            } catch {}
        }
        if (-not $valuePresent -and $role -eq 'AXSlider' -and $name -match '^-?[0-9]+(?:\.[0-9]+)?$') {
            $value = $name
            $valuePresent = $true
        }
        if (-not $valuePresent -and ($role -eq 'AXComboBox' -or $role -eq 'AXTextField' -or $role -eq 'AXIncrementor')) {
            try {
                $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                if ($null -ne $vp) {
                    $vv = [string]$vp.Current.Value
                    if ($null -ne $vv -and $vv.Length -gt 0) { $value = $vv; $valuePresent = $true }
                }
            } catch {}
        }
        # ComboBox 未提供 ValuePattern 时，用 SelectionPattern 当前选中项作为值
        if (-not $valuePresent -and $role -eq 'AXComboBox') {
            try {
                $sp = $el.GetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern)
                if ($null -ne $sp) {
                    $sel = $sp.Current.GetSelection()
                    if ($null -ne $sel -and $sel.Length -gt 0) {
                        $sn = ''
                        try { $sn = [string]$sel[0].Current.Name } catch {}
                        if ($sn) { $value = $sn; $valuePresent = $true }
                    }
                }
            } catch {}
        }
    }

    if ($isRoot -and $winInfo -and $winInfo.Title -and $winInfo.Title.Trim().Length -gt 0) {
        $title = [string]$winInfo.Title
    }

    $truncatedText = $false
    if ($title.Length -gt 2048) { $title = $title.Substring(0, 2048); $truncatedText = $true }
    if ($value.Length -gt 2048) { $value = $value.Substring(0, 2048); $truncatedText = $true }
    if ($help.Length -gt 2048) { $help = $help.Substring(0, 2048); $truncatedText = $true }
    if ($automationId.Length -gt 512) { $automationId = $automationId.Substring(0, 512); $truncatedText = $true }
    if ($truncatedText) { $ctx.Truncated = $true }

    $subrole = ''
    $modal = $false
    $minimized = $false
    if ($role -eq 'AXWindow' -or $role -eq 'AXDialog') {
        $modal = Test-UiaModalWindow $el $className
        if ($isRoot -and $null -ne $winInfo) {
            $minimized = [bool]$winInfo.Minimized
        }
        if ($role -eq 'AXDialog' -or $modal) {
            $role = 'AXDialog'
            $subrole = 'AXDialog'
        } else {
            $subrole = 'AXStandardWindow'
        }
    }

    $children = New-Object 'System.Collections.Generic.List[object]'
    $isMinimized = ($role -eq 'AXWindow' -and $minimized)
    $containerRoles = @('AXWindow', 'AXDialog', 'AXPane', 'AXGroup', 'AXSplitGroup', 'AXUnknown')
    if (-not $isMinimized -and $containerRoles -contains $role) {
        $child = $null
        try { $child = $script:Walker.GetFirstChild($el) } catch {
            Add-ContextError $ctx 'uia_walk_child_failed'
            $localErrors.Add('uia_walk_child_failed')
            $child = $null
        }
        while ($null -ne $child) {
            if ($ctx.Scanned -ge $ctx.MaxNodes -or $ctx.Watch.ElapsedMilliseconds -ge $ctx.MaxMs) {
                $ctx.Truncated = $true
                break
            }
            $childNode = Visit-UiaElement $child ($depth + 1) $ctx $false $null
            if ($null -ne $childNode) { $children.Add($childNode) }
            $next = $null
            try { $next = $script:Walker.GetNextSibling($child) } catch {
                Add-ContextError $ctx 'uia_walk_sibling_failed'
                $next = $null
            }
            $child = $next
            if ($ctx.Watch.ElapsedMilliseconds -ge $ctx.MaxMs) {
                $ctx.Truncated = $true
                break
            }
        }
    }

    $readErrors = New-Object 'System.Collections.Generic.List[string]'
    foreach ($e in $localErrors) {
        $readErrors.Add($e)
        Add-ContextError $ctx $e
    }

    return @{
        role = $role
        subrole = $subrole
        title = $title
        value = $value
        value_present = [bool]$valuePresent
        min_value = $minValue
        max_value = $maxValue
        description = $help
        identifier = $automationId
        frame = $frame
        minimized = [bool]$minimized
        modal = [bool]$modal
        read_errors = $readErrors.ToArray()
        children = $children.ToArray()
        offscreen = $false
        uia_control_type = $ctrl
    }
}

function Initialize-UiaFast {
    if ($script:UiaFastReady -or $script:UiaFastFailed) { return }
    $code = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;

public static class YinshuUiaFast {
    sealed class Ctx {
        public int MaxNodes = 4000;
        public int MaxMs = 6000;
        public int Scanned = 0;
        public bool Truncated = false;
        public bool Denied = false;
        public HashSet<string> Errors = new HashSet<string>();
        public Stopwatch Watch = Stopwatch.StartNew();
    }
    static readonly Regex LayoutRe = new Regex(@"^(performance|export|edit|lighting|[24]deck(\s+(horizontal|vertical))?)$", RegexOptions.IgnoreCase);
    // 播放/暂停按钮兼容中文全/半角斜杠、英文、纯 Play/Pause 文案，以及 AutomationId 里的 play/pause 语义
    static readonly Regex RelevantButtonRe = new Regex(@"^(master|播放\s*[／/]?\s*暂停|播放|暂停|play\s*[／/]?\s*pause|playpause|play_pause|play|pause)$", RegexOptions.IgnoreCase);
    static readonly Regex TransportIdRe = new Regex(@"play.?pause|playpause|transport.?play|playback", RegexOptions.IgnoreCase);
    static readonly Regex NumberRe = new Regex(@"^-?[0-9]+(?:\.[0-9]+)?$");

    public static Hashtable CaptureWindow(int hwnd, Hashtable winInfo, int maxNodes, int maxMs) {
        var ctx = new Ctx { MaxNodes = maxNodes > 50 ? maxNodes : 4000, MaxMs = maxMs > 200 ? maxMs : 6000 };
        var cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.AutomationIdProperty);
        cache.Add(AutomationElement.HelpTextProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.TreeScope = TreeScope.Element | TreeScope.Children;
        Hashtable root = null;
        try {
            var el = AutomationElement.FromHandle(new IntPtr(hwnd));
            if (el != null) {
                using (cache.Activate()) {
                    var fresh = el.GetUpdatedCache(cache);
                    root = Walk(fresh, 0, ctx, cache, true, winInfo);
                }
            }
        } catch (UnauthorizedAccessException) { ctx.Denied = true; ctx.Errors.Add("uia_window_element_failed"); }
        catch (Exception ex) {
            try {
                if (ex.Message.Contains("Access is denied") || ex.Message.Contains("0x80070005")) ctx.Denied = true;
            } catch {}
            ctx.Errors.Add("uia_window_element_failed");
        }
        return new Hashtable {
            { "root", root }, { "scanned", ctx.Scanned }, { "truncated", ctx.Truncated },
            { "denied", ctx.Denied }, { "errors", new List<string>(ctx.Errors).ToArray() },
            { "elapsedMs", (int)ctx.Watch.ElapsedMilliseconds }
        };
    }

    static string ControlName(ControlType ct) {
        if (ct == null) return "";
        string pn = ct.ProgrammaticName ?? "";
        return pn.StartsWith("ControlType.") ? pn.Substring(12) : pn;
    }

    static string MapRole(string ctrl, string className) {
        switch (ctrl) {
            case "Window": return className == "#32770" ? "AXDialog" : "AXWindow";
            case "Pane": return "AXPane";
            case "Group": return "AXGroup";
            case "Custom": return "AXGroup";
            case "Document": return "AXGroup";
            case "Text": return "AXStaticText";
            case "Edit": return "AXTextField";
            case "Button": return "AXButton";
            case "Slider": return "AXSlider";
            case "ComboBox": return "AXComboBox";
            case "CheckBox": return "AXCheckBox";
            case "RadioButton": return "AXRadioButton";
            case "MenuItem": return "AXMenuItem";
            case "MenuBar": return "AXMenuBar";
            case "Menu": return "AXMenu";
            case "List": return "AXList";
            case "ListItem": return "AXRow";
            case "DataGrid": return "AXTable";
            case "DataItem": return "AXRow";
            case "Tree": return "AXOutline";
            case "TreeItem": return "AXRow";
            case "Tab": return "AXTabGroup";
            case "TabItem": return "AXButton";
            case "Spinner": return "AXIncrementor";
            case "ScrollBar": return "AXScrollBar";
            case "ToolBar": return "AXToolbar";
            case "Image": return "AXImage";
            case "Hyperlink": return "AXLink";
            case "ProgressBar": return "AXProgressIndicator";
            case "Separator": return "AXSplitter";
            default: return "AXUnknown";
        }
    }

    static bool IsLibraryRole(string role) {
        return role == "AXMenuBar" || role == "AXTable" || role == "AXOutline" || role == "AXList" ||
               role == "AXRow" || role == "AXCell" || role == "AXBrowser";
    }

    static List<AutomationElement> Kids(AutomationElement el, CacheRequest cache, Ctx ctx) {
        var list = new List<AutomationElement>();
        try {
            using (cache.Activate()) {
                var col = el.FindAll(TreeScope.Children, Condition.TrueCondition);
                if (col != null) {
                    foreach (AutomationElement k in col) if (k != null) list.Add(k);
                }
            }
        } catch { ctx.Errors.Add("uia_walk_child_failed"); }
        return list;
    }

    static Hashtable RectOf(AutomationElement el) {
        try {
            Rect r = el.Cached.BoundingRectangle;
            if (r.IsEmpty) return null;
            double x = r.X, y = r.Y, w = r.Width, h = r.Height;
            if (double.IsNaN(x) || double.IsNaN(y) || double.IsNaN(w) || double.IsNaN(h)) return null;
            if (double.IsInfinity(x) || double.IsInfinity(y) || double.IsInfinity(w) || double.IsInfinity(h)) return null;
            if (w <= 0 || h <= 0) return null;
            return new Hashtable { { "x", x }, { "y", y }, { "width", w }, { "height", h } };
        } catch { return null; }
    }

    static object GetPattern(AutomationElement el, AutomationPattern key) {
        try {
            object obj;
            if (el.TryGetCurrentPattern(key, out obj)) return obj;
        } catch {}
        return null;
    }

    static string NumText(double v) {
        if (double.IsNaN(v) || double.IsInfinity(v)) return null;
        return v.ToString(CultureInfo.InvariantCulture);
    }

    static Hashtable Walk(AutomationElement cur, int depth, Ctx ctx, CacheRequest cache, bool isRoot, Hashtable winInfo) {
        if (cur == null) return null;
        if (depth > 24) { ctx.Truncated = true; return null; }
        if (ctx.Scanned >= ctx.MaxNodes || ctx.Watch.ElapsedMilliseconds >= ctx.MaxMs) { ctx.Truncated = true; return null; }
        ctx.Scanned++;
        var localErrors = new List<string>();
        string ctrl = "";
        try { ctrl = ControlName(cur.Cached.ControlType); }
        catch { ctx.Errors.Add("uia_read_current_failed"); return null; }
        string className = "";
        if (isRoot && winInfo != null) className = Convert.ToString(winInfo["ClassName"] ?? "");
        string role = MapRole(ctrl, className);
        if (IsLibraryRole(role)) return null;

        string name = "";
        try { name = cur.Cached.Name ?? ""; } catch { localErrors.Add("uia_read_name_failed"); }
        name = name.Trim();

        List<AutomationElement> knownKids = null;
        Hashtable preFrame = null;
        if (!isRoot && (ctrl == "Pane" || ctrl == "Custom" || ctrl == "Unknown" || ctrl == "")) {
            knownKids = Kids(cur, cache, ctx);
            if (knownKids.Count > 0) {
                role = "AXPane";
            } else {
                preFrame = RectOf(cur);
                bool bigDecorative = preFrame != null && Convert.ToDouble(preFrame["width"]) > 300 && Convert.ToDouble(preFrame["height"]) > 100;
                bool isSlider = false, isButton = false;
                if (!bigDecorative) {
                    if (GetPattern(cur, RangeValuePattern.Pattern) != null) isSlider = true;
                    if (!isSlider && GetPattern(cur, TogglePattern.Pattern) != null) isButton = true;
                    if (!isSlider && !isButton && GetPattern(cur, InvokePattern.Pattern) != null) isButton = true;
                }
                if (isSlider) role = "AXSlider";
                else if (isButton) role = "AXButton";
                else if (name.Length > 0) role = "AXStaticText";
                else if (ctrl == "Pane" || ctrl == "Custom") role = "AXPane";
            }
        }
        if (role == "AXStaticText" && LayoutRe.IsMatch(name)) role = "AXPopUpButton";

        string automationId = "";
        try { automationId = cur.Cached.AutomationId ?? ""; } catch {}
        bool relevantButton = role == "AXButton" && (RelevantButtonRe.IsMatch(name) || RelevantButtonRe.IsMatch(automationId) || TransportIdRe.IsMatch(automationId));
        string help = "";
        if (role == "AXSlider" || role == "AXGroup" || role == "AXSplitGroup" || role == "AXWindow" || role == "AXDialog" ||
            role == "AXPopUpButton" || role == "AXMenuButton" || role == "AXComboBox" || relevantButton) {
            try { help = cur.Cached.HelpText ?? ""; } catch {}
        }

        bool minimized = false;
        if (isRoot && winInfo != null) {
            try { minimized = Convert.ToBoolean(winInfo["Minimized"] ?? false); } catch {}
        }
        Hashtable frame = preFrame;
        if (frame == null) {
            bool needFrame = role != "AXPane" && role != "AXImage" && role != "AXScrollBar" && !(role == "AXButton" && !relevantButton);
            if (needFrame && !(isRoot && minimized)) frame = RectOf(cur);
        }
        if (isRoot && winInfo != null) {
            if (minimized) frame = null;
            else {
                double wx = ToD(winInfo["X"]), wy = ToD(winInfo["Y"]), ww = ToD(winInfo["W"]), wh = ToD(winInfo["H"]);
                if (ww > 0 && wh > 0) frame = new Hashtable { { "x", wx }, { "y", wy }, { "width", ww }, { "height", wh } };
            }
        }

        string title = "", value = "";
        bool valuePresent = false;
        object minValue = null, maxValue = null;
        if (role == "AXStaticText") {
            value = name;
            valuePresent = name.Length > 0;
        } else if (role == "AXWindow" || role == "AXDialog") {
            title = name;
            if (isRoot && winInfo != null) {
                string wt = Convert.ToString(winInfo["Title"] ?? "");
                if (wt.Trim().Length > 0) title = wt;
            }
        } else {
            title = name;
            if (relevantButton || role == "AXCheckBox" || role == "AXRadioButton") {
                var tp = GetPattern(cur, TogglePattern.Pattern) as TogglePattern;
                if (tp != null) {
                    try {
                        var ts = tp.Current.ToggleState;
                        if (ts == ToggleState.On) { value = "1"; valuePresent = true; }
                        else if (ts == ToggleState.Off) { value = "0"; valuePresent = true; }
                    } catch {}
                }
            }
            if (role == "AXSlider" || role == "AXIncrementor") {
                var rp = GetPattern(cur, RangeValuePattern.Pattern) as RangeValuePattern;
                if (rp != null) {
                    try {
                        var rc = rp.Current;
                        string rvText = NumText(rc.Value);
                        if (rvText != null) { value = rvText; valuePresent = true; minValue = rc.Minimum; maxValue = rc.Maximum; }
                    } catch {}
                }
            }
            if (!valuePresent && role == "AXSlider" && NumberRe.IsMatch(name)) { value = name; valuePresent = true; }
            if (!valuePresent && (role == "AXComboBox" || role == "AXTextField" || role == "AXIncrementor")) {
                var vp = GetPattern(cur, ValuePattern.Pattern) as ValuePattern;
                if (vp != null) {
                    try {
                        string vv = vp.Current.Value ?? "";
                        if (vv.Length > 0) { value = vv; valuePresent = true; }
                    } catch {}
                }
            }
            if (!valuePresent && role == "AXComboBox") {
                var sp = GetPattern(cur, SelectionPattern.Pattern) as SelectionPattern;
                if (sp != null) {
                    try {
                        var sel = sp.Current.GetSelection();
                        if (sel != null && sel.Length > 0) {
                            string sn = "";
                            try { sn = sel[0].Cached.Name ?? ""; } catch {}
                            if (sn.Length > 0) { value = sn; valuePresent = true; }
                        }
                    } catch {}
                }
            }
        }

        string subrole = "";
        bool modal = false;
        if (role == "AXWindow" || role == "AXDialog") {
            var wp = GetPattern(cur, WindowPattern.Pattern) as WindowPattern;
            if (wp != null) { try { modal = wp.Current.IsModal; } catch {} }
            if (ctrl == "Window" && className == "#32770") modal = true;
            if (role == "AXDialog" || modal) { role = "AXDialog"; subrole = "AXDialog"; }
            else subrole = "AXStandardWindow";
        }

        bool isMinimized = role == "AXWindow" && minimized;
        var childrenOut = new List<object>();
        bool isContainer = role == "AXWindow" || role == "AXDialog" || role == "AXPane" || role == "AXGroup" || role == "AXSplitGroup" || role == "AXUnknown";
        if (!isMinimized && isContainer) {
            var kids = knownKids ?? Kids(cur, cache, ctx);
            foreach (var k in kids) {
                if (ctx.Scanned >= ctx.MaxNodes || ctx.Watch.ElapsedMilliseconds >= ctx.MaxMs) { ctx.Truncated = true; break; }
                var node = Walk(k, depth + 1, ctx, cache, false, null);
                if (node != null) childrenOut.Add(node);
            }
        }
        foreach (var e in localErrors) ctx.Errors.Add(e);

        return new Hashtable {
            { "role", role }, { "subrole", subrole }, { "title", title }, { "value", value },
            { "value_present", valuePresent }, { "min_value", minValue }, { "max_value", maxValue },
            { "description", help }, { "identifier", automationId }, { "frame", frame },
            { "minimized", minimized }, { "modal", modal }, { "read_errors", localErrors.ToArray() },
            { "children", childrenOut.ToArray() }, { "offscreen", false }, { "uia_control_type", ctrl }
        };
    }

    static double ToD(object o) {
        if (o == null) return 0;
        try { return Convert.ToDouble(o, CultureInfo.InvariantCulture); } catch { return 0; }
    }
}
'@
    try {
        Add-Type -TypeDefinition $code -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -ErrorAction Stop
        $script:UiaFastReady = $true
    } catch {
        $script:UiaFastFailed = $true
    }
}

function Get-RichProbeResult([int]$wantedPid, [int]$maxNodesIn, [int]$maxMsIn) {
    $p = Find-RekordboxProcess $wantedPid
    if ($null -eq $p) {
        $base = Get-BaseResult 'not_running' 'uia' 0 $true
        $base.reason = '未找到 rekordbox 进程'
        $base.reason_code = 'not_running'
        $base.running = $false
        return $base
    }

    $procId = [int]$p.Id
    $startMs = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    $startMono = Get-MonotonicSeconds
    $base = Get-BaseResult 'ready' 'uia' $procId $true
    $base.captured_at_monotonic = $startMono
    $base.observed_at_ms = $startMs
    $base.app_version = Get-ProcessVersion $p
    $base.running = $true

    Initialize-Uia
    Initialize-UiaFast
    $displays = @(Get-ScreenBounds)
    $base.displays = $displays

    $ctx = New-CaptureContext $maxNodesIn $maxMsIn
    $roots = New-Object 'System.Collections.Generic.List[object]'
    $windows = @()
    try { $windows = @([YinshuWin32]::WindowsForPid($procId)) } catch {
        Add-ContextError $ctx 'uia_enum_windows_failed'
        $base.status = 'read_error'
        $base.reason = '无法枚举 rekordbox 窗口'
        $base.reason_code = 'window_enum_failed'
        $base.errors = @('uia_enum_windows_failed')
        $base.elapsedMs = [int]$ctx.Watch.ElapsedMilliseconds
        return $base
    }

    foreach ($w in $windows) {
        if ($null -eq $w) { continue }
        if (-not $w.Visible -and -not $w.Minimized) { continue }
        $cls = [string]$w.ClassName
        if ($cls -eq 'tooltips_class32' -or $cls -eq 'IME' -or $cls -eq 'MSCTFIME UI') { continue }
        if ($w.ToolWindow) {
            # 保留有标题的工具窗？与 mac 一致：辅助悬浮窗会被解析层过滤，这里只统计主窗
            if (-not $w.Title -or $w.Title.Trim().Length -eq 0) { continue }
        }
        $el = $null
        try { $el = [System.Windows.Automation.AutomationElement]::FromHandle($w.Hwnd) } catch {
            try {
                if ($_.Exception -is [System.UnauthorizedAccessException] -or ([string]$_.Exception.Message) -match 'Access is denied|拒绝访问|0x80070005') { $ctx.Denied = $true }
            } catch {}
            Add-ContextError $ctx 'uia_window_element_failed'
            continue
        }
        if ($null -eq $el) { continue }
        if ($script:UiaFastReady) {
            $winInfo = @{
                Title = [string]$w.Title; ClassName = [string]$w.ClassName; Minimized = [bool]$w.Minimized;
                X = [double]$w.X; Y = [double]$w.Y; W = [double]$w.W; H = [double]$w.H
            }
            $remainingMs = [Math]::Max(200, $maxMsIn - [int]$ctx.Watch.ElapsedMilliseconds)
            $fr = $null
            try { $fr = [YinshuUiaFast]::CaptureWindow([int]$w.Hwnd, $winInfo, $maxNodesIn, $remainingMs) } catch { $fr = $null }
            if ($null -ne $fr) {
                $ctx.Scanned += [int]$fr.scanned
                if ($fr.truncated) { $ctx.Truncated = $true }
                if ($fr.denied) { $ctx.Denied = $true }
                foreach ($er in @($fr.errors)) { if ($er) { Add-ContextError $ctx ([string]$er) } }
                if ($null -ne $fr.root) { $roots.Add($fr.root) }
                continue
            }
        }
        try {
            $node = Visit-UiaElement $el 0 $ctx $true $w
            if ($null -ne $node) { $roots.Add($node) }
        } catch {
            $hr = ''
            try { $hr = [string]$_.Exception.HResult } catch {}
            Add-ContextError $ctx ('uia_window_error_' + $hr)
        }
    }

    $ctx.Watch.Stop()
    $base.roots = $roots.ToArray()
    $base.nodesScanned = [int]$ctx.Scanned
    $base.truncated = [bool]$ctx.Truncated
    $base.errors = @($ctx.Errors)
    $base.elapsedMs = [int]$ctx.Watch.ElapsedMilliseconds
    if (-not $base.app_version) { $base.app_version = $null }

    if ($roots.Count -eq 0) {
        if ($ctx.Denied) {
            $base.status = 'permission_denied'
            $base.permission = $false
            $base.reason = '无法访问 rekordbox 界面，请以与 rekordbox 相同的权限运行'
            $base.reason_code = 'accessibility_denied'
        } elseif ($ctx.Truncated) {
            $base.status = 'incomplete_tree'
            $base.reason = '读取超限或中断'
            $base.reason_code = 'tree_truncated'
        } else {
            $base.status = 'window_unavailable'
            $base.reason = '未找到可见的 rekordbox 主窗口'
            $base.reason_code = 'no_main_window'
        }
    } else {
        $base.status = 'ready'
        $base.reason = ''
        $base.reason_code = 'ready'
    }
    return $base
}

function Get-DetectResult([int]$wantedPid) {
    $p = Find-RekordboxProcess $wantedPid
    if ($null -eq $p) {
        return @{ status = 'not_running'; source = 'uia'; running = $false; pid = $null; windowTitle = '';
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
    }
    $title = ''
    try { $title = [string]$p.MainWindowTitle } catch {}
    return @{ status = 'detect_only'; source = 'uia'; running = $true; pid = [int]$p.Id; windowTitle = $title;
        nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
}

function Invoke-Probe([int]$wantedPid, [bool]$withUia, [int]$maxNodesIn, [int]$maxMsIn) {
    try {
        if (-not $withUia) { return Get-DetectResult $wantedPid }
        return Get-RichProbeResult $wantedPid $maxNodesIn $maxMsIn
    } catch {
        $msg = ''
        try { $msg = [string]$_.Exception.Message } catch { $msg = 'probe error' }
        $isDenied = $false
        try {
            if ($_.Exception -is [System.UnauthorizedAccessException]) { $isDenied = $true }
            if ($msg -match 'Access is denied|拒绝访问|0x80070005') { $isDenied = $true }
        } catch {}
        $base = Get-BaseResult $(if ($isDenied) { 'permission_denied' } else { 'read_error' }) 'uia' 0 (-not $isDenied)
        $base.reason = $msg
        $base.reason_code = $(if ($isDenied) { 'accessibility_denied' } else { 'uia_error' })
        $base.error = $msg
        $base.running = $true
        return $base
    }
}

function Write-ProbeResult($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Depth 100 -Compress))
    [Console]::Out.Flush()
}

if ($Watch) {
    while ($true) {
        $line = $null
        try { $line = [Console]::In.ReadLine() } catch { break }
        if ($null -eq $line) { break }
        $parts = @($line.Trim() -split '\s+' | Where-Object { $_ -ne '' })
        if ($parts.Count -eq 0) { continue }
        $cmd = $parts[0].ToLowerInvariant()
        if ($cmd -eq 'quit' -or $cmd -eq 'exit') { break }
        $withUia = ($cmd -ne 'detect')
        $wanted = $TargetPid
        if ($parts.Count -gt 1) {
            $n = 0
            if ([int]::TryParse($parts[1], [ref]$n)) { $wanted = $n }
        }
        Write-ProbeResult (Invoke-Probe $wanted $withUia $MaxNodes $MaxMs)
    }
    exit 0
}

Write-ProbeResult (Invoke-Probe $TargetPid $true $MaxNodes $MaxMs)