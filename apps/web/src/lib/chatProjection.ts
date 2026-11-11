// SSE 增量投影：把 chat run 事件流投影到 chatStore 的消息/部件上
// 事件：run_started / part_created / part_appended / part_updated /
//       tool_call / approval_required / run_finished（契约 §2.2）
import { SseClient } from '../lib/sse';
import { authStore } from '../stores/auth';
import { chatActions, chatStore, type ChatMessage, type ChatPart } from '../stores/chat';

interface ProjectionCtx {
  sse: SseClient | null;
  cleanupFns: (() => void)[];
}

const ctxMap = new Map<string, ProjectionCtx>();

/** 从事件数据提取 seq（平铺形状） */
function seqOf(d: unknown): number {
  const v = (d as { seq?: number })?.seq;
  return typeof v === 'number' ? v : 0;
}

function upsertPart(convId: string, messageId: string, part: ChatPart): void {
  const msgs = chatStore.getState().messagesByConv[convId] ?? [];
  const msg = msgs.find((m) => m.id === messageId);
  if (!msg) return;
  const idx = msg.parts.findIndex((p) => p.part_id === part.part_id);
  const parts = idx >= 0 ? msg.parts.map((p) => (p.part_id === part.part_id ? part : p)) : [...msg.parts, part];
  chatActions.upsertMessage(convId, { ...msg, parts });
}

function patchPart(convId: string, messageId: string, partId: string, patch: Partial<ChatPart>): void {
  const msgs = chatStore.getState().messagesByConv[convId] ?? [];
  const msg = msgs.find((m) => m.id === messageId);
  if (!msg) return;
  const parts = msg.parts.map((p) => (p.part_id === partId ? { ...p, ...patch } : p));
  chatActions.upsertMessage(convId, { ...msg, parts });
}

