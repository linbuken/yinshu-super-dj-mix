(function () {
  'use strict';
  if (window.__yinshuLibraryToolsLoaded) return;
  window.__yinshuLibraryToolsLoaded = true;
  const $ = id => document.getElementById(id);
  const api = window.YinshuLibraryTools && window.YinshuLibraryTools.api;
  const toast = msg => { if (window.YinshuLibraryTools && window.YinshuLibraryTools.toast) window.YinshuLibraryTools.toast(msg); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const state = { tab: 'dedupe', dup: null, playlists: [], result: null, busy: false };

  function injectStyle() {
    if ($('ltStyle')) return;
    const st = document.createElement('style'); st.id = 'ltStyle';
    st.textContent = `
      .lt-modal{position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(4,8,18,.66);backdrop-filter:blur(5px)}
      .lt-modal[hidden]{display:none}
      .lt-card{width:min(940px,96vw);max-height:88vh;overflow:auto;border-radius:18px;padding:18px 20px;color:var(--text,#edf1fa);background:var(--panel,#121826);border:1px solid var(--line,rgba(255,255,255,.12));box-shadow:0 28px 80px rgba(0,0,0,.5)}
      .lt-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}
      .lt-head h3{margin:0;font-size:18px}
      .lt-tabs{display:flex;gap:6px;margin:8px 0 12px;flex-wrap:wrap}
      .lt-tab,.lt-btn{border:1px solid var(--line,rgba(255,255,255,.16));background:rgba(255,255,255,.06);color:inherit;border-radius:9px;padding:6px 11px;font-size:12.5px;cursor:pointer}
      .lt-tab.active,.lt-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
      .lt-btn.danger{background:rgba(239,68,68,.18);border-color:rgba(239,68,68,.5)}
      .lt-btn[disabled]{opacity:.45;cursor:not-allowed}
      .lt-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}
      .lt-row label{font-size:12px;opacity:.78}
      .lt-row input,.lt-row select{border:1px solid var(--line,rgba(255,255,255,.16));background:rgba(255,255,255,.06);color:inherit;border-radius:8px;padding:6px 8px;font-size:12.5px;min-width:110px}
      .lt-box{padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid var(--line,rgba(255,255,255,.08));margin:8px 0;font-size:12.5px}
      .lt-box b{display:block;margin-bottom:4px}
      .lt-list{display:flex;flex-direction:column;gap:6px;margin-top:8px;max-height:46vh;overflow:auto}
      .lt-item{display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border-radius:9px;background:rgba(255,255,255,.035);font-size:12.5px;line-height:1.5}
      .lt-item small{display:block;opacity:.68;word-break:break-all}
      .lt-note{font-size:11.5px;opacity:.66;margin-top:8px;line-height:1.5}
      .lt-pill{display:inline-block;padding:1px 6px;border-radius:5px;background:rgba(255,255,255,.1);font-size:11px;margin-left:4px}
    `;
    document.head.appendChild(st);
  }

  function buildUi() {
    injectStyle();
    // 在曲库页工具条追加「曲库工具」
    const meta = $('libMeta');
    if (meta && !$('btnLibTools')) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.id = 'btnLibTools'; btn.className = 'ghost';
      btn.textContent = '曲库工具 · 去重 / 批量编辑 / 智能歌单';
      btn.style.cssText = 'margin:8px 0 4px;';
      btn.addEventListener('click', open);
      meta.parentNode.insertBefore(btn, meta);
    }
    const modal = document.createElement('div'); modal.id = 'ltModal'; modal.className = 'lt-modal'; modal.hidden = true;
    modal.innerHTML = '<div class="lt-card">'
      + '<div class="lt-head"><div><h3>曲库工具</h3><div style="font-size:12px;opacity:.68;margin-top:3px">去重只移除曲库索引，不删除磁盘音频；智能歌单保存筛选条件，曲库更新后自动跟随。</div></div><button class="lt-btn primary" id="ltClose">关闭</button></div>'
      + '<div class="lt-tabs"><button class="lt-tab" data-lt-tab="dedupe">重复检测与清理</button><button class="lt-tab" data-lt-tab="batch">批量编辑</button><button class="lt-tab" data-lt-tab="smart">智能歌单</button></div>'
      + '<div id="ltBody"></div></div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    $('ltClose').addEventListener('click', close);
    modal.querySelectorAll('[data-lt-tab]').forEach(b => b.addEventListener('click', () => { state.tab = b.dataset.ltTab; render(); }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) close(); });
  }
  function open() { const m = $('ltModal'); if (!m) return; m.hidden = false; render(); }
  function close() { const m = $('ltModal'); if (m) m.hidden = true; }

  async function loadDup() {
    state.busy = true; render();
    try { const r = await api('/api/library/duplicates'); state.dup = r; }
    catch (e) { toast('重复检测失败：' + (e.message || e)); }
    finally { state.busy = false; render(); }
  }
  async function loadPlaylists() {
    try { const r = await api('/api/library/playlists'); state.playlists = r.playlists || []; }
    catch (e) { toast('读取智能歌单失败：' + (e.message || e)); }
    render();
  }
  function selectedCount() { return (window.YinshuLibraryTools && window.YinshuLibraryTools.selectedBatch && window.YinshuLibraryTools.selectedBatch.size) || 0; }

  function render() {
    const body = $('ltBody'); if (!body) return;
    document.querySelectorAll('[data-lt-tab]').forEach(b => b.classList.toggle('active', b.dataset.ltTab === state.tab));
    if (state.tab === 'dedupe') {
      const d = state.dup;
      if (!d) { body.innerHTML = '<div class="lt-box">正在扫描曲库重复项…</div>'; if (!state.busy) loadDup(); return; }
      const groups = d.groups || [];
      body.innerHTML = '<div class="lt-box"><b>检测结果</b>共 ' + (d.totalItems || 0) + ' 首歌曲，发现 ' + groups.length + ' 组重复，可清理 ' + (d.duplicateItems || 0) + ' 条重复索引。</div>'
        + '<div class="lt-row"><button class="lt-btn" id="ltDupRefresh">重新检测</button>' + (groups.length ? '<button class="lt-btn danger" id="ltDupClean">清理全部重复索引</button>' : '') + '</div>'
        + '<div class="lt-list">' + (groups.length ? groups.map((g, i) => '<div class="lt-item"><input type="checkbox" checked data-lt-dup="' + i + '" /><div><b>保留：' + esc(g.keep.title || g.keep.name) + (g.keep.artist ? ' - ' + esc(g.keep.artist) : '') + '<span class="lt-pill">' + ({ 'same-content': '内容相同', 'same-path': '路径相同', 'same-meta': '同名同艺人' }[g.reason] || g.reason) + '</span></b>'
          + g.duplicates.map(x => '<small>重复：' + esc(x.title || x.name) + (x.artist ? ' - ' + esc(x.artist) : '') + ' · ' + esc(x.path || '') + '</small>').join('') + '</div></div>').join('') : '<div class="lt-box">没有发现重复歌曲。</div>') + '</div>'
        + '<div class="lt-note">清理只从曲库索引移除重复条目；若重复项绑定了歌词工程，会合并到保留项。磁盘文件始终保留。</div>';
      const rr = $('ltDupRefresh'); if (rr) rr.addEventListener('click', () => { state.dup = null; loadDup(); });
      const cl = $('ltDupClean'); if (cl) cl.addEventListener('click', async () => {
        const ids = [...document.querySelectorAll('[data-lt-dup]:checked')].map(x => (groups[Number(x.dataset.ltDup)] || {}).keepId).filter(Boolean);
        if (!ids.length) return toast('请先勾选要清理的重复组');
        cl.disabled = true;
        try {
          const r = await api('/api/library/dedupe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
          toast('已清理 ' + (r.removed || 0) + ' 条重复索引');
          state.dup = null; await loadDup();
          if (window.YinshuLibraryTools && window.YinshuLibraryTools.reload) window.YinshuLibraryTools.reload();
        } catch (e) { toast('清理失败：' + (e.message || e)); cl.disabled = false; }
      });
      return;
    }
    if (state.tab === 'batch') {
      const n = selectedCount();
      body.innerHTML = '<div class="lt-box"><b>当前已选 ' + n + ' 首</b>先在「批量」面板勾选歌曲；这里只填写要修改的字段，留空表示不改。</div>'
        + '<div class="lt-row"><label>标题</label><input id="ltTitle" placeholder="不修改" /><label>艺人</label><input id="ltArtist" placeholder="不修改" /></div>'
        + '<div class="lt-row"><label>专辑</label><input id="ltAlbum" placeholder="不修改" /><label>风格</label><input id="ltStyle" list="styleList" placeholder="不修改" /><label>语言</label><select id="ltLang"><option value="">不修改</option><option value="zh">普通话</option><option value="en">英语</option><option value="yue">粤语</option><option value="mixed">中英混合</option><option value="none">清除</option></select></div>'
        + '<div class="lt-row"><label>BPM</label><input id="ltBpm" type="number" min="0" max="400" placeholder="不修改" /><label>调性</label><input id="ltKey" placeholder="如 8A / Am" /></div>'
        + '<div class="lt-row"><button class="lt-btn primary" id="ltBatchApply"' + (n ? '' : ' disabled') + '>应用到已选歌曲</button><span id="ltBatchMsg" style="font-size:12px;opacity:.7">' + (n ? '' : '请先勾选歌曲') + '</span></div>';
      const b = $('ltBatchApply'); if (b) b.addEventListener('click', async () => {
        const ids = [...(window.YinshuLibraryTools.selectedBatch || [])];
        if (!ids.length) return toast('请先勾选歌曲');
        const patch = { ids };
        for (const [id, key] of [['ltTitle', 'title'], ['ltArtist', 'artist'], ['ltAlbum', 'album'], ['ltStyle', 'style'], ['ltKey', 'musicalKey']]) {
          const v = $(id).value.trim(); if (v) patch[key] = v;
        }
        if ($('ltLang').value) patch.language = $('ltLang').value;
        if ($('ltBpm').value !== '') patch.bpm = Number($('ltBpm').value);
        if (!Object.keys(patch).some(k => k !== 'ids')) return toast('至少填写一个要修改的字段');
        b.disabled = true;
        try {
          const r = await api('/api/library/meta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
          $('ltBatchMsg').textContent = '已更新 ' + (r.updated || 0) + ' 首';
          toast('已批量更新 ' + (r.updated || 0) + ' 首');
          if (window.YinshuLibraryTools && window.YinshuLibraryTools.reload) window.YinshuLibraryTools.reload();
        } catch (e) { $('ltBatchMsg').textContent = '更新失败：' + (e.message || e); b.disabled = false; }
      });
      return;
    }
    if (state.tab === 'smart') {
      const cur = {
        q: ($('libSearch') || {}).value || '', status: ($('filterStatus') || {}).value || '',
        language: ($('filterLanguage') || {}).value || '', style: ($('filterStyle') || {}).value || ''
      };
      body.innerHTML = '<div class="lt-box"><b>保存当前筛选为智能歌单</b>当前筛选：关键词「' + esc(cur.q || '无') + '」· 状态 ' + esc(cur.status || 'all') + ' · 语言 ' + esc(cur.language || 'all') + ' · 风格 ' + esc(cur.style || 'all') + '</div>'
        + '<div class="lt-row"><label>名称</label><input id="ltPlName" placeholder="如：128 拍电音已识别" maxlength="60" /><label>BPM≥</label><input id="ltPlMinBpm" type="number" min="0" max="400" style="min-width:70px" /><label>BPM≤</label><input id="ltPlMaxBpm" type="number" min="0" max="400" style="min-width:70px" /><button class="lt-btn primary" id="ltPlSave">保存智能歌单</button></div>'
        + '<div class="lt-list">' + (state.playlists.length ? state.playlists.map(p => '<div class="lt-item"><div style="flex:1"><b>' + esc(p.name) + '</b><small>' + esc(JSON.stringify(p.filter || {})) + '</small></div><button class="lt-btn" data-lt-apply="' + esc(p.id) + '">查看歌曲</button><button class="lt-btn danger" data-lt-del="' + esc(p.id) + '">删除</button></div>').join('') : '<div class="lt-box">还没有智能歌单。设置左侧筛选条件后，取个名字保存即可。</div>') + '</div>'
        + (state.result ? '<div class="lt-box"><b>歌单《' + esc(state.result.playlist.name) + '》· ' + state.result.items.length + ' 首</b>' + (state.result.items.length ? state.result.items.slice(0, 200).map(x => '<div style="margin-top:4px">' + esc(x.title || x.name) + (x.artist ? ' - ' + esc(x.artist) : '') + (x.bpm ? ' · ' + x.bpm + ' BPM' : '') + (x.status === 'recognized' ? ' · 已识别' : ' · 未识别') + '</div>').join('') : '没有匹配的歌曲') + '</div>' : '');
      $('ltPlSave').addEventListener('click', async () => {
        const name = $('ltPlName').value.trim(); if (!name) return toast('请填写智能歌单名称');
        const filter = { ...cur };
        if ($('ltPlMinBpm').value !== '') filter.minBpm = Number($('ltPlMinBpm').value);
        if ($('ltPlMaxBpm').value !== '') filter.maxBpm = Number($('ltPlMaxBpm').value);
        try {
          const r = await api('/api/library/playlists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, filter }) });
          state.playlists = r.playlists || []; state.result = null; toast('智能歌单已保存'); render();
        } catch (e) { toast('保存失败：' + (e.message || e)); }
      });
      body.querySelectorAll('[data-lt-apply]').forEach(b => b.addEventListener('click', async () => {
        try { state.result = await api('/api/library/playlists/' + encodeURIComponent(b.dataset.ltApply)); render(); }
        catch (e) { toast('读取歌单失败：' + (e.message || e)); }
      }));
      body.querySelectorAll('[data-lt-del]').forEach(b => b.addEventListener('click', async () => {
        try {
          const r = await api('/api/library/playlists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', id: b.dataset.ltDel }) });
          state.playlists = r.playlists || []; state.result = null; toast('已删除智能歌单'); render();
        } catch (e) { toast('删除失败：' + (e.message || e)); }
      }));
    }
  }

  function start() {
    buildUi();
    // 点击批量面板时刷新已选数量
    const tabBtn = document.querySelector('[data-panel="batch"], [data-tab="batch"]');
    if (tabBtn) tabBtn.addEventListener('click', () => { if (state.tab === 'batch') render(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.YinshuLibraryToolsUI = { open, close, refreshPlaylists: loadPlaylists };
})();