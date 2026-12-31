import { spawn } from 'node:child_process';
import { config } from '../config';

export interface FfmpegAvailability {
  available: boolean;
  version: string | null;
  ffprobeAvailable: boolean;
  ffprobeVersion: string | null;
}

export interface MediaProbe {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
}

function runVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolve(value);
    };
    let output = '';
    let child;
    try {
      child = spawn(bin, ['-version'], { windowsHide: true });
    } catch {
      done(null);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      done(null);
    }, 5000);
    child.on('error', () => done(null));
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('close', (code) => {
      const firstLine = output.split(/\r?\n/)[0]?.trim() ?? '';
      done(code === 0 && firstLine ? firstLine : null);
    });
  });
}

let availabilityPromise: Promise<FfmpegAvailability> | null = null;

export async function getFfmpegAvailability(force = false): Promise<FfmpegAvailability> {
  if (!availabilityPromise || force) {
    availabilityPromise = (async () => {
      const [ffmpegVersion, ffprobeVersion] = await Promise.all([
        runVersion(config.ffmpeg.path),
        runVersion(config.ffmpeg.ffprobePath),
      ]);
      return {
        available: Boolean(ffmpegVersion),
        version: ffmpegVersion,
        ffprobeAvailable: Boolean(ffprobeVersion),
        ffprobeVersion,
      };
    })();
  }
  return availabilityPromise;
}

function lastLines(text: string, maxChars = 600): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? trimmed.slice(-maxChars) : trimmed;
}

export async function probeMedia(
  filePath: string,
  options: { requireVideo?: boolean; requireAudio?: boolean } = {},
): Promise<MediaProbe> {
  return new Promise((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ];
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(config.ffmpeg.ffprobePath, args, { windowsHide: true });
    } catch (error) {
      reject(new Error(`无法启动 ffprobe（${config.ffmpeg.ffprobePath}）：${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
        reject(new Error('ffprobe 解析超时'));
      }
    }, 20_000);

    const finish = (error: Error | null, probe?: MediaProbe) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else if (probe) {
        resolve(probe);
      }
    };

    child.on('error', (error) => finish(new Error(`无法启动 ffprobe（${config.ffmpeg.ffprobePath}）：${error.message}`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`ffprobe 解析失败：${lastLines(stderr) || `退出码 ${code}`}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as {
          streams?: Array<Record<string, unknown>>;
          format?: Record<string, unknown>;
        };
        const streams = parsed.streams ?? [];
        const videoStream = streams.find(
          (stream) => stream.codec_type === 'video' && (stream.disposition as { attached_pic?: number } | undefined)?.attached_pic !== 1,
        );
        const audioStream = streams.find((stream) => stream.codec_type === 'audio');
        if (options.requireVideo && !videoStream) {
          finish(new Error('文件中没有可用的视频流'));
          return;
        }
        if (options.requireAudio && !audioStream) {
          finish(new Error('文件中没有可用的音频流'));
          return;
        }
        const durationCandidates = [
          Number(parsed.format?.duration),
          Number(videoStream?.duration),
          Number(audioStream?.duration),
        ].filter((value) => Number.isFinite(value) && value > 0);
        const durationSec = durationCandidates.length > 0 ? Math.max(...durationCandidates) : 0;
        if (!(durationSec > 0)) {
          finish(new Error('无法获取媒体时长'));
          return;
        }
        finish(null, {
          durationSec,
          width: Number(videoStream?.width) || 0,
          height: Number(videoStream?.height) || 0,
          hasAudio: Boolean(audioStream),
          videoCodec: typeof videoStream?.codec_name === 'string' ? videoStream.codec_name : null,
          audioCodec: typeof audioStream?.codec_name === 'string' ? audioStream.codec_name : null,
        });
      } catch (error) {
        finish(new Error(`ffprobe 输出解析失败：${error instanceof Error ? error.message : String(error)}`));
      }
    });
  });
}

export class FfmpegProcessError extends Error {
  readonly stderrTail: string;
  readonly timedOut: boolean;
  readonly exitCode: number | null;

  constructor(
    message: string,
    options: { stderrTail: string; timedOut: boolean; exitCode: number | null },
  ) {
    super(message);
    this.name = 'FfmpegProcessError';
    this.stderrTail = options.stderrTail;
    this.timedOut = options.timedOut;
    this.exitCode = options.exitCode;
  }
}

export function extractFfmpegErrorLine(stderrTail: string): string {
  const lines = stderrTail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return 'FFmpeg 未返回错误详情';
  }
  const meaningful = [...lines].reverse().find((line) => !line.startsWith('frame=') && !line.startsWith('size='));
  return (meaningful ?? lines[lines.length - 1]).slice(0, 300);
}

export async function runFfmpegCompose(params: {
  args: string[];
  cwd: string;
  totalDurationSec: number;
  timeoutMs: number;
  onProgress: (ratio: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderrTail = '';
    let stdoutBuffer = '';
    let timedOut = false;

    let child;
    try {
      child = spawn(config.ffmpeg.path, params.args, { cwd: params.cwd, windowsHide: true });
    } catch (error) {
      reject(
        new FfmpegProcessError(
          `无法启动 FFmpeg（${config.ffmpeg.path}）：${error instanceof Error ? error.message : String(error)}`,
          { stderrTail: '', timedOut: false, exitCode: null },
        ),
      );
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, params.timeoutMs);

    const finish = (error: Error | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };

    child.on('error', (error) => {
      finish(
        new FfmpegProcessError(
          `无法启动 FFmpeg（${config.ffmpeg.path}）：${error.message}。请安装 FFmpeg 并加入 PATH，或在 .env 中设置 FFMPEG_PATH`,
          { stderrTail, timedOut, exitCode: null },
        ),
      );
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-8000);
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line.trim());
        if (match) {
          const seconds = Number(match[1]) / 1_000_000;
          if (params.totalDurationSec > 0) {
            params.onProgress(Math.max(0, Math.min(0.99, seconds / params.totalDurationSec)));
          }
        }
      }
    });

    child.on('close', (code) => {
      if (timedOut) {
        finish(
          new FfmpegProcessError(`FFmpeg 执行超时（${Math.round(params.timeoutMs / 1000)} 秒），已终止进程`, {
            stderrTail,
            timedOut: true,
            exitCode: code,
          }),
        );
        return;
      }
      if (code === 0) {
        finish(null);
        return;
      }
      finish(
        new FfmpegProcessError(`FFmpeg 合成失败（退出码 ${code}）：${extractFfmpegErrorLine(stderrTail)}`, {
          stderrTail,
          timedOut: false,
          exitCode: code,
        }),
      );
    });
  });
}
