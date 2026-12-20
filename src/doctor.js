'use strict';
/**
 * 自检：不联网，检查运行环境与配置是否正确
 *   node src/doctor.js
 */
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const config = require('./config');
const audio = require('./audio');
const { makeStore: makeAccountStore } = require('./account');

const ok = s => console.log('  ✓', s);
const bad = s => console.log('  ✗', s);
const warn = s => console.log('  !', s);

(async () => {
  console.log('\n歌词实验室 · 环境自检\n');

  // Node
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 18) ok('Node.js ' + process.versions.node);
  else bad('Node.js ' + process.versions.node + '（需要 >= 18，因为用了内置 fetch/FormData）');

  // 平台
  ok('平台 ' + process.platform + ' / ' + process.arch);

  // 目录
  try {
    config.readConfig();
    ok('数据目录 ' + config.DATA_DIR);
  } catch (e) {
    bad('数据目录不可用：' + e.message);
  }

  // ffmpeg
  const cfg = config.readConfig();
  const ff = audio.locate(cfg.app);
  if (ff.ffmpeg) ok(`ffmpeg  ${ff.ffmpeg}（来源：${ff.ffmpegSource}）`);
  else bad('找不到 ffmpeg（可放到 bin/ 或设置 LYRICLAB_FFMPEG）');
  if (ff.ffprobe) ok(`ffprobe ${ff.ffprobe}（来源：${ff.ffprobeSource}）`);
  else bad('找不到 ffprobe（可放到 bin/ 或设置 LYRICLAB_FFPROBE）');

  if (ff.ffmpeg) {
    try {
      const enc = execFileSync(ff.ffmpeg, ['-hide_banner', '-encoders'], {
        encoding: 'utf8', timeout: 15000, windowsHide: true
      });
      if (/libx264/.test(enc)) ok('编码器 libx264 可用（MP4 导出正常）');
      else warn('ffmpeg 不含 libx264，MP4 导出会失败；请换带 GPL 编码器的构建');
    } catch (e) {
      warn('无法读取编码器列表：' + e.message);
    }
  }
  if (ff.ffmpegSource === 'PATH') {
    warn('当前用的是系统 PATH 里的 ffmpeg；交付前建议运行 tools/fetch-ffmpeg.ps1 放到 bin/');
  }

  // 调试账号
  try {
    const acc = makeAccountStore(config.DATA_DIR).summary();
    ok(`调试账号 ${acc.nickname} / ${acc.credits} 积分 / 本地 Mock 识别`);
  } catch (e) {
    warn('调试账号不可用：' + e.message);
  }

  // 配置
  ok('模型 ' + cfg.dashscope.model);
  ok('语言 ' + cfg.dashscope.language);

  console.log('');
  if (major >= 18 && ff.ffmpeg && ff.ffprobe) {
    console.log('  可以启动了：npm start\n');
  } else {
    console.log('  请先解决上面标 ✗ 的问题\n');
    process.exitCode = 1;
  }
})();
