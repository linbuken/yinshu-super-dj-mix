'use strict';
const $ = id => document.getElementById(id);
let songs = [];
let songPage = 1;
const SONG_PAGE_SIZE = 20;
let convertTimer = null;
let medleyTimer = null;
const medleyVideos = new Map();
const selectedBatch = new Set();
let lastBatchResults = [];

const STATUS_TEXT = { new: '未识别', recognized: '已识别', error: '识别失败' };
const LANG_TEXT = { zh: '普通话', en: '英语', yue: '粤语', mixed: '中英混合' };

/* ---------- 串烧：6 种转场 / 双轨波形 / Web Audio 实时试听 ---------- */
let medleyTransitions = [];
let medleyWave = { ids: [], tracks: [], key: '' };
let waveReqSeq = 0;
const audioBufferCache = new Map();
const preview = { ctx: null, nodes: [], raf: 0, t0: 0, totalMs: 0, playing: false };

let medleyOrder = [];
let medleyDragId = '';

function medleySelected() {
  const checkedEls = [...document.querySelectorAll('.medleyChk:checked')];
  const checked = new Set(checkedEls.map(x => x.value));
  medleyOrder = medleyOrder.filter(id => checked.has(id));
  for (const el of checkedEls) if (!medleyOrder.includes(el.value)) medleyOrder.push(el.value);
  return [...medleyOrder];
}

function renderMedleyArranger() {
  const box = $('medleyOrderList');
  if (!box) return;
  const ids = medleySelected();
  if (!ids.length) {
    box.innerHTML = '<span class="medleyOrderEmpty">在下方勾选 2 首以上歌曲后，会进入 A/B 双轨编排台；拖动曲目可调整衔接顺序。</span>';
    return;
  }
  box.innerHTML = ids.map((id, i) => {
    const s = songs.find(x => x.id === id) || { name: id };
    const lane = i % 2 === 0 ? 'A' : 'B';
    return `<div class="medleyOrderCard ${lane === 'B' ? 'laneB' : ''}" draggable="true" data-medley-order="${id}">
      <span class="medleyOrderIndex">${lane}${Math.floor(i / 2) + 1}</span>
      <span class="medleyOrderMeta"><b title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</b><small>${i + 1} · ${lane} 轨${s.durationMs ? ' · ' + fmtDuration(s.durationMs) : ''}</small></span>
    </div>`;
  }).join('');
}

function initMedleyArrangerDrag() {
  const box = $('medleyOrderList');
  if (!box) return;
  box.addEventListener('dragstart', e => {
    const card = e.target.closest('[data-medley-order]');
    if (!card) return;
    medleyDragId = card.dataset.medleyOrder;
    card.classList.add('dragging');
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', medleyDragId); } catch {}
  });
  box.addEventListener('dragend', () => {
    medleyDragId = '';
    box.querySelectorAll('.dragging,.drag-over').forEach(x => x.classList.remove('dragging', 'drag-over'));
  });
  box.addEventListener('dragover', e => {
    const card = e.target.closest('[data-medley-order]');
    if (!card || !medleyDragId) return;
    e.preventDefault();
    box.querySelectorAll('.drag-over').forEach(x => { if (x !== card) x.classList.remove('drag-over'); });
    card.classList.add('drag-over');
  });
  box.addEventListener('drop', e => {
    const card = e.target.closest('[data-medley-order]');
    if (!card) return;
    e.preventDefault();
    const targetId = card.dataset.medleyOrder;
    const dragId = medleyDragId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
    if (!dragId || dragId === targetId) return;
    const from = medleyOrder.indexOf(dragId);
    const to = medleyOrder.indexOf(targetId);
    if (from < 0 || to < 0) return;
    medleyOrder.splice(from, 1);
    medleyOrder.splice(to, 0, dragId);
    stopMedleyPreview();
    medleyWave.key = '';
    renderMedleyArranger();
    refreshMedleyPreview();
    toast('已调整串烧顺序（' + medleyOrder.length + ' 首）');
  });
}

function medleyFadeSeconds() {
  const tr = $('medleyTransition') ? $('medleyTransition').value : '';
  const cf = Number($('medleyCrossfade').value) || 0;
  if (!tr) return { transition: cf > 0 ? 'fade' : 'none', fade: cf };
  return { transition: tr, fade: Math.max(0.2, Math.min(8, cf || 2)) };
}

function transitionLabel(id) {
  if (id === 'none') return '硬切';
  if (id === 'fade') return '渐变';
  const t = medleyTransitions.find(x => x.id === id);
  return t ? t.label : id;
}

function stopMedleyPreview() {
  preview.playing = false;
  for (const n of preview.nodes) { try { n.stop(); } catch {} }
  preview.nodes = [];
  cancelAnimationFrame(preview.raf);
  preview.raf = 0;
  drawMedleyWave();
}

async function refreshMedleyPreview() {
  const wrap = $('medleyWaveWrap');
  if (!wrap) return;
  const ids = medleySelected();
  renderMedleyArranger();
  if (ids.length < 2) {
    stopMedleyPreview();
    wrap.hidden = true;
    $('medleyPreviewTime').textContent = `已选 ${ids.length} 首`;
    medleyWave = { ids, tracks: [], key: '' };
    return;
  }
  wrap.hidden = false;
  $('medleyPreviewTime').textContent = `已选 ${ids.length} 首 · 正在读取波形…`;
  const key = ids.join(',');
  if (medleyWave.key !== key) {
    const seq = ++waveReqSeq;
    try {
      const r = await api('/api/medley/waveforms', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, buckets: 140 })
      });
      if (seq !== waveReqSeq) return;
      medleyWave = { ids, tracks: (r.tracks || []).map(t => ({ ...t, peaks: t.peaks || [] })), key };
    } catch (e) {
      if (seq !== waveReqSeq) return;
      medleyWave = { ids, tracks: ids.map(id => ({ id, name: (songs.find(s => s.id === id) || {}).name || id, peaks: [], error: e.message })), key };
    }
  }
  const { transition, fade } = medleyFadeSeconds();
  $('medleyPreviewTime').textContent = `已选 ${ids.length} 首 · 转场 ${transitionLabel(transition)} · ${fade ? fade + ' 秒' : '硬切'}`;
  drawMedleyWave();
}

function medleyLayout() {
  const tracks = medleyWave.tracks || [];
  const { fade } = medleyFadeSeconds();
  const d = Math.max(0, Math.min(fade, 8));
  let cursor = 0;
  const spans = [];
  const totalMs = tracks.reduce((sum, t, i) => {
    const dur = Math.max(1000, Number(t.durationMs) || Math.max(1000, (t.peaks || []).length * 50));
    const start = i === 0 ? 0 : Math.max(0, cursor - d * 1000);
    const end = start + dur;
    spans.push({ start, end, dur });
    cursor = end;
    return end;
  }, 0);
  return { tracks, spans, totalMs: Math.max(1, totalMs), fade: d };
}

function drawMedleyWave(playRatio = null) {
  const canvas = $('medleyWaveCanvas');
  if (!canvas) return;
  const box = canvas.parentElement;
  const W = Math.max(320, Math.round((canvas.clientWidth || (box && box.clientWidth) || 880)));
  const H = 220;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
    canvas.width = W * dpr; canvas.height = H * dpr;
  }
  const ctx2d = canvas.getContext('2d');
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, W, H);
  const { tracks, spans, totalMs, fade } = medleyLayout();
  const padX = 12, padTop = 22, padBottom = 12;
  const usable = W - padX * 2;
  const xOf = ms => padX + (ms / totalMs) * usable;

  // 时间刻度
  ctx2d.fillStyle = 'rgba(220,220,255,.55)';
  ctx2d.font = '11px system-ui, sans-serif';
  const stepMs = totalMs > 240000 ? 60000 : totalMs > 90000 ? 30000 : 15000;
  for (let ms = 0; ms <= totalMs; ms += stepMs) {
    const x = xOf(ms);
    ctx2d.fillRect(x, padTop - 6, 1, H - padTop - padBottom + 2);
    ctx2d.fillText(fmtDuration(ms) || '0:00', Math.min(W - 34, x + 3), 13);
  }

  const laneH = (H - padTop - padBottom - 18) / 2;
  const spanByIdx = spans;
  tracks.forEach((t, i) => {
    const span = spanByIdx[i];
    if (!span) return;
    const lane = i % 2; // 双轨：偶数轨上行、奇数轨下行
    const baseY = padTop + 18 + lane * (laneH + 6);
    const mid = baseY + laneH / 2;
    const x0 = xOf(span.start), x1 = xOf(span.end);
    const color = lane === 0 ? '124,58,237' : '34,211,238';
    // 轨道底
    ctx2d.fillStyle = `rgba(${color},0.07)`;
    ctx2d.fillRect(x0, baseY, Math.max(2, x1 - x0), laneH);
    ctx2d.strokeStyle = `rgba(${color},0.35)`;
    ctx2d.strokeRect(x0 + .5, baseY + .5, Math.max(2, x1 - x0) - 1, laneH - 1);
    // 波形镜像柱
    const peaks = t.peaks || [];
    if (peaks.length) {
      const bars = Math.max(8, Math.min(peaks.length, Math.round((x1 - x0) / 2)));
      ctx2d.fillStyle = `rgba(${color},0.9)`;
      for (let b = 0; b < bars; b++) {
        const p = peaks[Math.floor(b / bars * peaks.length)] || 0;
        const bh = Math.max(1, (p / 100) * (laneH / 2 - 5));
        const x = x0 + (b / bars) * (x1 - x0);
        const bw = Math.max(1, (x1 - x0) / bars - 0.6);
        ctx2d.fillRect(x, mid - bh, bw, bh * 2);
      }
    } else {
      ctx2d.fillStyle = 'rgba(255,255,255,.35)';
      ctx2d.fillText((t.error ? '波形读取失败：' + t.error : '等待波形…'), x0 + 6, mid + 4);
    }
    // 轨道内的歌名（截断）
    const name = (t.name || '').replace(/\.[^.]+$/, '');
    ctx2d.fillStyle = 'rgba(255,255,255,.88)';
    ctx2d.font = '600 11px system-ui, sans-serif';
    const maxChars = Math.max(4, Math.floor((x1 - x0) / 12));
    ctx2d.fillText(Array.from(name).slice(0, maxChars).join('') + (Array.from(name).length > maxChars ? '…' : ''), x0 + 5, baseY + 13);
  });

  // 转场重叠高亮
  const { transition } = medleyFadeSeconds();
  if (fade > 0) {
    for (let i = 1; i < spans.length; i++) {
      const xs = xOf(spans[i].start), xe = xOf(spans[i].start + fade * 1000);
      const g = ctx2d.createLinearGradient(xs, 0, xe, 0);
      g.addColorStop(0, 'rgba(250,204,21,.08)');
      g.addColorStop(0.5, 'rgba(250,204,21,.38)');
      g.addColorStop(1, 'rgba(250,204,21,.08)');
      ctx2d.fillStyle = g;
      ctx2d.fillRect(xs, padTop + 16, Math.max(2, xe - xs), H - padTop - padBottom - 16);
      ctx2d.fillStyle = 'rgba(253,224,71,.95)';
      ctx2d.font = '10px system-ui, sans-serif';
      ctx2d.fillText(transitionLabel(transition), Math.min(W - 64, xs + 3), padTop + 30);
    }
  }

  // 播放指针
  if (playRatio != null) {
    const px = padX + Math.max(0, Math.min(1, playRatio)) * usable;
    ctx2d.fillStyle = '#f472b6';
    ctx2d.fillRect(px - 1, padTop - 6, 2, H - padTop - padBottom + 6);
  }
}

