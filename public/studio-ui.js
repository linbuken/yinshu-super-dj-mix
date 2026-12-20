'use strict';
/* 制作台源软件对齐交互：资源页签 / 歌曲卡片 / 模板 / 现场歌词 / Serato 浮窗 */
(() => {
  const $ = id => document.getElementById(id);
  const toast = (msg, kind) => { try { window.toast ? window.toast(msg, kind) : console.log(msg); } catch {} };

  /* ---------- 资源页签 ---------- */
  const tabBtns = [...document.querySelectorAll('[data-resource-tab]')];
  const pages = [...document.querySelectorAll('[data-resource-page]')];
  function showResource(name, opts = {}) {
    if (!pages.some(p => p.dataset.resourcePage === name)) name = 'media';
    tabBtns.forEach(b => {
      const on = b.dataset.resourceTab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    pages.forEach(p => { p.hidden = p.dataset.resourcePage !== name; });
    try { localStorage.setItem('yinshu.studio.resource', name); } catch {}
    if (opts.focus) {
      const el = $(opts.focus);
      if (el) {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (p.tagName === 'DETAILS') p.open = true;
        }
        el.scrollIntoView({ block: 'nearest' });
        if (!el.disabled) el.focus();
      }
    }
  }
  tabBtns.forEach(b => b.addEventListener('click', () => showResource(b.dataset.resourceTab)));
  try {
    const saved = localStorage.getItem('yinshu.studio.resource');
    showResource(saved || 'media');
  } catch { showResource('media'); }

  /* 顶部流程条联动 */
  if ($('flowImport')) $('flowImport').addEventListener('click', () => showResource('media'));
  if ($('btnRun')) $('btnRun').addEventListener('click', () => showResource('lyrics'));
  if ($('btnReview')) $('btnReview').addEventListener('click', () => {
    showResource('lyrics');
    const lines = $('lines');
    if (lines) lines.scrollIntoView({ block: 'nearest' });
  });
  if ($('btnStageTop')) $('btnStageTop').addEventListener('click', () => showResource('lyrics'));

  function goOuter(href) {
    if (window.yinshuOpenView) return window.yinshuOpenView(href);
    location.href = href;
  }
  if ($('hubMyMaterials')) $('hubMyMaterials').addEventListener('click', () => goOuter('/live.html?nav=owned'));
  if ($('hubMall')) $('hubMall').addEventListener('click', () => goOuter('/live.html?nav=mall'));
  if ($('hubMediaImport')) $('hubMediaImport').addEventListener('click', () => $('file') && $('file').click());
  if ($('hubRecognize')) $('hubRecognize').addEventListener('click', () => {
    showResource('lyrics', { focus: $('btnRun') && !$('btnRun').disabled ? 'btnRun' : 'model' });
    if ($('btnRun') && !$('btnRun').disabled) $('btnRun').click();
  });

  /* 导入素材文件夹：首条音频作为当前音乐，视频/图片加入背景素材与时间轴 */
  if ($('hubImportFolder') && $('mediaFolderInput')) {
    $('hubImportFolder').addEventListener('click', () => $('mediaFolderInput').click());
    $('mediaFolderInput').addEventListener('change', async () => {
      const files = [...($('mediaFolderInput').files || [])];
      $('mediaFolderInput').value = '';
      if (!files.length) return;
      const audioRe = /\.(mp3|wav|flac|m4a|aac|ogg|opus|aiff?)$/i;
      const visualRe = /\.(mp4|mov|mkv|webm|m4v|jpe?g|png|webp|gif)$/i;
      const audio = files.find(f => audioRe.test(f.name) || /^audio\//.test(f.type));
      const visuals = files.filter(f => visualRe.test(f.name) || /^(video|image)\//.test(f.type));
      let used = 0;
      if (audio && typeof setFile === 'function') {
        try { setFile(audio); used++; } catch {}
      }
      if (visuals.length && typeof tlUploadFiles === 'function') {
        try { await tlUploadFiles(visuals, { addToTimeline: true }); used += visuals.length; } catch {}
      }
      if (used) toast(`已导入 ${used} 个素材` + (audio ? `，当前音乐：${audio.name}` : ''));
      else toast('文件夹里没有可用的音频、视频或图片');
    });
  }

  /* 背景排列：复用时间轴已有操作 */
  function mirrorArrange() {
    if ($('tlArrangeMode') && $('libArrangeMode')) $('tlArrangeMode').value = $('libArrangeMode').value;
    if ($('tlInterval') && $('libInterval')) $('tlInterval').value = $('libInterval').value || '10';
  }
  if ($('libArrangeMode') && $('tlArrangeMode')) $('libArrangeMode').addEventListener('change', mirrorArrange);
  if ($('libInterval') && $('tlInterval')) $('libInterval').addEventListener('change', mirrorArrange);
  if ($('libArrangeBtn')) $('libArrangeBtn').addEventListener('click', () => {
    mirrorArrange();
    if ($('btnTlArrange')) $('btnTlArrange').click();
    if ($('libArrangeStatus')) $('libArrangeStatus').textContent = '已按当前排列方式重排背景素材；音乐和歌词时间保持不变。';
  });
  if ($('libTileBtn')) $('libTileBtn').addEventListener('click', () => {
    mirrorArrange();
    if ($('btnTlTile')) $('btnTlTile').click();
    if ($('libArrangeStatus')) $('libArrangeStatus').textContent = '已循环铺满全曲；可在右侧背景时间轴微调片段。';
  });
  if ($('libTlImportBtn') && $('btnTlImport')) $('libTlImportBtn').addEventListener('click', () => $('btnTlImport').click());

  /* ---------- 歌词：定位 / 整理分句 / 现场歌词副本 ---------- */
  if ($('btnLocateLyric')) $('btnLocateLyric').addEventListener('click', () => {
    const active = document.querySelector('#lines .line.active, #lines .line.current, #lines .line.located, #lines .located');
    if (active) active.scrollIntoView({ block: 'center' });
    else if ($('lines')) $('lines').scrollIntoView({ block: 'nearest' });
    toast(active ? '已定位到当前播放歌词' : '当前没有正在播放的歌词行');
  });

  if ($('btnSplitPunct')) $('btnSplitPunct').addEventListener('click', async () => {
    try {
      if (typeof segModel === 'undefined' || !Array.isArray(segModel) || !segModel.length) return toast('还没有歌词，先识别或导入歌词');
      const next = [];
      let changed = 0;
      for (const seg of segModel) {
        const text = String(seg.text || '').trim();
        const mid = text.length >= 10 ? text.slice(0, -1).search(/[，,、。！？!?;；]\s*[^，,、。！？!?;；]/) : -1;
        if (mid >= 2 && mid <= text.length - 3) {
          const aText = text.slice(0, mid + 1).trim();
          const bText = text.slice(mid + 2).trim();
          if (aText && bText) {
            const total = Math.max(400, (seg.endMs || 0) - (seg.startMs || 0));
            const ratio = Math.min(0.8, Math.max(0.2, aText.length / (aText.length + bText.length)));
            const splitMs = Math.round((seg.startMs || 0) + total * ratio);
            next.push(Object.assign({}, seg, { endMs: splitMs, text: aText, words: [], tokens: undefined }));
            next.push(Object.assign({}, seg, { startMs: splitMs, text: bText, words: [], tokens: undefined }));
            changed++;
            continue;
          }
        }
        next.push(seg);
      }
      if (!changed) return toast('没有找到可按标点整理的长句');
      if (typeof pushUndo === 'function') pushUndo();
      segModel = next;
      if (typeof applyModel === 'function') await applyModel();
      toast(`已按标点整理 ${changed} 句歌词（可撤销）`);
    } catch (e) { toast('整理分句失败：' + e.message); }
  });

  function liveLyricKey() {
    let id = 'default';
    try { if (currentAudioId) id = currentAudioId; } catch {}
    if (id === 'default' && $('projName') && $('projName').value.trim()) id = 'name:' + $('projName').value.trim();
    return 'yinshu.studio.liveLyrics.' + id;
  }
  function readLiveLyric() {
    try { return JSON.parse(localStorage.getItem(liveLyricKey()) || 'null'); } catch { return null; }
  }
  function setLiveStatus(text) { if ($('liveLyricStatus')) $('liveLyricStatus').textContent = text; }

  if ($('btnSaveLiveLyrics')) $('btnSaveLiveLyrics').addEventListener('click', () => {
    try {
      if (typeof timeline === 'undefined' || !timeline) return toast('还没有歌词时间轴，先识别或导入歌词');
      const prev = readLiveLyric();
      const record = {
        timeline: JSON.parse(JSON.stringify(timeline)),
        previous: prev && prev.timeline ? { timeline: prev.timeline, savedAt: prev.savedAt || 0 } : (prev && prev.previous) || null,
        savedAt: Date.now()
      };
      localStorage.setItem(liveLyricKey(), JSON.stringify(record));
      setLiveStatus(`已保存现场歌词副本（${timeline.lineCount || (timeline.segments || []).length} 行），只影响现场播放，不重新识别。`);
      toast('当前歌词已保存为现场歌词');
    } catch (e) { toast('保存失败：' + e.message); }
  });
  function applyStoredTimeline(tl, label) {
    if (!tl) return false;
    try {
      timeline = JSON.parse(JSON.stringify(tl));
      if (typeof syncModelFromTimeline === 'function') syncModelFromTimeline();
      if (typeof renderLines === 'function') renderLines();
      if (typeof stageTimeline === 'function') stageTimeline();
      if (typeof buildScrubMarks === 'function') buildScrubMarks();
      toast(label);
      return true;
    } catch (e) { toast('读取失败：' + e.message); return false; }
  }
  if ($('btnLoadLiveLyrics')) $('btnLoadLiveLyrics').addEventListener('click', () => {
    const rec = readLiveLyric();
    if (!rec || !rec.timeline) return toast('本地还没有这首歌的现场歌词');
    if (applyStoredTimeline(rec.timeline, '已读取本地现场歌词')) setLiveStatus('已读取本地现场歌词（不计费）；仍可继续校对。');
  });
  if ($('btnRestoreLiveLyrics')) $('btnRestoreLiveLyrics').addEventListener('click', () => {
    const rec = readLiveLyric();
    if (!rec || !rec.previous || !rec.previous.timeline) return toast('没有可恢复的上一版现场歌词');
    if (applyStoredTimeline(rec.previous.timeline, '已恢复上一版现场歌词')) setLiveStatus('已恢复上一版现场歌词。');
  });

  /* ---------- 文字：歌曲卡片 ---------- */
  const CARD_FIELDS = ['songCardTitle', 'songCardArtist', 'songCardProducer', 'songCardStart', 'songCardShow', 'songCardHide'];
  function getCard() {
    const num = (id, d) => { const v = parseFloat($(id) && $(id).value); return Number.isFinite(v) ? v : d; };
    return {
      title: ($('songCardTitle') && $('songCardTitle').value.trim()) || '',
      artist: ($('songCardArtist') && $('songCardArtist').value.trim()) || '',
      producer: ($('songCardProducer') && $('songCardProducer').value.trim()) || '',
      startSec: Math.max(0, num('songCardStart', 0)),
      showSec: Math.max(0, num('songCardShow', 30)),
      hideSec: Math.max(0, num('songCardHide', 45))
    };
  }
  function updateCardPreview() {
    const c = getCard();
    const box = $('songCardPreview');
    if (!box) return;
    const has = !!(c.title || c.artist || c.producer);
    box.hidden = !has;
    if (has) {
      $('scPreviewTitle').textContent = c.title || '未命名歌曲';
      $('scPreviewArtist').textContent = c.artist ? '歌手：' + c.artist : '';
      $('scPreviewProducer').textContent = c.producer ? '视频制作：' + c.producer : '';
      $('scPreviewArtist').hidden = !c.artist;
      $('scPreviewProducer').hidden = !c.producer;
    }
    // 同步到与大屏 / 导出共用的 lyriclab.stage.settings.titleCard
    try {
      let raw = {};
      try { raw = JSON.parse(localStorage.getItem('lyriclab.stage.settings') || '{}'); } catch {}
      const prevTc = raw.titleCard || {};
      const show = Math.max(0, c.showSec);
      const hide = Math.max(0, c.hideSec);
      raw.titleCard = Object.assign({
        template: 'classic', base: '#ffffff', outline: '#101010', outlineWidth: 3, shadow: true, fadeIn: 0.3, fadeOut: 0.3
      }, prevTc, {
        enabled: has && hide > show,
        title: c.title || '',
        artist: c.artist || '',
        creator: c.producer || '',
        start: show,
        end: hide > show ? hide : show + 15
      });
      localStorage.setItem('lyriclab.stage.settings', JSON.stringify(raw));
      if (typeof renderStyleSummary === 'function') renderStyleSummary();
    } catch {}
  }
  function loadCard(card, fallbackTitle = '') {
    const c = Object.assign({ title: fallbackTitle || '', artist: '', producer: '', startSec: 0, showSec: 30, hideSec: 45 }, card || {});
    if ($('songCardTitle')) $('songCardTitle').value = c.title || '';
    if ($('songCardArtist')) $('songCardArtist').value = c.artist || '';
    if ($('songCardProducer')) $('songCardProducer').value = c.producer || '';
    if ($('songCardStart')) $('songCardStart').value = c.startSec ?? 0;
    if ($('songCardShow')) $('songCardShow').value = c.showSec ?? 30;
    if ($('songCardHide')) $('songCardHide').value = c.hideSec ?? 45;
    updateCardPreview();
  }
  window.yinshuGetSongCard = getCard;
  window.yinshuLoadSongCard = loadCard;
  CARD_FIELDS.forEach(id => {
    if ($(id)) $(id).addEventListener('input', updateCardPreview);
  });
  if ($('btnCardRemove')) $('btnCardRemove').addEventListener('click', () => {
    loadCard({ title: '', artist: '', producer: '', startSec: 0, showSec: 30, hideSec: 45 });
    toast('已移除歌曲卡片');
  });
  if ($('btnCardSetNext')) $('btnCardSetNext').addEventListener('click', () => {
    const audio = $('audio');
    const t = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    if ($('songCardStart')) $('songCardStart').value = t.toFixed(1);
    if ($('songCardShow')) $('songCardShow').value = (t + 30).toFixed(1);
    if ($('songCardHide')) $('songCardHide').value = (t + 45).toFixed(1);
    updateCardPreview();
    toast(`歌曲卡片起点设为 ${t.toFixed(1)} 秒（出现 ${(t + 30).toFixed(1)}s / 消失 ${(t + 45).toFixed(1)}s）`);
  });
  updateCardPreview();

  /* ---------- 模板 ---------- */
  const TPL_KEY = 'yinshu.studio.templates.v1';
  let templates = [];
  let selectedTemplateId = '';
  function loadTemplates() {
    try {
      const arr = JSON.parse(localStorage.getItem(TPL_KEY) || '[]');
      templates = Array.isArray(arr) ? arr : [];
    } catch { templates = []; }
  }
  function saveTemplates() {
    try { localStorage.setItem(TPL_KEY, JSON.stringify(templates)); } catch {}
  }
  function renderTemplates() {
    const box = $('templateList');
    if (!box) return;
    if (!templates.length) {
      box.innerHTML = '<div class="templateEmpty">还没有模板。先调好字幕样式，再点「保存当前设置」。</div>';
      return;
    }
    box.innerHTML = templates.map(t => {
      const s = t.style || {};
      const colors = [s.sungColor || '#ffffff', s.unsungColor || '#5b6472', s.glowColor || '#34d399'];
      return `<article class="templateItem ${t.id === selectedTemplateId ? 'selected' : ''}" data-template-id="${t.id}">
        <div class="templateSwatch">${colors.map(c => `<i style="background:${c}"></i>`).join('')}</div>
        <div class="templateMeta">
          <b>${escapeHtml(t.name || '未命名模板')}</b>
          <small>${t.createdAt ? new Date(t.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''} · ${s.layout || 'standard'}</small>
        </div>
        <div class="templateActions">
          <button type="button" class="ghost sm" data-tpl-apply="${t.id}">应用</button>
          <button type="button" class="ghost sm" data-tpl-del="${t.id}">删除</button>
        </div>
      </article>`;
    }).join('');
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function applyTemplate(id) {
    const t = templates.find(x => x.id === id);
    if (!t) return toast('先选中一个模板');
    try {
      const cur = typeof currentStageStyle === 'function' ? currentStageStyle() : {};
      const merged = Object.assign({}, cur, t.style || {});
      localStorage.setItem('lyriclab.stage.settings', JSON.stringify(merged));
      if (t.export && t.export.res && $('exRes')) $('exRes').value = t.export.res;
      if (t.export && t.export.align && $('exAlign')) $('exAlign').value = t.export.align;
      if (typeof renderStyleSummary === 'function') renderStyleSummary();
      if (window.yinshuApplyStudioStyle) window.yinshuApplyStudioStyle(true);
      if (typeof stageTimeline === 'function') stageTimeline();
      selectedTemplateId = id;
      renderTemplates();
      toast('已应用模板：' + t.name);
    } catch (e) { toast('应用模板失败：' + e.message); }
  }
  loadTemplates();
  renderTemplates();
  if ($('btnTemplateSave')) $('btnTemplateSave').addEventListener('click', () => {
    let name = ($('templateName') && $('templateName').value.trim()) || '';
    if (!name) name = '模板 ' + (templates.length + 1);
    let style = {};
    try { if (typeof currentStageStyle === 'function') style = JSON.parse(JSON.stringify(currentStageStyle())); } catch {}
    const tpl = {
      id: 'tpl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name,
      style,
      export: {
        res: $('exRes') ? $('exRes').value : '1920x1080',
        align: $('exAlign') ? $('exAlign').value : 'middle'
      },
      createdAt: Date.now()
    };
    templates.unshift(tpl);
    selectedTemplateId = tpl.id;
    saveTemplates();
    renderTemplates();
    if ($('templateName')) $('templateName').value = '';
    toast('已保存模板：' + name);
  });
  if ($('btnTemplateApply')) $('btnTemplateApply').addEventListener('click', () => {
    if (!selectedTemplateId && templates[0]) selectedTemplateId = templates[0].id;
    applyTemplate(selectedTemplateId);
  });
  if ($('templateList')) $('templateList').addEventListener('click', e => {
    const ap = e.target.closest('[data-tpl-apply]');
    if (ap) { selectedTemplateId = ap.dataset.tplApply; return applyTemplate(selectedTemplateId); }
    const del = e.target.closest('[data-tpl-del]');
    if (del) {
      const t = templates.find(x => x.id === del.dataset.tplDel);
      if (!t || !confirm(`删除模板「${t.name}」？`)) return;
      templates = templates.filter(x => x.id !== del.dataset.tplDel);
      if (selectedTemplateId === del.dataset.tplDel) selectedTemplateId = '';
      saveTemplates(); renderTemplates();
      toast('模板已删除');
      return;
    }
    const card = e.target.closest('[data-template-id]');
    if (card) {
      selectedTemplateId = card.dataset.templateId;
      renderTemplates();
    }
  });
  if ($('templateName')) $('templateName').addEventListener('keydown', e => {
    if (e.key === 'Enter' && $('btnTemplateSave')) { e.preventDefault(); $('btnTemplateSave').click(); }
  });

  /* 保存工程 / 打开工程补充 meta.card（app.js 已留 hook 调用） */
  if ($('btnProjSave')) $('btnProjSave').addEventListener('click', () => {
    if ($('songCardShow') && !$('songCardTitle').value.trim() && $('projName').value.trim()) {
      $('songCardTitle').value = $('projName').value.trim();
      updateCardPreview();
    }
  });

  /* ---------- 省资源 ---------- */
  let studioEco = false;
  if ($('btnStudioEco')) $('btnStudioEco').addEventListener('click', () => {
    studioEco = !studioEco;
    $('btnStudioEco').classList.toggle('on', studioEco);
    $('btnStudioEco').textContent = studioEco ? '省资源 · 已开' : '省资源';
    toast(studioEco ? '省资源已开启：降低预览背景帧率与动画开销' : '省资源已关闭');
  });

  /* ---------- Serato 现场预览浮窗 ---------- */
  const dialog = $('liveDialog');
  if (dialog) {
    const frame = dialog.querySelector('iframe');
    const status = dialog.querySelector('[role="status"]');
    const bar = dialog.querySelector('.livePanelTools');
    const fold = dialog.querySelector('[data-fold]');
    const storageKey = 'yinshu-live-panel-bounds-v1';
    let bounds = null;
    let gesture = null;
    try { bounds = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    function fit() {
      const defaults = { width: Math.min(1440, innerWidth * 0.94), height: innerHeight * 0.92 };
      const b = bounds || defaults;
      const width = Math.min(innerWidth - 16, Math.max(Math.min(560, innerWidth - 16), Number(b.width) || defaults.width));
      const height = Math.min(innerHeight - 16, Math.max(Math.min(320, innerHeight - 16), Number(b.height) || defaults.height));
      const left = Math.max(8, Math.min(innerWidth - width - 8, Number.isFinite(b.left) ? b.left : (innerWidth - width) / 2));
      const top = Math.max(8, Math.min(innerHeight - height - 8, Number.isFinite(b.top) ? b.top : (innerHeight - height) / 2));
      bounds = { width, height, left, top };
      Object.assign(dialog.style, { width: width + 'px', height: height + 'px', left: left + 'px', top: top + 'px' });
    }
    function saveBounds() { try { localStorage.setItem(storageKey, JSON.stringify(bounds)); } catch {} }
    fold.addEventListener('click', () => {
      const collapsed = dialog.classList.toggle('is-collapsed');
      fold.textContent = collapsed ? '展开' : '收起';
      fold.setAttribute('aria-expanded', String(!collapsed));
    });
    dialog.querySelector('[data-reset]').addEventListener('click', () => {
      bounds = null;
      dialog.classList.remove('is-collapsed');
      fold.textContent = '收起';
      fold.setAttribute('aria-expanded', 'true');
      fit(); saveBounds();
    });
    bar.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      gesture = { x: e.clientX, y: e.clientY, left: bounds.left, top: bounds.top };
      bar.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    bar.addEventListener('pointermove', e => {
      if (!gesture) return;
      bounds.left = gesture.left + e.clientX - gesture.x;
      bounds.top = gesture.top + e.clientY - gesture.y;
      fit();
    });
    const endDrag = () => { if (gesture) { gesture = null; saveBounds(); } };
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('lostpointercapture', endDrag);
    window.addEventListener('resize', () => { if (dialog.open) { fit(); saveBounds(); } });
    if ($('openLive')) $('openLive').addEventListener('click', () => {
      try { const audio = $('audio'); if (audio) audio.pause(); } catch {}
      if (dialog.open) {
        dialog.classList.remove('is-collapsed');
        fold.textContent = '收起';
        fold.setAttribute('aria-expanded', 'true');
        return;
      }
      status.textContent = '拖动、缩放、收起不影响大屏与歌词；仅“断开并返回制作台”会停止接收。';
      if (!frame.getAttribute('src')) frame.src = '/live.html?embed=1';
      fit();
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    });
    async function closeLive() {
      const closeBtn = dialog.querySelector('[data-close]');
      closeBtn.disabled = true;
      try {
        for (const src of ['serato', 'rekordbox']) {
          try {
            await fetch(`/api/${src}/disconnect`, { method: 'POST', signal: AbortSignal.timeout ? AbortSignal.timeout(2000) : undefined });
          } catch {}
        }
        frame.removeAttribute('src');
        if (dialog.open) dialog.close(); else dialog.removeAttribute('open');
      } catch (e) {
        status.textContent = '断开未确认，请重试：' + e.message;
      } finally { closeBtn.disabled = false; }
    }
    dialog.querySelector('[data-close]').addEventListener('click', closeLive);
    dialog.addEventListener('cancel', e => { e.preventDefault(); if (!dialog.querySelector('[data-close]').disabled) closeLive(); });
  }

  /* ---------- 时间轴工具：裁左 / 裁右 / 剪刀 / 横向导航 ---------- */
  function initTimelineTools() {
    const tools = document.querySelector('.tlTools');
    if (!tools) return;
    const mkBtn = (id, text) => {
      const b = document.createElement('button');
      b.type = 'button'; b.id = id; b.className = 'ghost sm'; b.textContent = text;
      return b;
    };
    const btnLeft = mkBtn('btnTlTrimLeft', '裁左');
    const btnRight = mkBtn('btnTlTrimRight', '裁右');
    const btnScissor = mkBtn('btnTlScissor', '剪刀');
    btnLeft.title = '把选中片段的左边缘裁到播放头';
    btnRight.title = '把选中片段的右边缘裁到播放头';
    btnScissor.title = '剪刀模式：点击片段任意位置按点击处分割';
    const splitBtn = document.getElementById('btnTlSplit');
    if (splitBtn && splitBtn.parentElement) {
      splitBtn.after(btnRight);
      splitBtn.before(btnLeft);
      btnRight.after(btnScissor);
    } else {
      tools.append(btnLeft, btnRight, btnScissor);
    }

    function trim(edge) {
      try {
        if (typeof tlSelected === 'undefined' || !tlSelected) return toast('先点选一个背景片段');
        const clip = tlClips.find(c => c.id === tlSelected);
        if (!clip) return toast('请先选中片段');
        const t = el && el.audio ? el.audio.currentTime : 0;
        if (t <= clip.start + 0.05 || t >= clip.end - 0.05) return toast('先把播放头移动到选中片段内部');
        const next = TL.resize(tlClips, clip.id, edge, t, tlDuration());
        tlCommit(next, edge === 'start' ? `已裁左到 ${t.toFixed(1)}s，可撤销` : `已裁右到 ${t.toFixed(1)}s，可撤销`);
      } catch (e) { toast('裁剪失败：' + e.message); }
    }
    btnLeft.addEventListener('click', () => trim('start'));
    btnRight.addEventListener('click', () => trim('end'));

    let scissorOn = false;
    btnScissor.addEventListener('click', () => {
      scissorOn = !scissorOn;
      btnScissor.classList.toggle('active', scissorOn);
      btnScissor.setAttribute('aria-pressed', String(scissorOn));
      const fsTl = $('fsTimeline');
      if (fsTl) fsTl.classList.toggle('scissor-mode', scissorOn);
      toast(scissorOn ? '剪刀工具已开启：在片段上点击即可分割' : '剪刀工具已关闭');
    });
    const track = $('tlTrack');
    if (track && typeof TL !== 'undefined') {
      track.addEventListener('click', e => {
        if (!scissorOn) return;
        const block = e.target.closest('.tlClip');
        if (!block) return;
        const blocks = [...track.querySelectorAll('.tlClip')];
        const clip = tlClips[blocks.indexOf(block)];
        if (!clip) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const zoom = Number($('tlZoom') && $('tlZoom').value) || 18;
        const rect = track.getBoundingClientRect();
        const t = Math.max(clip.start, Math.min(clip.end, (e.clientX - rect.left) / zoom));
        if (t <= clip.start + 0.08 || t >= clip.end - 0.08) return toast('请点击片段内部位置分割');
        tlSelected = clip.id;
        try { tlCommit(TL.split(tlClips, clip.id, t, tlUuid()), `剪刀：已在 ${t.toFixed(1)}s 分割，可撤销`); }
        catch (err) { toast(err.message || '分割失败'); }
      }, true);
    }

    // 时间轴横向导航条（向左 / 滑块 / 向右 / 回到播放头）
    const fsTl = $('fsTimeline');
    const scroll = $('tlScroll');
    if (fsTl && scroll) {
      const nav = document.createElement('div');
      nav.className = 'studioTlNav';
      nav.innerHTML = `<span class="studioTlTrackTag">歌词</span><span class="studioTlTrackTag">音乐</span>
        <button type="button" data-nav="left">向左</button>
        <input type="range" min="0" max="0" value="0" aria-label="左右移动时间轴" />
        <button type="button" data-nav="right">向右</button>
        <button type="button" data-nav="playhead">回到播放头</button>`;
      fsTl.appendChild(nav);
      const range = nav.querySelector('input[type="range"]');
      const sync = () => {
        const max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
        range.max = String(Math.round(max));
        range.value = String(Math.round(scroll.scrollLeft));
        range.disabled = max <= 0;
        const bl = nav.querySelector('[data-nav="left"]');
        const br = nav.querySelector('[data-nav="right"]');
        if (bl) bl.disabled = scroll.scrollLeft <= 1;
        if (br) br.disabled = scroll.scrollLeft >= max - 1;
      };
      range.addEventListener('input', () => { scroll.scrollLeft = Number(range.value) || 0; });
      nav.addEventListener('click', e => {
        const b = e.target.closest('[data-nav]');
        if (!b) return;
        const act = b.dataset.nav;
        if (act === 'left') scroll.scrollLeft -= scroll.clientWidth * 0.75;
        else if (act === 'right') scroll.scrollLeft += scroll.clientWidth * 0.75;
        else {
          const zoom = Number($('tlZoom') && $('tlZoom').value) || 18;
          const t = el && el.audio ? el.audio.currentTime : 0;
          scroll.scrollLeft = Math.max(0, t * zoom - scroll.clientWidth / 2);
        }
        setTimeout(sync, 30);
      });
      scroll.addEventListener('scroll', sync);
      window.addEventListener('resize', sync);
      if (typeof ResizeObserver !== 'undefined' && $('tlTrack')) new ResizeObserver(sync).observe($('tlTrack'));
      setTimeout(sync, 100);
    }
  }
  initTimelineTools();
})();