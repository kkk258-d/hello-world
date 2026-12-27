# 合成、原型对比与抽帧验收

## 1. `index.html` 骨架（out.mp4 已验证）

```html
<!doctype html>
<html lang="zh-CN" data-resolution="portrait">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>你不能骂我啊 · 梗指南</title>
    <script src="assets/vendor/gsap.min.js"></script>
    <style>
      @font-face { font-family: "NotoSC"; src: url("assets/fonts/NotoSansSC-Variable.ttf") format("truetype"); font-weight: 100 900; }
      html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: #f1f2f5; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #f1f2f5; font-family: "NotoSC", sans-serif; color: #161823; }
      .f-beat { position: absolute; inset: 0; overflow: hidden; background: #f1f2f5; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="39" data-width="1080" data-height="1920">
      <audio id="a-bgm" class="clip" src="assets/audio/bgm.wav" data-start="0" data-duration="39" data-track-index="4" data-volume="0.55"></audio>
      <audio id="v-1" class="clip" src="assets/audio/voice-1.wav" data-start="0.8" data-duration="3.65" data-track-index="3" data-volume="1"></audio>
      <!-- ... 其余 voice / whoosh / pop ... -->
      <div id="f-b1" class="clip f-beat" data-start="0" data-duration="5.2" data-track-index="1">...</div>
      <!-- ... f-b2 .. f-b6 ... -->
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      tl.fromTo("#f5-chip1", { y: 44, opacity: 0, scale: 0.8 }, { y: 0, opacity: 1, scale: 1, duration: 0.28, ease: "back.out(1.9)" }, 24.75);
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
```

- 所有动画用**绝对秒数**作为 `fromTo/to` 的第 4 个参数，便于和音频时间表逐项对齐；不要用相对链式累加。
- 根时间线必须 `paused: true`；不要把手动 paused 的子时间线挂进去。
- `data-track-index` 只是 Studio 展示轨道：1=场景画面、3=配音、4=BGM、5=音效。
- 画面元素类 `.clip` 给全屏盒模型；`data-start` 决定显隐，不是 class。
- 本地字体（`assets/fonts/`）：`NotoSansSC-Variable.ttf`（正文字体，100–900 可变字重）、`ZCOOLQingKeHuangYou-Regular.ttf`（站酷庆科黄油体，标题）、`ZCOOLKuaiLe-Regular.ttf`、`MaShanZheng-Regular.ttf`（马善政毛笔，手写感），随附 `OFL-*.txt` 许可证。
- 禁止 `Date.now()`、`Math.random()`、网络请求；所有素材放 `assets/`。

## 2. out.mp4 完整时间轴（可直接作为模板）

**画面 Beat（`class="clip f-beat"`，`data-track-index="1"`）**

| 场景 id | 内容 | data-start | data-duration |
| --- | --- | --- | --- |
| `f-b1` | Hook 提问 | 0 | 5.2 |
| `f-b2` | 表层含义 | 5.2 | 5.2 |
| `f-b3` | 反转 / 真实含义 | 10.4 | 5.2 |
| `f-b4` | 用法公式 | 15.6 | 7.8 |
| `f-b5` | 适用人群 | 23.4 | 7.8 |
| `f-b6` | 收尾互动 | 31.2 | 7.8 |

**配音（track 3，volume 1）**：`0.8/3.65`、`5.8/3.80`、`10.9/4.64`、`16.2/6.45`、`24.0/5.55`、`31.8/4.05`（`data-start/data-duration`）。

**BGM（track 4，volume 0.55）**：`a-bgm`，`0 / 39`。

**切场 whoosh（track 5，0.62s，volume 0.55–0.6）**：`0`、`4.82`、`10.02`、`15.22`、`23.02`、`30.82`（均在切点前 0.38–0.4s 起播）。

**强调 pop（track 5，0.13s，volume 0.55–0.65）**：`1.30`、`2.62`、`5.95`、`7.18`、`14.55`、`20.80`、`24.75`、`25.92`、`27.15`、`28.00`（0.65，chip 强调）、`36.00`（0.6，关注 CTA）。pop 时刻与对应元素入场动画同一时刻。

