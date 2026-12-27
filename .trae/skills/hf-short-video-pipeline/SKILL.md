---
name: hf-short-video-pipeline
description: 在本仓库把选题做成竖屏梗指南短视频并渲染出 out.mp4 的端到端流程（HyperFrames 合成、百炼 TTS 配音、程序化 BGM 与音效、三套风格原型对比）。当用户要求制作/复刻/重渲染竖屏短视频或梗指南视频、生成配音或背景音乐、或复现 out.mp4 的制作过程时使用；不用于与视频无关的编码任务。
---

# 竖屏梗指南短视频流水线（HyperFrames → out.mp4）

本 skill 固化本仓库制作 `meme-guide-video/out.mp4`（1080×1920、39s 竖屏梗指南，H.264 + AAC）时验证过的完整工作流。开工前读完本文件；需要写或改合成页面时，同时遵循项目里已有的 `.trae/skills/hyperframes/SKILL.md` 与 `.trae/skills/hyperframes-cli/SKILL.md`。

## 仓库地图

| 路径 | 作用 |
| --- | --- |
| `meme-guide-video/index.html` | 正式主合成（根时间线 `main`，6 个 beat 场景） |
| `meme-guide-video/compositions/proto-*.html` | 三套风格原型（chalk 黑板 / feed 信息流 / sticker 贴纸） |
| `meme-guide-video/tts/` | 每 beat 文案 `beatN.txt`、TTS 配置 `cfg-beatN.json`、原始配音 `output/beatN.wav` |
| `meme-guide-video/tools/make_audio.py` | 程序化生成 `bgm.wav` / `whoosh.wav` / `pop.wav`（numpy，确定性） |
| `meme-guide-video/assets/{audio,fonts,vendor}` | 成品音频 `voice-N.wav`、OFL 中文字体、本地 `gsap.min.js` |
| `prototypes/` | 原型对比图 `compare-all.jpg`、`A/B/C*.png`、验收抽帧 `final/` |
| `tts/synthesize.py` | 百炼 `qwen-audio-3.1-tts-plus` 合成脚本（API Key 只读环境变量） |
| `_ffbin/` | 本地 `ffmpeg-static` / `ffprobe-static` 二进制（被 gitignore） |
| `_hfhome/` `_hfcache/` `_tmp/` | 沙盒化 HyperFrames 的配置、缓存（含 Chrome）、临时目录（被 gitignore） |
| `node_modules/hyperframes` | 仓库本地固定版本 CLI `0.9.107` |
| `.trae/skills/hf-short-video-pipeline/scripts/hf.ps1` | 本 skill 附带 CLI 包装：固定本地 0.9.107 + 沙盒环境变量 |

## 统一入口：只用 `scripts/hf.ps1`

所有 hyperframes 命令都经本 skill 的包装脚本执行，**不要**直接 `npx hyperframes`（会拉取新版本、把状态写到用户目录，破坏可复现性）。脚本自动定位仓库根，设置 `HYPERFRAMES_CONFIG_DIR=_hfhome`、`HYPERFRAMES_CACHE_DIR=_hfcache`、`TEMP/TMP=_tmp`、FFmpeg/FFprobe 指向 `_ffbin`：

```powershell
# 在仓库根 d:\d\智能体开发1\智能体开发1 下执行
powershell -NoProfile -ExecutionPolicy Bypass -File .trae\skills\hf-short-video-pipeline\scripts\hf.ps1 doctor
```

`doctor` 必须看到 `FFmpeg`、`FFprobe`、`Chrome`（cache: `_hfcache\chrome\...\win64-158.0.8127.88`）、`CLI binary`（project-local `0.9.107`）为 ✓；whisper / Kokoro / MusicGen / Docker 显示 ✗ 属正常（可选）。环境细节与排错见 [references/environment.md](references/environment.md)。

## 流程

### 1. 选题与分句（固定 6 个 beat）

