# macOS 打包说明

macOS 的 DMG / ZIP 只能在 macOS 上构建（electron-builder 在 Windows / Linux 会直接报错）。  
项目已内置 GitHub Actions 工作流，推送到 GitHub 后可在云端自动产出 arm64 与 x64 两套安装包。

## 工作流

文件：`.github/workflows/build-mac.yml`

- 触发方式：
  1. GitHub 仓库 → **Actions** → **Build macOS Packages** → **Run workflow**
  2. 推送版本标签：`git tag v0.1.6 && git push origin v0.1.6`
- 构建矩阵：
  - `arm64`：`macos-latest`（Apple Silicon 运行器）
  - `x64`：`macos-15-intel`（Intel 运行器）
- 版本号可在手动触发时填写（例如 `0.1.6`），留空则使用 `package.json` 里的 `version`。
- 构建完成后在本次运行页面的 **Artifacts** 下载：
  - `yinshu-super-dj-mix-mac-arm64`：`YinshuSuperDJMix-<version>-mac-arm64.dmg` / `.zip`
  - `yinshu-super-dj-mix-mac-x64`：`YinshuSuperDJMix-<version>-mac-x64.dmg` / `.zip`

## 推送到 GitHub

当前项目目录不是 Git 仓库，首次使用需在 GitHub 新建一个空仓库（建议私有），然后在本机执行：

```powershell
cd D:\tools\lyriclab
git init
git add .
git commit -m "chore: add macOS build workflow"
git branch -M main
git remote add origin https://github.com/<你的账号>/<仓库名>.git
git push -u origin main
```

推送后在 GitHub Actions 页面手动运行 `Build macOS Packages` 即可。

> `.gitignore` 已忽略 `node_modules/`、`release/`、`other/`、`data/`、`out/` 以及超过 100MB 的 Windows `bin/ffmpeg.exe` / `bin/ffprobe.exe`，避免 GitHub 拒收大文件；macOS 打包只需要 `bin/mac-arm64` 与 `bin/mac-x64`，会正常提交。

## 签名与首次打开

工作流使用 **ad-hoc 签名**（`package.json` 中 `build.mac.identity = "-"`），不需要付费证书：

- 本机 / 已信任环境可直接运行。
- 其他 Mac 首次打开若提示“无法验证开发者”，右键应用 → **打开**，或在终端执行：

```bash
xattr -dr com.apple.quarantine "/Applications/音术 Super DJ Mix.app"
```

- 如需公开下载且不出现 Gatekeeper 警告，需要 Apple Developer Program（$99/年）的 Developer ID 证书并公证。

## 在有 Mac 的电脑上本地打包

```bash
npm install
npm run pack:mac          # arm64 + x64
npm run pack:mac:arm64
npm run pack:mac:x64
```

产物在 `release/` 目录。

## rekordbox macOS 读取组件

工作流会编译两个 macOS 组件并打进应用包：

- `bin/mac-<arch>/rekordbox-ax.node`：N-API 原生模块（`tools/rekordbox-ax-mac.mm`），在 Electron 主进程内调用 Accessibility API，辅助功能权限直接归属「音术 Super DJ Mix」主应用。
- `bin/mac-<arch>/rekordbox-probe`：Swift 命令行探针（`tools/rekordbox-probe-mac.swift`），作为原生模块不可用时的回退。

首次使用需在「系统设置 → 隐私与安全性 → 辅助功能」中允许「音术 Super DJ Mix」；应用启动时会自动弹出系统授权引导。本地打包前可这样编译原生模块：

```bash
NODE_INC="$(node -p "require('path').resolve(path.dirname(process.execPath), '..', 'include', 'node')")"
clang++ -std=c++17 -x objective-c++ -fPIC -shared -undefined dynamic_lookup -fobjc-arc \
  -I"$NODE_INC" -framework Foundation -framework ApplicationServices \
  tools/rekordbox-ax-mac.mm -o bin/mac-arm64/rekordbox-ax.node
```
