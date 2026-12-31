import { computed, ref } from 'vue';
import type { RealtimeMessage } from '../composables/useRealtime';

export type AssetKind = 'image' | 'video' | 'audio';

export interface AssetDto {
  id: string;
  originalName: string;
  kind: AssetKind;
  mime: string;
  sizeBytes: number;
  url: string;
  createdAt: number;
}

export type MessageStatus = 'streaming' | 'completed' | 'failed';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  assetIds: string[];
  status: MessageStatus;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface UploadKindLimit {
  label: string;
  extensions: string[];
  maxMB: number;
}

export interface UploadLimits {
  maxAssets: number;
  maxBatchFiles: number;
  currentCount: number;
  kinds: Record<AssetKind, UploadKindLimit>;
}

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

function defaultLimits(): UploadLimits {
  return {
    maxAssets: 30,
    maxBatchFiles: 10,
    currentCount: 0,
    kinds: {
      image: { label: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'], maxMB: 10 },
      video: { label: '视频', extensions: ['mp4', 'mov', 'webm'], maxMB: 100 },
      audio: { label: '音乐', extensions: ['mp3', 'wav', 'm4a', 'ogg'], maxMB: 20 },
    },
  };
}

const MB = 1024 * 1024;

export const messages = ref<ChatMessage[]>([]);
export const assets = ref<AssetDto[]>([]);
export const limits = ref<UploadLimits>(defaultLimits());
export const uploading = ref(false);
export const uploadPercent = ref(0);
export const uploadingName = ref('');
export const uploadErrors = ref<string[]>([]);
export const posting = ref(false);
export const chatError = ref<string | null>(null);

export const chatStreaming = computed(() => messages.value.some((message) => message.status === 'streaming'));

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as ApiErrorShape;
    if (payload.error?.message) {
      return payload.error.message;
    }
  } catch {
    // 响应不是 JSON，使用默认提示
  }
  return `请求失败（HTTP ${response.status}）`;
}

export async function loadLimits(): Promise<void> {
  const response = await fetch('/api/assets/limits');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  limits.value = (await response.json()) as UploadLimits;
}

export async function loadAssets(): Promise<void> {
  const response = await fetch('/api/assets');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const payload = (await response.json()) as { assets: AssetDto[] };
  assets.value = payload.assets;
}

export async function loadMessages(): Promise<void> {
  const response = await fetch('/api/chat/messages');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const payload = (await response.json()) as { messages: ChatMessage[] };
  messages.value = payload.messages;
}

export async function refreshWorkspace(): Promise<void> {
  const results = await Promise.allSettled([loadLimits(), loadAssets(), loadMessages()]);
  const messagesResult = results[2];
  if (messagesResult.status === 'rejected') {
    chatError.value = '加载聊天记录失败：无法连接后端服务，请检查网络或服务是否启动';
    return;
  }
  if (results[0].status === 'rejected' || results[1].status === 'rejected') {
    chatError.value = '加载素材列表失败，请稍后重试';
    return;
  }
  chatError.value = null;
}

function upsertFromPost(incoming: ChatMessage): void {
  const existingIndex = messages.value.findIndex((message) => message.id === incoming.id);
  if (existingIndex !== -1) {
    // 实时事件可能先于 POST 响应到达，这里只补全元信息，不覆盖已流式写入的内容
    const existing = messages.value[existingIndex];
    existing.assetIds = incoming.assetIds;
    existing.createdAt = incoming.createdAt;
    return;
  }
  messages.value.push(incoming);
}

export async function sendMessage(content: string): Promise<boolean> {
  const text = content.trim();
  if (!text || posting.value) {
    return false;
  }
  posting.value = true;
  chatError.value = null;
  try {
    const response = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text }),
    });
    if (!response.ok) {
      chatError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { userMessage: ChatMessage; assistantMessage: ChatMessage };
    const assistantIndex = messages.value.findIndex((message) => message.id === payload.assistantMessage.id);
    if (assistantIndex !== -1) {
      // 流式事件先到：补全占位信息，并保证用户消息排在回复前面
      const existing = messages.value[assistantIndex];
      existing.assetIds = payload.assistantMessage.assetIds;
      existing.createdAt = payload.assistantMessage.createdAt;
      if (!messages.value.some((message) => message.id === payload.userMessage.id)) {
        messages.value.splice(assistantIndex, 0, payload.userMessage);
      }
    } else {
      upsertFromPost(payload.userMessage);
      upsertFromPost(payload.assistantMessage);
    }
    return true;
  } catch {
    chatError.value = '发送失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    posting.value = false;
  }
}

