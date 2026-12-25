'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeCloud, normalizeBaseUrl } = require('../src/cloud');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-cloud-'));
  let calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    const pathname = new URL(url).pathname;
    if (pathname === '/api/common/Login/pwdLogin') {
      return { ok: true, status: 200, json: async () => ({ code: 200, msg: 'ok', data: { token: 'tk-1', userinfo: { id: 353, aid: 2, nickname: '测试用户', phone: '13900000001' } } }) };
    }
    if (pathname === '/api/yinshu/account/index') {
      if (opts.headers.Authorization !== 'Bearer tk-1') return { ok: false, status: 401, json: async () => ({ code: 401, msg: '登录已失效', data: [] }) };
      return { ok: true, status: 200, json: async () => ({ code: 200, msg: 'success', data: {
        userinfo: { id: 353, mid: 353, aid: 2, nickname: '测试用户', avatar: '', avatar_char: '测', phone: '139****0001', levelid: 0, score: 0 },
        account: { loggedIn: true, mock: false, cloud: true, id: '353', nickname: '测试用户', credits: 90, frozen: 10, totalRecharged: 100, totalSpent: 10, recognizeCount: 1, costPerMinute: 1, ledger: [{ id: 1, type: 'recharge', amount: 100, balance: 100, note: '充值', at: 1000 }], packages: [{ id: 'p500', credits: 500, price: 50, label: '500 积分' }] },
        config: { credit_per_minute: 1, asr_model: 'mock' }
      } }) };
    }
    if (pathname === '/api/yinshu/config/index') {
      return { ok: true, status: 200, json: async () => ({ code: 200, msg: 'success', data: { config: { credit_per_minute: 1, interaction_enabled: 1 }, server_time: 123 } }) };
    }
    if (pathname === '/api/error') {
      return { ok: true, status: 200, json: async () => ({ code: 402, msg: '积分不足', data: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({ code: 404, msg: 'not found', data: [] }) };
  };
  const cloud = makeCloud(dir, { fetch: fakeFetch });
  assert.strictEqual(normalizeBaseUrl('https://admin.superdjmix.com/api/'), 'https://admin.superdjmix.com');

  // 未配置时使用默认云端地址与租户
  assert.strictEqual(cloud.readConfig().mode, 'cloud');
  assert.strictEqual(cloud.readConfig().baseUrl, 'https://admin.superdjmix.com');
  assert.strictEqual(cloud.readConfig().aid, 48);
  let st = await cloud.getStatus(true);
  assert.strictEqual(st.configured, true);
  assert.strictEqual(st.connected, true);

  // 旧配置为空地址/0 租户时回落默认值
  fs.writeFileSync(cloud.CONFIG_FILE, JSON.stringify({ mode: 'cloud', baseUrl: '', aid: 0 }));
  assert.strictEqual(cloud.readConfig().baseUrl, 'https://admin.superdjmix.com');
  assert.strictEqual(cloud.readConfig().aid, 48);

  // 写入配置
  const cfg = cloud.writeConfig({ baseUrl: 'http://127.0.0.1:8099', aid: 2 });
  assert.strictEqual(cfg.baseUrl, 'http://127.0.0.1:8099');
  assert.strictEqual(cfg.aid, 2);
  assert.ok(cfg.deviceUuid);

  // 探活
  st = await cloud.getStatus(true);
  assert.strictEqual(st.configured, true);
  assert.strictEqual(st.connected, true);
  assert.strictEqual(st.loggedIn, false);

  // 登录 + 账号拉取
  const login = await cloud.login('ys_test_user', 'test123456');
  assert.strictEqual(login.account.credits, 90);
  assert.strictEqual(login.account.phone, '139****0001');
  assert.strictEqual(login.account.mock, false);
  assert.strictEqual(login.session.mid, 353);
  const loginCall = calls.find(c => c.url.includes('Login/pwdLogin'));
  assert.strictEqual(loginCall.body.aid, 2);
  assert.ok(loginCall.url.includes('aid=2'));
  assert.ok(!loginCall.headers.Authorization);
  const accCall = calls.find(c => c.url.includes('yinshu/account/index'));
  assert.strictEqual(accCall.headers.Authorization, 'Bearer tk-1');
  assert.ok(!accCall.url.includes('aid='));

  st = cloud.status();
  assert.strictEqual(st.loggedIn, true);
  assert.strictEqual(st.account.credits, 90);
  assert.ok(!JSON.stringify(st).includes('tk-1'), '状态里不能泄露云端 token');

  // 云端业务错误（402）透传
  await assert.rejects(() => cloud.request('POST', 'error', { body: {} }), (e) => e.code === 402 && /积分不足/.test(e.message));

  // 401 自动清理会话
  fs.writeFileSync(cloud.SESSION_FILE, JSON.stringify({ token: 'bad', mid: 353, aid: 2 }));
  await assert.rejects(() => cloud.fetchAccount(), (e) => e.code === 401);
  assert.strictEqual(cloud.readSession(), null);

  // 退出
  cloud.clearSession();
  assert.strictEqual(cloud.status().loggedIn, false);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('cloud client OK');
}
main().catch(e => { console.error(e); process.exit(1); });