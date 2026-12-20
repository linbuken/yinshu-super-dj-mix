'use strict';
/**
 * 现场歌单：按演出顺序保存工程/歌词条目，支持当前曲、上移下移、下一首。
 * 文件：data/setlist.json
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function makeSetlist(dataDir) {
  const FILE = path.join(path.resolve(dataDir), 'setlist.json');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return {
        items: Array.isArray(s.items) ? s.items.slice(0, 100) : [],
        currentId: s.currentId || null,
        updatedAt: s.updatedAt || null
      };
    } catch {
      return { items: [], currentId: null, updatedAt: null };
    }
  }

  function write(s) {
    s.updatedAt = Date.now();
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }

  function add(project, { name } = {}) {
    if (!project || !project.id) throw new Error('工程不存在');
    const s = read();
    const hit = s.items.find(x => x.projectId === project.id);
    if (hit) return { created: false, setlist: s };
    const item = {
      id: crypto.randomUUID(),
      projectId: project.id,
      name: String(name || project.name || '未命名').slice(0, 120),
      durationMs: Number(project.timeline && project.timeline.durationMs) || 0,
      addedAt: Date.now()
    };
    s.items.push(item);
    if (!s.currentId) s.currentId = item.id;
    write(s);
    return { created: true, setlist: s, item };
  }

  function remove(id) {
    const s = read();
    s.items = s.items.filter(x => x.id !== id);
    if (s.currentId === id) s.currentId = s.items[0] ? s.items[0].id : null;
    return write(s);
  }

  function move(id, direction) {
    const s = read();
    const i = s.items.findIndex(x => x.id === id);
    if (i < 0) return s;
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= s.items.length) return s;
    [s.items[i], s.items[j]] = [s.items[j], s.items[i]];
    return write(s);
  }

  function setCurrent(idOrIndex) {
    const s = read();
    let item = null;
    if (typeof idOrIndex === 'number') item = s.items[idOrIndex] || null;
    else item = s.items.find(x => x.id === idOrIndex) || null;
    if (!item) throw new Error('歌单条目不存在');
    s.currentId = item.id;
    return write(s);
  }

  function step(delta) {
    const s = read();
    if (!s.items.length) return s;
    let i = s.items.findIndex(x => x.id === s.currentId);
    if (i < 0) i = 0;
    i = Math.max(0, Math.min(s.items.length - 1, i + delta));
    s.currentId = s.items[i].id;
    return write(s);
  }

  function clear() {
    return write({ items: [], currentId: null, updatedAt: Date.now() });
  }

  return { FILE, read, add, remove, move, setCurrent, next: () => step(1), prev: () => step(-1), clear };
}

module.exports = { makeSetlist };