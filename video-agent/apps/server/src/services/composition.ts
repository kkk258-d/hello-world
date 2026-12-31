import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { db } from '../db';
import { ApiError } from '../errors';
import { broadcastEvent } from '../realtime';
import {
  FfmpegProcessError,
  getFfmpegAvailability,
  probeMedia,
  runFfmpegCompose,
  type MediaProbe,
} from './ffmpeg';
import { getStoryboardRow, parseShots, type AspectRatio } from './storyboard';
import type { VideoTaskRow } from './videoTasks';

export type CompositionStatus = 'queued' | 'processing' | 'succeeded' | 'failed';
export type CompositionPhase = 'queued' | 'downloading' | 'composing' | 'finalizing' | 'done';

export interface CompositionShot {
  taskId: string;
  shotId: string;
  shotIndex: number;
  shotTitle: string;
  subtitle: string;
  videoUrl: string;
}

export interface CompositionRow {
  id: string;
  storyboard_id: string;
  storyboard_title: string;
  status: CompositionStatus;
  phase: CompositionPhase;
  progress: number;
  aspect_ratio: AspectRatio;
  width: number;
  height: number;
  subtitles_enabled: number;
  transition: string;
  music_asset_id: string | null;
  music_name: string | null;
  allow_partial: number;
  shots_json: string;
  duration_sec: number | null;
  file_size: number | null;
  output_path: string | null;
  error_code: string | null;
  error_message: string | null;
  log_text: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export interface CompositionDto {
  id: string;
  storyboardId: string;
  storyboardTitle: string;
  status: CompositionStatus;
  phase: CompositionPhase;
  progress: number;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  subtitlesEnabled: boolean;
  transition: 'fade' | 'none';
  musicAssetId: string | null;
  musicName: string | null;
  allowPartial: boolean;
  shots: CompositionShot[];
  durationSec: number | null;
  fileSize: number | null;
  fileUrl: string | null;
  downloadUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  logTail: string | null;
  retryable: boolean;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
}

export interface CompositionCreateInput {
  aspectRatio?: unknown;
  subtitles?: unknown;
  transition?: unknown;
  musicAssetId?: unknown;
  allowPartial?: unknown;
}

const ASPECT_RESOLUTION: Record<AspectRatio, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 960, height: 960 },
};

const TASK_STATUS_LABELS: Record<string, string> = {
  submitting: '提交中',
  queued: '排队中',
  running: '生成中',
  succeeded: '已成功',
  failed: '失败',
  cancelled: '已取消',
  submit_unknown: '提交结果未知',
  queue_timeout: '排队超时',
  poll_timeout: '轮询超时',
};

class CompositionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CompositionError';
    this.code = code;
  }
}

function normalizeAspectRatio(value: unknown, fallback: AspectRatio): AspectRatio {
  return value === '16:9' || value === '9:16' || value === '1:1' ? value : fallback;
}

function parseShotsJson(shotsJson: string): CompositionShot[] {
  try {
    const parsed: unknown = JSON.parse(shotsJson);
    return Array.isArray(parsed) ? (parsed as CompositionShot[]) : [];
  } catch {
    return [];
  }
}

