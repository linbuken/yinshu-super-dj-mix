param(
    [int]$MaxNodes = 900,
    [int]$MaxMs = 5000,
    [int]$TargetPid = 0,
    [switch]$Watch
)
# Read-only rekordbox UI Automation probe. Outputs one JSON line per request.
#   One-shot : powershell -File rekordbox-probe.ps1 [-TargetPid N] [-MaxNodes N] [-MaxMs N]
#   Watch    : powershell -File rekordbox-probe.ps1 -Watch
#              stdin commands: "scan [pid]" | "detect [pid]" | "quit"
#              stdout: one JSON object per command
# Does not inject, click or modify rekordbox. Read errors are reported, never thrown to stdout.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}

$script:UiaReady = $false

function Find-RekordboxProcess([int]$wantedPid) {
    $list = @()
    try { $list = @(Get-Process -Name 'rekordbox' -ErrorAction SilentlyContinue) } catch { $list = @() }
    if ($list.Count -eq 0) { return $null }
    $withWin = @($list | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($wantedPid -gt 0) {
        $hit = @($list | Where-Object { $_.Id -eq $wantedPid })
        if ($hit.Count -gt 0) { return $hit[0] }
    }
    if ($withWin.Count -gt 0) {
        $titled = @($withWin | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 })
        if ($titled.Count -gt 0) { return $titled[0] }
        return $withWin[0]
    }
    return $list[0]
}

function Initialize-Uia {
    if ($script:UiaReady) { return }
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $script:UiaReady = $true
}

function Get-ProbeResult([int]$wantedPid, [bool]$withUia) {
    $p = Find-RekordboxProcess $wantedPid
    if ($null -eq $p) {
        return @{ status = 'not_running'; source = 'uia'; running = $false; pid = $null; windowTitle = '';
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
    }
    $procId = $p.Id
    $title = ''
    try { $title = [string]$p.MainWindowTitle } catch {}
    if (-not $withUia) {
        return @{ status = 'detect_only'; source = 'uia'; running = $true; pid = $procId; windowTitle = $title;
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
    }
    $rootHandle = [IntPtr]$p.MainWindowHandle
    if ($rootHandle -eq [IntPtr]::Zero) {
        return @{ status = 'window_unavailable'; source = 'uia'; running = $true; pid = $procId; windowTitle = $title;
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
    }
    Initialize-Uia
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($rootHandle)
    if ($null -eq $root) {
        return @{ status = 'window_unavailable'; source = 'uia'; running = $true; pid = $procId; windowTitle = $title;
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; elapsedMs = 0 }
    }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $texts = New-Object 'System.Collections.Generic.List[string]'
    $nodes = New-Object 'System.Collections.Generic.List[object]'
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    $scanned = 0
    $truncated = $false
    $count = $all.Count
    $maxTexts = 240
    for ($i = 0; $i -lt $count; $i++) {
        if ($scanned -ge $MaxNodes -or $sw.ElapsedMilliseconds -gt $MaxMs -or $texts.Count -ge $maxTexts) { $truncated = $true; break }
        $el = $all.Item($i)
        if ($null -eq $el) { continue }
        $scanned++
        $cur = $null
        try { $cur = $el.Current } catch { continue }
        if ($null -eq $cur) { continue }
        $name = ''
        try { $name = [string]$cur.Name } catch {}
        $ctrl = ''
        try { $ctrl = [string]$cur.ControlType.ProgrammaticName } catch {}
        $val = ''
        # ValuePattern is only worth querying on edit-like controls or when Name is empty (avoids exceptions on every element)
        if ($name.Trim().Length -eq 0 -or $ctrl -match 'Edit') {
            try {
                $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                if ($null -ne $vp) { $val = [string]$vp.Current.Value }
            } catch {}
        }
        $raw = if ($name.Trim().Length -gt 0) { $name } else { $val }
        if (-not $raw) { continue }
        $trim = $raw.Trim()
        if ($trim.Length -lt 1 -or $trim.Length -gt 160) { continue }
        if (-not $seen.Add($trim)) { continue }
        $x = 0; $y = 0; $w = 0; $h = 0; $off = $false
        try {
            $r = $cur.BoundingRectangle
            if (-not [double]::IsNaN($r.X) -and -not [double]::IsInfinity($r.X)) {
                $x = [int][Math]::Round($r.X); $y = [int][Math]::Round($r.Y)
                $w = [int][Math]::Round($r.Width); $h = [int][Math]::Round($r.Height)
            }
        } catch {}
        try { $off = [bool]$cur.IsOffscreen } catch { $off = $false }
        $texts.Add($trim)
        $nodes.Add(@{ t = $trim; x = $x; y = $y; w = $w; h = $h; off = $off })
    }
    $sw.Stop()
    return @{
        status = 'ok'; source = 'uia'; running = $true; pid = $procId; windowTitle = $title
        nodes = $nodes.ToArray(); texts = $texts.ToArray()
        nodesScanned = $scanned; totalNodes = $count; truncated = $truncated
        elapsedMs = [int]$sw.ElapsedMilliseconds
        at = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    }
}

function Write-ProbeResult($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Depth 6 -Compress))
    [Console]::Out.Flush()
}

function Invoke-Probe([int]$wantedPid, [bool]$withUia) {
    try {
        return Get-ProbeResult $wantedPid $withUia
    } catch {
        $msg = ''
        try { $msg = [string]$_.Exception.Message } catch { $msg = 'probe error' }
        return @{ status = 'read_error'; source = 'uia'; running = $true; pid = $null; windowTitle = '';
            nodes = @(); texts = @(); nodesScanned = 0; totalNodes = 0; truncated = $false; error = $msg; elapsedMs = 0 }
    }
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
        Write-ProbeResult (Invoke-Probe $wanted $withUia)
    }
    exit 0
}

Write-ProbeResult (Invoke-Probe $TargetPid $true)