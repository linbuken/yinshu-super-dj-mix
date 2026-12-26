'use strict';

/**
 * 音术 Super DJ Mix Windows/macOS 桌面入口（Electron）
 * - 数据目录使用系统用户目录（%APPDATA%/YinshuDJ/data 或 ~/Library/Application Support/YinshuDJ/data）
 * - 首次启动从内置 seed-data 复制演示数据，并生成新的云端设备 UUID
 * - 本地服务使用随机可用端口，避免与开发服务 10850 冲突
 * - 支持 --smoke 自检模式：启动服务、校验 /api/status 与 /live.html 后退出，用于打包验收
 */

const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain, systemPreferences, globalShortcut } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { createUpdater } = require('./updater');

const APP_NAME = '音术 Super DJ Mix';
const DEFAULT_CLOUD_URL = 'https://admin.superdjmix.com';
const DEFAULT_CLOUD_AID = 48;
const LEGACY_CLOUD_URL = 'https://cs.vduola.cn';
const LEGACY_CLOUD_AIDS = [20, 51];
const SMOKE = process.argv.includes('--smoke');
const UPDATE_SMOKE = process.argv.includes('--update-smoke');
const ROOT = path.resolve(__dirname, '..');
const PRELOAD = path.join(__dirname, 'preload.js');
// 窗口图标：优先使用 public/brand 下的透明底品牌图（打包后随 files 一起带入）
const APP_ICON = path.join(ROOT, 'public', 'brand', 'logo-256.png');

