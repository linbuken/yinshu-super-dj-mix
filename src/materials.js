'use strict';
/**
 * 本地素材商城：默认目录 + 上传目录 + 已购 + 真实文件下载
 * 文件：public/assets/materials/<file>；缩略图同目录
 *
 * 2026-12-15：接入 Downloads 中的 16 条真实视频，转码为 25 条可区分的演示素材，
 * 时长/封面均与文件一致，避免“标 30 秒实际 5 秒”的假数据。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATALOG = [
  // ---------- 免费区 6 条 ----------
  {
    id: 'free-30', title: '赛博脸谱 · 30秒', seconds: 30, badge: '体验素材',
    zone: 'free', price: 0, style: '赛博', file: 'neon-30s.mp4', thumb: 'neon-30s.jpg',
    pos: '50% 45%', tint: 'rgba(133,82,238,.12)'
  },
  {
    id: 'free-city', title: '蓝调城市 · 航拍', seconds: 10, badge: '免费素材',
    zone: 'free', price: 0, style: '城市', file: 'city-air-10s.mp4', thumb: 'city-air-10s.jpg',
    pos: '50% 50%', tint: 'rgba(56,189,248,.10)'
  },
  {
    id: 'free-arrow', title: '霓虹箭头 · 蓝色脉冲', seconds: 10, badge: '免费素材',
    zone: 'free', price: 0, style: '霓虹', file: 'neon-arrow-10s.mp4', thumb: 'neon-arrow-10s.jpg',
    pos: '50% 50%', tint: 'rgba(56,189,248,.10)'
  },
  {
    id: 'free-horse', title: '新春骏马 · 贺岁光影', seconds: 10, badge: '免费素材',
    zone: 'free', price: 0, style: '国潮', file: 'cny-horse-10s.mp4', thumb: 'cny-horse-10s.jpg',
    pos: '50% 50%', tint: 'rgba(251,146,60,.10)'
  },
  {
    id: 'free-lantern', title: '新春灯会 · 金色祥云', seconds: 10, badge: '免费素材',
    zone: 'free', price: 0, style: '国潮', file: 'cny-lantern-10s.mp4', thumb: 'cny-lantern-10s.jpg',
    pos: '50% 50%', tint: 'rgba(251,191,36,.10)'
  },
  {
    id: 'free-wheat', title: '金色麦田 · 自然风光', seconds: 10, badge: '免费素材',
    zone: 'free', price: 0, style: '自然', file: 'wheat-10s.mp4', thumb: 'wheat-10s.jpg',
    pos: '50% 55%', tint: 'rgba(250,204,21,.10)'
  },

  // ---------- 最受欢迎（原低价区）10 条 ----------
  {
    id: 'low-1', title: '霓虹都市 · 紫粉街景', seconds: 10, badge: '热门素材',
    zone: 'low', price: 50, style: '霓虹', file: 'neon-city-10s.mp4', thumb: 'neon-city-10s.jpg',
    pos: '50% 50%', tint: 'rgba(167,139,250,.12)'
  },
  {
    id: 'low-app', title: '移动应用 · 产品演示', seconds: 10, badge: '热门素材',
    zone: 'low', price: 50, style: '科技', file: 'app-demo-10s.mp4', thumb: 'app-demo-10s.jpg',
    pos: '50% 50%', tint: 'rgba(96,165,250,.10)'
  },
  {
    id: 'low-red', title: '红色山峦 · 国潮光影', seconds: 10, badge: '热门素材',
    zone: 'low', price: 50, style: '国潮', file: 'red-mountain-10s.mp4', thumb: 'red-mountain-10s.jpg',
    pos: '50% 50%', tint: 'rgba(248,113,113,.10)'
  },
  {
    id: 'low-purple', title: '紫色都市 · 霓虹楼群', seconds: 10, badge: '热门素材',
    zone: 'low', price: 60, style: '霓虹', file: 'purple-city-10s.mp4', thumb: 'purple-city-10s.jpg',
    pos: '50% 50%', tint: 'rgba(192,132,252,.12)'
  },
  {
    id: 'low-office', title: '蓝白办公 · 演示场景', seconds: 10, badge: '热门素材',
    zone: 'low', price: 50, style: '商务', file: 'office-demo-10s.mp4', thumb: 'office-demo-10s.jpg',
    pos: '50% 50%', tint: 'rgba(147,197,253,.10)'
  },
  {
    id: 'low-cyber', title: '赛博都市 · 紫粉夜景', seconds: 10, badge: '热门素材',
    zone: 'low', price: 80, style: '赛博', file: 'cyber-city-10s.mp4', thumb: 'cyber-city-10s.jpg',
    pos: '50% 50%', tint: 'rgba(244,114,182,.10)'
  },
  {
    id: 'low-mask', title: '赛博脸谱 · 霓虹面具', seconds: 15, badge: '热门素材',
    zone: 'low', price: 90, style: '赛博', file: 'mask-15s.mp4', thumb: 'mask-15s.jpg',
    pos: '50% 45%', tint: 'rgba(34,211,238,.10)'
  },
  {
    id: 'low-stage', title: '紫色舞台 · 光束', seconds: 14, badge: '热门素材',
    zone: 'low', price: 70, style: '舞台', file: 'stage-14s.mp4', thumb: 'stage-14s.jpg',
    pos: '50% 45%', tint: 'rgba(167,139,250,.12)'
  },
  {
    id: 'low-skyline', title: '粉紫天际线 · 夜景', seconds: 18, badge: '热门素材',
    zone: 'low', price: 80, style: '城市', file: 'skyline-18s.mp4', thumb: 'skyline-18s.jpg',
    pos: '50% 45%', tint: 'rgba(244,114,182,.10)'
  },
  {
    id: 'low-robot', title: '机甲暗场 · 机器人', seconds: 18, badge: '热门素材',
    zone: 'low', price: 90, style: '机甲', file: 'robot-18s.mp4', thumb: 'robot-18s.jpg',
    pos: '50% 45%', tint: 'rgba(74,222,128,.08)'
  },

  // ---------- 最多使用（原高价区）9 条 ----------
  {
    id: 'high-1', title: '机甲暗场 · 全段', seconds: 57, badge: '常用素材',
    zone: 'high', price: 800, style: '机甲', file: 'robot-57s.mp4', thumb: 'robot-57s.jpg',
    pos: '50% 45%', tint: 'rgba(74,222,128,.08)'
  },
  {
    id: 'high-mask', title: '赛博脸谱 · 全段', seconds: 30, badge: '常用素材',
    zone: 'high', price: 600, style: '赛博', file: 'mask-32s.mp4', thumb: 'mask-32s.jpg',
    pos: '50% 45%', tint: 'rgba(34,211,238,.10)'
  },
  {
    id: 'high-stage', title: '紫色电音舞台 · 全段', seconds: 28, badge: '常用素材',
    zone: 'high', price: 700, style: '舞台', file: 'stage-28s.mp4', thumb: 'stage-28s.jpg',
    pos: '50% 45%', tint: 'rgba(167,139,250,.12)'
  },
  {
    id: 'high-skyline', title: '粉紫天际线 · 全段', seconds: 56, badge: '常用素材',
    zone: 'high', price: 900, style: '城市', file: 'skyline-56s.mp4', thumb: 'skyline-56s.jpg',
    pos: '50% 45%', tint: 'rgba(244,114,182,.10)'
  },
  {
    id: 'high-mask-b', title: '赛博脸谱 · 后半段', seconds: 15, badge: '常用素材',
    zone: 'high', price: 500, style: '赛博', file: 'mask-15s-b.mp4', thumb: 'mask-15s-b.jpg',
    pos: '50% 45%', tint: 'rgba(34,211,238,.10)'
  },
  {
    id: 'high-stage-b', title: '紫色舞台 · 后半段', seconds: 14, badge: '常用素材',
    zone: 'high', price: 450, style: '舞台', file: 'stage-14s-b.mp4', thumb: 'stage-14s-b.jpg',
    pos: '50% 45%', tint: 'rgba(167,139,250,.12)'
  },
  {
    id: 'high-skyline-b', title: '粉紫天际线 · 中段', seconds: 22, badge: '常用素材',
    zone: 'high', price: 550, style: '城市', file: 'skyline-22s.mp4', thumb: 'skyline-22s.jpg',
    pos: '50% 45%', tint: 'rgba(244,114,182,.10)'
  },
  {
    id: 'high-skyline-c', title: '粉紫天际线 · 尾段', seconds: 16, badge: '常用素材',
    zone: 'high', price: 400, style: '城市', file: 'skyline-16s-b.mp4', thumb: 'skyline-16s-b.jpg',
    pos: '50% 45%', tint: 'rgba(244,114,182,.10)'
  },
  {
    id: 'high-robot-b', title: '机甲暗场 · 第二段', seconds: 19, badge: '常用素材',
    zone: 'high', price: 550, style: '机甲', file: 'robot-19s-b.mp4', thumb: 'robot-19s-b.jpg',
    pos: '50% 45%', tint: 'rgba(74,222,128,.08)'
  }
];

// 内置随包视频的实际分辨率（由 ffprobe 实测），用于商城卡片标注「宽×高 · 720P/360P」等
const CATALOG_RES = {
  'app-demo-10s.mp4': [640, 360],
  'bday-01.mp4': [640, 360],
  'bday-02.mp4': [640, 360],
  'city-air-10s.mp4': [640, 360],
  'cny-horse-10s.mp4': [640, 360],
  'cny-lantern-10s.mp4': [640, 360],
  'cyber-city-10s.mp4': [640, 360],
  'mask-15s-b.mp4': [1280, 720],
  'mask-15s.mp4': [1280, 720],
  'mask-32s.mp4': [1280, 720],
  'neon-30s.mp4': [1280, 720],
  'neon-arrow-10s.mp4': [640, 360],
  'neon-city-10s.mp4': [640, 360],
  'office-demo-10s.mp4': [640, 360],
  'purple-city-10s.mp4': [640, 360],
  'red-mountain-10s.mp4': [640, 360],
  'robot-18s.mp4': [1280, 720],
  'robot-19s-b.mp4': [1280, 720],
  'robot-57s.mp4': [1280, 720],
  'skyline-16s-b.mp4': [1280, 720],
  'skyline-18s.mp4': [1280, 720],
  'skyline-22s.mp4': [1280, 720],
  'skyline-56s.mp4': [1280, 720],
  'stage-14s-b.mp4': [1280, 720],
  'stage-14s.mp4': [1280, 720],
  'stage-28s.mp4': [1280, 720],
  'wheat-10s.mp4': [640, 360]
};

function normalizeZone(price, zone) {
  const n = Number(price);
  const z = String(zone || '').trim().toLowerCase();
  if (!Number.isFinite(n)) return (z === 'low' || z === 'high' || z === 'free') ? z : 'free';
  if (n <= 0) return 'free';
  if (z === 'low' || z === 'high') return z;
  return n < 200 ? 'low' : 'high';
}

function makeStore(dataDir, publicDir) {
  const ROOT = path.resolve(dataDir);
  const FILE = path.join(ROOT, 'materials.json');
  const CATALOG_FILE = path.join(ROOT, 'materials-catalog.json');
  const DIR = path.join(path.resolve(publicDir), 'assets', 'materials');
  fs.mkdirSync(DIR, { recursive: true });

  function readState() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (Array.isArray(s.owned)) {
        if (!Array.isArray(s.order)) s.order = [];
        return s;
      }
    } catch {}
    return { owned: [], order: [] };
  }
  function writeState(s) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  }
  function readCustom() {
    try {
      const list = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }
  function writeCustom(list) {
    fs.mkdirSync(path.dirname(CATALOG_FILE), { recursive: true });
    const tmp = CATALOG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, CATALOG_FILE);
  }

  function all() {
    return CATALOG.concat(readCustom().map(x => ({ ...x, custom: true })));
  }
  function find(id) { return all().find(x => x.id === id) || null; }

  function variantFileName(m, quality) {
    if (!m) return '';
    const q = String(quality || '').toLowerCase();
    if (!q || q === 'original' || q === '4k') return m.file || '';
    if (q === '1080' || q === '1080p') return m.proxyFile || '';
    return '';
  }

  function fileOf(id, opts = {}) {
    const m = find(id);
    if (!m) return null;
    const name = variantFileName(m, opts.quality);
    if (!name) return null;
    const base = path.resolve(DIR);
    const f = path.resolve(base, name);
    if (f !== base && !f.startsWith(base + path.sep)) return null;
    if (!fs.existsSync(f)) return null;
    return f;
  }

  function fileStamp(id, quality) {
    const f = fileOf(id, { quality });
    if (!f) return '';
    try { return String(Math.floor(fs.statSync(f).mtimeMs)); } catch { return ''; }
  }

  function list(filter = {}) {
    const s = readState();
    // 云端模式下，已下架的内置默认素材不再展示；本地自建上传素材不受影响。
    const offline = filter.ignoreOffline ? new Set() : new Set((s.cloudOffline || []).map(String));
    let items = all().filter(m => !(offline.size && offline.has(String(m.id)) && !m.custom)).map(m => {
      const price = Number.isFinite(Number(m.price)) ? Number(m.price) : 0;
      const zone = normalizeZone(price, m.zone);
      const owned = !!m.custom || price <= 0 || s.owned.includes(m.id);
      const isCloudCustom = !!(m.custom && m.source === 'cloud');
      const localReady = !!fileOf(m.id);
      const proxyReady = !!(m.proxyFile && fileOf(m.id, { quality: '1080p' }));
      const catRes = CATALOG_RES[m.file] || null;
      const width = Number(m.width) || (catRes ? catRes[0] : 0);
      const height = Number(m.height) || (catRes ? catRes[1] : 0);
      return {
        ...m,
        zone,
        price,
        width,
        height,
        owned,
        downloadable: owned || price <= 0,
        localReady,
        has4k: height >= 2000 || width >= 3500,
        proxyReady,
        downloadUrl: `/api/materials/${m.id}/file`,
        playUrl: localReady ? `/api/materials/${m.id}/file?inline=1` : '',
        thumbUrl: m.thumb ? `/assets/materials/${m.thumb}` : '/assets/live-bg.jpg',
        source: isCloudCustom ? 'cloud' : (m.custom ? 'upload' : 'default')
      };
    });
    if (Array.isArray(s.order) && s.order.length) {
      const pos = new Map();
      s.order.forEach((id, i) => { if (!pos.has(id)) pos.set(id, i); });
      items = items.map((item, idx) => ({ item, idx, p: pos.has(item.id) ? pos.get(item.id) : 1e9 }))
        .sort((a, b) => (a.p - b.p) || (a.idx - b.idx))
        .map(x => x.item);
    }
    if (filter.owned) items = items.filter(x => x.owned);
    if (filter.zone) items = items.filter(x => (x.zone || 'free') === filter.zone);
    return items;
  }

  /** 领取/购买；返回 { material, cost, balance } */
  function purchase(id, account) {
    const m = find(id);
    if (!m) {
      const e = new Error('素材不存在');
      e.code = 'not-found';
      throw e;
    }
    const s = readState();
    if (s.owned.includes(id)) {
      return { material: list().find(x => x.id === id), cost: 0, already: true };
    }
    let charged = { cost: 0, balance: account.summary().credits };
    if (m.price > 0) {
      charged = account.spend(m.price, `购买素材《${m.title}》`);
    }
    s.owned.push(id);
    writeState(s);
    return { material: list().find(x => x.id === id), cost: charged.cost, balance: charged.balance, already: false };
  }

  /** 新增上传素材元信息 */
  function addUploaded(meta) {
    const custom = readCustom();
    const id = meta.id || ('up-' + crypto.randomUUID().slice(0, 8));
    const item = {
      id,
      title: String(meta.title || '本地素材').slice(0, 80),
      seconds: Math.max(1, Math.round(Number(meta.seconds) || 1)),
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      badge: '本地素材',
      zone: 'free',
      price: 0,
      style: meta.style || '本地',
      file: meta.file,
      thumb: meta.thumb || '',
      codec: meta.codec || '',
      fps: meta.fps || null,
      pos: '50% 50%',
      tint: 'rgba(133,82,238,.10)'
    };
    custom.unshift(item);
    writeCustom(custom);
    return list().find(x => x.id === id);
  }

  /**
   * 把已购/已领取的云端素材登记为本地素材（落盘后调用）。
   * - 默认目录已有同 id 时只补记拥有状态，避免重复条目；
   * - 云端独占素材写入自定义目录，source='cloud'，之后播放只读本地文件。
   */
  function addCloudLocal(meta) {
    const id = String(meta && meta.id || '').trim();
    if (!id) {
      const e = new Error('素材 id 不能为空');
      e.code = 'bad-id';
      throw e;
    }
    const s = readState();
    if (CATALOG.some(x => x.id === id)) {
      if (!s.owned.includes(id)) {
        s.owned.push(id);
        writeState(s);
      }
      return list().find(x => x.id === id);
    }
    const custom = readCustom();
    const price = Math.max(0, Number(meta.price) || 0);
    const item = {
      id,
      title: String(meta.title || id).slice(0, 80),
      seconds: Math.max(1, Math.round(Number(meta.seconds) || 1)),
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      codec: meta.codec || '',
      fps: meta.fps || null,
      badge: meta.badge || '云端素材',
      zone: normalizeZone(price, meta.zone),
      price,
      style: meta.style || '云端',
      file: meta.file,
      thumb: meta.thumb || '',
      pos: meta.pos || '50% 50%',
      tint: meta.tint || 'rgba(133,82,238,.10)',
      source: 'cloud',
      cloud: true,
      proxyFile: meta.proxyFile || ''
    };
    const idx = custom.findIndex(x => x.id === id);
    if (idx >= 0) custom[idx] = { ...custom[idx], ...item, proxyFile: item.proxyFile || custom[idx].proxyFile || '' };
    else custom.unshift(item);
    writeCustom(custom);
    return list().find(x => x.id === id);
  }

  /** 保存本地生成的 1080p 流畅版信息 */
  function setLocalVariant(id, quality, data) {
    const q = String(quality || '').toLowerCase();
    if (q !== '1080p' && q !== '1080') {
      const e = new Error('仅支持 1080p 流畅版');
      e.code = 'bad-quality';
      throw e;
    }
    const custom = readCustom();
    const idx = custom.findIndex(x => x.id === id);
    if (idx < 0) {
      const e = new Error('只能为已下载到本地的素材生成流畅版');
      e.code = 'not-local';
      throw e;
    }
    custom[idx] = {
      ...custom[idx],
      proxyFile: data.file,
      proxyWidth: Number(data.width) || 0,
      proxyHeight: Number(data.height) || 0
    };
    writeCustom(custom);
    return list().find(x => x.id === id);
  }

  /** 清除已失效的 1080p 流畅版记录（重下载素材时调用） */
  function clearLocalVariant(id) {
    const custom = readCustom();
    const idx = custom.findIndex(x => x.id === id);
    if (idx < 0) return;
    const old = custom[idx].proxyFile;
    custom[idx] = { ...custom[idx], proxyFile: '', proxyWidth: 0, proxyHeight: 0 };
    writeCustom(custom);
    if (old) { try { fs.unlinkSync(path.join(DIR, old)); } catch {} }
  }

  /**
   * 删除素材：
   * - 上传/本地素材：从自定义目录、已购列表、排序中移除并删除文件；
   * - 商城默认素材（已领取/已购买）：清除拥有状态，购买过的素材需要重新购买才能恢复使用，
   *   商城目录保留该素材用于再次购买。
   */
  function remove(id) {
    const custom = readCustom();
    const hit = custom.find(x => x.id === id);
    const s = readState();
    if (hit) {
      writeCustom(custom.filter(x => x.id !== id));
      s.owned = s.owned.filter(x => x !== id);
      s.order = (s.order || []).filter(x => x !== id);
      writeState(s);
      for (const name of [hit.file, hit.thumb, hit.proxyFile].filter(Boolean)) {
        try { fs.unlinkSync(path.join(DIR, name)); } catch {}
      }
      const isCloud = hit.source === 'cloud';
      return {
        kind: isCloud ? 'cloud' : 'upload',
        id, title: hit.title,
        requiresRepurchase: isCloud && Number(hit.price) > 0
      };
    }
    const cat = CATALOG.find(x => x.id === id);
    if (!cat) {
      const e = new Error('素材不存在');
      e.code = 'not-found';
      throw e;
    }
    if (!s.owned.includes(id)) {
      const e = new Error(cat.price > 0 ? '该素材尚未购买或已删除，请到素材商城重新购买' : '该素材尚未领取');
      e.code = 'not-owned';
      throw e;
    }
    s.owned = s.owned.filter(x => x !== id);
    writeState(s);
    return { kind: 'catalog', id, title: cat.title, requiresRepurchase: cat.price > 0 };
  }

  function isOffline(id) {
    const s = readState();
    return (s.cloudOffline || []).map(String).includes(String(id));
  }

  /**
   * 云端素材同步（登录后 / 素材列表刷新时调用）：
   *  - owned 权益以云端为准（默认商城素材只保留云端明确拥有的编码）
   *  - 云端已下架（云端列表里不存在）的 cloud 来源本地素材：从自定义目录、已购、排序中移除并删除本地文件
   *  - 内置默认素材同样以云端列表为准：云端缺失时记入 cloudOffline 并从商城/排序/已购中隐藏，重新上架后自动恢复
   *  - 本地自建上传素材（source !== 'cloud'）保留
   * 返回 { owned, removed, hidden, total }
   */
  function syncCloud(rows) {
    const listRows = Array.isArray(rows) ? rows : [];
    const cloudMap = new Map();
    for (const r of listRows) {
      const code = String((r && (r.code || r.id)) || '').trim();
      if (code) cloudMap.set(code, r);
    }
    const ownedCodes = new Set();
    for (const [code, r] of cloudMap) {
      const price = Number(r.price_credits != null ? r.price_credits : r.price) || 0;
      if (r.owned || price <= 0) ownedCodes.add(code);
    }
    const custom = readCustom();
    const removed = [];
    const kept = [];
    let customChanged = false;
    for (const item of custom) {
      const id = String((item && item.id) || '');
      if (item && item.source === 'cloud') {
        const cr = cloudMap.get(id);
        if (!cr) {
          removed.push({ id, title: item.title || id });
          for (const name of [item.file, item.thumb, item.proxyFile].filter(Boolean)) {
            try { fs.unlinkSync(path.join(DIR, name)); } catch {}
          }
          customChanged = true;
          continue;
        }
        const price = Math.max(0, Number(cr.price_credits != null ? cr.price_credits : cr.price) || 0);
        const title = String(cr.title || item.title || id).slice(0, 80);
        const zone = normalizeZone(price, cr.category || cr.zone || item.zone);
        if (item.title !== title || Number(item.price) !== price || item.zone !== zone) customChanged = true;
        kept.push({ ...item, title, price, zone });
        continue;
      }
      kept.push(item);
    }
    if (removed.length || customChanged) writeCustom(kept);
    const hidden = CATALOG.filter(m => !cloudMap.has(String(m.id))).map(m => String(m.id));
    const s = readState();
    s.cloudOffline = hidden;
    const localUploadIds = kept.filter(x => x && x.source !== 'cloud').map(x => x.id);
    s.owned = Array.from(new Set([
      ...Array.from(ownedCodes).filter(id => CATALOG.some(m => m.id === id)),
      ...localUploadIds
    ]));
    const hideIds = new Set([...removed.map(x => String(x.id)), ...hidden]);
    s.order = (s.order || []).filter(id => !hideIds.has(String(id)));
    writeState(s);
    return { owned: s.owned, removed, hidden, total: cloudMap.size };
  }

  /** 云端模式下同步已购素材编码（本地仅作下载/缓存权限，不作为权益来源） */
  function applyCloudOwned(ownedCodes) {
    if (!Array.isArray(ownedCodes)) return;
    const s = readState();
    const custom = readCustom().map(x => x.id);
    const cloudIds = ownedCodes.map(String).filter(id => CATALOG.some(m => m.id === id));
    s.owned = Array.from(new Set([...cloudIds, ...custom]));
    writeState(s);
  }

  /** 保存素材排列顺序（用于管理素材排序） */
  function reorder(ids) {
    if (!Array.isArray(ids)) {
      const e = new Error('排序列表格式不正确');
      e.code = 'bad-ids';
      throw e;
    }
    const seen = new Set();
    const clean = [];
    for (const raw of ids) {
      const id = String(raw || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      clean.push(id);
    }
    const s = readState();
    s.order = clean;
    writeState(s);
    return clean;
  }

  return { CATALOG, FILE, CATALOG_FILE, DIR, list, find, isOffline, fileOf, fileStamp, purchase, addUploaded, addCloudLocal, remove, reorder, applyCloudOwned, syncCloud, setLocalVariant, clearLocalVariant };
}

module.exports = { makeStore, CATALOG };