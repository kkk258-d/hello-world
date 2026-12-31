import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from '../config';
import { db } from '../db';
import { ApiError } from '../errors';
import { broadcastEvent } from '../realtime';
import {
  buildCompareImage,
  ensureWorkflowWorkspace,
  probeVideo,
  renderComposition,
  runCompositionCheck,
  runSnapshot,
  assertSkillEnvironment,
} from './workflowRuntime';
import { writeBgmWav, writePopWav, writeWhooshWav } from './workflowAudio';
import { buildFinalHtml, buildPrototypeHtml } from './workflowHtml';
import { generateWorkflowScript } from './workflowScript';
import { synthesizeBeatVoice } from './workflowTts';
import {
  initialWorkflowSteps,
  parseJson,
  toWorkflowDto,
  WORKFLOW_STATUS_LABELS,
  type WorkflowArtifacts,
  type WorkflowBeat,
  type WorkflowDto,
  type WorkflowEvent,
  type WorkflowRow,
  type WorkflowStatus,
  type WorkflowStep,
  type WorkflowStyle,
} from './workflowTypes';

const EVENT_LIMIT = 200;

const selectById = db.prepare('SELECT * FROM workflows WHERE id = ?');

function getRow(id: string): WorkflowRow | undefined {
  return selectById.get(id) as unknown as WorkflowRow | undefined;
}

function addEvent(row: WorkflowRow, event: string, message: string, detail?: unknown): void {
  const events = parseJson<WorkflowEvent[]>(row.events_json, []);
  events.push({ time: Date.now(), event, message, detail });
  row.events_json = JSON.stringify(events.slice(-EVENT_LIMIT));
}

function setStep(row: WorkflowRow, key: string, status: WorkflowStep['status'], detail?: string): void {
  const steps = parseJson<WorkflowStep[]>(row.steps_json, initialWorkflowSteps());
  const step = steps.find((item) => item.key === key);
  if (!step) {
    return;
  }
  if (status === 'running' && !step.startedAt) {
    step.startedAt = Date.now();
  }
  if (status === 'done' || status === 'failed' || status === 'skipped') {
    step.finishedAt = Date.now();
  }
  step.status = status;
  if (detail !== undefined) {
    step.detail = detail;
  }
  row.steps_json = JSON.stringify(steps);
}

function updateRow(
  id: string,
  mutate: (row: WorkflowRow) => void,
  event?: { event: string; message: string; detail?: unknown },
): WorkflowDto {
  const row = getRow(id);
  if (!row) {
    throw new ApiError(404, 'WORKFLOW_NOT_FOUND', `工作流不存在：${id}`);
  }
  mutate(row);
  if (event) {
    addEvent(row, event.event, event.message, event.detail);
  }
  row.updated_at = Date.now();
  db.prepare(
    `UPDATE workflows SET status = ?, current_step = ?, title = ?, style = ?, beats_json = ?, steps_json = ?,
      artifacts_json = ?, events_json = ?, error = ?, updated_at = ? WHERE id = ?`,
  ).run(
    row.status,
    row.current_step,
    row.title,
    row.style,
    row.beats_json,
    row.steps_json,
    row.artifacts_json,
    row.events_json,
    row.error,
    row.updated_at,
    row.id,
  );
  const dto = toWorkflowDto(row);
  broadcastEvent({ type: 'workflow.updated', workflow: dto, time: new Date().toISOString() });
  return dto;
}

