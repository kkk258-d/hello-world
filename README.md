# 智能体开发仓库

本仓库整合了竖屏短视频制作技能、示例工程以及两个可运行智能体应用。

## 目录说明

| 目录 | 说明 |
| --- | --- |
| `.trae/skills/hf-short-video-pipeline/` | 竖屏梗指南短视频流水线技能：脚本 → 原型 → 确认分镜 → TTS/BGM → 合成 → 确认生成视频 → 渲染 → 验收 |
| `meme-guide-video/` | 技能配套示例工程与素材（合成页面、三套风格原型、字体、音频、`out.mp4`） |
| `tts/` | 百炼 TTS 合成脚本，说明见 [tts/README.md](tts/README.md) |
| `video-agent/` | 视频智能体：Fastify 后端 + Vue 前端，提供固定工作流 `/api/workflows`、两个人工确认停点、产物与成片访问 |
| `pi-demo/` | Pi 智能体 Demo：通过对话调用同一套 video-agent 工作流，保留 durable 持久化、完整日志、页面恢复和审批闸门 |

## 快速开始

### video-agent

```powershell
cd video-agent
npm install
Copy-Item .env.example .env   # 填入本地百炼配置，不要提交 .env
npm run start:server          # http://127.0.0.1:3000
npm run dev:web               # http://127.0.0.1:5173
```

### pi-demo

先启动 video-agent 后端，再运行：

```powershell
cd pi-demo
npm install
npm start                     # http://127.0.0.1:3100
npm test                      # 端到端测试（mock 上游）
```

可选环境变量：`PI_DEMO_PORT`（默认 `3100`）、`VIDEO_AGENT_BASE_URL`（默认 `http://127.0.0.1:3000`）、`PI_DEMO_DATA_DIR`。

## 工作流与约定

- 固定 8 步工作流：`script → prototypes → storyboard_gate → voice → composition → video_gate → render → verify`。
- 两个确认停点：**确认分镜**（选择风格 A/B/C）和**确认生成视频**，不自动调用计费视频生成接口。
- 文本与 TTS 使用百炼 API；正式渲染使用本地 HyperFrames / FFmpeg。
- 不提交 `.env`、密钥、`node_modules/`、`data/`、日志、渲染缓存与大体积临时产物；各子项目 `.gitignore` 已配置。
