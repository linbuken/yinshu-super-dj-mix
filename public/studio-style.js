'use strict';
/* 制作台字幕属性 / Logo / 工程设置：与源软件制作台对齐，并同步预览与导出 */
(() => {
  const $ = id => document.getElementById(id);
  const STAGE_KEY = 'lyriclab.stage.settings';
  const LIVE_KEY = 'yinshu.live.style.v1';
  const ASSETS_KEY = 'lyriclab.stage.assets';
  const DEFAULTS = {
    offsetX: 0, offsetY: 0,
    baseColor: '#ffffff', fillColor: '#20bfff',
    fontSize: 95, fontFamily: 'PingFang SC',
    wordMode: true, countdown: true,
    gradient: { enabled: false, left: '#b000c8', middle: '#7051d6', right: '#20a8ec' },
    outlineColor: '#101010', outlineWidth: 3, fontShadow: true,
    logo: { enabled: false, x: 88, y: 5, size: 10, opacity: 96 }
  };
  const LATIN = new Set(['Anton', 'Arial', 'Georgia', 'Times New Roman', 'Helvetica Neue', 'Avenir Next', 'Verdana']);
  const FONT_STACK = {
    'PingFang SC': '"PingFang SC","Microsoft YaHei",sans-serif',
    'Hiragino Sans GB': '"Hiragino Sans GB","Microsoft YaHei",sans-serif',
    'Heiti SC': 'SimHei,"Microsoft YaHei",sans-serif',
    'Songti SC': 'SimSun,"Songti SC",serif',
    'Kaiti SC': 'KaiTi,"Kaiti SC",serif',
    'PingFang TC': '"PingFang TC","Microsoft JhengHei",sans-serif',
    'Heiti TC': '"Microsoft JhengHei",sans-serif',
    'Songti TC': '"PMingLiU",serif',
    'Kaiti TC': '"DFKai-SB",KaiTi,serif',
    'Smiley Sans': '"Smiley Sans",sans-serif',
    'Anton': 'Anton,sans-serif',
    'Arial': 'Arial,Helvetica,sans-serif',
    'Helvetica Neue': '"Helvetica Neue",Helvetica,Arial,sans-serif',
    'Avenir Next': '"Avenir Next",Avenir,sans-serif',
    'Georgia': 'Georgia,serif',
    'Times New Roman': '"Times New Roman",serif',
    'Verdana': 'Verdana,sans-serif'
  };

  const clamp = (n, min, max, def) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
  };
  const readJson = (key, def) => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v && typeof v === 'object' ? v : def;
    } catch { return def; }
  };
  const readStage = () => readJson(STAGE_KEY, {});
  const readLive = () => readJson(LIVE_KEY, {});
  function writeStage(patch) {
    const raw = readStage();
    Object.assign(raw, patch || {});
    try { localStorage.setItem(STAGE_KEY, JSON.stringify(raw)); } catch {}
    return raw;
  }
  function writeLive(patch) {
    const raw = readLive();
    Object.assign(raw, patch || {});
    try { localStorage.setItem(LIVE_KEY, JSON.stringify(raw)); } catch {}
    return raw;
  }
  const toast = (msg, kind) => { try { window.toast ? window.toast(msg, kind) : console.log(msg); } catch {} };

  /* ---------- 样式表单 ---------- */
  let ui = JSON.parse(JSON.stringify(DEFAULTS));
  let logoState = { enabled: false };

  function fontStack(name) {
    return FONT_STACK[name] || FONT_STACK['PingFang SC'];
  }

  function loadStateFromStorage() {
    const raw = readStage();
    const live = readLive();
    const rawFont = Number(raw.fontSize);
    const stageFontSize = Number.isFinite(rawFont) && rawFont > 0
      ? (rawFont <= 12 ? Math.round(rawFont * 18.4) : Math.round(rawFont))
      : clamp(live.fontSize, 32, 96, DEFAULTS.fontSize);
    const font = raw.fontCjk && FONT_STACK[raw.fontCjk] ? raw.fontCjk : (live.font && FONT_STACK[live.font] ? live.font : DEFAULTS.fontFamily);
    const rawGrad = raw.gradient && typeof raw.gradient === 'object' ? raw.gradient : {};
    const liveGrad = live.triGrad !== false && live.triGrad !== undefined;
    ui = {
      offsetX: clamp(raw.uiOffsetX ?? (Number(raw.offsetX) * 19.2), -144, 144, DEFAULTS.offsetX),
      offsetY: clamp(raw.uiOffsetY ?? (Number(raw.offsetY) * 10.8), -600, 60, DEFAULTS.offsetY),
      baseColor: raw.unsungColor || live.unsung || DEFAULTS.baseColor,
      fillColor: raw.sungColor || live.sung || DEFAULTS.fillColor,
      fontSize: stageFontSize,
      fontFamily: font,
      wordMode: raw.wordMode !== undefined ? raw.wordMode !== false : true,
      countdown: raw.countdown !== undefined ? raw.countdown !== false : true,
      gradient: {
        enabled: rawGrad.enabled !== undefined ? !!rawGrad.enabled : (live.triGrad === true),
        left: rawGrad.left || live.grad1 || DEFAULTS.gradient.left,
        middle: rawGrad.middle || live.grad2 || DEFAULTS.gradient.middle,
        right: rawGrad.right || live.grad3 || DEFAULTS.gradient.right
      },
      outlineColor: raw.strokeColor || live.outlineColor || DEFAULTS.outlineColor,
      outlineWidth: clamp(raw.strokeWidth ?? live.outline, 0, 8, DEFAULTS.outlineWidth),
      fontShadow: raw.shadow
        ? (typeof raw.shadow === 'object' ? raw.shadow.enabled !== false : !!raw.shadow)
        : (live.shadow !== false),
      logo: Object.assign({}, DEFAULTS.logo, raw.logo && typeof raw.logo === 'object' ? raw.logo : {})
    };
    logoState = ui.logo;
    paintControls();
  }

  function paintControls() {
    if ($('offsetX')) { $('offsetX').value = String(Math.round(ui.offsetX)); }
    if ($('offsetY')) { $('offsetY').value = String(Math.round(ui.offsetY)); }
    if ($('offsetXVal')) $('offsetXVal').textContent = String(Math.round(ui.offsetX));
    if ($('offsetYVal')) $('offsetYVal').textContent = String(Math.round(ui.offsetY));
    if ($('baseColor')) $('baseColor').value = ui.baseColor;
    if ($('fillColor')) $('fillColor').value = ui.fillColor;
    if ($('fontSize')) $('fontSize').value = String(Math.round(ui.fontSize));
    if ($('fontFamily')) {
      if (![...$('fontFamily').options].some(o => o.value === ui.fontFamily)) {
        const op = document.createElement('option');
        op.value = ui.fontFamily; op.textContent = ui.fontFamily;
        $('fontFamily').appendChild(op);
      }
      $('fontFamily').value = ui.fontFamily;
    }
    if ($('outlineColor')) $('outlineColor').value = ui.outlineColor;
    if ($('outlineWidth')) $('outlineWidth').value = String(ui.outlineWidth);
    if ($('fontShadow')) $('fontShadow').checked = !!ui.fontShadow;
    if ($('wordMode')) $('wordMode').checked = !!ui.wordMode;
    if ($('countdown')) $('countdown').checked = !!ui.countdown;
    if ($('gradientMode')) $('gradientMode').checked = !!ui.gradient.enabled;
    if ($('gradientLeft')) $('gradientLeft').value = ui.gradient.left;
    if ($('gradientMiddle')) $('gradientMiddle').value = ui.gradient.middle;
    if ($('gradientRight')) $('gradientRight').value = ui.gradient.right;
    if ($('logoX')) $('logoX').value = String(logoState.x ?? 88);
    if ($('logoY')) $('logoY').value = String(logoState.y ?? 5);
    if ($('logoWidth')) $('logoWidth').value = String(logoState.size ?? 10);
    if ($('logoOpacity')) $('logoOpacity').value = String(logoState.opacity ?? 96);
    if ($('logoName')) $('logoName').textContent = logoState.enabled && logoState.name ? logoState.name : '未选择 Logo';
  }

  function readControls() {
    ui.offsetX = clamp($('offsetX')?.value, -144, 144, ui.offsetX);
    ui.offsetY = clamp($('offsetY')?.value, -600, 60, ui.offsetY);
    ui.baseColor = $('baseColor')?.value || ui.baseColor;
    ui.fillColor = $('fillColor')?.value || ui.fillColor;
    ui.fontSize = clamp($('fontSize')?.value, 32, 96, ui.fontSize);
    ui.fontFamily = $('fontFamily')?.value || ui.fontFamily;
    ui.wordMode = !!$('wordMode')?.checked;
    ui.countdown = !!$('countdown')?.checked;
    ui.gradient.enabled = !!$('gradientMode')?.checked;
    ui.gradient.left = $('gradientLeft')?.value || ui.gradient.left;
    ui.gradient.middle = $('gradientMiddle')?.value || ui.gradient.middle;
    ui.gradient.right = $('gradientRight')?.value || ui.gradient.right;
    ui.outlineColor = $('outlineColor')?.value || ui.outlineColor;
    ui.outlineWidth = clamp($('outlineWidth')?.value, 0, 8, ui.outlineWidth);
    ui.fontShadow = !!$('fontShadow')?.checked;
    if ($('offsetXVal')) $('offsetXVal').textContent = String(Math.round(ui.offsetX));
    if ($('offsetYVal')) $('offsetYVal').textContent = String(Math.round(ui.offsetY));
  }

  function persistStyle() {
    const raw = readStage();
    const fontCjk = LATIN.has(ui.fontFamily) ? (raw.fontCjk || 'PingFang SC') : ui.fontFamily;
    const fontLatin = LATIN.has(ui.fontFamily) ? ui.fontFamily : (raw.fontLatin || 'Anton');
    const fontSizeVw = clamp(ui.fontSize / 18.4, 2, 12, 5.2);
    writeStage({
      fontSize: fontSizeVw,
      fontSizePx: ui.fontSize,
      fontCjk,
      fontLatin,
      sungColor: ui.fillColor,
      unsungColor: ui.baseColor,
      strokeColor: ui.outlineColor,
      strokeWidth: ui.outlineWidth,
      shadow: { enabled: !!ui.fontShadow, color: '#000000', blur: 14, x: 0, y: 5, opacity: 55 },
      gradient: {
        enabled: !!ui.gradient.enabled,
        left: ui.gradient.left, middle: ui.gradient.middle, right: ui.gradient.right,
        c0: ui.fillColor, c1: ui.gradient.middle, c2: ui.gradient.left,
        sweep: ui.wordMode ? 'follow' : 'even'
      },
      wordMode: !!ui.wordMode,
      countdown: !!ui.countdown,
      uiOffsetX: ui.offsetX,
      uiOffsetY: ui.offsetY,
      offsetX: clamp(ui.offsetX / 19.2, -30, 30, 0),
      offsetY: clamp(ui.offsetY / 10.8, -30, 30, 0),
      position: 'middle',
      logo: Object.assign({}, logoState)
    });
    writeLive({
      unsung: ui.baseColor,
      sung: ui.fillColor,
      font: ui.fontFamily,
      fontSize: ui.fontSize,
      outline: ui.outlineWidth,
      outlineColor: ui.outlineColor,
      shadow: !!ui.fontShadow,
      triGrad: !!ui.gradient.enabled,
      grad1: ui.gradient.left,
      grad2: ui.gradient.middle,
      grad3: ui.gradient.right,
      posX: ui.offsetX,
      posY: ui.offsetY,
      logoShow: !!logoState.enabled,
      logoAssetId: logoState.imageId || '',
      logoName: logoState.name || '',
      logoSize: clamp(logoState.size, 1, 60, 16),
      logoX: clamp(logoState.x, 0, 95, 90),
      logoY: clamp(logoState.y, 0, 95, 8),
      logoOpacity: clamp(logoState.opacity, 0, 100, 96)
    });
  }

  function injectPreviewCss() {
    let style = document.getElementById('studioStyleCss');
    if (!style) {
      style = document.createElement('style');
      style.id = 'studioStyleCss';
      document.head.appendChild(style);
    }
    const shadow = ui.fontShadow ? '0 2px 10px rgba(0,0,0,.65)' : 'none';
    const stroke = ui.outlineWidth > 0 ? `${ui.outlineWidth}px ${ui.outlineColor}` : '0 transparent';
    const gradientRule = ui.gradient.enabled
      ? `#stageNow .w.on{background:linear-gradient(135deg, ${ui.gradient.left}, ${ui.gradient.middle} 52%, ${ui.gradient.right});-webkit-background-clip:text;background-clip:text;color:transparent!important;-webkit-text-fill-color:transparent;}`
      : `#stageNow .w.on{color:${ui.fillColor}!important;-webkit-text-fill-color:${ui.fillColor};}`;
    style.textContent = `
      #stage{font-family:${fontStack(ui.fontFamily)};transform:translate(${(ui.offsetX * 0.34).toFixed(1)}px, ${(ui.offsetY * 0.30).toFixed(1)}px);}
      #stage .stageNow{font-size:${Math.round(ui.fontSize * 0.36)}px!important;color:${ui.baseColor}!important;font-family:inherit;-webkit-text-stroke:${stroke};text-shadow:${shadow};}
      #stage .stagePrev,#stage .stageNext{color:${ui.baseColor};font-family:inherit;opacity:.62;}
      #stageNow .w{color:${ui.baseColor};-webkit-text-stroke:${stroke};text-shadow:${shadow};}
      ${gradientRule}
      ${!ui.wordMode ? `#stageNow .w.on{transition:none;}` : ''}
    `;
  }

  function updateExportSummary() {
    const box = $('exportBarSummary');
    if (!box || !box.offsetParent) return;
    let n = 0;
    try { if (typeof timeline !== 'undefined' && timeline && timeline.segments) n = timeline.segments.length; } catch {}
    const audioReady = (() => { try { return !!(typeof currentAudioId !== 'undefined' && currentAudioId); } catch { return false; } })();
    if (!audioReady || !n) {
      box.textContent = '请先导入歌曲和歌词';
      return;
    }
    const res = $('exRes')?.value || '1920x1080';
    box.textContent = `已准备 ${n} 句歌词 · ${res.replace('x', ' × ')} · 样式实时同步预览与导出`;
  }

  let applyRaf = 0;
  function applyAll(reloadControls) {
    if (reloadControls) loadStateFromStorage();
    else readControls();
    persistStyle();
    injectPreviewCss();
    if (typeof renderStyleSummary === 'function') {
      try { renderStyleSummary(); } catch {}
    }
    renderLogoPreview();
    updateExportSummary();
  }
  window.yinshuApplyStudioStyle = function (reloadControls) {
    if (applyRaf) cancelAnimationFrame(applyRaf);
    applyRaf = requestAnimationFrame(() => { applyRaf = 0; applyAll(!!reloadControls); });
  };

  const CONTROL_IDS = ['offsetX', 'offsetY', 'baseColor', 'fillColor', 'fontSize', 'fontFamily', 'wordMode', 'countdown', 'gradientMode', 'gradientLeft', 'gradientMiddle', 'gradientRight', 'outlineColor', 'outlineWidth', 'fontShadow'];
  CONTROL_IDS.forEach(id => {
    const el = $(id);
    if (!el) return;
    const ev = el.type === 'color' || el.type === 'range' || el.type === 'number' ? 'input' : 'change';
    el.addEventListener(ev, () => window.yinshuApplyStudioStyle(false));
    if (ev === 'input' && el.tagName === 'SELECT') el.addEventListener('change', () => window.yinshuApplyStudioStyle(false));
  });
  if ($('resetSubtitlePosition')) $('resetSubtitlePosition').addEventListener('click', () => {
    ui.offsetX = 0; ui.offsetY = 0;
    if ($('offsetX')) $('offsetX').value = '0';
    if ($('offsetY')) $('offsetY').value = '0';
    window.yinshuApplyStudioStyle(false);
    toast('已恢复默认字幕位置');
  });

  /* ---------- Logo 资源与预览 ---------- */
  let logoObjectUrl = '';
  function assets() { return readJson(ASSETS_KEY, {}); }
  function saveAsset(id, value) {
    const map = assets(); map[id] = value;
    try { localStorage.setItem(ASSETS_KEY, JSON.stringify(map)); return true; }
    catch { delete map[id]; try { localStorage.setItem(ASSETS_KEY, JSON.stringify(map)); } catch {} return false; }
  }
  function deleteAsset(id) {
    const map = assets(); delete map[id];
    try { localStorage.setItem(ASSETS_KEY, JSON.stringify(map)); } catch {}
  }
  function openAssetDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('lyriclab.assets', 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('files')) req.result.createObjectStore('files'); };
      req.onerror = () => reject(req.error || new Error('无法打开本地素材库'));
      req.onsuccess = () => resolve(req.result);
    });
  }
  function idbPut(id, blob) {
    return openAssetDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put(blob, id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('视频 Logo 保存失败'));
    }));
  }
  function idbGet(id) {
    return openAssetDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readonly');
      const get = tx.objectStore('files').get(id);
      get.onsuccess = () => resolve(get.result || null);
      get.onerror = () => reject(get.error || new Error('视频 Logo 读取失败'));
    }));
  }
  function idbDelete(id) {
    return openAssetDb().then(db => new Promise(resolve => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').delete(id);
      tx.oncomplete = tx.onerror = () => resolve(true);
    })).catch(() => {});
  }

  async function compressImage(file) {
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('图片读取失败'));
      r.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片解析失败'));
      im.src = dataUrl;
    });
    const maxW = 640;
    const scale = Math.min(1, maxW / (img.naturalWidth || maxW));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round((img.naturalWidth || maxW) * scale));
    c.height = Math.max(1, Math.round((img.naturalHeight || 360) * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    try { return c.toDataURL('image/png'); } catch { return dataUrl; }
  }

  function showLogoElement(kind, src) {
    const box = $('studioLogoPreview');
    const img = $('studioLogoImage');
    const video = $('studioLogoVideo');
    if (!box || !img || !video) return;
    box.hidden = false;
    img.hidden = kind !== 'image';
    video.hidden = kind !== 'video';
    if (kind === 'image') {
      try { video.pause(); } catch {}
      img.src = src || '';
    } else {
      img.removeAttribute('src');
      video.src = src || '';
      video.play().catch(() => {});
    }
  }

  async function renderLogoPreview() {
    const box = $('studioLogoPreview');
    if (!box) return;
    if (!logoState.enabled || !logoState.imageId) { box.hidden = true; return; }
    const x = clamp(logoState.x, 0, 95, 88);
    const y = clamp(logoState.y, 0, 95, 5);
    const size = clamp(logoState.size, 1, 60, 10);
    const opacity = clamp(logoState.opacity, 0, 100, 96) / 100;
    box.style.left = x + '%';
    box.style.top = y + '%';
    box.style.width = size + '%';
    box.style.opacity = String(opacity);
    const map = assets();
    const stored = map[logoState.imageId];
    if (stored && stored !== 'idb:video') {
      showLogoElement('image', stored);
      return;
    }
    if (stored === 'idb:video' || logoState.kind === 'video') {
      try {
        const blob = await idbGet(logoState.imageId);
        if (!blob) { box.hidden = true; return; }
        if (logoObjectUrl) URL.revokeObjectURL(logoObjectUrl);
        logoObjectUrl = URL.createObjectURL(blob);
        showLogoElement('video', logoObjectUrl);
      } catch { box.hidden = true; }
      return;
    }
    box.hidden = true;
  }

  if ($('logoInput')) $('logoInput').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const isVideo = /^video\//.test(file.type) || /\.(mp4|mov|m4v|webm)$/i.test(file.name);
      const id = 'logo_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      if (isVideo) {
        await idbPut(id, file);
        if (!saveAsset(id, 'idb:video')) throw new Error('浏览器本地存储空间不足');
        logoState = Object.assign({}, logoState, { enabled: true, kind: 'video', imageId: id, name: file.name, x: 88, y: 5, size: 10, opacity: 96 });
      } else {
        const dataUrl = await compressImage(file);
        if (!saveAsset(id, dataUrl)) throw new Error('Logo 图片过大，请换一张更小的图片');
        logoState = Object.assign({}, logoState, { enabled: true, kind: 'image', imageId: id, name: file.name, x: 88, y: 5, size: 10, opacity: 96 });
      }
      if ($('logoName')) $('logoName').textContent = file.name;
      paintControls();
      window.yinshuApplyStudioStyle(false);
      toast('已导入 Logo：' + file.name);
    } catch (err) {
      if ($('logoStatus')) $('logoStatus').textContent = 'Logo 导入失败：' + err.message;
      toast('Logo 导入失败：' + err.message, 'err');
    }
  });

  ['logoX', 'logoY', 'logoWidth', 'logoOpacity'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => {
      logoState.x = clamp($('logoX')?.value, 0, 95, logoState.x ?? 88);
      logoState.y = clamp($('logoY')?.value, 0, 95, logoState.y ?? 5);
      logoState.size = clamp($('logoWidth')?.value, 1, 60, logoState.size ?? 10);
      logoState.opacity = clamp($('logoOpacity')?.value, 0, 100, logoState.opacity ?? 96);
      if (logoState.enabled) {
        persistStyle();
        renderLogoPreview();
      }
    });
  });

  if ($('removeLogo')) $('removeLogo').addEventListener('click', () => {
    if (logoState.imageId) {
      deleteAsset(logoState.imageId);
      if (logoState.kind === 'video') idbDelete(logoState.imageId);
    }
    logoState = { enabled: false, x: 88, y: 5, size: 10, opacity: 96 };
    if ($('studioLogoPreview')) $('studioLogoPreview').hidden = true;
    paintControls();
    window.yinshuApplyStudioStyle(false);
    toast('已移除 Logo');
  });

  /* 预览里拖动 Logo */
  (() => {
    const box = $('studioLogoPreview');
    const frame = box && box.closest('.previewFrame');
    if (!box || !frame) return;
    let drag = null;
    box.addEventListener('pointerdown', e => {
      if (!logoState.enabled || e.button !== 0) return;
      const rect = frame.getBoundingClientRect();
      const x = clamp(logoState.x, 0, 95, 88);
      const y = clamp(logoState.y, 0, 95, 5);
      drag = { dx: e.clientX - (rect.left + rect.width * x / 100), dy: e.clientY - (rect.top + rect.height * y / 100), rect };
      box.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    box.addEventListener('pointermove', e => {
      if (!drag) return;
      const x = clamp(((e.clientX - drag.dx - drag.rect.left) / drag.rect.width) * 100, 0, 95, logoState.x ?? 88);
      const y = clamp(((e.clientY - drag.dy - drag.rect.top) / drag.rect.height) * 100, 0, 95, logoState.y ?? 5);
      logoState.x = Math.round(x * 10) / 10;
      logoState.y = Math.round(y * 10) / 10;
      box.style.left = logoState.x + '%';
      box.style.top = logoState.y + '%';
      if ($('logoX')) $('logoX').value = String(logoState.x);
      if ($('logoY')) $('logoY').value = String(logoState.y);
    });
    const end = () => { if (!drag) return; drag = null; persistStyle(); renderLogoPreview(); };
    box.addEventListener('pointerup', end);
    box.addEventListener('lostpointercapture', end);
  })();

  /* ---------- 顶部模式 / 导出任务 / 设置 ---------- */
  if ($('fsModeMp4')) $('fsModeMp4').addEventListener('click', () => {
    const mediaTab = document.querySelector('[data-resource-tab="media"]');
    if (mediaTab) mediaTab.click();
  });
  if ($('btnExportTasks')) $('btnExportTasks').addEventListener('click', () => {
    if (window.yinshuOpenStudioPanel) window.yinshuOpenStudioPanel('export');
  });
  if ($('btnExportBar')) $('btnExportBar').addEventListener('click', () => {
    if ($('exportBox') && $('exportBox').hidden) return toast('先导入歌曲并识别，再导出', 'err');
    if ($('btnExportTop')) $('btnExportTop').click();
  });

  const settingsDialog = $('studioSettingsDialog');
  function openSettings() {
    if (!settingsDialog) return;
    const status = $('projectStatus');
    if (status) {
      const name = $('projName')?.value?.trim();
      status.textContent = name ? '当前工程：' + name : '当前还没有保存的工程';
    }
    if (typeof settingsDialog.showModal === 'function') settingsDialog.showModal();
    else settingsDialog.setAttribute('open', '');
  }
  if ($('btnStudioSettings')) $('btnStudioSettings').addEventListener('click', openSettings);
  if ($('btnSettingsClose')) $('btnSettingsClose').addEventListener('click', () => { if (settingsDialog) settingsDialog.close(); });
  if ($('btnSettingsSave')) $('btnSettingsSave').addEventListener('click', () => {
    if ($('btnProjSave')) $('btnProjSave').click();
    if ($('projectStatus')) $('projectStatus').textContent = '已保存当前工程';
  });
  if ($('btnSettingsOpen')) $('btnSettingsOpen').addEventListener('click', () => {
    if (settingsDialog) settingsDialog.close();
    const tab = document.querySelector('[data-resource-tab="lyrics"]');
    if (tab) tab.click();
    const box = $('projBox');
    if (box) {
      for (let p = box.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
      box.scrollIntoView({ block: 'center' });
    }
  });
  if ($('btnSettingsHelp')) $('btnSettingsHelp').addEventListener('click', () => {
    if (settingsDialog) settingsDialog.close();
    const modal = $('helpModal');
    if (modal) {
      if (typeof modal.showModal === 'function') modal.showModal(); else modal.setAttribute('open', '');
    } else toast('快捷键：Ctrl+Z 撤销 / Ctrl+Y 重做 / 空格播放 / Ctrl+S 保存');
  });
  if ($('btnSettingsTemplates')) $('btnSettingsTemplates').addEventListener('click', () => {
    if (settingsDialog) settingsDialog.close();
    const tab = document.querySelector('[data-resource-tab="templates"]');
    if (tab) tab.click();
  });
  if ($('btnNewProject')) $('btnNewProject').addEventListener('click', () => {
    if (typeof timeline !== 'undefined' && timeline && !confirm('新建下一首将清空当前编辑界面，已保存的工程仍保留。继续？')) return;
    try { if (typeof currentAudioId !== 'undefined') currentAudioId = null; } catch {}
    try { if (typeof currentProjectId !== 'undefined') currentProjectId = null; } catch {}
    try { if (typeof timeline !== 'undefined') timeline = null; } catch {}
    try { if (typeof segModel !== 'undefined') segModel = []; } catch {}
    const audio = $('audio');
    if (audio) { try { audio.pause(); } catch {} audio.removeAttribute('src'); try { audio.load(); } catch {} }
    const file = $('file');
    if (file) file.value = '';
    ['resultHead', 'editBar', 'exportBox', 'player'].forEach(id => { if ($(id)) $(id).hidden = true; });
    if ($('lines')) $('lines').innerHTML = '';
    if ($('stage')) $('stage').hidden = true;
    if ($('previewPlaceholder')) $('previewPlaceholder').hidden = false;
    if ($('projName')) $('projName').value = '';
    const dropTitle = document.querySelector('#drop .dropInner b');
    if (dropTitle) dropTitle.textContent = '当前音乐 · 点击更换';
    if ($('tip')) $('tip').textContent = '已新建下一首，请导入新的音乐文件';
    if (settingsDialog) settingsDialog.close();
    updateExportSummary();
    toast('已新建下一首：请导入新的音乐文件');
  });
  if ($('btnRecoverProject')) $('btnRecoverProject').addEventListener('click', async () => {
    try {
      let lastId = null;
      try { if (typeof currentProjectId !== 'undefined' && currentProjectId) lastId = currentProjectId; } catch {}
      if (!lastId) {
        const r = typeof api === 'function' ? await api('/api/projects') : await (await fetch('/api/projects')).json();
        const list = (r.projects || r.items || []).slice().sort((a, b) => Number(b.updatedAt || b.modifiedAt || 0) - Number(a.updatedAt || a.modifiedAt || 0));
        if (!list.length) return toast('还没有可恢复的自动保存工程', 'err');
        lastId = list[0].id;
      }
      if (typeof openProjectById === 'function' && lastId) {
        await openProjectById(lastId);
        if (settingsDialog) settingsDialog.close();
        toast('已恢复最近自动保存的工程', 'ok');
      }
    } catch (err) { toast('恢复失败：' + err.message, 'err'); }
  });

  /* 同步其它页面/模板对样式的修改 */
  window.addEventListener('storage', e => {
    if (e.key === STAGE_KEY || e.key === LIVE_KEY) window.yinshuApplyStudioStyle(true);
  });

  /* 初始化 */
  loadStateFromStorage();
  applyAll(false);
  setInterval(() => { if (!document.hidden) updateExportSummary(); }, 1500);
})();