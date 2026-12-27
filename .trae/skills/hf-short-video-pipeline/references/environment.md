# 环境与排错（沙盒化 HyperFrames 0.9.107）

## 为什么要沙盒化

hyperframes CLI 默认读写用户目录（`~/.hyperframes`、`~/.cache/hyperframes`）和系统 TEMP 目录。本仓库把状态全部收进仓库内目录并 gitignore，保证：可复现、可整体清理、不污染系统目录、不受受限环境写权限影响。`scripts/hf.ps1` 已封装全部环境变量，手工兜底时按下面设置。

| 环境变量 | 值 | 作用 |
| --- | --- | --- |
| `HYPERFRAMES_CONFIG_DIR` | `<repo>\_hfhome` | 替代 `~/.hyperframes`：`config.json`（含 `recentRenders` 成败记录）、`gpu-choice.json`、`install-state.json`、`running\` |
| `HYPERFRAMES_CACHE_DIR` | `<repo>\_hfcache` | 替代 `~/.cache/hyperframes`：`chrome\`、`history\`、`locks\`、`node-compile-cache\` |
| `TEMP` / `TMP` | `<repo>\_tmp` | 渲染与捕获临时目录（`hf-render-*`、puppeteer profile、解压缓存） |
| `HYPERFRAMES_FFMPEG_PATH` | `<repo>\_ffbin\node_modules\ffmpeg-static\ffmpeg.exe` | FFmpeg 6.1.1-essentials（gyan.dev 构建） |
| `HYPERFRAMES_FFPROBE_PATH` | `<repo>\_ffbin\node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe` | FFprobe 4.0.2 |

CLI 固定为仓库本地 `node_modules\hyperframes`（`0.9.107`），对应 Chrome headless shell 固定版本 `158.0.8127.88`（缓存在 `_hfcache\chrome\chrome-headless-shell\win64-158.0.8127.88\chrome-headless-shell-win64\`）。

## 从零恢复依赖

1. **HyperFrames CLI**：在仓库根执行 `npm install`（`.npmrc` 已指向 `https://registry.npmmirror.com`，根 `package.json` 声明 `hyperframes ^0.9.107`）。
2. **FFmpeg / FFprobe**：`npm install --prefix _ffbin ffmpeg-static ffprobe-static`（`_ffbin` 被清空或换机器时）。
3. **Chrome headless shell**：缺失时首次 `check` / `render` 会自动下载到 `HYPERFRAMES_CACHE_DIR\chrome`。网络受限导致下载失败时，可从 npmmirror 的 `chrome-for-testing` 二进制镜像取 `win64/chrome-headless-shell-win64.zip`（版本号取 CLI 要求，0.9.107 为 `158.0.8127.88`），解压后保持目录结构：`_hfcache\chrome\chrome-headless-shell\win64-158.0.8127.88\chrome-headless-shell-win64\chrome-headless-shell.exe`。
4. **Python 依赖**：`tools/make_audio.py` 需要 numpy，执行 `python -m pip install numpy`（网络慢可临时加 `-i https://pypi.tuna.tsinghua.edu.cn/simple`）。`tts/synthesize.py` 只用标准库，无需额外依赖。

## 自检

```powershell
# 仓库根执行
powershell -NoProfile -ExecutionPolicy Bypass -File .trae\skills\hf-short-video-pipeline\scripts\hf.ps1 doctor
```

要求的 ✓ 项：Version（0.9.107）、CLI binary（project-local node_modules）、Node.js、Frames cache、FFmpeg、FFprobe、Chrome（cache）。whisper-cpp / TTS(Kokoro) / BGM(MusicGen) / Docker 属于可选能力，✗ 不影响本流程。

## 命令速查（cwd = `meme-guide-video`，脚本路径按需写全或先用 `$hf` 变量）

```powershell
hf doctor                                   # 环境自检（任意 cwd）
hf check                                    # lint + runtime + layout + motion + contrast
hf snapshot --at 2,4.2 --no-end -o prototypes\final
hf render --output out.mp4                  # 渲染成片
hf preview --background                     # 给用户看 Studio 预览（持久）
hf preview --status / hf preview --stop
```

（实际调用为 `powershell -NoProfile -ExecutionPolicy Bypass -File <脚本路径> <子命令> ...`。）

## 常见故障

| 现象 | 处理 |
| --- | --- |
| 渲染报 `capture_error`、GPU 探测失败或中途中断 | 直接重试一次。`_hfhome\config.json` 的 `deParallelRouterBreaker` 会在 strike 后让后续渲染回退串行捕获，out.mp4 成功那次即重试所得；`recentRenders` 里 `ok: true/false` 可核对历史。 |
| `npx hyperframes` 拉到了 0.10.x / 行为与记录不一致 | 不要用全局或 npx 的新版 CLI；统一走 `scripts/hf.ps1`（本地 0.9.107）。升级版本需整体重验证：`check` → `snapshot` → `render`。 |
| `doctor` 显示 FFmpeg/FFprobe 缺失 | 检查 `_ffbin\node_modules\ffmpeg-static\ffmpeg.exe` 与 `_ffbin\node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe` 是否存在，必要时按上文重装 `_ffbin`。 |
| `doctor` 显示 Chrome 缺失或版本不符 | 确认 `_hfcache\chrome\chrome-headless-shell\win64-158.0.8127.88\...` 存在；不要删除 `_hfcache\chrome`。 |
| `tesseract`/字体渲染异常、中文变方块 | 字体必须走本地 `@font-face`（`assets/fonts/*.ttf`），别依赖系统字体或网络字体。 |
| PowerShell 5 语法报错 | PS5 不支持 `&&`、三元、`??`；命令用 `;` 或分行写。 |
| 路径含中文/空格 | 所有路径加引号；TTS 配置里的 `text_file` 用相对 `tts/` 目录的相对路径（`../meme-guide-video/tts/beatN.txt`），不要沿用旧机器绝对路径（现存 `cfg-beat*.json` 中的 `E:\...` 是迁移前遗留）。 |
| `_tmp` 膨胀 | `_tmp` 可整体删除后由脚本自动重建；`_hfhome`、`_hfcache` 不要随意删除。 |