## 3. 风格原型对比（A/B/C 选型）

1. 在 `meme-guide-video/compositions/` 写三套风格的原型片段 `proto-<风格>.html`（每套 3 个 2s beat：hook / meaning / usage，根时间线 `window.__timelines["proto-<风格>"]`）。out.mp4 实测过的三套方向：
   - **A 贴纸表情包**：明黄底 `#ffe24a` + 粉色爆炸贴纸 + 白底黑描边字 + 企鹅表情包；
   - **B 黑板课堂**：墨绿黑板 + 白色粉笔手写字体 + 圆环要点；
   - **C 手机信息流**：浅灰底 `#f1f2f5` + 手机状态栏外壳 + 白色卡片 + 粉红强调 `#fe2c55`（最终选用）。
2. 用一个临时主合成把 A/B/C 按 0–6s / 6–12s / 12–18s 串联（`data-composition-src` 引用三个原型页），一次抽帧：

   ```powershell
   # cwd = meme-guide-video
   powershell -NoProfile -ExecutionPolicy Bypass -File ..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1 snapshot --at 1.5,3.5,5.5,7.5,9.5,11.5,13.5,15.5,17.5 --no-end -o prototypes\_pick
   ```

   得到 9 张 `frame-NN-at-<t>s.png`，按 A1-hook / A2-meaning / A3-usage / B… / C… 重命名到 `prototypes/`，再拼成 `prototypes/compare-all.jpg` 给用户选型（out.mp4 对应的 A/B/C 三行对比图即 `prototypes/compare-all.jpg`）。
3. 选型确定后再写正式 `index.html`；原型文件不删，留在 `compositions/` 与 `prototypes/` 便于回溯。注意：原型是 `<template>` 片段，用 `data-composition-src` 引用，不要破坏其根时间线注册。

## 4. 检查与抽帧

```powershell
# cwd = meme-guide-video
$HF = '..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File $HF check
powershell -NoProfile -ExecutionPolicy Bypass -File $HF snapshot --at 2,4.2,7.8,9.4,13,15.1,18.6,21.6,26.4,28.7,33.6,37.6 --no-end -o prototypes\final
```

- `check` 覆盖 lint + runtime + layout + motion + contrast，必须 0 error。
- `snapshot` 的 `--at` 时刻即 out.mp4 最终验收抽帧点（`prototypes/final/frame-XX-at-*.png`），逐张看：文字是否溢出/被遮挡、卡片是否重叠、对齐与对比度、强调色是否突出、结尾 CTA 是否完整停留。
- 其它常用参数：`--composition <id>` 只拍子合成、`--range START,END --frames N` 均匀采样、`--no-end` 不加尾帧、`-o` 指定输出目录、`--keep` 不清空旧图。抽帧文件默认写到 `-o` 目录（不传则在 `.hyperframes\artifacts\snapshots\<uuid>\`）。

## 5. 渲染与成片验收

```powershell
# cwd = meme-guide-video
powershell -NoProfile -ExecutionPolicy Bypass -File ..\.trae\skills\hf-short-video-pipeline\scripts\hf.ps1 render --output out.mp4
& ..\_ffbin\node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe -v error -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,channels:format=duration,size -of json out.mp4
```

out.mp4 实测结果（作为验收基线）：

- 视频：`h264`，1080×1920，30/1 fps；
- 音频：`aac`，48000 Hz，2 声道；
- 容器：duration 39.000000s，size 3732117 字节（约 3.7MB），bit_rate ≈ 765 kbps；
- `.hyperframes\render-outputs.json` 内容：`{"version":1,"paths":["out.mp4"]}`。

渲染过程日志要点：`Compiling composition` → `Extracting video frames` → `Processing audio tracks` → `Starting frame capture`（并行 workers）→ `Encoding video` → `Assembling final video` → `Render complete`。若中途 `capture_error` 或 GPU 测量失败，重试一次（会回退串行捕获），详见 environment.md。