function buildDialogFilters(accept) {
  const raw = String(accept || '').toLowerCase().trim();
  if (!raw) return [];
  const groups = [];
  const exts = [];
  const add = (list) => list.forEach((e) => { if (!exts.includes(e)) exts.push(e); });
  if (raw.includes('audio/') || raw.includes('.mp3')) add(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg']);
  if (raw.includes('video/') || raw.includes('.mp4') || raw.includes('.mov')) add(['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v']);
  if (raw.includes('image/') || raw.includes('.png')) add(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']);
  for (const m of raw.matchAll(/\.([a-z0-9]{1,8})/g)) add([m[1]]);
  if (exts.length) groups.push({ name: '支持的文件', extensions: exts });
  groups.push({ name: '所有文件', extensions: ['*'] });
  return groups;
}

function registerNativePicker() {
  ipcMain.handle('yinshu:dialog:open', async (event, options) => {
    const opts = options && typeof options === 'object' ? options : {};
    const senderUrl = (event && event.senderFrame && event.senderFrame.url) || (event && event.sender && event.sender.getURL && event.sender.getURL()) || '';
    let trusted = false;
    try {
      const u = new URL(senderUrl);
      trusted = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
    } catch (e) { trusted = false; }
    if (!trusted) return { canceled: true, paths: [], error: '仅允许本机页面调用文件选择器' };

    const isFolder = opts.mode === 'folder';
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const properties = isFolder ? ['openDirectory', 'createDirectory'] : ['openFile'];
    if (opts.multiple) properties.push('multiSelections');
    const filters = isFolder ? [] : buildDialogFilters(opts.accept);
    const dialogOptions = {
      title: String(opts.title || (isFolder ? '选择文件夹' : '选择文件')).slice(0, 60),
      buttonLabel: '选择',
      properties,
      filters: filters.length ? filters : undefined
    };
    const res = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    return { canceled: !!res.canceled, paths: Array.isArray(res.filePaths) ? res.filePaths : [] };
  });
}

let mainWindow = null;
let httpServer = null;
let serverPort = 0;
let logFile = '';
let quitting = false;
let updater = null;

function setupPaths() {
  let appDataRoot;
  if (process.platform === 'win32') {
    appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  } else if (process.platform === 'darwin') {
    appDataRoot = path.join(os.homedir(), 'Library', 'Application Support');
  } else {
    appDataRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  }
  const baseDir = path.join(appDataRoot, 'YinshuDJ');
  // 本地调试可用 LYRICLAB_DATA 指定隔离的数据目录；正常启动仍使用 AppData\Roaming\YinshuDJ\data
  const overrideData = String(process.env.LYRICLAB_DATA || '').trim();
  const dataDir = overrideData ? path.resolve(overrideData) : path.join(baseDir, 'data');
  const logsDir = overrideData ? path.join(dataDir, 'logs') : path.join(baseDir, 'logs');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const electronUserData = overrideData ? path.join(dataDir, 'electron-profile') : baseDir;
  if (overrideData) fs.mkdirSync(electronUserData, { recursive: true });
  try { app.setPath('userData', electronUserData); } catch (e) {}
  process.env.LYRICLAB_DATA = dataDir;
  logFile = path.join(logsDir, 'main.log');
  return { baseDir, dataDir, logsDir };
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    if (logFile) fs.appendFileSync(logFile, line);
  } catch (e) {}
  try { process.stdout.write(line); } catch (e) {}
}

function copyDirIfMissing(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDirIfMissing(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

function ensureCloudConfig(dataDir) {
  const file = path.join(dataDir, 'cloud-config.json');
  let cfg = readJsonSafe(file);
  if (!cfg || typeof cfg !== 'object') {
    cfg = {
      mode: 'cloud',
      baseUrl: DEFAULT_CLOUD_URL,
      aid: DEFAULT_CLOUD_AID,
      deviceUuid: crypto.randomUUID(),
      deviceName: (os.hostname() || 'Windows PC') + ' 音术 Super DJ Mix',
      autoSync: true
    };
  } else {
    let changed = false;
    const cfgBase = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
    if (!cfgBase || cfgBase === LEGACY_CLOUD_URL) { cfg.baseUrl = DEFAULT_CLOUD_URL; changed = true; }
    if (!Number(cfg.aid) || LEGACY_CLOUD_AIDS.includes(Number(cfg.aid))) { cfg.aid = DEFAULT_CLOUD_AID; changed = true; }
    if (!cfg.deviceUuid) { cfg.deviceUuid = crypto.randomUUID(); changed = true; }
    if (!cfg.deviceName) { cfg.deviceName = (os.hostname() || 'Windows PC') + ' 音术 Super DJ Mix'; changed = true; }
    if (!cfg.mode) { cfg.mode = 'cloud'; changed = true; }
    if (changed) fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  }
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return cfg;
}

function prepareDataDir(dataDir) {
  const marker = path.join(dataDir, '.seeded-v1');
  const seedDir = path.join(ROOT, 'seed-data');
  if (!fs.existsSync(marker)) {
    log('seeding data from ' + seedDir + ' -> ' + dataDir);
    copyDirIfMissing(seedDir, dataDir);
    // 不携带开发用登录态
    try { fs.unlinkSync(path.join(dataDir, 'cloud-session.json')); } catch (e) {}
    try { fs.unlinkSync(path.join(dataDir, 'secrets.bin')); } catch (e) {}
    ensureCloudConfig(dataDir);
    try { fs.writeFileSync(marker, new Date().toISOString()); } catch (e) {}
  } else {
    ensureCloudConfig(dataDir);
  }
  // 确保关键子目录存在
  for (const sub of ['audio', 'projects', 'exports', 'tmp', 'subtitles', 'converts', 'medleys', 'separated', 'hls', 'screen-photos', 'logo-videos', 'recognition-cache', 'references', 'performance']) {
    try { fs.mkdirSync(path.join(dataDir, sub), { recursive: true }); } catch (e) {}
  }
}

async function startLocalServer() {
  log('local server module loading');
  const serverModule = require(path.join(ROOT, 'src', 'server.js'));
  if (typeof serverModule.start !== 'function') {
    throw new Error('src/server.js 未导出 start()');
  }
  log('local server module loaded');
  httpServer = serverModule.start({ port: 0 });
  log('local server starting (port 0)');
  await new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      if (err) reject(err); else resolve();
    };
    if (httpServer.listening) return finish();
    httpServer.once('listening', () => finish());
    httpServer.once('error', (err) => finish(err));
    // server.js 自身会对 listen error 调用 process.exit(1)，这里兜底超时
    setTimeout(() => finish(new Error('本地服务启动超时')), 15000);
  });
  serverPort = httpServer.address().port;
  log('local server listening http://127.0.0.1:' + serverPort);
  return serverPort;
}

