'use strict';
/**
 * 流式 multipart 解析（无第三方依赖）
 *
 * 为什么不用现有的 parseMultipart：它是把整个请求读进内存再切片，
 * 300MB 上传峰值会到 600MB+，并发两三个就 OOM。
 *
 * 这里边收边写文件，只保留「边界长度 + 少量」的尾巴在内存里。
 * 支持：文本字段、单/多文件、二进制安全、总大小/单文件/字段大小限制。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function getBoundary(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
  if (!m) return null;
  return (m[1] || m[2] || '').trim();
}

function parseHeaders(text) {
  const out = { name: '', filename: null, mime: null };
  const disp = /content-disposition:([^\r\n]+)/i.exec(text);
  if (disp) {
    const name = /name="([^"]*)"/i.exec(disp[1]);
    if (name) out.name = name[1];
    const fn = /filename="([^"]*)"/i.exec(disp[1]);
    if (fn) out.filename = fn[1];
    else {
      const ext = /filename\*=UTF-8''([^;\r\n]+)/i.exec(disp[1]);
      if (ext) {
        try { out.filename = decodeURIComponent(ext[1]); } catch { out.filename = ext[1]; }
      }
    }
  }
  const ct = /content-type:([^\r\n]+)/i.exec(text);
  if (ct) out.mime = ct[1].trim();
  return out;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {object} opts
 * @param {string} opts.uploadDir       临时文件目录
 * @param {number} [opts.maxTotalBytes] 整个请求上限
 * @param {number} [opts.maxFileBytes]  单个文件上限
 * @param {number} [opts.maxFieldBytes] 单个文本字段上限
 * @returns {Promise<{fields:object, files:Array}>}
 */
