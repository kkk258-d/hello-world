import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { config, maxUploadBytes } from './config';
import { checkDb, db } from './db';
import { ApiError } from './errors';
import { registerRealtime } from './realtime';
import { registerAssetRoutes } from './routes/assets';
import { registerChatRoutes } from './routes/chat';
import { registerCompositionRoutes } from './routes/compositions';
import { registerTestRoutes } from './routes/test';
import { registerVideoRoutes } from './routes/video';
import { registerWorkflowRoutes } from './routes/workflows';
import { recoverInterruptedCompositions } from './services/composition';
import { getFfmpegAvailability } from './services/ffmpeg';
import { startVideoWorker, stopVideoWorker } from './services/videoTasks';

const app = Fastify({
  logger: { level: config.nodeEnv === 'development' ? 'info' : 'warn' },
  bodyLimit: maxUploadBytes,
});

await app.register(websocket);

// 素材上传使用原始二进制请求体（前端 XHR 直传，便于展示上传进度）
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
  done(null, body);
});

app.setErrorHandler((error, request, reply) => {
  if (error instanceof ApiError) {
    reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    return;
  }

  const fastifyError = error as { code?: string; statusCode?: number; message?: string };
  if (fastifyError.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    const limitMB = Math.round((maxUploadBytes / (1024 * 1024)) * 10) / 10;
    reply
      .code(413)
      .send({ error: { code: 'FILE_TOO_LARGE', message: `文件过大，单个文件不能超过 ${limitMB}MB` } });
    return;
  }

  const statusCode = fastifyError.statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    reply.code(statusCode).send({
      error: { code: fastifyError.code ?? 'BAD_REQUEST', message: fastifyError.message ?? '请求无效' },
    });
    return;
  }

  request.log.error({ err: error }, 'unhandled error');
  reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } });
});

app.get('/', async () => ({
  name: 'video-agent-server',
  status: 'ok',
  endpoints: [
    '/api/health',
    '/api/test/ping',
    '/api/assets',
    '/api/chat/messages',
    '/api/storyboards',
    '/api/video-tasks',
    '/api/compositions',
    '/api/workflows',
    '/api/events',
    '/ws',
  ],
}));

registerTestRoutes(app);
registerAssetRoutes(app);
registerChatRoutes(app);
registerVideoRoutes(app);
registerCompositionRoutes(app);
registerWorkflowRoutes(app);
registerRealtime(app);

const dbStatus = checkDb();
const recoveredCompositions = recoverInterruptedCompositions();
const ffmpegAvailability = await getFfmpegAvailability();
app.log.info(
  {
    database: dbStatus.path,
    connected: dbStatus.connected,
    bailianKeyConfigured: config.bailianKeyConfigured,
    bailianTextConfigured: Boolean(config.bailian.apiKey && config.bailian.textModel),
    bailianVideoConfigured: Boolean(config.bailian.apiKey && config.bailian.videoModel),
    videoApiBaseUrl: config.bailian.videoApiBaseUrl,
    uploadDir: config.uploads.dir,
    ffmpegAvailable: ffmpegAvailability.available,
    ffmpegVersion: ffmpegAvailability.version,
    recoveredInterruptedCompositions: recoveredCompositions,
  },
  'SQLite ready',
);

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info(`API listening on http://${config.host}:${config.port}`);
  const worker = startVideoWorker();
  app.log.info(
    { pollIntervalMs: config.video.pollIntervalMs, recoveredSubmittingTasks: worker.recovered },
    'video polling worker started',
  );
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  stopVideoWorker();
  try {
    await app.close();
    db.close();
    process.exit(0);
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
