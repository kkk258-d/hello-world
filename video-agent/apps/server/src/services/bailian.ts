import { config } from '../config';

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function isBailianTextConfigured(): boolean {
  return Boolean(config.bailian.apiKey && config.bailian.textModel);
}

export async function streamBailianText(
  messages: ChatTurn[],
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${config.bailian.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.bailian.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.bailian.textModel,
      stream: true,
      messages,
    }),
    signal,
  });

  if (!response.ok || !response.body) {
    const errorText = await response.text().catch(() => '');
    const detail = errorText.replace(/\s+/g, ' ').slice(0, 200);
    const message =
      response.status === 401
        ? '百炼鉴权失败，请检查 BAILIAN_API_KEY 是否正确'
        : `百炼文本模型调用失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`;
    throw new Error(message);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        continue;
      }
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') {
        continue;
      }
      try {
        const parsed = JSON.parse(data) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          onDelta(delta);
        }
      } catch {
        // 忽略无法解析的流式片段
      }
    }
  }
}
