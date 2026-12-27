# hf.ps1 - 仓库沙盒化的 hyperframes 包装器（固定本地 0.9.107）
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File .trae\skills\hf-short-video-pipeline\scripts\hf.ps1 <子命令> [参数...]
# 示例: hf.ps1 doctor
#       hf.ps1 check                     （cwd = meme-guide-video）
#       hf.ps1 snapshot --at 2,4.2 --no-end -o prototypes\final
#       hf.ps1 render --output out.mp4   （cwd = meme-guide-video）
# 不带 param 块：所有参数（含 --at / -o 等）原样透传给 hyperframes。
$ErrorActionPreference = 'Stop'

if ($args.Count -eq 0) {
  Write-Host '用法: hf.ps1 <hyperframes 子命令> [参数...]'
  exit 2
}

# 从脚本位置向上找仓库根：同时存在 meme-guide-video 与本地 hyperframes CLI 的目录
$dir = $PSScriptRoot
$repo = $null
while ($dir) {
  if ((Test-Path (Join-Path $dir 'meme-guide-video')) -and (Test-Path (Join-Path $dir 'node_modules\hyperframes\bin\hyperframes.mjs'))) {
    $repo = $dir
    break
  }
  $parent = Split-Path -Parent $dir
  if (-not $parent -or $parent -eq $dir) { break }
  $dir = $parent
}
if (-not $repo) {
  Write-Host '错误：未找到仓库根（需同时存在 meme-guide-video/ 与 node_modules/hyperframes/）。请先在仓库根执行 npm install。'
  exit 1
}

foreach ($name in @('_hfhome', '_hfcache', '_tmp')) {
  $path = Join-Path $repo $name
  if (-not (Test-Path $path)) { New-Item -ItemType Directory -Force -Path $path | Out-Null }
}

# 与制作 out.mp4 时一致：配置 / 缓存 / 临时目录 / 编解码二进制全部限定在仓库内
$env:HYPERFRAMES_CONFIG_DIR = Join-Path $repo '_hfhome'
$env:HYPERFRAMES_CACHE_DIR = Join-Path $repo '_hfcache'
$env:TEMP = Join-Path $repo '_tmp'
$env:TMP = Join-Path $repo '_tmp'
$ffmpeg = Join-Path $repo '_ffbin\node_modules\ffmpeg-static\ffmpeg.exe'
$ffprobe = Join-Path $repo '_ffbin\node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe'
if (Test-Path $ffmpeg) { $env:HYPERFRAMES_FFMPEG_PATH = $ffmpeg }
if (Test-Path $ffprobe) { $env:HYPERFRAMES_FFPROBE_PATH = $ffprobe }

$cli = Join-Path $repo 'node_modules\hyperframes\bin\hyperframes.mjs'
& node $cli @args
exit $LASTEXITCODE
