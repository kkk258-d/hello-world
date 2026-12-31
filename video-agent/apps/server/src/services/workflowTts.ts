import { writeFileSync } from 'node:fs';
import { config } from '../config';
import { normalizeWav, readWavDuration } from './workflowAudio';
import type { WorkflowBeat } from './workflowTypes';

// 与技能脚本 tts/synthesize.py 一致：汉字计 2、其余字符计 1，接口上限 100 单位
function trimInstruction(instruction: string): string {
  const trimmed = instruction.trim();
  let result = '';
  let units = 0;
  for (const char of trimmed) {
    const code = char.codePointAt(0) ?? 0;
    const cost = (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff) ? 2 : 1;
    if (units + cost > 100) {
      break;
    }
    result += char;
    units += cost;
  }
  return result.trim() || '自然口语，节奏清晰';
}



export async function synthesizeBeatVoice(
  beat: WorkflowBeat,
  index: number,
  outPath: string,
): Promise<{ duration: number; bytes: number }> {
  const apiKey = config.bailian.apiKey;
  if (!apiKey) {
    throw new Error('未配置 BAILIAN_API_KEY，无法调用百炼 TTS 合成配音');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.workflow.ttsTimeoutMs);
  let response: Response;
  try {
    response = await fetch(config.workflow.ttsEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.workflow.ttsModel,
        input: {
          text: beat.text,
          voice: config.workflow.ttsVoice,
          language_hints: ['zh'],
          sample_rate: 24000,
          format: 'wav',
          instruction: trimInstruction(beat.instruction || '自然口语，节奏清晰'),
        },
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? (error.name === 'AbortError' ? '请求超时' : error.message) : String(error);
    throw new Error(`百炼 TTS 第 ${index} 段请求失败：${message}`);
  } finally {
    clearTimeout(timer);
  }

  const responseText = await response.text();
  if (!response.ok) {
    let detail = responseText.slice(0, 500);
    try {
      const parsed = JSON.parse(responseText) as { message?: string; error?: { message?: string } };
      detail = parsed.error?.message ?? parsed.message ?? detail;
    } catch {
      // 保留原始响应片段
    }
    throw new Error(`百炼 TTS 第 ${index} 段失败（HTTP ${response.status}）：${detail || '无响应内容'}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(responseText) as unknown;
  } catch {
    throw new Error(`百炼 TTS 第 ${index} 段返回非 JSON 响应：${responseText.slice(0, 300)}`);
  }
  const audioUrl = (payload as { output?: { audio?: { url?: unknown } } })?.output?.audio?.url;
  if (typeof audioUrl !== 'string' || !audioUrl) {
    throw new Error(`百炼 TTS 第 ${index} 段未返回音频地址：${responseText.slice(0, 300)}`);
  }

  const downloadController = new AbortController();
  const downloadTimer = setTimeout(() => downloadController.abort(), config.workflow.ttsTimeoutMs);
  let audioResponse: Response;
  try {
    audioResponse = await fetch(audioUrl, { signal: downloadController.signal });
  } catch (error) {
    const message = error instanceof Error ? (error.name === 'AbortError' ? '下载超时' : error.message) : String(error);
    throw new Error(`百炼 TTS 第 ${index} 段音频下载失败：${message}`);
  } finally {
    clearTimeout(downloadTimer);
  }
  if (!audioResponse.ok) {
    throw new Error(
      `百炼 TTS 第 ${index} 段音频下载失败（HTTP ${audioResponse.status}）：${(await audioResponse.text()).slice(0, 300)}`,
    );
  }
  const raw = Buffer.from(await audioResponse.arrayBuffer());
  const normalized = normalizeWav(raw);
  const duration = readWavDuration(normalized);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`百炼 TTS 第 ${index} 段音频时长无效`);
  }
  writeFileSync(outPath, normalized);
  return { duration, bytes: normalized.length };
}
