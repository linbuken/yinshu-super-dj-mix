(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RenderCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, min, max, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, min, max) : def;
  };

  function normalizeStyle(s) {
    s = s || {};
    return {
      fontSizeVw: num(s.fontSizeVw != null ? s.fontSizeVw : s.fontSize, 2, 12, 5.2),
      fontLatin: String(s.fontLatin || 'Anton'),
      fontCjk: String(s.fontCjk || 'Smiley Sans'),
      sungColor: s.sungColor || '#ffffff',
      unsungColor: s.unsungColor || '#5b6472',
      strokeColor: s.strokeColor || '#000000',
      strokeWidth: num(s.strokeWidth, 0, 12, 0),
      glowColor: s.glowColor || '#34d399',
      glowSize: num(s.glowSize, 0, 60, 18),
      letterSpacing: num(s.letterSpacing, -0.05, 0.4, 0.02),
      enter: s.enter || 'fade-up',
      exit: s.exit || 'fade-out',
      align: s.align === 'bottom' ? 'bottom' : 'middle',
      variant: s.variant || 'off',
      holdTail: s.holdTail !== false,
      countdown: s.countdown !== false,
      staggerMs: num(s.staggerMs, 0, 80, 0),
      charRandom: s.charRandom === true,
      emphasis: normalizeEmphasis(s.emphasis),
      layout: LAYOUTS.has(s.layout) ? s.layout : 'standard',
      template: String(s.template || ''),
      intensity: num(s.intensity, 0, 1, 0.8),
      shadow: normalizeShadow(s.shadow),
      gradient: normalizeGradient(s.gradient),
      fadeInMs: num(s.fadeInMs, 100, 2000, 450),
      fadeOutMs: num(s.fadeOutMs, 100, 2000, 450),
      tailHoldMs: num(s.tailHoldMs, 0, 3000, 350),
      offsetX: num(s.offsetX, -30, 30, 0),
      offsetY: num(s.offsetY, -30, 30, 0),
      prevOffsetY: num(s.prevOffsetY, -20, 20, 0),
      nextOffsetY: num(s.nextOffsetY, -20, 20, 0),
      titleCard: normalizeTitleCard(s.titleCard)
    };
  }

  function normalizeEmphasis(input) {
    const e = input && typeof input === 'object' ? input : {};
    const rawWords = typeof e.words === 'string' ? e.words : '';
    const seen = new Set();
    const words = rawWords.split(/[\s,，、;；|]+/).map(w => w.trim()).filter(w => {
      if (!w || seen.has(w)) return false;
      seen.add(w);
      return true;
    }).slice(0, 12).map(w => w.slice(0, 20));
    const color = /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '#ffe24a';
    return {
      enabled: e.enabled === true,
      words: words.join(','),
      color,
      scale: num(e.scale, 1, 1.6, 1.15),
      box: e.box === true
    };
  }

  function buildEmphasisRanges(text, emphasis) {
    if (!emphasis || !emphasis.enabled) return [];
    const words = String(emphasis.words || '').split(/[\s,，、;；|]+/)
      .map(w => Array.from(w.trim()).map(c => c.toLowerCase()))
      .filter(w => w.length);
    if (!words.length) return [];
    const chars = Array.from(String(text || '')).map(c => c.toLowerCase());
    const hits = [];
    for (const w of words) {
      for (let i = 0; i + w.length <= chars.length; i++) {
        let ok = true;
        for (let k = 0; k < w.length; k++) {
          if (chars[i + k] !== w[k]) { ok = false; break; }
        }
        if (ok) hits.push({ start: i, end: i + w.length, len: w.length });
      }
    }
    hits.sort((a, b) => a.start - b.start || b.len - a.len);
    const ranges = [];
    let lastEnd = 0;
    for (const h of hits) {
      if (h.start < lastEnd) continue;
      ranges.push({
        start: h.start,
        end: h.end,
        color: emphasis.color,
        scale: emphasis.scale,
        box: emphasis.box
      });
      lastEnd = h.end;
    }
    return ranges;
  }

  function hash01(n) {
    const x = Math.sin((Number(n) || 0) * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function readableTextOn(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '#101010';
    const r = parseInt(m[1].slice(0, 2), 16) / 255;
    const g = parseInt(m[1].slice(2, 4), 16) / 255;
    const b = parseInt(m[1].slice(4, 6), 16) / 255;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.58 ? '#101010' : '#ffffff';
  }

  function normalizeTitleCard(input) {
    const c = input && typeof input === 'object' ? input : {};
    const text = v => String(v || '').trim().slice(0, 100);
    const start = num(c.start, 0, 36000, 3);
    let end = num(c.end, 0, 36000, 8);
    if (end <= start) end = Math.min(36000, start + 5);
    return {
      enabled: c.enabled === true,
      title: text(c.title),
      artist: text(c.artist),
      creator: text(c.creator),
      start,
      end,
      template: ['classic', 'neon', 'minimal', 'gold'].includes(c.template) ? c.template : 'classic',
      accent: /^#[0-9a-f]{6}$/i.test(c.accent || '') ? c.accent : '#38f3ff',
      base: /^#[0-9a-f]{6}$/i.test(c.base || '') ? c.base : '#ffffff',
      outline: /^#[0-9a-f]{6}$/i.test(c.outline || '') ? c.outline : '#101010',
      outlineWidth: num(c.outlineWidth, 0, 12, 3),
      shadow: c.shadow !== false,
      fadeIn: num(c.fadeIn, 0, 2, 0.3),
      fadeOut: num(c.fadeOut, 0, 2, 0.3)
    };
  }

  function normalizeShadow(input) {
    const s = input && typeof input === 'object' ? input : {};
    return {
      enabled: s.enabled === true,
      color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#000000',
      blur: num(s.blur, 0, 60, 14),
      x: num(s.x, -20, 20, 0),
      y: num(s.y, -20, 20, 5),
      opacity: num(s.opacity, 0, 100, 55)
    };
  }

  function normalizeGradient(input) {
    const g = input && typeof input === 'object' ? input : {};
    const color = (v, def) => /^#[0-9a-f]{6}$/i.test(v || '') ? v : def;
    return {
      enabled: g.enabled === true,
      c0: color(g.c0, '#34d399'),
      c1: color(g.c1, '#67e8f9'),
      c2: color(g.c2, '#a78bfa'),
      sweep: g.sweep === 'even' ? 'even' : 'follow'
    };
  }

  function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || ''));
    if (!m) return `rgba(52,211,153,${alpha})`;
    let h = m[1];
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function fontPx(style, width, height) {
    return Math.max(8, Math.round((style.fontSizeVw / 100) * (16 / 9) * Math.min(width, height)));
  }

  function setFont(ctx, px, family, weight) {
    ctx.font = `${weight || 800} ${px}px "${family}"`;
  }

  const measureCache = new Map();
  function measure(ctx, ch, px, family, weight) {
    const key = px + '|' + family + '|' + (weight || 800) + '|' + ch;
    let w = measureCache.get(key);
    if (w == null) {
      setFont(ctx, px, family, weight);
      w = ctx.measureText(ch).width;
      if (measureCache.size > 20000) measureCache.clear();
      measureCache.set(key, w);
    }
    return w;
  }

  /** 按空白/中英文切单元，做贪心换行；返回 [{text,start,end}] */
  function wrapText(ctx, text, px, style, maxW) {
    const chars = Array.from(String(text || ''));
    const units = [];
    let i = 0;
    while (i < chars.length) {
      const c = chars[i];
      if (/\s/.test(c)) {
        units.push({ text: c, start: i, end: i + 1, space: true });
        i++;
      } else if (CJK.test(c)) {
        units.push({ text: c, start: i, end: i + 1 });
        i++;
      } else {
        let j = i;
        while (j < chars.length && !/\s/.test(chars[j]) && !CJK.test(chars[j])) j++;
        units.push({ text: chars.slice(i, j).join(''), start: i, end: j });
        i = j;
      }
    }

    const spacing = style.letterSpacing * px;
    const widthOf = u => {
      let w = 0;
      for (const ch of Array.from(u.text)) {
        const family = CJK.test(ch) ? style.fontCjk : style.fontLatin;
        w += measure(ctx, ch, px, family, 800) + spacing;
      }
      return w;
    };

    const lines = [];
    let line = { units: [], text: '', start: 0, end: 0, width: 0 };
    for (const u of units) {
      const w = widthOf(u);
      if (!line.units.length && u.space) continue;
      if (line.units.length && line.width + w > maxW) {
        lines.push(line);
        line = { units: [], text: '', start: u.start, end: u.end, width: 0 };
        if (u.space) continue;
      }
      line.units.push(u);
      line.text += u.text;
      line.width += w;
      line.end = u.end;
    }
    if (line.units.length) lines.push(line);
    if (!lines.length) lines.push({ units: [], text: '', start: 0, end: 0, width: 0 });
    return lines;
  }

  /** 逐字对应的 token 信息：{ id, k, n }（第 k 个字 / 共 n 个字） */
  function tokenIndexFor(seg, tokens) {
    const len = Array.from(String(seg.text || '')).length;
    const map = new Array(len).fill(null);
    let ci = 0;
    for (const id of (seg.tokenIds || [])) {
      const t = tokens[id];
      if (!t) continue;
      const chars = Array.from(String(t.text || ''));
      for (let k = 0; k < chars.length; k++) {
        if (ci >= len) break;
        map[ci++] = { id, k, n: chars.length };
      }
    }
    return map;
  }

  function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }

  /* ---------- 版式 ---------- */

  const LAYOUTS = new Set(['standard', 'lower', 'solo', 'spotlight', 'vertical', 'split', 'poster', 'minimal']);

  const LAYOUT_CONF = {
    standard:  { size: 1,    prev: .42, showPrev: true,  showNext: true,  align: 'center', y: 'middle', maxW: .92, gap: .45 },
    lower:     { size: 1.18, prev: .36, showPrev: true,  showNext: true,  align: 'center', y: 'bottom', maxW: .90, gap: .40, bottom: .08 },
    solo:      { size: 1.12, prev: .42, showPrev: false, showNext: false, align: 'center', y: 'middle', maxW: .90, gap: .45 },
    spotlight: { size: 1.28, prev: .36, showPrev: false, showNext: false, align: 'center', y: 'middle', maxW: .86, gap: .45 },
    vertical:  { size: 1.00, prev: .34, showPrev: false, showNext: false, align: 'center', y: 'middle', maxW: .78, gap: .40 },
    split:     { size: .98,  prev: .34, showPrev: true,  showNext: true,  align: 'left',   y: 'middle', maxW: .82, gap: .40, x: .075 },
    poster:    { size: 1.45, prev: .30, showPrev: false, showNext: true,  align: 'left',   y: 'top',    maxW: .86, gap: .38, x: .065, top: .14 },
    minimal:   { size: .68,  prev: .34, showPrev: false, showNext: false, align: 'center', y: 'bottom', maxW: .88, gap: .40, bottom: .11 }
  };

  function layoutConf(name) {
    return LAYOUT_CONF[LAYOUTS.has(name) ? name : 'standard'];
  }

  function enterTransform(name, p, intensity) {
    const e = easeOutCubic(p);
    const a = clamp(intensity == null ? 1 : intensity, 0, 1);
    const k = 0.2 + 0.8 * a;
    const out = { alpha: e, dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 };
    switch (name) {
      case 'fade': out.alpha = 0.2 + 0.8 * e; break;
      case 'fade-up': out.alpha = e; out.dy = (1 - e) * 0.5 * k; break;
      case 'fade-down': out.alpha = e; out.dy = -(1 - e) * 0.5 * k; break;
      case 'zoom-in': out.alpha = e; out.sx = out.sy = 1 - 0.28 * k * (1 - e); break;
      case 'zoom-out': out.alpha = e; out.sx = out.sy = 1 + 0.35 * k * (1 - e); break;
      case 'slide-left': out.alpha = e; out.dx = (1 - e) * 1.2 * k; break;
      case 'slide-right': out.alpha = e; out.dx = -(1 - e) * 1.2 * k; break;
      case 'flip-in': out.alpha = e; out.sy = 1 - 0.8 * k * (1 - e); out.sx = 1 - 0.12 * k * (1 - e); break;
      case 'neon-pop':
        out.alpha = p < 0.35 ? p / 0.35 : (p < 0.45 ? 0.35 : (p < 0.6 ? 0.55 + (p - 0.45) * 3 : 1));
        out.sx = out.sy = 1 - 0.1 * k * (1 - e);
        break;
      case 'bounce-in': {
        const spring = p < 0.6 ? 0.6 + 0.48 * (p / 0.6) : (p < 0.8 ? 1.08 - 0.11 * ((p - 0.6) / 0.2) : 0.97 + 0.03 * ((p - 0.8) / 0.2));
        out.alpha = Math.min(1, p * 3);
        out.sx = out.sy = 1 + (spring - 1) * k;
        break;
      }
      case 'wipe': out.alpha = e; out.sx = 0.12 + 0.88 * e; break;
      case 'swing':
        out.alpha = e;
        out.dx = Math.sin((1 - e) * Math.PI * 2) * 0.32 * k;
        out.angle = Math.sin((1 - e) * Math.PI * 2) * 0.07 * k;
        break;
      case 'tilt':
        out.alpha = e;
        out.angle = -0.16 * k * (1 - e);
        out.dy = (1 - e) * 0.08 * k;
        break;
      case 'breathe': out.alpha = e; out.sx = out.sy = 1 - 0.08 * k * (1 - e); break;
      case 'chromatic-split':
        out.alpha = e; out.dx = Math.sin((1 - e) * Math.PI * 2) * 0.06 * k;
        break;
      case 'glitch':
        out.alpha = p < 0.18 ? 0.35 : e;
        out.dx = (((p * 41) % 1) - 0.5) * 0.22 * k * (1 - e);
        out.dy = (((p * 17) % 1) - 0.5) * 0.05 * k * (1 - e);
        break;
      case 'cinematic-zoom': out.alpha = e; out.sx = out.sy = 0.74 + 0.26 * e; break;
      case 'ripple-waves':
        out.alpha = e; out.dy = Math.sin((1 - e) * Math.PI * 2) * 0.09 * k;
        out.sx = out.sy = 1 - 0.05 * (1 - e);
        break;
      case 'vertopen': out.alpha = e; out.sy = Math.max(0.02, e); break;
      case 'vertclose': out.alpha = e; out.sy = Math.max(0.02, 1 - (1 - e) * 0.9); break;
      case 'horzopen': out.alpha = e; out.sx = Math.max(0.02, e); break;
      case 'horzclose': out.alpha = e; out.sx = Math.max(0.02, 1 - (1 - e) * 0.9); break;
      case 'circleopen': out.alpha = e; out.sx = out.sy = 0.18 + 0.82 * e; break;
      case 'circleclose': out.alpha = e; out.sx = out.sy = 1 - 0.82 * (1 - e); break;
      case 'hblur':
      case 'dissolve':
      case 'pixelize': out.alpha = e; break;
      case 'diagtl': out.alpha = e; out.dx = (1 - e) * 0.55 * k; out.dy = (1 - e) * 0.35 * k; break;
      case 'diagtr': out.alpha = e; out.dx = -(1 - e) * 0.55 * k; out.dy = (1 - e) * 0.35 * k; break;
      case 'diagbl': out.alpha = e; out.dx = (1 - e) * 0.55 * k; out.dy = -(1 - e) * 0.35 * k; break;
      case 'diagbr': out.alpha = e; out.dx = -(1 - e) * 0.55 * k; out.dy = -(1 - e) * 0.35 * k; break;
      case 'blur-in':
      case 'none':
      default: break;
    }
    return out;
  }

  function exitTransform(name, p, intensity) {
    const e = easeOutCubic(p);
    const a = clamp(intensity == null ? 1 : intensity, 0, 1);
    const k = 0.2 + 0.8 * a;
    const out = { alpha: 1 - e, dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 };
    switch (name) {
      case 'fade-out': break;
      case 'fade-up-out': out.dy = -e * k; break;
      case 'fade-down-out': out.dy = e * k; break;
      case 'zoom-out-soft': out.sx = out.sy = 1 - 0.18 * k * e; break;
      case 'blur-out': break;
      case 'slide-out-up': out.dy = -0.9 * k * e; break;
      case 'slide-out-down': out.dy = 0.9 * k * e; break;
      case 'slide-out-left': out.dx = -1.0 * k * e; break;
      case 'slide-out-right': out.dx = 1.0 * k * e; break;
      case 'zoom-in-out': out.sx = out.sy = 1 + 0.35 * k * e; break;
      case 'pop-out': out.sx = out.sy = 1 + Math.sin(e * Math.PI) * 0.22 * k; break;
      case 'flip-out': out.sy = 1 - 0.8 * k * e; out.sx = 1 - 0.12 * k * e; break;
      case 'wipe-out': out.sx = 1 - 0.85 * e; break;
      case 'swing-out':
        out.dx = Math.sin(e * Math.PI * 2) * 0.22 * k;
        out.angle = Math.sin(e * Math.PI) * 0.09 * k;
        break;
      case 'drop-out': out.dy = 1.1 * k * e; out.alpha = (1 - e) * (1 - e); break;
      case 'chromatic-split': out.dx = Math.sin(e * Math.PI * 2) * 0.07 * k; break;
      case 'glitch':
        out.alpha = e > 0.72 ? 0.35 * (1 - e) : 1 - e;
        out.dx = (((e * 37) % 1) - 0.5) * 0.24 * k;
        break;
      case 'cinematic-zoom': out.sx = out.sy = 1 + 0.32 * k * e; break;
      case 'ripple-waves':
        out.dy = Math.sin(e * Math.PI * 2) * 0.09 * k;
        out.sx = out.sy = 1 - 0.05 * e;
        break;
      case 'vertclose': out.sy = Math.max(0.02, 1 - 0.95 * e); break;
      case 'hblur':
      case 'dissolve':
      case 'pixelize': break;
      case 'horzclose': out.sx = Math.max(0.02, 1 - 0.95 * e); break;
      case 'circleclose': out.sx = out.sy = 1 - 0.82 * e; break;
      case 'diagtl': out.dx = -0.55 * k * e; out.dy = -0.35 * k * e; break;
      case 'diagtr': out.dx = 0.55 * k * e; out.dy = -0.35 * k * e; break;
      case 'diagbl': out.dx = -0.55 * k * e; out.dy = 0.35 * k * e; break;
      case 'diagbr': out.dx = 0.55 * k * e; out.dy = 0.35 * k * e; break;
      default: break;
    }
    return out;
  }

  function makeSungFill(ctx, style, x0, x1, t) {
    const g = style.gradient;
    if (!g || !g.enabled || x1 - x0 < 1) return style.sungColor;
    const width = Math.max(1, x1 - x0);
    let left = x0;
    if (g.sweep === 'follow') {
      const phase = ((Number(t) || 0) % 6000) / 6000;
      left = x0 - width * (0.55 + phase * 1.1);
    }
    const grad = ctx.createLinearGradient(left, 0, left + width * 2, 0);
    grad.addColorStop(0, g.c0);
    grad.addColorStop(0.5, g.c1);
    grad.addColorStop(1, g.c2);
    return grad;
  }

  function applyTextShadow(ctx, style, W, H) {
    const sh = style.shadow;
    if (sh && sh.enabled) {
      const scale = Math.min(W, H) / 1080;
      ctx.shadowColor = hexToRgba(sh.color, sh.opacity / 100);
      ctx.shadowBlur = sh.blur * scale;
      ctx.shadowOffsetX = sh.x * scale;
      ctx.shadowOffsetY = sh.y * scale;
    } else if (style.glowSize > 0) {
      ctx.shadowColor = hexToRgba(style.glowColor, 0.55);
      ctx.shadowBlur = style.glowSize * (Math.min(W, H) / 1080) * 0.6;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
  }

  function drawRichLine(ctx, opts) {
    const { text, px, style, x, baseline, color, tokenMap, tokens, t, weight, alpha, spacingMul } = opts;
    const charOffset = opts.charOffset || 0;
    const progressMode = opts.progressMode || 'sweep';
    const chars = Array.from(String(text || ''));
    const spacing = style.letterSpacing * px * (spacingMul == null ? 1 : spacingMul);
    const glyphs = [];
    let cursor = x;

    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      const family = CJK.test(c) ? style.fontCjk : style.fontLatin;
      const w = measure(ctx, c, px, family, weight);
      const meta = tokenMap ? tokenMap[charOffset + i] : null;
      glyphs.push({ c, w, x: cursor, family, meta, em: null, emScale: 1 });
      cursor += w + spacing;
    }

    const emphasisRanges = opts.emphasisRanges || [];
    if (emphasisRanges.length) {
      for (const range of emphasisRanges) {
        const from = Math.max(0, range.start - charOffset);
        const to = Math.min(chars.length, range.end - charOffset);
        for (let idx = from; idx < to; idx++) {
          if (!glyphs[idx].em) glyphs[idx].em = range;
        }
      }
    }

    const templ = style.template;
    const wordFx = templ === 'fxWordScaleColor';
    const boxFx = templ === 'fxHighlightBox';
    const baseWidth = cursor - x;
    const sungFill = makeSungFill(ctx, style, x, x + baseWidth, t);
    let activeId = null;
    if (wordFx || boxFx) {
      for (const g of glyphs) {
        const tok = g.meta ? tokens[g.meta.id] : null;
        if (tok && t >= tok.startMs && t <= tok.endMs) { activeId = tok.id; break; }
      }
    }

    // 词级缩放：重新排字，当前词放大后把后面的字自然推开，避免叠字
    if (wordFx) {
      let cursor = x;
      for (const g of glyphs) {
        const active = !!(activeId && g.meta && g.meta.id === activeId);
        g.x = cursor;
        const scale = active ? 1.12 : (activeId ? 0.96 : 1);
        g.emScale = scale;
        cursor += g.w * scale + spacing + (active ? px * 0.04 : 0);
      }
      const shift = (cursor - x - baseWidth) / 2;
      if (opts.center && Math.abs(shift) > 0.01) for (const g of glyphs) g.x -= shift;
    } else if (glyphs.some(g => g.em)) {
      // 静态关键词强调：放大强调字并重新排字，避免压住相邻字
      let cursor = x;
      for (const g of glyphs) {
        g.x = cursor;
        const scale = g.em ? g.em.scale : 1;
        g.emScale = scale;
        cursor += g.w * scale + spacing + (g.em ? px * (scale - 1) * 0.12 : 0);
      }
      const shift = (cursor - x - baseWidth) / 2;
      if (opts.center && Math.abs(shift) > 0.01) for (const g of glyphs) g.x -= shift;
    }

    // 关键词强调底色块：在文字下方先铺色块
    if (!boxFx && emphasisRanges.some(r => r.box)) {
      for (const range of emphasisRanges) {
        if (!range.box) continue;
        const hit = glyphs.filter(g => g.em === range && g.w > 0);
        if (!hit.length) continue;
        const first = hit[0];
        const last = hit[hit.length - 1];
        const bx = first.x - px * 0.1;
        const bw = (last.x + last.w * (last.emScale || 1)) - first.x + px * 0.2;
        const by = baseline - px * 1.02;
        const bh = px * 1.36;
        ctx.save();
        ctx.fillStyle = hexToRgba(range.color, 0.96);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = hexToRgba('#ffffff', 0.28);
        ctx.lineWidth = Math.max(1, px * 0.018);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }
    }

    // 高亮框：在文字下方先铺一个色块，当前 token 的所有字共用一个框
    if (boxFx && activeId) {
      const active = glyphs.filter(g => g.meta && g.meta.id === activeId && g.w > 0);
      if (active.length) {
        const first = active[0];
        const last = active[active.length - 1];
        const bx = first.x - px * 0.12;
        const bw = last.x + last.w - first.x + px * 0.24;
        const by = baseline - px * 1.02;
        const bh = px * 1.36;
        ctx.save();
        ctx.fillStyle = hexToRgba(style.sungColor, 0.9);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = hexToRgba('#ffffff', 0.28);
        ctx.lineWidth = Math.max(1, px * 0.018);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }
    }

    ctx.save();
    ctx.globalAlpha *= (alpha == null ? 1 : alpha);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';

    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      const c = g.c;
      if (!g.w) continue;
      const meta = g.meta;
      const tok = meta ? tokens[meta.id] : null;
      const active = !!(activeId && meta && meta.id === activeId);
      const em = g.em;
      let drawPx = px;
      let fillColor = color || style.unsungColor;
      let glyphAlpha = 1;
      let emOverride = false;

      if (wordFx) {
        if (active) {
          drawPx = px * 1.12;
          fillColor = sungFill;
        } else if (em) {
          emOverride = true;
          fillColor = em.box ? readableTextOn(em.color) : em.color;
          glyphAlpha = activeId ? 0.85 : 1;
        } else if (activeId) {
          drawPx = px * 0.96;
          fillColor = style.unsungColor;
          glyphAlpha = 0.5;
        }
      } else if (boxFx && active) {
        fillColor = '#ffffff';
      } else if (em) {
        emOverride = true;
        fillColor = em.box ? readableTextOn(em.color) : em.color;
        if (em.scale !== 1) drawPx = px * em.scale;
      }

      // 逐字错峰入场（由 renderFrame 在 staggerMs > 0 时传入）
      let ctr = null;
      if (opts.charEnter) {
        const ce = opts.charEnter;
        const count = Math.max(1, ce.charCount || 1);
        const span = Math.min(Math.max(0, ce.staggerMs || 0) * Math.max(0, count - 1), Math.max(0, ce.maxWindowMs == null ? 480 : ce.maxWindowMs));
        let delayMs;
        if (ce.random) {
          const seed = (charOffset + gi + 1) * 12.9898 + ((c && c.codePointAt(0)) || 65) * 0.317;
          delayMs = hash01(seed) * span;
        } else {
          const step = count > 1 ? span / (count - 1) : 0;
          delayMs = Math.min(count - 1, Math.max(0, charOffset + gi)) * step;
        }
        const cp = clamp((ce.t - ce.startMs - delayMs) / Math.max(1, ce.durationMs || 450), 0, 1);
        ctr = enterTransform(ce.enter, cp, ce.intensity);
        if (ctr.alpha <= 0.001) continue;
      }

      setFont(ctx, drawPx, g.family, weight);
      ctx.save();
      ctx.globalAlpha *= glyphAlpha * (ctr ? clamp(ctr.alpha, 0, 1) : 1);
      if (ctr) {
        const anchorX = g.x + g.w * (g.emScale || 1) / 2;
        const anchorY = baseline - px * 0.34;
        ctx.translate(anchorX + ctr.dx * px, anchorY + ctr.dy * px);
        if (ctr.angle) ctx.rotate(ctr.angle);
        ctx.scale(ctr.sx, ctr.sy);
        ctx.translate(-anchorX, -anchorY);
      }
      if (drawPx !== px) {
        // 以字左边缘为锚点缩放，配合重新排字避免与相邻字重叠
        const cx = g.x;
        ctx.translate(cx, baseline);
        ctx.scale(drawPx / px, drawPx / px);
        ctx.translate(-cx, -baseline);
      }

      // 先描边，保证压住填充边缘
      if (style.strokeWidth > 0) {
        ctx.lineWidth = style.strokeWidth * (drawPx / px);
        ctx.strokeStyle = style.strokeColor;
        ctx.strokeText(c, g.x, baseline);
      }

      // 逐字进度：优先用 token 的起止时间，token 多字时再按字均分
      let p = 0;
      if (progressMode === 'full' || boxFx) {
        p = 1;
      } else if (wordFx) {
        p = active ? 1 : 0;
      } else if (progressMode === 'sweep' && tokenMap) {
        if (tok) {
          const span = Math.max(1, tok.endMs - tok.startMs);
          const sub = span / Math.max(1, meta.n);
          p = clamp((t - (tok.startMs + sub * meta.k)) / sub, 0, 1);
        }
      }

      // 未唱
      ctx.fillStyle = fillColor;
      ctx.fillText(c, g.x, baseline);
      // 已唱：按进度裁切
      if (p > 0 && !boxFx && !wordFx && !emOverride) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(g.x, baseline - px * 1.15, g.w * p + 0.5, px * 1.45);
        ctx.clip();
        ctx.fillStyle = sungFill;
        ctx.fillText(c, g.x, baseline);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /**
   * 画一组横向行，返回画完后的 y
   * align: center / left；x 仅 left 生效
   */
  function drawLineBlock(ctx, lines, px, style, opt) {
    let y = opt.top;
    for (const ln of lines) {
      const x = opt.align === 'left' ? opt.x : (opt.width - ln.width) / 2;
      const baseline = y + px * 0.98;
      drawRichLine(ctx, {
        text: ln.text, px, style, x, baseline,
        color: opt.color,
        tokenMap: opt.tokenMap, tokens: opt.tokens, t: opt.t,
        weight: opt.weight, alpha: opt.alpha,
        spacingMul: opt.spacingMul, charOffset: ln.start,
        progressMode: opt.progressMode,
        center: opt.align !== 'left',
        emphasisRanges: opt.emphasisRanges,
        charEnter: opt.charEnter
      });
      y += px * 1.35;
    }
    return y;
  }

  /** 竖排单字（右到左分列），返回实际占用高度 */
  function drawVerticalBlock(ctx, text, px, style, tokenMap, tokens, t, W, H) {
    const chars = Array.from(String(text || ''));
    if (!chars.length) return 0;
    const rowH = px * 1.08;
    const rows = Math.max(3, Math.min(4, Math.floor((H * 0.72) / rowH)));
    const cols = Math.ceil(chars.length / rows);
    const colW = px * 1.15;
    const totalW = cols * colW;
    const right = W / 2 + totalW / 2 - colW / 2;
    let maxRows = 0;
    for (let i = 0; i < chars.length; i++) {
      const col = Math.floor(i / rows);
      const row = i % rows;
      const count = Math.min(rows, chars.length - col * rows);
      maxRows = Math.max(maxRows, count);
      const x = right - col * colW;
      const top = H / 2 - count * rowH / 2;
      const baseline = top + row * rowH + px * 0.82;
      const c = chars[i];
      const family = CJK.test(c) ? style.fontCjk : style.fontLatin;
      const w = measure(ctx, c, px, family, 800);
      setFont(ctx, px, family, 800);
      if (style.strokeWidth > 0) {
        ctx.lineWidth = style.strokeWidth;
        ctx.strokeStyle = style.strokeColor;
        ctx.strokeText(c, x - w / 2, baseline);
      }
      const sungFill = makeSungFill(ctx, style, x - w / 2, x + w / 2, t);
      let p = 0;
      const meta = tokenMap ? tokenMap[i] : null;
      const tok = meta ? tokens[meta.id] : null;
      if (tok) {
        const span = Math.max(1, tok.endMs - tok.startMs);
        const sub = span / Math.max(1, meta.n);
        p = clamp((t - (tok.startMs + sub * meta.k)) / sub, 0, 1);
      } else {
        p = 1;
      }
      ctx.fillStyle = style.unsungColor;
      ctx.fillText(c, x - w / 2, baseline);
      if (p > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - w / 2 - 2, baseline - px, w + 4, px * 1.02 * p + 1);
        ctx.clip();
        ctx.fillStyle = sungFill;
        ctx.fillText(c, x - w / 2, baseline);
        ctx.restore();
      }
    }
    return maxRows * rowH;
  }

  function drawTemplateBackdrop(ctx, style, W, H, t, segs, idx, basePx, enterP) {
    const id = style.template;
    if (!id) return;
    const fill = style.sungColor;
    const base = style.unsungColor;

    if (id === 'club_lock_screen') {
      const nowText = segs[idx] ? String(segs[idx].text || '') : '';
      ctx.save();
      let bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#05070f');
      bg.addColorStop(0.55, '#071522');
      bg.addColorStop(1, '#0b1021');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      let glow = ctx.createRadialGradient(W * 0.78, H * 0.28, 0, W * 0.78, H * 0.28, W * 0.5);
      glow.addColorStop(0, hexToRgba(fill, 0.16));
      glow.addColorStop(0.5, hexToRgba('#3b82f6', 0.05));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      glow = ctx.createRadialGradient(W * 0.22, H * 0.82, 0, W * 0.22, H * 0.82, W * 0.3);
      glow.addColorStop(0, hexToRgba('#8b5cf6', 0.1));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // 顶部锁图标
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = Math.max(1, W * 0.0018);
      ctx.strokeRect(W * 0.49, H * 0.035, W * 0.02, H * 0.022);
      ctx.beginPath();
      ctx.arc(W * 0.5, H * 0.035, W * 0.007, Math.PI, 0);
      ctx.stroke();

      // 时间和日期（跟随本机时间；导出时按渲染时刻）
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][now.getDay()];
      const dateText = `${now.getMonth() + 1}月${now.getDate()}日 ${week}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.font = `200 ${Math.round(H * 0.145)}px "${style.fontLatin}"`;
      ctx.fillText(hhmm, W * 0.94, H * 0.23);
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.font = `500 ${Math.round(H * 0.026)}px "${style.fontCjk}"`;
      ctx.fillText(dateText, W * 0.94, H * 0.285);

      // 右侧通知卡
      const cardW = W * 0.34;
      const cardH = H * 0.19;
      const cardX = W * 0.59;
      const cardY = H * 0.66;
      ctx.fillStyle = 'rgba(8,13,22,.66)';
      ctx.fillRect(cardX, cardY, cardW, cardH);
      ctx.strokeStyle = 'rgba(255,255,255,.12)';
      ctx.lineWidth = Math.max(1, W * 0.0015);
      ctx.strokeRect(cardX, cardY, cardW, cardH);
      ctx.fillStyle = hexToRgba(fill, 0.9);
      ctx.fillRect(cardX, cardY, W * 0.004, cardH);
      // app icon
      ctx.fillStyle = hexToRgba(fill, 0.22);
      ctx.beginPath();
      ctx.arc(cardX + W * 0.034, cardY + H * 0.065, W * 0.014, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = hexToRgba(fill, 0.92);
      ctx.font = `700 ${Math.round(H * 0.024)}px "${style.fontCjk}"`;
      ctx.textAlign = 'left';
      ctx.fillText('♪', cardX + W * 0.026, cardY + H * 0.073);
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.font = `500 ${Math.round(H * 0.019)}px "${style.fontCjk}"`;
      ctx.fillText('正在播放 · 现场歌词', cardX + W * 0.056, cardY + H * 0.05);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.font = `700 ${Math.round(H * 0.028)}px "${style.fontCjk}"`;
      ctx.fillText(nowText || '等待歌词', cardX + W * 0.03, cardY + H * 0.105, cardW - W * 0.06);
      // 波形
      for (let i = 0; i < 18; i++) {
        const amp = 0.25 + 0.75 * Math.abs(Math.sin(t / 240 + i * 0.7));
        ctx.fillStyle = hexToRgba(fill, 0.25 + amp * 0.45);
        ctx.fillRect(cardX + W * 0.03 + i * W * 0.012, cardY + cardH - H * 0.037, W * 0.005, H * 0.012 + amp * H * 0.025);
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,.32)';
      ctx.font = `600 ${Math.round(H * 0.018)}px "${style.fontLatin}"`;
      ctx.fillText('LOCK SCREEN · LIVE LYRIC', W * 0.04, H * 0.06);
      ctx.restore();
      return;
    }

    if (id === 'club_now_playing') {
      const nowText = segs[idx] ? String(segs[idx].text || '') : '';
      ctx.save();
      let bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#070812');
      bg.addColorStop(0.55, '#0b1020');
      bg.addColorStop(1, '#111226');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const cardW = W * 0.25;
      const cardH = cardW;
      const cardX = W * 0.69;
      const cardY = H * 0.15;
      let glow = ctx.createRadialGradient(cardX + cardW * 0.5, cardY + cardH * 0.5, 0, cardX + cardW * 0.5, cardY + cardH * 0.5, cardW * 1.4);
      glow.addColorStop(0, hexToRgba(fill, 0.2));
      glow.addColorStop(0.55, hexToRgba('#7c3aed', 0.08));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // 专辑封面
      let cover = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
      cover.addColorStop(0, hexToRgba(fill, 0.95));
      cover.addColorStop(0.5, '#4c1d95');
      cover.addColorStop(1, '#111827');
      ctx.fillStyle = cover;
      ctx.fillRect(cardX, cardY, cardW, cardH);
      ctx.strokeStyle = 'rgba(255,255,255,.18)';
      ctx.lineWidth = Math.max(1, W * 0.0015);
      ctx.strokeRect(cardX, cardY, cardW, cardH);
      // 唱片纹路
      ctx.strokeStyle = 'rgba(255,255,255,.18)';
      for (let i = 1; i <= 5; i++) {
        ctx.beginPath();
        ctx.arc(cardX + cardW * 0.5, cardY + cardH * 0.5, cardW * (0.12 + i * 0.055), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(10,10,14,.82)';
      ctx.beginPath();
      ctx.arc(cardX + cardW * 0.5, cardY + cardH * 0.5, cardW * 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = hexToRgba(fill, 0.9);
      ctx.beginPath();
      ctx.arc(cardX + cardW * 0.5, cardY + cardH * 0.5, cardW * 0.022, 0, Math.PI * 2);
      ctx.fill();
      // 封面文字
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.font = `700 ${Math.round(H * 0.022)}px "${style.fontLatin}"`;
      ctx.fillText('NOW PLAYING', cardX, cardY - H * 0.035);
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.font = `500 ${Math.round(H * 0.018)}px "${style.fontCjk}"`;
      ctx.fillText('音术 Super DJ Mix · 现场混音', cardX, cardY + cardH + H * 0.038);

      // 进度条
      const barY = cardY + cardH + H * 0.07;
      const barW = cardW;
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      ctx.fillRect(cardX, barY, barW, H * 0.006);
      ctx.fillStyle = hexToRgba(fill, 0.95);
      ctx.fillRect(cardX, barY, barW * 0.42, H * 0.006);
      ctx.fillStyle = 'rgba(255,255,255,.7)';
      ctx.beginPath();
      ctx.arc(cardX + barW * 0.42, barY + H * 0.003, H * 0.007, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.45)';
      ctx.font = `500 ${Math.round(H * 0.016)}px "${style.fontLatin}"`;
      ctx.fillText('1:42', cardX, barY + H * 0.035);
      ctx.textAlign = 'right';
      ctx.fillText('3:58', cardX + barW, barY + H * 0.035);

      // 右侧当前歌词提示
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.font = `700 ${Math.round(H * 0.024)}px "${style.fontCjk}"`;
      ctx.fillText(nowText || '等待歌词', cardX, cardY + cardH + H * 0.18, cardW);
      ctx.restore();
      return;
    }

    if (id === 'fxWordScaleColor') {
      ctx.save();
      let bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#05060b');
      bg.addColorStop(0.55, '#0a1020');
      bg.addColorStop(1, '#04050a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(W * 0.5, H * 0.52, 0, W * 0.5, H * 0.52, W * 0.38);
      glow.addColorStop(0, hexToRgba(fill, 0.14));
      glow.addColorStop(0.55, hexToRgba('#f59e0b', 0.05));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.lineWidth = Math.max(1, W * 0.0008);
      for (let i = 0; i < 4; i++) {
        const y = H * (0.22 + i * 0.18);
        ctx.beginPath();
        ctx.moveTo(W * 0.18, y);
        ctx.lineTo(W * 0.82, y);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxHighlightBox') {
      ctx.save();
      let bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#0b0714');
      bg.addColorStop(0.55, '#160e28');
      bg.addColorStop(1, '#08060f');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(W * 0.62, H * 0.4, 0, W * 0.62, H * 0.4, W * 0.42);
      glow.addColorStop(0, hexToRgba(fill, 0.16));
      glow.addColorStop(0.6, hexToRgba('#6d28d9', 0.07));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      return;
    }

    if (id === 'club_fs_aurora_wall') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 5; i++) {
        const y = H * (0.12 + i * 0.18) + Math.sin(t / 2200 + i * 1.3) * H * 0.035;
        const g = ctx.createLinearGradient(0, y - H * 0.12, 0, y + H * 0.14);
        g.addColorStop(0, hexToRgba(i % 2 ? fill : '#7c5cff', 0));
        g.addColorStop(0.45, hexToRgba(i % 2 ? fill : '#7c5cff', 0.13));
        g.addColorStop(1, hexToRgba(i % 2 ? '#2ee6a8' : fill, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(-W * 0.1, y);
        ctx.bezierCurveTo(W * 0.28, y - H * 0.11, W * 0.62, y + H * 0.12, W * 1.1, y - H * 0.03);
        ctx.lineTo(W * 1.1, y + H * 0.16);
        ctx.bezierCurveTo(W * 0.62, y + H * 0.3, W * 0.28, y + H * 0.04, -W * 0.1, y + H * 0.18);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.max(16, Math.round(basePx * 0.64))}px "${style.fontCjk}"`;
      for (let k = -2; k <= 2; k++) {
        const seg = segs[idx + k];
        if (!seg) continue;
        const y = H * 0.25 + (k + 2) * H * 0.135 + Math.sin(t / 1800 + k) * H * 0.018;
        const x = W * (0.04 + ((k + 3) % 3) * 0.1);
        ctx.fillStyle = hexToRgba(fill, 0.05 + (2 - Math.abs(k)) * 0.018);
        ctx.fillText(seg.text, x, y, W * 0.92);
      }
      ctx.restore();
      return;
    }

    if (id === 'club_fs_vinyl_stage') {
      const cx = W * 0.5, cy = H * 0.5, R = Math.min(W, H) * 0.34;
      ctx.save();
      const disc = ctx.createRadialGradient(cx, cy, R * 0.08, cx, cy, R);
      disc.addColorStop(0, 'rgba(20,20,24,.92)');
      disc.addColorStop(0.62, 'rgba(6,7,10,.96)');
      disc.addColorStop(1, 'rgba(2,3,6,.98)');
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(fill, 0.24);
      ctx.lineWidth = Math.max(1, R * 0.006);
      for (let i = 1; i <= 7; i++) {
        ctx.beginPath();
        ctx.arc(cx, cy, R * (0.42 + i * 0.075), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle = hexToRgba(fill, 0.5);
      ctx.lineWidth = Math.max(2, R * 0.012);
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.62, -1.1, 1.4);
      ctx.stroke();
      const bars = 54;
      for (let i = 0; i < bars; i++) {
        const a = (i / bars) * Math.PI * 2 - Math.PI / 2;
        const amp = 0.35 + 0.65 * Math.abs(Math.sin(t / 260 + i * 0.37));
        const r1 = R * 1.04;
        const r2 = R * (1.12 + amp * 0.22);
        ctx.strokeStyle = hexToRgba(fill, 0.18 + amp * 0.32);
        ctx.lineWidth = Math.max(1, R * 0.012);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
        ctx.stroke();
      }
      ctx.fillStyle = hexToRgba(base, 0.9);
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.045, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (id === 'club_fs_cyber_matrix') {
      ctx.save();
      const horizon = H * 0.6;
      const sky = ctx.createLinearGradient(0, 0, 0, horizon);
      sky.addColorStop(0, hexToRgba(fill, 0.02));
      sky.addColorStop(1, hexToRgba(fill, 0.1));
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, W, horizon);
      ctx.strokeStyle = hexToRgba(fill, 0.18);
      ctx.lineWidth = 1;
      for (let i = 0; i <= 18; i++) {
        const x = (i / 18 - 0.5) * W * 1.6;
        ctx.beginPath();
        ctx.moveTo(W / 2 + x * 0.12, horizon);
        ctx.lineTo(W / 2 + x, H * 1.02);
        ctx.stroke();
      }
      for (let i = 1; i <= 12; i++) {
        const p = i / 12;
        const y = horizon + Math.pow(p, 2.1) * H * 0.42;
        ctx.strokeStyle = hexToRgba(fill, 0.08 + p * 0.14);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      const bars = 44;
      for (let i = 0; i < bars; i++) {
        const amp = 0.25 + 0.75 * Math.abs(Math.sin(t / 320 + i * 0.55));
        const bw = W / bars * 0.55;
        const x = i * W / bars;
        ctx.fillStyle = hexToRgba(fill, 0.2 + amp * 0.35);
        ctx.fillRect(x, H * 0.02, bw, H * 0.018 + amp * H * 0.035);
        ctx.fillRect(x, H * 0.94 - amp * H * 0.03, bw, H * 0.012 + amp * H * 0.03);
      }
      ctx.fillStyle = 'rgba(0,0,0,.1)';
      for (let y = 0; y < H; y += 4) ctx.fillRect(0, y, W, 1);
      ctx.restore();
      return;
    }

    if (id === 'club_fs_guochao_scroll') {
      ctx.save();
      const mist = ctx.createLinearGradient(0, H * 0.45, 0, H);
      mist.addColorStop(0, 'rgba(0,0,0,0)');
      mist.addColorStop(0.55, hexToRgba(base, 0.1));
      mist.addColorStop(1, 'rgba(0,0,0,.72)');
      ctx.fillStyle = mist;
      ctx.fillRect(0, H * 0.4, W, H * 0.6);
      for (let layer = 0; layer < 3; layer++) {
        const yBase = H * (0.62 + layer * 0.1);
        const alpha = 0.22 - layer * 0.055;
        ctx.fillStyle = `rgba(16,20,24,${alpha + 0.35})`;
        ctx.beginPath();
        ctx.moveTo(0, H);
        ctx.lineTo(0, yBase);
        for (let x = 0; x <= W; x += W / 8) {
          const y = yBase - Math.sin(x / W * Math.PI * (1.4 + layer * 0.5) + layer) * H * (0.06 + layer * 0.02);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = hexToRgba(fill, 0.32);
      ctx.lineWidth = Math.max(1, W * 0.002);
      ctx.strokeRect(W * 0.035, H * 0.06, W * 0.93, H * 0.88);
      const seal = Math.min(W, H) * 0.055;
      ctx.save();
      ctx.translate(W * 0.865, H * 0.15);
      ctx.rotate(-0.06);
      ctx.fillStyle = 'rgba(196,48,48,.82)';
      ctx.fillRect(-seal / 2, -seal / 2, seal, seal);
      ctx.strokeStyle = 'rgba(255,230,200,.75)';
      ctx.lineWidth = Math.max(1, seal * 0.05);
      ctx.strokeRect(-seal * 0.36, -seal * 0.36, seal * 0.72, seal * 0.72);
      ctx.fillStyle = '#ffe9c9';
      ctx.font = `700 ${Math.round(seal * 0.55)}px "KaiTi"`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('音', 0, 0);
      ctx.restore();
      ctx.restore();
      return;
    }

    if (id === 'club_fs_hk_neon_street' || id === 'club_hk_neon') {
      ctx.save();
      const glow = Math.max(8, W * 0.012);
      ctx.shadowBlur = glow;
      ctx.shadowColor = fill;
      ctx.strokeStyle = hexToRgba(fill, 0.7);
      ctx.lineWidth = Math.max(2, W * 0.003);
      ctx.strokeRect(W * 0.025, H * 0.06, W * 0.18, H * 0.22);
      ctx.strokeRect(W * 0.79, H * 0.68, W * 0.18, H * 0.2);
      ctx.shadowBlur = glow * 0.6;
      ctx.strokeStyle = hexToRgba(base, 0.55);
      ctx.beginPath();
      ctx.moveTo(W * 0.035, H * 0.33);
      ctx.lineTo(W * 0.19, H * 0.33);
      ctx.moveTo(W * 0.81, H * 0.64);
      ctx.lineTo(W * 0.955, H * 0.64);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = hexToRgba(fill, 0.08);
      ctx.fillRect(0, 0, W * 0.02, H);
      ctx.fillRect(W * 0.98, 0, W * 0.02, H);
      ctx.font = `700 ${Math.max(12, Math.round(H * 0.035))}px "Microsoft YaHei"`;
      ctx.textAlign = 'center';
      ctx.fillStyle = hexToRgba(fill, 0.5);
      ctx.fillText('夜 場', W * 0.115, H * 0.2);
      ctx.fillStyle = hexToRgba(base, 0.4);
      ctx.fillText('LIVE', W * 0.88, H * 0.81);
      ctx.restore();
      return;
    }

    if (id === 'club_fs_kinetic_cam' || id === 'club_jianying_impact') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 22; i++) {
        const y = (i / 22) * H;
        const off = Math.sin(t / 260 + i) * W * 0.02;
        ctx.strokeStyle = hexToRgba(i % 3 ? fill : base, 0.05 + (i % 5) * 0.015);
        ctx.lineWidth = Math.max(1, W * (0.001 + (i % 4) * 0.0008));
        ctx.beginPath();
        ctx.moveTo(0, y + off);
        ctx.lineTo(W * 0.22, y - H * 0.12);
        ctx.moveTo(W, y - off);
        ctx.lineTo(W * 0.78, y + H * 0.12);
        ctx.stroke();
      }
      if (id === 'club_jianying_impact') {
        ctx.fillStyle = hexToRgba(fill, 0.16);
        ctx.fillRect(W * 0.02, H * 0.18, W * 0.18, H * 0.1);
        ctx.fillStyle = hexToRgba(base, 0.12);
        ctx.fillRect(W * 0.8, H * 0.72, W * 0.18, H * 0.1);
      }
      ctx.restore();
      return;
    }

    if (id === 'club_fs_ripple_flow') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 7; i++) {
        const y = H * (0.18 + i * 0.11);
        const g = ctx.createLinearGradient(0, y - H * 0.04, 0, y + H * 0.06);
        g.addColorStop(0, hexToRgba(i % 2 ? fill : '#38bdf8', 0));
        g.addColorStop(0.5, hexToRgba(i % 2 ? fill : '#38bdf8', 0.1));
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, y);
        for (let x = 0; x <= W; x += W / 12) {
          ctx.lineTo(x, y + Math.sin(x / W * Math.PI * 3 + t / 900 + i) * H * 0.035);
        }
        ctx.lineTo(W, y + H * 0.09);
        ctx.lineTo(0, y + H * 0.09);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'club_fs_pop_stickers') {
      ctx.save();
      for (let i = 0; i < 14; i++) {
        const x = ((i * 0.37 + 0.08) % 1) * W;
        const y = ((i * 0.61 + 0.13) % 0.82 + 0.06) * H;
        const size = Math.min(W, H) * (0.025 + (i % 4) * 0.012);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.sin(t / 1400 + i) * 0.2);
        ctx.fillStyle = hexToRgba(i % 2 ? fill : base, 0.08 + (i % 3) * 0.025);
        if (i % 3 === 0) {
          ctx.beginPath();
          ctx.arc(0, 0, size, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-size, -size * 0.55, size * 2, size * 1.1);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    if (id === 'club_fs_cinema_widescreen' || id === 'club_cinema_epic') {
      ctx.save();
      const bar = Math.max(H * 0.08, (H - W / 2.39) / 2);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, bar);
      ctx.fillRect(0, H - bar, W, bar);
      const g = ctx.createRadialGradient(W * 0.5, 0, 0, W * 0.5, 0, H * 0.9);
      g.addColorStop(0, hexToRgba(fill, 0.16));
      g.addColorStop(0.55, hexToRgba(fill, 0.04));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 30; i++) {
        const x = ((i * 0.618) % 1) * W;
        const y = ((i * 0.37) % 1) * H;
        ctx.fillStyle = hexToRgba(fill, 0.04 + (i % 3) * 0.02);
        ctx.fillRect(x, y, Math.max(1, W * 0.0015), Math.max(1, W * 0.0015));
      }
      ctx.restore();
      return;
    }

    if (id === 'club_fs_starry_dream') {
      ctx.save();
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, hexToRgba(fill, 0.04));
      g.addColorStop(0.6, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 90; i++) {
        const x = ((i * 0.754 + 0.03) % 1) * W;
        const y = ((i * 0.381 + 0.04) % 1) * H;
        const a = 0.08 + 0.32 * Math.abs(Math.sin(t / 900 + i * 1.7));
        ctx.fillStyle = hexToRgba(i % 5 ? '#ffffff' : fill, a);
        ctx.fillRect(x, y, Math.max(1, W * 0.0018), Math.max(1, W * 0.0018));
      }
      for (let i = 0; i < 3; i++) {
        const x = W * (0.15 + i * 0.3);
        const y = H * (0.18 + i * 0.12);
        const len = W * (0.08 + i * 0.02);
        const lg = ctx.createLinearGradient(x, y, x + len, y + len * 0.45);
        lg.addColorStop(0, hexToRgba(fill, 0.5));
        lg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.strokeStyle = lg;
        ctx.lineWidth = Math.max(1, W * 0.0015);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + len, y + len * 0.45);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'club_cyber_spectrum') {
      ctx.save();
      const bars = 52;
      for (let i = 0; i < bars; i++) {
        const amp = 0.2 + 0.8 * Math.abs(Math.sin(t / 250 + i * 0.49));
        const bw = W / bars * 0.5;
        const x = i * W / bars;
        ctx.fillStyle = hexToRgba(i % 2 ? fill : base, 0.14 + amp * 0.35);
        ctx.fillRect(x, H * 0.02, bw, H * 0.03 + amp * H * 0.08);
        ctx.fillRect(x, H * 0.95 - amp * H * 0.07, bw, H * 0.02 + amp * H * 0.07);
      }
      ctx.fillStyle = 'rgba(0,0,0,.12)';
      for (let y = 0; y < H; y += 5) ctx.fillRect(0, y, W, 1);
      ctx.restore();
      return;
    }

    if (id === 'club_gold_3d') {
      ctx.save();
      const g = ctx.createRadialGradient(W / 2, H * 0.48, 0, W / 2, H * 0.48, Math.min(W, H) * 0.7);
      g.addColorStop(0, hexToRgba(fill, 0.16));
      g.addColorStop(0.55, hexToRgba(fill, 0.04));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 55; i++) {
        const x = ((i * 0.613 + 0.04) % 1) * W;
        const y = ((i * 0.271 + 0.1) % 1) * H;
        const a = 0.12 + 0.3 * Math.abs(Math.sin(t / 700 + i));
        ctx.fillStyle = hexToRgba(fill, a);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, W * (0.0015 + (i % 4) * 0.0008)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'club_guochao_ink') {
      ctx.save();
      for (let i = 0; i < 7; i++) {
        const x = W * (0.12 + (i * 0.13) % 0.8);
        const y = H * (0.2 + (i * 0.19) % 0.6);
        const r = Math.min(W, H) * (0.08 + (i % 3) * 0.06);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, 'rgba(12,16,20,.55)');
        g.addColorStop(0.55, 'rgba(12,16,20,.22)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(190,42,42,.7)';
      ctx.fillRect(W * 0.84, H * 0.13, Math.min(W, H) * 0.05, Math.min(W, H) * 0.05);
      ctx.restore();
      return;
    }

    if (id === 'club_aurora_glass') {
      ctx.save();
      const x = W * 0.08, y = H * 0.18, w = W * 0.84, h = H * 0.64;
      ctx.fillStyle = 'rgba(255,255,255,.045)';
      ctx.fillRect(x, y, w, h);
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, hexToRgba(fill, 0.5));
      g.addColorStop(0.5, hexToRgba(base, 0.12));
      g.addColorStop(1, hexToRgba(fill, 0.42));
      ctx.strokeStyle = g;
      ctx.lineWidth = Math.max(1, W * 0.003);
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath();
      ctx.moveTo(x, y + h * 0.25);
      ctx.lineTo(x + w * 0.45, y);
      ctx.lineTo(x + w * 0.6, y);
      ctx.lineTo(x, y + h * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    if (id === 'club_flame_drop') {
      ctx.save();
      for (let layer = 0; layer < 4; layer++) {
        const baseY = H * (0.78 + layer * 0.045);
        const g = ctx.createLinearGradient(0, baseY - H * 0.2, 0, H);
        g.addColorStop(0, hexToRgba(layer % 2 ? fill : '#ffb020', 0.04));
        g.addColorStop(0.65, hexToRgba(layer % 2 ? '#ff4d00' : fill, 0.2));
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let x = 0; x <= W; x += W / 16) {
          const y = baseY - Math.abs(Math.sin(x / W * Math.PI * 4 + t / 500 + layer)) * H * 0.12;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'club_laser_glitch') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 7; i++) {
        const x = ((i * 0.19 + t / 9000) % 1.2 - 0.1) * W;
        ctx.strokeStyle = hexToRgba(i % 2 ? fill : '#ff2d6a', 0.08 + (i % 3) * 0.04);
        ctx.lineWidth = Math.max(1, W * 0.002);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x - W * 0.35, H);
        ctx.stroke();
      }
      ctx.fillStyle = hexToRgba(fill, 0.06);
      ctx.fillRect(0, H * 0.24, W, H * 0.012);
      ctx.fillRect(0, H * 0.7, W, H * 0.008);
      ctx.restore();
      return;
    }

    if (id === 'club_ktv_spark') {
      ctx.save();
      for (let i = 0; i < 60; i++) {
        const x = ((i * 0.713 + 0.02) % 1) * W;
        const y = ((i * 0.317 + 0.1) % 1) * H;
        const a = 0.08 + 0.35 * Math.abs(Math.sin(t / 650 + i * 1.3));
        ctx.fillStyle = hexToRgba(i % 4 ? fill : '#ffffff', a);
        const s = Math.max(1, W * 0.002);
        ctx.fillRect(x - s, y, s * 2, s);
        ctx.fillRect(x, y - s, s, s * 2);
      }
      const g = ctx.createLinearGradient(0, H * 0.42, W, H * 0.58);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, hexToRgba(fill, 0.12));
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, H * 0.42, W, H * 0.16);
      ctx.restore();
      return;
    }

    if (id === 'fxPulse') {
      ctx.save();
      const p = (Math.sin(t / 170) + 1) / 2;
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.min(W, H) * (0.4 + p * 0.16));
      g.addColorStop(0, hexToRgba(fill, 0.12 + p * 0.08));
      g.addColorStop(0.55, hexToRgba(fill, 0.03));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = hexToRgba(fill, 0.14 + p * 0.12);
      ctx.lineWidth = Math.max(2, W * 0.004);
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, Math.min(W, H) * (0.22 + p * 0.18), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (id === 'fxNeonMarquee') {
      ctx.save();
      const off = (t / 18) % (W * 0.6);
      ctx.strokeStyle = hexToRgba(fill, 0.55);
      ctx.lineWidth = Math.max(2, W * 0.0035);
      ctx.shadowBlur = Math.max(8, W * 0.01);
      ctx.shadowColor = fill;
      ctx.strokeRect(W * 0.035, H * 0.09, W * 0.93, H * 0.82);
      ctx.shadowBlur = 0;
      const g = ctx.createLinearGradient(-W + off, 0, off, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, hexToRgba(fill, 0.5));
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, H * 0.088, W, Math.max(2, H * 0.005));
      ctx.fillRect(0, H * 0.905, W, Math.max(2, H * 0.005));
      ctx.restore();
      return;
    }

    if (id === 'fxGlassShatter' && enterP < 1) {
      ctx.save();
      const e = 1 - enterP;
      ctx.strokeStyle = hexToRgba(base, 0.25 * e);
      ctx.lineWidth = Math.max(1, W * 0.0015);
      for (let i = 0; i < 18; i++) {
        const a = i * 2.399;
        const r = Math.min(W, H) * (0.08 + e * 0.55);
        const cx = W / 2 + Math.cos(a) * r;
        const cy = H / 2 + Math.sin(a) * r;
        ctx.beginPath();
        ctx.moveTo(W / 2, H / 2);
        ctx.lineTo(cx, cy);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxParticleAssemble' && enterP < 1) {
      ctx.save();
      const e = 1 - enterP;
      for (let i = 0; i < 70; i++) {
        const a = i * 2.399;
        const r = Math.min(W, H) * (0.06 + e * (0.35 + (i % 9) * 0.04));
        const x = W / 2 + Math.cos(a) * r;
        const y = H / 2 + Math.sin(a) * r;
        ctx.fillStyle = hexToRgba(fill, 0.2 + (1 - e) * 0.5);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, W * 0.0025), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxMercury') {
      ctx.save();
      for (let i = 0; i < 8; i++) {
        const y = H * (0.15 + i * 0.1) + Math.sin(t / 1200 + i) * H * 0.02;
        const g = ctx.createLinearGradient(0, y, W, y + H * 0.05);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(0.35, hexToRgba(fill, 0.12));
        g.addColorStop(0.55, 'rgba(255,255,255,.22)');
        g.addColorStop(0.75, hexToRgba(base, 0.1));
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y, W, Math.max(1, H * 0.018));
      }
      ctx.restore();
      return;
    }

    if (id === 'fxMetroRun') {
      ctx.save();
      ctx.strokeStyle = hexToRgba(fill, 0.2);
      ctx.lineWidth = Math.max(1, W * 0.0015);
      for (let i = 0; i < 4; i++) {
        const y = H * (0.25 + i * 0.17);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
        for (let k = 0; k < 8; k++) {
          const x = ((k / 8 + t / 16000 + i * 0.07) % 1) * W;
          ctx.fillStyle = hexToRgba(k === 4 ? '#ffffff' : fill, 0.3 + (k % 3) * 0.15);
          ctx.beginPath();
          ctx.arc(x, y, Math.max(2, W * 0.004), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      return;
    }

    if (id === 'fxLaserEtch') {
      ctx.save();
      const x = (Math.sin(t / 1600) * 0.5 + 0.5) * W;
      ctx.strokeStyle = hexToRgba(fill, 0.35);
      ctx.lineWidth = Math.max(1, W * 0.002);
      ctx.beginPath();
      ctx.moveTo(x, H * 0.08);
      ctx.lineTo(x, H * 0.92);
      ctx.stroke();
      ctx.fillStyle = hexToRgba(fill, 0.06);
      ctx.fillRect(0, H * 0.08, x, H * 0.84);
      for (let i = 0; i < 24; i++) {
        const y = H * (0.1 + i * 0.034);
        ctx.fillStyle = hexToRgba(fill, 0.04 + (i % 3) * 0.02);
        ctx.fillRect(0, y, W, 1);
      }
      ctx.restore();
      return;
    }

    if (id === 'fxBarSlam') {
      ctx.save();
      const p = Math.sin(t / 300) * 0.5 + 0.5;
      ctx.fillStyle = hexToRgba(fill, 0.16 + p * 0.1);
      ctx.fillRect(0, H * 0.08, W, H * 0.035);
      ctx.fillRect(0, H * 0.88, W, H * 0.028);
      ctx.fillStyle = hexToRgba(base, 0.1);
      ctx.fillRect(0, H * 0.17, W, Math.max(1, H * 0.006));
      ctx.restore();
      return;
    }

    if (id === 'fxSupernova') {
      ctx.save();
      const p = (Math.sin(t / 220) + 1) / 2;
      const r = Math.min(W, H) * (0.2 + p * 0.32);
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, r);
      g.addColorStop(0, hexToRgba(fill, 0.22));
      g.addColorStop(0.5, hexToRgba(fill, 0.06));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = hexToRgba(fill, 0.2 * (1 - p));
      ctx.lineWidth = Math.max(2, W * 0.004);
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, r * 0.9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (id === 'fxLaserSlash') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 5; i++) {
        const off = ((t / 400 + i * 0.25) % 1.4 - 0.2) * W;
        ctx.strokeStyle = hexToRgba(i % 2 ? fill : '#ff2d6a', 0.18);
        ctx.lineWidth = Math.max(1, W * 0.003);
        ctx.beginPath();
        ctx.moveTo(off - W * 0.3, 0);
        ctx.lineTo(off + W * 0.5, H);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxMirrorBounce') {
      ctx.save();
      const band = H * 0.08;
      ctx.fillStyle = hexToRgba(base, 0.06);
      ctx.fillRect(0, H / 2 - band * 2, W, band);
      ctx.fillRect(0, H / 2 + band, W, band);
      ctx.strokeStyle = hexToRgba(fill, 0.22);
      ctx.lineWidth = Math.max(1, W * 0.002);
      ctx.beginPath();
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (id === 'fxHeatWave') {
      ctx.save();
      ctx.strokeStyle = hexToRgba(fill, 0.12);
      ctx.lineWidth = Math.max(1, W * 0.0018);
      for (let i = 0; i < 9; i++) {
        const y = H * (0.18 + i * 0.08);
        ctx.beginPath();
        for (let x = 0; x <= W; x += W / 16) {
          ctx.lineTo(x, y + Math.sin(x / W * Math.PI * 4 + t / 500 + i) * H * 0.012);
        }
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxSpotFollow') {
      ctx.save();
      const r = Math.min(W, H) * 0.42;
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, r);
      g.addColorStop(0, hexToRgba(fill, 0.14));
      g.addColorStop(0.55, hexToRgba(fill, 0.03));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = hexToRgba(fill, 0.12);
      ctx.lineWidth = Math.max(1, W * 0.002);
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, r * 0.7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (id === 'fxHoloFloat') {
      ctx.save();
      for (let y = 0; y < H; y += 4) {
        ctx.fillStyle = hexToRgba(fill, 0.015 + (y % 12 === 0 ? 0.03 : 0));
        ctx.fillRect(0, y, W, 1);
      }
      for (let i = 0; i < 30; i++) {
        const x = ((i * 0.53 + 0.1) % 1) * W;
        const y = ((i * 0.29 + t / 6000) % 1) * H;
        ctx.fillStyle = hexToRgba(fill, 0.08 + (i % 4) * 0.03);
        ctx.fillRect(x, y, Math.max(1, W * 0.002), Math.max(1, W * 0.002));
      }
      ctx.restore();
      return;
    }

    if (id === 'fxFireRain') {
      ctx.save();
      for (let i = 0; i < 35; i++) {
        const x = ((i * 0.37 + 0.03) % 1) * W;
        const y = ((i * 0.19 + t / 2800) % 1) * H;
        const a = 0.12 + (i % 4) * 0.06;
        ctx.fillStyle = hexToRgba(i % 2 ? fill : '#ffb020', a);
        ctx.fillRect(x, y, Math.max(1, W * 0.002), Math.max(2, H * 0.007));
      }
      ctx.restore();
      return;
    }

    if (id === 'fxInkBurst') {
      ctx.save();
      const p = (Math.sin(t / 380) + 1) / 2;
      for (let i = 0; i < 6; i++) {
        const a = i * 1.047;
        const r = Math.min(W, H) * (0.12 + p * 0.2);
        const x = W / 2 + Math.cos(a) * r;
        const y = H / 2 + Math.sin(a) * r;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 0.8);
        g.addColorStop(0, 'rgba(8,10,12,.45)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxStarBarrage') {
      ctx.save();
      for (let i = 0; i < 30; i++) {
        const a = i * 2.399 + t / 3000;
        const r = Math.min(W, H) * (0.18 + (i % 5) * 0.06);
        const x = W / 2 + Math.cos(a) * r;
        const y = H / 2 + Math.sin(a) * r;
        ctx.fillStyle = hexToRgba(i % 3 ? fill : '#ffffff', 0.18 + (i % 4) * 0.05);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, W * 0.0022), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxThunderFlash') {
      const p = Math.max(0, Math.sin(t / 380));
      ctx.save();
      ctx.fillStyle = `rgba(255,255,255,${(p * 0.08).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = hexToRgba(fill, p * 0.35);
      ctx.lineWidth = Math.max(1, W * 0.002);
      ctx.beginPath();
      ctx.moveTo(W * 0.68, 0);
      ctx.lineTo(W * 0.6, H * 0.35);
      ctx.lineTo(W * 0.7, H * 0.4);
      ctx.lineTo(W * 0.58, H);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (id === 'fxTornadoColumn') {
      ctx.save();
      ctx.strokeStyle = hexToRgba(fill, 0.14);
      ctx.lineWidth = Math.max(1, W * 0.0018);
      for (let i = 0; i < 12; i++) {
        const y = H * (0.12 + i * 0.065);
        const x = W / 2 + Math.sin(t / 700 + i * 0.9) * W * 0.1;
        ctx.beginPath();
        ctx.arc(x, y, W * (0.05 + i * 0.004), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (id === 'fxColorGlitch') {
      ctx.save();
      ctx.fillStyle = hexToRgba('#ff2d6a', 0.05);
      ctx.fillRect(0, H * 0.18, W, H * 0.02);
      ctx.fillStyle = hexToRgba('#45e5ff', 0.05);
      ctx.fillRect(0, H * 0.72, W, H * 0.025);
      for (let i = 0; i < 6; i++) {
        const y = (Math.sin(t / 240 + i * 1.7) * 0.5 + 0.5) * H;
        ctx.fillStyle = hexToRgba(i % 2 ? fill : '#ff2d6a', 0.06);
        ctx.fillRect(W * 0.05, y, W * 0.9, Math.max(1, H * 0.003));
      }
      ctx.restore();
    }
  }

  function drawTitleCard(ctx, style, W, H, t) {
    const c = style.titleCard;
    if (!c || !c.enabled) return;
    if (!c.title && !c.artist && !c.creator) return;
    const sec = t / 1000;
    if (sec < c.start || sec >= c.end) return;
    const fadeIn = Math.max(0.001, c.fadeIn);
    const fadeOut = Math.max(0.001, c.fadeOut);
    const alpha = clamp(Math.min(1, (sec - c.start) / fadeIn, (c.end - sec) / fadeOut), 0, 1);
    if (alpha <= 0) return;
    const titleSize = Math.round(H * 0.122);
    const artistSize = Math.round(H * 0.05);
    const creatorSize = Math.round(H * 0.041);
    const maxW = W * 0.78;
    const rows = [];
    if (c.title) {
      setFont(ctx, titleSize, style.fontCjk, 700);
      const measured = ctx.measureText(c.title).width;
      const size = measured > maxW ? Math.max(20, Math.floor(titleSize * maxW / measured)) : titleSize;
      rows.push({ text: c.title, y: H * 0.14, size, weight: 700 });
    }
    if (c.artist) rows.push({ text: '歌手：' + c.artist, y: H * 0.305, size: artistSize, weight: 600 });
    if (c.creator) rows.push({ text: '视频制作：' + c.creator, y: H * 0.385, size: creatorSize, weight: 500 });
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    const panelW = W * 0.86, panelX = (W - panelW) / 2;
    const panelY = H * 0.055;
    const lastRow = rows.length ? rows[rows.length - 1] : null;
    const panelH = Math.max(H * 0.34, (lastRow ? lastRow.y + lastRow.size * 1.1 : H * 0.4) - panelY + H * 0.03);
    if (c.template === 'neon') {
      const g = ctx.createLinearGradient(panelX, 0, panelX + panelW, 0);
      g.addColorStop(0, 'rgba(4,8,20,.12)');
      g.addColorStop(.5, 'rgba(4,8,20,.72)');
      g.addColorStop(1, 'rgba(4,8,20,.12)');
      ctx.fillStyle = g;
      ctx.fillRect(panelX, panelY, panelW, panelH);
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = Math.max(2, H * 0.0022);
      ctx.beginPath();
      ctx.moveTo(panelX + W * 0.04, panelY); ctx.lineTo(panelX + panelW - W * 0.04, panelY);
      ctx.moveTo(panelX + W * 0.04, panelY + panelH); ctx.lineTo(panelX + panelW - W * 0.04, panelY + panelH);
      ctx.stroke();
      ctx.save();
      ctx.shadowColor = c.accent; ctx.shadowBlur = H * 0.02;
      ctx.fillStyle = c.accent;
      ctx.fillRect(W / 2 - W * 0.06, panelY + panelH + H * 0.012, W * 0.12, Math.max(2, H * 0.0028));
      ctx.restore();
    } else if (c.template === 'gold') {
      ctx.fillStyle = 'rgba(24,18,6,.58)';
      ctx.fillRect(panelX, panelY, panelW, panelH);
      const line = ctx.createLinearGradient(panelX, 0, panelX + panelW, 0);
      line.addColorStop(0, 'rgba(232,199,122,0)');
      line.addColorStop(.5, 'rgba(255,225,150,.95)');
      line.addColorStop(1, 'rgba(232,199,122,0)');
      ctx.fillStyle = line;
      ctx.fillRect(panelX, panelY, panelW, Math.max(2, H * 0.0025));
      ctx.fillRect(panelX, panelY + panelH - Math.max(2, H * 0.0025), panelW, Math.max(2, H * 0.0025));
    } else if (c.template === 'minimal') {
      ctx.strokeStyle = 'rgba(255,255,255,.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(panelX, panelY); ctx.lineTo(panelX + panelW, panelY);
      ctx.moveTo(panelX, panelY + panelH); ctx.lineTo(panelX + panelW, panelY + panelH);
      ctx.stroke();
    }
    if (c.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,.5)';
      ctx.shadowBlur = Math.min(18, H * 0.006);
      ctx.shadowOffsetX = 1;
      ctx.shadowOffsetY = 2;
    }
    for (const row of rows) {
      setFont(ctx, row.size, style.fontCjk, row.weight);
      if (c.outlineWidth > 0) {
        ctx.lineWidth = c.outlineWidth * 2;
        ctx.strokeStyle = c.outline;
        ctx.strokeText(row.text, W / 2, row.y);
      }
      ctx.fillStyle = c.base;
      ctx.fillText(row.text, W / 2, row.y);
    }
    ctx.restore();
  }

  /**
   * 把 scene 渲染到 ctx
   * scene: { timeline, style, width, height, background, convert }
   */
  /* KTV 四点倒数：距离下一句 ≥4 秒时，在歌词上方逐秒点亮 */
  function drawKtvCountdown(ctx, segs, t, style, W, H) {
    if (style.countdown === false) return;
    let prev = null;
    let next = null;
    for (const seg of segs) {
      if (seg.startMs <= t) prev = seg;
      else { next = seg; break; }
    }
    if (!next) return;
    const prevEnd = prev ? prev.endMs : 0;
    if (next.startMs - prevEnd < 4000) return;
    const from = next.startMs - 4000;
    if (t < from || t >= next.startMs) return;
    const count = Math.min(4, Math.max(1, Math.ceil((next.startMs - t) / 1000)));
    const lc = layoutConf(style.layout);
    const basePx = Math.max(8, Math.round(fontPx(style, W, H) * lc.size));
    const y = H * (lc.y === 'bottom' ? 0.72 : lc.y === 'top' ? 0.24 : 0.38);
    const dotPx = Math.max(16, Math.round(basePx * 0.46));
    const alpha = clamp((t - from) / 250, 0, 1);
    ctx.save();
    applyTextShadow(ctx, style, W, H);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = style.sungColor || '#ffffff';
    ctx.font = `800 ${dotPx}px "${style.fontCjk}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('● '.repeat(count).trim(), W / 2 + (style.offsetX / 100) * W, y);
    ctx.restore();
  }

  function renderFrame(ctx, scene, tMs, opts = {}) {
    const W = Math.max(1, Math.round(scene.width || opts.width || 1920));
    const H = Math.max(1, Math.round(scene.height || opts.height || 1080));
    const style = normalizeStyle(scene.style);
    const timeline = scene.timeline || {};
    const segs = timeline.segments || [];
    const tokens = timeline.tokens || [];
    const convert = typeof scene.convert === 'function' ? scene.convert : (x => x);
    const t = Math.max(0, Number(tMs) || 0);
    const lean = !!opts.lean;

    // 背景（极简歌词模式强制纯黑，减少背景/装饰开销）
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const bg = scene.background || { type: 'color', color: '#000000' };
    if (lean) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
    } else if (bg.type !== 'none') {
      ctx.fillStyle = bg.type === 'color' && /^#[0-9a-f]{6}$/i.test(bg.color || '') ? bg.color : '#000000';
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();

    if (!segs.length) return;

    if (!lean) drawKtvCountdown(ctx, segs, t, style, W, H);

    // 当前句（句间空隙归前一句，和大屏一致）
    let idx = -1;
    for (let i = 0; i < segs.length; i++) {
      if (segs[i].startMs <= t) idx = i; else break;
    }
    if (idx < 0) return;

    const lc = layoutConf(style.layout);
    const basePx = Math.max(8, Math.round(fontPx(style, W, H) * lc.size));
    const prevPx = Math.max(10, Math.round(basePx * lc.prev));
    const gap = Math.max(Math.round(H * 0.012), Math.round(basePx * lc.gap));
    const lineH = px => px * 1.35;
    const maxW = W * lc.maxW;

    const prevSeg = segs[idx - 1];
    const seg = segs[idx];
    const nextSeg = segs[idx + 1];

    // 句间空隙：默认保留尾字；关闭后 350ms 淡出
    let gapAlpha = 1;
    if (!style.holdTail && t > seg.endMs) {
      gapAlpha = 1 - clamp((t - seg.endMs) / Math.max(1, style.tailHoldMs), 0, 1);
    }

    const prevLines = (lc.showPrev && prevSeg)
      ? wrapText(ctx, convert(prevSeg.text), prevPx, style, maxW).slice(-2) : [];
    const nextLines = (lc.showNext && nextSeg)
      ? wrapText(ctx, convert(nextSeg.text), prevPx, style, maxW).slice(0, 2) : [];

    // 入场动画
    const enterP = clamp((t - seg.startMs) / (style.fadeInMs || opts.enterMs || 450), 0, 1);
    if (!lean) {
      drawTemplateBackdrop(ctx, style, W, H, t, segs, idx, basePx, enterP);
      drawTitleCard(ctx, style, W, H, t);
    }
    const tr = enterTransform(style.enter, enterP, style.intensity);

    // 退出动画（换句后的短残影）
    let ghost = null;
    if (idx > 0) {
      const el = t - seg.startMs;
      if (el < (style.fadeOutMs || opts.exitMs || 450)) ghost = { seg: prevSeg, p: clamp(el / (style.fadeOutMs || opts.exitMs || 450), 0, 1) };
    }

    const nowText = convert(seg.text);
    const nowLines = wrapText(ctx, nowText, basePx, style, maxW);
    const nowTokenMap = (seg.tokenIds && seg.tokenIds.length) ? tokenIndexFor(seg, tokens) : null;
    const nowMode = nowTokenMap ? 'sweep' : 'full';
    const nowEmphasis = buildEmphasisRanges(nowText, style.emphasis);
    const nowCharCount = Array.from(nowText).length;
    const perCharEnter = style.staggerMs > 0 && style.layout !== 'vertical';

    const nowH = (style.layout === 'vertical')
      ? Math.min(H * 0.78, Math.ceil(Array.from(nowText).length / 9) * basePx * 1.08)
      : nowLines.length * lineH(basePx);
    let nowTop;
    if (lc.y === 'bottom') nowTop = H - H * (lc.bottom || 0.08) - nowH;
    else if (lc.y === 'top') nowTop = H * (lc.top || 0.14);
    else nowTop = (H - nowH) / 2;
    nowTop = clamp(nowTop, H * 0.03, H * 0.94 - nowH);
    const offX = (style.offsetX / 100) * W;
    const offY = (style.offsetY / 100) * H;
    nowTop += offY;
    // 标题卡出现时把歌词压到下半区，避免歌名/歌手/制作人压住主句
    const tc = style.titleCard;
    const tcSec = t / 1000;
    if (tc.enabled && tcSec >= tc.start && tcSec < tc.end) {
      nowTop += H * 0.09;
      nowTop = Math.min(nowTop, H * 0.90 - nowH);
    }

    const prevH = prevLines.length * lineH(prevPx);
    const nextH = nextLines.length * lineH(prevPx);
    const prevTop = nowTop - gap - prevH + (style.prevOffsetY / 100) * H;
    const nextTop = nowTop + nowH + gap + (style.nextOffsetY / 100) * H;
    const centerX = W / 2 + offX;
    const centerY = nowTop + nowH / 2;
    const leftX = W * (lc.x || 0.075) + offX;

    // 版式底景：聚光压暗 / 海报色带 / 左侧竖线
    if (style.layout === 'spotlight') {
      const r = Math.max(W, H) * 0.72;
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.1, W / 2, H / 2, r);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.52, 'rgba(0,0,0,.10)');
      g.addColorStop(1, 'rgba(0,0,0,.68)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      const beam = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.min(W, H) * 0.55);
      beam.addColorStop(0, hexToRgba(style.sungColor, 0.10));
      beam.addColorStop(0.45, hexToRgba(style.sungColor, 0.035));
      beam.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = beam;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    } else if (style.layout === 'poster') {
      ctx.save();
      ctx.translate(W / 2, nowTop + nowH / 2);
      ctx.rotate(-0.05);
      ctx.fillStyle = hexToRgba(style.sungColor, 0.14);
      ctx.fillRect(-W * 0.55, -nowH * 0.62, W * 1.1, nowH * 1.24);
      ctx.fillStyle = hexToRgba(style.sungColor, 0.55);
      ctx.fillRect(-W * 0.55, nowH * 0.55, W * 0.28, Math.max(3, H * 0.006));
      ctx.restore();
    } else if (style.layout === 'split') {
      ctx.fillStyle = style.sungColor;
      ctx.fillRect(W * 0.052, nowTop, Math.max(3, W * 0.0045), Math.max(24, Math.min(nowH, H * 0.5)));
    }

    // 上句
    if (prevLines.length && prevTop > -prevH) {
      ctx.save();
      drawLineBlock(ctx, prevLines, prevPx, style, {
        width: W, top: prevTop, align: lc.align, x: leftX,
        color: style.unsungColor, alpha: 0.62, spacingMul: 0.6, weight: 600,
        progressMode: 'none'
      });
      ctx.restore();
    }

    // 当前句（带入场变换；开启逐字错峰时改为逐字入场）
    ctx.save();
    applyTextShadow(ctx, style, W, H);
    if (perCharEnter) {
      ctx.globalAlpha = clamp(gapAlpha, 0, 1);
    } else {
      ctx.globalAlpha = clamp(tr.alpha * gapAlpha, 0, 1);
      ctx.translate(centerX + tr.dx * basePx, centerY + tr.dy * basePx);
      if (tr.angle) ctx.rotate(tr.angle);
      ctx.scale(tr.sx, tr.sy);
      ctx.translate(-centerX, -centerY);
    }
    if (style.layout === 'vertical') {
      ctx.translate(offX, offY);
      drawVerticalBlock(ctx, nowText, basePx, style, nowTokenMap, tokens, t, W, H);
    } else {
      drawLineBlock(ctx, nowLines, basePx, style, {
        width: W, top: nowTop, align: lc.align, x: leftX,
        tokenMap: nowTokenMap, tokens, t, weight: 800,
        progressMode: nowMode,
        emphasisRanges: nowEmphasis,
        charEnter: perCharEnter ? {
          enter: style.enter, t, startMs: seg.startMs,
          durationMs: style.fadeInMs || opts.enterMs || 450,
          staggerMs: style.staggerMs, random: style.charRandom,
          charCount: nowCharCount, maxWindowMs: 480,
          intensity: style.intensity
        } : null
      });
    }
    ctx.restore();

    // 下句
    if (nextLines.length && nextTop < H * 0.97 && nextTop + nextH < H * 0.98) {
      ctx.save();
      drawLineBlock(ctx, nextLines, prevPx, style, {
        width: W, top: nextTop, align: lc.align, x: leftX,
        color: style.unsungColor, alpha: 0.55, spacingMul: 0.6, weight: 600,
        progressMode: 'none'
      });
      ctx.restore();
    }

    // 退场残影（沿用主句版式位置）
    if (ghost) {
      const ex = exitTransform(style.exit, ghost.p, style.intensity);
      const gText = convert(ghost.seg.text);
      const gLines = wrapText(ctx, gText, basePx, style, maxW);
      const gH = gLines.length * lineH(basePx);
      const gTop = nowTop + (nowH - gH) / 2;
      ctx.save();
      applyTextShadow(ctx, style, W, H);
      ctx.globalAlpha = clamp(ex.alpha, 0, 1);
      ctx.translate(centerX + ex.dx * basePx, centerY + ex.dy * basePx);
      if (ex.angle) ctx.rotate(ex.angle);
      ctx.scale(ex.sx, ex.sy);
      ctx.translate(-centerX, -centerY);
      drawLineBlock(ctx, gLines, basePx, style, {
        width: W, top: gTop, align: lc.align, x: leftX,
        color: style.sungColor, weight: 800, progressMode: 'none'
      });
      ctx.restore();
    }
  }

  function clearMeasureCache() { measureCache.clear(); }

  return { normalizeStyle, normalizeTitleCard, normalizeEmphasis, buildEmphasisRanges, fontPx, wrapText, tokenIndexFor, enterTransform, exitTransform, clearMeasureCache, drawTitleCard, renderFrame };
});