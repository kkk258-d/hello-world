import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export const projectRoot = path.resolve(currentDir, '../../..');

const envPath = path.join(projectRoot, '.env');
if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

function readPort(): number {
  const raw = process.env.PORT ?? '3000';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT in .env: ${raw}`);
  }
  return parsed;
}

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const mb = 1024 * 1024;
const uploads = {
  dir: path.join(projectRoot, 'data', 'uploads'),
  maxAssets: readPositiveInt('UPLOAD_MAX_ASSETS', 30),
  maxBatchFiles: readPositiveInt('UPLOAD_MAX_BATCH_FILES', 10),
  kinds: {
    image: {
      label: '图片',
      extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'],
      maxBytes: readPositiveInt('UPLOAD_IMAGE_MAX_MB', 10) * mb,
    },
    video: {
      label: '视频',
      extensions: ['mp4', 'mov', 'webm'],
      maxBytes: readPositiveInt('UPLOAD_VIDEO_MAX_MB', 100) * mb,
    },
    audio: {
      label: '音乐',
      extensions: ['mp3', 'wav', 'm4a', 'ogg'],
      maxBytes: readPositiveInt('UPLOAD_AUDIO_MAX_MB', 20) * mb,
    },
  },
} as const;

export const maxUploadBytes = Math.max(...Object.values(uploads.kinds).map((kind) => kind.maxBytes));

const bailianApiKey = (process.env.BAILIAN_API_KEY ?? '').trim();
const bailianWorkspaceId = (process.env.BAILIAN_WORKSPACE_ID ?? '').trim();
const bailianRegion = (process.env.BAILIAN_REGION ?? 'cn-beijing').trim();
// 视频生成走百炼原生异步接口：优先使用业务空间专属域名，未配置空间 ID 时使用通用域名
const defaultVideoApiBaseUrl = bailianWorkspaceId
  ? `https://${bailianWorkspaceId}.${bailianRegion}.maas.aliyuncs.com`
  : 'https://dashscope.aliyuncs.com';
const videoApiBaseUrl = ((process.env.BAILIAN_VIDEO_BASE_URL ?? '').trim() || defaultVideoApiBaseUrl).replace(/\/+$/, '');
const ttsEndpoint =
  (process.env.BAILIAN_TTS_ENDPOINT ?? '').trim() ||
  `${
    bailianWorkspaceId
      ? `https://${bailianWorkspaceId}.${bailianRegion}.maas.aliyuncs.com`
      : bailianRegion === 'ap-southeast-1'
        ? 'https://dashscope-intl.aliyuncs.com'
        : 'https://dashscope.aliyuncs.com'
  }/api/v1/services/audio/tts/SpeechSynthesizer`;
const configuredSkillRepoDir = (process.env.SKILL_REPO_DIR ?? '').trim();
const siblingSkillRepoDir = path.resolve(projectRoot, '../智能体开发1');
// 开发工作区里技能仓库是同级目录；Git 仓库布局里技能仓库就是仓库根目录
const skillRepoDir = configuredSkillRepoDir
  ? path.resolve(projectRoot, configuredSkillRepoDir)
  : existsSync(path.join(siblingSkillRepoDir, 'meme-guide-video'))
    ? siblingSkillRepoDir
    : path.resolve(projectRoot, '..');
const skillVideoRepo = path.join(skillRepoDir, 'meme-guide-video');
const skillFfmpeg = path.join(skillRepoDir, '_ffbin', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
const skillFfprobe = path.join(skillRepoDir, '_ffbin', 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  host: process.env.HOST ?? '127.0.0.1',
  port: readPort(),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://127.0.0.1:5173',
  databasePath: path.resolve(projectRoot, process.env.DATABASE_PATH ?? './data/app.db'),
  uploads,
  bailian: {
    apiKey: bailianApiKey,
    workspaceId: bailianWorkspaceId,
    region: bailianRegion,
    baseUrl: (process.env.BAILIAN_BASE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, ''),
    videoApiBaseUrl,
    textModel: (process.env.BAILIAN_TEXT_MODEL ?? '').trim(),
    videoModel: (process.env.BAILIAN_VIDEO_MODEL ?? '').trim(),
  },
  video: {
    pollIntervalMs: readPositiveInt('VIDEO_POLL_INTERVAL_MS', 15_000),
    requestTimeoutMs: readPositiveInt('VIDEO_REQUEST_TIMEOUT_MS', 20_000),
    queueTimeoutMs: readPositiveInt('VIDEO_QUEUE_TIMEOUT_MS', 10 * 60 * 1000),
    pollTimeoutMs: readPositiveInt('VIDEO_POLL_TIMEOUT_MS', 25 * 60 * 1000),
    maxConsecutivePollErrors: readPositiveInt('VIDEO_POLL_MAX_ERRORS', 5),
    storyboardTextTimeoutMs: readPositiveInt('STORYBOARD_TEXT_TIMEOUT_MS', 90_000),
    maxShots: 6,
  },
  ffmpeg: {
    path: (process.env.FFMPEG_PATH ?? '').trim() || 'ffmpeg',
    ffprobePath: (process.env.FFPROBE_PATH ?? '').trim() || 'ffprobe',
    subtitleFont: (process.env.SUBTITLE_FONT ?? '').trim() || 'Microsoft YaHei',
    timeoutMs: readPositiveInt('COMPOSITION_TIMEOUT_MS', 10 * 60 * 1000),
    downloadTimeoutMs: readPositiveInt('COMPOSITION_DOWNLOAD_TIMEOUT_MS', 120_000),
    compositionsDir: path.join(projectRoot, 'data', 'compositions'),
    dataDir: path.join(projectRoot, 'data'),
  },
  workflow: {
    rootDir: path.resolve(projectRoot, (process.env.WORKFLOW_DATA_DIR ?? '').trim() || './data/workflows'),
    skillRepoDir,
    hfScriptPath: path.join(skillRepoDir, '.trae', 'skills', 'hf-short-video-pipeline', 'scripts', 'hf.ps1'),
    assetSourceDir: path.join(skillVideoRepo, 'assets'),
    ffmpegPath: existsSync(skillFfmpeg) ? skillFfmpeg : configFfmpegPath(),
    ffprobePath: existsSync(skillFfprobe) ? skillFfprobe : configFfprobePath(),
    ttsEndpoint,
    ttsModel: (process.env.BAILIAN_TTS_MODEL ?? '').trim() || 'qwen-audio-3.1-tts-plus',
    ttsVoice: (process.env.BAILIAN_TTS_VOICE ?? '').trim() || 'longanhuan_v3.1',
    scriptTimeoutMs: readPositiveInt('WORKFLOW_SCRIPT_TIMEOUT_MS', 90_000),
    ttsTimeoutMs: readPositiveInt('WORKFLOW_TTS_TIMEOUT_MS', 90_000),
    hfTimeoutMs: readPositiveInt('WORKFLOW_HF_TIMEOUT_MS', 10 * 60 * 1000),
    renderTimeoutMs: readPositiveInt('WORKFLOW_RENDER_TIMEOUT_MS', 12 * 60 * 1000),
  },
  bailianKeyConfigured: Boolean(bailianApiKey),
};

function configFfmpegPath(): string {
  return (process.env.FFMPEG_PATH ?? '').trim() || 'ffmpeg';
}

function configFfprobePath(): string {
  return (process.env.FFPROBE_PATH ?? '').trim() || 'ffprobe';
}

export type UploadKind = keyof typeof config.uploads.kinds;