async function fetchMedleyBuffer(ctx, id) {
  if (audioBufferCache.has(id)) return audioBufferCache.get(id);
  const res = await fetch('/api/library/' + id + '/file');
  if (!res.ok) throw new Error('读取歌曲失败 HTTP ' + res.status);
  const ab = await res.arrayBuffer();
  const buf = await ctx.decodeAudioData(ab);
  audioBufferCache.set(id, buf);
  return buf;
}

async function startMedleyPreview() {
  const ids = medleySelected();
  if (ids.length < 2) return toast('至少勾选 2 首歌曲');
  const btn = $('btnMedleyPreview');
  btn.disabled = true;
  stopMedleyPreview();
  $('medleyPreviewTime').textContent = '正在解码音频，准备试听…';
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('当前浏览器不支持 Web Audio');
    if (!preview.ctx) preview.ctx = new AC();
    const ctx = preview.ctx;
    if (ctx.state === 'suspended') await ctx.resume();
    // 试听最多同时解码 8 首，避免内存过大
    const useIds = ids.slice(0, 8);
    const buffers = [];
    for (const id of useIds) buffers.push(await fetchMedleyBuffer(ctx, id));
    const { fade } = medleyFadeSeconds();
    const d = Math.max(0, Math.min(fade || 0, 8));
    const t0 = ctx.currentTime + 0.12;
    let cursor = t0;
    const nodes = [];
    const spans = [];
    for (let i = 0; i < buffers.length; i++) {
      const buf = buffers[i];
      const dur = buf.duration;
      const start = i === 0 ? t0 : Math.max(t0, cursor - d);
      const end = start + dur;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      if (d > 0 && i > 0) {
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(1, start + d);
      } else {
        gain.gain.setValueAtTime(1, start);
      }
      if (d > 0 && i < buffers.length - 1) {
        gain.gain.setValueAtTime(1, end - d);
        gain.gain.linearRampToValueAtTime(0.0001, end);
      }
      src.connect(gain).connect(ctx.destination);
      src.start(start);
      src.stop(end + 0.05);
      nodes.push(src);
      spans.push({ start, end, dur });
      cursor = end;
    }
    preview.nodes = nodes;
    preview.t0 = t0;
    preview.totalMs = Math.max(1, cursor - t0) * 1000;
    preview.playing = true;
    const tick = () => {
      if (!preview.playing) return;
      const now = preview.ctx.currentTime - preview.t0;
      if (now >= preview.totalMs / 1000) {
        stopMedleyPreview();
        $('medleyPreviewTime').textContent = '试听结束';
        return;
      }
      drawMedleyWave(Math.max(0, now * 1000 / preview.totalMs));
      $('medleyPreviewTime').textContent = '试听中 ' + fmtDuration(now * 1000) + ' / ' + fmtDuration(preview.totalMs);
      preview.raf = requestAnimationFrame(tick);
    };
    tick();
  } catch (e) {
    stopMedleyPreview();
    $('medleyPreviewTime').textContent = '试听失败：' + e.message;
    toast('实时试听失败：' + e.message);
  } finally { btn.disabled = false; }
}

function songStatus(s) {
  return s.status || (s.projectId ? 'recognized' : 'new');
}

function fmtDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (!total) return '';
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

async function api(path, opts) {
  async function send() {
    const res = await fetch(path, Object.assign({ credentials: 'same-origin' }, opts || {}));
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return { res, data: null, ct };
    let data = null;
    try { data = await res.json(); } catch (e) {}
    return { res, data, ct };
  }
  let got = await send();
  // 本地服务重启后 Token 会换新；旧页面重新拉取当前 HTML 拿新 Cookie 后自动重试一次
  if (got.res.status === 401 || (got.data && got.data.code === 'token')) {
    try { await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' }); } catch (e) {}
    got = await send();
    if (got.res.status === 401) {
      try { toast('本地会话已更新，请再操作一次'); } catch (e) {}
    }
  }
  if (got.data) return got.data;
  if (!got.ct.includes('application/json')) throw new Error('HTTP ' + got.res.status);
  throw new Error('本地服务返回异常');
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fmtSize(n) {
  const x = Number(n) || 0;
  if (x > 1024 * 1024 * 1024) return (x / 1024 / 1024 / 1024).toFixed(1) + ' GB';
  if (x > 1024 * 1024) return (x / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(x / 1024)) + ' KB';
}

function toast(msg) {
  const text = String(msg == null ? '' : msg);
  let k = 'info';
  if (/失败|错误|异常|无法|不能|不足|无效|不存在|未找到|未登录|拒绝|超时|请先|请选择|请输入|不支持/.test(text)) k = 'err';
  else if (/注意|警告|尚未|暂未|请稍候|可能|断开/.test(text)) k = 'warn';
  else if (/已保存|成功|完成|已刷新|已开启|已关闭|已恢复|已复制|已提交|已写入|已切换|已删除|已添加|已生成|已同步/.test(text)) k = 'ok';
  let t = document.getElementById('libToast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'libToast';
    document.body.appendChild(t);
  }
  const dur = k === 'err' ? 6000 : k === 'warn' ? 4600 : 3200;
  t.className = 'toast toast-' + k;
  t.textContent = text;
  t.title = '点击关闭';
  t.style.setProperty('--toast-dur', dur + 'ms');
  t.onclick = () => { t.classList.remove('show'); clearTimeout(toast._t); };
  void t.offsetWidth;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), dur);
}

async function loadStatus() {
  try {
    const st = await api('/api/status');
    $('homeCredits').textContent = Number((st.account || {}).credits || 0).toLocaleString();
  } catch {}
}

function showConfirmDialog(opts) {
  opts = opts || {};
  return new Promise(resolve => {
    const mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;z-index:99998;background:rgba(2,6,23,.62);display:flex;align-items:center;justify-content:center;padding:20px;';
    const card = document.createElement('div');
    card.style.cssText = 'width:min(440px,92vw);background:var(--surface,#141a2a);color:var(--text,#e5e7eb);border:1px solid var(--line,rgba(148,163,184,.3));border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.45);padding:20px;';
    card.innerHTML = `<div style="font-size:16px;font-weight:700;margin-bottom:10px">${escapeHtml(opts.title || '确认操作')}</div>
      <div style="font-size:13px;line-height:1.75;color:var(--muted,#cbd5e1);white-space:pre-line">${escapeHtml(opts.message || '')}</div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px">
        <button type="button" data-cf-cancel style="border:1px solid var(--line,rgba(148,163,184,.35));background:var(--surface-2,rgba(148,163,184,.12));color:var(--text,#e5e7eb);border-radius:7px;padding:8px 16px;font-size:13px;cursor:pointer">${escapeHtml(opts.cancelText || '取消')}</button>
        <button type="button" data-cf-ok style="border:1px solid ${opts.danger ? '#dc2626' : 'var(--accent,#6d5dfc)'};background:${opts.danger ? '#dc2626' : 'var(--accent,#6d5dfc)'};color:#fff;border-radius:7px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer">${escapeHtml(opts.confirmText || '确定')}</button>
      </div>`;
    let done = false;
    const finish = v => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey);
      mask.remove();
      resolve(v);
    };
    const onKey = e => {
      if (e.key === 'Escape') finish(false);
      else if (e.key === 'Enter') finish(true);
    };
    card.querySelector('[data-cf-cancel]').addEventListener('click', () => finish(false));
    card.querySelector('[data-cf-ok]').addEventListener('click', () => finish(true));
    mask.addEventListener('click', e => { if (e.target === mask) finish(false); });
    document.addEventListener('keydown', onKey);
    mask.appendChild(card);
    document.body.appendChild(mask);
    const okBtn = card.querySelector('[data-cf-ok]');
    if (okBtn && okBtn.focus) okBtn.focus();
  });
}

