'use strict';
/**
 * 外接存储（U 盘 / 移动硬盘）检测。
 * - Windows：CIM 查询逻辑盘 → 分区 → 物理盘，识别 USB / 可移动介质 / 外接硬盘（DriveType=3 的 USB 移动硬盘也能识别）
 * - macOS：diskutil info -all，按 Internal=No / Removable Media=Yes / USB、FireWire、SD 协议识别
 * - 其它平台：/media、/run/media、/mnt 下的挂载点兜底
 * 结果带短缓存，避免界面轮询反复拉起系统命令。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const WIN_DETECT_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$lds = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2 OR DriveType=3")
$drives = @(Get-CimInstance Win32_DiskDrive)
$l2p = @(Get-CimInstance Win32_LogicalDiskToPartition)
$p2d = @(Get-CimInstance Win32_DiskDriveToDiskPartition)
$out = @()
foreach ($ld in $lds) {
  $id = [string]$ld.DeviceID
  if (-not $id) { continue }
  $partId = ''
  foreach ($m in $l2p) {
    $dep = [string]$m.Dependent
    if ($dep -match 'DeviceID\s*=\s*"([^"]+)"') {
      if ($Matches[1] -eq $id) {
        $ant = [string]$m.Antecedent
        if ($ant -match 'DeviceID\s*=\s*"([^"]+)"') { $partId = $Matches[1] }
        break
      }
    }
  }
  $diskId = ''
  if ($partId) {
    foreach ($m in $p2d) {
      $dep = [string]$m.Dependent
      if ($dep -match 'DeviceID\s*=\s*"([^"]+)"') {
        if ($Matches[1] -eq $partId) {
          $ant = [string]$m.Antecedent
          if ($ant -match 'DeviceID\s*=\s*"([^"]+)"') { $diskId = $Matches[1] }
          break
        }
      }
    }
  }
  $disk = $null
  if ($diskId) { $disk = $drives | Where-Object { [string]$_.DeviceID -eq $diskId } | Select-Object -First 1 }
  $bus = ''
  $media = ''
  $model = ''
  $diskSerial = ''
  $pnp = ''
  if ($disk) {
    $bus = [string]$disk.InterfaceType
    $media = [string]$disk.MediaType
    $model = [string]$disk.Model
    $diskSerial = [string]$disk.SerialNumber
    $pnp = [string]$disk.PNPDeviceID
  }
  $out += [pscustomobject]@{
    path = ($id + '\')
    device = $id
    label = [string]$ld.VolumeName
    driveType = [int]$ld.DriveType
    bus = $bus
    media = $media
    model = $model
    serial = [string]$ld.VolumeSerialNumber
    diskSerial = $diskSerial
    pnp = $pnp
    size = [int64]$ld.Size
    free = [int64]$ld.FreeSpace
    fs = [string]$ld.FileSystem
  }
}
if ($out.Count -eq 0) { '[]' } elseif ($out.Count -eq 1) { '[' + ($out[0] | ConvertTo-Json -Compress) + ']' } else { $out | ConvertTo-Json -Compress -Depth 3 }
`;

function runCmd(file, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs || 8000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ err: err ? String(err.message || err) : '', stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function normPath(p) {
  let s = String(p || '').trim();
  if (!s) return '';
  try { s = path.resolve(s); } catch {}
  if (process.platform === 'win32') {
    s = s.replace(/\//g, '\\');
    if (/^[a-z]:$/i.test(s)) s += '\\';
    if (/^[a-z]:\\/i.test(s) && s.length === 3) s = s.slice(0, 2) + '\\';
  }
  return s;
}

function isExternalWinRow(row) {
  if (!row) return false;
  const p = String(row.path || row.device || '').toUpperCase();
  if (!/^[A-Z]:\\?$/.test(p)) return false;
  if (p === 'C:\\' || p === 'C:') return false;
  const dt = Number(row.driveType) || 0;
  const bus = String(row.bus || '');
  const media = String(row.media || '');
  const model = String(row.model || '');
  const label = String(row.label || '');
  const pnp = String(row.pnp || '');
  const deviceText = String(row.device || row.path || '');
  // 注意：很多 USB 移动硬盘在 Windows 里 DriveType=3、MediaType=Fixed，不能只看可移动盘
  if (dt === 2) return true;
  if (/USB|1394|SD|MMC|CF/i.test(bus)) return true;
  if (/USBSTOR|^USB\\|SCSI\\DISK&VEN_.*USB/i.test(pnp)) return true;
  if (/External|Removable/i.test(media)) return true;
  if (/USB|External|Portable|Flash|Card\s*Reader|读卡器|移动硬盘|移动固态|优盘|U盘/i.test(model + ' ' + label + ' ' + deviceText)) return true;
  return false;
}

function classifyWinRows(rows) {
  const out = [];
  const seen = new Set();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    if (!isExternalWinRow(row)) continue;
    const drivePath = normPath(row.path || row.device);
    const k = (process.platform === 'win32' ? drivePath.toLowerCase() : drivePath);
    if (!drivePath || seen.has(k)) continue;
    seen.add(k);
    const bus = String(row.bus || '');
    const media = String(row.media || '');
    const model = String(row.model || row.diskSerial || '').trim();
    const label = String(row.label || '').trim();
    const name = label || model || ('外接设备 ' + drivePath.replace(/\\+$/, ''));
    const removable = Number(row.driveType) === 2 || /Removable/i.test(media);
    out.push({
      path: drivePath,
      label: name,
      name,
      kind: removable ? 'removable' : 'external',
      bus,
      media: media || '',
      model,
      fs: String(row.fs || ''),
      serial: String(row.serial || row.diskSerial || ''),
      diskSerial: String(row.diskSerial || ''),
      pnp: String(row.pnp || ''),
      size: Math.max(0, Number(row.size) || 0),
      free: Math.max(0, Number(row.free) || 0),
      external: true,
      removable,
      platform: 'win32'
    });
  }
  return out;
}

function parseDiskutilAll(text) {
  const out = [];
  const blocks = String(text || '').split(/\*{5,}/);
  const seen = new Set();
  for (const block of blocks) {
    const map = {};
    for (const line of block.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key && !(key in map)) map[key] = val;
    }
    const mount = map['Mount Point'] || '';
    if (!mount || !mount.startsWith('/Volumes/')) continue;
    const internal = /^yes/i.test(map['Internal'] || '');
    const removable = /^yes/i.test(map['Removable Media'] || '');
    const protocol = map['Protocol'] || map['Bus Protocol'] || '';
    const isExternal = !internal || removable || /USB|FireWire|SD Card|Secure Digital|Thunderbolt/i.test(protocol);
    if (!isExternal) continue;
    const p = normPath(mount);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    const b = (s) => { const m = String(s || '').match(/\((\d+)\s*Bytes\)/i) || String(s || '').match(/(\d+)\s*bytes/i); return m ? Number(m[1]) || 0 : (Number(String(s || '').replace(/[^\d]/g, '')) || 0); };
    const label = String(map['Volume Name'] || map['Media Name'] || path.basename(p) || '').trim();
    const model = String(map['Device / Media Name'] || map['Media Name'] || '').trim();
    out.push({
      path: p,
      label: label || path.basename(p),
      name: label || path.basename(p),
      kind: removable ? 'removable' : 'external',
      bus: protocol,
      media: '',
      model,
      fs: String(map['File System Personality'] || map['Type (Bundle)'] || ''),
      serial: String(map['Volume UUID'] || map['Disk / Partition UUID'] || ''),
      diskSerial: String(map['Disk / Partition UUID'] || ''),
      size: b(map['Container Total Space'] || map['Total Size'] || map['Disk Size']),
      free: b(map['Container Free Space'] || map['Volume Free Space'] || map['Free Space']),
      external: true,
      removable,
      platform: 'darwin'
    });
  }
  return out;
}

function listLinuxMounts() {
  const out = [];
  const bases = ['/media', '/run/media', '/mnt'];
  const seen = new Set();
  const addDir = (p) => {
    try {
      const st = fs.statSync(p);
      if (!st.isDirectory()) return;
      const key = normPath(p);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const label = path.basename(key) || key;
      out.push({
        path: key, label, name: label, kind: 'external', bus: '', media: '', model: '',
        fs: '', serial: key, diskSerial: '', size: 0, free: 0,
        external: true, removable: false, platform: 'linux'
      });
    } catch {}
  };
  for (const base of bases) {
    try {
      const entries = fs.readdirSync(base, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const p = path.join(base, e.name);
        // /run/media/<user>/<卷名> 与 /media/<user>/<卷名>
        if (base === '/media' || base === '/run/media') {
          let nested = [];
          try { nested = fs.readdirSync(p, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => path.join(p, x.name)); } catch {}
          if (nested.length) { for (const n of nested) addDir(n); continue; }
        }
        addDir(p);
      }
    } catch {}
  }
  return out;
}

let cache = { at: 0, data: null };
let inflight = null;

async function detectExternalDrives() {
  const platform = process.platform;
  let drives = [];
  let error = '';
  if (platform === 'win32') {
    const encoded = Buffer.from(WIN_DETECT_SCRIPT, 'utf16le').toString('base64');
    const r = await runCmd('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], 9000);
    if (r.err) error = r.err;
    try {
      const txt = String(r.stdout || '').trim();
      const rows = txt ? JSON.parse(txt) : [];
      drives = classifyWinRows(Array.isArray(rows) ? rows : [rows]);
    } catch (e) {
      error = error || ('检测结果解析失败：' + (e && e.message || e));
      // 兜底：至少识别可移动盘符（无法区分 USB 移动硬盘时也不至于完全漏掉）
      try {
        const rows = [];
        for (let i = 65; i <= 90; i++) {
          const letter = String.fromCharCode(i);
          if (letter === 'C') continue;
          const root = letter + ':\\';
          if (fs.existsSync(root)) {
            try {
              const st = fs.statSync(root);
              if (st.isDirectory()) rows.push({ path: root, device: letter + ':', driveType: 2, label: '' });
            } catch {}
          }
        }
        drives = classifyWinRows(rows);
      } catch {}
    }
  } else if (platform === 'darwin') {
    const r = await runCmd('/usr/bin/diskutil', ['info', '-all'], 7000);
    if (r.err) error = r.err;
    try { drives = parseDiskutilAll(r.stdout); } catch (e) { error = error || String(e && e.message || e); }
  } else {
    drives = listLinuxMounts();
  }
  // 只保留当前确实可访问的目录
  drives = drives.filter(d => {
    try { return d.path && fs.statSync(d.path).isDirectory(); } catch { return false; }
  });
  drives.sort((a, b) => String(a.path).localeCompare(String(b.path)));
  return {
    ok: true,
    platform,
    drives,
    error: error || '',
    at: Date.now()
  };
}

/** 列出当前外接 U 盘 / 移动硬盘（带短缓存） */
async function listExternalDrives(opts = {}) {
  const force = !!opts.force;
  const maxAgeMs = Math.max(0, Number(opts.maxAgeMs) || 0) || 5000;
  if (!force && cache.data && Date.now() - cache.at < maxAgeMs) return cache.data;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const data = await detectExternalDrives();
      cache = { at: Date.now(), data };
      return data;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 极轻量的挂载点变化探测：只读盘符 / /Volumes，用来在外接设备插入后立即触发完整检测 */
function quickMountRoots() {
  const out = [];
  if (process.platform === 'win32') {
    for (let i = 65; i <= 90; i++) {
      const letter = String.fromCharCode(i);
      const root = letter + ':\\';
      try { if (fs.existsSync(root)) out.push(root); } catch {}
    }
  } else if (process.platform === 'darwin') {
    try {
      for (const e of fs.readdirSync('/Volumes', { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('.')) out.push('/Volumes/' + e.name);
      }
    } catch {}
  } else {
    for (const d of listLinuxMounts()) out.push(d.path);
  }
  return out;
}

/** 前端展示用：把字节格式化成可读容量 */
function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return (i >= 3 ? x.toFixed(1) : Math.round(x)) + ' ' + units[i];
}

module.exports = {
  listExternalDrives,
  quickMountRoots,
  formatBytes,
  detectExternalDrives,
  classifyWinRows,
  parseDiskutilAll,
  isExternalWinRow,
  normPath
};