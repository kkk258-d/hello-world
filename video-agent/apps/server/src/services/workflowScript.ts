import { config } from '../config';
import { SCRIPT_ROLES, type WorkflowBeat } from './workflowTypes';

export interface GeneratedScript {
  title: string;
  beats: WorkflowBeat[];
  source: 'model' | 'fallback';
  model?: string;
}

const SYSTEM_PROMPT = `你是竖屏梗指南短视频的编剧，严格输出 JSON。结构参考 hf-short-video-pipeline 技能：
- 必须是 6 个 beat，依次对应 Hook（钩子）、表层含义、反转、用法公式、适用人群、收尾互动。
- 每个 beat 文案口语化、短句、适合配音，单条 18-55 个汉字。
- 不要输出 Markdown，不要输出解释，只输出 JSON 对象：
{"title":"不超过12字","beats":[{"role":"Hook","label":"小标题","text":"口播文案","visual":"画面建议","instruction":"TTS 语气指令，30字以内"}]}
其中 role 必须严格使用：Hook、表层含义、反转、用法公式、适用人群、收尾互动。`;

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error(`脚本模型返回内容不是 JSON：${raw.slice(0, 300)}`);
  }
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`脚本模型返回 JSON 解析失败：${message}；原始内容：${raw.slice(0, 300)}`);
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function extractContent(data: unknown): string {
  const choices = (data as { choices?: unknown })?.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error(`百炼文本模型未返回 choices：${JSON.stringify(data).slice(0, 300)}`);
  }
  const message = (choices[0] as { message?: { content?: unknown } })?.message;
  const content = message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : asString((part as { text?: unknown })?.text)))
      .join('');
  }
  throw new Error(`百炼文本模型返回的 content 格式无法识别：${JSON.stringify(content).slice(0, 200)}`);
}

function fallbackScript(requirement: string): GeneratedScript {
  const topic = requirement.replace(/\s+/g, ' ').trim().slice(0, 26) || '这个主题';
  const title = topic.length > 12 ? topic.slice(0, 12) : topic;
  const beats: WorkflowBeat[] = [
    {
      index: 1,
      role: SCRIPT_ROLES[0],
      label: '先别划走',
      text: `今天聊聊：${topic}。`,
      visual: '大字标题 + 强对比背景',
      instruction: '语速稍快，像开场抛钩子，带一点神秘感',
    },
    {
      index: 2,
      role: SCRIPT_ROLES[1],
      label: '表面是这样',
      text: `很多人对“${topic}”的理解，只停留在表面。`,
      visual: '手机信息流卡片，关键词高亮',
      instruction: '平稳解释，像朋友聊天',
    },
    {
      index: 3,
      role: SCRIPT_ROLES[2],
      label: '其实反过来了',
      text: '但真正决定效果的，往往不是表面看到的那些。',
      visual: '反转大字，颜色切换',
      instruction: '语气转折，重读“真正决定”',
    },
    {
      index: 4,
      role: SCRIPT_ROLES[3],
      label: '记住这个公式',
      text: '先抓重点，再按步骤，最后做检查。',
      visual: '三步公式条 / 卡片',
      instruction: '清晰、有节奏，逐词强调',
    },
    {
      index: 5,
      role: SCRIPT_ROLES[4],
      label: '适合谁',
      text: `如果你也正在处理“${topic}”，这套流程会更适合你。`,
      visual: '适用人群标签',
      instruction: '自然、亲切、像推荐',
    },
    {
      index: 6,
      role: SCRIPT_ROLES[5],
      label: '收藏一下',
      text: '你学会了吗？把这条视频收藏起来，评论区告诉我你的想法。',
      visual: '关注按钮与收尾卡片',
      instruction: '轻快收尾，带互动感',
    },
  ];
  return { title, beats, source: 'fallback' };
}

export async function generateWorkflowScript(requirement: string): Promise<GeneratedScript> {
  const apiKey = config.bailian.apiKey;
  const textModel = config.bailian.textModel;
  if (!apiKey || !textModel) {
    return fallbackScript(requirement);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.workflow.scriptTimeoutMs);
  let response: Response;
  try {
    response = await fetch(`${config.bailian.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: textModel,
        temperature: 0.8,
        max_tokens: 2000,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `用户需求：${requirement}\n请输出 6 个 beat 的竖屏短视频脚本 JSON。` },
        ],
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? (error.name === 'AbortError' ? '请求超时' : error.message) : String(error);
    throw new Error(`百炼文本模型请求失败：${message}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    let detail = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
      detail = parsed.error?.message ?? parsed.message ?? detail;
    } catch {
      // 保留原始响应片段
    }
    throw new Error(`百炼文本模型调用失败（HTTP ${response.status}）：${detail || '无响应内容'}`);
  }

  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`百炼文本模型返回非 JSON 响应：${text.slice(0, 300)}`);
  }
  const content = extractContent(data);
  const parsed = extractJsonObject(content) as {
    title?: unknown;
    beats?: Array<Record<string, unknown>>;
  };
  const rawBeats = parsed.beats;
  if (!Array.isArray(rawBeats) || rawBeats.length !== 6) {
    const count = Array.isArray(rawBeats) ? rawBeats.length : 0;
    throw new Error(`脚本模型返回的 beat 数量为 ${count}，要求 6 个`);
  }
  const beats: WorkflowBeat[] = rawBeats.map((raw, i) => {
    const role = asString(raw.role) || SCRIPT_ROLES[i];
    const textValue = asString(raw.text);
    if (!textValue) {
      throw new Error(`脚本模型返回的第 ${i + 1} 个 beat 缺少 text`);
    }
    return {
      index: i + 1,
      role,
      label: asString(raw.label) || role,
      text: textValue,
      visual: asString(raw.visual) || '与文案呼应的竖屏卡片',
      instruction: (asString(raw.instruction) || '自然口语，节奏清晰').slice(0, 60),
    };
  });
  const title = (asString(parsed.title) || requirement.slice(0, 12) || '短视频').slice(0, 20);
  return { title, beats, source: 'model', model: textModel };
}
