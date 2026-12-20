'use strict';
/**
 * 本地接口守卫
 *
 * 目标：只允许「本页面自己」调用 /api/*，挡住任意网页借浏览器打本地端口（CSRF）。
 *
 * 三层：
 *   1. Sec-Fetch-Site 必须是 same-origin / none（浏览器自动带，网页伪造不了）
 *   2. 有 Origin 时必须等于 http://127.0.0.1:<port> 或 http://localhost:<port>
 *   3. 浏览器请求必须带本次进程的随机 Token（HttpOnly Cookie 或 X-LyricLab-Token）
 *
 * 无 Origin / Sec-Fetch-* 的请求视为本机命令行工具（curl、测试脚本），放行；
 * 浏览器发起的跨站请求一定会带这些头，因此不会被误放行。
 */
const crypto = require('node:crypto');

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function cookie(token, maxAgeSec = 7 * 24 * 3600) {
  return `lyriclab_token=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

function guestCookie(token, maxAgeSec = 12 * 3600) {
  return `lyriclab_guest=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function allowedOrigins(port, extra = []) {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...extra];
}

function check({ headers = {}, port, token, extraOrigins = [] }) {
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') {
    return { ok: false, status: 403, code: 'cross-site', error: '拒绝跨站请求' };
  }

  const origin = headers.origin;
  if (origin && !allowedOrigins(port, extraOrigins).includes(origin)) {
    return { ok: false, status: 403, code: 'origin', error: '请求来源不被允许' };
  }

  const browserish = !!origin || !!site;
  if (!browserish) return { ok: true };

  const fromCookie = parseCookies(headers.cookie).lyriclab_token;
  const fromHeader = headers['x-lyriclab-token'];
  if (token && (fromCookie === token || fromHeader === token)) return { ok: true };

  return { ok: false, status: 401, code: 'token', error: '本地会话已失效，请刷新页面' };
}

/** 手机祝福页专用：只认 guest cookie/token，不给主应用会话权限 */
function checkGuest({ headers = {}, port, token, extraOrigins = [] }) {
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') {
    return { ok: false, status: 403, code: 'cross-site', error: '拒绝跨站请求' };
  }
  const origin = headers.origin;
  if (origin && !allowedOrigins(port, extraOrigins).includes(origin)) {
    return { ok: false, status: 403, code: 'origin', error: '请求来源不被允许' };
  }
  const browserish = !!origin || !!site;
  if (!browserish) return { ok: true };
  const fromCookie = parseCookies(headers.cookie).lyriclab_guest;
  const fromHeader = headers['x-lyriclab-guest'];
  if (token && (fromCookie === token || fromHeader === token)) return { ok: true };
  return { ok: false, status: 401, code: 'guest', error: '祝福页链接已失效，请重新扫码' };
}

module.exports = { newToken, parseCookies, cookie, guestCookie, allowedOrigins, check, checkGuest };