async function deleteLibrarySong(id, btn) {
  const song = songs.find(x => String(x.id) === String(id));
  if (!song) return;
  const ok = await showConfirmDialog({
    title: '删除曲库歌曲',
    message: `确定从曲库删除《${song.name}》吗？\n\n仅从曲库移除并清除该歌曲的识别缓存，不删除本地原始音频文件。\n删除后如果再次加入并重新识别，需要重新付费（扣除积分）。`,
    confirmText: '确认删除',
    cancelText: '取消',
    danger: true
  });
  if (!ok) return;
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/library/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!r.ok) throw new Error(r.error || '删除失败');
    selectedBatch.delete(id);
    medleyOrder = medleyOrder.filter(x => x !== id);
    toast('已删除：' + song.name);
    await loadSongs();
    if ($('panel-custom') && !$('panel-custom').hidden) await loadCustomLibs(true);
  } catch (e) {
    if (btn) btn.disabled = false;
    toast('删除失败：' + e.message);
  }
}

function rowHtml(s, withCheck = false, withDelete = false) {
  const status = songStatus(s);
  const bits = [s.ext || '', fmtSize(s.size), STATUS_TEXT[status] || status];
  if (s.synced) bits.splice(1, 0, '读盘同步');
  if (s.language) bits.push(LANG_TEXT[s.language] || s.language);
  if (s.style) bits.push(s.style);
  if (s.durationMs) bits.push(fmtDuration(s.durationMs));
  return `<div class="songRow" data-id="${s.id}" data-status="${status}">
    ${withCheck ? `<input type="checkbox" class="batchChk" value="${s.id}"${selectedBatch.has(s.id) ? ' checked' : ''} />` : ''}
    <span class="nm" title="${escapeHtml(s.path)}">${escapeHtml(s.title ? (s.artist && !/51mix|superdj/i.test(s.artist) ? `${s.title} · ${s.artist}` : s.title) : s.name)}</span>
    <span class="meta">${bits.join(' · ')}${s.projectId ? ' · 可打开工程' : ''}${s.lastError ? ' · ' + s.lastError : ''}</span>
    <button type="button" data-play="${s.id}">试听</button>
    <button type="button" data-convert="${s.id}">转格式</button>
    ${withDelete ? `<button type="button" data-del="${s.id}" style="color:#ef4444;border-color:rgba(239,68,68,.45)">删除</button>` : ''}
  </div>`;
}

function filteredSongs() {
  const q = ($('libSearch').value || '').trim().toLowerCase();
  const status = $('filterStatus').value;
  const language = $('filterLanguage').value;
  const style = $('filterStyle').value;
  return songs.filter(s => {
    if (q && !s.name.toLowerCase().includes(q) && !String(s.path || '').toLowerCase().includes(q) && !String(s.title || '').toLowerCase().includes(q) && !String(s.artist || '').toLowerCase().includes(q)) return false;
    if (status !== 'all' && songStatus(s) !== status) return false;
    if (language !== 'all' && (s.language || '') !== language) return false;
    if (style !== 'all' && (s.style || '未分类') !== style) return false;
    return true;
  });
}

function renderBatchResults() {
  const box = $('batchResults');
  if (!box) return;
  box.innerHTML = lastBatchResults.length ? lastBatchResults.map(x => {
    const song = songs.find(s => s.id === x.id);
    const name = (song && song.name) || x.id;
    if (!x.ok) return `<div class="songRow"><span class="nm">${name}</span><span class="meta">失败：${x.error || '未知错误'}</span></div>`;
    return `<div class="songRow">
      <span class="nm">${name}</span>
      <span class="meta">${x.lines || 0} 行 · ${x.cached ? '缓存命中，0 积分' : '扣 ' + (x.cost || 0) + ' 积分'} · ${fmtDuration(x.durationMs)}</span>
      ${x.projectId ? `<a href="/?project=${encodeURIComponent(x.projectId)}" target="_blank">打开工程</a>` : ''}
    </div>`;
  }).join('') : '';
}

function renderSongs() {
  const styleSel = $('filterStyle');
  const currentStyle = styleSel.value;
  const styles = [...new Set(songs.map(s => s.style || '未分类'))].sort((a, b) => a.localeCompare(b, 'zh'));
  styleSel.innerHTML = '<option value="all">全部风格</option>' +
    styles.map(x => `<option value="${x}">${x}</option>`).join('');
  styleSel.value = styles.includes(currentStyle) ? currentStyle : 'all';
  const list = filteredSongs();
  const pageCount = Math.max(1, Math.ceil(list.length / SONG_PAGE_SIZE));
  songPage = Math.min(pageCount, Math.max(1, songPage));
  const start = (songPage - 1) * SONG_PAGE_SIZE;
  const pageList = list.slice(start, start + SONG_PAGE_SIZE);
  $('libMeta').textContent = `共 ${songs.length} 首，当前显示 ${list.length} 首 · 第 ${songPage} / ${pageCount} 页`;
  $('songTable').innerHTML = pageList.length ? pageList.map(s => rowHtml(s, false, true)).join('') : '<div class="placeholderBox">没有匹配的歌曲，先扫描目录或调整筛选。</div>';
  const pager = $('libPager');
  if (pager) {
    pager.innerHTML = pageCount > 1
      ? `<button type="button" class="sm ghost" data-page="prev" ${songPage <= 1 ? 'disabled' : ''}>上一页</button>
         <span>${songPage} / ${pageCount}</span>
         <button type="button" class="sm ghost" data-page="next" ${songPage >= pageCount ? 'disabled' : ''}>下一页</button>`
      : '';
  }
  $('batchTable').innerHTML = list.length ? list.map(s => rowHtml(s, true)).join('') : '';
  $('medleyTable').innerHTML = list.length ? list.map(s => rowHtml(s, false).replace(
    '<span class="nm"', `<input type="checkbox" class="medleyChk" value="${s.id}" /><span class="nm"`
  )).join('') : '';
  $('convertSong').innerHTML = songs.length
    ? songs.map(s => `<option value="${s.id}">${s.name}</option>`).join('')
    : '<option value="">歌曲库为空</option>';
  $('sepSong').innerHTML = songs.length
    ? songs.map(s => `<option value="${s.id}">${s.name}</option>`).join('')
    : '<option value="">歌曲库为空</option>';
  // 风格候选（自动推断 + 已手动标记）
  const styleList = $('styleList');
  if (styleList) {
    styleList.innerHTML = [...new Set(['电音', '嘻哈', '流行', '摇滚', '民谣', '国潮', '爵士', 'R&B', '舞曲', ...songs.map(s => s.style).filter(Boolean)])]
      .map(x => `<option value="${escapeHtml(x)}"></option>`).join('');
  }
  const count = selectedBatch.size;
  $('btnBatch').disabled = !count;
  $('batchMsg').textContent = count ? `已选 ${count} 首，识别结果会写入工程` : '请先勾选歌曲';
  renderBatchResults();
}

const SCAN_ROOTS_KEY = 'yinshu.library.roots.v1';
let extDrives = [];
let extPrefs = { autoDetectExternal: true };
let extDrivesBusy = false;
let extLastScanAt = 0;
let extDrivesSig = '';
const extPageOpenedAt = Date.now();

function readLocalRoots() {
  try {
    const arr = JSON.parse(localStorage.getItem(SCAN_ROOTS_KEY) || '[]');
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch { return []; }
}
function applySavedRoots(roots, opts = {}) {
  const list = (Array.isArray(roots) ? roots : []).map(x => String(x || '').trim()).filter(Boolean);
  if (!list.length && !opts.allowEmpty) return;
  try { localStorage.setItem(SCAN_ROOTS_KEY, JSON.stringify(list)); } catch {}
  const input = $('scanRoot');
  if (input && !input.value.trim() && list.length) input.value = list[list.length - 1];
  const dl = $('scanRootList');
  if (dl) dl.innerHTML = list.map(r => `<option value="${escapeHtml(r)}"></option>`).join('');
  const meta = $('libMeta');
  if (meta && list.length && !songs.length) meta.textContent = '已记住曲库目录：' + list.join('；');
}
async function rememberScanRoot(raw) {
  const root = String(raw || '').trim();
  if (!root) return;
  try {
    const r = await api('/api/library/roots', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root })
    });
    if (r && r.ok && Array.isArray(r.roots)) applySavedRoots(r.roots);
  } catch {}
}

function fmtDriveBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return (i >= 3 ? x.toFixed(1) : Math.round(x)) + ' ' + units[i];
}
function renderExternalDrives() {
  const box = $('driveList');
  const allBtn = $('btnScanAllDrives');
  if (allBtn) { allBtn.hidden = !extDrives.length; allBtn.disabled = extDrivesBusy; }
  if (!box) return;
  if (!extDrives.length) {
    box.innerHTML = '<div class="extDriveEmpty">未检测到外接 U 盘 / 移动硬盘。插上设备后会自动识别并扫描（默认开启）；也可以点「重新检测外接设备」。</div>';
    return;
  }
  box.innerHTML = extDrives.map(d => {
    const p = String(d.path || '');
    const title = d.label || d.name || p;
    const kind = d.kind === 'removable' ? 'U盘 / 可移动磁盘' : '外接硬盘';
    const sizeText = d.sizeText || fmtDriveBytes(d.size);
    const meta = [
      p, kind,
      d.model && d.model !== title ? d.model : '',
      d.bus ? d.bus + ' 接口' : '',
      sizeText ? '容量 ' + sizeText : '',
      d.freeText ? '可用 ' + d.freeText : '',
      d.count != null ? '已收录 ' + d.count + ' 首' : ''
    ].filter(Boolean).join(' · ');
    return '<div class="extDriveRow">' +
      '<div class="grow"><b title="' + escapeHtml(title) + '">' + escapeHtml(title) + '</b><small title="' + escapeHtml(meta) + '">' + escapeHtml(meta) + '</small></div>' +
      (d.count ? '<span class="extDriveTag">曲库已有 ' + escapeHtml(String(d.count)) + ' 首</span>' : '') +
      '<button class="' + (d.count ? 'ghost' : 'purple') + '" type="button" data-drive-scan="' + escapeHtml(p) + '"' + (extDrivesBusy ? ' disabled' : '') + '>' + (d.count ? '重新扫描' : '扫描此盘') + '</button>' +
      '</div>';
  }).join('');
}
function updateExternalDriveMsg(extra) {
  const msg = $('driveMsg');
  if (!msg) return;
  if (extra) { msg.textContent = extra; return; }
  if (!extDrives.length) { msg.textContent = ''; return; }
  msg.textContent = '检测到 ' + extDrives.length + ' 个外接设备：' + extDrives.map(d => d.label || d.path).join('、') + (extPrefs.autoDetectExternal !== false ? '（已开启自动扫描）' : '（自动扫描已关闭，可手动扫描）');
}
async function loadExternalDrives(opts = {}) {
  try {
    const r = await api('/api/library/drives' + (opts.refresh ? '?refresh=1' : ''));
    if (!r || r.ok === false) {
      if ($('driveList')) $('driveList').innerHTML = '<div class="extDriveEmpty">外接设备检测失败：' + escapeHtml((r && r.error) || '未知错误') + '</div>';
      return;
    }
    extPrefs = r.prefs || { autoDetectExternal: true };
    const cb = $('autoExternalDetect');
    if (cb) cb.checked = extPrefs.autoDetectExternal !== false;
    extDrives = Array.isArray(r.drives) ? r.drives : [];
    const sig = JSON.stringify(extDrives.map(d => [d.path, d.label, d.count, d.lastScannedAt, d.inRoots]));
    if (sig !== extDrivesSig) { extDrivesSig = sig; renderExternalDrives(); updateExternalDriveMsg(); }
    else if (opts.forceMsg) updateExternalDriveMsg();
    const ls = r.lastScan;
    if (ls && Number(ls.at || 0) > extLastScanAt) {
      const firstSeen = !extLastScanAt;
      const scanAt = Number(ls.at) || 0;
      extLastScanAt = scanAt;
      if (!firstSeen || scanAt >= extPageOpenedAt - 500) {
        if (ls.ok) {
          if (!opts.silentScan) {
            const text = (ls.auto ? '自动检测到外接设备「' : '已扫描外接设备「') + (ls.label || ls.path) + '」：发现 ' + (ls.scanned || 0) + ' 个音频文件，新增 ' + (ls.added || 0) + ' 首。';
            $('libMeta').textContent = text;
            toast((ls.auto ? '已自动扫描外接设备：' : '已扫描：') + (ls.label || ls.path) + '，新增 ' + (ls.added || 0) + ' 首');
          }
          await loadSongs();
        } else if (ls.error) {
          $('libMeta').textContent = '外接设备「' + (ls.label || ls.path) + '」扫描失败：' + ls.error;
        }
      }
    }
    if (r.error) updateExternalDriveMsg('外接设备检测提示：' + r.error);
  } catch (e) {
    if ($('driveList') && !extDrives.length) $('driveList').innerHTML = '<div class="extDriveEmpty">外接设备检测失败：' + escapeHtml(e.message || '网络错误') + '</div>';
  }
}
async function scanExternalDrives(payload, btn) {
  if (extDrivesBusy) return;
  extDrivesBusy = true;
  if (btn) btn.disabled = true;
  renderExternalDrives();
  $('libMeta').textContent = '正在扫描外接设备…';
  try {
    const r = await api('/api/library/drives/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {})
    });
    if (r && r.ok === false) throw new Error(r.error || '扫描失败');
    if (r && r.lastScan) extLastScanAt = Number(r.lastScan.at) || extLastScanAt;
    const results = (r && Array.isArray(r.results)) ? r.results : [];
    if (!results.length) {
      const msg = (r && r.message) || '未检测到外接 U 盘 / 移动硬盘';
      $('libMeta').textContent = msg;
      toast(msg);
    } else {
      const okList = results.filter(x => x.ok);
      const errList = results.filter(x => !x.ok);
      const msg = '外接设备扫描完成：发现 ' + (r.scanned || 0) + ' 个音频文件，新增 ' + (r.added || 0) + ' 首' +
        (errList.length ? '；' + errList.length + ' 个设备扫描失败（' + errList.map(x => (x.label || x.path) + '：' + (x.error || '失败')).join('；') + '）' : '');
      $('libMeta').textContent = msg;
      toast(results.length === 1 && okList.length ? ('已扫描「' + (okList[0].label || okList[0].path) + '」，新增 ' + (okList[0].added || 0) + ' 首') : '外接设备扫描完成，新增 ' + (r.added || 0) + ' 首');
    }
    await loadSongs();
    await loadExternalDrives({ silentScan: true, forceMsg: true });
  } catch (e) {
    $('libMeta').textContent = '外接设备扫描失败：' + e.message;
    toast(e.message);
  } finally {
    extDrivesBusy = false;
    renderExternalDrives();
  }
}
async function toggleAutoExternalDetect(checked) {
  try {
    const r = await api('/api/library/scan-prefs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoDetectExternal: !!checked })
    });
    if (r && r.ok) {
      extPrefs = r.prefs || extPrefs;
      toast(extPrefs.autoDetectExternal !== false ? '已开启：插入 U 盘 / 移动硬盘后自动检测并扫描进曲库' : '已关闭外接设备自动检测（仍可手动扫描）');
      updateExternalDriveMsg();
      if (extPrefs.autoDetectExternal !== false) setTimeout(() => { loadExternalDrives({}); }, 600);
    }
  } catch (e) { toast('保存设置失败：' + e.message); }
  const cb = $('autoExternalDetect');
  if (cb) cb.checked = extPrefs.autoDetectExternal !== false;
}

async function loadSongs() {
  try {
    const r = await api('/api/library');
    songs = r.songs || [];
    applySavedRoots(Array.isArray(r.roots) ? r.roots : readLocalRoots());
    renderSongs();
    if ($('panel-custom') && !$('panel-custom').hidden) { renderCustomAll(); renderCustomSelected(); }
  } catch (e) { toast(e.message); }
}

let previewDebounce = 0;
function scheduleMedleyPreview() {
  clearTimeout(previewDebounce);
  previewDebounce = setTimeout(refreshMedleyPreview, 220);
}

async function loadTransitions() {
  try {
    const r = await api('/api/medley/transitions');
    medleyTransitions = r.transitions || [];
    const sel = $('medleyTransition');
    if (sel) {
      const cur = sel.value;
      sel.innerHTML = '<option value="">转场 · 跟随淡化设置</option>' +
        medleyTransitions.map(t => `<option value="${t.id}" title="${escapeHtml(t.desc)}">${escapeHtml(t.label)} · ${escapeHtml(t.desc)}</option>`).join('');
      sel.value = medleyTransitions.some(t => t.id === cur) ? cur : '';
    }
  } catch {}
}

