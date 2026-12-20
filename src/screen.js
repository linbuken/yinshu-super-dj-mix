'use strict';
/**
 * 大屏状态与祝福墙：首页/手机遥控 → 服务端 → 大屏轮询。
 * 文件：data/screen.json、data/screen-photos.json、data/screen-photos/*
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BLESSINGS = 30;
const BLESSING_DEFAULTS = { text: '', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'fade', duration: 30, interval: 30, x: 50, y: 30, width: 88 };
const PHOTO_DEFAULTS = { motion: 'polaroid', interval: 5, transition: 0.85, x: 50, y: 50, width: 52, height: 64, frame: true, rounded: true, shadow: true, fit: 'contain' };
const BLESSING_MOTIONS = ['fade', 'still', 'right', 'left', 'down', 'up'];
const PHOTO_MOTIONS = ['polaroid', 'cinema', 'carousel3d', 'collage', 'fade', 'kenburns', 'float', 'carousel', 'right', 'left', 'up', 'down', 'still'];

function makeScreen(dataDir) {
  dataDir = path.resolve(dataDir);
  const FILE = path.join(dataDir, 'screen.json');
  const PHOTO_DIR = path.join(dataDir, 'screen-photos');
  const PHOTO_INDEX = path.join(dataDir, 'screen-photos.json');
  fs.mkdirSync(PHOTO_DIR, { recursive: true });

  const emptyBlessing = () => ({
    show: false, mode: 'custom', startedAt: 0, repeat: false, order: 'above', text: '',
    settings: null, photoSettings: null, photos: [], album: null
  });
  const fallback = () => ({
    welcome: { show: false, text: '欢迎来到我的现场', sub: '扫码点歌 · 今晚一起嗨', startedAt: 0, repeat: false, settings: null },
    blessing: emptyBlessing(),
    track: null,
    blackout: false,
    brightness: 100,
    djShow: false,
    blessings: [],
    updatedAt: Date.now()
  });

  function readPhotoIndex() {
    try {
      const v = JSON.parse(fs.readFileSync(PHOTO_INDEX, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  }
  function writePhotoIndex(idx) {
    const tmp = PHOTO_INDEX + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(idx, null, 2), 'utf8');
    fs.renameSync(tmp, PHOTO_INDEX);
  }

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      const base = fallback();
      return {
        ...base,
        ...s,
        track: s.track && typeof s.track === 'object' && !Array.isArray(s.track) ? s.track : null,
        welcome: { ...base.welcome, ...(s.welcome || {}) },
        blessing: { ...base.blessing, ...(s.blessing || {}), photos: Array.isArray(s.blessing && s.blessing.photos) ? s.blessing.photos.slice(0, 20) : [] },
        blessings: Array.isArray(s.blessings) ? s.blessings.slice(0, MAX_BLESSINGS) : []
      };
    } catch {
      return fallback();
    }
  }

  function write(s) {
    s.updatedAt = Date.now();
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }

  function clean(v, max) {
    return String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function cleanWelcomeText(v, max) {
    return String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  }
  function cleanWelcomeSettings(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out = {};
    if (typeof v.text === 'string') out.text = cleanWelcomeText(v.text, 280);
    if (typeof v.font === 'string') out.font = v.font.slice(0, 40);
    if (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)) out.color = v.color;
    ['size', 'duration', 'interval', 'y', 'segmentSeconds'].forEach(k => {
      if (Number.isFinite(Number(v[k]))) out[k] = Number(v[k]);
    });
    if (['still', 'slide', 'fade', 'right', 'left', 'down', 'up'].includes(v.motion)) out.motion = v.motion;
    if (['legacy', 'segments'].includes(v.displayMode)) out.displayMode = v.displayMode;
    if (typeof v.video === 'string') out.video = v.video.trim().slice(0, 400);
    return out;
  }

  function cleanBlessingSettings(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out = { ...BLESSING_DEFAULTS };
    if (typeof v.text === 'string') out.text = cleanWelcomeText(v.text, 280);
    if (typeof v.font === 'string' && v.font.trim()) out.font = v.font.trim().slice(0, 40);
    if (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)) out.color = v.color;
    if (BLESSING_MOTIONS.includes(v.motion)) out.motion = v.motion;
    const ranges = [['size', 32, 160], ['duration', 0, 120], ['interval', 10, 600], ['x', 0, 100], ['y', 10, 90], ['width', 10, 96]];
    for (const [k, min, max] of ranges) {
      if (v[k] !== undefined && Number.isFinite(Number(v[k]))) out[k] = Math.max(min, Math.min(max, Number(v[k])));
    }
    if (out.duration !== 0 && out.duration < 3) out.duration = 3;
    return out;
  }
  function cleanPhotoSettings(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out = { ...PHOTO_DEFAULTS };
    if (PHOTO_MOTIONS.includes(v.motion)) out.motion = v.motion;
    const ranges = [['interval', 2, 60], ['transition', 0.1, 2], ['x', 0, 100], ['y', 0, 100], ['width', 10, 96], ['height', 10, 90]];
    for (const [k, min, max] of ranges) {
      if (v[k] !== undefined && Number.isFinite(Number(v[k]))) out[k] = Math.max(min, Math.min(max, Number(v[k])));
    }
    if (out.transition > out.interval / 2) out.transition = Math.max(0.1, out.interval / 2);
    ['frame', 'rounded', 'shadow'].forEach(k => { if (typeof v[k] === 'boolean') out[k] = v[k]; });
    if (v.fit === 'contain' || v.fit === 'cover') out.fit = v.fit;
    return out;
  }
  function cleanPhotoList(list) {
    if (!Array.isArray(list)) return null;
    const idx = readPhotoIndex();
    return list.slice(0, 20)
      .filter(x => x && typeof x.id === 'string' && /^[a-f0-9-]{6,64}$/i.test(x.id) && idx[x.id])
      .map(x => ({ id: x.id, name: clean(x.name || idx[x.id].name || '照片', 80) }));
  }

  function albumElapsed(b, now) {
    const a = b.album || {};
    const base = Number(a.baseElapsed) || 0;
    const running = a.paused ? 0 : Math.max(0, now - (Number(a.anchor) || now)) / 1000;
    return base + running;
  }

  function cleanTrack(input, prev) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    if (input.active === false || input.clear === true) return null;
    const base = prev && typeof prev === 'object' ? prev : {};
    const trackKey = clean(input.trackKey || base.trackKey || '', 120);
    const audioId = clean(input.audioId || base.audioId || '', 120);
    const projectId = clean(input.projectId || base.projectId || '', 120);
    if (!audioId && !projectId) throw new Error('上屏曲目缺少歌词工程标识');
    const sameTrack = trackKey && base.trackKey && trackKey === base.trackKey;
    return {
      active: true,
      trackKey,
      title: clean(input.title != null ? input.title : (base.title || ''), 160),
      artist: clean(input.artist != null ? input.artist : (base.artist || ''), 160),
      audioId,
      projectId,
      styleName: clean(input.styleName != null ? input.styleName : (base.styleName || ''), 80),
      styleKey: clean(input.styleKey != null ? input.styleKey : (base.styleKey || ''), 80),
      materialId: clean(input.materialId != null ? input.materialId : (base.materialId || ''), 80),
      lineCount: Math.max(0, Math.round(Number(input.lineCount != null ? input.lineCount : (base.lineCount || 0)) || 0)),
      mode: clean(input.mode || base.mode || 'deck', 24),
      startedAt: sameTrack && Number(base.startedAt) > 0
        ? Number(base.startedAt)
        : (Number(input.startedAt) > 0 ? Number(input.startedAt) : Date.now()),
      updatedAt: Date.now()
    };
  }

  function update(patch = {}) {
    const s = read();
    const now = Date.now();
    if (Object.prototype.hasOwnProperty.call(patch, 'track')) {
      if (patch.track === null || patch.track === false) s.track = null;
      else s.track = cleanTrack(patch.track, s.track);
    }
    if (patch.welcome && typeof patch.welcome === 'object') {
      const w = patch.welcome;
      if (typeof w.show === 'boolean') s.welcome.show = w.show;
      if (w.text != null) s.welcome.text = cleanWelcomeText(w.text, 280) || s.welcome.text;
      if (w.sub != null) s.welcome.sub = clean(w.sub, 80);
      const ws = cleanWelcomeSettings(w.settings);
      if (ws) {
        s.welcome.settings = Object.assign({}, s.welcome.settings || {}, ws);
        if (ws.text != null) s.welcome.text = ws.text;
      }
      if (w.show === true) {
        s.welcome.startedAt = Number.isFinite(Number(w.startedAt)) && Number(w.startedAt) > 0 ? Number(w.startedAt) : now;
        s.welcome.repeat = !!w.repeat;
      }
      if (typeof w.repeat === 'boolean') s.welcome.repeat = w.repeat;
    }

    if (patch.blessing && typeof patch.blessing === 'object') {
      const p = patch.blessing;
      const b = Object.assign(emptyBlessing(), s.blessing || {});
      const action = typeof p.action === 'string' ? p.action : '';
      const cs = cleanBlessingSettings(p.settings || (p.text != null ? { ...(b.settings || {}), text: p.text } : null));
      if (cs) {
        b.settings = Object.assign({}, b.settings || BLESSING_DEFAULTS, cs);
        if (p.text == null) b.text = b.settings.text;
      }
      if (p.text != null) {
        b.text = cleanWelcomeText(p.text, 280);
        b.settings = Object.assign({}, b.settings || BLESSING_DEFAULTS, { text: b.text });
      }
      const ps = cleanPhotoSettings(p.photoSettings);
      if (ps) b.photoSettings = Object.assign({}, b.photoSettings || PHOTO_DEFAULTS, ps);
      const photos = cleanPhotoList(p.photos);
      if (photos) b.photos = photos;
      if (p.mode === 'custom' || p.mode === 'album') b.mode = p.mode;
      if (p.order === 'above' || p.order === 'below') b.order = p.order;
      if (typeof p.repeat === 'boolean') b.repeat = p.repeat;

      if (action === 'show-custom') {
        if (!b.settings) b.settings = Object.assign({}, BLESSING_DEFAULTS, { text: b.text || '' });
        if (!b.photoSettings) b.photoSettings = { ...PHOTO_DEFAULTS };
        if (!b.settings.text && !b.photos.length) throw new Error('请填写祝福词或选择照片');
        b.mode = 'custom';
        b.show = true;
        b.album = null;
        b.startedAt = Number.isFinite(Number(p.startedAt)) && Number(p.startedAt) > 0 ? Number(p.startedAt) : now;
        if (p.restart !== false) b.startedAt = now;
      } else if (action === 'show-album') {
        if (!b.photos.length) throw new Error('请先选择照片');
        if (!b.photoSettings) b.photoSettings = { ...PHOTO_DEFAULTS };
        b.mode = 'album';
        b.show = true;
        b.startedAt = Number.isFinite(Number(p.startedAt)) && Number(p.startedAt) > 0 ? Number(p.startedAt) : now;
        b.album = { paused: false, anchor: b.startedAt, baseElapsed: 0, offset: 0 };
      } else if (action === 'pause-album') {
        if (b.album && !b.album.paused) {
          b.album.baseElapsed = albumElapsed(b, now);
          b.album.paused = true;
          b.album.anchor = 0;
        }
      } else if (action === 'resume-album') {
        if (b.album && b.album.paused) {
          b.album.paused = false;
          b.album.anchor = now;
        }
      } else if (action === 'next-photo') {
        if (b.album) b.album.offset = (Number(b.album.offset) || 0) + 1;
      } else if (action === 'hide') {
        b.show = false;
      } else if (action === 'stop') {
        const ids = (b.photos || []).map(x => x.id);
        b.show = false;
        b.photos = [];
        b.album = null;
        b.text = '';
        if (b.settings) b.settings = Object.assign({}, b.settings, { text: '' });
        if (ids.length) deletePhotos(ids);
      } else if (!action) {
        // 实时更新：保留 startedAt / album 进度，只更新内容与样式
        if (typeof p.show === 'boolean') b.show = !!p.show;
        if (p.show === false) b.album = null;
      }
      s.blessing = b;
    }

    if (typeof patch.blackout === 'boolean') s.blackout = patch.blackout;
    if (typeof patch.djShow === 'boolean') s.djShow = patch.djShow;
    if (patch.brightness != null) {
      s.brightness = Math.max(10, Math.min(100, Math.round(Number(patch.brightness) || 100)));
    }
    return write(s);
  }

  function savePhotos(items) {
    if (!Array.isArray(items) || !items.length) throw new Error('没有可保存的照片');
    if (items.length > 20) throw new Error('一次最多选择20张照片');
    const idx = readPhotoIndex();
    const out = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const raw = String(item.data || '');
      const m = raw.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!m) throw new Error('仅支持 JPG、PNG、WEBP 照片');
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > 6 * 1024 * 1024) throw new Error('单张照片请控制在 6MB 以内');
      const id = crypto.randomUUID();
      const ext = m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg';
      const file = `${id}.${ext}`;
      fs.writeFileSync(path.join(PHOTO_DIR, file), buf);
      idx[id] = { name: clean(item.name || '照片', 80), mime: `image/${m[1]}`, file };
      out.push({ id, name: idx[id].name });
    }
    if (!out.length) throw new Error('没有可保存的照片');
    writePhotoIndex(idx);
    return out;
  }

  function photoFile(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{6,64}$/i.test(id)) return null;
    const idx = readPhotoIndex();
    const rec = idx[id];
    if (!rec) return null;
    const file = path.join(PHOTO_DIR, path.basename(rec.file));
    if (!fs.existsSync(file)) return null;
    return { path: file, mime: rec.mime || 'image/jpeg', name: rec.name || '照片' };
  }

  function deletePhotos(ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    const idx = readPhotoIndex();
    for (const id of ids) {
      const rec = idx[id];
      if (!rec) continue;
      try { fs.unlinkSync(path.join(PHOTO_DIR, path.basename(rec.file))); } catch {}
      delete idx[id];
    }
    writePhotoIndex(idx);
  }

  function bless({ text, from } = {}) {
    const msg = clean(text, 60);
    if (!msg) throw new Error('祝福内容不能为空');
    const s = read();
    const now = Date.now();
    const name = clean(from, 20) || '现场观众';
    if (s.blessings.length && s.blessings[0].text === msg && now - s.blessings[0].at < 8000) {
      throw new Error('相同祝福刚发过，请稍后再试');
    }
    const item = { id: crypto.randomUUID(), text: msg, from: name, at: now };
    s.blessings.unshift(item);
    s.blessings = s.blessings.slice(0, MAX_BLESSINGS);
    write(s);
    return item;
  }

  function clearBlessings() {
    const s = read();
    s.blessings = [];
    return write(s);
  }

  return { FILE, read, update, bless, clearBlessings, savePhotos, photoFile, deletePhotos, MAX_BLESSINGS, PHOTO_DIR };
}

module.exports = { makeScreen };