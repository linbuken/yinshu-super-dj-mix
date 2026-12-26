'use strict';
/**
 * 静态资源路由回归：
 * stage.html / live.html 里引用的每一个本地脚本都必须由 src/server.js 正常返回 200，
 * 防止新增的 stage-track-match.js / live-playhead.js / stage-control-priority.js / perf-guard.js
 * 只写进 HTML、却因服务端静态白名单漏配而 404，导致大屏收不到暂停/播放状态。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-stage-static-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(homeDir, { recursive: true });

let child = null;
let timeout = null;
let checked = false;

function finish(code) {
  clearTimeout(timeout);
  try { child && child.kill(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
  process.exitCode = code;
}

function localScriptSrcs(html) {
  return [...String(html).matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)]
    .map(m => m[1])
    .filter(s => s.startsWith('/'));
}

function localStyleHrefs(html) {
  return [...String(html).matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/gi)]
    .map(m => m[1])
    .filter(s => s.startsWith('/'));
}

async function checkStyles(base, page) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', page.replace(/^\//, '')), 'utf8');
  const hrefs = localStyleHrefs(html);
  for (const href of hrefs) {
    const res = await fetch(base + href, { cache: 'no-store' });
    assert.equal(res.status, 200, `${page} -> ${href} stylesheet should be 200, got ${res.status}`);
    const ct = String(res.headers.get('content-type') || '');
    assert.match(ct, /text\/css/i, `${page} -> ${href} should be served as CSS, got ${ct}`);
  }
  return hrefs;
}

async function checkPage(base, page) {
  // 页面本身未登录会 302 到登录页，这里直接读磁盘 HTML 提取脚本清单，再验证服务端对每个脚本的响应
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', page.replace(/^\//, '')), 'utf8');
  const srcs = localScriptSrcs(html);
  assert.ok(srcs.length > 0, page + ' should reference local scripts');
  for (const src of srcs) {
    const res = await fetch(base + src, { cache: 'no-store' });
    assert.equal(res.status, 200, `${page} -> ${src} should be 200, got ${res.status}`);
    const ct = String(res.headers.get('content-type') || '');
    assert.match(ct, /javascript/i, `${page} -> ${src} should be served as JavaScript, got ${ct}`);
    const body = await res.text();
    assert.ok(body.trim().length > 20, `${page} -> ${src} should return script content`);
    assert.equal(/^\s*<!doctype html/i.test(body), false, `${page} -> ${src} must not fall back to login HTML`);
  }
  return srcs;
}

child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'local', USERPROFILE: homeDir, HOME: homeDir },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let logs = '';
timeout = setTimeout(() => { console.error('stage-static-routes timeout'); finish(1); }, 15000);

child.stdout.on('data', async x => {
  if (checked) return;
  logs += x;
  const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
  if (!m) return;
  checked = true;
  const base = 'http://127.0.0.1:' + m[1];
  child.stdout.resume(); child.stderr.resume();
  try {
    const stageSrcs = await checkPage(base, '/stage.html');
    const liveSrcs = await checkPage(base, '/live.html');
    await checkStyles(base, '/stage.html');
    await checkStyles(base, '/live.html');
    const all = new Set(stageSrcs.concat(liveSrcs));
    for (const must of [
      '/stage-track-match.js',
      '/stage-control-priority.js',
      '/live-playhead.js',
      '/perf-guard.js'
    ]) {
      assert.ok([...all].some(s => s.split('?')[0] === must), `${must} must be referenced by page: ${JSON.stringify([...all])}`);
    }
    console.log('stage-static-routes OK');
    finish(0);
  } catch (e) {
    console.error(e);
    finish(1);
  }
});
child.on('exit', code => {
  if (!checked) { console.error('server exited early:', code, logs); finish(1); }
});