/** 依据事件流连接会话运行；返回断开函数 */
export function projectChatRun(opts: {
  conversationId: string;
  runId: string;
  eventsUrl: string;
  outputMessageId: string;
  onFinished?: (status: string) => void;
}): () => void {
  const { conversationId, runId, eventsUrl, outputMessageId } = opts;

  // 若该会话已有运行投影，先停止（同一会话同时只有一个活动运行）
  ctxMap.get(conversationId)?.cleanupFns.forEach((fn) => fn());

  chatActions.setRun(conversationId, {
    runId,
    status: 'queued',
    startedAt: Date.now(),
    stopping: false,
  });

  const handle = (ev: { type: string; data: any }): void => {
    const run = chatStore.getState().runsByConv[conversationId];
    switch (ev.type) {
      case 'run_started': {
        if (run) chatActions.setRun(conversationId, { ...run, status: 'running' });
        const msgs = chatStore.getState().messagesByConv[conversationId] ?? [];
        const msg = msgs.find((m) => m.id === outputMessageId);
        if (msg) chatActions.upsertMessage(conversationId, { ...msg, status: 'running' });
        break;
      }
      case 'part_created': {
        // 兼容两种形状：{part:{...}}（契约直译）与字段平铺 {part_id,kind,content,...}（后端实际）
        const d = ev.data ?? {};
        const part = (d.part as ChatPart | undefined) ?? {
          part_id: d.part_id,
          kind: d.kind ?? 'text',
          type: d.type ?? d.kind ?? 'text',
          status: d.status ?? 'done',
          content: d.content ?? '',
          data: d.data ?? null,
          seq_start: seqOf(d),
          seq_end: seqOf(d),
        };
        if (part && part.part_id) upsertPart(conversationId, outputMessageId, part);
        break;
      }
      case 'asset_card': {
        // 资产产物卡（后端扩展事件）：投影为 card 部件
        const d = ev.data ?? {};
        if (d.part_id) {
          upsertPart(conversationId, outputMessageId, {
            part_id: d.part_id,
            kind: 'card',
            type: 'asset_card',
            status: 'done',
            content: (d.data as { name?: string })?.name ? `产物：${(d.data as { name: string }).name}` : '资产产物',
            data: d.data ?? null,
            seq_start: seqOf(d),
            seq_end: seqOf(d),
          });
        }
        break;
      }
      case 'part_appended': {
        const { part_id: pid, delta } = ev.data ?? {};
        if (!pid) break;
        const msgs = chatStore.getState().messagesByConv[conversationId] ?? [];
        const msg = msgs.find((m) => m.id === outputMessageId);
        const cur = msg?.parts.find((p) => p.part_id === pid);
        if (cur) patchPart(conversationId, outputMessageId, pid, { content: cur.content + (delta ?? '') });
        break;
      }
      case 'part_updated': {
        const { part_id: pid, part } = ev.data ?? {};
        if (pid && part) upsertPart(conversationId, outputMessageId, { ...part, part_id: pid });
        else if (pid) patchPart(conversationId, outputMessageId, pid, part ?? {});
        break;
      }
      case 'tool_call': {
        // 工具调用投影为 activity 部件
        const d = ev.data ?? {};
        const pid = `tool-${(d.tool ?? '')}-${ev.data?.seq ?? Math.random().toString(36).slice(2)}`;
        upsertPart(conversationId, outputMessageId, {
          part_id: pid,
          kind: 'activity',
          type: 'tool_call',
          status: 'done',
          content: d.result_summary ?? d.tool ?? '',
          data: d,
          seq_start: 0,
          seq_end: 0,
        });
        break;
      }
      case 'approval_required': {
        const d = ev.data ?? {};
        upsertPart(conversationId, outputMessageId, {
          part_id: `approval-${d.approval_id}`,
          kind: 'approval',
          type: d.action ?? 'approval',
          status: 'pending',
          content: d.summary ?? '',
          data: d,
          seq_start: 0,
          seq_end: 0,
        });
        if (run) chatActions.setRun(conversationId, { ...run, status: 'waiting_approval' });
        break;
      }
      case 'run_finished': {
        const status = ev.data?.status ?? 'succeeded';
        chatActions.setRun(conversationId, null);
        const msgs = chatStore.getState().messagesByConv[conversationId] ?? [];
        const msg = msgs.find((m) => m.id === outputMessageId);
        if (msg) {
          chatActions.upsertMessage(conversationId, {
            ...msg,
            status,
            error: ev.data?.error ?? null,
          });
        }
        opts.onFinished?.(status);
        // 终态后关闭流
        ctxMap.get(conversationId)?.sse?.close();
        break;
      }
      default:
        break;
    }
  };

  const sse = new SseClient({
    url: eventsUrl,
    token: authStore.getState().token ?? undefined,
    onEvent: handle,
    onError: () => {},
  });
  sse.start();
  const ctx: ProjectionCtx = { sse, cleanupFns: [] };
  ctxMap.set(conversationId, ctx);

  const cleanup = () => {
    sse.close();
    ctxMap.delete(conversationId);
  };
  ctx.cleanupFns.push(cleanup);
  return cleanup;
}

/** 清除某会话的投影连接（切换会话时不断开：store 保留状态，仅在登出时清理） */
export function stopProjection(conversationId: string): void {
  ctxMap.get(conversationId)?.cleanupFns.forEach((fn) => fn());
  ctxMap.delete(conversationId);
}

/** 标记“正在停止”（取消请求已受理，等待终态） */
export function markStopping(conversationId: string): void {
  const run = chatStore.getState().runsByConv[conversationId];
  if (run) chatActions.setRun(conversationId, { ...run, stopping: true, status: 'cancelling' });
}

/** 截断消息：编辑重发后，替换 inputMessage 之后的所有消息 */
export function truncateAfter(messages: ChatMessage[], inputMessageId: string, newInput: ChatMessage): ChatMessage[] {
  const idx = messages.findIndex((m) => m.id === inputMessageId);
  if (idx < 0) return [...messages, newInput];
  return [...messages.slice(0, idx), newInput];
}
