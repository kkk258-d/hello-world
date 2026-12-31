import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const demoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = path.join(demoRoot, "node_modules", "tsx", "dist", "cli.mjs");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-demo-e2e-"));
const dataDir = path.join(tempRoot, "data");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

const STEP_DEFS = [
  ["script", "选题与分句（6 beat 脚本）"],
  ["prototypes", "三套风格原型对比（3×3）"],
  ["storyboard_gate", "确认分镜"],
  ["voice", "百炼 TTS 配音与 BGM/音效"],
  ["composition", "正式合成与抽帧预览"],
  ["video_gate", "确认生成视频"],
  ["render", "HyperFrames 渲染 out.mp4"],
  ["verify", "ffprobe 验收"],
];

const STATUS_LABELS = {
  queued: "排队中",
  running: "执行中",
  awaiting_storyboard: "等待确认分镜",
  awaiting_video: "等待确认生成视频",
  rendering: "渲染中",
  completed: "已完成",
  failed: "失败",
  rejected: "已拒绝",
};

const BEAT_DEFS = [
  ["Hook", "先别划走", "先别划走，今天聊聊固定工作流怎么做视频。"],
  ["表层含义", "表面很简单", "很多人以为做视频就是写一段提示词然后等结果。"],
  ["反转", "其实反过来了", "真正稳定的做法是把步骤固定成工作流，再调用接口。"],
  ["用法公式", "记住三步", "先写六段脚本，再做配音合成，最后检查渲染。"],
  ["适用人群", "适合谁", "如果你想每次都稳定产出竖屏短视频，这套流程很适合。"],
  ["收尾互动", "收藏一下", "你学会了吗？记得收藏，评论区告诉我你的想法。"],
];

