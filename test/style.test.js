'use strict';
/**
 * 样式核心（颜色 / 描边 / 发光 / 简繁 / 动画清单）单元测试
 *   node test/style.test.js
 */
const assert = require('node:assert');
const S = require('../public/stage-style.js');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n样式系统 · 单元测试\n');

/* ---------- 颜色 ---------- */

test('合法颜色通过（3 位与 6 位十六进制）', () => {
  assert.strictEqual(S.sanitizeColor('#fff'), '#fff');
  assert.strictEqual(S.sanitizeColor('#A1B2C3'), '#A1B2C3');
});

test('非法颜色回落到默认值', () => {
  assert.strictEqual(S.sanitizeColor('red', '#ffffff'), '#ffffff');
  assert.strictEqual(S.sanitizeColor('#12', '#ffffff'), '#ffffff');
  assert.strictEqual(S.sanitizeColor('javascript:alert(1)', '#ffffff'), '#ffffff');
  assert.strictEqual(S.sanitizeColor(null, '#333333'), '#333333');
});

/* ---------- 规范化 ---------- */

test('字号越界被裁剪到 2–12vw', () => {
  assert.strictEqual(S.normalizeSettings({ fontSize: 99 }).fontSize, 12);
  assert.strictEqual(S.normalizeSettings({ fontSize: 0.1 }).fontSize, 2);
  assert.strictEqual(S.normalizeSettings({ fontSize: 'abc' }).fontSize, S.DEFAULTS.fontSize);
});

test('描边/发光数值越界被裁剪', () => {
  const s = S.normalizeSettings({ strokeWidth: 999, glowSize: -5 });
  assert.strictEqual(s.strokeWidth, 12);
  assert.strictEqual(s.glowSize, 0);
});

test('未知动画名回落到默认', () => {
  const s = S.normalizeSettings({ enter: 'hack()', exit: '<img>' });
  assert.strictEqual(s.enter, S.DEFAULTS.enter);
  assert.strictEqual(s.exit, S.DEFAULTS.exit);
});

test('简繁模式只接受 off/s2t/t2s', () => {
  assert.strictEqual(S.normalizeSettings({ variant: 's2t' }).variant, 's2t');
  assert.strictEqual(S.normalizeSettings({ variant: 'rm -rf' }).variant, 'off');
});

test('字体名注入被当作字符串处理（不会破坏 CSS 变量语法）', () => {
  const vars = S.styleVars({ fontCjk: 'X"; color:red; --y:"' });
  // 值整体作为带引号的 family 名，属性值不会提前闭合
  assert.ok(vars['--font-cjk'].startsWith('"') && vars['--font-cjk'].endsWith('"'));
});

/* ---------- CSS 变量 ---------- */

test('styleVars 生成完整变量集', () => {
  const v = S.styleVars(S.DEFAULTS);
  for (const key of ['--font-size', '--font-latin', '--font-cjk', '--sung', '--unsung', '--stroke-color', '--stroke-w', '--glow', '--ls']) {
    assert.ok(key in v, '缺少 ' + key);
  }
  assert.strictEqual(v['--font-size'], '5.2vw');
});

test('发光为 0 时输出 none（不产生多余阴影）', () => {
  assert.strictEqual(S.styleVars({ glowSize: 0 }).glow, undefined);
  assert.strictEqual(S.styleVars({ glowSize: 0 })['--glow'], 'none');
});

test('发光开启时生成两层光晕', () => {
  const g = S.styleVars({ glowSize: 20, glowColor: '#ff00ff' })['--glow'];
  assert.match(g, /20px/);
  assert.match(g, /#ff00ff/);
  assert.ok(g.split(',').length >= 2, '应有两层');
});

test('applyVars 写入元素 style', () => {
  const written = {};
  const fake = { style: { setProperty: (k, v) => { written[k] = v; } } };
  S.applyVars(fake, { fontSize: 7, glowSize: 0 });
  assert.strictEqual(written['--font-size'], '7vw');
  assert.strictEqual(written['--glow'], 'none');
});

/* ---------- 简繁转换 ---------- */

test('按映射表逐字转换，未知字符原样保留', () => {
  const conv = S.makeConverter({ 乐: '樂', 节: '節' });
  assert.strictEqual(conv('节拍'), '節拍');
  assert.strictEqual(conv('音乐123'), '音樂123');
  assert.strictEqual(conv('ABC abc'), 'ABC abc');
});

test('空映射不报错', () => {
  const conv = S.makeConverter(null);
  assert.strictEqual(conv('原样'), '原样');
});

test('转换函数对 null/undefined 安全', () => {
  const conv = S.makeConverter({ 乐: '樂' });
  assert.strictEqual(conv(null), '');
  assert.strictEqual(conv(undefined), '');
});

test('带缓存的转换器结果一致', () => {
  const conv = S.createConverter({ 乐: '樂' });
  assert.strictEqual(conv('音乐'), conv('音乐'));
  assert.strictEqual(conv('音乐'), '音樂');
});

/* ---------- 动画清单 ---------- */

test('入场/退场动画 id 唯一且非空', () => {
  const ids = S.ENTER.map(a => a.id);
  assert.strictEqual(new Set(ids).size, ids.length, '入场 id 重复');
  assert.ok(ids.every(Boolean));
  const ex = S.EXIT.map(a => a.id);
  assert.strictEqual(new Set(ex).size, ex.length, '退场 id 重复');
});

test('默认动画在清单内', () => {
  assert.ok(S.ENTER_IDS.has(S.DEFAULTS.enter));
  assert.ok(S.EXIT_IDS.has(S.DEFAULTS.exit));
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
