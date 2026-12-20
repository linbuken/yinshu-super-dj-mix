'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const SP = window.SubPage || {
    api: async (path, opts) => (await fetch(path, opts)).json(),
    esc: v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmtTime: ts => ts ? new Date(Number(ts)).toLocaleString() : '—',
    toast: msg => alert(msg)
  };
  const esc = SP.esc;
  const STATUS_TEXT = { recognized: '已识别', new: '未识别', error: '识别失败' };
  const STATUS_CLASS = { recognized: 'ok', new: 'warn', error: 'err' };
  let songs = [];
  let selected = new Set();
  let filterStatus = 'all';
  let searchText = '';
  let busy = false;
  let chosenFile = null;
  let recognizingIds = new Set();
  let previewAudio = null;
  let previewId = '';
  let editSongId = '';
  let editDurationMs = 0;
  let editSegments = [];

  function fmtDuration(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (!n) return '—';
    const s = Math.round(n / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function updateStats() {
    const total = songs.length;
    const done = songs.filter(s => s.status === 'recognized').length;
    const err = songs.filter(s => s.status === 'error').length;
    if ($('stTotal')) $('stTotal').textContent = total;
    if ($('stDone')) $('stDone').textContent = done;
    if ($('stTodo')) $('stTodo').textContent = Math.max(0, total - done - err);
    if ($('stSub')) $('stSub').textContent = err ? ('含 ' + err + ' 首识别失败') : '来自本地曲库索引';
  }
  function visibleSongs() {
    const q = searchText.trim().toLowerCase();
    return songs.filter(s => {
      if (filterStatus !== 'all' && s.status !== filterStatus) return false;
      if (!q) return true;
      return String(s.name || '').toLowerCase().includes(q) || String(s.path || '').toLowerCase().includes(q);
    });
  }
  function renderList() {
    const list = visibleSongs();
    const box = $('songList');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="emptyBox">曲库中还没有匹配的歌曲。可以先扫描本地音乐文件夹，或直接上传音频识别。</div>';
    } else {
      box.innerHTML = list.map(s => {
        const status = s.status || 'new';
        const on = selected.has(s.id);
        const recognizing = recognizingIds.has(s.id);
        const playing = previewId === s.id;
        const lang = s.language === 'zh' ? '中文' : s.language === 'en' ? '英文' : (s.language || '未标语言');
        const meta = [STATUS_TEXT[status] || status, s.durationMs ? fmtDuration(s.durationMs) : null, lang, s.style || null, s.path || ''].filter(Boolean).join(' · ');
        const badge = status === 'recognized'
          ? '<button type="button" class="badge ok badgeBtn" data-rec-edit="' + esc(s.id) + '" title="点击编辑已识别歌词">' + (recognizing ? '识别中…' : '已识别 · 编辑歌词') + '</button>'
          : '<button type="button" class="badge ' + (STATUS_CLASS[status] || '') + ' badgeBtn" data-rec-recognize="' + esc(s.id) + '" title="点击识别这首歌"' + (busy ? ' disabled' : '') + '>' + (recognizing ? '识别中…' : esc(STATUS_TEXT[status] || status)) + '</button>';
        return '<div class="pageRow">' +
          '<input type="checkbox" data-rec-check="' + esc(s.id) + '"' + (on ? ' checked' : '') + ' />' +
          '<div class="grow"><span class="nm" title="' + esc(s.name) + '">' + esc(s.name || '未命名歌曲') + '</span><span class="meta" title="' + esc(s.path || '') + '">' + esc(meta) + '</span></div>' +
          badge +
          '<button type="button" class="btn sm' + (playing ? ' playing' : '') + '" data-rec-play="' + esc(s.id) + '">' + (playing ? '停止试听' : '试听') + '</button>' +
          '</div>';
      }).join('');
    }
    const total = songs.length;
    const missed = songs.filter(s => s.status !== 'recognized').length;
    if ($('libMeta')) $('libMeta').textContent = '共 ' + total + ' 首 · 待识别 ' + missed + ' 首 · 已选 ' + selected.size + ' 首';
    if ($('btnRecognizeSel')) $('btnRecognizeSel').disabled = busy || !selected.size;
    if ($('btnRecognizeSel')) $('btnRecognizeSel').textContent = busy ? '正在识别…' : (selected.size ? ('识别所选（' + selected.size + '）') : '识别所选');
    updateStats();
  }
  async function loadSongs() {
    try {
      const r = await SP.api('/api/library');
      songs = Array.isArray(r.songs) ? r.songs : [];
      const ids = new Set(songs.map(s => s.id));
      selected.forEach(id => { if (!ids.has(id)) selected.delete(id); });
      if (previewId && !ids.has(previewId)) stopPreview(false);
      renderList();
    } catch (e) {
      if ($('songList')) $('songList').innerHTML = '<div class="emptyBox">曲库读取失败：' + esc(e.message) + '</div>';
    }
  }
  async function loadStatus() {
    try {
      await SP.refreshCredits();
      const r = await SP.api('/api/status');
      const asrInfo = (r && r.asr) || {};
      if ($('asrInfo')) $('asrInfo').textContent = '在线识别';
    } catch {}
  }
  async function scanDir() {
    const root = ($('scanRoot') && $('scanRoot').value || '').trim();
    if (!root) { SP.toast('请输入音乐文件夹的绝对路径'); if ($('scanRoot')) $('scanRoot').focus(); return; }
    const btn = $('btnScan');
    if (btn) btn.disabled = true;
    if ($('scanMsg')) $('scanMsg').textContent = '正在扫描目录…';
    try {
      const r = await SP.api('/api/library/scan', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root })
      });
      if (r.ok === false) throw new Error(r.error || '扫描失败');
      if ($('scanMsg')) $('scanMsg').textContent = '扫描完成：发现 ' + (r.scanned || 0) + ' 个音频文件，新增 ' + (r.added || 0) + ' 首。';
      SP.toast('扫描完成，新增 ' + (r.added || 0) + ' 首歌曲');
      await loadSongs();
    } catch (e) {
      if ($('scanMsg')) $('scanMsg').textContent = '扫描失败：' + e.message;
      SP.toast(e.message);
    } finally { if (btn) btn.disabled = false; }
  }
  async function runRecognize(ids, opts = {}) {
    if (!ids.length) { SP.toast('请先勾选要识别的歌曲'); return; }
    if (busy) { SP.toast('已有识别任务进行中，请稍候'); return; }
    busy = true;
    recognizingIds = new Set(ids);
    renderList();
    if ($('recStart')) $('recStart').disabled = true;
    const single = !!opts.single;
    if ($('scanMsg')) $('scanMsg').textContent = single
      ? ('正在识别「' + (opts.name || '歌曲') + '」，请稍候…')
      : ('正在识别所选 ' + ids.length + ' 首歌曲，请稍候…');
    try {
      const r = await SP.api('/api/library/batch-recognize', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids })
      });
      if (r.ok === false) throw new Error(r.error || '识别失败');
      const results = r.results || [];
      const ok = results.filter(x => x.ok).length;
      if (single) {
        const one = results[0];
        if (one && one.ok === false) {
          const err = one.error || '识别失败';
          if ($('scanMsg')) $('scanMsg').textContent = '识别失败：' + err;
          SP.toast('识别失败：' + err);
        } else {
          if ($('scanMsg')) $('scanMsg').textContent = '识别完成' + (r.cost != null ? '，消耗 ' + r.cost + ' 积分' : '');
          SP.toast('识别完成' + (r.cost != null ? '，消耗 ' + r.cost + ' 积分' : ''));
        }
      } else {
        if ($('scanMsg')) $('scanMsg').textContent = '批量识别完成：成功 ' + ok + ' / ' + ids.length + ' 首' + (r.cost != null ? '，消耗 ' + r.cost + ' 积分' : '');
        SP.toast('识别完成：成功 ' + ok + ' 首');
        selected.clear();
      }
      await loadSongs();
      await loadStatus();
    } catch (e) {
      if ($('scanMsg')) $('scanMsg').textContent = '识别失败：' + e.message;
      SP.toast(e.message);
    } finally {
      busy = false;
      recognizingIds.clear();
      if ($('recStart')) $('recStart').disabled = !chosenFile;
      renderList();
    }
  }
  function recognizeSelected() {
    runRecognize(Array.from(selected), { single: false });
  }
  function recognizeOne(id, name) {
    runRecognize([id], { single: true, name });
  }
  function pickFile(file) {
    chosenFile = file || null;
    if ($('recFileName')) $('recFileName').textContent = chosenFile ? (chosenFile.name + ' · ' + SP.fmtSize(chosenFile.size)) : '尚未选择文件';
    if ($('recStart')) $('recStart').disabled = !chosenFile || busy;
  }
  async function startRecognizeFile() {
    if (!chosenFile) { SP.toast('请先选择音频文件'); return; }
    if (busy) return;
    busy = true;
    if ($('recStart')) $('recStart').disabled = true;
    if ($('recStatus')) $('recStatus').textContent = '正在上传并识别「' + chosenFile.name + '」…';
    if ($('recResult')) { $('recResult').hidden = true; $('recResult').innerHTML = ''; }
    try {
      const fd = new FormData();
      fd.append('file', chosenFile);
      const res = await fetch('/api/recognize', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({ ok: false, error: '返回格式异常' }));
      if (!res.ok || !data.ok) throw new Error(data.error || ('识别失败（HTTP ' + res.status + '）'));
      const segs = (data.timeline && data.timeline.segments) || [];
      const savedToLibrary = data.savedToLibrary === true;
      if ($('recStatus')) $('recStatus').textContent = '识别完成' + (savedToLibrary ? '，已自动保存到曲库' : '') + (data.cached ? '（命中缓存，不扣积分）' : '');
      if ($('recResult')) {
        $('recResult').hidden = false;
        $('recResult').innerHTML =
          '<div><span class="badge ok">识别完成</span> <b>' + esc((data.source && data.source.name) || chosenFile.name) + '</b>' +
          ' · ' + segs.length + ' 句' +
          (data.cached ? ' · 缓存复用' : '') +
          (savedToLibrary ? ' · 已保存到曲库' : '') + '</div>' +
          '<div class="lines">' + (segs.length ? segs.slice(0, 60).map(s => '<div>' + esc(s.text || '') + '</div>').join('') : '<div>没有识别到歌词文本</div>') + '</div>' +
          '<div class="quickLinks">' +
            (savedToLibrary ? '<a href="/library.html?tab=library">在曲库查看</a>' : '') +
            '<a href="/library.html?tab=history">查看识别历史</a>' +
          '</div>';
      }
      SP.toast(savedToLibrary ? '音频识别完成，已自动保存到曲库' : '音频识别完成');
      await loadStatus();
      await loadSongs();
    } catch (e) {
      if ($('recStatus')) $('recStatus').textContent = '识别失败：' + e.message;
      SP.toast(e.message);
    } finally {
      busy = false;
      if ($('recStart')) $('recStart').disabled = !chosenFile;
    }
  }
  function stopPreview(render = true) {
    if (previewAudio) {
      try { previewAudio.pause(); previewAudio.currentTime = 0; } catch {}
      try { previewAudio.src = ''; } catch {}
      previewAudio = null;
    }
    previewId = '';
    if (render) renderList();
  }
  function playSong(id) {
    const s = songs.find(x => x.id === id);
    if (!s) return;
    // 同一个按钮再次点击 = 停止试听（试听 / 停止 反向切换）
    if (previewId === id && previewAudio) {
      stopPreview(true);
      SP.toast('已停止试听');
      return;
    }
    stopPreview(false);
    let a;
    try {
      a = new Audio('/api/library/' + encodeURIComponent(id) + '/file');
    } catch { SP.toast('无法试听该歌曲'); return; }
    previewAudio = a;
    previewId = id;
    renderList();
    a.addEventListener('ended', () => {
      if (previewAudio === a) { previewAudio = null; previewId = ''; renderList(); }
    });
    a.addEventListener('error', () => {
      if (previewAudio === a) { previewAudio = null; previewId = ''; renderList(); SP.toast('浏览器无法播放该格式'); }
    });
    a.play().then(() => {
      if (previewAudio === a) SP.toast('试听中：' + s.name + '（再次点击停止）');
    }).catch(() => {
      if (previewAudio === a) { previewAudio = null; previewId = ''; renderList(); }
      SP.toast('浏览器无法播放该格式');
    });
  }

  /* ---------- 编辑已识别歌词弹窗 ---------- */
  function secText(ms) { return (Math.max(0, Number(ms) || 0) / 1000).toFixed(2); }
  function renderLyricRows() {
    const box = $('lyricsRows');
    if (!box) return;
    if (!editSegments.length) {
      box.innerHTML = '<div class="emptyBox">还没有歌词，点击“新增一句”开始编辑。</div>';
      return;
    }
    box.innerHTML = editSegments.map((seg, i) =>
      '<div class="lyricsRow" data-ly-index="' + i + '">' +
        '<span class="lyricsIdx">' + (i + 1) + '</span>' +
        '<input class="input lyricTime" type="number" min="0" step="0.01" data-ly-start value="' + esc(secText(seg.startMs)) + '" title="开始时间（秒）" />' +
        '<input class="input lyricTime" type="number" min="0" step="0.01" data-ly-end value="' + esc(secText(seg.endMs)) + '" title="结束时间（秒）" />' +
        '<input class="input lyricText" type="text" data-ly-text value="' + esc(seg.text || '') + '" placeholder="歌词文本" />' +
        '<button class="btn sm ghost lyricDel" type="button" data-ly-del title="删除这一句">×</button>' +
      '</div>'
    ).join('');
  }
  function syncLyricRowsFromDom() {
    const rows = Array.from(document.querySelectorAll('#lyricsRows [data-ly-index]'));
    if (!rows.length) return;
    editSegments = rows.map(row => ({
      startMs: Math.max(0, Math.round((Number(row.querySelector('[data-ly-start]').value) || 0) * 1000)),
      endMs: Math.max(0, Math.round((Number(row.querySelector('[data-ly-end]').value) || 0) * 1000)),
      text: String((row.querySelector('[data-ly-text]') || {}).value || '')
    }));
  }
  function closeLyricsEditor() {
    if ($('lyricsModal')) $('lyricsModal').hidden = true;
    editSongId = '';
    editSegments = [];
    if ($('lyricsRows')) $('lyricsRows').innerHTML = '';
    if ($('lyricsMsg')) $('lyricsMsg').textContent = '';
  }
  async function openLyricsEditor(id) {
    const s = songs.find(x => x.id === id);
    if (previewId) stopPreview(true);
    const modal = $('lyricsModal');
    if (!modal) return;
    modal.hidden = false;
    editSongId = '';
    editSegments = [];
    if ($('lyricsModalTitle')) $('lyricsModalTitle').textContent = '编辑歌词' + (s && s.name ? ' · ' + s.name : '');
    if ($('lyricsMeta')) $('lyricsMeta').textContent = '正在读取已识别歌词…';
    if ($('lyricsMsg')) $('lyricsMsg').textContent = '';
    if ($('lyricsRows')) $('lyricsRows').innerHTML = '<div class="emptyBox">读取中…</div>';
    if ($('btnLyricsSave')) $('btnLyricsSave').disabled = true;
    try {
      const r = await SP.api('/api/library/lyrics?id=' + encodeURIComponent(id));
      if (r.ok === false) throw new Error(r.error || '读取歌词失败');
      const segs = (r.timeline && Array.isArray(r.timeline.segments)) ? r.timeline.segments : [];
      const titleName = (s && s.name) || (r.song && r.song.name) || '';
      editSongId = id;
      editDurationMs = Number(r.durationMs) || Number(r.timeline && r.timeline.durationMs) || Number(s && s.durationMs) || 0;
      editSegments = segs.map(x => ({ startMs: Number(x.startMs) || 0, endMs: Number(x.endMs) || 0, text: String(x.text || '') }));
      if ($('lyricsModalTitle')) $('lyricsModalTitle').textContent = '编辑歌词' + (titleName ? ' · ' + titleName : '');
      if ($('lyricsMeta')) $('lyricsMeta').textContent = '共 ' + editSegments.length + ' 句 · 时长 ' + fmtDuration(editDurationMs) + ' · 可修改开始/结束秒数与歌词文本，保存后同步更新曲库与歌词工程';
      renderLyricRows();
      if ($('btnLyricsSave')) $('btnLyricsSave').disabled = false;
    } catch (e) {
      if ($('lyricsMeta')) $('lyricsMeta').textContent = '读取失败：' + e.message;
      if ($('lyricsRows')) $('lyricsRows').innerHTML = '';
      SP.toast(e.message);
    }
  }
  async function saveLyricsEditor() {
    if (!editSongId) return;
    syncLyricRowsFromDom();
    const segments = editSegments
      .filter(s => String(s.text || '').trim() !== '')
      .map(s => ({ startMs: s.startMs, endMs: s.endMs, text: String(s.text || '').trim() }));
    if (!segments.length) {
      if ($('lyricsMsg')) $('lyricsMsg').textContent = '至少保留一句歌词';
      SP.toast('至少保留一句歌词');
      return;
    }
    const btn = $('btnLyricsSave');
    if (btn) btn.disabled = true;
    if ($('lyricsMsg')) $('lyricsMsg').textContent = '正在保存歌词…';
    try {
      const r = await SP.api('/api/library/lyrics', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editSongId, durationMs: editDurationMs, segments })
      });
      if (r.ok === false) throw new Error(r.error || '保存歌词失败');
      closeLyricsEditor();
      SP.toast('歌词已保存，已同步到曲库');
      await loadSongs();
    } catch (e) {
      if ($('lyricsMsg')) $('lyricsMsg').textContent = '保存失败：' + e.message;
      SP.toast(e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const fileInput = $('recFile');
    const drop = $('recDrop');
    if (fileInput) fileInput.addEventListener('change', () => pickFile(fileInput.files && fileInput.files[0]));
    if (drop) {
      ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('dragover'); }));
      ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('dragover'); }));
      drop.addEventListener('drop', e => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) pickFile(f);
      });
    }
    if ($('recStart')) $('recStart').addEventListener('click', startRecognizeFile);
    if ($('btnScan')) $('btnScan').addEventListener('click', scanDir);
    if ($('scanRoot')) $('scanRoot').addEventListener('keydown', e => { if (e.key === 'Enter') scanDir(); });
    if ($('libSearch')) $('libSearch').addEventListener('input', e => { searchText = e.target.value || ''; renderList(); });
    if ($('filterStatus')) $('filterStatus').addEventListener('change', e => { filterStatus = e.target.value || 'all'; renderList(); });
    if ($('btnSelectTodo')) $('btnSelectTodo').addEventListener('click', () => {
      const todo = visibleSongs().filter(s => s.status !== 'recognized');
      const allOn = todo.length && todo.every(s => selected.has(s.id));
      if (allOn) todo.forEach(s => selected.delete(s.id));
      else todo.forEach(s => selected.add(s.id));
      renderList();
    });
    if ($('btnRecognizeSel')) $('btnRecognizeSel').addEventListener('click', recognizeSelected);
    if ($('btnRefresh')) $('btnRefresh').addEventListener('click', async () => { await loadSongs(); await loadStatus(); SP.toast('已刷新歌曲列表'); });
    if ($('songList')) $('songList').addEventListener('click', e => {
      const edit = e.target.closest('[data-rec-edit]');
      if (edit) { openLyricsEditor(edit.getAttribute('data-rec-edit')); return; }
      const rec = e.target.closest('[data-rec-recognize]');
      if (rec) {
        const id = rec.getAttribute('data-rec-recognize');
        const s = songs.find(x => x.id === id);
        recognizeOne(id, s && s.name);
        return;
      }
      const play = e.target.closest('[data-rec-play]');
      if (play) playSong(play.getAttribute('data-rec-play'));
    });
    if ($('songList')) $('songList').addEventListener('change', e => {
      const cb = e.target.closest('[data-rec-check]');
      if (!cb) return;
      const id = cb.getAttribute('data-rec-check');
      if (cb.checked) selected.add(id); else selected.delete(id);
      renderList();
    });
    /* ---------- 歌词编辑弹窗 ---------- */
    if ($('btnLyricsClose')) $('btnLyricsClose').addEventListener('click', closeLyricsEditor);
    if ($('lyricsModal')) $('lyricsModal').addEventListener('click', e => { if (e.target === $('lyricsModal')) closeLyricsEditor(); });
    if ($('btnLyricsAdd')) $('btnLyricsAdd').addEventListener('click', () => {
      syncLyricRowsFromDom();
      const last = editSegments[editSegments.length - 1];
      const start = last ? Math.max(Number(last.endMs) || 0, (Number(last.startMs) || 0) + 100) : 0;
      editSegments.push({ startMs: start, endMs: start + 2500, text: '' });
      renderLyricRows();
      const box = $('lyricsRows');
      if (box) box.scrollTop = box.scrollHeight;
      const inputs = document.querySelectorAll('#lyricsRows [data-ly-text]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
    if ($('lyricsRows')) $('lyricsRows').addEventListener('click', e => {
      const del = e.target.closest('[data-ly-del]');
      if (!del) return;
      syncLyricRowsFromDom();
      const row = del.closest('[data-ly-index]');
      const idx = Number(row && row.getAttribute('data-ly-index'));
      if (!Number.isInteger(idx) || idx < 0 || idx >= editSegments.length) return;
      editSegments.splice(idx, 1);
      renderLyricRows();
    });
    if ($('btnLyricsSave')) $('btnLyricsSave').addEventListener('click', saveLyricsEditor);
    loadSongs();
    loadStatus();
  });
})();