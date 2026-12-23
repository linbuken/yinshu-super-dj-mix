'use strict';
/**
 * 统一描述 Serato 连接阶段，供 /api/live、/api/serato 与首页状态展示使用。
 * 纯函数：便于单元测试；不直接依赖服务端全局状态。
 */
function describeSeratoConnection(s, rem, opts = {}) {
  const now = Number(opts.now) || Date.now();
  const autoDisabled = !!opts.autoDisabled;
  const procRunning = !!((s && s.running) || (rem && rem.connected));
  const remoteRunning = !!(rem && (rem.running || rem.listening));
  if (rem && rem.connected) {
    return { phase: 'connected', light: 'green', text: '已连接 Serato', reason: '', canReconnect: false };
  }
  if (autoDisabled) {
    return { phase: 'stopped', light: 'red', text: '已停止 Serato 跟随', reason: '已手动停止，点击“连接”可重新启动', canReconnect: true };
  }
  if (!procRunning) {
    return {
      phase: 'idle', light: 'red', text: '未连接 Serato',
      reason: remoteRunning ? '请先打开 Serato DJ Pro 并进入 Performance 模式' : '请先打开 Serato DJ Pro',
      canReconnect: remoteRunning
    };
  }
  if (!remoteRunning) {
    return { phase: 'connecting', light: 'yellow', text: '正在连接 Serato…', reason: '正在启动本机连接与广播，请稍候', canReconnect: true };
  }
  if (rem && rem.error) {
    return { phase: 'failed', light: 'red', text: 'Serato 连接异常', reason: String(rem.error), canReconnect: true };
  }
  if (rem && rem.lastSessionClosedAt && rem.lastConnectedAt
    && rem.lastSessionClosedAt >= rem.lastConnectedAt && now - rem.lastSessionClosedAt < 15000) {
    return { phase: 'reconnecting', light: 'yellow', text: '连接中断，正在等待重连', reason: 'Serato 会话已断开；如未自动恢复，请点击“重连”', canReconnect: true };
  }
  return {
    phase: 'waiting-activate', light: 'yellow', text: '等待 Serato 激活',
    reason: '新版 Serato 一般会在 1–2 秒内自动连接；如仍未连接，请到 Serato：设置 → 扩展包 → External Control，找到 YINSHU 并点击“激活”',
    canReconnect: true
  };
}

module.exports = { describeSeratoConnection };