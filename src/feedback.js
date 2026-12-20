'use strict';
/**
 * 意见建议：保存在 data/feedback.json（本地演示）
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ITEMS = 100;
const TYPES = ['功能建议', '问题反馈', '界面体验', '其他'];

function makeFeedbackStore(dataDir) {
  const FILE = path.join(path.resolve(dataDir), 'feedback.json');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });

  function read() {
    try {
      const v = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (v && Array.isArray(v.items)) return { items: v.items.slice(0, MAX_ITEMS) };
    } catch {}
    return { items: [] };
  }
  function write(s) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }
  function clean(v, max) {
    return String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  }
  function list() {
    return read().items;
  }
  function add(input) {
    const title = clean(input && input.title, 80);
    const content = clean(input && input.content, 1200);
    const contact = clean(input && input.contact, 80);
    const type = TYPES.includes(input && input.type) ? input.type : TYPES[0];
    if (!title) throw new Error('请填写意见标题');
    if (!content) throw new Error('请填写详细说明');
    const s = read();
    const item = {
      id: crypto.randomUUID(),
      type, title, content, contact,
      status: '已收到',
      createdAt: Date.now()
    };
    s.items.unshift(item);
    s.items = s.items.slice(0, MAX_ITEMS);
    write(s);
    return item;
  }
  return { FILE, list, add, TYPES };
}

module.exports = { makeFeedbackStore, TYPES };