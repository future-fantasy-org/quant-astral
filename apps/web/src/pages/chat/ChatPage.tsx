// 对话工作台页面：空白模板态 / 会话时间线 + 输入器
// 运行期间切换模块再返回可继续查看（chatStore 保存会话状态，不重复提交）
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStore } from '../../stores/createStore';
import { chatActions, chatStore, type ChatMessage } from '../../stores/chat';
import { chatApi, type ChatTemplate } from '../../lib/chatApi';
import { projectChatRun } from '../../lib/chatProjection';
import { uiActions } from '../../stores/ui';
import { StateView } from '../../components/common';
import { TemplatesEmptyState } from './TemplatesEmptyState';
import { MessageTimeline } from './MessageTimeline';
import { Composer, type ComposerValue } from './Composer';
import { AssetPanelHost } from './AssetPanel';
import './ChatPage.css';

export function ChatPage() {
  const [params, setParams] = useSearchParams();
  const { activeConvId, conversations, runsByConv, messagesByConv } = useStore(chatStore);
  const convId = params.get('conv') ?? activeConvId;
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<string | undefined>();
  const run = convId ? runsByConv[convId] : null;

  // 激活会话同步
  useEffect(() => {
    chatActions.setActiveConv(convId);
  }, [convId]);

  // 加载会话消息（仅首次进入该会话时拉取；store 缓存后续复用）
  useEffect(() => {
    if (!convId || messagesByConv[convId]) return;
    let alive = true;
    setLoading(true);
    setLoadError(null);
    chatApi
      .messages(convId)
      .then((r) => {
        if (!alive) return;
        chatActions.setMessages(convId, r.messages);
        // 恢复未完成的运行：挂回事件流（切换模块后返回继续查看）
        const active = r.active_runs?.find((x) => ['queued', 'running', 'waiting_approval', 'cancelling'].includes(x.status));
        if (active) {
          const lastAssistant = [...r.messages].reverse().find((m) => m.role === 'assistant');
          if (lastAssistant) {
            projectChatRun({
              conversationId: convId,
              runId: active.run_id,
              eventsUrl: `/pandaApi/agent_quant/api/chat/runs/${active.run_id}/events`,
              outputMessageId: lastAssistant.id,
            });
          }
        }
      })
      .catch((e) => alive && setLoadError((e as Error).message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  const startRun = useCallback(
    async (v: ComposerValue, conv: string | undefined, templateId?: string) => {
      try {
        const resp = await chatApi.run({
          conversation_id: conv,
          input: v.input,
          model: v.model,
          reasoning_effort: v.reasoningEffort,
          approval_mode: v.approvalMode,
          skill_ids: v.skillIds.length ? v.skillIds : undefined,
          template_id: templateId,
        });
        // 无会话时后端自动创建：同步本地列表并跳转
        if (!conv) {
          await chatActions.loadConversations();
          setParams({ conv: resp.conversation_id });
        }
        const msgs = chatStore.getState().messagesByConv[resp.conversation_id] ?? [];
        const exists = msgs.some((m) => m.id === resp.output_message_id);
        const placeholder: ChatMessage = {
          id: resp.output_message_id,
          role: 'assistant',
          content: '',
          parts: [],
          status: 'queued',
          error: null,
          created_at: new Date().toISOString(),
        };
        const userMsg: ChatMessage = {
          id: resp.input_message_id,
          role: 'user',
          content: v.input,
          parts: [],
          status: 'done',
          error: null,
          created_at: new Date().toISOString(),
        };
        chatActions.setMessages(resp.conversation_id, [
          ...msgs,
          ...(exists ? [] : [userMsg, placeholder]),
        ]);
        projectChatRun({
          conversationId: resp.conversation_id,
          runId: resp.run_id,
          eventsUrl: resp.events_url,
          outputMessageId: resp.output_message_id,
        });
      } catch (e) {
        uiActions.error((e as Error).message);
      }
    },
    [setParams],
  );

  const onTemplatePick = async (t: ChatTemplate) => {
    if (convId) {
      await startRun(
        { input: t.prompt, model: 'default', reasoningEffort: 'medium', approvalMode: 'ask', skillIds: [] },
        convId,
        t.id,
      );
      return;
    }
    // 无激活会话：填入输入器供用户补充后发送
    setPrefill(`${t.prompt}`);
    window.setTimeout(() => setPrefill(undefined), 100);
  };

  const onTranslate = async (platform: string, code: string) => {
    try {
      const resp = await chatApi.translate(platform, code);
      await chatActions.loadConversations();
      setParams({ conv: resp.conversation_id });
      chatActions.setMessages(resp.conversation_id, [
        {
          id: resp.input_message_id,
          role: 'user',
          content: `请将以下外部策略源码（平台：${platform}）转写为平台策略：\n\n${code}`,
          parts: [],
          status: 'done',
          error: null,
          created_at: new Date().toISOString(),
        },
        {
          id: resp.output_message_id,
          role: 'assistant',
          content: '',
          parts: [],
          status: 'queued',
          error: null,
          created_at: new Date().toISOString(),
        },
      ]);
      projectChatRun({
        conversationId: resp.conversation_id,
        runId: resp.run_id,
        eventsUrl: resp.events_url,
        outputMessageId: resp.output_message_id,
      });
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  const conv = conversations.find((c) => c.id === convId);

  return (
    <div className="qa-chat-page">
      <div className="qa-chat-main">
      {convId && conv && (
        <header className="qa-chat-header">
          <h1 style={{ fontSize: 'var(--qa-fs-lead)' }}>{conv.title}</h1>
        </header>
      )}
      <div className="qa-chat-scroll">
        {!convId ? (
          <TemplatesEmptyState onPick={onTemplatePick} />
        ) : (
          <StateView
            state={loading ? 'loading' : loadError ? 'error' : 'success'}
            error={loadError}
            onRetry={() => chatActions.setActiveConv(null)}
          >
            <MessageTimeline convId={convId} />
          </StateView>
        )}
      </div>
      <Composer
        running={!!run}
        stopping={run?.stopping ?? false}
        prefill={prefill}
        onSend={(v) => void startRun(v, convId ?? undefined)}
        onStop={async () => {
          if (!run) return;
          try {
            await chatApi.cancelRun(run.runId);
            const { markStopping } = await import('../../lib/chatProjection');
            markStopping(convId!);
          } catch (e) {
            uiActions.error((e as Error).message);
          }
        }}
        onTranslate={(p, c) => void onTranslate(p, c)}
      />
      </div>
      {convId && <AssetPanelHost convId={convId} />}
    </div>
  );
}