function createMockUpstream() {
  const state = {
    calls: [],
    paidCalls: 0,
    failQueries: false,
    workflows: new Map(),
    seq: 0,
  };

  function advance(wf) {
    if (wf.timer && Date.now() >= wf.timer.at) {
      wf.status = wf.timer.status;
      wf.updatedAt = wf.timer.at;
      wf.timer = null;
    }
  }

  function baseSteps(status) {
    return STEP_DEFS.map(([key, title]) => ({ key, title, status: "pending" }));
  }

  function applyStepStates(wf) {
    const steps = baseSteps();
    const setRange = (endKey, status) => {
      for (const step of steps) {
        if (step.key === endKey) break;
        step.status = status;
      }
    };
    const set = (key, status, detail) => {
      const step = steps.find((item) => item.key === key);
      if (step) {
        step.status = status;
        if (detail) step.detail = detail;
      }
    };
    if (wf.status === "queued") {
      setRange("script", "done");
      set("script", "pending");
    } else if (wf.status === "running" && wf.phase === "script") {
      setRange("script", "done");
      set("script", "running");
    } else if (wf.status === "awaiting_storyboard") {
      setRange("storyboard_gate", "done");
      set("storyboard_gate", "waiting");
    } else if (wf.status === "running" && wf.phase === "voice") {
      setRange("voice", "done");
      set("voice", "running");
      set("prototypes", "done", "已生成三套风格对比图");
    } else if (wf.status === "awaiting_video") {
      setRange("video_gate", "done");
      set("video_gate", "waiting");
      set("voice", "done", "6 段配音 + BGM/音效");
      set("composition", "done", "HyperFrames check 通过，6 张抽帧预览");
    } else if (wf.status === "rendering") {
      setRange("render", "done");
      set("render", "running");
    } else if (wf.status === "completed") {
      for (const step of steps) step.status = "done";
      set("verify", "done", "1080×1920 · 28.80s · 含音频流");
    } else if (wf.status === "rejected") {
      setRange(wf.rejectGate === "video" ? "video_gate" : "storyboard_gate", "done");
      set(wf.rejectGate === "video" ? "video_gate" : "storyboard_gate", "failed", wf.error);
      for (const step of steps) {
        if (step.status === "pending") step.status = "skipped";
      }
    }
    return steps;
  }

  function workflowDto(wf) {
    advance(wf);
    const artifacts = {};
    if (wf.status === "awaiting_storyboard" || wf.status === "running" || wf.status === "awaiting_video" || wf.status === "rendering" || wf.status === "completed") {
      artifacts.compareImage = `${wf.mockBase}/api/workflows/${wf.id}/artifacts/compare-all.jpg`;
    }
    if (wf.status === "awaiting_video" || wf.status === "rendering" || wf.status === "completed") {
      artifacts.previews = Array.from({ length: 6 }, (_, i) => `${wf.mockBase}/api/workflows/${wf.id}/artifacts/beat-${i + 1}.png`);
      artifacts.audio = Array.from({ length: 6 }, (_, i) => ({ index: i + 1, file: `voice-${i + 1}.wav`, duration: 1.6 }));
      artifacts.durationSec = 28.8;
    }
    if (wf.status === "completed") {
      artifacts.videoUrl = `${wf.mockBase}/api/workflows/${wf.id}/video`;
      artifacts.width = 1080;
      artifacts.height = 1920;
      artifacts.sizeBytes = 2411724;
    }
    let gate = null;
    if (wf.status === "awaiting_storyboard") {
      gate = {
        gate: "storyboard",
        title: "确认分镜",
        description: "请确认 6 beat 脚本与三套风格原型，确认后才会调用真实 TTS 与本地合成。",
        styleOptions: ["A", "B", "C"],
        defaultStyle: wf.style,
      };
    } else if (wf.status === "awaiting_video") {
      gate = {
        gate: "video",
        title: "确认生成视频",
        description: "请查看抽帧预览，确认后开始本地 HyperFrames 渲染 out.mp4。",
      };
    }
    return {
      id: wf.id,
      requirement: wf.requirement,
      status: wf.status,
      statusLabel: STATUS_LABELS[wf.status] ?? wf.status,
      currentStep:
        wf.status === "awaiting_storyboard"
          ? "storyboard_gate"
          : wf.status === "awaiting_video"
            ? "video_gate"
            : wf.status === "completed"
              ? ""
              : wf.status,
      title: wf.title,
      style: wf.style,
      beats: wf.beats,
      steps: applyStepStates(wf),
      artifacts,
      events: wf.events,
      gate,
      error: wf.error,
      createdAt: wf.createdAt,
      updatedAt: wf.updatedAt,
    };
  }

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawBody = await readBody(req);
      let parsedBody = null;
      if (rawBody.trim() !== "") {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = null;
        }
      }
      state.calls.push({ method: req.method, path: url.pathname, search: url.search, body: parsedBody });

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, service: "mock-video-agent", workflowApi: true, bailianKeyConfigured: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/assets") {
        sendJson(res, 200, {
          assets: [
            {
              id: "asset-1",
              originalName: "coffee.jpg",
              kind: "image",
              mime: "image/jpeg",
              sizeBytes: 204800,
              url: "/api/assets/asset-1",
              createdAt: 1700000000000,
            },
          ],
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/workflows") {
        if (state.failQueries) {
          sendJson(res, 500, { error: { code: "MOCK_QUERY_FAIL", message: "模拟查询失败：数据库只读" } });
          return;
        }
        const workflows = [...state.workflows.values()]
          .sort((a, b) => b.createdAt - a.createdAt)
          .map(workflowDto);
        sendJson(res, 200, { workflows });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/workflows") {
        const requirement = parsedBody && typeof parsedBody.requirement === "string" ? parsedBody.requirement.trim() : "";
        if (requirement === "触发上游失败") {
          sendJson(res, 502, { error: { code: "MOCK_START_FAIL", message: "模拟上游真实错误：创建工作流失败" } });
          return;
        }
        if (requirement === "") {
          sendJson(res, 400, { error: { code: "EMPTY_REQUIREMENT", message: "需求不能为空" } });
          return;
        }
        state.seq += 1;
        const now = Date.now();
        const id = `wf-mock-${state.seq}`;
        const wf = {
          id,
          mockBase: `http://127.0.0.1:${server.address().port}`,
          requirement,
          title: `Mock 工作流 ${state.seq}`,
          style: parsedBody && ["A", "B", "C"].includes(parsedBody.style) ? parsedBody.style : "C",
          status: "queued",
          phase: "script",
          rejectGate: null,
          beats: BEAT_DEFS.map(([role, label, text], index) => ({
            index: index + 1,
            role,
            label,
            text,
            visual: `镜头 ${index + 1}：${label}`,
            instruction: "自然口语，节奏清晰",
          })),
          events: [],
          error: null,
          createdAt: now,
          updatedAt: now,
          timer: { at: now + 80, status: "awaiting_storyboard" },
          approvals: [],
          ttsStarted: false,
          renderStarted: false,
        };
        state.workflows.set(id, wf);
        sendJson(res, 201, { workflow: workflowDto(wf) });
        return;
      }
      const approveMatch = /^\/api\/workflows\/([^/]+)\/approve$/.exec(url.pathname);
      if (req.method === "POST" && approveMatch) {
        const id = decodeURIComponent(approveMatch[1]);
        const wf = state.workflows.get(id);
        if (!wf) {
          sendJson(res, 404, { error: { code: "WORKFLOW_NOT_FOUND", message: `工作流不存在：${id}` } });
          return;
        }
        advance(wf);
        const gate = parsedBody && typeof parsedBody.gate === "string" ? parsedBody.gate : "";
        const allow = parsedBody && typeof parsedBody.allow === "boolean" ? parsedBody.allow : null;
        const reason = parsedBody && typeof parsedBody.reason === "string" ? parsedBody.reason : "";
        if (allow === null || !["storyboard", "video"].includes(gate)) {
          sendJson(res, 400, { error: { code: "INVALID_DECISION", message: "gate 或 allow 参数无效" } });
          return;
        }
        const expectedGate =
          wf.status === "awaiting_storyboard" ? "storyboard" : wf.status === "awaiting_video" ? "video" : null;
        if (expectedGate === null) {
          sendJson(res, 409, { error: { code: "WORKFLOW_NOT_WAITING", message: `工作流 ${id} 当前不在等待确认状态：${wf.status}` } });
          return;
        }
        if (gate !== expectedGate) {
          sendJson(res, 409, { error: { code: "WORKFLOW_GATE_MISMATCH", message: `确认闸门不匹配：期望 ${expectedGate}，收到 ${gate}` } });
          return;
        }
        wf.approvals.push({ gate, allow, style: parsedBody.style ?? null, reason });
        const now = Date.now();
        if (!allow) {
          wf.status = "rejected";
          wf.rejectGate = gate;
          wf.error = `用户拒绝：${reason || "未填写原因"}`;
          wf.updatedAt = now;
          wf.timer = null;
          wf.events.push({ time: now, event: "workflow.rejected", message: wf.error });
          sendJson(res, 202, { workflow: workflowDto(wf) });
          return;
        }
        if (gate === "storyboard") {
          if (parsedBody && ["A", "B", "C"].includes(parsedBody.style)) wf.style = parsedBody.style;
          wf.status = "running";
          wf.phase = "voice";
          wf.ttsStarted = true;
          wf.updatedAt = now;
          wf.events.push({ time: now, event: "workflow.approved", message: "用户已确认分镜，开始调用 TTS 与本地合成" });
          wf.timer = { at: now + 100, status: "awaiting_video" };
          sendJson(res, 202, { workflow: workflowDto(wf) });
          return;
        }
        wf.status = "rendering";
        wf.phase = "render";
        wf.renderStarted = true;
        wf.updatedAt = now;
        wf.events.push({ time: now, event: "workflow.approved", message: "用户已确认生成视频，开始本地 HyperFrames 渲染" });
        wf.timer = { at: now + 120, status: "completed" };
        sendJson(res, 202, { workflow: workflowDto(wf) });
        return;
      }
      const wfMatch = /^\/api\/workflows\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && wfMatch) {
        const id = decodeURIComponent(wfMatch[1]);
        const wf = state.workflows.get(id);
        if (!wf) {
          sendJson(res, 404, { error: { code: "WORKFLOW_NOT_FOUND", message: `工作流不存在：${id}` } });
          return;
        }
        sendJson(res, 200, { workflow: workflowDto(wf) });
        return;
      }
      if (req.method === "GET" && /^\/api\/workflows\/[^/]+\/artifacts\/[^/]+$/.test(url.pathname)) {
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        res.end(png);
        return;
      }
      if (req.method === "GET" && /^\/api\/workflows\/[^/]+\/video$/.test(url.pathname)) {
        res.writeHead(200, { "content-type": "video/mp4", "content-length": "7" });
        res.end("FAKEMP4");
        return;
      }
      if (req.method === "POST" && (/^\/api\/storyboards\/[^/]+\/confirm$/.test(url.pathname) || /^\/api\/video-tasks\/[^/]+\/retry$/.test(url.pathname))) {
        state.paidCalls += 1;
        sendJson(res, 500, { error: { code: "UNEXPECTED_PAID_CALL", message: "测试失败：Demo 不应调用百炼视频生成计费接口" } });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/video-tasks") {
        state.paidCalls += 1;
        sendJson(res, 500, { error: { code: "UNEXPECTED_LEGACY_CALL", message: "测试失败：新工作流不应再调用旧的 video-tasks 接口" } });
        return;
      }
      sendJson(res, 404, { error: { code: "MOCK_NOT_FOUND", message: `mock 未实现：${req.method} ${url.pathname}` } });
    } catch (error) {
      sendJson(res, 500, { error: { code: "MOCK_INTERNAL", message: String(error && error.stack ? error.stack : error) } });
    }
  });

  return { server, state };
}

