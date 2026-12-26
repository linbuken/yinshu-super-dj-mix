'use strict';

/**
 * macOS 子进程降优先级：
 * - 探针 / ffmpeg / ffprobe / 音频分析 / ASR 等短任务子进程统一降低调度优先级（nice 10），
 *   让主进程与 Electron 渲染/解码优先拿到 CPU，减少老 Intel Mac 上的界面卡顿。
 * - 仅在 macOS 生效；Windows / Linux 保持 Node 默认行为，避免改变现有探针与编码稳定性。
 * - 需在 src/server.js 其它模块 require 之前加载，确保模块解构到的 spawn/execFile 已被包装。
 */
const childProcess = require('node:child_process');
const os = require('node:os');

const ENABLED = process.platform === 'darwin' && process.env.YINSHU_NO_CHILD_PRIORITY !== '1';
const NICE_LEVEL = 10;

if (ENABLED) {
  const lowerChildPriority = (child) => {
    if (!child || !child.pid) return child;
    try { os.setPriority(child.pid, NICE_LEVEL); } catch (e) {}
    return child;
  };
  for (const name of ['spawn', 'execFile', 'exec']) {
    const original = childProcess[name];
    if (typeof original !== 'function' || original.__yinshuPriorityWrapped) continue;
    const wrapped = function (...args) {
      return lowerChildPriority(original.apply(this, args));
    };
    wrapped.__yinshuPriorityWrapped = true;
    childProcess[name] = wrapped;
  }
}

module.exports = { enabled: ENABLED, nice: NICE_LEVEL };