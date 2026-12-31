export type WorkflowStatus =
  | 'queued'
  | 'running'
  | 'awaiting_storyboard'
  | 'awaiting_video'
  | 'rendering'
  | 'completed'
  | 'failed'
  | 'rejected';

export type WorkflowStepStatus = 'pending' | 'running' | 'done' | 'waiting' | 'failed' | 'skipped';

export type WorkflowStyle = 'A' | 'B' | 'C';

export interface WorkflowBeat {
  index: number;
  role: string;
  label: string;
  text: string;
  visual: string;
  instruction: string;
  audioDuration?: number;
  voiceStart?: number;
  start?: number;
  duration?: number;
}

export interface WorkflowStep {
  key: string;
  title: string;
  status: WorkflowStepStatus;
  detail?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface WorkflowArtifacts {
  compareImage?: string;
  previews?: string[];
  videoUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  sizeBytes?: number;
  audio?: Array<{ index: number; file: string; duration: number }>;
}

export interface WorkflowEvent {
  time: number;
  event: string;
  message: string;
  detail?: unknown;
}

export interface WorkflowGateInfo {
  gate: 'storyboard' | 'video';
  title: string;
  description: string;
  styleOptions?: WorkflowStyle[];
  defaultStyle?: WorkflowStyle;
}

export interface WorkflowDto {
  id: string;
  requirement: string;
  status: WorkflowStatus;
  statusLabel: string;
  currentStep: string;
  title: string;
  style: WorkflowStyle;
  beats: WorkflowBeat[];
  steps: WorkflowStep[];
  artifacts: WorkflowArtifacts;
  events: WorkflowEvent[];
  gate: WorkflowGateInfo | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowRow {
  id: string;
  requirement: string;
  status: string;
  current_step: string;
  title: string;
  style: string;
  beats_json: string;
  steps_json: string;
  artifacts_json: string;
  events_json: string;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export const WORKFLOW_STEP_DEFS: Array<{ key: string; title: string }> = [
  { key: 'script', title: '选题与分句（6 beat 脚本）' },
  { key: 'prototypes', title: '三套风格原型对比' },
  { key: 'storyboard_gate', title: '确认分镜' },
  { key: 'voice', title: '配音与 BGM / 音效' },
  { key: 'composition', title: '正式合成与抽帧校验' },
  { key: 'video_gate', title: '确认生成视频' },
  { key: 'render', title: '渲染成片' },
  { key: 'verify', title: '成片验收（ffprobe）' },
];

export const WORKFLOW_STATUS_LABELS: Record<WorkflowStatus, string> = {
  queued: '排队中',
  running: '执行中',
  awaiting_storyboard: '等待确认分镜',
  awaiting_video: '等待确认生成视频',
  rendering: '渲染中',
  completed: '已完成',
  failed: '失败',
  rejected: '已拒绝',
};

export const SCRIPT_ROLES = ['Hook', '表层含义', '反转', '用法公式', '适用人群', '收尾互动'] as const;

export function initialWorkflowSteps(): WorkflowStep[] {
  return WORKFLOW_STEP_DEFS.map((step) => ({ ...step, status: 'pending' }));
}

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toWorkflowDto(row: WorkflowRow): WorkflowDto {
  const status = row.status as WorkflowStatus;
  const style = (row.style === 'A' || row.style === 'B' ? row.style : 'C') as WorkflowStyle;
  const artifacts = parseJson<WorkflowArtifacts>(row.artifacts_json, {});
  let gate: WorkflowGateInfo | null = null;
  if (status === 'awaiting_storyboard') {
    gate = {
      gate: 'storyboard',
      title: '确认分镜',
      description: '请确认 6 beat 脚本与分镜方案，并可选择三套风格原型中的一套（默认 C）。确认后才会调用配音 API。',
      styleOptions: ['A', 'B', 'C'],
      defaultStyle: 'C',
    };
  } else if (status === 'awaiting_video') {
    gate = {
      gate: 'video',
      title: '确认生成视频',
      description: '配音、BGM 与合成页面已通过检查；确认后将本地渲染 out.mp4（不调用真实视频生成计费接口）。',
    };
  }
  return {
    id: row.id,
    requirement: row.requirement,
    status,
    statusLabel: WORKFLOW_STATUS_LABELS[status] ?? status,
    currentStep: row.current_step,
    title: row.title,
    style,
    beats: parseJson<WorkflowBeat[]>(row.beats_json, []),
    steps: parseJson<WorkflowStep[]>(row.steps_json, initialWorkflowSteps()),
    artifacts,
    events: parseJson<WorkflowEvent[]>(row.events_json, []),
    gate,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
