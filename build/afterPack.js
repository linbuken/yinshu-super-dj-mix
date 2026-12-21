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

function prunePythonRuntime(runtimeDir) {
  if (!fs.existsSync(runtimeDir)) return;
  // Windows 的 .lib 仅用于编译链接，运行时只需要 .dll；头文件与 Python 开发库同理
  const torchLib = path.join(runtimeDir, 'Lib', 'site-packages', 'torch', 'lib');
  for (const name of (() => { try { return fs.readdirSync(torchLib); } catch (e) { return []; } })()) {
    if (name.toLowerCase().endsWith('.lib')) rm(path.join(torchLib, name));
  }
  for (const rel of [
    ['Lib', 'site-packages', 'torch', 'include'],
    ['Lib', 'site-packages', 'torch', 'share'],
    ['include'],
    ['libs'],
    ['Scripts']
  ]) rm(path.join(runtimeDir, ...rel));
  // 清理 __pycache__ / .pyc，减少冗余体积
  const stack = [runtimeDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '__pycache__') rm(full);
        else stack.push(full);
      } else if (ent.name.endsWith('.pyc')) rm(full);
    }
  }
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
    prunePythonRuntime(path.join(appDir, 'runtime', 'demucs'));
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