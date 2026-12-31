import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { config } from '../config';

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

function appendLimited(current: string, chunk: string, max = 60_000): string {
  const next = current + chunk;
  return next.length > max ? next.slice(next.length - max) : next;
}

export function runProcess(label: string, command: string, args: string[], cwd: string, timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, env: process.env });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill();
      reject(new Error(`${label}超时（${Math.round(timeoutMs / 1000)} 秒）`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendLimited(stdout, chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendLimited(stderr, chunk.toString('utf8'));
    });
    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${label}启动失败：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function linkOrCopy(source: string, target: string): void {
  if (!existsSync(source)) {
    return;
  }
  if (existsSync(target)) {
    return;
  }
  try {
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

export function ensureWorkflowWorkspace(id: string): string {
  const workspace = path.join(config.workflow.rootDir, id);
  const dirs = [
    workspace,
    path.join(workspace, 'assets', 'fonts'),
    path.join(workspace, 'assets', 'vendor'),
    path.join(workspace, 'assets', 'audio'),
    path.join(workspace, 'prototypes'),
    path.join(workspace, 'previews'),
    path.join(workspace, 'tts'),
  ];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
  }
  const fontSource = path.join(config.workflow.assetSourceDir, 'fonts');
  if (existsSync(fontSource)) {
    for (const name of ['NotoSansSC-Variable.ttf', 'ZCOOLQingKeHuangYou-Regular.ttf']) {
      linkOrCopy(path.join(fontSource, name), path.join(workspace, 'assets', 'fonts', name));
    }
  }
  linkOrCopy(
    path.join(config.workflow.assetSourceDir, 'vendor', 'gsap.min.js'),
    path.join(workspace, 'assets', 'vendor', 'gsap.min.js'),
  );
  return workspace;
}

export function assertSkillEnvironment(): void {
  const required = [
    ['HyperFrames 脚本', config.workflow.hfScriptPath],
    ['HyperFrames 字体', path.join(config.workflow.assetSourceDir, 'fonts', 'NotoSansSC-Variable.ttf')],
    ['HyperFrames gsap', path.join(config.workflow.assetSourceDir, 'vendor', 'gsap.min.js')],
    ['ffmpeg', config.workflow.ffmpegPath],
  ] as const;
  for (const [label, filePath] of required) {
    if (!existsSync(filePath)) {
      throw new Error(`缺少 ${label}：${filePath}`);
    }
  }
}

export async function runHf(workspace: string, args: string[], timeoutMs = config.workflow.hfTimeoutMs): Promise<ProcessResult> {
  return runProcess(
    `HyperFrames ${args[0] ?? ''}`,
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', config.workflow.hfScriptPath, ...args],
    workspace,
    timeoutMs,
  );
}

function tailLines(text: string, maxLines = 12): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-maxLines).join(' | ').slice(-1200);
}

export async function runCompositionCheck(workspace: string): Promise<string> {
  const result = await runHf(workspace, ['check', '--json']);
  if (result.code !== 0) {
    const output = tailLines(`${result.stderr}\n${result.stdout}`);
    throw new Error(`HyperFrames check 未通过（退出码 ${result.code}）：${output || '无输出'}`);
  }
  const lines = result.stdout.split(/\r?\n/);
  let summary = 'check 通过';
  for (const line of lines) {
    if (line.includes('"ok"') || line.includes('"errorCount"')) {
      summary = line.trim();
    }
  }
  return summary;
}

export function listPngFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .map((name) => path.join(dir, name))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

export async function runSnapshot(workspace: string, times: number[], outRelativeDir: string): Promise<string[]> {
  const outDir = path.join(workspace, outRelativeDir);
  mkdirSync(outDir, { recursive: true });
  const at = times.map((time) => Number(time.toFixed(2))).join(',');
  const result = await runHf(workspace, ['snapshot', '--at', at, '--no-end', '-o', outRelativeDir]);
  if (result.code !== 0) {
    const output = tailLines(`${result.stderr}\n${result.stdout}`);
    throw new Error(`HyperFrames snapshot 抽帧失败（退出码 ${result.code}）：${output || '无输出'}`);
  }
  const files = listPngFiles(outDir);
  if (files.length < times.length) {
    throw new Error(`HyperFrames snapshot 期望 ${times.length} 张抽帧，实际只生成 ${files.length} 张（目录：${outDir}）`);
  }
  return files;
}

export async function buildCompareImage(workspace: string, pickFiles: string[]): Promise<string> {
  const pickDir = path.join(workspace, 'prototypes', '_pick');
  for (let i = 0; i < 9; i += 1) {
    const source = pickFiles[i];
    if (!source) {
      throw new Error(`原型抽帧不足 9 张：缺少第 ${i + 1} 张`);
    }
    copyFileSync(source, path.join(pickDir, `pick-${String(i + 1).padStart(2, '0')}.png`));
  }
  const output = path.join(workspace, 'prototypes', 'compare-all.jpg');
  const result = await runProcess(
    'FFmpeg 原型对比图',
    config.workflow.ffmpegPath,
    [
      '-y',
      '-framerate',
      '1',
      '-start_number',
      '1',
      '-i',
      path.join(pickDir, 'pick-%02d.png'),
      '-vf',
      'scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2,tile=3x3',
      '-frames:v',
      '1',
      output,
    ],
    workspace,
    120_000,
  );
  if (result.code !== 0 || !existsSync(output)) {
    throw new Error(`FFmpeg 生成原型对比图失败（退出码 ${result.code}）：${tailLines(`${result.stderr}\n${result.stdout}`)}`);
  }
  return output;
}

export async function renderComposition(workspace: string): Promise<void> {
  let lastError = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const result = await runHf(workspace, ['render', '--output', 'out.mp4'], config.workflow.renderTimeoutMs);
    if (result.code === 0 && existsSync(path.join(workspace, 'out.mp4'))) {
      return;
    }
    lastError = tailLines(`${result.stderr}\n${result.stdout}`);
    if (attempt === 2) {
      throw new Error(`HyperFrames render 失败（已重试 2 次，退出码 ${result.code}）：${lastError || '无输出'}`);
    }
  }
  throw new Error(`HyperFrames render 失败：${lastError}`);
}

export interface VideoProbe {
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  sizeBytes: number;
}

export async function probeVideo(filePath: string): Promise<VideoProbe> {
  const result = await runProcess(
    'ffprobe 成片验收',
    config.workflow.ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    path.dirname(filePath),
    60_000,
  );
  if (result.code !== 0) {
    throw new Error(`ffprobe 验收失败（退出码 ${result.code}）：${tailLines(`${result.stderr}\n${result.stdout}`)}`);
  }
  let parsed: {
    format?: { duration?: string; size?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
  };
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
  } catch {
    throw new Error(`ffprobe 返回内容不是 JSON：${result.stdout.slice(0, 200)}`);
  }
  const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
  const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
  if (!video) {
    throw new Error('ffprobe 验收失败：成片没有视频流');
  }
  if (!audio) {
    throw new Error('ffprobe 验收失败：成片没有音频流');
  }
  const durationSec = Number(parsed.format?.duration ?? 0);
  const width = Number(video.width ?? 0);
  const height = Number(video.height ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('ffprobe 验收失败：成片时长无效');
  }
  if (width !== 1080 || height !== 1920) {
    throw new Error(`ffprobe 验收失败：成片分辨率 ${width}x${height}，期望 1080x1920`);
  }
  return {
    durationSec,
    width,
    height,
    videoCodec: String(video.codec_name ?? ''),
    audioCodec: String(audio.codec_name ?? ''),
    sizeBytes: statSync(filePath).size,
  };
}
