(function () {
  'use strict';
  if (window.__yinshuLyricsReviewLoaded) return;
  window.__yinshuLyricsReviewLoaded = true;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let toastTimer = null;
  let state = { projects: [], projectId: '', threshold: 30, all: false, data: null, loading: false };

  function toast(msg, kind) {
    if (typeof window.toast === 'function') { try { window.toast(msg, kind); return; } catch {} }
    let el = $('#lrToast');
    if (!el) { el = document.createElement('div'); el.id = 'lrToast'; el.className = 'yh-toast'; document.body.appendChild(el); }
    el.textContent = msg || '';
    el.style.background = kind === 'err' ? 'rgba(127,29,29,.94)' : 'rgba(15,23,42,.92)';
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function api(path, body) {
    const r = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j || {};
  }

  async function loadProjects() {
    try {
      const d = await api('/api/projects');
      state.projects = (Array.isArray(d.projects) ? d.projects : []).slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    } catch { state.projects = []; }
    const sel = $('#lrProject');
    if (sel) {
      sel.innerHTML = '<option value="">当前现场同步歌曲（自动）</option>' + state.projects.map(p =>
        '<option value="' + esc(p.id) + '"' + (p.id === state.projectId ? ' selected' : '') + '>' + esc(p.name || p.id) + ' · ' + (Number(p.lineCount) || 0) + ' 句</option>'
      ).join('');
      if (state.projectId) sel.value = state.projectId;
    }
  }

  async function loadReview() {
    if (state.loading) return;
    state.loading = true;
    const box = $('#lrBody');
    if (box) box.innerHTML = '<p class="yh-note">正在分析歌词时间轴…</p>';
    try {
      let q = '?threshold=' + encodeURIComponent(state.threshold);
      if (state.projectId) q += '&projectId=' + encodeURIComponent(state.projectId);
      const d = await api('/api/lyrics/review' + q);
      state.data = d;
      if (d.projectId) state.projectId = d.projectId;
      render();
    } catch (e) {
      if (box) {
        box.innerHTML = '<div class="yh-alert warn"><b>暂无可校对的歌曲</b><small>' + esc(e.message || '请先识别一首歌或选择工程') + '</small></div>'
          + '<div class="yh-actions" style="margin-top:10px"><button type="button" class="yh-btn" id="lrPickProject">从工程列表选择</button></div>';
        const b = $('#lrPickProject');
        if (b) b.addEventListener('click', async () => { await loadProjects(); const sel = $('#lrProject'); if (sel) sel.focus(); });
      }
    } finally { state.loading = false; }
  }

  function secText(ms) { return (Math.max(0, Number(ms) || 0) / 1000).toFixed(2); }
  function fmtDur(ms) {
    const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }
  function renderAllEditor(d, box) {
    const segs = Array.isArray(d.segments) ? d.segments.slice() : [];
    const total = segs.length;
    const meta = '工程：' + (d.name || '当前歌曲') + ' · 共 ' + total + ' 句'
      + (Number(d.durationMs) ? ' · 时长 ' + fmtDur(d.durationMs) : '')
      + ' · 修改歌词文本或起止秒数后点击保存，时间轴会同步到现场歌词。';
    if (!total) {
      box.innerHTML = '<div class="yh-alert info"><b>当前工程没有可编辑的歌词句</b><small>请先完成歌词识别后再编辑。</small></div>';
      return;
    }
    box.innerHTML = '<div class="lyEditMeta">' + esc(meta) + '</div>'
      + '<div class="lyEditTable">'
      + '<div class="lyEditRow lyEditHead"><span class="lyEditIdx">#</span><span>开始（秒）</span><span>结束（秒）</span><span>歌词文本</span></div>'
      + '<div class="lyEditRows" id="lyEditRows">'
      + segs.map((seg, i) => {
          const st = secText(seg.startMs), en = secText(seg.endMs), text = String(seg.text == null ? '' : seg.text);
          return '<div class="lyEditRow" data-seg-id="' + esc(seg.id) + '" data-orig-text="' + esc(text) + '" data-orig-start="' + st + '" data-orig-end="' + en + '">'
            + '<span class="lyEditIdx">' + (i + 1) + '</span>'
            + '<input type="number" class="lrStart" min="0" step="0.01" value="' + st + '" aria-label="第 ' + (i + 1) + ' 句开始时间（秒）" />'
            + '<input type="number" class="lrEnd" min="0" step="0.01" value="' + en + '" aria-label="第 ' + (i + 1) + ' 句结束时间（秒）" />'
            + '<input type="text" class="lrText" value="' + esc(text) + '" placeholder="歌词文本" aria-label="第 ' + (i + 1) + ' 句歌词" />'
            + '</div>';
        }).join('')
      + '</div></div>'
      + '<div class="lyEditFoot"><span class="yh-note" id="lyEditHint" style="margin:0;">共 ' + total + ' 句 · 尚未修改</span>'
      + '<div class="yh-actions"><button type="button" class="yh-btn" id="lrReset">撤销未保存修改</button><button type="button" class="yh-btn primary" id="lrSave">保存歌词</button></div></div>';
    const rows = () => Array.from(box.querySelectorAll('#lyEditRows .lyEditRow'));
    const markDirty = () => {
      let changed = 0;
      rows().forEach(el => {
        const st = el.querySelector('.lrStart').value.trim();
        const en = el.querySelector('.lrEnd').value.trim();
        const text = el.querySelector('.lrText').value.trim();
        const dirty = text !== (el.getAttribute('data-orig-text') || '')
          || st !== el.getAttribute('data-orig-start') || en !== el.getAttribute('data-orig-end');
        el.classList.toggle('dirty', dirty);
        if (dirty) changed++;
      });
      const hint = $('#lyEditHint');
      if (hint) hint.textContent = '共 ' + total + ' 句 · ' + (changed ? ('已修改 ' + changed + ' 句，尚未保存') : '尚未修改');
    };
    $('#lyEditRows').addEventListener('input', markDirty);
    $('#lrReset').addEventListener('click', () => { render(); toast('已撤销未保存修改', 'info'); });
    $('#lrSave').addEventListener('click', saveAllEdits);
  }

  async function saveAllEdits() {
    const d = state.data; if (!d || !d.projectId) return;
    const rows = Array.from(document.querySelectorAll('#lyEditRows .lyEditRow'));
    const edits = [];
    for (let i = 0; i < rows.length; i++) {
      const el = rows[i];
      const segId = Number(el.getAttribute('data-seg-id'));
      const text = el.querySelector('.lrText').value.trim();
      const stRaw = el.querySelector('.lrStart').value.trim();
      const enRaw = el.querySelector('.lrEnd').value.trim();
      const st = Number(stRaw), en = Number(enRaw);
      if (!text) { toast('第 ' + (i + 1) + ' 句歌词不能为空', 'err'); el.querySelector('.lrText').focus(); return; }
      if (stRaw === '' || enRaw === '' || !Number.isFinite(st) || !Number.isFinite(en) || st < 0 || en <= st) {
        toast('第 ' + (i + 1) + ' 句起止时间无效，结束时间必须大于开始时间', 'err'); el.querySelector(en <= st || !Number.isFinite(en) ? '.lrEnd' : '.lrStart').focus(); return;
      }
      const changed = text !== (el.getAttribute('data-orig-text') || '')
        || Math.abs(st - Number(el.getAttribute('data-orig-start'))) > 0.0001
        || Math.abs(en - Number(el.getAttribute('data-orig-end'))) > 0.0001;
      if (changed) edits.push({ segId, text, startMs: Math.round(st * 1000), endMs: Math.round(en * 1000) });
    }
    if (!edits.length) { toast('没有修改任何歌词', 'info'); return; }
    const btn = $('#lrSave'); if (btn) btn.disabled = true;
    try {
      const j = await api('/api/lyrics/review/apply', { projectId: d.projectId, edits });
      state.data = { ...d, timeline: j.timeline, review: j.review, segments: ((j.timeline && j.timeline.segments) || []).map(s => ({ id: s.id, startMs: s.startMs, endMs: s.endMs, text: s.text })) };
      render();
      toast('已保存 ' + edits.length + ' 句歌词修改，现场歌词时间轴已同步更新', 'ok');
      try { window.dispatchEvent(new CustomEvent('yinshu:lyrics-updated', { detail: { projectId: d.projectId } })); } catch {}
    } catch (e) {
      toast((e && e.message) || '保存失败', 'err');
      if (btn) btn.disabled = false;
    }
  }

  function render() {
    const d = state.data; const box = $('#lrBody'); if (!box || !d) return;
    if (state.all) { renderAllEditor(d, box); return; }
    const r = d.review || { items: [], summary: {} };
    const items = Array.isArray(r.items) ? r.items.slice() : [];
    const sel = $('#lrProject');
    if (sel && state.projects.length) {
      const exists = Array.from(sel.options).some(o => o.value === state.projectId);
      if (!exists && d.projectId) {
        const o = document.createElement('option'); o.value = d.projectId; o.textContent = d.name || d.projectId; sel.insertBefore(o, sel.firstChild);
      }
      sel.value = state.projectId || d.projectId || '';
    }
    const head = '<div class="lyReviewToolbar"><span>共 <b>' + esc(r.total || 0) + '</b> 句，发现 <b>' + esc(r.flagged || 0) + '</b> 句需复核'
      + (r.summary && r.summary.highRisk ? '（其中高风险 ' + esc(r.summary.highRisk) + ' 句）' : '')
      + (r.summary && r.summary.withExplicitConfidence ? ' · 含逐句置信度 ' + esc(r.summary.withExplicitConfidence) + ' 句' : ' · 识别结果未带逐句置信度，使用时长/混排/重复字符等启发式判断')
      + '</span><button type="button" class="yh-btn" id="lrReload">重新分析</button></div>';
    if (!items.length) {
      box.innerHTML = head + '<div class="yh-alert info"><b>未发现明显低置信度句子</b><small>可降低筛选阈值再检查，或直接在歌词校对页面手动编辑。</small></div>';
      bindHead();
      return;
    }
    box.innerHTML = head + items.map(it => {
      const level = it.score >= 60 ? 'high' : it.score >= 35 ? 'medium' : 'low';
      return '<div class="lyReviewItem ' + level + '" data-seg-id="' + esc(it.segId) + '" data-orig-text="' + esc(it.text) + '" data-orig-start="' + esc(it.startMs) + '" data-orig-end="' + esc(it.endMs) + '">'
        + '<div class="lyReviewHead"><span>第 ' + (Number(it.index) + 1) + ' 句 · ' + esc((it.startMs / 1000).toFixed(1)) + '–' + esc((it.endMs / 1000).toFixed(1)) + 's · 风险 ' + esc(it.score) + '</span><span>' + (it.explicitConfidence !== null ? '置信度 ' + Math.round(it.explicitConfidence * 100) + '%' : '启发式检测') + '</span></div>'
        + '<input type="text" class="lrText" value="' + esc(it.text) + '" aria-label="第 ' + (Number(it.index) + 1) + ' 句歌词">'
        + '<div class="lyReviewTimes"><span>开始(ms)</span><input type="number" class="lrStart" value="' + esc(it.startMs) + '" step="10"><span>结束(ms)</span><input type="number" class="lrEnd" value="' + esc(it.endMs) + '" step="10"></div>'
        + '<div class="lyReviewFlags">' + (it.reasons || []).map(x => '<span>' + esc(x) + '</span>').join('')
        + ((it.suggestions || []).length ? '<em>建议：' + esc(it.suggestions.join('；')) + '</em>' : '') + '</div></div>';
    }).join('')
      + '<div class="yh-actions" style="margin-top:12px;justify-content:flex-end"><button type="button" class="yh-btn" id="lrReset">撤销未保存修改</button><button type="button" class="yh-btn primary" id="lrSave">保存全部修改</button></div>';
    bindHead();
    const reset = $('#lrReset'); if (reset) reset.addEventListener('click', render);
    const save = $('#lrSave'); if (save) save.addEventListener('click', saveEdits);
  }

  function bindHead() {
    const reload = $('#lrReload'); if (reload) reload.addEventListener('click', loadReview);
  }

  async function saveEdits() {
    const d = state.data; if (!d || !d.projectId) return;
    const edits = [];
    $('#lrBody').querySelectorAll('.lyReviewItem').forEach(el => {
      const segId = Number(el.getAttribute('data-seg-id'));
      const text = $('.lrText', el).value.trim();
      const startMs = Math.round(Number($('.lrStart', el).value));
      const endMs = Math.round(Number($('.lrEnd', el).value));
      const changed = text !== el.getAttribute('data-orig-text') || startMs !== Number(el.getAttribute('data-orig-start')) || endMs !== Number(el.getAttribute('data-orig-end'));
      if (changed) edits.push({ segId, text, startMs, endMs });
    });
    if (!edits.length) { toast('没有修改任何句子', 'err'); return; }
    try {
      const j = await api('/api/lyrics/review/apply', { projectId: d.projectId, edits });
      state.data = { ...d, timeline: j.timeline, review: j.review, segments: (j.timeline && j.timeline.segments || []).map(s => ({ id: s.id, startMs: s.startMs, endMs: s.endMs, text: s.text })) };
      render();
      toast('已保存 ' + edits.length + ' 句校对，现场歌词时间轴已同步更新', 'ok');
      try { window.dispatchEvent(new CustomEvent('yinshu:lyrics-updated', { detail: { projectId: d.projectId } })); } catch {}
    } catch (e) { toast((e && e.message) || '保存失败', 'err'); }
  }

  function buildUi() {
    if ($('#lrModal')) return;
    const modal = document.createElement('div');
    modal.id = 'lrModal'; modal.className = 'yh-modal'; modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '低置信度歌词校对助手');
    modal.innerHTML = '<div class="yh-card">'
      + '<div class="yh-head"><div><h3 id="lrModalTitle">低置信度歌词校对助手</h3><div class="yh-sub" id="lrModalSub">按风险排序挑出可能识别错误的句子；修改后保存会重建逐字时间轴并同步到现场歌词。不会覆盖未改动的句子。</div></div>'
      + '<div class="yh-actions"><button type="button" class="yh-btn primary" id="lrClose">关闭</button></div></div>'
      + '<div class="lyReviewToolbar"><label>工程 <select id="lrProject"></select></label><label class="lrThresholdWrap">筛选阈值 <select id="lrThreshold">'
      + '<option value="30">风险 ≥ 30（推荐）</option><option value="50">风险 ≥ 50（只看可疑）</option><option value="70">风险 ≥ 70（只看高风险）</option></select></label><button type="button" class="yh-btn" id="lrRefreshList">刷新工程列表</button></div>'
      + '<div id="lrBody"><p class="yh-note">正在读取…</p></div></div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    $('#lrClose').addEventListener('click', close);
    $('#lrProject').addEventListener('change', e => { state.projectId = e.target.value; loadReview(); });
    $('#lrThreshold').addEventListener('change', e => { state.threshold = Number(e.target.value) || 30; loadReview(); });
    $('#lrRefreshList').addEventListener('click', async () => { await loadProjects(); toast('工程列表已刷新', 'ok'); });
  }

  async function open(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    state.projectId = o.projectId ? String(o.projectId) : '';
    state.all = !!o.all;
    state.threshold = state.all ? 0 : 30;
    buildUi();
    const m = $('#lrModal');
    if (m) {
      m.hidden = false;
      m.classList.toggle('lrAllMode', state.all);
      const title = $('#lrModalTitle');
      const sub = $('#lrModalSub');
      if (title) title.textContent = state.all ? '编辑已识别歌词' : '低置信度歌词校对助手';
      if (sub) sub.textContent = state.all
        ? '按歌词顺序编辑已识别歌词；修改文本或起止时间后保存，会重建逐字时间轴并同步到现场歌词。'
        : '按风险排序挑出可能识别错误的句子；修改后保存会重建逐字时间轴并同步到现场歌词。不会覆盖未改动的句子。';
      const th = $('#lrThreshold');
      if (th) th.value = state.all ? '30' : String(state.threshold);
    }
    await loadProjects();
    await loadReview();
  }
  function close() { const m = $('#lrModal'); if (m) m.hidden = true; }

  function init() { buildUi(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.YinshuLyricsReview = { open, close };
})();