function detectPerfProfile() {
  const presets = {
    a: { tier: 'a', dprCap: 2, maxCanvasSide: 0, defaultMaterialQuality: 'original', preloadNextBgVideo: true, bgVideoPreload: 'auto' },
    b: { tier: 'b', dprCap: 1.5, maxCanvasSide: 2560, defaultMaterialQuality: '1080', preloadNextBgVideo: true, bgVideoPreload: 'auto' },
    c: { tier: 'c', dprCap: 1, maxCanvasSide: 1920, defaultMaterialQuality: '1080', preloadNextBgVideo: false, bgVideoPreload: 'metadata' }
  };
  const envTier = String(process.env.YINSHU_PERF_TIER || '').trim().toLowerCase();
  if (envTier && presets[envTier]) {
    return { ...presets[envTier], reason: 'env:YINSHU_PERF_TIER', platform: process.platform, arch: process.arch };
  }
  if (process.platform !== 'darwin') {
    return { ...presets.a, reason: 'non-darwin-default', platform: process.platform, arch: process.arch };
  }
  const cpuModel = String((os.cpus()[0] && os.cpus()[0].model) || '');
  if (process.arch === 'arm64' || /apple\s*m\d/i.test(cpuModel)) {
    return { ...presets.a, reason: 'apple-silicon', platform: process.platform, arch: process.arch, cpuModel };
  }
  const memGB = os.totalmem() / (1024 * 1024 * 1024);
  const genMatch = /i[3579][- ](\d{4,5})/i.exec(cpuModel);
  let cpuGen = 0;
  if (genMatch) {
    const digits = genMatch[1];
    // 10/11 代型号以 10xx / 11xx 开头（如 1065G7、10510U、1165G7），其余取首位代数（如 7360U=7）
    cpuGen = /^1[01]/.test(digits) ? Number(digits.slice(0, 2)) : (Number(digits[0]) || 0);
  }
  let tier = 'a';
  if (memGB <= 4.5 || (cpuGen > 0 && cpuGen <= 4)) tier = 'c';
  else if (memGB <= 8.5 || (cpuGen > 0 && cpuGen <= 7)) tier = 'b';
  else if (!cpuGen && memGB <= 16.5) tier = 'b';
  return {
    ...presets[tier],
    reason: `darwin-intel mem=${memGB.toFixed(1)}GB cpuGen=${cpuGen || 'unknown'}`,
    platform: process.platform,
    arch: process.arch,
    cpuModel
  };
}

const PERF_PROFILE = detectPerfProfile();
const PERF_ARGS = ['--yinshu-perf=' + encodeURIComponent(JSON.stringify(PERF_PROFILE))];

function createMainWindow(port) {
  log('creating main window for port ' + port + ' perf=' + JSON.stringify(PERF_PROFILE));
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: APP_NAME,
    icon: APP_ICON,
    backgroundColor: '#0c1525',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: true,
      additionalArguments: PERF_ARGS
    }
  });
  Menu.setApplicationMenu(null);

  const origin = `http://127.0.0.1:${port}`;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin + '/')) {
      let isStage = false;
      try { isStage = /^\/stage(?:\.html)?\/?$/.test(new URL(url).pathname); } catch {}
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 760,
          minWidth: 900,
          minHeight: 600,
          autoHideMenuBar: true,
          backgroundColor: '#0c1525',
          webPreferences: {
            preload: PRELOAD,
            contextIsolation: true,
            nodeIntegration: false,
            // 只有大屏窗口需要被遮挡时继续满速渲染；主窗口/普通弹窗交给 Chromium 后台节流以降低内存和 CPU
            backgroundThrottling: isStage ? false : true,
            additionalArguments: PERF_ARGS
          }
        }
      };
    }
    if (/^https?:\/\//i.test(url) && !url.startsWith('http://127.0.0.1:') && !url.startsWith('http://localhost:')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin + '/') && !url.startsWith('http://localhost:' + port + '/')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f12' || (input.control && input.shift && key === 'i')) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools();
    } else if (key === 'f5' || (input.control && key === 'r')) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
    }
  });

  let shown = false;
  const showWindow = (why) => {
    if (shown) return;
    shown = true;
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      log('show main window (' + why + ')');
      mainWindow.show();
    }
  };
  mainWindow.once('ready-to-show', () => showWindow('ready-to-show'));
  // 兜底：即使渲染进程首帧迟迟未就绪，也保证窗口可见，避免看起来像卡死
  const showFallbackTimer = setTimeout(() => showWindow('fallback-timeout'), 4000);
  mainWindow.on('closed', () => { clearTimeout(showFallbackTimer); });
  mainWindow.webContents.on('did-finish-load', () => log('window did-finish-load'));
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('window load failed: ' + code + ' ' + desc + ' ' + url);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log('render process gone: ' + JSON.stringify(details || {}));
  });
  mainWindow.on('unresponsive', () => log('main window unresponsive'));
  mainWindow.on('responsive', () => log('main window responsive'));
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(origin + '/live.html').then(() => log('loadURL resolved')).catch((err) => {
    log('loadURL error: ' + (err && err.stack || err));
  });
}

