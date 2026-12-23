/* 一键导出日志：下载脱敏诊断包，并允许用户选择是否打包上传到云端便于排查问题 */
(function () {
  'use strict';
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function triggerDownload() {
    var a = document.createElement('a');
    a.href = '/api/diagnostics/bundle?ts=' + Date.now();
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function toastMsg(msg, isErr) {
    if (window.YinshuLogExport && typeof window.YinshuLogExport._toast === 'function') {
      try { window.YinshuLogExport._toast(msg, isErr); return; } catch (e) {}
    }
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:99999;padding:10px 16px;border-radius:10px;font-size:13px;line-height:1.6;max-width:86vw;box-shadow:0 12px 30px rgba(0,0,0,.35);background:' + (isErr ? '#7f1d1d' : '#14532d') + ';color:#fff;';
    document.body.appendChild(t);
    setTimeout(function () { try { t.remove(); } catch (e) {} }, 3600);
  }
  var modal = null;
  function ensureModal() {
    if (modal && modal.isConnected) return modal;
    modal = document.createElement('div');
    modal.id = 'ysLogExportModal';
    modal.hidden = true;
    modal.style.cssText = 'position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;background:rgba(3,7,18,.62);padding:16px;';
    modal.innerHTML =
      '<div role="dialog" aria-modal="true" style="width:min(520px,96vw);box-sizing:border-box;border:1px solid #2c3d57;border-radius:14px;background:#101a2c;color:#e8eefc;padding:18px 20px;font-size:13px;line-height:1.7;box-shadow:0 24px 60px rgba(0,0,0,.45);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">' +
          '<b style="font-size:16px;">导出运行日志</b>' +
          '<button type="button" data-lx="close" aria-label="关闭" style="border:0;background:none;color:#8b9ab8;font-size:20px;cursor:pointer;">×</button>' +
        '</div>' +
        '<p style="margin:0 0 8px;">诊断包已包含：<b>应用版本、操作系统与运行环境、自检结果、脱敏配置、最近主进程日志、导出记录</b>（不含 API Key、音频文件和歌词正文）。</p>' +
        '<p style="margin:0 0 12px;color:#9fb0c9;">是否允许把这次打包的日志上传到云端？上传后客服/开发可直接查看，便于更快定位问题；不上传则只保存到本地。</p>' +
        '<div data-lx="status" style="min-height:18px;color:#93c5fd;font-size:12px;margin-bottom:8px;"></div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">' +
          '<button type="button" data-lx="cancel" style="border:1px solid #2c3d57;background:#16233a;color:#e8eefc;border-radius:8px;padding:7px 14px;cursor:pointer;">取消</button>' +
          '<button type="button" data-lx="local" style="border:1px solid #2c3d57;background:#16233a;color:#e8eefc;border-radius:8px;padding:7px 14px;cursor:pointer;">仅下载到本地</button>' +
          '<button type="button" data-lx="upload" style="border:0;background:#6d4aff;color:#fff;border-radius:8px;padding:7px 16px;cursor:pointer;font-weight:600;">允许上传并导出</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (e) {
      if (e.target === modal) { modal.hidden = true; return; }
      var btn = e.target.closest('[data-lx]');
      if (!btn) return;
      var act = btn.getAttribute('data-lx');
      if (act === 'close' || act === 'cancel') { modal.hidden = true; return; }
      if (act === 'local') {
        modal.hidden = true;
        triggerDownload();
        toastMsg('诊断包已开始下载到本地');
        return;
      }
      if (act === 'upload') {
        uploadAndDownload(btn);
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && !modal.hidden) modal.hidden = true;
    });
    return modal;
  }
  async function uploadAndDownload(btn) {
    var statusEl = modal ? modal.querySelector('[data-lx="status"]') : null;
    btn.disabled = true;
    btn.textContent = '正在上传…';
    if (statusEl) statusEl.textContent = '正在打包并上传到云端，请稍候…';
    try {
      var r = await fetch('/api/diagnostics/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .then(function (x) { return x.json(); });
      if (!r || !r.ok) {
        var err = new Error((r && r.error) || '上传失败');
        err.code = r && r.code;
        throw err;
      }
      triggerDownload();
      if (modal) modal.hidden = true;
      var idText = r.item && r.item.id ? '（记录 #' + r.item.id + '）' : '';
      toastMsg('日志已上传到云端' + idText + '，已同时保存一份到本地');
    } catch (e) {
      if (modal) {
        modal.hidden = false;
        if (statusEl) statusEl.textContent = '上传失败：' + ((e && e.message) || '网络异常') + '。可重试，或点击“仅下载到本地”。';
      }
      if (e && e.code === 'cloud-login-required') toastMsg('未登录云端账号，请先登录后再上传；也可以选择仅下载到本地', true);
      else toastMsg('云端上传失败：' + ((e && e.message) || '网络异常'), true);
    } finally {
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = '允许上传并导出'; }
    }
  }
  window.YinshuLogExport = {
    run: function (opts) {
      if (opts && typeof opts.toast === 'function') window.YinshuLogExport._toast = opts.toast;
      var m = ensureModal();
      var statusEl = m.querySelector('[data-lx="status"]');
      if (statusEl) statusEl.textContent = '';
      m.hidden = false;
    }
  };
})();