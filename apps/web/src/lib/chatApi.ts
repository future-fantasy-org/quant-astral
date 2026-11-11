// 对话域 API 封装（契约 §2）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page } from '../types/api';
import type { ChatMessage } from '../stores/chat';

export interface ChatTemplate {
  id: string;
  group: string; // 策略/因子/数据查询/QuantSkill/工具（由后端给出）
  name: string;
  market?: string;
  description: string;
  prompt: string;
  auto_backtest?: boolean;
}

export interface ModelInfo {
  id: string;
  name?: string;
}

export interface ChatModelsResp {
  models: ModelInfo[];
  reasoning_efforts: string[];
}

export interface QuantSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  inputs: { key: string; label: string; type: string; options?: string[] }[];
}

export interface ChatRunResp {
  conversation_id: string;
  input_message_id: string;
  output_message_id: string;
  run_id: string;
  events_url: string;
  status: string;
}

export const chatApi = {
  templates(): Promise<ChatTemplate[]> {
    // 契约未给出确切包裹形状，兼容 {items:[...]} 与直接数组
    return apiFetch<ChatTemplate[] | Page<ChatTemplate>>('/chat/templates').then((r) =>
      Array.isArray(r) ? r : r.items ?? [],
    );
  },

  models(): Promise<ChatModelsResp> {
    return apiFetch<ChatModelsResp>('/chat/models');
  },

  skills(q = ''): Promise<QuantSkill[]> {
    return apiGetPage<QuantSkill>('/quant-skills', { q, limit: 50 }).then((p) => p.items);
  },

  messages(convId: string): Promise<{
    conversation_id: string;
    messages: ChatMessage[];
    active_runs: { run_id: string; status: string }[];
    has_more: boolean;
  }> {
    return apiFetch(`/chat/conversations/${convId}/messages?offset=0&limit=100`);
  },

  /** 发起 Agent 运行（无 conversation_id 时后端自动建会话） */
  run(body: {
    conversation_id?: string;
    input: string;
    model: string;
    reasoning_effort: string;
    approval_mode: 'ask' | 'auto';
    active_strategy_id?: string;
    active_factor_id?: string;
    skill_ids?: string[];
    template_id?: string;
  }): Promise<ChatRunResp> {
    return apiFetch<ChatRunResp>('/chat/runs', { method: 'POST', body });
  },

  cancelRun(runId: string): Promise<void> {
    return apiFetch(`/chat/runs/${runId}/cancel`, { method: 'POST' });
  },

  feedback(messageId: string, feedback: 'like' | 'dislike' | null): Promise<void> {
    return apiFetch(`/chat/messages/${messageId}/feedback`, {
      method: 'PUT',
      body: { feedback },
    });
  },

  /** 编辑重发：原消息之后的旧分支被替换 */
  resend(messageId: string, input: string, opts?: { model?: string; reasoning_effort?: string; approval_mode?: string }): Promise<ChatRunResp> {
    return apiFetch<ChatRunResp>(`/chat/messages/${messageId}/resend`, {
      method: 'POST',
      body: { input, ...opts },
    });
  },

  approvalDraft(runId: string, approvalId: string): Promise<unknown> {
    return apiFetch(`/chat/runs/${runId}/strategy-create-approvals/${approvalId}/draft`);
  },

  resolveApproval(runId: string, approvalId: string, decision: 'approve' | 'reject'): Promise<void> {
    return apiFetch(`/chat/runs/${runId}/strategy-create-approvals/${approvalId}/resolve`, {
      method: 'POST',
      body: { decision },
    });
  },

  translate(sourcePlatform: string, code: string): Promise<ChatRunResp> {
    return apiFetch<ChatRunResp>('/chat/translate', {
      method: 'POST',
      body: { source_platform: sourcePlatform, code },
    });
  },
};
