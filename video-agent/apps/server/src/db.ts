import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config';

mkdirSync(path.dirname(config.databasePath), { recursive: true });

export const db = new DatabaseSync(config.databasePath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    original_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('image', 'video', 'audio')),
    mime TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    asset_ids TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('streaming', 'completed', 'failed')),
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);

  CREATE TABLE IF NOT EXISTS storyboards (
    id TEXT PRIMARY KEY,
    requirement TEXT NOT NULL,
    title TEXT NOT NULL,
    script TEXT NOT NULL,
    shots_json TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'model',
    model TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_storyboards_created_at ON storyboards(created_at);

  CREATE TABLE IF NOT EXISTS video_tasks (
    id TEXT PRIMARY KEY,
    storyboard_id TEXT NOT NULL,
    shot_id TEXT NOT NULL,
    shot_index INTEGER NOT NULL,
    shot_title TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    negative_prompt TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 5,
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    model TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'bailian',
    provider_task_id TEXT,
    request_id TEXT,
    status TEXT NOT NULL DEFAULT 'submitting',
    progress INTEGER NOT NULL DEFAULT 0,
    video_url TEXT,
    error_code TEXT,
    error_message TEXT,
    error_source TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    idempotency_key TEXT NOT NULL UNIQUE,
    poll_count INTEGER NOT NULL DEFAULT 0,
    poll_errors INTEGER NOT NULL DEFAULT 0,
    last_polled_at INTEGER,
    last_poll_error TEXT,
    submitted_at INTEGER,
    completed_at INTEGER,
    usage_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_video_tasks_storyboard ON video_tasks(storyboard_id);
  CREATE INDEX IF NOT EXISTS idx_video_tasks_status ON video_tasks(status);

  CREATE TABLE IF NOT EXISTS compositions (
    id TEXT PRIMARY KEY,
    storyboard_id TEXT NOT NULL,
    storyboard_title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued',
    phase TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    width INTEGER NOT NULL DEFAULT 1280,
    height INTEGER NOT NULL DEFAULT 720,
    subtitles_enabled INTEGER NOT NULL DEFAULT 1,
    transition TEXT NOT NULL DEFAULT 'fade',
    music_asset_id TEXT,
    music_name TEXT,
    allow_partial INTEGER NOT NULL DEFAULT 0,
    shots_json TEXT NOT NULL DEFAULT '[]',
    duration_sec REAL,
    file_size INTEGER,
    output_path TEXT,
    error_code TEXT,
    error_message TEXT,
    log_text TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_compositions_storyboard ON compositions(storyboard_id);
  CREATE INDEX IF NOT EXISTS idx_compositions_status ON compositions(status);

  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    requirement TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    current_step TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT 'C',
    beats_json TEXT NOT NULL DEFAULT '[]',
    steps_json TEXT NOT NULL DEFAULT '[]',
    artifacts_json TEXT NOT NULL DEFAULT '{}',
    events_json TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_workflows_created_at ON workflows(created_at);
`);

const now = Date.now();
const upsertMeta = db.prepare(`
  INSERT INTO app_meta (key, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);

upsertMeta.run('schema_version', '5', now);
upsertMeta.run('last_started_at', new Date(now).toISOString(), now);

// 服务重启时，正在执行中的工作流无法继续，标记为失败并保留等待确认的停点
db.prepare(
  "UPDATE workflows SET status = 'failed', error = ?, updated_at = ? WHERE status IN ('queued', 'running', 'rendering')",
).run('服务重启，工作流执行中断，请重新发起', now);

// 服务重启时，上次仍在流式输出的回复无法继续，标记为失败以便前端正确展示
db.prepare("UPDATE messages SET status = 'failed', error = ?, updated_at = ? WHERE status = 'streaming'").run(
  '服务重启，回复中断',
  now,
);

export interface DbStatus {
  connected: boolean;
  path: string;
  sqliteVersion: string;
  schemaVersion: string;
}

export function checkDb(): DbStatus {
  const ping = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
  const sqliteRow = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
  const metaRow = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as
    | { value: string }
    | undefined;

  return {
    connected: ping?.ok === 1,
    path: config.databasePath,
    sqliteVersion: sqliteRow.version,
    schemaVersion: metaRow?.value ?? 'unknown',
  };
}