export function handleRealtimeEvent(event: RealtimeMessage): void {
  if (event.type === 'chat.delta') {
    const messageId = typeof event.messageId === 'string' ? event.messageId : '';
    const delta = typeof event.delta === 'string' ? event.delta : '';
    if (!messageId || !delta) {
      return;
    }
    const existing = messages.value.find((message) => message.id === messageId);
    if (existing) {
      existing.content += delta;
      existing.status = 'streaming';
      existing.updatedAt = Date.now();
    } else {
      const now = Date.now();
      messages.value.push({
        id: messageId,
        role: 'assistant',
        content: delta,
        assetIds: [],
        status: 'streaming',
        error: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    return;
  }

  if (event.type === 'chat.done') {
    const message = event.message as ChatMessage | undefined;
    if (!message || typeof message.id !== 'string') {
      return;
    }
    const index = messages.value.findIndex((item) => item.id === message.id);
    if (index === -1) {
      messages.value.push(message);
    } else {
      messages.value[index] = message;
    }
    return;
  }

  if (event.type === 'chat.error') {
    const messageId = typeof event.messageId === 'string' ? event.messageId : '';
    const error = typeof event.error === 'string' ? event.error : '生成回复失败';
    const content = typeof event.content === 'string' ? event.content : '';
    const existing = messages.value.find((message) => message.id === messageId);
    if (existing) {
      existing.status = 'failed';
      existing.error = error;
      if (content) {
        existing.content = content;
      }
      existing.updatedAt = Date.now();
    } else {
      void loadMessages().catch(() => undefined);
    }
  }
}

function findKindByExtension(ext: string): AssetKind | null {
  const kinds: AssetKind[] = ['image', 'video', 'audio'];
  for (const kind of kinds) {
    if (limits.value.kinds[kind].extensions.includes(ext)) {
      return kind;
    }
  }
  return null;
}

function validateFile(file: File): string | null {
  const dotIndex = file.name.lastIndexOf('.');
  const ext = dotIndex >= 0 ? file.name.slice(dotIndex + 1).toLowerCase() : '';
  const kind = findKindByExtension(ext);
  if (!kind) {
    const allExtensions = Object.values(limits.value.kinds).flatMap((item) => item.extensions);
    return `${file.name}：格式错误，仅支持 ${allExtensions.map((item) => `.${item}`).join(' / ')}`;
  }
  const spec = limits.value.kinds[kind];
  if (file.size === 0) {
    return `${file.name}：文件内容为空`;
  }
  if (file.size > spec.maxMB * MB) {
    return `${file.name}：${spec.label}不能超过 ${spec.maxMB}MB（当前 ${(file.size / MB).toFixed(1)}MB）`;
  }
  return null;
}

function uploadOne(file: File, onProgress: (loaded: number) => void): Promise<AssetDto> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/assets?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 120_000;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded);
      }
    };

    xhr.onload = () => {
      let payload: unknown = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // 非 JSON 响应
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const asset = (payload as { asset?: AssetDto } | null)?.asset;
        if (asset) {
          onProgress(file.size);
          resolve(asset);
          return;
        }
        reject(new Error('服务端返回数据格式异常'));
        return;
      }
      const message = (payload as ApiErrorShape | null)?.error?.message;
      reject(new Error(message ?? `上传失败（HTTP ${xhr.status}）`));
    };
    xhr.onerror = () => reject(new Error('网络错误，上传失败'));
    xhr.ontimeout = () => reject(new Error('上传超时，请检查网络后重试'));
    xhr.onabort = () => reject(new Error('上传已取消'));

    xhr.send(file);
  });
}

export async function uploadFiles(fileList: File[]): Promise<void> {
  if (uploading.value) {
    return;
  }
  const files = Array.from(fileList);
  uploadErrors.value = [];
  if (files.length === 0) {
    return;
  }

  if (files.length > limits.value.maxBatchFiles) {
    uploadErrors.value = [`一次最多上传 ${limits.value.maxBatchFiles} 个文件（本次选择了 ${files.length} 个）`];
    return;
  }

  const validFiles: File[] = [];
  for (const file of files) {
    const error = validateFile(file);
    if (error) {
      uploadErrors.value.push(error);
    } else {
      validFiles.push(file);
    }
  }
  if (validFiles.length === 0) {
    return;
  }

  const remaining = Math.max(0, limits.value.maxAssets - limits.value.currentCount);
  if (remaining === 0) {
    uploadErrors.value.push(`素材数量已达上限（${limits.value.maxAssets} 个），请先删除后再上传`);
    return;
  }
  let queue = validFiles;
  if (validFiles.length > remaining) {
    uploadErrors.value.push(`素材数量上限为 ${limits.value.maxAssets} 个，本次仅上传前 ${remaining} 个，其余已跳过`);
    queue = validFiles.slice(0, remaining);
  }

  uploading.value = true;
  uploadPercent.value = 0;
  uploadingName.value = '';
  const totalBytes = queue.reduce((sum, file) => sum + file.size, 0);
  let completedBytes = 0;
  let succeeded = 0;

  try {
    for (const file of queue) {
      uploadingName.value = file.name;
      uploadPercent.value = totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 100)) : 0;
      try {
        const asset = await uploadOne(file, (loaded) => {
          if (totalBytes > 0) {
            uploadPercent.value = Math.min(99, Math.round(((completedBytes + loaded) / totalBytes) * 100));
          }
        });
        assets.value = [asset, ...assets.value];
        limits.value = { ...limits.value, currentCount: limits.value.currentCount + 1 };
        succeeded += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : '上传失败';
        uploadErrors.value.push(`${file.name}：${reason}`);
      }
      completedBytes += file.size;
      uploadPercent.value = Math.min(99, Math.round((completedBytes / totalBytes) * 100));
    }
  } finally {
    uploading.value = false;
    uploadingName.value = '';
    await Promise.allSettled([loadAssets(), loadLimits()]);
    uploadPercent.value = succeeded > 0 ? 100 : 0;
  }
}
