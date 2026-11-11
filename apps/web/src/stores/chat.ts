// 会话域 store：会话列表 + 各会话消息/运行状态缓存。
// 目的（UI 规格 §1/§9）：运行期间切换模块再返回可继续查看，不重复提交任务。
import { createStore } from './createStore';
import { apiFetch } from '../lib/fetchClient';
import type { Page } from '../types/api';

export interface Conversation {
  id: string;
  title: string;
  last_message_at: string | null;
  pinned: boolean;
  archived: boolean;
  active: boolean;
  unread: number;
}

export interface ChatPart {
  part_id: string;
  kind: 'text' | 'activity' | 'card' | 'approval';
  type: string;
  status: string;
  content: string;
  data: unknown;
  seq_start: number;
  seq_end: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  parts: ChatPart[];
  status: string;
  error: string | null;
  created_at: string;
  feedback?: 'like' | 'dislike' | null;
}

/** 单个会话的运行态快照（SSE 投影目标） */
export interface RunState {
  runId: string;
  status: 'queued' | 'running' | 'waiting_approval' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled';
  startedAt: number;
  stopping: boolean;
}

/** 会话关联的活动产物（asset_card 点击后打开面板） */
export interface ActiveAsset {
  kind: 'strategy' | 'factor';
  id: string;
}

interface ChatState {
  conversations: Conversation[];
  conversationsLoading: boolean;
  conversationsError: string | null;
  /** conversation_id → 消息缓存 */
  messagesByConv: Record<string, ChatMessage[]>;
  /** conversation_id → 活动运行 */
  runsByConv: Record<string, RunState>;
  /** 当前激活会话 id（切换模块保留） */
  activeConvId: string | null;
  /** conversation_id → 活动产物（切换模块再返回保留） */
  assetByConv: Record<string, ActiveAsset>;
}

export const chatStore = createStore<ChatState>({
  conversations: [],
  conversationsLoading: false,
  conversationsError: null,
  messagesByConv: {},
  runsByConv: {},
  activeConvId: null,
  assetByConv: {},
});

export const chatActions = {
  async loadConversations(): Promise<void> {
    chatStore.setState({ conversationsLoading: true, conversationsError: null });
    try {
      const page = await apiFetch<Page<Conversation>>('/chat/conversations?offset=0&limit=50');
      chatStore.setState({ conversations: page.items, conversationsLoading: false });
    } catch (e) {
      chatStore.setState({
        conversationsLoading: false,
        conversationsError: (e as Error).message,
      });
    }
  },

  async createConversation(title?: string): Promise<Conversation> {
    const conv = await apiFetch<Conversation>('/chat/conversations', {
      method: 'POST',
      body: title ? { title } : {},
    });
    chatStore.setState((s) => ({
      conversations: [conv, ...s.conversations],
      activeConvId: conv.id,
    }));
    return conv;
  },

  async patchConversation(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }): Promise<void> {
    await apiFetch(`/chat/conversations/${id}`, { method: 'PATCH', body: patch });
    chatStore.setState((s) => ({
      conversations: s.conversations.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  },

  async deleteConversation(id: string): Promise<void> {
    await apiFetch(`/chat/conversations/${id}`, { method: 'DELETE' });
    chatStore.setState((s) => ({
      conversations: s.conversations.filter((c) => c.id !== id),
      activeConvId: s.activeConvId === id ? null : s.activeConvId,
    }));
  },

  setActiveConv(id: string | null): void {
    chatStore.setState({ activeConvId: id });
  },

  setActiveAsset(convId: string, asset: ActiveAsset | null): void {
    chatStore.setState((s) => ({
      assetByConv: asset
        ? { ...s.assetByConv, [convId]: asset }
        : Object.fromEntries(Object.entries(s.assetByConv).filter(([k]) => k !== convId)),
    }));
  },

  setMessages(convId: string, messages: ChatMessage[]): void {
    chatStore.setState((s) => ({
      messagesByConv: { ...s.messagesByConv, [convId]: messages },
    }));
  },

  upsertMessage(convId: string, msg: ChatMessage): void {
    chatStore.setState((s) => {
      const list = s.messagesByConv[convId] ?? [];
      const idx = list.findIndex((m) => m.id === msg.id);
      const next = idx >= 0 ? list.map((m) => (m.id === msg.id ? msg : m)) : [...list, msg];
      return { messagesByConv: { ...s.messagesByConv, [convId]: next } };
    });
  },

  setRun(convId: string, run: RunState | null): void {
    chatStore.setState((s) => {
      const next = { ...s.runsByConv };
      if (run) next[convId] = run;
      else delete next[convId];
      return { runsByConv: next };
    });
  },
};