async function writeSeratoCrate() {
  const ids = [...selectedBatch];
  const btn = $('btnSeratoCrate');
  btn.disabled = true;
  try {
    const r = await api('/api/library/serato-crate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    if (!r.ok) throw new Error(r.error || '导出失败');
    toast(`已导出 .crate 文件（${r.count} 首）；这不是写入 Serato SQLite 曲库，是否显示以重启后 Serato 实际导入为准`);
    const rejectedText = Array.isArray(r.rejected) && r.rejected.length
      ? ` · 跳过 ${r.rejected.length} 首未通过识别校验`
      : '';
    $('libMeta').textContent = `已导出 ${r.crateName}（${r.count} 首）→ ${r.written ? r.written[0].file : ''}${rejectedText} · ${r.note || ''}`;
    await loadSongs();
  } catch (e) { toast('导出 Serato crate 文件失败：' + e.message); }
  finally { btn.disabled = false; }
}

async function applyBatchMeta() {
  const ids = [...selectedBatch];
  if (!ids.length) return toast('请先勾选歌曲');
  const style = ($('batchStyle').value || '').trim();
  const language = $('batchLanguage').value;
  if (!style && !language) return toast('请填写风格或选择语言');
  const payload = { ids };
  if (style) payload.style = style;
  if (language) payload.language = language;
  try {
    const r = await api('/api/library/meta', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error(r.error || '更新失败');
    toast(`已更新 ${r.updated} 首歌曲的风格 / 语言`);
    await loadSongs();
  } catch (e) { toast(e.message); }
}

async function loadHistory() {
  const q = ($('historySearch').value || '').trim();
  try {
    const r = await api('/api/recognition-history?q=' + encodeURIComponent(q));
    const items = r.items || [];
    $('historyMeta').textContent = q
      ? `匹配 ${items.length} 条识别记录`
      : `共 ${items.length} 条识别记录 · 按内容哈希归并`;
    $('historyTable').innerHTML = items.length ? items.map(x => {
      const date = new Date(x.createdAt).toLocaleString();
      const sourceText = { upload: '上传', live: '现场', library: '曲库', history: '历史' }[x.source] || x.source;
      return `<div class="songRow">
        <span class="nm" title="${x.sha256}">${x.name}</span>
        <span class="meta">${sourceText} · ${LANG_TEXT[x.language] || x.language || '未标语言'} · ${x.lineCount} 行 · ${fmtDuration(x.durationMs)} · ${x.cached ? '缓存' : '实识别'} · ${date} · ${x.sha256.slice(0, 12)}</span>
        <button type="button" data-reuse-history="${x.id}">复用建工程</button>
        ${x.projectId ? `<a href="/?project=${encodeURIComponent(x.projectId)}" target="_blank">打开工程</a>` : ''}
      </div>`;
    }).join('') : '<div class="placeholderBox">还没有识别历史，上传或批量识别后会出现在这里。</div>';
  } catch (e) { toast(e.message); }
}

async function reuseHistory(id) {
  try {
    const r = await api('/api/recognition-history/reuse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    if (!r.ok) throw new Error(r.error || '复用失败');
    toast('已复用缓存，正在打开工程');
    if (window.self !== window.top) {
      window.parent.postMessage({ type: 'yinshu:navigate', href: r.projectUrl }, location.origin);
    } else {
      window.open(r.projectUrl, '_blank');
    }
    await loadHistory();
  } catch (e) { toast(e.message); }
}

async function scan() {
  const root = $('scanRoot').value.trim();
  if (!root) return toast('请输入音乐文件夹绝对路径');
  $('btnScan').disabled = true;
  try {
    const r = await api('/api/library/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root })
    });
    if (r.ok === false) throw new Error(r.error || '扫描失败');
    if (Array.isArray(r.roots)) applySavedRoots(r.roots);
    toast(`扫描 ${r.scanned} 个文件，新增 ${r.added} 首；已记住目录，下次无需重复填写`);
    await loadSongs();
  } catch (e) { toast(e.message); }
  finally { $('btnScan').disabled = false; }
}

function playSong(id) {
  const s = songs.find(x => x.id === id);
  if (!s) return;
  const a = new Audio('/api/library/' + id + '/file');
  a.play().catch(() => toast('浏览器无法播放该格式'));
  toast('试听：' + s.name);
}

async function batchRecognize() {
  const ids = [...selectedBatch];
  if (!ids.length) return toast('请先勾选歌曲');
  $('btnBatch').disabled = true;
  $('batchMsg').textContent = `正在识别 ${ids.length} 首…`;
  lastBatchResults = [];
  renderBatchResults();
  try {
    const r = await api('/api/library/batch-recognize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    if (r.ok === false && !(Array.isArray(r.results) && r.results.length)) {
      throw new Error(r.error || '识别失败');
    }
    lastBatchResults = r.results || [];
    const ok = lastBatchResults.filter(x => x.ok).length;
    $('batchMsg').textContent = `完成：成功 ${ok} / ${ids.length}`;
    toast(`批量识别完成：成功 ${ok} 首`);
    selectedBatch.clear();
    await loadSongs();
    await loadStatus();
  } catch (e) { toast(e.message); }
  finally { $('btnBatch').disabled = !selectedBatch.size; }
}

async function startConvert(id) {
  const songId = id || $('convertSong').value;
  const localPath = ($('convertPath').value || '').trim();
  if (!songId && !localPath) return toast('请选择歌曲或填写本地文件路径');
  const format = $('convertFormat').value;
  try {
    const payload = localPath ? { path: localPath, format, title: localPath.split(/[\\/]/).pop() } : { id: songId, format };
    const r = await api('/api/convert', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error(r.error || '转换失败');
    toast('转换任务已开始');
    await loadConvertJobs();
    if (!convertTimer) convertTimer = setInterval(loadConvertJobs, 1000);
  } catch (e) { toast(e.message); }
}

async function loadConvertJobs() {
  if (document.hidden) return;
  try {
    const r = await api('/api/convert');
    const jobs = r.jobs || [];
    $('convertJobs').innerHTML = jobs.length ? jobs.map(j => {
      const done = j.status === 'done';
      return `<div class="songRow">
        <span class="nm">${j.title || j.source}</span>
        <span class="meta">${j.decodedFrom === 'ncm' ? '.ncm 解密 · ' : ''}${j.format} · ${j.status} · ${done ? fmtSize(j.size) : ''}</span>
        ${done ? `<a href="/api/convert/${j.id}/file">下载</a>` : ''}
      </div>`;
    }).join('') : '<div class="placeholderBox">还没有转换任务。</div>';
    if (jobs.every(j => j.status !== 'running')) {
      clearInterval(convertTimer); convertTimer = null;
    }
  } catch {}
}

async function startMedley() {
  const ids = medleySelected();
  if (ids.length < 2) return toast('至少勾选 2 首歌曲');
  const btn = $('btnMedley');
  btn.disabled = true;
  if ($('medleySort').value) $('medleyAnalysis').textContent = '正在分析 BPM / 调性并排序，首次分析会慢一些…';
  try {
    const transition = $('medleyTransition') ? $('medleyTransition').value : '';
    const r = await api('/api/medley', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids,
        crossfade: Number($('medleyCrossfade').value) || 0,
        pro: !!$('medleySort').value || $('medleyLufs').checked,
        sort: $('medleySort').value,
        curve: $('medleyCurve').value,
        transition,
        format: $('medleyFormat') ? $('medleyFormat').value : 'mp3',
        lufs: $('medleyLufs').checked ? -14 : false
      })
    });
    if (!r.ok) throw new Error(r.error || '串烧失败');
    if (r.analysis) {
      $('medleyAnalysis').innerHTML = '已分析：' + r.analysis.map(x =>
        `${escapeHtml(x.name)} · ${x.bpm || '--'} BPM · ${x.key || '--'} ${x.camelot ? '(' + x.camelot + ')' : ''} · 能量 ${x.energy ?? '--'}`
      ).join('　|　');
    }
    toast('串烧任务已开始');
    await loadMedleyJobs();
    if (!medleyTimer) medleyTimer = setInterval(loadMedleyJobs, 1000);
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; }
}