function openMacPrivacyPane(pane) {
  const target = `x-apple.systempreferences:com.apple.preference.security?${pane}`;
  shell.openExternal(target).catch((e) => log('open privacy pane failed: ' + (e && e.message || e)));
}

function promptAccessibilityOnce() {
  if (process.platform !== 'darwin' || SMOKE || UPDATE_SMOKE) return;
  setTimeout(async () => {
    try {
      const trusted = systemPreferences.isTrustedAccessibilityClient(false);
      const dataDir = process.env.LYRICLAB_DATA || '';
      const markerFile = dataDir ? path.join(dataDir, 'mac-permissions-prompted.json') : '';
      const marker = markerFile ? readJsonSafe(markerFile) : null;
      // 辅助功能未开启时每次启动都提示；已开启时每个新版本提示一次完全磁盘访问权限
      if (trusted && marker && marker.version === app.getVersion()) return;
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: '需要在 macOS 中开启两项权限',
        message: '为了读取 rekordbox 曲目并访问 U 盘/外接硬盘中的音频，请为“音术 Super DJ Mix”开启以下权限：',
        detail: '1. 辅助功能：读取 rekordbox 当前曲目、播放进度与推子\n2. 完全磁盘访问权限：读取 rekordbox 数据库以及 U 盘、外接硬盘和“音乐/下载”等受保护目录中的音频文件\n\n在「系统设置 → 隐私与安全性」中打开对应页面：\n• 辅助功能：先点「−」删除旧的“音术 Super DJ Mix”条目，再点「+」从“应用程序”重新添加并打开开关\n• 完全磁盘访问权限：点「+」添加“应用程序”中的音术 Super DJ Mix 并打开开关\n\n授权后请完全退出并重新打开本软件。',
        buttons: ['打开辅助功能', '打开完全磁盘访问权限', '稍后'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      });
      if (response === 0) {
        log('requesting accessibility permission prompt');
        try { systemPreferences.isTrustedAccessibilityClient(true); } catch (e) {}
        openMacPrivacyPane('Privacy_Accessibility');
      } else if (response === 1) {
        openMacPrivacyPane('Privacy_AllFiles');
      }
      if (markerFile) {
        try {
          fs.writeFileSync(markerFile, JSON.stringify({ version: app.getVersion(), promptedAt: new Date().toISOString(), trustedAtPrompt: trusted }, null, 2));
        } catch (e) {}
      }
    } catch (e) {
      log('mac permissions prompt failed: ' + (e && e.message || e));
    }
  }, 1500);
}