function parseMultipart(req, opts = {}) {
  const uploadDir = opts.uploadDir;
  if (!uploadDir) throw new Error('缺少 uploadDir');
  const maxTotalBytes = opts.maxTotalBytes || 300 * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes || maxTotalBytes;
  const maxFieldBytes = opts.maxFieldBytes || 64 * 1024;

  const boundary = getBoundary(req.headers['content-type']);
  if (!boundary) return Promise.reject(httpError(400, '不是 multipart 请求'));

  fs.mkdirSync(uploadDir, { recursive: true });

  const first = Buffer.from('--' + boundary);
  const delim = Buffer.from('\r\n--' + boundary);

  let buf = Buffer.alloc(0);
  let state = 'preamble';
  let total = 0;
  let fields = {};
  let files = [];
  let current = null;      // 当前文件 { field, filename, mime, path, size, stream }
  let currentField = '';   // 当前文本字段名
  let fieldBuf = Buffer.alloc(0);
  let settled = false;
  const pending = [];

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      for (const f of files) {
        // 先取消写流再删文件；写流的 open 可能是异步的，
        // 若先 unlink 再 open 会抛 ENOENT。先 destroy，再补一个吞错监听，
        // 保证任何延迟 emit 的 error 都有监听、不会变成未处理事件。
        try { if (f.stream && !f.stream.closed) f.stream.destroy(); } catch {}
        try { if (f.stream && f.stream.on) f.stream.on('error', () => {}); } catch {}
        try { fs.unlinkSync(f.path); } catch {}
      }
    };

    const fail = err => {
      if (settled) return;
      settled = true;
      cleanup();
      try { req.resume(); } catch {}   // 丢掉剩余请求体，避免占着连接
      reject(err);
    };

    const openFile = h => {
      const ext = (path.extname(h.filename || '') || '').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
      const p = path.join(uploadDir, crypto.randomUUID() + ext);
      const stream = fs.createWriteStream(p);
      const pDone = new Promise((res, rej) => {
        stream.on('finish', res);
        stream.on('error', rej);
      });
      // 失败路径（超限/缺边界/中断）会先清理文件，写流随后才尝试 open，
      // 此时 reject 无人 await，会触发 unhandledRejection 打挂进程。
      // 这里挂兜底 catch，只保留正常路径的 await。
      pDone.catch(() => {});
      pending.push(pDone);
      current = { field: h.name, filename: h.filename, mime: h.mime, path: p, size: 0, stream };
      files.push(current);
      state = 'body';
    };

    const writeBody = chunk => {
      if (!current || !chunk.length) return;
      current.size += chunk.length;
      if (current.size > maxFileBytes) throw httpError(413, '单个文件超过大小限制');
      if (!current.stream.write(chunk)) {
        req.pause();
        current.stream.once('drain', () => req.resume());
      }
    };

    const closeFile = () => {
      if (!current) return;
      const s = current.stream;
      current = null;
      // 如果还有积压，等 drain 再 end；否则立刻结束
      if (s.writableNeedDrain) s.once('drain', () => s.end());
      else s.end();
    };

    const pump = () => {
      for (;;) {
        if (state === 'preamble') {
          const i = buf.indexOf(first);
          if (i < 0) {
            if (buf.length > first.length + 8) buf = buf.slice(-(first.length + 8));
            return;
          }
          buf = buf.slice(i + first.length);
          // 第一条边界之后统一交给 after 处理：可能是 `--` 结束，也可能是 `\r\n` 进入分段头
          state = 'after';
          continue;
        }

        if (state === 'headers') {
          const i = buf.indexOf('\r\n\r\n');
          if (i < 0) {
            if (buf.length > 64 * 1024) throw httpError(400, '分段头过大');
            return;
          }
          const head = buf.slice(0, i).toString('utf8');
          buf = buf.slice(i + 4);
          const h = parseHeaders(head);
          if (h.filename != null) {
            openFile(h);
          } else {
            currentField = h.name;
            fieldBuf = Buffer.alloc(0);
            state = 'field';
          }
          continue;
        }

        if (state === 'body') {
          const i = buf.indexOf(delim);
          if (i < 0) {
            const keep = delim.length + 4;
            if (buf.length > keep) {
              writeBody(buf.slice(0, buf.length - keep));
              buf = buf.slice(buf.length - keep);
            }
            return;
          }
          writeBody(buf.slice(0, i));
          buf = buf.slice(i + delim.length);
          closeFile();
          state = 'after';
          continue;
        }

        if (state === 'after') {
          if (buf.length < 2) return;
          if (buf[0] === 0x2d && buf[1] === 0x2d) {
            state = 'done';
            buf = buf.slice(2);
            return;
          }
          if (buf[0] === 0x0d && buf[1] === 0x0a) buf = buf.slice(2);
          else buf = buf.slice(2);
          state = 'headers';
          continue;
        }

        if (state === 'field') {
          const i = buf.indexOf(delim);
          if (i < 0) {
            if (fieldBuf.length + buf.length > maxFieldBytes) throw httpError(413, '表单字段过大');
            fieldBuf = Buffer.concat([fieldBuf, buf]);
            buf = Buffer.alloc(0);
            return;
          }
          fieldBuf = Buffer.concat([fieldBuf, buf.slice(0, i)]);
          fields[currentField] = fieldBuf.toString('utf8');
          fieldBuf = Buffer.alloc(0);
          buf = buf.slice(i + delim.length);
          state = 'after';
          continue;
        }

        return;
      }
    };

    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxTotalBytes) {
        return fail(httpError(413, '上传内容超过大小限制'));
      }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      try { pump(); } catch (e) { fail(e); }
    });

    req.on('aborted', () => fail(httpError(400, '上传被中断')));
    req.on('error', err => fail(err));

    req.on('end', async () => {
      if (settled) return;
      try {
        if (state === 'field') { // 最后一个是文本字段且没有后续边界（不常见）
          fields[currentField] = fieldBuf.toString('utf8');
        }
        if (state !== 'done') throw httpError(400, '上传不完整（缺少结束边界）');
        closeFile();
        await Promise.all(pending);
        settled = true;
        resolve({
          fields,
          files: files.map(f => ({
            field: f.field, filename: f.filename, mime: f.mime, path: f.path, size: f.size
          }))
        });
      } catch (e) {
        fail(e instanceof Error ? e : httpError(400, String(e)));
      }
    });
  });
}

module.exports = { parseMultipart, getBoundary, parseHeaders };
