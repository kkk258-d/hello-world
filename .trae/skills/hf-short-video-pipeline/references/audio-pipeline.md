# 音频流水线：TTS 配音 + 程序化 BGM / 音效

## 1. 示例文案与时间表（out.mp4 实测）

| Beat | 文案（`tts/beatN.txt`） | Beat 区间 | 配音起播 | 配音 `data-duration` | 实测 wav |
| --- | --- | --- | --- | --- | --- |
| 1 Hook | 最近刷屏的「你不能骂我啊」，到底是什么梗？ | 0.0–5.2 | 0.8 | 3.65 | 3.60s |
| 2 表层 | 表面上，这是一句委屈巴巴的撒娇。 | 5.2–10.4 | 5.8 | 3.80 | 3.76s |
| 3 反转 | 但实际上，它是一句包装成撒娇的反讽。 | 10.4–15.6 | 10.9 | 4.64 | 4.60s |
| 4 用法 | 用法也很简单：你不能骂某某呀，某某被骂之后，小脑袋会晕乎乎的。 | 15.6–23.4 | 16.2 | 6.45 | 6.40s |
| 5 人群 | 说不得的选手，破防的同事，甚至是你自己，全都适用。 | 23.4–31.2 | 24.0 | 5.55 | 5.50s |
| 6 收尾 | 学会了吗？下次谁破防，就把这句甩给他。 | 31.2–39.0 | 31.8 | 4.05 | 4.00s |

规律：每个 beat 5.2–7.8s；配音在 beat 开始后 0.6–0.8s 起播；`data-duration` 取实测时长向上留 ~0.05s 余量。

## 2. TTS（百炼 `qwen-audio-3.1-tts-plus`）

每个 beat 一个配置 `meme-guide-video/tts/cfg-beatN.json`，模板：

```json
{
  "model": "qwen-audio-3.1-tts-plus",
  "language_hints": ["zh"],
  "sample_rate": 24000,
  "region": "cn-beijing",
  "format": "wav",
  "output_file": "beat1.wav",
  "voice": "longanhuan_v3.1",
  "text_file": "../meme-guide-video/tts/beat1.txt",
  "instruction": "年轻女生，刷到热梗时兴奋地跟朋友吐槽，语速偏快，俏皮得意，带点调侃和撒娇的味道。",
  "endpoint": ""
}
```

要点：

- `text_file` 由 `tts/synthesize.py` 以其所在目录（仓库根 `tts/`）为基准解析，所以写 `../meme-guide-video/tts/beatN.txt`；不要写死盘符绝对路径。
- `instruction` 描述角色与语气（示例：`年轻女生……兴奋吐槽……俏皮得意`），脚本按“汉字计 2、其余计 1”估算，**不得超过 100 单位**，超了会直接报错。
- 音色示例 `longanhuan_v3.1`（年轻女声，带 `_v3.1` 后缀以启用指令控制）；其他音色（如 `longanlingxin_v3.1`）同理。
- `output_file` 仅作默认输出名；实际用 `--output` 指定到工程内 `tts/output/`。

执行（cwd = 仓库根）：

```powershell
# 仅把 .env 里的 key 载入当前进程，不回显、不落盘
Get-Content .env -Encoding UTF8 | ForEach-Object { if ($_ -match '^([A-Z0-9_]+)=(.*)$') { Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2] } }
# 预期环境变量：DASHSCOPE_API_KEY（业务空间端点可用 DASHSCOPE_WORKSPACE / DASHSCOPE_TTS_ENDPOINT 覆盖）

python tts/synthesize.py --config meme-guide-video/tts/cfg-beat1.json --output meme-guide-video/tts/output/beat1.wav
```

脚本成功时会打印 `Audio saved` / `Duration` / `Model` / `Voice`。`--dry-run` 只打印请求配置，可用于先核对 `text_file` 路径与 `instruction` 长度。

量时长并复制成成品音频：

```powershell
python -c "import wave,glob; [print(p, round(wave.open(p).getnframes()/wave.open(p).getframerate(),2)) for p in sorted(glob.glob('meme-guide-video/tts/output/beat*.wav'))]"
Copy-Item meme-guide-video\tts\output\beat1.wav meme-guide-video\assets\audio\voice-1.wav -Force
```

## 3. BGM 与音效（`meme-guide-video/tools/make_audio.py`）

- 纯 numpy 合成，随机种子固定 `20261224`，可重复生成；参数在文件顶部：`SR=44100`、`BAR=2.6`（44 拍/小节=4 拍，`BEAT=BAR/4`）、`DUR=BAR*15=39.0s`。
- 小节编排（`prog` 和弦进行 `F C Dm Bb ...` + `sections`）：`intro`(0–1) → `groove`(2–3) → `break`(4–5, 铺底 pad + rim，第 6 小节前有 riser) → `hook`(6–8, 主旋律 lead) → `hook2`(9–11) → `outro`(12–13) → `end`(14, 收束)。总线 `tanh` 软削波、开头 0.12s 淡入、结尾 1.4s 淡出、峰值归一到 0.34。
- 输出到 `meme-guide-video/assets/audio/`：
  - `bgm.wav`：15 小节整段（39.0s，立体声）；
  - `whoosh.wav`：0.62s 切场音，能量峰值在约 62% 处（因此放在切场前 ~0.4s 开始播，峰值正好落在切点前）；
  - `pop.wav`：0.13s 短促气泡音，用于 UI 元素弹入/强调。
- 改片长时同步改 `BAR` / `DUR` / `prog` 长度 / `sections`，并同步 `index.html` 的 `data-duration` 和 beat 时间表。
- 重新生成：`python meme-guide-video/tools/make_audio.py`（依赖 numpy，见 environment.md）。

## 4. 混音电平与摆放（已在 out.mp4 验证）

| 音轨 | `data-track-index` | `data-volume` | 摆放规则 |
| --- | --- | --- | --- |
| 配音 `voice-N.wav` | 3 | 1 | 每 beat 一句，beat 开始后 0.6–0.8s 起播 |
| BGM `bgm.wav` | 4 | 0.55 | `data-start=0`，覆盖全片 |
| 切场 `whoosh.wav` | 5 | 0.55–0.6 | 每个 beat 切点前 0.4s 起播（0 / 4.82 / 10.02 / 15.22 / 23.02 / 30.82） |
| 强调 `pop.wav` | 5 | 0.55–0.65 | 对齐 UI 元素入场或关键强调时刻（见 composition.md 表） |

原则：配音永远最清晰（音量 1）；BGM 固定在 0.55 不压过口播；whoosh 只出现在切场，pop 只点缀重点动作，不要每个动画都加。