function startDemo({ dir, port, upstreamBaseUrl }) {
  const child = spawn(process.execPath, [tsxCli, path.join(demoRoot, "src", "server.ts")], {
    cwd: demoRoot,
    env: {
      ...process.env,
      PI_DEMO_HOST: "127.0.0.1",
      PI_DEMO_PORT: String(port),
      PI_DEMO_DATA_DIR: dir,
      VIDEO_AGENT_BASE_URL: upstreamBaseUrl,
      PI_DEMO_APPROVAL_TTL_MS: "600000",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.output = "";
  const append = (chunk) => {
    child.output = (child.output + chunk.toString("utf8")).slice(-16000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  return child;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 30000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Demo 进程提前退出（code=${child.exitCode}, signal=${child.signalCode}）\n--- 子进程输出 ---\n${child.output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`等待 Demo 启动超时：${lastError ? lastError.message : "unknown"}\n--- 子进程输出 ---\n${child.output}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish();
    }, 5000);
    child.once("exit", finish);
    try {
      child.kill();
    } catch {
      finish();
    }
  });
  await sleep(250);
}

async function getJson(baseUrl, apiPath) {
  const response = await fetch(`${baseUrl}${apiPath}`);
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: response.status, data, text };
}

async function postJson(baseUrl, apiPath, body) {
  const response = await fetch(`${baseUrl}${apiPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: response.status, data, text };
}

async function waitForState(baseUrl, predicate, description, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const { status, data } = await getJson(baseUrl, "/api/state");
    if (status === 200 && data) {
      last = data;
      try {
        if (await predicate(data)) return data;
      } catch {
        // 继续等待
      }
    }
    await sleep(100);
  }
  const summary = last
    ? {
        busy: last.busy,
        stages: last.stages,
        pendingApprovals: last.pendingApprovals,
        runFailure: last.runFailure,
        latestWorkflow: last.latestWorkflow,
        messageCount: last.messages?.length,
        lastAssistant: [...(last.messages ?? [])].reverse().find((m) => m.role === "assistant"),
      }
    : null;
  throw new Error(`等待状态超时：${description}\n最后状态摘要：${JSON.stringify(summary, null, 2)}`);
}

async function fetchLogs(baseUrl, limit = 800) {
  const { status, data } = await getJson(baseUrl, `/api/logs?limit=${limit}`);
  assert.equal(status, 200, "GET /api/logs 应返回 200");
  assert.ok(Array.isArray(data.logs), "logs 应为数组");
  return data.logs;
}

function lastAssistantText(state) {
  const assistant = [...state.messages].reverse().find((message) => message.role === "assistant" && message.text);
  return assistant ? assistant.text : "";
}

async function main() {
  const passed = [];
  const step = async (name, fn) => {
    await fn();
    passed.push(name);
    console.log(`✓ ${name}`);
  };

  const mock = createMockUpstream();
  await new Promise((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  const mockBase = `http://127.0.0.1:${mock.server.address().port}`;

  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  let childB = null;

  try {
    await step("1. 启动 Demo（临时目录/端口），页面、健康检查与初始状态正确", async () => {
      child = startDemo({ dir: dataDir, port, upstreamBaseUrl: mockBase });
      const health = await waitForHealth(base, child);
      assert.equal(health.ok, true);
      assert.equal(health.service, "pi-demo");
      assert.equal(health.realVideoCallsEnabled, false);
      assert.equal(health.model.scripted, true);
      assert.ok(String(health.pipeline).includes("hf-short-video-pipeline"));
      const page = await fetch(`${base}/`);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes("Pi 视频 Agent 工作流 Demo"));
      assert.ok(html.includes("两个确认停点"));
      const { status, data: state } = await getJson(base, "/api/state");
      assert.equal(status, 200);
      assert.equal(state.messages.length, 0);
      assert.equal(state.latestWorkflow, null);
      assert.equal(state.pendingApprovals.length, 0);
      assert.equal(state.realVideoCallsEnabled, false);
      assert.ok(String(state.pipeline).includes("hf-short-video-pipeline"));
      assert.deepEqual(
        state.stages.map((item) => item.status),
        ["pending", "pending", "pending", "pending", "pending"],
      );
    });

    await step("2. 第一确认停点：启动工作流生成 6 beat 脚本与三套风格原型后停下等待", async () => {
      const res = await postJson(base, "/api/messages", {
        message: "做一个讲固定工作流做短视频的梗指南",
        requestId: "e2e-happy",
      });
      assert.equal(res.status, 202);
      const state = await waitForState(
        base,
        (s) => s.pendingApprovals.some((item) => item.name === "confirm_storyboard"),
        "等待确认分镜停点",
      );
      assert.equal(state.latestWorkflow.id, "wf-mock-1");
      assert.equal(state.latestWorkflow.status, "awaiting_storyboard");
      assert.equal(state.latestWorkflow.beats.length, 6);
      assert.ok(state.latestWorkflow.artifacts.compareImage.includes("/artifacts/compare-all.jpg"));
      assert.equal(state.latestWorkflow.gate.gate, "storyboard");
      assert.equal(state.storyboardConfirmed, false);
      assert.equal(state.videoConfirmed, false);
      assert.equal(state.pendingApprovals.length, 1);
      assert.equal(state.pendingApprovals[0].label, "确认分镜");
      assert.equal(state.pendingApprovals[0].workflowId, "wf-mock-1");
      const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
      assert.equal(stageMap.analyze_assets, "done");
      assert.equal(stageMap.start_workflow, "done");
      assert.equal(stageMap.confirm_storyboard, "waiting");
      assert.equal(stageMap.confirm_video_generation, "pending");
      assert.equal(stageMap.query_workflows, "pending");
      const wf = mock.state.workflows.get("wf-mock-1");
      assert.ok(wf);
      assert.equal(wf.approvals.length, 0);
      assert.equal(wf.ttsStarted, false);
      assert.equal(wf.renderStarted, false);
      assert.equal(mock.state.paidCalls, 0);
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "gate.waiting" && entry.tool === "confirm_storyboard"));
      assert.ok(logs.some((entry) => entry.event === "tool.success" && entry.tool === "start_workflow"));
      assert.ok(logs.some((entry) => entry.event === "upstream.request.success"));
    });

    await step("3. 确认分镜：真实调用上游 approve(storyboard)，等待 TTS/合成完成进入第二停点", async () => {
      const before = await waitForState(base, (s) => s.pendingApprovals.length === 1, "读取确认分镜 taskId");
      const taskId = before.pendingApprovals[0].taskId;
      const approve = await postJson(base, `/api/approvals/${taskId}`, { allow: true, reason: "确认分镜" });
      assert.equal(approve.status, 200);
      const state = await waitForState(
        base,
        (s) => s.pendingApprovals.some((item) => item.name === "confirm_video_generation"),
        "等待确认生成视频停点",
      );
      assert.equal(state.storyboardConfirmed, true);
      assert.equal(state.videoConfirmed, false);
      assert.equal(state.latestWorkflow.status, "awaiting_video");
      assert.equal(state.latestWorkflow.style, "C");
      assert.equal(state.latestWorkflow.artifacts.previews.length, 6);
      assert.equal(state.latestWorkflow.artifacts.audio.length, 6);
      assert.equal(state.latestWorkflow.artifacts.durationSec, 28.8);
      assert.equal(state.latestWorkflow.gate.gate, "video");
      const videoApproval = state.pendingApprovals.find((item) => item.name === "confirm_video_generation");
      assert.ok(videoApproval);
      assert.equal(videoApproval.label, "确认生成视频");
      const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
      assert.equal(stageMap.confirm_storyboard, "done");
      assert.equal(stageMap.confirm_video_generation, "waiting");
      const wf = mock.state.workflows.get("wf-mock-1");
      assert.equal(wf.ttsStarted, true);
      assert.equal(wf.renderStarted, false);
      assert.deepEqual(wf.approvals[0].gate, "storyboard");
      assert.equal(wf.approvals[0].allow, true);
      assert.equal(wf.approvals[0].style, "C");
      assert.equal(wf.approvals.length, 1);
      assert.equal(mock.state.paidCalls, 0);
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "approval.upstream_sent" && entry.tool === "confirm_storyboard"));
      assert.ok(logs.some((entry) => entry.event === "tool.success" && entry.tool === "confirm_storyboard"));
      assert.ok(logs.some((entry) => entry.event === "workflow.status_changed" && entry.status === "awaiting_video"));
    });

    await step("4. 确认生成视频：真实调用上游 approve(video)，轮询到完成并查询工作流", async () => {
      const state = await waitForState(base, (s) => s.pendingApprovals.length === 1, "读取确认生成视频 taskId");
      const taskId = state.pendingApprovals[0].taskId;
      assert.equal(state.pendingApprovals[0].name, "confirm_video_generation");
      const approve = await postJson(base, `/api/approvals/${taskId}`, { allow: true, reason: "确认生成视频" });
      assert.equal(approve.status, 200);
      const finalState = await waitForState(
        base,
        (s) =>
          s.busy === false &&
          s.pendingApprovals.length === 0 &&
          s.videoConfirmed === true &&
          s.workflowsQueried === true &&
          lastAssistantText(s).includes("工作流完成"),
        "等待渲染、验收、查询工作流与最终回复",
        40000,
      );
      assert.equal(finalState.latestWorkflow.status, "completed");
      assert.ok(finalState.latestWorkflow.artifacts.videoUrl.includes("/api/workflows/wf-mock-1/video"));
      assert.equal(finalState.latestWorkflow.artifacts.width, 1080);
      assert.equal(finalState.latestWorkflow.artifacts.height, 1920);
      assert.equal(finalState.latestWorkflow.artifacts.durationSec, 28.8);
      assert.ok(finalState.latestWorkflow.artifacts.sizeBytes > 0);
      assert.equal(finalState.workflowsQueried, true);
      assert.equal(finalState.workflows.length >= 1, true);
      assert.equal(finalState.stages.every((item) => item.status === "done"), true);
      const wf = mock.state.workflows.get("wf-mock-1");
      assert.equal(wf.status, "completed");
      assert.equal(wf.renderStarted, true);
      assert.equal(wf.approvals.length, 2);
      assert.equal(wf.approvals[1].gate, "video");
      assert.equal(wf.approvals[1].allow, true);
      assert.equal(mock.state.paidCalls, 0);
      const finalText = lastAssistantText(finalState);
      assert.ok(finalText.includes("1080×1920"));
      assert.ok(finalText.includes("HyperFrames"));
      assert.ok(finalText.includes("查询工作流"));
      const toolNames = finalState.messages.filter((m) => m.role === "tool").map((m) => m.tool.name);
      for (const name of ["analyze_assets", "start_workflow", "confirm_storyboard", "confirm_video_generation", "query_workflows"]) {
        assert.ok(toolNames.includes(name), `应包含工具 ${name}`);
      }
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "approval.upstream_sent" && entry.tool === "confirm_video_generation"));
      assert.ok(logs.some((entry) => entry.event === "tool.success" && entry.tool === "confirm_video_generation"));
      assert.ok(logs.some((entry) => entry.event === "tool.success" && entry.tool === "query_workflows"));
      assert.ok(logs.some((entry) => entry.event === "run.ended" && entry.kind === "answered"));
    });

    await step("5. 重启 Demo（同一数据目录）后刷新恢复：消息、工作流与日志均可恢复", async () => {
      const before = (await getJson(base, "/api/state")).data;
      await stopChild(child);
      child = null;
      childB = startDemo({ dir: dataDir, port, upstreamBaseUrl: mockBase });
      const health = await waitForHealth(base, childB);
      assert.equal(health.ok, true);
      const after = await waitForState(
        base,
        (s) => s.latestWorkflow && s.latestWorkflow.id === "wf-mock-1" && s.messages.length >= before.messages.length,
        "重启后恢复状态",
      );
      assert.equal(after.latestWorkflow.status, "completed");
      assert.ok(after.latestWorkflow.artifacts.videoUrl.includes("/api/workflows/wf-mock-1/video"));
      assert.equal(after.videoConfirmed, true);
      assert.equal(after.workflowsQueried, true);
      assert.equal(after.workflows.length >= 1, true);
      assert.equal(after.pendingApprovals.length, 0);
      assert.equal(lastAssistantText(after), lastAssistantText(before));
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "session.restored" && entry.latestWorkflowId === "wf-mock-1"));
    });

    await step("6. 查询工作流意图：只读查询最近工作流列表", async () => {
      const res = await postJson(base, "/api/messages", { message: "查询工作流", requestId: "e2e-query" });
      assert.equal(res.status, 202);
      const state = await waitForState(
        base,
        (s) => s.busy === false && s.workflowsQueried === true && lastAssistantText(s).includes("查询工作流完成"),
        "等待查询工作流回复",
      );
      assert.ok(lastAssistantText(state).includes("wf-mock-1"));
      assert.equal(state.workflowsError, null);
      assert.ok(state.workflows.some((item) => item.id === "wf-mock-1"));
      const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
      assert.equal(stageMap.query_workflows, "done");
      assert.equal(stageMap.confirm_storyboard, "pending");
      assert.ok(mock.state.calls.some((call) => call.method === "GET" && call.path === "/api/workflows" && call.search.includes("limit=10")));
      assert.equal(mock.state.paidCalls, 0);
    });

    await step("7. 第一停点拒绝：同步终止上游工作流（allow=false），不进入 TTS/合成/渲染", async () => {
      const res = await postJson(base, "/api/messages", { message: "做一个会被拒绝分镜的视频", requestId: "e2e-reject" });
      assert.equal(res.status, 202);
      const waiting = await waitForState(
        base,
        (s) => s.pendingApprovals.some((item) => item.name === "confirm_storyboard"),
        "等待确认分镜停点（拒绝场景）",
      );
      const taskId = waiting.pendingApprovals[0].taskId;
      const approve = await postJson(base, `/api/approvals/${taskId}`, { allow: false, reason: "风格不合适" });
      assert.equal(approve.status, 200);
      const state = await waitForState(
        base,
        (s) => s.busy === false && s.pendingApprovals.length === 0 && lastAssistantText(s).includes("分镜未确认"),
        "等待拒绝后的最终回复",
      );
      assert.ok(lastAssistantText(state).includes("用户拒绝：风格不合适"));
      assert.equal(state.storyboardConfirmed, false);
      assert.equal(state.latestWorkflow.status, "rejected");
      assert.equal(state.latestWorkflow.statusLabel, "已拒绝");
      assert.ok(state.latestWorkflow.error.includes("用户拒绝：风格不合适"));
      const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
      assert.equal(stageMap.confirm_storyboard, "error");
      assert.equal(stageMap.confirm_video_generation, "pending");
      const wf = mock.state.workflows.get("wf-mock-2");
      assert.equal(wf.status, "rejected");
      assert.equal(wf.ttsStarted, false);
      assert.equal(wf.renderStarted, false);
      assert.equal(wf.approvals.length, 1);
      assert.equal(wf.approvals[0].gate, "storyboard");
      assert.equal(wf.approvals[0].allow, false);
      assert.equal(wf.approvals[0].reason, "风格不合适");
      assert.equal(mock.state.paidCalls, 0);
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "gate.denied" && entry.tool === "confirm_storyboard"));
      assert.ok(logs.some((entry) => entry.event === "gate.upstream_rejected" && entry.workflowId === "wf-mock-2"));
    });

    await step("8. 上游真实错误透传：启动工作流失败时停止并输出 HTTP 502 真实信息", async () => {
      const res = await postJson(base, "/api/messages", { message: "触发上游失败", requestId: "e2e-upstream-fail" });
      assert.equal(res.status, 202);
      const state = await waitForState(
        base,
        (s) => s.busy === false && s.pendingApprovals.length === 0 && lastAssistantText(s).includes("启动工作流失败"),
        "等待上游失败回复",
      );
      const text = lastAssistantText(state);
      assert.ok(text.includes("模拟上游真实错误：创建工作流失败"));
      assert.ok(text.includes("502"));
      assert.equal(state.runFailure, null);
      const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
      assert.equal(stageMap.analyze_assets, "done");
      assert.equal(stageMap.start_workflow, "error");
      assert.equal(stageMap.confirm_storyboard, "pending");
      const logs = await fetchLogs(base);
      assert.ok(logs.some((entry) => entry.event === "upstream.request.failed" && entry.status === 502));
      assert.ok(logs.some((entry) => entry.event === "tool.failed" && entry.tool === "start_workflow"));
    });

    await step("9. 查询失败透传：返回真实 HTTP 500 错误且不伪造结果", async () => {
      mock.state.failQueries = true;
      try {
        const res = await postJson(base, "/api/messages", { message: "查询工作流", requestId: "e2e-query-fail" });
        assert.equal(res.status, 202);
        const state = await waitForState(
          base,
          (s) => s.busy === false && lastAssistantText(s).includes("查询工作流失败"),
          "等待查询失败回复",
        );
        const text = lastAssistantText(state);
        assert.ok(text.includes("模拟查询失败：数据库只读"));
        assert.ok(text.includes("500"));
        assert.ok(state.workflowsError.includes("模拟查询失败：数据库只读"));
        assert.equal(state.workflows.length, 0);
        const stageMap = Object.fromEntries(state.stages.map((item) => [item.key, item.status]));
        assert.equal(stageMap.query_workflows, "error");
      } finally {
        mock.state.failQueries = false;
      }
    });

    await step("10. HTTP 参数校验：空需求、非法审批参数与不存在接口返回真实错误", async () => {
      const empty = await postJson(base, "/api/messages", { message: "   ", requestId: "e2e-empty" });
      assert.equal(empty.status, 400);
      assert.equal(empty.data.error.code, "EMPTY_MESSAGE");
      assert.ok(empty.data.error.message.includes("请输入需求内容"));

      const badApproval = await postJson(base, "/api/approvals/999999", { allow: "yes" });
      assert.equal(badApproval.status, 400);
      assert.equal(badApproval.data.error.code, "INVALID_ALLOW");

      const notPending = await postJson(base, "/api/approvals/999999", { allow: true });
      assert.equal(notPending.status, 409);
      assert.equal(notPending.data.error.code, "APPROVAL_NOT_PENDING");

      const notFound = await getJson(base, "/api/not-exist");
      assert.equal(notFound.status, 404);
      assert.equal(notFound.data.error.code, "NOT_FOUND");
    });

    await step("11. 全程未调用百炼视频生成计费接口、未调用旧 storyboard/video-tasks 接口、未自动扣费", async () => {
      assert.equal(mock.state.paidCalls, 0);
      assert.ok(!mock.state.calls.some((call) => call.path.endsWith("/confirm")));
      assert.ok(!mock.state.calls.some((call) => call.path.endsWith("/retry")));
      assert.ok(!mock.state.calls.some((call) => call.path === "/api/video-tasks"));
      assert.ok(!mock.state.calls.some((call) => call.path === "/api/storyboards/generate"));
      const state = (await getJson(base, "/api/state")).data;
      assert.equal(state.realVideoCallsEnabled, false);
      const health = (await getJson(base, "/api/health")).data;
      assert.equal(health.realVideoCallsEnabled, false);
    });

    console.log(`\n全部通过：${passed.length} 项`);
  } catch (error) {
    console.error(`\n测试失败：${error instanceof Error ? error.message : String(error)}`);
    if (child && child.output) console.error(`\n--- Demo 子进程输出（最后部分） ---\n${child.output}`);
    if (childB && childB.output) console.error(`\n--- 第二个 Demo 子进程输出（最后部分） ---\n${childB.output}`);
    process.exitCode = 1;
  } finally {
    await stopChild(child);
    await stopChild(childB);
    await new Promise((resolve) => mock.server.close(() => resolve()));
    await sleep(300);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch (error) {
      console.error(`清理临时目录失败（${tempRoot}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

await main();