- 结构模板：Hook 提问 → 表层含义 → 反转/真实含义 → 用法公式 → 适用人群 → 收尾互动。
- 每个 beat 1–2 句口语，控制在 3–7 秒；写成 `meme-guide-video/tts/beatN.txt`（UTF-8 纯文本，不带引号或 SSML）。
- 示例（out.mp4 实际文案）见 [references/audio-pipeline.md](references/audio-pipeline.md)。

### 2. 配音（百炼 TTS）

每个 beat 一个 `meme-guide-video/tts/cfg-beatN.json`（模板与语气写法见 [references/audio-pipeline.md](references/audio-pipeline.md)）。API Key 只从环境变量读取，**不要**写入任何文件、不要打印到输出：

```powershell
# 从仓库根 .env 载入到当前进程（不回显值）
Get-Content .env -Encoding UTF8 | ForEach-Object { if ($_ -match '^([A-Z0-9_]+)=(.*)$') { Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2] } }

python tts/synthesize.py --config meme-guide-video/tts/cfg-beat1.json --output meme-guide-video/tts/output/beat1.wav
```

- `cfg` 里的 `text_file` 相对于仓库根的 `tts/` 目录解析，统一写成 `../meme-guide-video/tts/beatN.txt`；现存 cfg 里的 `E:\...` 绝对路径是目录迁移前遗留，复用时先按当前仓库改写。
- 每段合成后用 `wave` 读取真实时长，再复制到成品音频：`Copy-Item meme-guide-video\tts\output\beatN.wav meme-guide-video\assets\audio\voice-N.wav -Force`。
- 排时间轴前必须先量出全部 `voice-N.wav` 的时长（命令见 audio-pipeline 参考）。

### 3. BGM 与音效（程序化生成，占位配乐）

```powershell
python -m pip install numpy   # 仅首次，当前机器全局 Python 尚未安装 numpy
python meme-guide-video/tools/make_audio.py
```

- 输出 `meme-guide-video/assets/audio/bgm.wav`（39.0s 立体声）、`whoosh.wav`（切场，峰值在 62%）、`pop.wav`（UI 强调）。
- 脚本用固定随机种子 `20261224`，结果可复现；新片长不同时改 `BAR` / `DUR` / `prog` / `sections`，并同步 `index.html` 的总时长与 beat 表。

### 4. 三套风格原型对比（不要跳过）

1. 在 `meme-guide-video/compositions/` 写三套原型 `proto-<风格>.html`（贴纸黄底 / 黑板课堂 / 手机信息流），每套只做 3 个 2s beat：hook / meaning / usage，根时间线注册 `window.__timelines["proto-<风格>"]`。
2. 临时把 A/B/C 三套按 0–6s / 6–12s / 12–18s 串联（`data-composition-src`），一次抽帧 9 张（1.5,3.5,…,17.5s，`--no-end`），重命名为 `prototypes/A1-hook.png` 等并拼成 `prototypes/compare-all.jpg`。
3. 把 `compare-all.jpg` 交给用户选型后再写正式 `index.html`；out.mp4 最终选的是 **C 手机信息流风格**（浅灰底 `#f1f2f5` + 抖音式粉红 `#fe2c55` + 手机状态栏外壳）。具体命令见 [references/composition.md](references/composition.md)。

### 5. 正式合成 `meme-guide-video/index.html`

