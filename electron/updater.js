'use strict';

/**
 * 音术 Super DJ Mix 桌面端在线更新（自有云端检查接口 + 手动下载地址）
 * - 启动后自动检查，系统信息里可手动检查
 * - 管理端填写版本号、下载地址与更新内容；客户端弹窗展示更新内容
 * - 按检查接口返回的 downloadUrl 直接下载，支持进度、可选 sha512 校验
 * - 支持强制更新、退出后静默安装并自动重启
 * - 仅打包后的客户端生效；开发模式可通过 YINSHU_UPDATE_ALLOW_DEV=1 只测试检查接口
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const DEFAULTS = {
  baseUrl: 'https://admin.superdjmix.com',
  aid: 48,
};

function normalizeBaseUrl(v) {
  let s = String(v || '').trim().replace(/\/+$/, '');
  if (!s) return DEFAULTS.baseUrl;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s;
}

function platformKey(platform, arch) {
  const p = platform || process.platform;
  const a = arch || process.arch;
  if (p === 'win32') return 'win';
  if (p === 'darwin') return a === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return 'linux';
}

function readCloudConfig(dataDir) {
  const cfg = { ...DEFAULTS };
  try {
    const file = path.join(dataDir || '', 'cloud-config.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (raw.baseUrl) cfg.baseUrl = raw.baseUrl;
      if (Number(raw.aid) && ![20, 51].includes(Number(raw.aid))) cfg.aid = Number(raw.aid);
    }
  } catch (e) {}
  cfg.baseUrl = normalizeBaseUrl(process.env.YINSHU_UPDATE_BASE_URL || cfg.baseUrl);
  if (process.env.YINSHU_UPDATE_AID) cfg.aid = Number(process.env.YINSHU_UPDATE_AID) || cfg.aid;
  return cfg;
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
  return v + ' B';
}

function absoluteUrl(baseUrl, raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.charAt(0) === '/') return String(baseUrl || '').replace(/\/+$/, '') + s;
  return s;
}

function safeFileName(raw, version) {
  let name = path.basename(String(raw || '').replace(/\\/g, '/').split('?')[0]);
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!name) {
    const plat = platformKey();
    name = plat === 'mac-arm64' || plat === 'mac-x64'
      ? ('YinshuSuperDJMix-' + (version || 'latest') + '-' + plat + '.dmg')
      : ('YinshuSuperDJMix-Setup-' + (version || 'latest') + '.exe');
  }
  if (name.length > 120) {
    const ext = path.extname(name);
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name;
}

function buildWindowsInstallArgs(installDir) {
  const args = ['--updated', '/S', '--force-run'];
  const dir = String(installDir || '').trim().replace(/[\\/]+$/, '');
  if (dir) args.push('/D=' + dir);
  return args.join(' ');
}

function buildWindowsElevateScript() {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  $exe = $env:YINSHU_UPDATE_EXE',
    '  $argLine = $env:YINSHU_UPDATE_ARGS',
    '  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { [Console]::Error.WriteLine("安装包不存在"); exit 4 }',
    '  if ($argLine) { $p = Start-Process -FilePath $exe -ArgumentList $argLine -Verb RunAs -PassThru } else { $p = Start-Process -FilePath $exe -Verb RunAs -PassThru }',
    '  if (-not $p) { [Console]::Error.WriteLine("未能启动安装程序"); exit 3 }',
    '  exit 0',
    '} catch {',
    '  $msg = ""; if ($_.Exception -and $_.Exception.Message) { $msg = $_.Exception.Message }',
    '  [Console]::Error.WriteLine($msg)',
    '  if ($msg -match "cancel|cancelled|canceled|取消") { exit 1223 }',
    '  exit 2',
    '}',
  ].join('\n');
}

function isUacCancelMessage(text) {
  return /1223|cancel(?:led|ed)?|操作已被用户取消|操作被用户取消|用户.*取消/i.test(String(text || ''));
}

function launchWindowsInstallerElevated(exePath, installDir, callback) {
  const argLine = buildWindowsInstallArgs(installDir);
  const encoded = Buffer.from(buildWindowsElevateScript(), 'utf16le').toString('base64');
  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const psExe = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let child;
  try {
    child = spawn(psExe, [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-EncodedCommand', encoded,
    ], {
      windowsHide: true,
      env: { ...process.env, YINSHU_UPDATE_EXE: exePath, YINSHU_UPDATE_ARGS: argLine },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (err) {
    callback({ ok: false, code: null, message: (err && err.message) || String(err) });
    return null;
  }
  let stderr = '';
  let finished = false;
  const finish = (result) => {
    if (finished) return;
    finished = true;
    callback(result);
  };
  if (child.stderr) {
    child.stderr.on('data', (d) => {
      if (stderr.length < 8000) stderr += d.toString('utf8');
    });
  }
  child.once('error', (err) => finish({ ok: false, code: null, message: (err && err.message) || String(err) }));
  child.once('close', (code) => finish({ ok: code === 0, code, message: stderr.trim() }));
  return child;
}

function createUpdater(options) {
  const app = options.app;
  const ipcMain = options.ipcMain;
  const getWindow = options.getWindow || (() => null);
  const log = options.log || (() => {});
  const dataDir = options.dataDir || '';
  const allowDevCheck = process.env.YINSHU_UPDATE_ALLOW_DEV === '1';
  const autoCheckDelay = Number(process.env.YINSHU_UPDATE_AUTO_CHECK_MS || 2000);

  let checkInFlight = false;
  let checkTimer = null;
  let downloading = false;
  let installing = false;
  let downloadedFile = '';
  let lastCheck = null;

  let state = {
    state: 'idle',
    platform: platformKey(),
    currentVersion: app.getVersion(),
    isPackaged: !!app.isPackaged,
    force: false,
    hasUpdate: false,
    latest: null,
    manualUpdateUrl: '',
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    message: '',
    updatedAt: Date.now(),
  };

  function canRunUpdater() {
    return !!app.isPackaged || allowDevCheck;
  }

  function canInstall() {
    return !!app.isPackaged && !installing;
  }

  function sendStatus() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send('yinshu:update:status', state); } catch (e) {}
  }

  function setState(patch) {
    state = { ...state, ...patch, currentVersion: app.getVersion(), updatedAt: Date.now() };
    sendStatus();
    return state;
  }

  function errorMessage(err) {
    const raw = err && (err.message || err.error || String(err));
    const text = String(raw || '未知错误');
    if (/sha512/i.test(text)) return '安装包校验失败（sha512 不一致），请重试或联系客服';
    if (isUacCancelMessage(text)) return '已取消管理员授权，更新未安装';
    if (/EACCES|EPERM|ERROR_ELEVATION_REQUIRED|elevation|requireAdministrator|740|拒绝访问|Access is denied/i.test(text)) {
      return '启动安装程序需要管理员授权，请在系统弹窗中点击「是」';
    }
    if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|fetch failed|network|socket/i.test(text)) return '网络连接失败，请检查网络后重试';
    if (/404|not found/i.test(text)) return '更新下载地址不存在，请联系管理员确认版本已发布';
    if (/403|forbidden/i.test(text)) return '更新下载地址无法访问（403），请联系管理员检查下载地址';
    if (/下载地址|downloadUrl/i.test(text)) return text.slice(0, 260);
    return text.slice(0, 260);
  }

  async function fetchCheck(manual) {
    const cfg = readCloudConfig(dataDir);
    const version = app.getVersion();
    const platform = platformKey();
    const url = cfg.baseUrl + '/api/yinshu/update/check?platform=' + encodeURIComponent(platform) +
      '&version=' + encodeURIComponent(version) + '&aid=' + encodeURIComponent(cfg.aid);
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'User-Agent': 'YinshuSuperDJMix-Updater/' + version },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) {}
    if (!res.ok || !data) throw new Error('更新服务返回异常（HTTP ' + res.status + '）');
    if (data.ok === false) throw new Error(data.error || data.msg || '更新服务返回异常');
    return data;
  }

  async function check(manual) {
    const isManual = manual === true || (manual && manual.manual === true);
    if (!canRunUpdater()) {
      const st = setState({ state: 'disabled', message: '当前为开发/调试模式，在线更新仅在安装版客户端生效', force: false, hasUpdate: false, latest: null });
      return { ok: false, dev: true, state: st };
    }
    if (installing) return { ok: true, state };
    if (checkInFlight) return { ok: true, state: { ...state, checking: true } };
    checkInFlight = true;
    setState({ state: 'checking', message: isManual ? '正在检查更新…' : '' });
    try {
      const data = await fetchCheck(isManual);
      lastCheck = data;
      if (!data.hasUpdate) {
        const latestVersion = data.latest ? data.latest.version : (data.currentVersion || app.getVersion());
        const st = setState({ state: 'latest', hasUpdate: false, force: false, latest: null, manualUpdateUrl: '', minVersion: data.minVersion || '', latestVersion, message: '当前已是最新版本', feedUrl: data.feedUrl || '' });
        log('[updater] check latest version=' + app.getVersion());
        return { ok: true, state: st };
      }
      const cfg = readCloudConfig(dataDir);
      const latest = data.latest || {};
      const size = Number(latest.size) || 0;
      const downloadUrl = absoluteUrl(cfg.baseUrl, latest.downloadUrl || '');
      const manualUpdateUrl = absoluteUrl(cfg.baseUrl, data.manualUpdateUrl || latest.manualUpdateUrl || '') || downloadUrl;
      const st = setState({
        state: 'available',
        hasUpdate: true,
        force: !!data.force,
        manualUpdateUrl,
        latest: {
          version: latest.version || '',
          minVersion: latest.minVersion || data.minVersion || '',
          notes: latest.notes || '',
          releaseDate: latest.releaseDate || '',
          fileName: latest.fileName || '',
          size,
          sizeText: size > 0 ? formatBytes(size) : '',
          sha512: latest.sha512 || '',
          downloadUrl,
          manualUpdateUrl,
          feedUrl: latest.feedUrl || data.feedUrl || '',
        },
        feedUrl: latest.feedUrl || data.feedUrl || '',
        percent: 0,
        transferred: 0,
        total: size,
        bytesPerSecond: 0,
        message: '',
      });
      log('[updater] check available latest=' + (latest.version || '') + ' force=' + !!data.force + ' url=' + downloadUrl);
      return { ok: true, state: st };
    } catch (err) {
      const msg = errorMessage(err);
      log('[updater] check failed: ' + (err && err.stack || err));
      const keepForce = !!state.force && !!state.latest;
      const st = setState({ state: 'error', message: '检查更新失败：' + msg, force: keepForce });
      return { ok: false, error: msg, state: st };
    } finally {
      checkInFlight = false;
    }
  }

  /**
   * 直接下载更新包到缓存目录，支持重定向与进度回调
   */
  function httpDownload(urlStr, destPath, onProgress) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let activeReq = null;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { if (activeReq) activeReq.destroy(); } catch (e) {}
        reject(err);
      };
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const requestOnce = (target, redirects) => {
        let u;
        try { u = new URL(target); } catch (e) { return fail(new Error('下载地址格式不正确')); }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail(new Error('下载地址仅支持 http/https'));
        const mod = u.protocol === 'https:' ? https : http;
        const opts = {
          method: 'GET',
          headers: {
            'User-Agent': 'YinshuSuperDJMix-Updater/' + app.getVersion(),
            'Accept': '*/*',
            'Accept-Encoding': 'identity',
          },
        };
        const req = mod.request(u, opts, (res) => {
          const status = Number(res.statusCode) || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirects >= 5) return fail(new Error('下载地址重定向次数过多'));
            const next = new URL(res.headers.location, u).toString();
            log('[updater] redirect ' + status + ' -> ' + next);
            return requestOnce(next, redirects + 1);
          }
          if (status !== 200) {
            res.resume();
            const e = new Error('HTTP ' + status);
            return fail(e);
          }
          const headerLen = Number(res.headers['content-length']) || 0;
          const expected = headerLen || Number(state.latest && state.latest.size) || 0;
          const ws = fs.createWriteStream(destPath, { flags: 'w' });
          let transferred = 0;
          let lastAt = Date.now();
          let lastBytes = 0;
          let lastEmit = 0;
          const emit = (force) => {
            const now = Date.now();
            if (!force && now - lastEmit < 180) return;
            const dt = Math.max(1, now - lastAt);
            const bps = Math.round(Math.max(0, transferred - lastBytes) * 1000 / dt);
            if (now - lastAt >= 700) { lastAt = now; lastBytes = transferred; }
            lastEmit = now;
            const percent = expected > 0 ? Math.max(0, Math.min(100, transferred * 100 / expected)) : 0;
            setState({
              state: 'downloading',
              percent: Math.round(percent * 10) / 10,
              transferred,
              total: expected,
              bytesPerSecond: bps,
              message: expected > 0 ? '正在下载更新 ' + percent.toFixed(1) + '%' : '正在下载更新…',
            });
          };
          ws.on('error', (err) => { try { res.destroy(); } catch (e) {} fail(err); });
          res.on('data', (chunk) => {
            transferred += chunk.length;
            const ok = ws.write(chunk);
            emit(false);
            if (!ok) {
              res.pause();
              ws.once('drain', () => { try { res.resume(); } catch (e) {} });
            }
          });
          res.on('aborted', () => fail(new Error('下载连接中断')));
          res.on('error', (err) => fail(err));
          res.on('end', () => {
            ws.end(() => {
              emit(true);
              if (settled) return;
              const contentLen = headerLen;
              if (contentLen > 0 && transferred !== contentLen) {
                return fail(new Error('更新包下载不完整'));
              }
              done({ bytes: transferred, total: expected || transferred, finalUrl: u.toString() });
            });
          });
        });
        activeReq = req;
        req.setTimeout(30000, () => {
          try { req.destroy(new Error('连接更新服务器超时')); } catch (e) {}
        });
        req.on('error', (err) => fail(err));
        req.end();
      };

      requestOnce(urlStr, 0);
    });
  }

  async function verifyFile(filePath, latest) {
    const stat = fs.statSync(filePath);
    const size = Number(stat.size) || 0;
    const expectSize = Number(latest && latest.size) || 0;
    if (expectSize > 0 && size !== expectSize) {
      throw new Error('更新包大小校验失败');
    }
    const expectSha = String((latest && latest.sha512) || '').trim();
    if (expectSha) {
      const hash = crypto.createHash('sha512');
      await new Promise((resolve, reject) => {
        const rs = fs.createReadStream(filePath);
        rs.on('data', (d) => hash.update(d));
        rs.on('error', reject);
        rs.on('end', resolve);
      });
      const actual = hash.digest('base64');
      if (actual !== expectSha) throw new Error('sha512 mismatch');
    }
    return size;
  }

  async function startDownload() {
    const latest = state.latest || {};
    const url = latest.downloadUrl || '';
    const version = latest.version || 'latest';
    const cacheDir = path.join(app.getPath('userData'), 'update-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const fileName = safeFileName(latest.fileName || '', version);
    const target = path.join(cacheDir, fileName);
    const part = target + '.part';
    try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch (e) {}
    downloading = true;
    downloadedFile = '';
    setState({
      state: 'downloading',
      percent: 0,
      transferred: 0,
      total: Number(latest.size) || 0,
      bytesPerSecond: 0,
      message: '正在连接更新服务器…',
    });
    log('[updater] download url=' + url);
    try {
      const r = await httpDownload(url, part, null);
      const size = await verifyFile(part, { size: Number(latest.size) || r.total || 0, sha512: latest.sha512 || '' });
      try { if (fs.existsSync(target)) fs.unlinkSync(target); } catch (e) {}
      fs.renameSync(part, target);
      downloadedFile = target;
      downloading = false;
      setState({
        state: 'downloaded',
        percent: 100,
        transferred: size,
        total: size,
        bytesPerSecond: 0,
        message: process.platform === 'darwin' ? '更新包已下载完成，点击「打开安装包」按提示完成更新' : '更新包已下载完成，重启后自动安装',
      });
      log('[updater] downloaded file=' + target + ' size=' + size);
    } catch (err) {
      downloading = false;
      downloadedFile = '';
      try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch (e) {}
      const msg = errorMessage(err);
      log('[updater] download failed: ' + (err && err.stack || err));
      setState({ state: 'error', message: msg });
    }
  }

  async function download() {
    if (installing) return { ok: false, error: '正在安装更新' };
    if (!app.isPackaged) return { ok: false, dev: true, error: '开发模式不支持下载安装包' };
    if (state.state === 'downloaded' && downloadedFile && fs.existsSync(downloadedFile)) return { ok: true, state };
    if (state.state === 'downloading' || downloading) return { ok: true, state };
    if (!state.latest) return { ok: false, error: '请先检查更新' };
    if (!state.latest.downloadUrl) return { ok: false, error: '该版本未配置下载地址，请联系管理员' };
    startDownload().catch((err) => {
      downloading = false;
      const msg = errorMessage(err);
      log('[updater] startDownload failed: ' + (err && err.stack || err));
      setState({ state: 'error', message: msg });
    });
    return { ok: true, state };
  }

  function openWindowsInstallerFallback() {
    try {
      const { shell } = require('electron');
      shell.openPath(downloadedFile).then((errText) => {
        if (errText) {
          installing = false;
          log('[updater] fallback open installer failed: ' + errText);
          setState({ state: 'error', message: '启动安装程序失败：' + errorMessage(errText) + '。请点击「手动更新」下载安装包。' });
          return;
        }
        setState({ state: 'installing', message: '已打开安装程序，请按向导完成安装（需要时请允许管理员权限）…' });
        setTimeout(() => { try { app.quit(); } catch (e) {} }, 1200);
      }).catch((e) => {
        installing = false;
        log('[updater] fallback open installer failed: ' + (e && e.stack || e));
        setState({ state: 'error', message: '启动安装程序失败：' + errorMessage(e) + '。请点击「手动更新」下载安装包。' });
      });
    } catch (e) {
      installing = false;
      log('[updater] fallback open installer failed: ' + (e && e.stack || e));
      setState({ state: 'error', message: '启动安装程序失败：' + errorMessage(e) + '。请点击「手动更新」下载安装包。' });
    }
  }

  function installMac() {
    const { shell, dialog } = require('electron');
    const isZip = /\.zip$/i.test(downloadedFile);
    const versionText = state.latest && state.latest.version ? (' v' + state.latest.version) : '';
    installing = true;
    setState({ state: 'installing', message: '等待确认安装更新…' });
    const boxOptions = {
      type: 'info',
      title: '安装更新',
      message: '准备安装' + versionText + '更新',
      detail: isZip
        ? '将打开更新压缩包。解压后请把「音术 Super DJ Mix」拖入「应用程序」覆盖旧版本，完成后重新打开软件。'
        : '将打开更新安装包。请把「音术 Super DJ Mix」拖入「应用程序」覆盖旧版本，完成后重新打开软件。',
      buttons: ['打开安装包', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    let dialogPromise;
    try {
      const win = getWindow();
      dialogPromise = win && !win.isDestroyed()
        ? dialog.showMessageBox(win, boxOptions)
        : dialog.showMessageBox(boxOptions);
    } catch (e) {
      installing = false;
      log('[updater] show mac install dialog failed: ' + (e && e.stack || e));
      setState({ state: 'error', message: '打开安装引导失败：' + errorMessage(e) + '。请点击「手动更新」下载安装包。' });
      return;
    }
    Promise.resolve(dialogPromise).then((result) => {
      if (!result || result.response !== 0) {
        installing = false;
        setState({ state: 'downloaded', message: '已取消打开安装包，可再次点击「打开安装包」' });
        return;
      }
      setState({ state: 'installing', message: '正在打开安装包…' });
      log('[updater] open mac installer ' + downloadedFile);
      return shell.openPath(downloadedFile).then((errText) => {
        if (errText) {
          installing = false;
          log('[updater] open mac installer failed: ' + errText);
          setState({ state: 'error', message: '打开安装包失败：' + errText + '。请点击「手动更新」下载安装包。' });
          return;
        }
        setState({
          state: 'installing',
          message: isZip
            ? '已打开更新压缩包，解压后将「音术 Super DJ Mix」拖入「应用程序」覆盖旧版本，完成后重新打开软件'
            : '已打开安装包，请将「音术 Super DJ Mix」拖入「应用程序」覆盖旧版本，完成后重新打开软件',
        });
        setTimeout(() => {
          try { app.quit(); } catch (e) {}
        }, 1800);
      });
    }).catch((e) => {
      installing = false;
      log('[updater] open mac installer failed: ' + (e && e.stack || e));
      setState({ state: 'error', message: '打开安装包失败：' + errorMessage(e) + '。请点击「手动更新」下载安装包。' });
    });
  }

  function install() {
    if (installing) return { ok: false, error: '正在安装更新' };
    if (state.state !== 'downloaded') return { ok: false, error: '更新包尚未下载完成' };
    if (!canInstall()) return { ok: false, dev: true, error: '开发模式不支持安装更新' };
    if (!downloadedFile || !fs.existsSync(downloadedFile)) return { ok: false, error: '更新包文件不存在，请重新下载' };
    if (process.platform === 'darwin') {
      installMac();
      return { ok: true, state };
    }
    if (process.platform !== 'win32') return { ok: false, error: '当前系统暂不支持自动安装，请手动运行下载的安装包' };
    installing = true;
    setState({ state: 'installing', message: '正在请求管理员权限并启动安装程序…' });
    setTimeout(() => {
      try {
        const installDir = path.dirname(app.getPath('exe'));
        log('[updater] launch elevated installer ' + downloadedFile + ' args=' + buildWindowsInstallArgs(installDir));
        launchWindowsInstallerElevated(downloadedFile, installDir, (res) => {
          if (res.ok) {
            log('[updater] elevated installer launched');
            setState({ state: 'installing', message: '正在退出并安装更新…' });
            setTimeout(() => {
              try { app.quit(); } catch (e) {}
            }, 700);
            return;
          }
          const detail = (res.message || '') + (res.code != null ? (' (exit ' + res.code + ')') : '');
          log('[updater] elevated installer launch failed: ' + detail);
          if (res.code === 1223 || isUacCancelMessage(res.message)) {
            installing = false;
            setState({ state: 'error', message: '已取消管理员授权，更新未安装。请重新点击「在线更新」，或点击「手动更新」下载安装包。' });
            return;
          }
          log('[updater] fallback to shell.openPath');
          openWindowsInstallerFallback();
        });
      } catch (e) {
        installing = false;
        log('[updater] install failed: ' + (e && e.stack || e));
        setState({ state: 'error', message: '启动安装程序失败：' + errorMessage(e) + '。请点击「手动更新」下载安装包。' });
      }
    }, 120);
    return { ok: true, state };
  }

  function registerIpc() {
    try { ipcMain.removeHandler('yinshu:update:state'); } catch (e) {}
    try { ipcMain.removeHandler('yinshu:update:check'); } catch (e) {}
    try { ipcMain.removeHandler('yinshu:update:download'); } catch (e) {}
    try { ipcMain.removeHandler('yinshu:update:install'); } catch (e) {}
    ipcMain.handle('yinshu:update:state', () => ({ ok: true, state }));
    ipcMain.handle('yinshu:update:check', async (_ev, opts) => check(opts));
    ipcMain.handle('yinshu:update:download', async () => download());
    ipcMain.handle('yinshu:update:install', async () => install());
  }

  function startAutoCheck() {
    if (!canRunUpdater()) {
      setState({ state: 'disabled', message: '当前为开发/调试模式，在线更新仅在安装版客户端生效' });
      return;
    }
    if (checkTimer) clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      check(false).catch(() => {});
    }, Math.max(300, autoCheckDelay));
  }

  registerIpc();

  return {
    state: () => state,
    check,
    download,
    install,
    registerIpc,
    startAutoCheck,
    isInstalling: () => installing,
    isReady: () => true,
    _fetchCheck: fetchCheck,
  };
}

module.exports = {
  createUpdater,
  normalizeBaseUrl,
  formatBytes,
  readCloudConfig,
  platformKey,
  buildWindowsInstallArgs,
  buildWindowsElevateScript,
  isUacCancelMessage,
};