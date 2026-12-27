'use strict';

/**
 * 桌面端在线更新界面（仅 Electron 安装版生效）
 * 由 electron/preload.js 暴露的 window.yinshuNative.update 驱动。
 */
(function () {
  const native = window.yinshuNative;
  const api = native && native.update;
  if (!api) {
    window.YinshuUpdaterUI = {
      available: false,
      manualCheck: async () => false,
    };
    return;
  }

  let state = { state: 'idle', currentVersion: '', isPackaged: false };
  let overlay = null;
  let card = null;
  let toastTimer = null;
  let forceShown = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
    if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
    return v + ' B';
  }

  function fmtSpeed(bps) {
    const v = Number(bps) || 0;
    if (v <= 0) return '';
    if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB/s';
    return Math.max(1, Math.round(v / 1024)) + ' KB/s';
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function ensureStyle() {
    if (document.getElementById('ysUpdaterStyle')) return;
    const st = document.createElement('style');
    st.id = 'ysUpdaterStyle';
    st.textContent = `
      #ysUpdOverlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(4,8,18,.72);backdrop-filter:blur(8px);font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#eaf1ff}
      #ysUpdOverlay[hidden]{display:none!important}
      #ysUpdOverlay .ys-upd-card{width:min(520px,94vw);max-height:88vh;overflow:auto;border-radius:20px;padding:24px 24px 20px;background:linear-gradient(165deg,#111b31 0%,#0a1120 100%);border:1px solid rgba(120,160,255,.28);box-shadow:0 28px 80px rgba(0,0,0,.6);}
      #ysUpdOverlay.force .ys-upd-card{border-color:rgba(255,145,90,.55);box-shadow:0 0 0 1px rgba(255,145,90,.18),0 28px 90px rgba(0,0,0,.75)}
      .ys-upd-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(108,99,255,.18);color:#b9b4ff;border:1px solid rgba(108,99,255,.32)}
      .ys-upd-badge.force{background:rgba(255,120,70,.16);color:#ffb28f;border-color:rgba(255,120,70,.35)}
      .ys-upd-title{margin:12px 0 4px;font-size:20px;font-weight:700;line-height:1.35;color:#fff}
      .ys-upd-sub{font-size:13px;color:#9fb0cc;line-height:1.55}
      .ys-upd-notes{margin:14px 0 0;padding:12px 14px;border-radius:12px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);font-size:13px;line-height:1.65;color:#d7e3fa;max-height:200px;overflow:auto}
      .ys-upd-notes-title{font-size:12px;font-weight:600;color:#9fb0cc;margin-bottom:6px;letter-spacing:.2px}
      .ys-upd-notes-body{white-space:pre-wrap;word-break:break-word}
      .ys-upd-meta{display:flex;gap:14px;flex-wrap:wrap;margin-top:12px;font-size:12px;color:#8ea0bd}
      .ys-upd-progress{margin-top:16px}
      .ys-upd-bar{height:10px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden}
      .ys-upd-bar-in{height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#5b8cff,#8f6bff);transition:width .25s ease}
      .ys-upd-bar-text{display:flex;justify-content:space-between;margin-top:7px;font-size:12px;color:#9fb0cc}
      .ys-upd-msg{margin-top:12px;font-size:13px;line-height:1.55;color:#ffb4a8;white-space:pre-wrap;word-break:break-word}
      .ys-upd-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px;flex-wrap:wrap}
      .ys-upd-actions button{padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#eaf1ff;font-size:14px;cursor:pointer;transition:all .18s}
      .ys-upd-actions button:hover{background:rgba(255,255,255,.11)}
      .ys-upd-actions button.primary{background:linear-gradient(135deg,#5b8cff,#7c5cff);border-color:transparent;font-weight:600;color:#fff}
      .ys-upd-actions button.primary:hover{filter:brightness(1.08)}
      .ys-upd-actions button:disabled{opacity:.5;cursor:not-allowed}
      .ys-upd-foot{margin-top:14px;font-size:11px;color:#6f819d;line-height:1.5}
      .ys-upd-toast{position:fixed;left:50%;bottom:36px;transform:translate(-50%,12px);z-index:2147483001;padding:10px 18px;border-radius:10px;background:rgba(13,20,36,.96);border:1px solid rgba(120,160,255,.3);color:#eaf1ff;font-size:13px;box-shadow:0 12px 30px rgba(0,0,0,.45);opacity:0;pointer-events:none;transition:all .2s}
      .ys-upd-toast.show{opacity:1;transform:translate(-50%,0)}
    `;
    document.head.appendChild(st);
  }

  function showToast(text) {
    if (typeof window.toast === 'function') { try { window.toast(text); return; } catch {} }
    ensureStyle();
    let el = document.getElementById('ysUpdToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ysUpdToast';
      el.className = 'ys-upd-toast';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function ensureOverlay() {
    ensureStyle();
    if (overlay && document.body.contains(overlay)) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'ysUpdOverlay';
    overlay.hidden = true;
    overlay.innerHTML = '<div class="ys-upd-card" role="dialog" aria-modal="true" aria-labelledby="ysUpdTitle"></div>';
    document.body.appendChild(overlay);
    card = overlay.querySelector('.ys-upd-card');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && !overlay.classList.contains('force')) hideOverlay();
    });
    return overlay;
  }

  function hideOverlay() {
    if (!overlay) return;
    overlay.hidden = true;
    overlay.classList.remove('force');
  }

  function dismissedKey(v) {
    return 'yinshu.update.dismissed.' + (v || '');
  }

  function isDismissed(v) {
    try { return v && sessionStorage.getItem(dismissedKey(v)) === '1'; } catch (e) { return false; }
  }

  function markDismissed(v) {
    try { if (v) sessionStorage.setItem(dismissedKey(v), '1'); } catch (e) {}
  }

  function currentUiMode(s) {
    const st = s && s.state;
    if (st === 'available' || st === 'downloading' || st === 'downloaded' || st === 'installing') return st;
    if (st === 'error' && s && s.latest && s.hasUpdate) return 'error-update';
    if (st === 'error') return 'error-check';
    return st || 'idle';
  }

  function render() {
    const s = state || {};
    const mode = currentUiMode(s);
    const latest = s.latest || null;
    const isMac = (native && native.platform === 'darwin') || s.platform === 'mac';
    const version = (latest && latest.version) || s.latestVersion || '';
    const force = !!s.force && !!s.hasUpdate;
    const manualUrl = s.manualUpdateUrl || (latest && latest.manualUpdateUrl) || (latest && latest.downloadUrl) || '';
    const overlayRelevant = mode === 'available' || mode === 'downloading' || mode === 'downloaded' || mode === 'installing' || mode === 'error-update';
    if (!overlayRelevant) {
      if (!force) hideOverlay();
      return;
    }
    // 可选更新启动时展示一次；强制更新始终展示
    if (!force && (mode === 'available' || mode === 'error-update') && isDismissed(version)) {
      hideOverlay();
      return;
    }
    ensureOverlay();
    overlay.classList.toggle('force', force);
    overlay.hidden = false;

    const notes = String((latest && latest.notes) || '').trim();
    const sizeVal = Number(latest && latest.size) || 0;
    const sizeText = (latest && latest.sizeText) || (sizeVal > 0 ? fmtBytes(sizeVal) : '');
    const releaseDate = fmtTime(latest && latest.releaseDate);
    const notesHtml = notes ? '<div class="ys-upd-notes"><div class="ys-upd-notes-title">更新内容</div><div class="ys-upd-notes-body">' + esc(notes) + '</div></div>' : '';
    const metaParts = [];
    metaParts.push('当前版本 v' + esc(s.currentVersion || ''));
    if (version) metaParts.push('新版本 v' + esc(version));
    if (sizeText) metaParts.push('安装包 ' + esc(sizeText));
    if (releaseDate) metaParts.push('发布时间 ' + esc(releaseDate));
    const metaHtml = '<div class="ys-upd-meta">' + metaParts.map((x) => '<span>' + esc(x) + '</span>').join('') + '</div>';
    const forceTip = force ? '<div class="ys-upd-msg" style="color:#ffb28f">当前版本低于最低可用版本，请点击「在线更新」或「手动更新」完成更新后继续使用。</div>' : '';
    const badge = force ? '<span class="ys-upd-badge force">强制更新</span>' : '<span class="ys-upd-badge">发现新版本</span>';
    const foot = latest && latest.sha512
      ? '<div class="ys-upd-foot">更新将自动校验安装包（sha512），安装过程不会删除曲库、工程与账号数据。</div>'
      : '<div class="ys-upd-foot">更新包下载完成后将校验文件完整性，安装过程不会删除曲库、工程与账号数据。</div>';

    if (mode === 'available') {
      card.innerHTML = badge +
        '<div class="ys-upd-title" id="ysUpdTitle">发现新版本 v' + esc(version) + '</div>' +
        '<div class="ys-upd-sub">可直接在线下载安装，或点击「手动更新」前往下载页面手动下载。</div>' +
        notesHtml + metaHtml + forceTip +
        '<div class="ys-upd-actions">' +
        (force ? '' : '<button type="button" data-act="later">稍后</button>') +
        '<button type="button" data-act="manual"' + (manualUrl ? '' : ' disabled') + '>手动更新</button>' +
        '<button type="button" class="primary" data-act="download">在线更新</button>' +
        '</div>' + foot;
    } else if (mode === 'downloading') {
      const pct = Math.max(0, Math.min(100, Number(s.percent) || 0));
      const speed = fmtSpeed(s.bytesPerSecond);
      const transferred = Number(s.transferred) || 0;
      const total = Number(s.total) || (latest && latest.size) || 0;
      const sizeLine = total ? esc(fmtBytes(transferred)) + ' / ' + esc(fmtBytes(total)) : (transferred ? esc(fmtBytes(transferred)) : '');
      card.innerHTML = badge +
        '<div class="ys-upd-title" id="ysUpdTitle">正在下载更新 v' + esc(version) + '</div>' +
        '<div class="ys-upd-sub">下载过程中请保持网络连接，不要关闭软件。</div>' +
        '<div class="ys-upd-progress"><div class="ys-upd-bar"><div class="ys-upd-bar-in" style="width:' + pct + '%"></div></div>' +
        '<div class="ys-upd-bar-text"><span>' + (total ? pct.toFixed(1) + '%' : '下载中') + '</span><span>' +
        sizeLine + (speed ? (sizeLine ? ' · ' : '') + esc(speed) : '') + '</span></div></div>' +
        notesHtml + metaHtml + forceTip + foot;
    } else if (mode === 'downloaded') {
      card.innerHTML = '<span class="ys-upd-badge">更新已就绪</span>' +
        '<div class="ys-upd-title" id="ysUpdTitle">新版本 v' + esc(version) + ' 已下载完成</div>' +
        '<div class="ys-upd-sub">' + (isMac ? '点击「打开安装包」，按提示将新版本拖入「应用程序」覆盖旧版本。' : '点击「立即重启并安装」，软件将退出并自动完成更新后重新打开。') + '</div>' +
        notesHtml + metaHtml + forceTip +
        '<div class="ys-upd-actions">' +
        (force ? '' : '<button type="button" data-act="later">' + (isMac ? '稍后' : '稍后重启') + '</button>') +
        '<button type="button" class="primary" data-act="install">' + (isMac ? '打开安装包' : '立即重启并安装') + '</button>' +
        '</div>' + foot;
    } else if (mode === 'installing') {
      card.innerHTML = '<span class="ys-upd-badge">' + (isMac ? '正在打开安装包' : '正在安装') + '</span>' +
        '<div class="ys-upd-title" id="ysUpdTitle">' + (isMac ? '正在打开安装包…' : '正在退出并安装更新…') + '</div>' +
        '<div class="ys-upd-sub">' + (isMac ? esc(s.message || '请在打开安装包后按提示将新版本拖入「应用程序」。') : '软件会自动重新打开，请不要手动关闭安装程序。') + '</div>' +
        '<div class="ys-upd-progress"><div class="ys-upd-bar"><div class="ys-upd-bar-in" style="width:100%"></div></div></div>';
    } else if (mode === 'error-update') {
      card.innerHTML = '<span class="ys-upd-badge ' + (force ? 'force' : '') + '">' + (force ? '强制更新' : '更新未完成') + '</span>' +
        '<div class="ys-upd-title" id="ysUpdTitle">更新 v' + esc(version) + ' 失败</div>' +
        '<div class="ys-upd-msg">' + esc(s.message || '更新失败，请稍后重试') + '</div>' +
        forceTip + metaHtml +
        '<div class="ys-upd-actions">' +
        (force ? '' : '<button type="button" data-act="later">关闭</button>') +
        '<button type="button" data-act="manual"' + (manualUrl ? '' : ' disabled') + '>手动更新</button>' +
        '<button type="button" class="primary" data-act="download">在线更新</button>' +
        '</div>' + foot;
    }

    card.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.getAttribute('data-act');
        if (act === 'later') {
          markDismissed(version);
          hideOverlay();
          return;
        }
        if (act === 'manual') {
          if (!manualUrl) {
            showToast('未配置手动更新地址');
            return;
          }
          try {
            window.open(manualUrl, '_blank', 'noopener');
            showToast('已打开手动更新页面');
          } catch (e) {
            showToast('打开手动更新页面失败：' + (e && e.message || e));
          }
          return;
        }
        if (act === 'download') {
          btn.disabled = true;
          btn.textContent = '正在准备…';
          try {
            const r = await api.download();
            if (r && r.state) applyState(r.state, { fromAction: true });
            if (r && r.ok === false && r.error) showToast(r.error);
          } catch (e) {
            showToast('下载失败：' + (e && e.message || e));
          }
          return;
        }
        if (act === 'install') {
          const origLabel = (isMac ? '打开安装包' : '立即重启并安装');
          btn.disabled = true;
          btn.textContent = isMac ? '正在打开…' : '正在安装…';
          try {
            const r = await api.install();
            if (r && r.ok === false && r.error) {
              btn.disabled = false;
              btn.textContent = origLabel;
              showToast(r.error);
            } else if (r && r.state) {
              applyState(r.state, { fromAction: true });
            }
          } catch (e) {
            btn.disabled = false;
            btn.textContent = origLabel;
            showToast('安装失败：' + (e && e.message || e));
          }
        }
      });
    });
  }

  function applyState(next, opts) {
    if (!next || typeof next !== 'object') return;
    const prev = state || {};
    state = Object.assign({}, prev, next);
    // 新版本被发现时，重置上一版本留下的错误/状态
    if (next.state === 'available' && next.latest && prev.latest && next.latest.version !== prev.latest.version) {
      try { sessionStorage.removeItem(dismissedKey(next.latest.version)); } catch (e) {}
    }
    render();
    const forced = !!state.force && !!state.hasUpdate;
    if (forced && overlay && !overlay.hidden) forceShown = true;
    if (state.state === 'checking') {
      // 强制更新期间检查更新不关闭遮罩
      if (!forced && !(opts && opts.fromAction)) render();
    }
  }

  async function manualCheck() {
    try {
      const r = await api.check({ manual: true });
      if (r && r.dev) {
        showToast('当前为开发/调试模式，在线更新仅在安装版客户端生效');
        return true;
      }
      if (r && r.state) applyState(r.state, { fromAction: true });
      if (r && r.ok === false && r.error) {
        showToast('检查更新失败：' + r.error);
        return true;
      }
      if (r && r.ok && r.state && !r.state.hasUpdate) {
        showToast('当前已是最新版本 v' + (r.state.currentVersion || ''));
        return true;
      }
      if (r && r.ok && r.state && r.state.hasUpdate) {
        const latest = r.state.latest || {};
        try { sessionStorage.removeItem(dismissedKey(latest.version || '')); } catch (e) {}
        render();
      }
      return true;
    } catch (e) {
      showToast('检查更新失败：' + (e && e.message || e));
      return true;
    }
  }

  async function init() {
    try {
      const r = await api.getState();
      if (r && r.state) applyState(r.state);
    } catch (e) {}
    try {
      api.onStatus((s) => {
        if (s && s.state === 'checking' && !s.force) {
          // 后台自动检查时保持静默，不弹遮罩
          state = Object.assign({}, state, s);
          return;
        }
        applyState(s);
      });
    } catch (e) {}
  }

  window.YinshuUpdaterUI = {
    available: true,
    manualCheck,
    refresh: async () => {
      try {
        const r = await api.getState();
        if (r && r.state) applyState(r.state);
      } catch (e) {}
    },
    _getState: () => state,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();