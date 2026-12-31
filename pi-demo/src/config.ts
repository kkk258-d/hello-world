import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parsePort(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === "" ? 3100 : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`PI_DEMO_PORT 无效：${JSON.stringify(raw)}（必须是 1-65535 的整数）`);
  }
  return value;
}

function parseBaseUrl(raw: string | undefined): string {
  const value = (raw === undefined || raw.trim() === "" ? "http://127.0.0.1:3000" : raw.trim()).replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new Error(
      `VIDEO_AGENT_BASE_URL 无效：${JSON.stringify(raw)}（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`VIDEO_AGENT_BASE_URL 只支持 http/https：${JSON.stringify(raw)}`);
  }
  return value;
}

const dataDir = process.env.PI_DEMO_DATA_DIR?.trim()
  ? path.resolve(process.env.PI_DEMO_DATA_DIR)
  : path.join(rootDir, "data");

export const config = {
  rootDir,
  dataDir,
  dbPath: path.join(dataDir, "pi-session.sqlite"),
  logFile: path.join(dataDir, "logs", "pi-demo.log"),
  publicDir: path.join(rootDir, "public"),
  host: process.env.PI_DEMO_HOST?.trim() || "127.0.0.1",
  port: parsePort(process.env.PI_DEMO_PORT),
  videoAgentBaseUrl: parseBaseUrl(process.env.VIDEO_AGENT_BASE_URL),
  upstreamTimeoutMs: 15_000,
  workflowWaitMs: 10 * 60 * 1000,
  renderWaitMs: 15 * 60 * 1000,
  approvalTtlMs: 24 * 60 * 60 * 1000,
  modelProvider: "demo",
  modelId: "demo-planner",
  maxTurns: 20,
  nodeVersionRequirement: ">=22.19.0",
} as const;

export const MODEL_REF = {
  provider: config.modelProvider,
  modelId: config.modelId,
} as const;
