'use strict';
/**
 * electron-builder afterPack 钩子：
 * 打包时只保留目标系统/架构需要的二进制与原生模块，避免安装包膨胀。
 *  Windows：保留 bin/ffmpeg.exe、bin/ffprobe.exe、runtime/demucs 与 canvas-win32-x64-msvc
 *  macOS：保留 bin/mac-<arch>/ffmpeg、ffprobe、runtime/demucs-mac-<arch>（并补可执行权限）与 canvas-darwin-<arch>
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

function removeCaches(rootDir) {
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '__pycache__') rm(full);
        else stack.push(full);
      } else if (ent.name.endsWith('.pyc') || ent.name.endsWith('.pyo')) {
        rm(full);
      }
    }
  }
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
  removeCaches(runtimeDir);
}

function pruneMacPythonRuntime(runtimeDir) {
  if (!fs.existsSync(runtimeDir)) return;
  // macOS 独立 Python（python-build-standalone）布局：lib/pythonX.Y/site-packages
  const libDir = path.join(runtimeDir, 'lib');
  for (const d of listDirs(libDir)) {
    if (!d.startsWith('python')) continue;
    const pyLib = path.join(libDir, d);
    for (const rel of [
      ['site-packages', 'torch', 'include'],
      ['site-packages', 'torch', 'share'],
      ['site-packages', 'torch', 'test'],
      ['site-packages', 'numpy', 'tests'],
      ['test'],
      ['idlelib'],
      ['tkinter'],
      ['turtledemo'],
      ['ensurepip'],
      ['lib2to3'],
      ['include'],
      ['share']
    ]) rm(path.join(pyLib, ...rel));
  }
  // 静态库与调试符号不参与运行
  const siteDir = (() => {
    for (const d of listDirs(libDir)) {
      if (d.startsWith('python')) return path.join(libDir, d, 'site-packages');
    }
    return '';
  })();
  if (siteDir) {
    const torchLib = path.join(siteDir, 'torch', 'lib');
    for (const name of (() => { try { return fs.readdirSync(torchLib); } catch (e) { return []; } })()) {
      const lower = name.toLowerCase();
      if (lower.endsWith('.a') || lower.endsWith('.dSYM')) rm(path.join(torchLib, name));
    }
  }
  // bin 下可能没有 python3 链接，打包前补齐并确保可执行
  const binDir = path.join(runtimeDir, 'bin');
  try {
    if (!fs.existsSync(path.join(binDir, 'python3'))) {
      const cand = fs.readdirSync(binDir).find(n => /^python3\.\d+$/.test(n));
      if (cand) fs.symlinkSync(cand, path.join(binDir, 'python3'));
    }
  } catch (e) {}
  for (const name of (() => { try { return fs.readdirSync(binDir); } catch (e) { return []; } })()) {
    try {
      const full = path.join(binDir, name);
      if (fs.statSync(full).isFile()) fs.chmodSync(full, 0o755);
    } catch (e) {}
  }
  removeCaches(runtimeDir);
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
  const runtimeDir = path.join(appDir, 'runtime');

  if (platform === 'win32') {
    for (const d of ['mac-arm64', 'mac-x64', 'win']) rm(path.join(binDir, d));
    for (const d of listDirs(napiDir)) {
      if (d.startsWith('canvas-darwin-') || d.startsWith('canvas-linux-') || d.startsWith('canvas-android-')) {
        rm(path.join(napiDir, d));
      }
    }
    for (const d of listDirs(runtimeDir)) {
      if (d.startsWith('demucs-mac-') || d.startsWith('demucs-linux-')) rm(path.join(runtimeDir, d));
    }
    prunePythonRuntime(path.join(runtimeDir, 'demucs'));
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
    // 只保留当前架构的 macOS AI 分轨运行时，Windows 运行时与其他架构不进包
    for (const d of listDirs(runtimeDir)) {
      if (d === 'demucs') rm(path.join(runtimeDir, d));
      else if (d.startsWith('demucs-mac-') && d !== `demucs-mac-${arch}`) rm(path.join(runtimeDir, d));
      else if (d.startsWith('demucs-linux-')) rm(path.join(runtimeDir, d));
    }
    pruneMacPythonRuntime(path.join(runtimeDir, `demucs-mac-${arch}`));
    // 防止历史测试在模型目录下生成重复的 hub/hub 副本
    rm(path.join(appDir, 'assets', 'models', 'demucs', 'hub', 'hub'));
  }
}

module.exports = afterPack;
module.exports.default = afterPack;