(function (root) {
  var fonts = ["PingFang SC","Hiragino Sans GB","Heiti SC","Songti SC","Kaiti SC","PingFang TC","Heiti TC","Songti TC","Kaiti TC","Arial","Helvetica Neue","Avenir Next","Georgia","Times New Roman","Verdana"].map(function(v){ return { value: v, label: v }; });
  root.FanyuAnnouncement = (function (fonts) {
  'use strict';
  const defaults = { text: '', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'still', duration: 25, interval: 30, y: 50, displayMode: 'legacy', segmentSeconds: 10 };
  const motions = { still: '直接出现', slide: '滑入后停留', fade: '淡入后停留', right: '从左向右滚动', left: '从右向左滚动', down: '从上向下', up: '从下向上' };
  const layouts = new WeakMap();
  function normalize(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('欢迎词设置无效');
    const value = { ...defaults };
    for (const key of Object.keys(defaults)) if (Object.hasOwn(input, key)) value[key] = input[key];
    if (typeof value.text !== 'string' || [...value.text].length > 280) throw Error('欢迎词最多280字');
    value.text = value.text.replace(/\r\n?/g, '\n').trim();
    if (!fonts.some(font => font.value === value.font)) throw Error('请选择可用字体');
    if (!/^#[0-9a-f]{6}$/i.test(value.color)) throw Error('请选择有效颜色');
    if (!Object.hasOwn(motions, value.motion)) throw Error('请选择可用动画');
    if (!['segments','legacy'].includes(value.displayMode)) throw Error('请选择分段居中或原有动画');
    if (!Number.isFinite(value.segmentSeconds) || value.segmentSeconds < 1 || value.segmentSeconds > 600) throw Error('每段停留时间须为1至600秒');
    for (const [key, min, max] of [['size',32,160], ['duration',0,120], ['interval',10,600], ['y',10,90]]) {
      if (!Number.isFinite(value[key]) || value[key] < min || value[key] > max) throw Error({size:'字号须为32至160',duration:'展示时长须为3至120秒',interval:'重复间隔须为10至600秒',y:'上下位置须为10至90%'}[key]);
    }
    if(value.duration!==0&&value.duration<3)throw Error('显示时长至少3秒');
    return value;
  }
  function segments(text) {
    return String(text || '').replace(/([。！？!?；;]+[”’」』"']*)/g, '$1\n').replace(/(\.(?=\s|$))/g, '$1\n').split(/\n+/).map(line => line.trim()).filter(Boolean);
  }
  // One shared time source, no independent timers per window and no accumulating tweens.
  function phase(state, now) {
    const item = state?.active;
    if (!item) return { visible: false, remaining: 0 };
    const rawElapsed = Math.max(0, (now - item.startedAt) / 1000), settings = item.settings;
    const introDelay = (item.startedAt > 0 && typeof window !== 'undefined' && window.FanyuBlessingVideo207 && typeof window.FanyuBlessingVideo207.getOverlayDelayMs === 'function')
      ? (window.FanyuBlessingVideo207.getOverlayDelayMs() / 1000) : 0;
    const elapsed = Math.max(0, rawElapsed - introDelay);
    if (settings.displayMode === 'segments') {
      const parts = segments(settings.text), seconds = settings.segmentSeconds || 10;
      const autoClose = !item.repeat && settings.duration !== 0;
      const totalSeconds = parts.length * seconds;
      if (autoClose && parts.length > 0 && elapsed >= totalSeconds) {
        return { visible: false, elapsed, remaining: 0, text: '', segmentIndex: parts.length - 1, segmentCount: parts.length };
      }
      const index = parts.length ? Math.floor(elapsed / seconds) % parts.length : 0;
      const remaining = autoClose ? Math.max(0, Math.ceil(totalSeconds - elapsed)) : Math.ceil(seconds - elapsed % seconds);
      return { visible: parts.length > 0, elapsed: elapsed % seconds, remaining, text: parts[index] || '', segmentIndex: index, segmentCount: parts.length };
    }
    const local = item.repeat ? elapsed % settings.interval : elapsed;
    return { visible: settings.duration === 0 || local < settings.duration, elapsed: local,
      remaining: item.repeat ? Math.ceil(settings.interval - local) : Math.max(0, Math.ceil(settings.duration - local)) };
  }
  function balanceParagraph(ctx, paragraph, maxWidth) {
    const clean = String(paragraph || '').trim();
    if (!clean) return [''];
    if (ctx.measureText(clean).width <= maxWidth) return [clean];
    const clauses = clean.match(/[^，。！？；,;!?\n]+[，。！？；,;!?]*|[，。！？；,;!?]+/g) || [clean];
    const allClausesFit = clauses.length >= 2 && clauses.every(c => ctx.measureText(c).width <= maxWidth);
    if (allClausesFit) {
      const n = clauses.length;
      const totalW = ctx.measureText(clean).width;
      const minLines = Math.max(2, Math.ceil(totalW / maxWidth));
      const targetW = totalW / minLines;
      const dp = new Array(n + 1).fill(Infinity);
      const next = new Array(n + 1).fill(n);
      dp[n] = 0;
      for (let i = n - 1; i >= 0; i--) {
        let joined = '';
        for (let j = i; j < n; j++) {
          joined += clauses[j];
          const w = ctx.measureText(joined).width;
          if (w > maxWidth && j > i) break;
          const diff = w - targetW;
          const orphanPenalty = (j === n - 1 && w < targetW * 0.45) ? targetW * targetW * 0.6 : 0;
          const cost = diff * diff + orphanPenalty + dp[j + 1];
          if (cost < dp[i]) { dp[i] = cost; next[i] = j + 1; }
        }
      }
      if (Number.isFinite(dp[0])) {
        const out = [];
        for (let i = 0; i < n; i = next[i]) out.push(clauses.slice(i, next[i]).join(''));
        return out;
      }
    }
    // 无标点长段：按总宽均分到 K 行，避免末尾只剩 1~2 个孤字
    const chars = Array.from(clean);
    const totalW = ctx.measureText(clean).width;
    const k = Math.max(2, Math.ceil(totalW / maxWidth));
    const target = totalW / k;
    const out = [];
    let line = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const nextLine = line + ch;
      const w = ctx.measureText(nextLine).width;
      const remainLines = k - out.length;
      if (line && (w > maxWidth || (remainLines > 1 && w >= target && (chars.length - i) >= remainLines))) {
        out.push(line);
        line = ch;
      } else {
        line = nextLine;
      }
    }
    if (line) out.push(line);
    return out;
  }
  const TEXT_THEMES = {
    gold: {
      extrusionLayers: 5, stepX: 0.4, stepY: 1.0,
      extrusionStart: '#4a2804', extrusionEnd: '#261202', outline: '#1c0e02',
      stops: [[0, '#fff9e0'], [0.34, '#ffe37e'], [0.68, '#d6921a'], [1, '#fff0b3']],
      glowColor: [255, 200, 70], glowAlpha: 0.55, glowBlur: 22,
      shimmerColor: 'rgba(255, 252, 224, 0.88)',
      dividerStops: [[0, 'rgba(255, 215, 110, 0)'], [0.32, '#ffd76a'], [0.5, '#fff6cc'], [0.68, '#ffd76a'], [1, 'rgba(255, 215, 110, 0)']],
      diamond: '#fff8dc', diamondBorder: '#b87614'
    },
    rose: {
      extrusionLayers: 4, stepX: 0.45, stepY: 1.1,
      extrusionStart: '#4d0e34', extrusionEnd: '#240518', outline: '#260519',
      stops: [[0, '#ffffff'], [0.4, '#ffd9f0'], [0.85, '#ff74c6'], [1, '#ffe8f7']],
      glowColor: [255, 105, 195], glowAlpha: 0.65, glowBlur: 24,
      shimmerColor: 'rgba(255, 244, 252, 0.90)',
      dividerStops: [[0, 'rgba(255, 116, 198, 0)'], [0.32, '#ff74c6'], [0.5, '#ffffff'], [0.68, '#ff74c6'], [1, 'rgba(255, 116, 198, 0)']],
      diamond: '#ffffff', diamondBorder: '#db2777'
    },
    flame: {
      extrusionLayers: 5, stepX: 0.4, stepY: 1.0,
      extrusionStart: '#3d0902', extrusionEnd: '#1a0300', outline: '#1c0401',
      stops: [[0, '#fff8d6'], [0.42, '#ffb224'], [0.88, '#ff3b14'], [1, '#ffcf54']],
      glowColor: [255, 92, 24], glowAlpha: 0.65, glowBlur: 24,
      shimmerColor: 'rgba(255, 245, 200, 0.88)',
      dividerStops: [[0, 'rgba(255, 120, 30, 0)'], [0.32, '#ff8c24'], [0.5, '#fff5cc'], [0.68, '#ff8c24'], [1, 'rgba(255, 120, 30, 0)']],
      diamond: '#fff3c4', diamondBorder: '#ea580c'
    },
    cyber: {
      extrusionLayers: 4, stepX: 0.45, stepY: 1.1,
      extrusionStart: '#160b38', extrusionEnd: '#09041c', outline: '#090524',
      stops: [[0, '#6efaff'], [0.48, '#ffffff'], [1, '#c084fc']],
      glowColor: [110, 250, 255], glowAlpha: 0.58, glowBlur: 24,
      secondaryGlowColor: [168, 85, 247], secondaryGlowAlpha: 0.52,
      shimmerColor: 'rgba(235, 253, 255, 0.92)',
      dividerStops: [[0, 'rgba(110, 250, 255, 0)'], [0.32, '#6efaff'], [0.5, '#ffffff'], [0.68, '#c084fc'], [1, 'rgba(192, 132, 252, 0)']],
      diamond: '#ffffff', diamondBorder: '#7c3aed'
    }
  };
  function getActiveTheme() {
    if (typeof window === 'undefined' || !window.FanyuBlessingVideo207 || typeof window.FanyuBlessingVideo207.getActiveTheme !== 'function') return null;
    const theme = window.FanyuBlessingVideo207.getActiveTheme();
    return theme && theme.id ? theme : null;
  }
  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(clean)) return [255, 213, 118];
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function mixHex(hexA, hexB, t) {
    const a = hexToRgb(hexA), b = hexToRgb(hexB);
    return rgbToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  function rgbaStr(rgb, alpha) {
    return 'rgba(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ',' + Math.max(0, Math.min(1, alpha)).toFixed(3) + ')';
  }
  function buildThemeMaterial(theme, userColor) {
    const base = TEXT_THEMES[theme.textTheme] || TEXT_THEMES.gold;
    const presetHex = String(theme.color || '').trim().toLowerCase();
    const userHex = String(userColor || '').trim().toLowerCase();
    if (!presetHex || !/^#[0-9a-f]{6}$/.test(userHex) || userHex === presetHex) return base;
    const customRgb = hexToRgb(userHex);
    return {
      extrusionLayers: base.extrusionLayers,
      stepX: base.stepX,
      stepY: base.stepY,
      extrusionStart: mixHex(userHex, '#000000', 0.74),
      extrusionEnd: mixHex(userHex, '#000000', 0.88),
      outline: mixHex(userHex, '#000000', 0.90),
      stops: [
        [0, mixHex(userHex, '#ffffff', 0.76)],
        [0.36, mixHex(userHex, '#ffffff', 0.22)],
        [0.72, mixHex(userHex, '#000000', 0.24)],
        [1, mixHex(userHex, '#ffffff', 0.45)]
      ],
      glowColor: customRgb,
      glowAlpha: 0.60,
      glowBlur: base.glowBlur,
      shimmerColor: 'rgba(255, 255, 255, 0.88)',
      dividerStops: [
        [0, rgbaStr(customRgb, 0)],
        [0.32, userHex],
        [0.5, '#ffffff'],
        [0.68, userHex],
        [1, rgbaStr(customRgb, 0)]
      ],
      diamond: mixHex(userHex, '#ffffff', 0.65),
      diamondBorder: mixHex(userHex, '#000000', 0.45)
    };
  }
  function layout(ctx, settings) {
    let size = settings.size, rows;
    function wrap() {
      ctx.font = `700 ${size}px "${settings.font}"`;
      if (settings.displayMode !== 'segments' && ['left','right'].includes(settings.motion)) return [settings.text.replace(/\s+/g, ' ')];
      const lines = [];
      for (const paragraph of settings.text.split('\n')) {
        for (const row of balanceParagraph(ctx, paragraph, 1680)) lines.push(row);
      }
      return lines;
    }
    do { rows = wrap(); if (rows.length * size * 1.35 <= 800 || size <= 24) break; size -= 2; } while (true);
    return { size, rows, width: Math.max(...rows.map(row => ctx.measureText(row).width)), height: rows.length * size * 1.35 };
  }
  function layoutThemed(ctx, settings) {
    let size = settings.size, rows, heroSize, heroLineH, bodyLineH, dividerGap, isHeroTitle, totalHeight, heroW, bodyW;
    const isScroll = settings.displayMode !== 'segments' && (settings.motion === 'left' || settings.motion === 'right');
    do {
      ctx.font = `700 ${size}px "${settings.font}"`;
      if (isScroll) {
        rows = [settings.text.replace(/\s+/g, ' ')];
      } else {
        rows = [];
        for (const paragraph of settings.text.split('\n')) {
          for (const row of balanceParagraph(ctx, paragraph, 1680)) rows.push(row);
        }
      }
      isHeroTitle = !isScroll && rows.length >= 2 && rows[0].length <= 14;
      heroSize = isHeroTitle ? Math.round(size * 1.16) : size;
      heroLineH = heroSize * 1.30;
      bodyLineH = size * 1.35;
      dividerGap = isHeroTitle ? Math.max(26, Math.round(size * 0.46)) : 0;
      totalHeight = isHeroTitle ? (heroLineH + dividerGap + (rows.length - 1) * bodyLineH) : (rows.length * bodyLineH);
      ctx.font = `700 ${heroSize}px "${settings.font}"`;
      heroW = rows.length ? ctx.measureText(rows[0]).width : 0;
      ctx.font = `700 ${size}px "${settings.font}"`;
      bodyW = 0;
      for (let i = isHeroTitle ? 1 : 0; i < rows.length; i++) {
        const w = ctx.measureText(rows[i]).width;
        if (w > bodyW) bodyW = w;
      }
      if ((totalHeight <= 840 && (!isHeroTitle || heroW <= 1680)) || size <= 24) break;
      size -= 2;
    } while (true);
    return { size, heroSize, rows, isHeroTitle, heroLineH, bodyLineH, dividerGap, width: Math.max(heroW, bodyW), height: totalHeight };
  }
  function draw3DRow(ctx, row, x, yy, fontSize, fontFamily, mat, renderScale, breath, sweepProgress, isHero) {
    ctx.font = `700 ${fontSize}px "${fontFamily}"`;
    const rowW = ctx.measureText(row).width;
    const outlineW = Math.max(3, fontSize / 15);
    const depthScale = Math.max(0.65, Math.min(1.25, fontSize / 88));
    const layers = mat.extrusionLayers;
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    for (let k = layers; k >= 1; k--) {
      const t = layers > 1 ? (k - 1) / (layers - 1) : 1;
      const dx = mat.stepX * k * depthScale;
      const dy = mat.stepY * k * depthScale;
      const col = mixHex(mat.extrusionStart, mat.extrusionEnd, t);
      if (k === layers) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
        ctx.shadowBlur = 14 * renderScale;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 6 * renderScale;
      } else {
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }
      ctx.strokeStyle = col;
      ctx.lineWidth = outlineW;
      ctx.strokeText(row, x + dx, yy + dy);
      ctx.fillStyle = col;
      ctx.fillText(row, x + dx, yy + dy);
    }
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    if (mat.secondaryGlowColor) {
      ctx.shadowColor = rgbaStr(mat.secondaryGlowColor, mat.secondaryGlowAlpha * breath);
      ctx.shadowBlur = (mat.glowBlur + 8) * breath * renderScale;
      ctx.strokeStyle = mat.outline;
      ctx.lineWidth = outlineW;
      ctx.strokeText(row, x, yy);
    }
    ctx.shadowColor = rgbaStr(mat.glowColor, mat.glowAlpha * breath);
    ctx.shadowBlur = mat.glowBlur * breath * renderScale;
    ctx.strokeStyle = mat.outline;
    ctx.lineWidth = outlineW;
    ctx.strokeText(row, x, yy);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    const grad = ctx.createLinearGradient(0, yy - fontSize * 0.52, 0, yy + fontSize * 0.52);
    for (let i = 0; i < mat.stops.length; i++) grad.addColorStop(mat.stops[i][0], mat.stops[i][1]);
    ctx.fillStyle = grad;
    ctx.fillText(row, x, yy);
    if (isHero) {
      const bevel = ctx.createLinearGradient(0, yy - fontSize * 0.52, 0, yy + fontSize * 0.12);
      bevel.addColorStop(0, 'rgba(255, 255, 255, 0.26)');
      bevel.addColorStop(0.55, 'rgba(255, 255, 255, 0.06)');
      bevel.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = bevel;
      ctx.fillText(row, x, yy);
    }
    if (sweepProgress !== null) {
      const halfSpan = Math.max(rowW, 380) * 0.65 + fontSize;
      const cx = x + (sweepProgress * 2 - 1) * halfSpan;
      const bandW = Math.max(110, fontSize * 1.55);
      const sweepGrad = ctx.createLinearGradient(cx - bandW, yy - bandW * 0.45, cx + bandW, yy + bandW * 0.45);
      sweepGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sweepGrad.addColorStop(0.36, 'rgba(255, 255, 255, 0)');
      sweepGrad.addColorStop(0.50, mat.shimmerColor);
      sweepGrad.addColorStop(0.64, 'rgba(255, 255, 255, 0)');
      sweepGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sweepGrad;
      ctx.fillText(row, x, yy);
    }
  }
  function drawThemeDivider(ctx, x, dividerY, boxWidth, mat, renderScale, breath) {
    const halfW = Math.min(560, Math.max(200, boxWidth * 0.54));
    const grad = ctx.createLinearGradient(x - halfW, dividerY, x + halfW, dividerY);
    for (let i = 0; i < mat.dividerStops.length; i++) grad.addColorStop(mat.dividerStops[i][0], mat.dividerStops[i][1]);
    ctx.save();
    ctx.shadowColor = rgbaStr(mat.glowColor, Math.min(1, mat.glowAlpha * 1.05 * breath));
    ctx.shadowBlur = 12 * breath * renderScale;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x - halfW, dividerY);
    ctx.lineTo(x - 16, dividerY - 2.1);
    ctx.lineTo(x - 12, dividerY);
    ctx.lineTo(x - 16, dividerY + 2.1);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x + 12, dividerY);
    ctx.lineTo(x + 16, dividerY - 2.1);
    ctx.lineTo(x + halfW, dividerY);
    ctx.lineTo(x + 16, dividerY + 2.1);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, dividerY - 9);
    ctx.lineTo(x + 9, dividerY);
    ctx.lineTo(x, dividerY + 9);
    ctx.lineTo(x - 9, dividerY);
    ctx.closePath();
    ctx.fillStyle = mat.diamond;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = mat.diamondBorder;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, dividerY - 4);
    ctx.lineTo(x + 4, dividerY);
    ctx.lineTo(x, dividerY + 4);
    ctx.lineTo(x - 4, dividerY);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  }
  function paint(canvas, state, now) {
    const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height);
    const timing = phase(state, now); if (!timing.visible) return;
    const original = state.active.settings, segmented = original.displayMode === 'segments';
    const s = segmented ? { ...original, text: timing.text } : original;
    const activeTheme = getActiveTheme();
    const key = JSON.stringify([s.font, s.size, s.text, s.motion, s.displayMode, activeTheme ? '3d' : 'classic']);
    let cached = layouts.get(canvas);
    if (!cached || cached.key !== key) {
      cached = { key, box: activeTheme ? layoutThemed(ctx, s) : layout(ctx, s) };
      layouts.set(canvas, cached);
    }
    const box = cached.box, progress = s.duration === 0 ? 0.5 : timing.elapsed / s.duration;
    let x = 960, y = Math.max(box.height / 2 + 32, Math.min(1080 - box.height / 2 - 32, s.y * 10.8));
    if (segmented) {
      if (s.motion === 'slide' || s.motion === 'left' || s.motion === 'right') x -= 180 * Math.pow(1 - Math.min(1, timing.elapsed / 0.45), 3);
    } else {
      if (s.motion === 'right') x = -box.width / 2 + (1920 + box.width) * progress;
      if (s.motion === 'left') x = 1920 + box.width / 2 - (1920 + box.width) * progress;
      if (s.motion === 'down') y = -box.height / 2 + (1080 + box.height) * progress;
      if (s.motion === 'up') y = 1080 + box.height / 2 - (1080 + box.height) * progress;
    }
    const motionAlpha = segmented ? s.motion === 'fade' ? Math.max(0, Math.min(1, timing.elapsed / 0.35, (s.segmentSeconds - timing.elapsed) / 0.35)) : 1 : s.motion === 'fade' && s.duration !== 0 ? Math.min(1, timing.elapsed / 0.35, (s.duration - timing.elapsed) / 0.35) : 1;
    ctx.save(); ctx.scale(canvas.width / 1920, canvas.height / 1080);
    if (!activeTheme) {
      ctx.globalAlpha = motionAlpha;
      ctx.font = `700 ${box.size}px "${s.font}"`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = s.color; ctx.strokeStyle = '#080b14'; ctx.lineWidth = Math.max(2, box.size / 18); ctx.lineJoin = 'round';
      ctx.shadowColor = '#000c'; ctx.shadowBlur = 10;
      box.rows.forEach((row,index) => { const yy = y + (index - (box.rows.length - 1) / 2) * box.size * 1.35; ctx.strokeText(row, x, yy); ctx.fillText(row, x, yy); });
      ctx.restore();
      return;
    }
    const renderScale = Math.max(0.25, canvas.width / 1920);
    const mat = buildThemeMaterial(activeTheme, s.color);
    const elapsed = Math.max(0, timing.elapsed);
    let revealScale = 1, revealAlpha = 1, sweepProgress = null;
    if (elapsed < 0.65) {
      const p = elapsed / 0.65;
      const easeOut = 1 - Math.pow(1 - p, 3);
      revealScale = 1.15 - 0.15 * easeOut;
      revealAlpha = Math.min(1, 1 - Math.pow(1 - p, 2.2));
      sweepProgress = Math.max(0, Math.min(1, p));
    } else {
      const cycle = (elapsed - 0.65) % 2.6;
      if (cycle < 0.85) sweepProgress = cycle / 0.85;
    }
    const breath = elapsed >= 0.65 ? (1 + 0.12 * Math.sin((elapsed - 0.65) * 2.1)) : 1;
    ctx.globalAlpha = Math.max(0, Math.min(1, motionAlpha * revealAlpha));
    if (revealScale !== 1) {
      ctx.translate(x, y);
      ctx.scale(revealScale, revealScale);
      ctx.translate(-x, -y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (box.isHeroTitle) {
      const topY = y - box.height / 2;
      const row0Y = topY + box.heroLineH / 2;
      const dividerY = topY + box.heroLineH + box.dividerGap / 2;
      draw3DRow(ctx, box.rows[0], x, row0Y, box.heroSize, s.font, mat, renderScale, breath, sweepProgress, true);
      drawThemeDivider(ctx, x, dividerY, box.width, mat, renderScale, breath);
      for (let idx = 1; idx < box.rows.length; idx++) {
        const rowY = topY + box.heroLineH + box.dividerGap + (idx - 0.5) * box.bodyLineH;
        draw3DRow(ctx, box.rows[idx], x, rowY, box.size, s.font, mat, renderScale, breath, sweepProgress, false);
      }
    } else {
      for (let idx = 0; idx < box.rows.length; idx++) {
        const rowY = y + (idx - (box.rows.length - 1) / 2) * box.bodyLineH;
        draw3DRow(ctx, box.rows[idx], x, rowY, box.size, s.font, mat, renderScale, breath, sweepProgress, false);
      }
    }
    ctx.restore();
  }
  return { defaults, motions, normalize, segments, phase, layout, paint, invalidate: canvas => layouts.delete(canvas) };
})(fonts);
})(typeof globalThis !== 'undefined' ? globalThis : this);