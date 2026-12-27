(function () {
  'use strict';
  if (window.__yinshuHealthCenterLoaded) return;
  window.__yinshuHealthCenterLoaded = true;

  const state = { last: null, loading: false, timer: null, toastTimer: null };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const levelText = { ok: '正常', warn: '需注意', error: '异常', idle: '未启用' };
  const fmtMb = n => (Number(n || 0) / 1048576).toFixed(1) + ' MB';
  const fmtUptime = sec => {
    sec = Math.max(0, Number(sec) || 0);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return (h ? h + ' 小时 ' : '') + (m ? m + ' 分 ' : '') + s + ' 秒';
  };

  function buildUi() {
    if ($('#yhModal')) return;
    // 顶栏健康按钮（插在「连接教学」旁边）
    const top = $('.topBand');
    if (top && !$('#btnHealthCenter')) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'btnHealthCenter'; btn.className = 'lessonBtn yh-fab';
      btn.title = '现场健康中心：联动、曲库、队列、缓存与告警';
      btn.innerHTML = '现场健康 <i class="yh-dot" id="yhTopDot"></i>';
      btn.addEventListener('click', () => open());
      const anchor = $('.topBand .lessonBtn');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor.nextSibling); else top.appendChild(btn);
    }
    const modal = document.createElement('div');
    modal.id = 'yhModal'; modal.className = 'yh-modal'; modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '现场健康中心');
    modal.innerHTML = '<div class="yh-card">'
      + '<div class="yh-head"><div><h3>现场健康中心</h3><div class="yh-sub" id="yhSub">正在读取现场状态…</div></div>'
      + '<div class="yh-actions"><button type="button" class="yh-btn" id="yhRefresh">刷新</button><button type="button" class="yh-btn" id="yhCopy">复制摘要</button><button type="button" class="yh-btn" id="yhClearCache">清理识别缓存</button><button type="button" class="yh-btn primary" id="yhClose">关闭</button></div></div>'
      + '<div id="yhBody">正在读取…</div><div class="yh-note">健康中心只读取状态，不会改变读盘软件设置。最小化 rekordbox 时请还原窗口；权限问题请到系统设置授权后重启本软件。</div>'
      + '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    $('#yhClose').addEventListener('click', close);
    $('#yhRefresh').addEventListener('click', () => refresh(true));
    $('#yhCopy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(JSON.stringify(state.last || {}, null, 2)); toast('健康摘要已复制'); }
      catch { toast('复制失败，请手动截图'); }
    });
    $('#yhClearCache').addEventListener('click', async () => {
      try {
        const r = await fetch('/api/cache/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ keep: 0 }) });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || '清理失败');
        toast('已清理 ' + (j.removed || 0) + ' 条 / ' + fmtMb(j.removedBytes || 0));
        refresh(true);
      } catch (e) { toast('清理失败：' + (e.message || e)); }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !modal.hidden) close();
    });
    const toastEl = document.createElement('div'); toastEl.id = 'yhToast'; toastEl.className = 'yh-toast'; document.body.appendChild(toastEl);
  }

  function toast(text) {
    if (typeof window.toast === 'function') { try { window.toast(text); return; } catch {} }
    const el = $('#yhToast'); if (!el) return;
    el.textContent = text; el.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function render(h) {
    state.last = h;
    const dot = $('#yhTopDot');
    if (dot) {
      const hasError = (h.alerts || []).some(a => a.level === 'error');
      const hasWarn = (h.alerts || []).some(a => a.level === 'warn');
      dot.className = 'yh-dot ' + (hasError ? 'error' : hasWarn ? 'warn' : ((h.active && (h.active.source || '')) ? 'ok' : 'idle'));
      // 兼容旧样式：确保圆点可见
      dot.style.background = hasError ? '#ef4444' : hasWarn ? '#f59e0b' : ((h.active && h.active.source) ? '#22c55e' : '#8a94a6');
    }
    const sub = $('#yhSub'); if (sub) sub.textContent = `v${h.version || '-'} · 运行 ${fmtUptime(h.uptimeSec)} · 内存 ${h.memory ? h.memory.rssMb + ' MB' : '未知'} · 更新 ${new Date(h.at || Date.now()).toLocaleTimeString()}`;
    const body = $('#yhBody'); if (!body) return;
    let html = '';
    const alerts = h.alerts || [];
    const now = h.active || {};
    html += '<div class="yh-now"><b>当前现场：</b>' + (now.source ? esc((now.source === 'rekordbox' ? 'rekordbox' : 'Serato') + ' · ' + (now.title || '（未读曲目）') + (now.artist ? ' - ' + now.artist : '') + ' · ' + (now.playing ? '播放中' : '暂停')) : '未检测到正在读盘的歌曲') + '</div>';
    if (alerts.length) {
      html += '<div class="yh-sec">需要处理（' + alerts.length + '）</div><div class="yh-alerts">';
      for (const a of alerts) {
        html += '<div class="yh-alert ' + esc(a.level || 'info') + '"><b>' + esc(a.title || '提示') + '</b>' + esc(a.message || '') + (a.action ? '<br><i>建议：' + esc(a.action) + '</i>' : '') + '</div>';
      }
      html += '</div>';
    } else {
      html += '<div class="yh-sec">运行状态</div><div class="yh-alert info" style="margin-top:6px">当前没有需要处理的告警，现场联动正常。</div>';
    }
    html += '<div class="yh-sec">检查项</div><div class="yh-grid">';
    for (const c of (h.checks || [])) {
      html += '<div class="yh-check"><i class="yh-dot ' + esc(c.status || 'idle') + '" style="background:' + ({ ok: '#22c55e', warn: '#f59e0b', error: '#ef4444', idle: '#8a94a6' }[c.status] || '#8a94a6') + '"></i><div><b>' + esc(c.label) + ' <span style="font-weight:400;opacity:.6">· ' + esc(levelText[c.status] || c.status) + '</span></b><small>' + esc(c.detail || '') + (c.action ? ' · ' + esc(c.action) : '') + '</small></div></div>';
    }
    html += '</div>';
    const pq = h.prepQueue || {};
    const cache = h.cache || {};
    const rec = h.recognition || {};
    const met = rec.metrics || {};
    html += '<div class="yh-sec">运行统计</div><div class="yh-stats">'
      + '<div class="yh-stat"><span>后台预识别</span><b>就绪 ' + (pq.ready || 0) + ' · 排队 ' + (pq.queued || 0) + ' · 识别中 ' + (pq.recognizing || 0) + '</b></div>'
      + '<div class="yh-stat"><span>预识别失败</span><b>' + (pq.failed || 0) + ' 首</b></div>'
      + '<div class="yh-stat"><span>识别缓存</span><b>' + (cache.entries != null ? cache.entries : cache.count || 0) + ' 条 · ' + fmtMb(cache.totalBytes) + ' / ' + (cache.limitMb || '-') + ' MB</b></div>'
      + '<div class="yh-stat"><span>缓存命中（本次运行）</span><b>' + (cache.hits != null ? cache.hits + ' 次 · ' + Math.round((cache.hitRate || 0) * 100) + '%' : '暂无') + '</b></div>'
      + '<div class="yh-stat"><span>识别耗时（最近）</span><b>' + (met.avgTotalMs != null ? '平均 ' + met.avgTotalMs + ' ms · P95 ' + (met.p95Ms != null ? met.p95Ms + ' ms' : '-') : '本次运行暂无完整识别') + '</b></div>'
      + '<div class="yh-stat"><span>识别通道</span><b>' + (rec.active || 0) + ' / ' + (rec.max || 2) + ' 进行中</b></div>'
      + '</div>';
    if (met.last && met.last.stages) {
      const st = met.last.stages;
      const parts = Object.keys(st).map(k => k.replace(/Ms$/, '') + ' ' + st[k] + 'ms').join(' · ');
      html += '<div class="yh-sec">最近一次识别分段（' + esc(met.last.name || '') + (met.last.cached ? ' · 缓存命中' : '') + '）</div><div class="yh-now">' + esc(parts + ' · 总 ' + (met.last.totalMs || 0) + 'ms') + '</div>';
    }
    body.innerHTML = html;
  }

  async function refresh(force) {
    if (state.loading) return;
    state.loading = true;
    try {
      const r = await fetch('/api/live/health', { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j && j.ok && j.health) render(j.health);
      else throw new Error((j && j.error) || '读取失败');
    } catch (e) {
      const sub = $('#yhSub'); if (sub) sub.textContent = '健康状态读取失败：' + (e.message || e);
      if (force) toast('刷新失败：' + (e.message || e));
    } finally { state.loading = false; }
  }
  function open() { const m = $('#yhModal'); if (!m) return; m.hidden = false; refresh(true); }
  function close() { const m = $('#yhModal'); if (m) m.hidden = true; }
  function toggle() { const m = $('#yhModal'); if (!m) return; if (m.hidden) open(); else close(); }
  function start() {
    buildUi();
    clearInterval(state.timer);
    // 仅当健康中心弹窗实际打开时刷新；空闲时不再后台每 6 秒轮询一次 /api/live/health
    state.timer = setInterval(() => {
      const m = $('#yhModal');
      if (document.visibilityState === 'visible' && m && !m.hidden) refresh(false);
    }, 6000);
    window.YinshuHealth = { open, close, toggle, refresh, last: () => state.last };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();