async function analyzeMedley() {
  const ids = medleySelected();
  if (!ids.length) return toast('先勾选歌曲');
  const box = $('medleyAnalysis');
  box.textContent = `正在分析 ${ids.length} 首歌曲的 BPM / 调性…`;
  const btn = $('btnAnalyze');
  btn.disabled = true;
  try {
    const r = await api('/api/medley/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    if (!r.ok) throw new Error(r.error || '分析失败');
    window.__medleyAnalysis = r.tracks;
    box.innerHTML = r.tracks.map(x => x.ok
      ? `<div>${escapeHtml(x.name)} · <b>${x.bpm || '--'} BPM</b> · ${x.key || '--'} ${x.camelot ? '(' + x.camelot + ')' : ''} · 能量 ${x.energy ?? '--'}${x.cached ? ' · 缓存' : ''}</div>`
      : `<div>${escapeHtml(x.name)} · 分析失败：${escapeHtml(x.error)}</div>`
    ).join('');
  } catch (e) {
    box.textContent = '分析失败：' + e.message;
  } finally { btn.disabled = false; }
}

async function loadMedleyJobs() {
  if (document.hidden) return;
  try {
    const r = await api('/api/medley');
    const jobs = r.jobs || [];
    $('medleyJobs').innerHTML = jobs.length ? jobs.map(j => {
      const done = j.status === 'done';
      const allProject = Array.isArray(j.projectIds) && j.projectIds.length === j.count && j.projectIds.every(Boolean);
      const v = medleyVideos.get(j.id);
      let extra = '';
      if (done) {
        extra = `<a href="/api/medley/${j.id}/file">下载音频</a>`;
        if (allProject) {
          extra += ` <a href="/api/medley/${j.id}/lyrics">下载歌词</a>`;
          if (!v) extra += ` <button type="button" data-medley-video="${j.id}">生成歌词视频</button>`;
          else if (v.status === 'done') extra += ` <a href="/api/export/${v.exportId}/file">下载视频</a>`;
          else if (v.status === 'failed') extra += ` <span class="muted">视频失败：${v.error || ''}</span>`;
          else extra += ` <span class="muted">视频渲染中…</span>`;
        } else {
          extra += ' <span class="muted">未识别歌曲，只能导出音频</span>';
        }
      }
      return `<div class="songRow">
        <span class="nm">${j.title}</span>
        <span class="meta">${j.count} 首 · ${j.status}${done ? ' · ' + fmtSize(j.size) : ''}</span>
        ${extra}
      </div>`;
    }).join('') : '';
    if (jobs.every(j => j.status !== 'running')) {
      clearInterval(medleyTimer); medleyTimer = null;
    }
  } catch {}
}

async function startMedleyVideo(jobId) {
  try {
    medleyVideos.set(jobId, { status: 'rendering' });
    await loadMedleyJobs();
    const r = await api(`/api/medley/${jobId}/video`, { method: 'POST' });
    if (!r.ok) throw new Error(r.error || '视频任务创建失败');
    medleyVideos.set(jobId, { status: 'rendering', exportId: r.exportId });
    pollMedleyVideo(jobId, r.exportId);
  } catch (e) {
    medleyVideos.set(jobId, { status: 'failed', error: e.message });
    toast(e.message);
    await loadMedleyJobs();
  }
}

function pollMedleyVideo(jobId, exportId) {
  const tick = async () => {
    try {
      const r = await api(`/api/export/${exportId}`);
      const j = r.job || r;
      if (j.status === 'done') {
        medleyVideos.set(jobId, { status: 'done', exportId });
        await loadMedleyJobs();
        return;
      }
      if (j.status === 'failed' || j.status === 'cancelled') {
        medleyVideos.set(jobId, { status: 'failed', error: j.error || '已取消' });
        await loadMedleyJobs();
        return;
      }
      medleyVideos.set(jobId, { status: 'rendering', exportId });
      setTimeout(tick, 1000);
    } catch {
      setTimeout(tick, 1500);
    }
  };
  tick();
}

let sepEngine = null;
function renderSepEngine(engine) {
  sepEngine = engine || null;
  const el = $('sepEngineMeta');
  if (!el) return;
  if (engine && engine.available) {
    const mins = Math.round((Number(engine.maxSeconds) || 600) / 60);
    el.innerHTML = '<span class="sepEngineOk">● 本地 AI 分轨已就绪</span> · 纯本机离线处理 · 免费使用，不限次数' +
      ' · 输出 MP3 / WAV / FLAC · 单曲最长 ' + mins + ' 分钟';
  } else {
    el.innerHTML = '<span class="sepEngineBad">● 本地 AI 分轨不可用</span> · ' +
      escapeHtml((engine && engine.error) || '请检查本地 AI 分轨运行环境');
  }
}

async function startSeparate(mode) {
  const id = $('sepSong').value;
  if (!id) return toast('先扫描歌曲库');
  const btn = $('btnSepAll');
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/separate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, mode: mode || 'instrumental', format: ($('sepFormat') && $('sepFormat').value) || 'mp3' })
    });
    if (r.engine) renderSepEngine(r.engine);
    if (!r.ok) throw new Error(r.error || '分离失败');
    toast(r.job && r.job.cached ? '已复用本机分离缓存' : '本地 AI 分轨已开始，请稍候…');
    await loadSeparateJobs();
    if (!startSeparate._timer) startSeparate._timer = setInterval(loadSeparateJobs, 1200);
  } catch (e) { toast(e.message); }
  finally { if (btn) btn.disabled = false; }
}

async function cancelSeparate(id, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/separate/' + encodeURIComponent(id) + '/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    if (!r.ok) throw new Error(r.error || '取消失败');
    toast('已取消本地分离任务');
    await loadSeparateJobs();
  } catch (e) {
    toast('取消失败：' + e.message);
    if (btn) btn.disabled = false;
  }
}

