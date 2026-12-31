import { onBeforeUnmount, onMounted, ref } from 'vue';

export type RealtimeStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type RealtimeTransport = 'websocket' | 'sse' | 'none';

export interface RealtimeMessage {
  type: string;
  channel?: string;
  message?: string;
  time?: string;
  [key: string]: unknown;
}

export type RealtimeEventHandler = (event: RealtimeMessage) => void;

export function useRealtime(onEvent?: RealtimeEventHandler) {
  const status = ref<RealtimeStatus>('disconnected');
  const transport = ref<RealtimeTransport>('none');
  const messages = ref<RealtimeMessage[]>([]);

  let socket: WebSocket | null = null;
  let eventSource: EventSource | null = null;
  let retryTimer: number | undefined;
  let attempts = 0;
  // 当前使用的实时通道：默认 WebSocket，只有手动切换到 SSE 后才用 SSE 重连
  let preferred: 'ws' | 'sse' = 'ws';
  let disposed = false;

  function record(payload: unknown): void {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    const item = payload as RealtimeMessage;
    // chat.delta 频率高，不写入调试日志，只交给业务回调处理
    if (item.type !== 'chat.delta') {
      messages.value = [item, ...messages.value].slice(0, 20);
    }
    onEvent?.(item);
  }

  function clearConnections(): void {
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // 忽略关闭异常
      }
      socket = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  function scheduleReconnect(): void {
    if (disposed) {
      return;
    }
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
    }
    const delay = Math.min(1000 * 2 ** Math.min(attempts, 4), 10_000);
    attempts += 1;
    retryTimer = window.setTimeout(() => {
      if (disposed) {
        return;
      }
      // 按当前通道重连：默认 WebSocket，手动选择过 SSE 才重连 SSE
      if (preferred === 'sse') {
        connectSse();
      } else {
        connectWs();
      }
    }, delay);
  }

  function connectWs(): void {
    if (disposed) {
      return;
    }
    preferred = 'ws';
    clearConnections();
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    transport.value = 'none';
    status.value = attempts > 0 ? 'reconnecting' : 'connecting';

    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${window.location.host}/ws`);
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) {
        return;
      }
      attempts = 0;
      transport.value = 'websocket';
      status.value = 'connected';
    };

    ws.onmessage = (event) => {
      if (socket !== ws) {
        return;
      }
      try {
        record(JSON.parse(event.data as string));
      } catch {
        // 忽略非 JSON 消息
      }
    };

    ws.onerror = () => {
      ws.close();
    };

    ws.onclose = () => {
      if (socket !== ws) {
        return;
      }
      socket = null;
      transport.value = 'none';
      status.value = 'disconnected';
      scheduleReconnect();
    };
  }

  function connectSse(): void {
    if (disposed) {
      return;
    }
    preferred = 'sse';
    clearConnections();
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    transport.value = 'none';
    status.value = 'connecting';

    const source = new EventSource('/api/events');
    eventSource = source;

    source.onopen = () => {
      if (eventSource !== source) {
        return;
      }
      attempts = 0;
      transport.value = 'sse';
      status.value = 'connected';
    };

    const listener = (event: MessageEvent<string>) => {
      if (eventSource !== source) {
        return;
      }
      try {
        record(JSON.parse(event.data));
      } catch {
        // 忽略非 JSON 消息
      }
    };

    source.addEventListener('test', listener as EventListener);
    source.addEventListener('heartbeat', listener as EventListener);
    source.addEventListener('chat.delta', listener as EventListener);
    source.addEventListener('chat.done', listener as EventListener);
    source.addEventListener('chat.error', listener as EventListener);
    source.addEventListener('video.task.updated', listener as EventListener);
    source.addEventListener('composition.updated', listener as EventListener);
    source.addEventListener('workflow.updated', listener as EventListener);

    source.onerror = () => {
      if (eventSource !== source) {
        return;
      }
      if (source.readyState === EventSource.CLOSED) {
        eventSource = null;
        transport.value = 'none';
        status.value = 'disconnected';
        scheduleReconnect();
      } else {
        status.value = 'reconnecting';
      }
    };
  }

  onMounted(() => {
    connectWs();
  });

  onBeforeUnmount(() => {
    disposed = true;
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
    }
    clearConnections();
  });

  return {
    status,
    transport,
    messages,
    connectWs,
    connectSse,
  };
}
