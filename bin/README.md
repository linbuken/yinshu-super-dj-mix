# bin/ —— 自带的 ffmpeg / ffprobe

程序按这个顺序找：

```
配置里的路径 → 环境变量 → bin/ → tools/ffmpeg/bin → PATH
```

交付时请把 `ffmpeg.exe`、`ffprobe.exe` 放在本目录，避免依赖用户机器上碰巧装过的版本。

## 怎么放

在项目根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File tools/fetch-ffmpeg.ps1
```

脚本会下载 Windows 构建、解压出两个 exe，并写一份 `ffmpeg.version.txt`。
下载源默认是 gyan.dev 的 essentials 构建。

指定镜像或固定包：

```powershell
powershell -ExecutionPolicy Bypass -File tools/fetch-ffmpeg.ps1 `
  -Url "https://your-mirror/ffmpeg.zip" -Sha256 "<zip 的 sha256>" -Force
```

## 许可证（重要）

- gyan.dev 的 essentials 构建是 **GPL**，带 libx264；本项目的 MP4 导出依赖 libx264。
- 自己用没问题；**对外分发安装包时需要遵守 GPL**（随包提供许可证与源码获取方式，或改用合规的编码方案）。
- 不要把 exe 提交进 Git（已在 `bin/.gitignore` 忽略），由打包脚本在构建时放入。