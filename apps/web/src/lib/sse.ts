// SSEClient：SSE 事件流客户端
// 说明：契约要求 Authorization 头与 Last-Event-ID 续传。原生 EventSource
// 无法携带自定义请求头，因此采用 fetch 流式读取实现 SSE 解析（兼容
// EventSource 语义：id → lastEventId、自动重连、按 seq 去重），并暴露
// 与 EventSource 相同风格的事件订阅接口。
//
// 事件帧格式（契约 §0）：
//   id: <seq>
//   event: <type>
//   data: <json>

export interface SseEvent {
  seq: number;
  type: string;
  /** 解析后的 JSON payload（解析失败时为原始字符串） */
  data: any;
  raw: string;
}

export interface SseClientOptions {
  url: string;
  /** 携带 Bearer token */
  token?: string;
  /** 起始 seq（Last-Event-ID 语义）：小于等于该 seq 的事件被丢弃 */
  lastSeq?: number;
  /** 收到事件回调 */
  onEvent: (event: SseEvent) => void;
  /** 流正常结束（服务端关闭）回调 */
  onDone?: () => void;
  /** 非重试型错误回调 */
  onError?: (err: Error) => void;
  /** 重连基础间隔（ms），指数退避 ×1.8，封顶 15s */
  retryBaseMs?: number;
  /** 手动调用 close() 后是否触发 onDone */
  signal?: AbortSignal;
}

import { API_BASE } from './fetchClient';

/** 归一化事件流地址：后端 events_url 相对统一入口（如 /chat/runs/x/events） */
function resolveEventsUrl(url: string): string {
  if (url.startsWith('http') || url.startsWith('/pandaApi')) return url;
  return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
}

export class SseClient {
  private opts: SseClientOptions;
  private lastSeq: number;
  private closed = false;
  private controller: AbortController | null = null;
  private retryCount = 0;
  private reconnectTimer: number | null = null;

  constructor(opts: SseClientOptions) {
    this.opts = opts;
    this.lastSeq = opts.lastSeq ?? 0;
    // 外部 signal 中止时视为主动关闭
    opts.signal?.addEventListener('abort', () => this.close(), { once: true });
  }

  /** 当前已收到的最大 seq（供持久化续传） */
  get lastEventId(): number {
    return this.lastSeq;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  start(): void {
    if (this.closed) return;
    void this.connect();
  }

  close(): void {
    this.closed = true;
    this.controller?.abort();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async connect(): Promise<void> {
    this.controller = new AbortController();
    try {
      const resp = await fetch(resolveEventsUrl(this.opts.url), {
        headers: {
          Accept: 'text/event-stream',
          ...(this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {}),
          // Last-Event-ID 续传：服务端从该 seq 之后继续推送
          'Last-Event-ID': String(this.lastSeq),
        },
        signal: this.controller.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`SSE 连接失败（HTTP ${resp.status}）`);
      }
      this.retryCount = 0;
      await this.readStream(resp.body);
      if (!this.closed) {
        // 服务端正常关闭：交由调用方决定（如 run_finished 后 close）
        this.opts.onDone?.();
      }
    } catch (e) {
      if (this.closed || (e as Error).name === 'AbortError') return;
      this.scheduleReconnect();
    }
  }

  private readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const pump = async (): Promise<void> => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        // SSE 帧以空行分隔
        let idx: number;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          this.handleFrame(frame.replace(/\r/g, ''));
        }
      }
    };
    return pump();
  }

  private handleFrame(frame: string): void {
    let id = '';
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) continue; // 注释/心跳
      if (line.startsWith('id:')) id = line.slice(3).trim();
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    let data: any = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      /* 保留原始字符串 */
    }
    const seq = Number(id || (data && typeof data.seq === 'number' ? data.seq : NaN));
    if (!Number.isFinite(seq)) {
      // 无 seq 的事件直接投递（如部分进度事件）
      this.opts.onEvent({ seq: -1, type: event, data, raw });
      return;
    }
    // 按 seq 去重：重连后服务端可能重发 lastSeq 之前/本身的事件
    if (seq <= this.lastSeq) return;
    this.lastSeq = seq;
    this.opts.onEvent({ seq, type: event, data, raw });
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    const base = this.opts.retryBaseMs ?? 1500;
    const delay = Math.min(base * Math.pow(1.8, this.retryCount), 15000);
    this.retryCount += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
