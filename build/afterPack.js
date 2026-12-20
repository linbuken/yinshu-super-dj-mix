'use strict';
/**
 * electron-builder afterPack 钩子：
 * 打包时只保留目标系统/架构需要的二进制与原生模块，避免安装包膨胀。
 *  Windows：保留 bin/ffmpeg.exe、bin/ffprobe.exe 与 canvas-win32-x64-msvc
 *  macOS：保留 bin/mac-<arch>/ffmpeg、ffprobe（并补可执行权限）与 canvas-darwin-<arch>
 */
const fs = require('node:fs');
const path = require('node:path');

function rm(target) {
  try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) {}
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  } catch (e) { return []; }
}

async function afterPack(context) {
  const platform = context.electronPlatformName;
  const archNum = Number(context.arch);
  // electron-builder Arch: 0=ia32, 1=x64, 2=armv7l, 3=arm64, 4=universal
  const arch = archNum === 3 ? 'arm64' : (archNum === 1 ? 'x64' : (process.arch === 'arm64' ? 'arm64' : 'x64'));
  const appDir = platform === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app')
    : path.join(context.appOutDir, 'resources', 'app');
  if (!fs.existsSync(appDir)) return;

  const binDir = path.join(appDir, 'bin');
  const napiDir = path.join(appDir, 'node_modules', '@napi-rs');

  if (platform === 'win32') {
    for (const d of ['mac-arm64', 'mac-x64', 'win']) rm(path.join(binDir, d));
    for (const d of listDirs(napiDir)) {
      if (d.startsWith('canvas-darwin-') || d.startsWith('canvas-linux-') || d.startsWith('canvas-android-')) {
        rm(path.join(napiDir, d));
      }
    }
    return;
  }

  if (platform === 'darwin') {
    // Windows 专属文件不进入 macOS 包
    for (const f of ['ffmpeg.exe', 'ffprobe.exe']) rm(path.join(binDir, f));
    for (const d of listDirs(binDir)) {
      if (d.startsWith('mac-') && d !== `mac-${arch}`) rm(path.join(binDir, d));
      if (d === 'win') rm(path.join(binDir, d));
    }
    const keepBin = path.join(binDir, `mac-${arch}`);
    for (const exe of ['ffmpeg', 'ffprobe', 'rekordbox-probe']) {
      const file = path.join(keepBin, exe);
      if (fs.existsSync(file)) {
        try { fs.chmodSync(file, 0o755); } catch (e) {}
      }
    }
    for (const d of listDirs(napiDir)) {
      if (d.startsWith('canvas-') && d !== `canvas-darwin-${arch}`) {
        rm(path.join(napiDir, d));
      }
    }
  }
}

module.exports = afterPack;
module.exports.default = afterPack;