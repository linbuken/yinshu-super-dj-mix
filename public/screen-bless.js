'use strict';
(() => {
  const $ = id => document.getElementById(id);
  async function api(path, opts) {
    const res = await fetch(path, opts);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  let black = false;
  function renderBlack() {
    $('sbBlackState').textContent = black ? '黑场中' : '画面正常';
    $('sbBlackState').classList.toggle('on', !black);
    $('sbBlackout').textContent = black ? '恢复画面' : '黑场';
    $('sbBlackout').classList.toggle('danger', !black);
  }
  async function loadScreen() {
    try {
      const r = await api('/api/screen');
      const s = r.screen || {};
      if (s.welcome) {
        $('sbWelcomeState').textContent = s.welcome.show ? '欢迎词展示中' : '欢迎词未展示';
        $('sbWelcomeState').classList.toggle('on', !!s.welcome.show);
        if (s.welcome.text) $('sbWelcomeInput').value = s.welcome.text;
      }
      if (typeof s.blackout === 'boolean') { black = s.blackout; renderBlack(); }
      $('sbConn').textContent = '大屏状态已同步';
      $('sbConn').classList.add('on');
    } catch {
      $('sbConn').textContent = '大屏服务待核';
    }
  }
  async function postScreen(patch) {
    try {
      const r = await api('/api/screen', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
      });
      const bc = new BroadcastChannel('lyriclab-stage');
      const w = r.screen && r.screen.welcome;
      if (patch.welcome && w) bc.postMessage({ type: 'welcome', show: !!w.show, text: w.text || '', settings: w.settings || null, startedAt: w.startedAt || 0, repeat: !!w.repeat });
      if (typeof patch.blackout === 'boolean') bc.postMessage({ type: 'control', blackout: patch.blackout });
      bc.close();
      return r.screen;
    } catch (e) { alert('大屏同步失败：' + e.message); }
  }
  $('sbOpenStage').addEventListener('click', () => {
    window.open('/stage', 'yinshu-stage', 'popup=yes,width=1280,height=720');
  });
  $('sbBlackout').addEventListener('click', async () => {
    black = !black;
    renderBlack();
    await postScreen({ blackout: black });
  });
  $('sbWelcomeShow').addEventListener('click', async () => {
    const text = ($('sbWelcomeInput').value || '').replace(/\r\n?/g, '\n').trim().slice(0, 280) || '欢迎来到我的现场';
    let cur = {};
    try { const r0 = await api('/api/screen'); cur = (r0.screen && r0.screen.welcome) || {}; } catch {}
    const settings = Object.assign({
      font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'still', duration: 25, interval: 30, y: 50,
      displayMode: 'legacy', segmentSeconds: 10
    }, cur.settings || {}, { text });
    const startedAt = Date.now();
    await postScreen({ welcome: { show: true, text, settings, startedAt, repeat: false } });
    $('sbWelcomeState').textContent = '欢迎词展示中';
    $('sbWelcomeState').classList.add('on');
  });
  $('sbWelcomeClose').addEventListener('click', async () => {
    await postScreen({ welcome: { show: false } });
    $('sbWelcomeState').textContent = '欢迎词未展示';
    $('sbWelcomeState').classList.remove('on');
  });
  async function loadQr() {
    try {
      const r = await api('/api/screen/qr');
      if (r.qr) $('sbQr').src = r.qr;
      $('sbQrHint').textContent = '二维码已加载 · 手机同 Wi-Fi 可扫码';
    } catch { $('sbQrHint').textContent = '二维码读取失败'; }
  }
  loadScreen();
  loadQr();
})();