async function loadSeparateJobs() {
  if (document.hidden) return;
  try {
    const r = await api('/api/separate');
    if (r.engine) renderSepEngine(r.engine);
    const jobs = r.jobs || [];
    const fmtName = f => ({ mp3: 'MP3 320k', wav: 'WAV 16bit', flac: 'FLAC' }[(f || 'mp3').toLowerCase()] || String(f || 'mp3').toUpperCase());
    const modeLabel = m => ({ vocal: '人声', instrumental: '伴奏', drums: '鼓点' }[m] || m);
    $('sepJobs').innerHTML = jobs.length ? jobs.map(j => {
      const fmt = (j.format || 'mp3').toLowerCase();
      const fmtText = fmtName(fmt);
      const done = j.status === 'done';
      const running = j.status === 'running' || j.status === 'queued';
      const cancelled = j.status === 'cancelled';
      const pct = Math.max(0, Math.min(100, Number(j.progress) || 0));
      const statusLabel = running ? `AI 分离中 ${Math.round(pct)}%` : done ? '已完成' : cancelled ? '已取消' : '失败';
      const detail = running ? (j.stage || '准备中…') : done ? (j.stage || '完成') : (j.error || j.stage || 'AI 分离失败');
      const curMode = ['vocal', 'instrumental', 'drums'].includes(j.mode) ? j.mode : 'instrumental';
      const safeName = String(j.name || 'audio').replace(/[\\/:*?"<>|]/g, '_');
      const fileSize = m => fmtSize(j.files && j.files[m] ? j.files[m].size : 0);
      const downloads = ['vocal', 'instrumental', 'drums'].map(m =>
        `<a href="/api/separate/${encodeURIComponent(j.id)}/file?mode=${m}&download=1" download="${escapeHtml(safeName + '_' + modeLabel(m) + '.' + fmt)}" data-no-embed-nav="1" data-sep-download="${m}">下载${modeLabel(m)} (${fileSize(m)})</a>`
      ).join('');
      return `<div class="sepJobRow" data-sep-job="${escapeHtml(j.id)}">
        <div class="sepJobTop">
          <span class="nm">${escapeHtml(j.name || '')}</span>
          <span class="meta">${escapeHtml(fmtText)} · ${statusLabel}${j.cached ? ' · 缓存' : ''}</span>
          ${running ? `<div class="sepProgress"><i style="width:${pct}%"></i></div>` : ''}
          <span class="sepSpacer"></span>
          ${running ? `<button type="button" data-sep-cancel="${escapeHtml(j.id)}">取消</button>` : ''}
        </div>
        ${running ? `<div class="meta" style="color:var(--muted,#a3b1c9);font-size:12px;">${escapeHtml(detail)}</div>` : ''}
        ${(!running && !done) ? `<div class="sepError">${escapeHtml(detail)}</div>` : ''}
        ${done ? `<div class="sepOutputs">
          <label>试听 <select data-sep-mode="${escapeHtml(j.id)}">
            <option value="vocal"${curMode === 'vocal' ? ' selected' : ''}>人声</option>
            <option value="instrumental"${curMode === 'instrumental' ? ' selected' : ''}>伴奏</option>
            <option value="drums"${curMode === 'drums' ? ' selected' : ''}>鼓点</option>
          </select></label>
          <audio controls preload="metadata" data-sep-audio="${escapeHtml(j.id)}" src="/api/separate/${encodeURIComponent(j.id)}/file?mode=${curMode}"></audio>
          ${downloads}
        </div>` : ''}
      </div>`;
    }).join('') : '<div class="placeholderBox">还没有分离任务。选择歌曲后点“一键 AI 分离”，会一次生成人声、伴奏、鼓点三轨。</div>';
    if (!jobs.some(j => j.status === 'running' || j.status === 'queued')) {
      clearInterval(startSeparate._timer); startSeparate._timer = null;
    }
  } catch (e) { $('sepJobs').textContent = '读取失败：' + e.message; }
}

async function loadDiagnostics() {
  const box = $('diagChecks');
  const meta = $('diagMeta');
  if (!box) return;
  meta.textContent = '正在检查运行环境…';
  box.innerHTML = '';
  try {
    const d = await api('/api/diagnostics');
    meta.textContent = `${d.ok ? '全部通过' : '有项目需要处理'} · Node ${d.runtime.node} · 内存 ${d.runtime.memoryMB} MB · 已运行 ${Math.round(d.runtime.uptimeSec / 60)} 分钟`;
    box.innerHTML = d.checks.map(c => `<div class="songRow"><div>${c.ok ? '🟢' : '🔴'} <b>${c.label}</b></div><div class="muted">${c.detail}</div></div>`).join('');
  } catch (e) {
    meta.textContent = '自检失败：' + e.message;
  }
}

function openMedleyStudio() {
  if (window.FanyuMedleyStudio304 && typeof window.FanyuMedleyStudio304.open === 'function') {
    try { window.FanyuMedleyStudio304.open(); } catch (e) { toast('打开串烧工坊失败：' + e.message); }
  } else {
    toast('串烧工坊脚本未加载，请按 Ctrl+F5 刷新页面重试');
  }
}
function switchTab(tab) {
  if (tab !== 'medley') {
    stopMedleyPreview();
    if (window.FanyuMedleyStudio304 && typeof window.FanyuMedleyStudio304.close === 'function') {
      try { window.FanyuMedleyStudio304.close(); } catch {}
    }
  }
  document.querySelectorAll('.libTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.libPanel').forEach(p => p.hidden = p.id !== 'panel-' + tab);
  if (tab === 'convert') loadConvertJobs();
  if (tab === 'medley') { loadMedleyJobs(); scheduleMedleyPreview(); setTimeout(openMedleyStudio, 80); }
  if (tab === 'history') loadHistory();
  if (tab === 'separate') loadSeparateJobs();
  if (tab === 'diagnostics') loadDiagnostics();
  if (tab === 'custom') { loadCustomLibs(true); setTimeout(() => { renderCustomAll(); renderCustomSelected(); }, 50); }
}

document.querySelectorAll('.libTabs button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
if ($('btnOpenMedleyStudio')) $('btnOpenMedleyStudio').addEventListener('click', openMedleyStudio);
document.addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) return deleteLibrarySong(del.dataset.del, del);
  const play = e.target.closest('[data-play]');
  if (play) return playSong(play.dataset.play);
  const conv = e.target.closest('[data-convert]');
  if (conv) { switchTab('convert'); $('convertSong').value = conv.dataset.convert; startConvert(conv.dataset.convert); }
  const mv = e.target.closest('[data-medley-video]');
  if (mv) return startMedleyVideo(mv.dataset.medleyVideo);
  const reuse = e.target.closest('[data-reuse-history]');
  if (reuse) return reuseHistory(reuse.dataset.reuseHistory);
  const sepCancel = e.target.closest('[data-sep-cancel]');
  if (sepCancel) return cancelSeparate(sepCancel.dataset.sepCancel, sepCancel);
});
document.addEventListener('change', e => {
  const sepMode = e.target.closest('[data-sep-mode]');
  if (sepMode) {
    const id = sepMode.dataset.sepMode;
    const audio = document.querySelector('[data-sep-audio="' + id + '"]');
    if (audio) {
      audio.pause();
      audio.src = '/api/separate/' + encodeURIComponent(id) + '/file?mode=' + encodeURIComponent(sepMode.value);
      audio.load();
    }
    return;
  }
  const mchk = e.target.closest('.medleyChk');
  if (mchk) { stopMedleyPreview(); scheduleMedleyPreview(); return; }
  const chk = e.target.closest('.batchChk');
  if (!chk) return;
  if (chk.checked) selectedBatch.add(chk.value);
  else selectedBatch.delete(chk.value);
  $('btnBatch').disabled = !selectedBatch.size;
  $('batchMsg').textContent = selectedBatch.size
    ? `已选 ${selectedBatch.size} 首，识别结果会写入工程`
    : '请先勾选歌曲';
});
$('btnSeratoCrate').addEventListener('click', writeSeratoCrate);
if ($('btnExportLog')) $('btnExportLog').addEventListener('click', () => {
  if (window.YinshuLogExport && typeof window.YinshuLogExport.run === 'function') {
    window.YinshuLogExport.run({ toast: (m, isErr) => toast(m, isErr ? 'err' : 'ok') });
    return;
  }
  const a = document.createElement('a'); a.href = '/api/diagnostics/bundle'; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
  toast('诊断包已开始下载');
});
$('btnBatchMeta').addEventListener('click', applyBatchMeta);
$('medleyTransition').addEventListener('change', () => { stopMedleyPreview(); scheduleMedleyPreview(); });
$('medleyCrossfade').addEventListener('change', () => { stopMedleyPreview(); scheduleMedleyPreview(); });
$('btnMedleyPreview').addEventListener('click', startMedleyPreview);
$('btnMedleyStop').addEventListener('click', () => { stopMedleyPreview(); $('medleyPreviewTime').textContent = '已停止试听'; scheduleMedleyPreview(); });
if ($('btnMedleyClear')) $('btnMedleyClear').addEventListener('click', () => {
  document.querySelectorAll('.medleyChk:checked').forEach(x => { x.checked = false; });
  medleyOrder = [];
  stopMedleyPreview();
  medleyWave = { ids: [], tracks: [], key: '' };
  renderMedleyArranger();
  refreshMedleyPreview();
  toast('已清空串烧编排台');
});
initMedleyArrangerDrag();
window.addEventListener('resize', () => { if (!$('medleyWaveWrap').hidden) drawMedleyWave(); });
if ($('btnSepAll')) $('btnSepAll').addEventListener('click', () => startSeparate('instrumental'));
$('btnScan').addEventListener('click', scan);
if ($('btnRefreshDrives')) $('btnRefreshDrives').addEventListener('click', async () => {
  const b = $('btnRefreshDrives');
  if (b) b.disabled = true;
  if ($('driveMsg')) $('driveMsg').textContent = '正在检测外接 U 盘 / 移动硬盘…';
  if ($('driveList')) $('driveList').innerHTML = '<div class="extDriveEmpty">正在检测外接 U 盘 / 移动硬盘…</div>';
  await loadExternalDrives({ refresh: true, forceMsg: true });
  if (b) b.disabled = false;
});
if ($('btnScanAllDrives')) $('btnScanAllDrives').addEventListener('click', () => scanExternalDrives({ all: true }, $('btnScanAllDrives')));
if ($('autoExternalDetect')) $('autoExternalDetect').addEventListener('change', e => toggleAutoExternalDetect(e.target.checked));
if ($('driveList')) $('driveList').addEventListener('click', e => {
  const btn = e.target.closest('[data-drive-scan]');
  if (!btn) return;
  scanExternalDrives({ path: btn.getAttribute('data-drive-scan') }, btn);
});
loadExternalDrives({});
setInterval(() => { if (!document.hidden) loadExternalDrives({}); }, 5000);
if ($('scanRoot')) $('scanRoot').addEventListener('change', e => { rememberScanRoot(e.target.value); });
applySavedRoots(readLocalRoots(), { allowEmpty: true });
$('btnRekordbox').addEventListener('click', () => {
  const ids = [...selectedBatch];
  const url = '/api/library/rekordbox.xml' + (ids.length ? '?ids=' + encodeURIComponent(ids.join(',')) : '');
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
  toast(ids.length ? `正在导出 ${ids.length} 首歌的 rekordbox XML` : '正在导出整库 rekordbox XML');
});
$('libSearch').addEventListener('input', () => { songPage = 1; renderSongs(); });
$('filterStatus').addEventListener('change', () => { songPage = 1; renderSongs(); });
$('filterLanguage').addEventListener('change', () => { songPage = 1; renderSongs(); });
$('filterStyle').addEventListener('change', () => { songPage = 1; renderSongs(); });
if ($('libPager')) $('libPager').addEventListener('click', e => {
  const b = e.target.closest('[data-page]');
  if (!b || b.disabled) return;
  songPage += b.dataset.page === 'next' ? 1 : -1;
  renderSongs();
});
$('btnBatchAll').addEventListener('click', () => {
  filteredSongs().forEach(s => selectedBatch.add(s.id));
  renderSongs();
});
$('btnBatchClear').addEventListener('click', () => {
  selectedBatch.clear();
  renderSongs();
});
$('btnBatch').addEventListener('click', batchRecognize);
$('btnMedley').addEventListener('click', startMedley);
$('btnAnalyze').addEventListener('click', analyzeMedley);
if ($('btnSepRefresh')) $('btnSepRefresh').addEventListener('click', loadSeparateJobs);
$('btnConvert').addEventListener('click', () => startConvert());

async function uploadNcmConvert(file) {
  if (!file) return;
  if (!/\.ncm$/i.test(file.name || '')) return toast('只支持网易云音乐 .ncm 文件');
  const format = $('convertFormat').value;
  toast('正在上传并解密 .ncm：' + file.name);
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch('/api/convert/upload?format=' + encodeURIComponent(format), { method: 'POST', body: fd });
    const r = await res.json();
    if (!r.ok) throw new Error(r.error || '转换失败');
    toast('NCM 已解密，正在转换为 ' + String(r.job.format || format).toUpperCase());
    await loadConvertJobs();
    if (!convertTimer) convertTimer = setInterval(loadConvertJobs, 1000);
  } catch (e) {
    toast('NCM 转换失败：' + e.message);
  }
}
$('btnConvertNcm').addEventListener('click', () => $('convertNcmFile').click());
$('convertNcmFile').addEventListener('change', async () => {
  const f = $('convertNcmFile').files && $('convertNcmFile').files[0];
  $('convertNcmFile').value = '';
  if (f) await uploadNcmConvert(f);
});
$('btnHistoryRefresh').addEventListener('click', loadHistory);
$('btnDiagRefresh').addEventListener('click', loadDiagnostics);
$('btnDiagBundle').addEventListener('click', () => {
  if (window.YinshuLogExport && typeof window.YinshuLogExport.run === 'function') {
    window.YinshuLogExport.run({ toast: (m, isErr) => toast(m, isErr ? 'err' : 'ok') });
    return;
  }
  $('diagResult').textContent = '正在打包脱敏诊断信息…';
  const a = document.createElement('a');
  a.href = '/api/diagnostics/bundle';
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => { $('diagResult').textContent = '诊断包已开始下载（不含 Key、音频和歌词正文）'; }, 600);
});
$('btnCleanTemp').addEventListener('click', async () => {
  const btn = $('btnCleanTemp');
  btn.disabled = true;
  try {
    const r = await api('/api/maintenance/clean', { method: 'POST' });
    $('diagResult').textContent = r.ok
      ? `已清理 ${r.removed} 项，释放 ${fmtSize(r.bytes)}；保留最近 2 小时内 ${r.kept} 项`
      : '清理失败：' + (r.error || '未知错误');
    await loadDiagnostics();
  } catch (e) {
    $('diagResult').textContent = '清理失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
});
$('historySearch').addEventListener('input', () => {
  clearTimeout(loadHistory._t);
  loadHistory._t = setTimeout(loadHistory, 300);
});
$('btnRecharge').addEventListener('click', async () => {
  const r = await api('/api/account/recharge', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packageId: 'p500' })
  });
  if (r.ok) { await loadStatus(); toast('充值成功'); }
});

