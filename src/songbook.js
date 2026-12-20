'use strict';

/**
 * 点歌歌单：从已识别歌词工程自动同步，主播可勾选开放给观众并排序。
 * 数据文件 data/songbook.json 只保存主播的开放/排序偏好，歌曲本身来自工程库。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function cleanTitle(p) {
  const name = String(p.name || '').trim();
  const audio = String(p.audioName || '').replace(/\.[a-z0-9]{1,6}$/i, '').trim();
  if (name && name !== '未命名工程') return name.slice(0, 100);
  if (audio) return audio.slice(0, 100);
  return '未命名歌曲';
}

function looksOpaque(s) {
  return !s || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || s === '未命名歌曲';
}

function makeSongbook(dataDir, projects, opts = {}) {
  const FILE = path.join(dataDir, 'songbook.json');
  const nowFn = opts.now || (() => Date.now());

  function readState() {
    try {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return {
        schema: 1,
        order: Array.isArray(raw.order) ? raw.order.filter(x => typeof x === 'string') : [],
        enabled: raw.enabled && typeof raw.enabled === 'object' ? raw.enabled : {},
        meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
        updatedAt: Number(raw.updatedAt) || 0
      };
    } catch {
      return { schema: 1, order: [], enabled: {}, meta: {}, updatedAt: 0 };
    }
  }

  function writeState(st) {
    st.updatedAt = nowFn();
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const tmp = FILE + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return st;
  }

  function projectList() {
    try { return projects.list() || []; } catch { return []; }
  }

  /** 同步歌单：优先读取当前曲库（全部歌曲），并合并已识别工程的歌词信息 */
  function sync() {
    const st = readState();
    const recognized = projectList().filter(p => p && p.lineCount > 0);
    const bestByAudio = new Map();
    const bestByProject = new Map();
    for (const p of recognized) {
      const key = String(p.audioId || p.id);
      const prev = bestByAudio.get(key);
      if (!prev || (p.updatedAt || 0) > (prev.updatedAt || 0)) bestByAudio.set(key, p);
      bestByProject.set(String(p.id), p);
    }
    let libItems = [];
    if (opts.library && typeof opts.library.list === 'function') {
      try { libItems = opts.library.list() || []; } catch { libItems = []; }
    }
    const useLibrary = libItems.length > 0;
    const sources = useLibrary
      ? libItems.map(item => {
          const proj = (item.projectId && bestByProject.get(String(item.projectId))) || bestByAudio.get(String(item.id)) || null;
          const rawName = String(item.name || '').replace(/\.[a-z0-9]{1,6}$/i, '').trim();
          let title = rawName || (proj ? cleanTitle(proj) : '') || '未命名歌曲';
          if (looksOpaque(title) && proj && typeof projects.load === 'function') {
            try {
              const full = projects.load(proj.id);
              const seg = full && full.timeline && Array.isArray(full.timeline.segments)
                ? full.timeline.segments.find(s => s && String(s.text || '').trim()) : null;
              if (seg) title = String(seg.text).trim().slice(0, 28) + (String(seg.text).trim().length > 28 ? '…' : '');
            } catch (e) {}
          }
          return {
            key: String(item.id),
            meta: {
              id: String(item.id),
              projectId: proj ? String(proj.id) : String(item.projectId || ''),
              title: title.slice(0, 100),
              durationMs: Number(item.durationMs || (proj && proj.durationMs) || 0),
              lineCount: proj ? Number(proj.lineCount) || 0 : 0,
              audioId: (proj && proj.audioId) || item.id || null,
              updatedAt: Number(item.mtimeMs || item.updatedAt || (proj && proj.updatedAt) || 0)
            }
          };
        })
      : Array.from(bestByAudio.values()).map(p => {
          const key = String(p.audioId || p.id);
          let title = cleanTitle(p);
          return { key, meta: { id: key, projectId: p.id, title, durationMs: Number(p.durationMs) || 0, lineCount: Number(p.lineCount) || 0, audioId: p.audioId || null, updatedAt: Number(p.updatedAt) || 0 } };
        });
    const validKeys = new Set(sources.map(s => s.key));
    let changed = false;

    const keptOrder = st.order.filter(k => validKeys.has(k));
    if (keptOrder.length !== st.order.length) changed = true;
    const newKeys = sources.map(s => s.key).filter(k => !keptOrder.includes(k));
    if (newKeys.length) changed = true;
    st.order = keptOrder.length ? newKeys.filter(k => !keptOrder.includes(k)).concat(keptOrder) : newKeys;
    // 保留曲库原有顺序：已选歌曲按选择顺序优先，其余未选歌曲仍按曲库顺序排后
    if (useLibrary) st.order = keptOrder.concat(newKeys.filter(k => !keptOrder.includes(k)));

    for (const s of sources) {
      if (JSON.stringify(st.meta[s.key]) !== JSON.stringify(s.meta)) {
        st.meta[s.key] = s.meta;
        changed = true;
      }
      if (typeof st.enabled[s.key] !== 'boolean') {
        st.enabled[s.key] = s.meta.lineCount > 0; // 已识别歌词的歌曲保持自动开放，其余曲库歌曲由 DJ 手动勾选
        changed = true;
      }
    }
    for (const k of Object.keys(st.meta)) {
      if (!validKeys.has(k)) { delete st.meta[k]; changed = true; }
    }
    for (const k of Object.keys(st.enabled)) {
      if (!validKeys.has(k)) { delete st.enabled[k]; changed = true; }
    }
    if (changed) writeState(st);
    return st;
  }

  function list() {
    const st = sync();
    return st.order.map(key => ({
      ...st.meta[key],
      enabled: !!st.enabled[key]
    })).filter(x => x && x.id);
  }

  function publicList() {
    return list().filter(x => x.enabled).map(x => ({
      id: x.id,
      projectId: x.projectId,
      title: x.title,
      durationMs: x.durationMs,
      lineCount: x.lineCount
    }));
  }

  function findPublic(id) {
    return publicList().find(x => x.id === String(id)) || null;
  }

  function selection(body = {}) {
    const st = sync();
    if (Array.isArray(body.ids)) {
      const ids = Array.from(new Set(body.ids.map(x => String(x)))).filter(id => st.meta[id]);
      for (const key of Object.keys(st.enabled)) st.enabled[key] = ids.includes(key);
      const rest = st.order.filter(k => !ids.includes(k));
      st.order = ids.concat(rest);
      writeState(st);
    }
    return list();
  }

  return { FILE, list, publicList, findPublic, selection, sync };
}

module.exports = { makeSongbook };