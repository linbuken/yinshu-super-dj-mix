'use strict';
/**
 * 纯浏览器访问本地服务时的系统文件/文件夹选择器。
 * 桌面客户端走 Electron IPC；浏览器没有本地路径能力，
 * 因此由本机 Node 服务拉起系统原生对话框，把选中的绝对路径回传给页面。
 * 仅允许本机调用（server.js 里还会校验请求来自 loopback）。
 * Windows 使用 PowerShell WinForms 对话框；macOS 使用 osascript 原生选择器。
 */
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$opts = ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:YS_PICK_OPTS))) | ConvertFrom-Json
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = 'None'
$owner.StartPosition = 'Manual'
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$owner.Location = New-Object System.Drawing.Point([int]($wa.Left + $wa.Width / 2), [int]($wa.Top + $wa.Height / 2))
$owner.Size = New-Object System.Drawing.Size(2, 2)
$owner.Opacity = 0.01
$owner.Show()
$owner.Activate()
$paths = @()
try {
  if ($opts.mode -eq 'folder') {
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = [string]$opts.title
    $dlg.ShowNewFolderButton = $true
    $result = $dlg.ShowDialog($owner)
    if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) {
      $paths = @([string]$dlg.SelectedPath)
    }
  } else {
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Title = [string]$opts.title
    $dlg.Multiselect = [bool]$opts.multiple
    $dlg.CheckFileExists = $true
    $dlg.ValidateNames = $true
    if ($opts.filter) {
      $dlg.Filter = [string]$opts.filter
      $dlg.FilterIndex = 1
    }
    $result = $dlg.ShowDialog($owner)
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
      foreach ($f in $dlg.FileNames) { if ($f) { $paths += [string]$f } }
    }
  }
} finally {
  try { $owner.Close() } catch {}
  try { $owner.Dispose() } catch {}
}
$out = @{ canceled = ($paths.Count -eq 0); paths = [object[]]$paths }
[Console]::Out.Write(($out | ConvertTo-Json -Compress -Depth 3))
[Console]::Out.Flush()
[Environment]::Exit(0)
`;

function buildFilter(accept) {
  const raw = String(accept || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (!raw.length) return '';
  const exts = new Set();
  const add = (list) => list.forEach(x => exts.add(x));
  for (const token of raw) {
    if (token === 'audio/*' || token.startsWith('audio/')) {
      add(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff', 'aif', 'wma']);
    } else if (token === 'video/*' || token.startsWith('video/')) {
      add(['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v']);
    } else if (token === 'image/*' || token.startsWith('image/')) {
      add(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif']);
    } else {
      const m = /\.([a-z0-9]{1,8})$/.exec(token) || /^([a-z0-9]{1,8})$/.exec(token);
      if (m && !token.includes('/')) add([m[1]]);
    }
  }
  if (!exts.size) return '';
  return '支持的文件|' + [...exts].map(e => '*.' + e).join(';') + '|所有文件|*.*';
}

function powerShellPath() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const MAC_SCRIPT = `
on run argv
  set dlgTitle to item 1 of argv
  set multi to ((item 2 of argv) is "1")
  set pickMode to item 3 of argv
  try
    if pickMode is "folder" then
      if multi then
        set picked to choose folder with prompt dlgTitle with multiple selections allowed
      else
        set picked to choose folder with prompt dlgTitle
      end if
    else
      if multi then
        set picked to choose file with prompt dlgTitle with multiple selections allowed
      else
        set picked to choose file with prompt dlgTitle
      end if
    end if
  on error number -128
    return "__CANCELED__"
  end try
  set out to ""
  if class of picked is list then
    repeat with f in picked
      set out to out & POSIX path of (f as alias) & linefeed
    end repeat
  else
    set out to POSIX path of (picked as alias) & linefeed
  end if
  return out
end run
`;

function pickMac(payload) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      activeDialog = false;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const child = execFile('osascript', [
      '-e', MAC_SCRIPT, '--', payload.title, payload.multiple ? '1' : '0', payload.mode
    ], { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const text = String(stdout || '').trim();
      if (err) {
        const detail = String(stderr || err.message || '').trim();
        if (err.code === 1 && /(-128|canceled|cancelled|用户已取消)/i.test(detail + ' ' + text)) {
          return finish(resolve, { ok: true, canceled: true, paths: [] });
        }
        if (/timed out|timeout/i.test(String(err.message || ''))) {
          return finish(reject, new Error('系统选择器等待超时，请重新点击选择'));
        }
        return finish(reject, new Error(detail.split(/\r?\n/).filter(Boolean).slice(-1)[0] || '系统选择器调用失败'));
      }
      if (text === '__CANCELED__' || !text) {
        return finish(resolve, { ok: true, canceled: true, paths: [] });
      }
      const paths = text.split(/\r?\n/).map(x => String(x || '').trim()).filter(Boolean);
      finish(resolve, { ok: true, canceled: paths.length === 0, paths });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(reject, new Error('系统选择器等待超时，请重新点击选择'));
    }, 10 * 60 * 1000);
  });
}

let activeDialog = false;

function pickNative(options = {}) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return Promise.reject(new Error('当前系统暂不支持服务端系统选择器，请使用桌面客户端或手动粘贴路径'));
  }
  if (activeDialog) {
    return Promise.reject(new Error('已有一个系统选择窗口正在打开，请先完成或关闭它'));
  }
  const mode = options.mode === 'folder' ? 'folder' : 'file';
  const payload = {
    mode,
    title: String(options.title || (mode === 'folder' ? '选择文件夹' : '选择文件')).slice(0, 120),
    multiple: !!options.multiple,
    filter: mode === 'file' ? buildFilter(options.accept) : ''
  };
  if (process.platform === 'darwin') {
    activeDialog = true;
    return pickMac(payload);
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  activeDialog = true;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      activeDialog = false;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    let child;
    try {
      child = spawn(powerShellPath(), [
        '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT
      ], {
        windowsHide: true,
        env: { ...process.env, YS_PICK_OPTS: encoded }
      });
    } catch (e) {
      activeDialog = false;
      return reject(e);
    }
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => finish(reject, e));
    child.on('close', (code) => {
      const text = String(out || '').replace(/^\uFEFF/, '').trim();
      if (!text) {
        const detail = String(err || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
        return finish(reject, new Error(detail || ('系统选择器已关闭（' + code + '）')));
      }
      try {
        const data = JSON.parse(text);
        let paths = Array.isArray(data.paths) ? data.paths : (data.paths ? [data.paths] : []);
        paths = paths.map(x => String(x || '')).filter(Boolean);
        finish(resolve, { ok: true, canceled: paths.length === 0, paths });
      } catch (e) {
        finish(reject, new Error('系统选择器返回无法解析：' + text.slice(0, 160)));
      }
    });
    // 用户可能把对话框长时间留在后台，给一个宽松上限避免悬挂进程
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(reject, new Error('系统选择器等待超时，请重新点击选择'));
    }, 10 * 60 * 1000);
  });
}

module.exports = { pickNative, buildFilter, PS_SCRIPT, MAC_SCRIPT };