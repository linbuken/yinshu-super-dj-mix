'use strict';
/**
 * 客户端更新平台与安装后启动回归：
 *   - macOS 按 CPU 架构区分 mac-arm64 / mac-x64
 *   - Windows 仍为 win
 *   - Windows 安装完成页默认自动启动，静默更新携带 --force-run
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { platformKey, buildWindowsInstallArgs, buildWindowsElevateScript, isUacCancelMessage } = require('../electron/updater');

assert.equal(platformKey('darwin', 'arm64'), 'mac-arm64');
assert.equal(platformKey('darwin', 'x64'), 'mac-x64');
assert.equal(platformKey('win32', 'x64'), 'win');
assert.equal(platformKey('linux', 'x64'), 'linux');
assert.equal(buildWindowsInstallArgs('D:\\soft\\YinshuSuperDJMix'), '--updated /S --force-run /D=D:\\soft\\YinshuSuperDJMix');
assert.equal(buildWindowsInstallArgs('C:\\Program Files\\YinshuSuperDJMix\\'), '--updated /S --force-run /D=C:\\Program Files\\YinshuSuperDJMix');
assert.ok(buildWindowsInstallArgs('D:\\soft\\YinshuSuperDJMix').endsWith('/D=D:\\soft\\YinshuSuperDJMix'), '/D= 必须放在最后');
assert.ok(buildWindowsElevateScript().includes('-Verb RunAs'), 'Windows 安装器需要 UAC 提权启动');
assert.equal(isUacCancelMessage('The operation was canceled by the user'), true);
assert.equal(isUacCancelMessage('exit 1223'), true);
assert.equal(isUacCancelMessage('access denied'), false);

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
assert.equal(pkg.build.nsis.runAfterFinish, true, 'Windows 安装完成页应默认勾选运行软件');
const updaterSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'updater.js'), 'utf8');
assert.ok(updaterSrc.includes("'--force-run'"), 'Windows 静默更新安装应携带 --force-run 自动拉起软件');
assert.ok(updaterSrc.includes("yinshu/update/check?platform="), '更新检查应上报平台字段');
assert.ok(updaterSrc.includes('-Verb RunAs'), 'Windows 在线更新应通过 UAC 提权启动安装器');
assert.ok(!/spawn\(downloadedFile/.test(updaterSrc), 'Windows 不应直接 spawn 提权安装包（会触发 EACCES）');
assert.ok(updaterSrc.includes('dialog.showMessageBox'), 'macOS 更新前应先弹确认引导');
assert.ok(updaterSrc.includes('1800'), 'macOS 打开安装包后应留出足够退出缓冲时间');
const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build-mac.yml'), 'utf8');
const workflowArm64 = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build-mac-arm64-cross.yml'), 'utf8');
assert.ok(/arch:\s*arm64/.test(workflow) || /arch:\s*arm64/.test(workflowArm64) || /\barm64\b/.test(workflowArm64), 'macOS 工作流应构建 arm64');
assert.ok(/arch:\s*x64/.test(workflow), 'macOS 工作流应构建 x64');

console.log('updater platform tests passed');