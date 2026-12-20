# 下载一份 Windows 版 ffmpeg / ffprobe 到项目 bin/
# 用法：
#   powershell -ExecutionPolicy Bypass -File tools/fetch-ffmpeg.ps1
#   powershell -ExecutionPolicy Bypass -File tools/fetch-ffmpeg.ps1 -Url <zip> -Sha256 <hash> -Force
param(
  [string]$Url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  [string]$Sha256 = '',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$ffmpeg = Join-Path $bin 'ffmpeg.exe'
$ffprobe = Join-Path $bin 'ffprobe.exe'

if ((Test-Path $ffmpeg) -and (Test-Path $ffprobe) -and -not $Force) {
  Write-Host "已存在：$ffmpeg"
  Write-Host "要覆盖请加 -Force"
  exit 0
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('lyriclab-ffmpeg-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp 'ffmpeg.zip'

try {
  Write-Host "下载：$Url"
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -L --fail --retry 3 --progress-bar -o $zip $Url
    if ($LASTEXITCODE -ne 0) { throw "curl 下载失败，退出码 $LASTEXITCODE" }
  } else {
    Invoke-WebRequest -Uri $Url -OutFile $zip -UseBasicParsing
  }

  if ($Sha256) {
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $Sha256.ToLower()) {
      throw "SHA-256 不匹配`n  期望: $($Sha256.ToLower())`n  实际: $actual"
    }
    Write-Host "SHA-256 校验通过"
  } else {
    Write-Warning '未提供 -Sha256，跳过完整性校验；生产构建建议固定哈希'
  }

  $out = Join-Path $tmp 'x'
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $out)

  $srcFfmpeg = Get-ChildItem -LiteralPath $out -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
  $srcFfprobe = Get-ChildItem -LiteralPath $out -Recurse -Filter 'ffprobe.exe' | Select-Object -First 1
  if (-not $srcFfmpeg -or -not $srcFfprobe) { throw '压缩包里没找到 ffmpeg.exe / ffprobe.exe' }

  Copy-Item -LiteralPath $srcFfmpeg.FullName -Destination $ffmpeg -Force
  Copy-Item -LiteralPath $srcFfprobe.FullName -Destination $ffprobe -Force

  # 如果构建是 shared 版，把同目录 dll 一起带上
  $dlls = Get-ChildItem -LiteralPath $srcFfmpeg.Directory.FullName -Filter '*.dll' -ErrorAction SilentlyContinue
  foreach ($d in $dlls) { Copy-Item -LiteralPath $d.FullName -Destination (Join-Path $bin $d.Name) -Force }

  $version = (& $ffmpeg -hide_banner -version 2>&1 | Select-Object -First 1)
  $version | Set-Content -LiteralPath (Join-Path $bin 'ffmpeg.version.txt') -Encoding UTF8

  $enc = & $ffmpeg -hide_banner -encoders 2>&1
  if ($enc -match 'libx264') {
    Write-Host 'libx264：可用'
  } else {
    Write-Warning '这个构建不含 libx264，MP4 导出会失败，请换带 GPL 编码器的包'
  }

  Write-Host "完成：$version"
  Write-Host "位置：$bin"
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}