async function runSmoke(resultDir) {
  const origin = `http://127.0.0.1:${serverPort}`;
  const out = { ok: false, port: serverPort, root: ROOT, dataDir: process.env.LYRICLAB_DATA, checkedAt: new Date().toISOString() };
  try {
    const stRes = await fetch(origin + '/api/status');
    out.statusCode = stRes.status;
    const stText = await stRes.text();
    let st = null;
    try { st = JSON.parse(stText); } catch (e) {}
    out.statusOk = !!(stRes.ok && st);
    out.ffmpeg = (st && st.ffmpeg && st.ffmpeg.ffmpeg) || null;
    out.ffprobe = (st && st.ffmpeg && st.ffmpeg.ffprobe) || null;
    out.ffmpegSource = (st && st.ffmpeg && st.ffmpeg.ffmpegSource) || null;
    out.ffmpegOk = !!(out.ffmpeg && out.ffprobe);
    const liveRes = await fetch(origin + '/live.html');
    out.liveStatus = liveRes.status;
    const liveText = await liveRes.text();
    out.liveOk = liveRes.ok && liveText.includes('音术 Super DJ Mix');
    const inviteRes = await fetch(origin + '/api/invite/public');
    out.inviteStatus = inviteRes.status;
    out.inviteOk = inviteRes.ok;
    const cfgFile = path.join(process.env.LYRICLAB_DATA, 'cloud-config.json');
    const cfg = readJsonSafe(cfgFile);
    out.cloudConfigOk = !!(cfg && cfg.baseUrl && cfg.aid && cfg.deviceUuid);
    out.seedOk = fs.existsSync(path.join(process.env.LYRICLAB_DATA, 'config.json'));
    out.ok = !!(out.statusOk && out.ffmpegOk && out.liveOk && out.inviteOk && out.cloudConfigOk && out.seedOk);
  } catch (e) {
    out.error = (e && e.stack) || String(e);
  }
  try { fs.writeFileSync(path.join(resultDir, 'smoke-result.json'), JSON.stringify(out, null, 2)); } catch (e) {}
  log('smoke ' + (out.ok ? 'OK' : 'FAILED') + ' ' + JSON.stringify(out));
  return out.ok ? 0 : 1;
}

let registeredShortcutKeys = [];
const DEFAULT_SHORTCUTS = [
  { accelerator: 'Alt+B', payload: { action: 'toggle_blackout' } },
  { accelerator: 'Alt+1', payload: { action: 'deck_lock', index: 0 } },
  { accelerator: 'Alt+2', payload: { action: 'deck_lock', index: 1 } },
  { accelerator: 'Alt+3', payload: { action: 'deck_lock', index: 2 } },
  { accelerator: 'Alt+4', payload: { action: 'deck_lock', index: 3 } },
  { accelerator: 'Alt+0', payload: { action: 'deck_auto' } },
  { accelerator: 'Alt+,', payload: { action: 'offset_adjust', deltaMs: -100 } },
  { accelerator: 'Alt+.', payload: { action: 'offset_adjust', deltaMs: 100 } },
  { accelerator: 'Alt+/', payload: { action: 'offset_reset' } },
  { accelerator: 'Alt+H', payload: { action: 'toggle_health' } },
  { accelerator: 'Alt+L', payload: { action: 'open_lyrics_review' } },
  { accelerator: 'Alt+C', payload: { action: 'open_control' } }
];

function applyGlobalShortcuts(list) {
  try {
    if (SMOKE) return { ok: true, registered: [], failed: [] };
    for (const accel of registeredShortcutKeys) { try { globalShortcut.unregister(accel); } catch (e) {} }
    registeredShortcutKeys = [];
    const items = Array.isArray(list) && list.length ? list : DEFAULT_SHORTCUTS;
    const registered = [];
    const failed = [];
    for (const item of items) {
      if (!item || !item.accelerator) continue;
      const payload = item.payload && typeof item.payload === 'object' ? item.payload : {};
      const accel = String(item.accelerator);
      const ok = globalShortcut.register(accel, () => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.webContents.send('yinshu:shortcut', payload);
          }
        } catch (e) { log('shortcut dispatch failed: ' + (e && e.message || e)); }
      });
      if (ok) registered.push(accel);
      else { failed.push(accel); log('global shortcut unavailable: ' + accel); }
    }
    registeredShortcutKeys = registered.slice();
    log('global shortcuts registered: ' + registered.length + '/' + items.length + (failed.length ? ' failed=' + failed.join(',') : ''));
    return { ok: true, registered, failed };
  } catch (e) {
    log('global shortcuts setup failed: ' + (e && e.message || e));
    return { ok: false, error: (e && e.message) || String(e), registered: [], failed: [] };
  }
}

function registerGlobalShortcuts() {
  return applyGlobalShortcuts(DEFAULT_SHORTCUTS);
}

