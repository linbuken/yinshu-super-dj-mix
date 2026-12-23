'use strict';
/**
 * 礼物 / 点歌定价回归：
 *   - 默认点歌价格为 1 元，低于 1 元被拒绝
 *   - 单礼物价格低于 1 元被拒绝
 *   - 保存定价不能篡改平台分成比例
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-interaction-pricing-'));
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

child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'local', USERPROFILE: homeDir, HOME: homeDir },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let logs = '';
timeout = setTimeout(() => { console.error('interaction-pricing timeout', logs); finish(1); }, 30000);

child.stderr.on('data', x => { logs += x; });
child.stdout.on('data', async x => {
  if (checked) return;
  logs += x;
  const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
  if (!m) return;
  checked = true;
  const base = 'http://127.0.0.1:' + m[1];
  child.stdout.resume(); child.stderr.resume();
  try {
    const first = await (await fetch(base + '/api/interaction/pricing')).json();
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.ok(first.pricing.songPrice >= 1, '点歌默认价不得低于 1 元');
    assert.equal(first.pricing.giftRevenueShare, 30);
    assert.equal(first.pricing.songRevenueShare, 30);

    const post = (payload) => fetch(base + '/api/interaction/pricing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });

    const lowSong = await post({ songPrice: 0.5 });
    assert.equal(lowSong.status, 400, '点歌价低于 1 元应被拒绝');
    assert.match((await lowSong.json()).error, /不得低于 1 元/);

    const lowGift = await post({ songPrice: 2, giftPrices: { g1: 0.01 } });
    assert.equal(lowGift.status, 400, '礼物价低于 1 元应被拒绝');
    assert.match((await lowGift.json()).error, /不得低于 1 元/);

    const ok = await post({
      songPrice: 5, giftPrices: { g1: 1, g2: 8.5 },
      giftRevenueShare: 99, songRevenueShare: 99, revenueShare: 99
    });
    assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
    const saved = await ok.json();
    assert.equal(saved.pricing.songPrice, 5);
    assert.deepEqual(saved.pricing.giftPrices, { g1: 1, g2: 8.5 });
    assert.equal(saved.pricing.giftRevenueShare, 30, '分成比例只能由后台配置下发');
    assert.equal(saved.pricing.songRevenueShare, 30);

    const reread = await (await fetch(base + '/api/interaction/pricing')).json();
    assert.equal(reread.pricing.songPrice, 5);
    assert.deepEqual(reread.pricing.giftPrices, { g1: 1, g2: 8.5 });

    console.log('interaction-pricing tests passed');
    finish(0);
  } catch (e) {
    console.error(e && e.stack || e, logs);
    finish(1);
  }
});
child.on('exit', code => { if (!checked) { console.error('server exited', code, logs); finish(1); } });