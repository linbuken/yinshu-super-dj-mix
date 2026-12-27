/* 音术 Super DJ Mix · 新页面公共工具：接口请求、积分刷新、轻提示 */
(function () {
  'use strict';
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  async function api(path, opts) {
    const res = await fetch(path, opts || {});
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!res.ok && data && data.ok === false) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = (typeof ts === 'string' && Number.isNaN(Number(ts))) ? new Date(ts) : new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '—';
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  let toastTimer = 0;
  function inferToastKind(text) {
    const s = String(text == null ? '' : text);
    if (/失败|错误|异常|无法|不能|不允许|不足|无效|不存在|未找到|未登录|拒绝|超时|请输入|请先|请选择|未授权|收费|不支持/.test(s)) return 'err';
    if (/注意|警告|尚未|暂未|暂不|请稍候|可能|无可用|已过期|限制|仅支持|断开/.test(s)) return 'warn';
    if (/已保存|已成功|成功|完成|已刷新|已开启|已关闭|已恢复|已复制|已提交|已写入|已清屏|已切换|已删除|已上传|已应用|已更新|已同步|已导入|已导出|已添加|已生成|已停止|已读取|到账/.test(s)) return 'ok';
    return 'info';
  }
  function toast(msg, msOrKind) {
    let box = document.getElementById('subpageToast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'subpageToast';
      document.body.appendChild(box);
    }
    const text = String(msg == null ? '' : msg);
    let k = '', ms = 0;
    if (typeof msOrKind === 'string') k = msOrKind.toLowerCase();
    else if (Number.isFinite(Number(msOrKind))) ms = Number(msOrKind);
    if (k === 'success') k = 'ok'; else if (k === 'error') k = 'err'; else if (k === 'warning') k = 'warn';
    if (['ok', 'err', 'warn', 'info'].indexOf(k) < 0) k = inferToastKind(text);
    const dur = ms || (k === 'err' ? 6000 : k === 'warn' ? 4600 : 3200);
    box.className = 'toastBox toastBox-' + k;
    box.textContent = text;
    box.title = '点击关闭';
    box.style.setProperty('--toast-dur', dur + 'ms');
    box.onclick = function () { box.classList.remove('show'); clearTimeout(toastTimer); };
    void box.offsetWidth;
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.classList.remove('show'); }, dur);
  }
  async function refreshCredits() {
    try {
      const r = await api('/api/account');
      const a = (r && r.account) || {};
      const loggedOut = a.cloud && a.loggedIn === false;
      document.querySelectorAll('[data-sub-credits]').forEach(function (el) { el.textContent = loggedOut ? '--' : Number(a.credits || 0).toLocaleString(); });
      document.querySelectorAll('[data-sub-plan]').forEach(function (el) { el.textContent = loggedOut ? '未登录云端账号' : ((a.plan && a.plan.name) || '本地账户'); });
      return a;
    } catch (e) { return null; }
  }
  function fileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('文件读取失败')); };
      fr.readAsDataURL(file);
    });
  }
  window.SubPage = { api, esc, fmtTime, fmtSize, toast, refreshCredits, fileToDataUrl };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refreshCredits);
  else refreshCredits();

  // 购买投屏设备：全站统一改为弹窗展示二维码（二维码与提示由管理端配置，经 /api/help 读取）
  function showCastBuyModal() {
    var old = document.getElementById('castBuyModal');
    if (old) old.remove();
    var mask = document.createElement('div');
    mask.id = 'castBuyModal';
    mask.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(4,7,14,.68);display:flex;align-items:center;justify-content:center;padding:18px';
    mask.innerHTML = '<div style="width:min(420px,94vw);border-radius:16px;background:#141a24;color:#e8edf7;border:1px solid #2c3444;padding:20px;box-shadow:0 24px 80px rgba(0,0,0,.5)">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px"><b>购买投屏设备</b><button type="button" data-close style="background:none;border:0;color:#9aa7bd;font-size:20px;cursor:pointer">×</button></div>' +
      '<div data-body style="text-align:center;line-height:1.7;font-size:14px">正在读取购买二维码…</div></div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask || e.target.closest('[data-close]')) mask.remove(); });
    api('/api/help').then(function (h) {
      var body = mask.querySelector('[data-body]');
      if (!body) return;
      var cast = (h && h.cast) || {};
      var qr = cast.qr || cast.qrUrl || '';
      var hint = cast.hint || '微信扫码打开小程序下单购买';
      body.innerHTML = '<p style="margin:0 0 12px;font-size:15px;font-weight:600">' + esc(hint) + '</p>' +
        (qr ? '<div style="display:inline-block;padding:8px;border-radius:12px;background:#fff"><img src="' + esc(qr) + '" alt="购买投屏设备二维码" style="width:220px;height:220px;object-fit:contain;display:block" /></div>' : '<div style="padding:18px;border:1px dashed rgba(255,255,255,.22);border-radius:10px;color:#ffd576">购买二维码暂未配置，请联系在线客服</div>') +
        '<p style="margin:14px 0 0;font-size:13px;line-height:1.7;opacity:.82">收到设备后默认使用 HDMI 线连接大屏；如需帮助可前往「在线客服」。</p>';
    }).catch(function (e) {
      var body = mask.querySelector('[data-body]');
      if (body) body.textContent = '读取失败：' + (e.message || '网络错误');
    });
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[href*="cast-shop"]') : null;
    if (!a) return;
    e.preventDefault();
    showCastBuyModal();
  });

  // 侧栏底部：「充值」下面统一补一个「引导教程」按钮，点击回到现场首页重放引导
  function ensureGuideButton() {
    var bottoms = document.querySelectorAll('.homeRail .railBottom');
    for (var i = 0; i < bottoms.length; i++) {
      var bottom = bottoms[i];
      if (!bottom || bottom.querySelector('[data-guide-tour]')) continue;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'railBtn guide';
      btn.setAttribute('data-guide-tour', '');
      btn.textContent = '引导教程';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        if (window.YinshuGuide && typeof window.YinshuGuide.replay === 'function') {
          window.YinshuGuide.replay();
          return;
        }
        location.href = '/live.html?guide=1';
      });
      var acc = bottom.querySelector('.railAccount');
      bottom.insertBefore(btn, acc || null);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensureGuideButton);
  else ensureGuideButton();
})();