export function serializeComposition(row: CompositionRow): CompositionDto {
  const succeeded = row.status === 'succeeded' && Boolean(row.output_path);
  return {
    id: row.id,
    storyboardId: row.storyboard_id,
    storyboardTitle: row.storyboard_title,
    status: row.status,
    phase: row.phase,
    progress: row.progress,
    aspectRatio: row.aspect_ratio,
    width: row.width,
    height: row.height,
    subtitlesEnabled: Boolean(row.subtitles_enabled),
    transition: row.transition === 'none' ? 'none' : 'fade',
    musicAssetId: row.music_asset_id,
    musicName: row.music_name,
    allowPartial: Boolean(row.allow_partial),
    shots: parseShotsJson(row.shots_json),
    durationSec: row.duration_sec,
    fileSize: row.file_size,
    fileUrl: succeeded ? `/api/compositions/${row.id}/file` : null,
    downloadUrl: succeeded ? `/api/compositions/${row.id}/download` : null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    logTail: row.log_text,
    retryable: row.status === 'failed',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export function getCompositionRow(id: string): CompositionRow | undefined {
  return db.prepare('SELECT * FROM compositions WHERE id = ?').get(id) as CompositionRow | undefined;
}

export function listCompositions(options: { storyboardId?: string; limit?: number } = {}): CompositionDto[] {
  const limit = Math.min(100, Math.max(1, options.limit ?? 30));
  const rows = options.storyboardId
    ? (db
        .prepare('SELECT * FROM compositions WHERE storyboard_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(options.storyboardId, limit) as unknown as CompositionRow[])
    : (db
        .prepare('SELECT * FROM compositions ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(limit) as unknown as CompositionRow[]);
  return rows.map(serializeComposition);
}

export function resolveCompositionOutput(row: CompositionRow): string | null {
  if (!row.output_path) {
    return null;
  }
  return path.join(config.ffmpeg.dataDir, row.output_path);
}

function broadcastComposition(row: CompositionRow): void {
  broadcastEvent({
    type: 'composition.updated',
    composition: serializeComposition(row),
    time: new Date().toISOString(),
  });
}

type CompositionPatch = Partial<
  Record<
    | 'status'
    | 'phase'
    | 'progress'
    | 'width'
    | 'height'
    | 'subtitles_enabled'
    | 'transition'
    | 'music_asset_id'
    | 'music_name'
    | 'allow_partial'
    | 'shots_json'
    | 'duration_sec'
    | 'file_size'
    | 'output_path'
    | 'error_code'
    | 'error_message'
    | 'log_text'
    | 'started_at'
    | 'completed_at',
    string | number | null
  >
>;

function updateCompositionFields(id: string, patch: CompositionPatch): void {
  const keys = Object.keys(patch) as Array<keyof CompositionPatch>;
  if (keys.length === 0) {
    return;
  }
  const assignments = [...keys.map((key) => `${key} = ?`), 'updated_at = ?'];
  const values = keys.map((key) => patch[key] ?? null);
  db.prepare(`UPDATE compositions SET ${assignments.join(', ')} WHERE id = ?`).run(...values, Date.now(), id);
}

function refreshAndBroadcastComposition(id: string): CompositionRow | undefined {
  const row = getCompositionRow(id);
  if (row) {
    broadcastComposition(row);
  }
  return row;
}

/* ---------------------------------- 创建与重试 ---------------------------------- */

export function createComposition(storyboardId: string, input: CompositionCreateInput): CompositionDto {
  const storyboard = getStoryboardRow(storyboardId);
  if (!storyboard) {
    throw new ApiError(404, 'STORYBOARD_NOT_FOUND', '分镜方案不存在');
  }
  if (storyboard.status !== 'confirmed') {
    throw new ApiError(400, 'STORYBOARD_NOT_CONFIRMED', '请先确认分镜并生成视频，再进行最终合成');
  }

  const active = db
    .prepare("SELECT id FROM compositions WHERE storyboard_id = ? AND status IN ('queued', 'processing') LIMIT 1")
    .get(storyboardId) as { id: string } | undefined;
  if (active) {
    throw new ApiError(409, 'COMPOSITION_IN_PROGRESS', '该分镜已有正在进行的合成任务，请等待完成后再试');
  }

  const storyboardShots = parseShots(storyboard.shots_json);
  if (storyboardShots.length === 0) {
    throw new ApiError(400, 'STORYBOARD_EMPTY', '分镜方案为空，无法合成');
  }

  const taskRows = db
    .prepare('SELECT * FROM video_tasks WHERE storyboard_id = ? ORDER BY shot_index ASC')
    .all(storyboardId) as unknown as VideoTaskRow[];
  const taskByShotId = new Map(taskRows.map((row) => [row.shot_id, row]));

  const allowPartial = input.allowPartial === true;
  const readyShots: CompositionShot[] = [];
  const missingDescriptions: string[] = [];
  for (const shot of storyboardShots) {
    const task = taskByShotId.get(shot.id);
    const reason = !task
      ? '未创建视频任务'
      : task.status !== 'succeeded'
        ? `任务状态：${TASK_STATUS_LABELS[task.status] ?? task.status}`
        : !task.video_url
          ? '任务缺少视频地址'
          : null;
    if (reason || !task || !task.video_url) {
      missingDescriptions.push(`镜头 ${shot.index}「${shot.title}」（${reason ?? '缺少视频地址'}）`);
      continue;
    }
    readyShots.push({
      taskId: task.id,
      shotId: shot.id,
      shotIndex: shot.index,
      shotTitle: shot.title,
      subtitle: shot.description || shot.title || shot.prompt.slice(0, 30),
      videoUrl: task.video_url,
    });
  }

  if (readyShots.length === 0) {
    throw new ApiError(400, 'NO_READY_SHOTS', '没有已成功生成的镜头可供合成，请先等待视频任务成功');
  }
  if (missingDescriptions.length > 0 && !allowPartial) {
    throw new ApiError(
      409,
      'MISSING_SHOTS',
      `以下镜头缺少可用视频：${missingDescriptions.join('、')}。请先重试失败镜头，或勾选“跳过缺失镜头”仅用已成功镜头合成`,
    );
  }

  let musicAssetId: string | null = null;
  let musicName: string | null = null;
  if (typeof input.musicAssetId === 'string' && input.musicAssetId.trim()) {
    const asset = db.prepare('SELECT * FROM assets WHERE id = ?').get(input.musicAssetId.trim()) as
      | { id: string; kind: string; original_name: string; storage_key: string }
      | undefined;
    if (!asset || asset.kind !== 'audio') {
      throw new ApiError(404, 'MUSIC_ASSET_NOT_FOUND', '选择的背景音乐素材不存在或不是音频文件');
    }
    if (!existsSync(path.join(config.uploads.dir, asset.storage_key))) {
      throw new ApiError(400, 'MUSIC_FILE_MISSING', '背景音乐文件不存在，请重新上传后再选择');
    }
    musicAssetId = asset.id;
    musicName = asset.original_name;
  }

  const aspectRatio = normalizeAspectRatio(input.aspectRatio, storyboardShots[0]?.aspectRatio ?? '16:9');
  const resolution = ASPECT_RESOLUTION[aspectRatio];
  const subtitles = input.subtitles !== false;
  const transition = input.transition === 'none' ? 'none' : 'fade';

  const id = randomUUID();
  const now = Date.now();
  try {
    db.prepare(
      `INSERT INTO compositions
        (id, storyboard_id, storyboard_title, status, phase, progress, aspect_ratio, width, height, subtitles_enabled, transition, music_asset_id, music_name, allow_partial, shots_json, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', 'queued', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      storyboardId,
      storyboard.title,
      aspectRatio,
      resolution.width,
      resolution.height,
      subtitles ? 1 : 0,
      transition,
      musicAssetId,
      musicName,
      allowPartial ? 1 : 0,
      JSON.stringify(readyShots),
      now,
      now,
    );
  } catch {
    throw new ApiError(500, 'DB_WRITE_FAILED', '保存合成任务失败，请稍后重试');
  }

  const row = getCompositionRow(id) as CompositionRow;
  broadcastComposition(row);
  enqueueComposition(id);
  return serializeComposition(row);
}

export function retryComposition(id: string): CompositionDto {
  const row = getCompositionRow(id);
  if (!row) {
    throw new ApiError(404, 'COMPOSITION_NOT_FOUND', '合成任务不存在');
  }
  if (row.status === 'queued' || row.status === 'processing') {
    throw new ApiError(409, 'COMPOSITION_IN_PROGRESS', '合成任务正在进行中，请勿重复提交');
  }
  return createComposition(row.storyboard_id, {
    aspectRatio: row.aspect_ratio,
    subtitles: Boolean(row.subtitles_enabled),
    transition: row.transition,
    musicAssetId: row.music_asset_id,
    allowPartial: Boolean(row.allow_partial),
  });
}

export function recoverInterruptedCompositions(): number {
  const now = Date.now();
  const result = db
    .prepare(
      `UPDATE compositions
       SET status = 'failed', error_code = 'COMPOSITION_INTERRUPTED',
           error_message = '服务重启时合成任务被中断，请点击“重新合成”再次合成（不会影响已生成的视频镜头）',
           completed_at = ?, updated_at = ?
       WHERE status IN ('queued', 'processing')`,
    )
    .run(now, now);
  return Number(result.changes);
}

/* ---------------------------------- 字幕与时间线 ---------------------------------- */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatAssTime(seconds: number): string {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centiseconds / 360000);
  const minutes = Math.floor((centiseconds % 360000) / 6000);
  const secs = Math.floor((centiseconds % 6000) / 100);
  const cs = centiseconds % 100;
  return `${hours}:${pad2(minutes)}:${pad2(secs)}.${pad2(cs)}`;
}

// 最多两行，每行 17 字（含末尾省略号共 34 字），避免字幕遮挡画面
function sanitizeSubtitleText(text: string, maxChars = 34): string {
  const clean = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\{/g, '｛')
    .replace(/\}/g, '｝')
    .replace(/\\/g, '＼')
    .replace(/\s+/g, ' ')
    .trim();
  const truncated = clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
  const lines: string[] = [];
  let rest = truncated;
  while (rest.length > 17 && lines.length < 2) {
    lines.push(rest.slice(0, 17));
    rest = rest.slice(17);
  }
  if (rest) {
    lines.push(rest);
  }
  return lines.join('\\N');
}

export function buildAssFile(params: {
  width: number;
  height: number;
  fontName: string;
  shots: CompositionShot[];
  starts: number[];
  ends: number[];
  total: number;
}): string {
  const { width, height, shots, starts, ends, total } = params;
  const fontName = params.fontName.replace(/[,{}\r\n]/g, '').trim() || 'Arial';
  const fontSize = Math.max(18, Math.round(Math.min(width, height) / 20));
  const outline = Math.max(2, Math.round(fontSize / 16));
  const marginLR = Math.round(width * 0.07);
  const marginV = Math.round(height * 0.06);
  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},0,2,${marginLR},${marginLR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  shots.forEach((shot, index) => {
    let start = starts[index] + (index === 0 ? 0.1 : 0.12);
    let end = Math.min(ends[index], total) - 0.05;
    if (end - start < 0.4) {
      start = Math.max(0, starts[index]);
      end = Math.min(total, start + 0.8);
    }
    const text = sanitizeSubtitleText(shot.subtitle || shot.shotTitle);
    if (!text) {
      return;
    }
    lines.push(`Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Default,,0,0,0,,${text}`);
  });
  return `${lines.join('\n')}\n`;
}

export function computeTransition(durations: number[]): number {
  if (durations.length < 2) {
    return 0;
  }
  const minDuration = Math.min(...durations);
  const candidate = Math.min(0.5, minDuration * 0.3);
  return candidate >= 0.15 ? Math.round(candidate * 1000) / 1000 : 0;
}

export function computeTimeline(
  durations: number[],
  transition: number,
): { starts: number[]; ends: number[]; total: number } {
  const count = durations.length;
  if (count === 0) {
    return { starts: [], ends: [], total: 0 };
  }
  if (count === 1) {
    return { starts: [0], ends: [durations[0]], total: durations[0] };
  }
  const starts: number[] = [0];
  let end = durations[0];
  for (let i = 1; i < count; i += 1) {
    const start = end - transition;
    starts.push(start);
    end = start + durations[i];
  }
  const ends = starts.map((start, index) => (index === count - 1 ? end : start + durations[index] - transition));
  return { starts, ends, total: end };
}

export function buildFfmpegArgs(params: {
  inputFiles: string[];
  probes: MediaProbe[];
  width: number;
  height: number;
  timeline: { starts: number[]; total: number };
  transition: number;
  subtitles: boolean;
  musicPath: string | null;
}): string[] {
  const { inputFiles, probes, width, height, timeline, transition, subtitles, musicPath } = params;
  const count = inputFiles.length;
  const filters: string[] = [];
  // 有转场时给每个镜头尾部补 0.2 秒冻结帧，避免帧数取整导致 xfade 结尾缺帧；
  // 直接拼接(concat)不能补帧，否则会累积音画不同步
  const tailPad = count > 1 && transition > 0 ? ',tpad=stop_mode=clone:stop_duration=0.2' : '';

  for (let i = 0; i < count; i += 1) {
    const duration = probes[i].durationSec.toFixed(3);
    // 统一尺寸/帧率/像素格式：不同尺寸的镜头缩放后黑边补齐，保证 xfade/concat 参数一致
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p,trim=duration=${duration},setpts=PTS-STARTPTS${tailPad}[v${i}]`,
    );
    if (probes[i].hasAudio) {
      filters.push(
        `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:${duration},asetpts=PTS-STARTPTS[a${i}]`,
      );
    } else {
      // 镜头没有声音时补一条静音音轨，保证后续 acrossfade/concat 音频流完整
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${duration},asetpts=PTS-STARTPTS[a${i}]`);
    }
  }

  let videoLast = 'v0';
  let audioLast = 'a0';
  if (count > 1 && transition > 0) {
    for (let i = 1; i < count; i += 1) {
      const offset = timeline.starts[i].toFixed(3);
      filters.push(
        `[${videoLast}][v${i}]xfade=transition=fade:duration=${transition.toFixed(3)}:offset=${offset}[vx${i}]`,
      );
      videoLast = `vx${i}`;
      filters.push(`[${audioLast}][a${i}]acrossfade=d=${transition.toFixed(3)}:c1=tri:c2=tri[ax${i}]`);
      audioLast = `ax${i}`;
    }
  } else if (count > 1) {
    const pairs = Array.from({ length: count }, (_, index) => `[v${index}][a${index}]`).join('');
    filters.push(`${pairs}concat=n=${count}:v=1:a=1[vcat][acat]`);
    videoLast = 'vcat';
    audioLast = 'acat';
  }

  const total = timeline.total;
  if (subtitles) {
    filters.push(`[${videoLast}]subtitles=subtitles.ass,format=yuv420p[vout]`);
  } else {
    filters.push(`[${videoLast}]format=yuv420p[vout]`);
  }

  if (musicPath) {
    const fadeIn = Math.min(1, Math.max(0.2, total * 0.1));
    const fadeOut = Math.min(2, Math.max(0.3, total * 0.15));
    const fadeOutStart = Math.max(0, total - fadeOut);
    filters.push(
      `[${count}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.25,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fadeIn.toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOut.toFixed(3)}[music]`,
    );
    filters.push(`[${audioLast}][music]amix=inputs=2:duration=first:dropout_transition=0[aout]`);
  } else {
    filters.push(`[${audioLast}]anull[aout]`);
  }

  const args = ['-y', '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1'];
  for (const file of inputFiles) {
    args.push('-i', file);
  }
  if (musicPath) {
    // 音乐比视频长时由 atrim + -t 截断，比视频短时循环补齐
    args.push('-stream_loop', '-1', '-i', musicPath);
  }
  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-t',
    total.toFixed(3),
    'final.mp4',
  );
  return args;
}

/* ---------------------------------- 下载与合成执行 ---------------------------------- */

async function downloadShotVideo(url: string, dest: string, label: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.ffmpeg.downloadTimeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      const snippet = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
      throw new CompositionError(
        'SOURCE_DOWNLOAD_FAILED',
        `下载${label}视频失败（HTTP ${response.status}）${snippet ? `：${snippet}` : ''}。百炼视频地址 24 小时内有效，过期请重新生成该镜头`,
      );
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
      throw new CompositionError('SOURCE_DOWNLOAD_FAILED', `${label}视频内容为空`);
    }
    await writeFile(dest, buffer);
  } catch (error) {
    if (error instanceof CompositionError) {
      throw error;
    }
    const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    const message = isAbort
      ? `下载超时（${Math.round(config.ffmpeg.downloadTimeoutMs / 1000)} 秒未完成）`
      : error instanceof Error
        ? error.message
        : String(error);
    throw new CompositionError('SOURCE_DOWNLOAD_FAILED', `下载${label}视频失败：${message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function processComposition(id: string): Promise<void> {
  const row = getCompositionRow(id);
  if (!row || row.status !== 'queued') {
    return;
  }

  const workDir = path.join(config.ffmpeg.compositionsDir, id);
  const sourceDir = path.join(workDir, 'source');
  let logText = '';
  let lastProgress = 0;
  let lastBroadcastAt = 0;

  const reportProgress = (percent: number, phase?: CompositionPhase, force = false): void => {
    const clamped = Math.max(0, Math.min(99, Math.round(percent)));
    const now = Date.now();
    if (!force && clamped <= lastProgress && now - lastBroadcastAt < 800) {
      return;
    }
    if (!force && clamped === lastProgress) {
      return;
    }
    lastProgress = clamped;
    lastBroadcastAt = now;
    updateCompositionFields(id, phase ? { progress: clamped, phase } : { progress: clamped });
    refreshAndBroadcastComposition(id);
  };

  updateCompositionFields(id, {
    status: 'processing',
    phase: 'downloading',
    progress: 2,
    started_at: Date.now(),
    error_code: null,
    error_message: null,
    log_text: null,
  });
  refreshAndBroadcastComposition(id);

  try {
    const availability = await getFfmpegAvailability();
    if (!availability.available) {
      throw new CompositionError(
        'FFMPEG_NOT_FOUND',
        `未检测到 FFmpeg（命令：${config.ffmpeg.path}）。请安装 FFmpeg 并加入系统 PATH，或在 .env 中配置 FFMPEG_PATH 后重启后端`,
      );
    }
    if (!availability.ffprobeAvailable) {
      throw new CompositionError(
        'FFPROBE_NOT_FOUND',
        `未检测到 ffprobe（命令：${config.ffmpeg.ffprobePath}）。通常随 FFmpeg 一起安装，请在 .env 中配置 FFPROBE_PATH 后重启后端`,
      );
    }

    await mkdir(sourceDir, { recursive: true });
    const shots = parseShotsJson(row.shots_json);
    if (shots.length === 0) {
      throw new CompositionError('COMPOSITION_EMPTY', '合成任务中没有可用的镜头');
    }

    const inputFiles: string[] = [];
    const probes: MediaProbe[] = [];
    for (let i = 0; i < shots.length; i += 1) {
      const shot = shots[i];
      const label = `镜头 ${shot.shotIndex}「${shot.shotTitle}」`;
      const relativeFile = `source/shot-${i}.mp4`;
      await downloadShotVideo(shot.videoUrl, path.join(workDir, relativeFile), label);
      let probe: MediaProbe;
      try {
        probe = await probeMedia(path.join(workDir, relativeFile), { requireVideo: true });
      } catch (error) {
        throw new CompositionError(
          'INVALID_MEDIA',
          `${label}视频文件无法解析：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // 时长量化到毫秒，保证 trim 与 xfade offset 完全一致
      const roundedDuration = Math.max(0.2, Math.round(probe.durationSec * 1000) / 1000);
      inputFiles.push(relativeFile);
      probes.push({ ...probe, durationSec: roundedDuration });
      reportProgress(5 + ((i + 1) / shots.length) * 18);
    }

    let musicPath: string | null = null;
    if (row.music_asset_id) {
      const asset = db.prepare('SELECT * FROM assets WHERE id = ?').get(row.music_asset_id) as
        | { storage_key: string; kind: string }
        | undefined;
      if (!asset || asset.kind !== 'audio') {
        throw new CompositionError('MUSIC_ASSET_NOT_FOUND', '背景音乐素材不存在，请重新选择音乐');
      }
      musicPath = path.join(config.uploads.dir, asset.storage_key);
      if (!existsSync(musicPath)) {
        throw new CompositionError('MUSIC_FILE_MISSING', '背景音乐文件不存在，请重新上传背景音乐');
      }
      try {
        await probeMedia(musicPath, { requireAudio: true });
      } catch (error) {
        throw new CompositionError(
          'INVALID_MUSIC',
          `背景音乐无法解析：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const durations = probes.map((probe) => probe.durationSec);
    const transition = row.transition === 'none' ? 0 : computeTransition(durations);
    const timeline = computeTimeline(durations, transition);

    if (row.subtitles_enabled) {
      const assContent = buildAssFile({
        width: row.width,
        height: row.height,
        fontName: config.ffmpeg.subtitleFont,
        shots,
        starts: timeline.starts,
        ends: timeline.ends,
        total: timeline.total,
      });
      await writeFile(path.join(workDir, 'subtitles.ass'), assContent, 'utf8');
    }

    const args = buildFfmpegArgs({
      inputFiles,
      probes,
      width: row.width,
      height: row.height,
      timeline,
      transition,
      subtitles: Boolean(row.subtitles_enabled),
      musicPath,
    });

    updateCompositionFields(id, { phase: 'composing', progress: 25 });
    refreshAndBroadcastComposition(id);

    try {
      await runFfmpegCompose({
        args,
        cwd: workDir,
        totalDurationSec: timeline.total,
        timeoutMs: config.ffmpeg.timeoutMs,
        onProgress: (ratio) => {
          reportProgress(25 + ratio * 70);
        },
      });
    } catch (error) {
      if (error instanceof FfmpegProcessError) {
        if (error.stderrTail) {
          logText = error.stderrTail;
        }
        throw new CompositionError(
          error.timedOut ? 'FFMPEG_TIMEOUT' : 'FFMPEG_FAILED',
          error.message,
        );
      }
      throw error;
    }

    const outputFile = path.join(workDir, 'final.mp4');
    const fileStat = await stat(outputFile).catch(() => null);
    if (!fileStat || fileStat.size === 0) {
      throw new CompositionError('FFMPEG_OUTPUT_MISSING', 'FFmpeg 执行结束但没有生成有效的 MP4 文件');
    }

    reportProgress(98, 'finalizing', true);
    updateCompositionFields(id, {
      status: 'succeeded',
      phase: 'done',
      progress: 100,
      duration_sec: timeline.total,
      file_size: fileStat.size,
      output_path: `compositions/${id}/final.mp4`,
      error_code: null,
      error_message: null,
      log_text: logText ? logText.slice(-8000) : null,
      completed_at: Date.now(),
    });
    refreshAndBroadcastComposition(id);
  } catch (error) {
    const compositionError =
      error instanceof CompositionError
        ? error
        : new CompositionError(
            'COMPOSITION_FAILED',
            `合成出现未预期错误：${error instanceof Error ? error.message : String(error)}`,
          );
    updateCompositionFields(id, {
      status: 'failed',
      progress: Math.min(99, lastProgress),
      error_code: compositionError.code,
      error_message: compositionError.message,
      log_text: logText ? logText.slice(-8000) : null,
      completed_at: Date.now(),
    });
    refreshAndBroadcastComposition(id);
  } finally {
    await rm(sourceDir, { recursive: true, force: true }).catch(() => undefined);
    const finalRow = getCompositionRow(id);
    if (finalRow?.status !== 'succeeded') {
      await rm(path.join(workDir, 'final.mp4'), { force: true }).catch(() => undefined);
    }
  }
}

const queue: string[] = [];
let draining = false;

function enqueueComposition(id: string): void {
  queue.push(id);
  void drainQueue();
}

async function drainQueue(): Promise<void> {
  if (draining) {
    return;
  }
  draining = true;
  try {
    while (queue.length > 0) {
      const nextId = queue.shift();
      if (!nextId) {
        continue;
      }
      try {
        await processComposition(nextId);
      } catch (error) {
        console.error('[composition] unexpected worker error', error);
      }
    }
  } finally {
    draining = false;
  }
}
