# 本地 TTS 配置

使用阿里云百炼 `qwen-audio-3.1-tts-plus` 朗读《红楼梦·葬花吟》节选。

## 当前配置

- 模型：`qwen-audio-3.1-tts-plus`
- 音色：`longanlingxin_v3.1`（旗舰级温暖女声，支持 SSML 与指令控制）
- 语言：中文普通话
- 文本：[source.ssml](source.ssml)
- 格式：WAV，24 kHz
- 输出：`tts/output/hongloumeng-zanghua.wav`

`instruction` 控制整体语气：温柔克制、清雅怅惘、语速舒缓；SSML 控制句内和句间的停顿。语音合成使用非流式 HTTP 接口。

## 使用方式

API Key 只从当前进程的环境变量读取，不写入文件：

```powershell
$env:DASHSCOPE_API_KEY = "你的 API Key"
python tts/synthesize.py
```

如果使用业务空间专属域名，可以额外设置业务空间 ID：

```powershell
$env:DASHSCOPE_WORKSPACE = "你的 Workspace ID"
```

也可以直接指定完整接口地址：

```powershell
$env:DASHSCOPE_TTS_ENDPOINT = "https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer"
```

查看将发送的请求配置而不实际调用：

```powershell
python tts/synthesize.py --dry-run
```

生成的音频位于 `tts/output/`，该目录已被 `.gitignore` 排除。请勿把 API Key 写入配置文件、文本文件或提交到 Git。