function shutdownAndExit(code) {
  try {
    if (httpServer) httpServer.close();
  } catch (e) {}
  setTimeout(() => app.exit(code), 80);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setName(APP_NAME);
  const paths = setupPaths();
  log('app boot root=' + ROOT + ' data=' + paths.dataDir + ' smoke=' + SMOKE);

  process.on('uncaughtException', (err) => {
    log('uncaughtException: ' + (err && err.stack || err));
  });
  process.on('unhandledRejection', (err) => {
    log('unhandledRejection: ' + (err && err.stack || err));
  });

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      // 仅对本机页面开放摄像头/麦克风（祝福相册录制）、剪贴板与全屏权限
      try {
        const isAllowedOrigin = (u) => {
          try {
            const parsed = new URL(u);
            return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
          } catch (e) { return false; }
        };
        const allowedPermissions = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'mediaKeySystem']);
        session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
          const u = (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()) || '';
          callback(allowedPermissions.has(permission) && isAllowedOrigin(u));
        });
        session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
          return allowedPermissions.has(permission) && isAllowedOrigin(requestingOrigin || (wc && wc.getURL && wc.getURL()) || '');
        });
      } catch (e) { log('permission handler setup failed: ' + (e && e.message || e)); }
      registerNativePicker();
      ipcMain.handle('yinshu:shortcuts:apply', (_event, list) => applyGlobalShortcuts(list));
      prepareDataDir(paths.dataDir);
      updater = createUpdater({
        app,
        ipcMain,
        getWindow: () => mainWindow,
        log,
        dataDir: paths.dataDir,
      });
      if (UPDATE_SMOKE) {
        const r = await updater.check(true);
        let downloadOk = false;
        let downloadError = '';
        try {
          const st = r && r.state;
          if (st && st.hasUpdate && st.latest && st.latest.downloadUrl) {
            const fr = await fetch(st.latest.downloadUrl, {
              method: 'GET',
              headers: { Range: 'bytes=0-0', 'Accept': '*/*' },
              signal: AbortSignal.timeout(15000),
            });
            downloadOk = fr.status === 200 || fr.status === 206;
            if (!downloadOk) downloadError = 'downloadUrl HTTP ' + fr.status;
            try { if (fr.body && fr.body.cancel) await fr.body.cancel(); } catch (e) {}
          } else if (st && st.hasUpdate) {
            downloadError = '该版本未配置下载地址';
          }
        } catch (e) { downloadError = String(e && e.message || e); }
        const out = { ok: !!(r && r.ok), state: r && r.state, feedOk: downloadOk, downloadOk, feedError: downloadError, downloadError, checkedAt: new Date().toISOString() };
        log('update-smoke ' + JSON.stringify(out));
        try { process.stdout.write(JSON.stringify(out) + '\n'); } catch (e) {}
        shutdownAndExit(r && r.ok ? 0 : 2);
        return;
      }
      await startLocalServer();
      if (SMOKE) {
        const code = await runSmoke(paths.baseDir);
        shutdownAndExit(code);
        return;
      }
      createMainWindow(serverPort);
      registerGlobalShortcuts();
      // 窗口创建后再延迟触发辅助功能授权引导，避免系统弹窗阻塞首屏显示
      promptAccessibilityOnce();
      updater.startAutoCheck();
    } catch (err) {
      log('startup failed: ' + (err && err.stack || err));
      if (SMOKE) {
        try {
          fs.writeFileSync(path.join(paths.baseDir, 'smoke-result.json'), JSON.stringify({ ok: false, error: String(err && err.stack || err) }, null, 2));
        } catch (e) {}
        shutdownAndExit(1);
      } else {
        dialog.showErrorBox('音术 Super DJ Mix 启动失败', String((err && err.message) || err) + '\n\n日志：' + logFile);
        app.quit();
      }
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverPort && !SMOKE) createMainWindow(serverPort);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch (e) {}
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    if (updater && updater.isInstalling()) {
      quitting = true;
      try { if (httpServer) httpServer.close(); } catch (e) {}
      return;
    }
    quitting = true;
    if (httpServer) {
      try {
        event.preventDefault();
        httpServer.close(() => app.quit());
        setTimeout(() => app.exit(0), 800);
        return;
      } catch (e) {}
    }
  });
}