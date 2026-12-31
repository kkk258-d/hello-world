<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { chatError, chatStreaming, messages, posting, sendMessage } from '../stores/workspace';

const draft = ref('');
const listRef = ref<HTMLElement | null>(null);

async function scrollToBottom(): Promise<void> {
  await nextTick();
  if (listRef.value) {
    listRef.value.scrollTop = listRef.value.scrollHeight;
  }
}

watch(
  messages,
  () => {
    void scrollToBottom();
  },
  { deep: true },
);

async function send(): Promise<void> {
  const content = draft.value.trim();
  if (!content || posting.value || chatStreaming.value) {
    return;
  }
  const ok = await sendMessage(content);
  // 发送成功才清空草稿，失败时保留内容方便重试
  if (ok) {
    draft.value = '';
  }
  void scrollToBottom();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void send();
  }
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
</script>

<template>
  <div class="panel chat-panel">
    <div class="panel-header">
      <span class="panel-title">聊天区</span>
      <span class="panel-hint">旧版素材分析对话 · 视频制作请在中间「智能体工作流」发起</span>
    </div>

    <div ref="listRef" class="chat-messages">
      <div v-if="messages.length === 0" class="chat-empty">
        发送一条消息开始对话。已上传的素材信息会自动提供给智能体做分析。
      </div>

      <div
        v-for="message in messages"
        :key="message.id"
        class="chat-message"
        :class="[`chat-message--${message.role}`, { 'chat-message--failed': message.status === 'failed' }]"
      >
        <div class="chat-bubble-wrap">
          <div class="chat-bubble">
            <span v-if="message.content">{{ message.content }}</span>
            <span v-else-if="message.status === 'streaming'" class="chat-thinking">正在思考…</span>
            <span v-if="message.status === 'streaming'" class="chat-cursor"></span>
          </div>
          <div class="chat-meta">
            <span v-if="message.role === 'user' && message.assetIds.length > 0" class="chat-asset-note">
              附带 {{ message.assetIds.length }} 个素材
            </span>
            <span v-if="message.status === 'failed'" class="chat-error-text">
              回复中断：{{ message.error ?? '未知错误' }}
            </span>
            <span class="chat-time">{{ formatTime(message.createdAt) }}</span>
          </div>
        </div>
      </div>
    </div>

    <div v-if="chatError" class="chat-error-banner">{{ chatError }}</div>

    <div class="chat-composer">
      <textarea
        v-model="draft"
        class="composer-input"
        rows="2"
        :disabled="posting"
        :placeholder="
          chatStreaming
            ? '智能体正在回复中…'
            : '描述你想要的视频，或让智能体分析已上传的素材…（Enter 发送，Shift+Enter 换行）'
        "
        @keydown="onKeydown"
      ></textarea>
      <button
        class="send-button"
        type="button"
        :disabled="!draft.trim() || posting || chatStreaming"
        @click="send"
      >
        {{ posting ? '发送中…' : chatStreaming ? '回复中…' : '发送' }}
      </button>
    </div>
  </div>
</template>
