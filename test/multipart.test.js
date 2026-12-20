'use strict';
/**
 * 流式 multipart · 单元测试
 *   node test/multipart.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { parseMultipart } = require('../src/multipart');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};
const atest = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const B = '----lyriclabboundary';
const CRLF = '\r\n';

function build(parts) {
  const chunks = [];
  for (const p of parts) {
    let head = `--${B}${CRLF}Content-Disposition: form-data; name="${p.name}"`;
    if (p.filename != null) head += `; filename="${p.filename}"`;
    head += CRLF;
    if (p.type) head += `Content-Type: ${p.type}${CRLF}`;
    head += CRLF;
    chunks.push(Buffer.from(head, 'utf8'));
    chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(String(p.data), 'utf8'));
    chunks.push(Buffer.from(CRLF, 'utf8'));
  }
  chunks.push(Buffer.from(`--${B}--${CRLF}`, 'utf8'));
  return Buffer.concat(chunks);
}

function reqOf(buf, chunkSize = 65536) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += chunkSize) chunks.push(buf.slice(i, i + chunkSize));
  const req = Readable.from(chunks);
  req.headers = { 'content-type': `multipart/form-data; boundary=${B}` };
  return req;
}

const BASE = path.join(__dirname, '..', 'out', 'test-multipart');
fs.mkdirSync(BASE, { recursive: true });
const mkTmp = () => fs.mkdtempSync(path.join(BASE, 'mp-'));

async function parse(buf, opts = {}, chunkSize = 65536) {
  const dir = mkTmp();
  const r = await parseMultipart(reqOf(buf, chunkSize), { uploadDir: dir, ...opts });
  r.dir = dir;
  return r;
}

(async () => {
  console.log('\n流式 multipart · 单元测试\n');

  await atest('单个文件 + 文本字段', async () => {
    const audio = Buffer.from('ID3fake-mp3-content');
    const buf = build([
      { name: 'reuse', data: '1' },
      { name: 'file', filename: '测试.mp3', type: 'audio/mpeg', data: audio }
    ]);
    const r = await parse(buf);
    assert.strictEqual(r.fields.reuse, '1');
    assert.strictEqual(r.files.length, 1);
    assert.strictEqual(r.files[0].field, 'file');
    assert.strictEqual(r.files[0].filename, '测试.mp3');
    assert.deepStrictEqual(fs.readFileSync(r.files[0].path), audio);
    assert.strictEqual(r.files[0].size, audio.length);
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  await atest('两个文件（音频 + 歌词）', async () => {
    const a = Buffer.from('AUDIO');
    const l = Buffer.from('[00:01.00]hello');
    const r = await parse(build([
      { name: 'audio', filename: 'a.mp3', data: a },
      { name: 'lyrics', filename: 'a.lrc', data: l }
    ]));
    assert.strictEqual(r.files.length, 2);
    assert.deepStrictEqual(fs.readFileSync(r.files[0].path), a);
    assert.deepStrictEqual(fs.readFileSync(r.files[1].path), l);
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  await atest('边界被拆到很多小包也不出错（1 字节分片）', async () => {
    const audio = Buffer.from('binary\x00\x01\x02\r\n--fake-inside');
    const r = await parse(build([{ name: 'file', filename: 'x.bin', data: audio }]), {}, 1);
    assert.deepStrictEqual(fs.readFileSync(r.files[0].path), audio);
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  await atest('二进制内容中的 CRLF 不被误判', async () => {
    const audio = Buffer.from('\r\n\r\n--not-a-boundary\r\n');
    const r = await parse(build([{ name: 'file', filename: 'x.bin', data: audio }]));
    assert.deepStrictEqual(fs.readFileSync(r.files[0].path), audio);
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  await atest('总大小超限 → 413', async () => {
    const buf = build([{ name: 'file', filename: 'big.bin', data: Buffer.alloc(2048, 1) }]);
    await assert.rejects(
      () => parse(buf, { maxTotalBytes: 1024 }),
      e => e.status === 413
    );
  });

  await atest('单文件超限 → 413', async () => {
    const buf = build([{ name: 'file', filename: 'big.bin', data: Buffer.alloc(2048, 1) }]);
    await assert.rejects(
      () => parse(buf, { maxTotalBytes: 1024 * 1024, maxFileBytes: 1024 }),
      e => e.status === 413
    );
  });

  await atest('不是 multipart → 400', async () => {
    const req = Readable.from([Buffer.from('x')]);
    req.headers = { 'content-type': 'application/json' };
    await assert.rejects(
      () => parseMultipart(req, { uploadDir: os.tmpdir() }),
      e => e.status === 400
    );
  });

  await atest('缺少结束边界 → 400 且清理临时文件', async () => {
    const full = build([{ name: 'file', filename: 'x.bin', data: Buffer.from('abc') }]);
    const cut = full.slice(0, full.length - 8);
    const dir = mkTmp();
    await assert.rejects(
      () => parseMultipart(reqOf(cut), { uploadDir: dir }),
      e => e.status === 400
    );
    assert.strictEqual(fs.readdirSync(dir).length, 0, '失败后不应残留临时文件');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await atest('空文件也接受（大小为 0）', async () => {
    const r = await parse(build([{ name: 'file', filename: 'empty.mp3', data: Buffer.alloc(0) }]));
    assert.strictEqual(r.files[0].size, 0);
    assert.strictEqual(fs.statSync(r.files[0].path).size, 0);
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();