- 画布：`<html lang="zh-CN" data-resolution="portrait">`，`<meta name="viewport" content="width=1080, height=1920">`，根节点 `#root` 带 `data-composition-id="main" data-start="0" data-duration="39" data-width="1080" data-height="1920"`。
- 6 个全屏场景 `#f-b1..#f-b6`（`class="clip f-beat"`，各自 `data-start` / `data-duration`）；所有音频用 `<audio class="clip">` 并带 `data-start` / `data-duration` / `data-track-index` / `data-volume`。
- 轨道约定：`data-track-index` 1=场景画面，3=配音，4=BGM，5=音效。
- 动画：本地 `assets/vendor/gsap.min.js`；`const tl = gsap.timeline({ paused: true });`，所有 `fromTo/to` 用绝对时间（第 4 个参数）排布，结尾 `window.__timelines["main"] = tl;`；根时间线必须 paused，不要嵌套手动 paused 的子时间线。
- 同步规则：配音在 beat 开始后 0.6–0.8s 起播；whoosh 放在切场前约 0.4s；pop 对齐 UI 元素入场/强调瞬间；BGM 覆盖全片、音量 0.55。
- 资源全部本地化（字体 `assets/fonts` + OFL 许可证、gsap、音频）；禁止 `Date.now()`、`Math.random()`、网络请求。
- out.mp4 验证过的完整时间轴表（beat / 配音 / whoosh / pop / 轨道）见 [references/composition.md](references/composition.md)。

### 6. 校验与抽帧（每次改完 `.html` 必做）

```powershell
Set-Location meme-guide-video
powershell -NoProfile -ExecutionPolicy Bypass -File ..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1 check
powershell -NoProfile -ExecutionPolicy Bypass -File ..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1 snapshot --at 2,4.2,7.8,9.4,13,15.1,18.6,21.6,26.4,28.7,33.6,37.6 --no-end -o prototypes\final
```

- `check` 必须 0 error（warning 逐条确认）；`snapshot` 生成的 PNG 要逐张打开看：文字溢出/遮挡、元素重叠、对齐、对比度、音画对位。通过 `check` 不等于好看。

### 7. 渲染 out.mp4 并验收

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1 render --output out.mp4
```

验收标准（用仓库内 ffprobe 检查）：

```powershell
& ..\_ffbin\node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe -v error -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,channels:format=duration,size -of json out.mp4
```

期望：视频 `h264` 1080×1920 30fps + 音频 `aac` 双声道；时长与 `data-duration` 一致（out.mp4 为 39.000s）；体积约 3.7MB；`.hyperframes\render-outputs.json` 记录 `out.mp4`。

- 渲染中断（`capture_error`、GPU 探测失败等）**重试一次**即可；`_hfhome\config.json` 的 `recentRenders` 可查成败记录，最终成功那次就是重试后完成的。两次仍失败再看 [references/environment.md](references/environment.md) 排错。

### 8. 提交

按 `docs/commit-checklist.md` 执行：只提交源码与文本（`index.html`、`compositions/`、`tts/*.txt|*.json`、`tools/`、`tts/synthesize.py` 等），**不提交** `.env`、`node_modules/`、`_ffbin/`、`_hfhome/`、`_hfcache/`、`_tmp/`、`*.mp4` 等缓存/产物/密钥；提交前看 `git status --short` 与 `git diff --cached`。提交信息格式 `feat: 新增「<梗名>」梗指南竖屏视频与 TTS 工具链`。

## 硬规则

- 只用 `scripts/hf.ps1` 调 hyperframes；不要混用全局新版 CLI 渲染旧工程（版本契约与 Chrome 版本不同）。
- 改文案 → 重跑对应 beat 的 TTS → 重新量时长 → 更新 `index.html` 的 `data-start` / `data-duration` 与时间轴 → `check` → `snapshot` → `render`，顺序不能省。
- `DASHSCOPE_API_KEY` 只存在于环境变量与本地 `.env`（已被 gitignore），任何时候都不要回显或写入文件。
- PowerShell 5 不支持 `&&`，用 `;` 或分行。
- 交付前必须核对渲染结果（ffprobe + 抽帧），不能只说“渲染成功”。

## 参考文件

- [references/environment.md](references/environment.md)：沙盒环境变量、依赖安装、命令速查、常见故障。
- [references/audio-pipeline.md](references/audio-pipeline.md)：TTS 配置模板、语气指令、时长测量、BGM/SFX 生成与混音电平、示例文案与时间表。
- [references/composition.md](references/composition.md)：合成页面骨架、out.mp4 完整时间轴表、原型对比与抽帧流程、验收命令。