/* ---------- 我的曲库：自建多个歌单，从全部曲库选歌 ---------- */
let customLibs = [];
let activeCustomId = '';
let customSongIds = [];

function customSongTitle(s) {
  return String((s && s.name) || '').replace(/\.[a-z0-9]{1,6}$/i, '') || '未命名歌曲';
}
function customSongById(id) { return songs.find(s => String(s.id) === String(id)); }
function renderCustomList() {
  const box = $('customLibList');
  if ($('customLibCount')) $('customLibCount').textContent = customLibs.length + ' 个';
  if (!box) return;
  if (!customLibs.length) {
    box.innerHTML = '<p class="libMeta">还没有自建曲库，先新建一个，再从全部曲库中勾选歌曲。</p>';
    return;
  }
  box.innerHTML = customLibs.map(lib => {
    const n = Array.isArray(lib.songIds) ? lib.songIds.length : 0;
    return `<button type="button" class="customLibItem${lib.id === activeCustomId ? ' active' : ''}" data-custom-lib="${lib.id}"><span><b>${escHtml(lib.name)}</b><br><small>${n} 首歌</small></span><span>›</span></button>`;
  }).join('');
}
function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderCustomAll() {
  const box = $('customLibAll');
  if (!box) return;
  if (!songs.length) { box.innerHTML = '<p class="libMeta">曲库为空，请先在「歌曲库」导入歌曲。</p>'; return; }
  const kw = String(($('customLibSearch') && $('customLibSearch').value) || '').trim().toLowerCase();
  const list = kw ? songs.filter(s => customSongTitle(s).toLowerCase().includes(kw)) : songs;
  if (!list.length) { box.innerHTML = '<p class="libMeta">没有匹配的歌曲。</p>'; return; }
  const picked = new Set(customSongIds);
  box.innerHTML = list.map(s => `<label class="customLibSong"><input type="checkbox" data-custom-song="${escHtml(s.id)}"${picked.has(String(s.id)) ? ' checked' : ''} /><b title="${escHtml(customSongTitle(s))}">${escHtml(customSongTitle(s))}</b><small>${s.status === 'recognized' ? '已识别' : '未识别'}</small></label>`).join('');
}
function renderCustomSelected() {
  const box = $('customLibSelected');
  if (!box) return;
  if ($('customLibSelCount')) $('customLibSelCount').textContent = customSongIds.length;
  if (!customSongIds.length) { box.innerHTML = '<p class="libMeta">未选择歌曲，在左侧勾选即可加入。</p>'; return; }
  box.innerHTML = customSongIds.map((id, i) => {
    const s = customSongById(id);
    return `<div class="customLibSong"><b>${i + 1}. ${escHtml(s ? customSongTitle(s) : '（歌曲已不在曲库）')}</b>` +
      `<button type="button" data-custom-up="${escHtml(id)}"${i === 0 ? ' disabled' : ''}>↑</button>` +
      `<button type="button" data-custom-down="${escHtml(id)}"${i === customSongIds.length - 1 ? ' disabled' : ''}>↓</button>` +
      `<button type="button" class="danger" data-custom-remove="${escHtml(id)}">×</button></div>`;
  }).join('');
}
function renderCustomEditor() {
  const active = customLibs.find(x => x.id === activeCustomId);
  if ($('customLibEditName')) $('customLibEditName').value = active ? active.name : '';
  if ($('btnCustomSave')) $('btnCustomSave').disabled = !active;
  if ($('btnCustomDelete')) $('btnCustomDelete').disabled = !active;
  if ($('customLibTip')) $('customLibTip').textContent = active ? `正在编辑「${active.name}」：从左侧全部曲库勾选歌曲，右侧可调整顺序，修改后点击保存曲库。` : '从左侧选择一个曲库进行编辑，或先在上方输入名称新建曲库。';
  renderCustomAll();
  renderCustomSelected();
}
function selectCustomLib(id) {
  const lib = customLibs.find(x => x.id === id);
  activeCustomId = lib ? lib.id : '';
  customSongIds = lib ? (lib.songIds || []).map(String) : [];
  renderCustomList(); renderCustomEditor();
}
async function loadCustomLibs(keepActive) {
  try {
    const r = await api('/api/library/custom');
    customLibs = Array.isArray(r.libraries) ? r.libraries : [];
    if (keepActive && customLibs.some(x => x.id === activeCustomId)) selectCustomLib(activeCustomId);
    else if (customLibs.length) selectCustomLib(customLibs[0].id);
    else { activeCustomId = ''; customSongIds = []; renderCustomList(); renderCustomEditor(); }
  } catch (e) { toast('读取我的曲库失败：' + e.message); }
}
async function createCustomLib() {
  const name = String(($('customLibNewName') && $('customLibNewName').value) || '').trim();
  if (!name) return toast('请先填写曲库名称');
  try {
    const r = await api('/api/library/custom', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, songIds: [] }) });
    if (!r.ok) throw new Error(r.error || '新建失败');
    if ($('customLibNewName')) $('customLibNewName').value = '';
    customLibs = r.libraries || customLibs;
    selectCustomLib(r.library.id);
    toast('已创建曲库：' + name);
  } catch (e) { toast('新建曲库失败：' + e.message); }
}
async function saveCustomLib() {
  const active = customLibs.find(x => x.id === activeCustomId);
  if (!active) return toast('请先选择或新建曲库');
  const name = String(($('customLibEditName') && $('customLibEditName').value) || '').trim();
  if (!name) return toast('曲库名称不能为空');
  try {
    const r = await api('/api/library/custom', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: active.id, name, songIds: customSongIds }) });
    if (!r.ok) throw new Error(r.error || '保存失败');
    customLibs = r.libraries || customLibs;
    activeCustomId = r.library.id;
    renderCustomList();
    toast('已保存曲库「' + name + '」，共 ' + customSongIds.length + ' 首歌');
  } catch (e) { toast('保存曲库失败：' + e.message); }
}
async function deleteCustomLib() {
  const active = customLibs.find(x => x.id === activeCustomId);
  if (!active) return;
  if (!confirm(`确定删除曲库「${active.name}」吗？删除后无法恢复（不会删除曲库中的原歌曲）。`)) return;
  try {
    const r = await api('/api/library/custom/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: active.id }) });
    if (!r.ok) throw new Error(r.error || '删除失败');
    customLibs = r.libraries || [];
    toast('已删除曲库：' + active.name);
    if (customLibs.length) selectCustomLib(customLibs[0].id);
    else { activeCustomId = ''; customSongIds = []; renderCustomList(); renderCustomEditor(); }
  } catch (e) { toast('删除曲库失败：' + e.message); }
}
if ($('btnCustomCreate')) $('btnCustomCreate').addEventListener('click', createCustomLib);
if ($('btnCustomSave')) $('btnCustomSave').addEventListener('click', saveCustomLib);
if ($('btnCustomDelete')) $('btnCustomDelete').addEventListener('click', deleteCustomLib);
if ($('customLibSearch')) $('customLibSearch').addEventListener('input', renderCustomAll);
if ($('customLibList')) $('customLibList').addEventListener('click', e => {
  const item = e.target.closest('[data-custom-lib]');
  if (item) selectCustomLib(item.dataset.customLib);
});
if ($('customLibAll')) $('customLibAll').addEventListener('change', e => {
  const cb = e.target.closest('[data-custom-song]');
  if (!cb) return;
  const id = String(cb.dataset.customSong);
  if (cb.checked) { if (!customSongIds.includes(id)) customSongIds.push(id); }
  else customSongIds = customSongIds.filter(x => x !== id);
  renderCustomAll(); renderCustomSelected();
});
if ($('customLibSelected')) $('customLibSelected').addEventListener('click', e => {
  const up = e.target.closest('[data-custom-up]');
  const dn = e.target.closest('[data-custom-down]');
  const rm = e.target.closest('[data-custom-remove]');
  if (rm) { customSongIds = customSongIds.filter(x => x !== rm.dataset.customRemove); }
  else if (up || dn) {
    const id = (up || dn).dataset.customUp || (up || dn).dataset.customDown;
    const i = customSongIds.indexOf(id), j = i + (up ? -1 : 1);
    if (i >= 0 && j >= 0 && j < customSongIds.length) { const t = customSongIds[i]; customSongIds[i] = customSongIds[j]; customSongIds[j] = t; }
  } else return;
  renderCustomAll(); renderCustomSelected();
});

const tab = new URLSearchParams(location.search).get('tab') || 'library';
switchTab(['library', 'songs', 'batch', 'history', 'medley', 'custom', 'convert', 'separate', 'diagnostics'].includes(tab) ? tab : 'library');
loadStatus();
loadTransitions();
loadSongs();
loadConvertJobs();
if (tab === 'history') loadHistory();
/* 供独立工具模块（曲库去重 / 批量编辑 / 智能歌单）复用当前选择与刷新逻辑 */
window.YinshuLibraryTools = { selectedBatch, reload: loadSongs, getSongs: () => songs, toast, escapeHtml, api };