function failWorkflow(id: string, error: unknown, stepKey?: string): void {
  const message = error instanceof Error ? error.message : String(error);
  try {
    updateRow(
      id,
      (row) => {
        const key = stepKey || row.current_step;
        if (key) {
          setStep(row, key, 'failed', message.slice(0, 2000));
        }
        row.status = 'failed';
        row.error = message.slice(0, 4000);
      },
      { event: 'workflow.failed', message: `工作流失败：${message}`, detail: { error: message } },
    );
  } catch (persistError) {
    console.error('[workflow] 保存失败状态时出错', id, persistError);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function listWorkflows(limit = 20): WorkflowDto[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = db
    .prepare('SELECT * FROM workflows ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(safeLimit) as unknown as WorkflowRow[];
  return rows.map(toWorkflowDto);
}

export function getWorkflow(id: string): WorkflowDto | null {
  const row = getRow(id);
  return row ? toWorkflowDto(row) : null;
}

export function startWorkflow(requirement: string, style: WorkflowStyle = 'C'): WorkflowDto {
  const id = randomUUID();
  const now = Date.now();
  const events: WorkflowEvent[] = [
    { time: now, event: 'workflow.created', message: `收到需求，创建工作流：${requirement.slice(0, 80)}` },
  ];
  const row: WorkflowRow = {
    id,
    requirement,
    status: 'queued',
    current_step: 'script',
    title: '',
    style,
    beats_json: '[]',
    steps_json: JSON.stringify(initialWorkflowSteps()),
    artifacts_json: '{}',
    events_json: JSON.stringify(events),
    error: null,
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO workflows (id, requirement, status, current_step, title, style, beats_json, steps_json, artifacts_json, events_json, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.requirement,
    row.status,
    row.current_step,
    row.title,
    row.style,
    row.beats_json,
    row.steps_json,
    row.artifacts_json,
    row.events_json,
    row.error,
    row.created_at,
    row.updated_at,
  );
  const dto = toWorkflowDto(row);
  broadcastEvent({ type: 'workflow.updated', workflow: dto, time: new Date().toISOString() });
  void runWorkflow(id).catch((error) => failWorkflow(id, error));
  return dto;
}

async function runWorkflow(id: string): Promise<void> {
  try {
    const row = getRow(id);
    if (!row) {
      return;
    }
    const requirement = row.requirement;
    updateRow(
      id,
      (current) => {
        current.status = 'running';
        current.current_step = 'script';
        setStep(current, 'script', 'running');
      },
      { event: 'step.started', message: '开始按 hf-short-video-pipeline 技能生成 6 beat 选题与分句' },
    );

    const script = await generateWorkflowScript(requirement);
    updateRow(
      id,
      (current) => {
        current.title = script.title;
        current.beats_json = JSON.stringify(script.beats);
        setStep(current, 'script', 'done', `来源：${script.source === 'model' ? `百炼 ${script.model}` : '本地 fallback'}，共 6 个 beat`);
        current.current_step = 'prototypes';
        setStep(current, 'prototypes', 'running');
      },
      {
        event: 'script.generated',
        message: `脚本生成完成（${script.source === 'model' ? `模型 ${script.model}` : '本地 fallback'}）：${script.title}`,
        detail: { source: script.source, model: script.model, beats: script.beats.length },
      },
    );

    assertSkillEnvironment();
    const workspace = ensureWorkflowWorkspace(id);
    writeFileSync(path.join(workspace, 'index.html'), buildPrototypeHtml(script.beats), 'utf8');
    const prototypeFrames = await runSnapshot(workspace, [1.5, 3.5, 5.5, 7.5, 9.5, 11.5, 13.5, 15.5, 17.5], 'prototypes/_pick');
    await buildCompareImage(workspace, prototypeFrames);
    updateRow(
      id,
      (current) => {
        const artifacts = parseJson<WorkflowArtifacts>(current.artifacts_json, {});
        artifacts.compareImage = `/api/workflows/${id}/artifacts/compare-all.jpg`;
        current.artifacts_json = JSON.stringify(artifacts);
        setStep(current, 'prototypes', 'done', '已生成 A / B / C 三套风格原型 3×3 对比图');
        current.current_step = 'storyboard_gate';
        setStep(current, 'storyboard_gate', 'waiting', '等待用户确认分镜与风格');
        current.status = 'awaiting_storyboard';
      },
      { event: 'workflow.waiting_approval', message: '原型与 6 beat 分镜已生成，停在“确认分镜”等待用户操作' },
    );
  } catch (error) {
    failWorkflow(id, error);
  }
}

async function runAfterStoryboard(id: string): Promise<void> {
  try {
    const row = getRow(id);
    if (!row) {
      return;
    }
    const beats = parseJson<WorkflowBeat[]>(row.beats_json, []);
    const style = (row.style === 'A' || row.style === 'B' ? row.style : 'C') as WorkflowStyle;
    const workspace = ensureWorkflowWorkspace(id);
    updateRow(id, (current) => setStep(current, 'voice', 'running'), {
      event: 'step.started',
      message: '开始调用百炼 TTS 合成 6 段配音，并生成 BGM / 音效',
    });
    for (let i = 0; i < beats.length; i += 1) {
      const beat = beats[i];
      const index = i + 1;
      const outPath = path.join(workspace, 'assets', 'audio', `voice-${index}.wav`);
      const result = await synthesizeBeatVoice(beat, index, outPath);
      beat.audioDuration = Number(result.duration.toFixed(2));
      writeFileSync(
        path.join(workspace, 'tts', `beat-${index}.json`),
        JSON.stringify({ text: beat.text, instruction: beat.instruction, duration: beat.audioDuration }, null, 2),
        'utf8',
      );
      writeFileSync(path.join(workspace, 'tts', `beat-${index}.txt`), beat.text, 'utf8');
    }

    let cursor = 0;
    const timed: WorkflowBeat[] = beats.map((beat) => {
      const rawDuration = Math.min(9.2, Math.max(4.8, (beat.audioDuration ?? 2) + 1.6));
      const duration = Math.round(rawDuration * 10) / 10;
      const start = Math.round(cursor * 10) / 10;
      const voiceStart = Math.round((start + 0.6) * 10) / 10;
      cursor = start + duration;
      return { ...beat, start, duration, voiceStart };
    });
    const totalDuration = Math.round(cursor * 100) / 100;
    const audioDir = path.join(workspace, 'assets', 'audio');
    writeBgmWav(path.join(audioDir, 'bgm.wav'), totalDuration);
    writeWhooshWav(path.join(audioDir, 'whoosh.wav'));
    writePopWav(path.join(audioDir, 'pop.wav'));

    updateRow(
      id,
      (current) => {
        current.beats_json = JSON.stringify(timed);
        const step = parseJson<WorkflowStep[]>(current.steps_json, []);
        const voiceStep = step.find((item) => item.key === 'voice');
        if (voiceStep) {
          voiceStep.status = 'done';
          voiceStep.finishedAt = Date.now();
          voiceStep.detail = `已合成 ${timed.length} 段配音，BGM / whoosh / pop 已生成`;
        }
        current.steps_json = JSON.stringify(step);
        current.current_step = 'composition';
        setStep(current, 'composition', 'running');
      },
      {
        event: 'voice.completed',
        message: `配音与音频完成：${timed.map((beat) => `${beat.audioDuration}s`).join(' / ')}，总时长 ${totalDuration}s`,
        detail: {
          audio: timed.map((beat, i) => ({ index: i + 1, file: `assets/audio/voice-${i + 1}.wav`, duration: beat.audioDuration })),
        },
      },
    );

    writeFileSync(
      path.join(workspace, 'index.html'),
      buildFinalHtml({
        title: row.title,
        style,
        beats: timed,
        totalDuration,
        voiceFiles: timed.map((_, i) => `assets/audio/voice-${i + 1}.wav`),
      }),
      'utf8',
    );
    const checkSummary = await runCompositionCheck(workspace);
    const times = timed.map((beat) => (beat.start ?? 0) + (beat.duration ?? 5) / 2);
    const frames = await runSnapshot(workspace, times, 'prototypes/final');
    const previews: string[] = [];
    for (let i = 0; i < timed.length; i += 1) {
      const target = path.join(workspace, 'previews', `beat-${i + 1}.png`);
      if (frames[i]) {
        copyFileSync(frames[i], target);
        previews.push(`/api/workflows/${id}/artifacts/beat-${i + 1}.png`);
      }
    }
    updateRow(
      id,
      (current) => {
        const artifacts = parseJson<WorkflowArtifacts>(current.artifacts_json, {});
        artifacts.previews = previews;
        artifacts.durationSec = totalDuration;
        artifacts.audio = timed.map((beat, i) => ({
          index: i + 1,
          file: `assets/audio/voice-${i + 1}.wav`,
          duration: beat.audioDuration ?? 0,
        }));
        current.artifacts_json = JSON.stringify(artifacts);
        setStep(current, 'composition', 'done', `check 通过（${checkSummary}），已抽帧 ${previews.length} 张`);
        current.current_step = 'video_gate';
        setStep(current, 'video_gate', 'waiting', '等待用户确认生成视频');
        current.status = 'awaiting_video';
      },
      {
        event: 'workflow.waiting_approval',
        message: '合成页面已通过 check 与抽帧，停在“确认生成视频”等待用户操作',
        detail: { totalDuration, previews: previews.length, check: checkSummary },
      },
    );
  } catch (error) {
    failWorkflow(id, error);
  }
}

async function runRender(id: string): Promise<void> {
  try {
    const row = getRow(id);
    if (!row) {
      return;
    }
    const workspace = ensureWorkflowWorkspace(id);
    await renderComposition(workspace);
    updateRow(
      id,
      (current) => {
        setStep(current, 'render', 'done', 'out.mp4 渲染完成');
        current.current_step = 'verify';
        setStep(current, 'verify', 'running');
      },
      { event: 'render.completed', message: 'HyperFrames 渲染完成，开始 ffprobe 验收' },
    );
    const probe = await probeVideo(path.join(workspace, 'out.mp4'));
    const expected = parseJson<WorkflowBeat[]>(row.beats_json, []).reduce(
      (sum, beat) => Math.max(sum, (beat.start ?? 0) + (beat.duration ?? 0)),
      0,
    );
    if (expected > 0) {
      const delta = Math.abs(probe.durationSec - expected);
      if (delta > 1.5) {
        throw new Error(`ffprobe 验收失败：成片时长 ${probe.durationSec.toFixed(2)}s 与时间轴 ${expected.toFixed(2)}s 相差 ${delta.toFixed(2)}s`);
      }
    }
    updateRow(
      id,
      (current) => {
        const artifacts = parseJson<WorkflowArtifacts>(current.artifacts_json, {});
        artifacts.videoUrl = `/api/workflows/${id}/video`;
        artifacts.durationSec = Number(probe.durationSec.toFixed(2));
        artifacts.width = probe.width;
        artifacts.height = probe.height;
        artifacts.sizeBytes = probe.sizeBytes;
        current.artifacts_json = JSON.stringify(artifacts);
        setStep(
          current,
          'verify',
          'done',
          `${probe.width}x${probe.height}，${probe.durationSec.toFixed(2)}s，${(probe.sizeBytes / 1024 / 1024).toFixed(2)}MB，${probe.videoCodec}/${probe.audioCodec}`,
        );
        current.status = 'completed';
        current.current_step = '';
        current.error = null;
      },
      {
        event: 'workflow.completed',
        message: `成片完成：${probe.width}x${probe.height}，${probe.durationSec.toFixed(2)}s`,
        detail: probe,
      },
    );
  } catch (error) {
    failWorkflow(id, error);
  }
}

export interface WorkflowDecision {
  gate: 'storyboard' | 'video';
  allow: boolean;
  style?: WorkflowStyle;
  reason?: string;
}

export function approveWorkflow(id: string, decision: WorkflowDecision): WorkflowDto {
  const row = getRow(id);
  if (!row) {
    throw new ApiError(404, 'WORKFLOW_NOT_FOUND', `工作流不存在：${id}`);
  }
  const expectedGate = row.status === 'awaiting_storyboard' ? 'storyboard' : row.status === 'awaiting_video' ? 'video' : null;
  if (!expectedGate) {
    throw new ApiError(409, 'WORKFLOW_NOT_WAITING', `工作流当前状态为“${WORKFLOW_STATUS_LABELS[row.status as WorkflowStatus] ?? row.status}”，没有等待确认的停点`);
  }
  if (expectedGate !== decision.gate) {
    throw new ApiError(409, 'WORKFLOW_GATE_MISMATCH', `当前等待的是“${expectedGate === 'storyboard' ? '确认分镜' : '确认生成视频'}”，不是 ${decision.gate}`);
  }
  if (!decision.allow) {
    const reason = decision.reason?.trim() || '用户拒绝';
    const dto = updateRow(
      id,
      (current) => {
        const gateKey = decision.gate === 'storyboard' ? 'storyboard_gate' : 'video_gate';
        setStep(current, gateKey, 'failed', `用户拒绝：${reason}`);
        const steps = parseJson<WorkflowStep[]>(current.steps_json, []);
        for (const step of steps) {
          if (step.status === 'pending' || step.status === 'waiting') {
            step.status = 'skipped';
          }
        }
        current.steps_json = JSON.stringify(steps);
        current.status = 'rejected';
        current.error = `用户拒绝：${reason}`;
      },
      { event: 'workflow.rejected', message: `用户在停点拒绝：${reason}` },
    );
    return dto;
  }

  if (decision.gate === 'storyboard') {
    const style = decision.style === 'A' || decision.style === 'B' || decision.style === 'C' ? decision.style : row.style || 'C';
    const dto = updateRow(
      id,
      (current) => {
        current.style = style;
        setStep(current, 'storyboard_gate', 'done', `用户确认分镜，风格选择 ${style}`);
        current.status = 'running';
        current.current_step = 'voice';
      },
      { event: 'workflow.approved', message: `用户确认分镜（风格 ${style}），继续配音与合成`, detail: { gate: 'storyboard', style } },
    );
    void runAfterStoryboard(id).catch((error) => failWorkflow(id, error, 'voice'));
    return dto;
  }

  const dto = updateRow(
    id,
    (current) => {
      setStep(current, 'video_gate', 'done', '用户确认生成视频');
      current.status = 'rendering';
      current.current_step = 'render';
      setStep(current, 'render', 'running');
    },
    { event: 'workflow.approved', message: '用户确认生成视频，开始渲染 out.mp4', detail: { gate: 'video' } },
  );
  void runRender(id).catch((error) => failWorkflow(id, error, 'render'));
  return dto;
}

export function workflowArtifactPath(id: string, name: string): { filePath: string; mime: string } | null {
  const row = getRow(id);
  if (!row) {
    return null;
  }
  const workspace = path.join(config.workflow.rootDir, id);
  if (name === 'compare-all.jpg') {
    const filePath = path.join(workspace, 'prototypes', 'compare-all.jpg');
    return existsSync(filePath) ? { filePath, mime: 'image/jpeg' } : null;
  }
  const previewMatch = /^beat-(\d+)\.png$/.exec(name);
  if (previewMatch) {
    const index = Number(previewMatch[1]);
    if (!Number.isInteger(index) || index < 1 || index > 20) {
      return null;
    }
    const filePath = path.join(workspace, 'previews', `beat-${index}.png`);
    return existsSync(filePath) ? { filePath, mime: 'image/png' } : null;
  }
  return null;
}

export function workflowVideoPath(id: string): string | null {
  const row = getRow(id);
  if (!row) {
    return null;
  }
  const filePath = path.join(config.workflow.rootDir, id, 'out.mp4');
  return existsSync(filePath) ? filePath : null;
}

export function workflowErrorMessage(error: unknown): string {
  return errorText(error);
}
