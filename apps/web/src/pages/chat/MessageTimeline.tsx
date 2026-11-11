// 消息时间线：用户消息（编辑重发）、助手消息部件（文本/活动/卡片/审批）、
// 反馈（点赞点踩互斥）、运行耗时
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../stores/createStore';
import { chatActions, chatStore, type ChatMessage, type ChatPart } from '../../stores/chat';
import { assetFromCardData } from './AssetPanel';
import { chatApi } from '../../lib/chatApi';
import { markStopping } from '../../lib/chatProjection';
import { uiActions } from '../../stores/ui';
import { InlineNotice } from '../../components/common';
import { fmtDateTime } from '../../lib/format';
import { RUN_STATUS_LABEL } from '../../types/api';

/** 单个部件渲染 */
function PartView({ convId, runId, part }: { convId: string; runId: string | null; part: ChatPart }) {
  const [expanded, setExpanded] = useState(part.kind !== 'activity');
  const [resolving, setResolving] = useState(false);
  const [resolved, setResolved] = useState<string | null>(
    part.status === 'approved' || part.status === 'rejected' ? part.status : null,
  );

  if (part.kind === 'text') {
    return (
      <div className="qa-part qa-part--text">
        {part.content.split('\n').map((line, i) => (
          <p key={i}>{line || '\u00a0'}</p>
        ))}
      </div>
    );
  }

  if (part.kind === 'activity') {
    return (
      <div className="qa-part qa-part--activity">
        <button
          className="qa-activity-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '▾' : '▸'} 执行过程
          {part.type === 'tool_call' && (
            <span className="qa-badge" style={{ marginLeft: 6 }}>
              工具 {String((part.data as { tool?: string })?.tool ?? '')}
            </span>
          )}
        </button>
        {expanded && (
          <div className="qa-activity-body qa-mono">
            {part.type === 'tool_call'
              ? JSON.stringify(part.data, null, 2)
              : part.content || JSON.stringify(part.data, null, 2)}
          </div>
        )}
      </div>
    );
  }

  if (part.kind === 'card') {
    // 结构化结果卡：通用 key-value 渲染 + 指标值着色
    const data = (part.data ?? {}) as Record<string, unknown>;
    return (
      <div className="qa-part qa-part--card">
        <div className="qa-row qa-row--between">
          <strong>{part.content || '结果'}</strong>
          <span className="qa-muted">{part.type}</span>
        </div>
        <table className="qa-table" aria-label="结果卡">
          <tbody>
            {Object.entries(data).map(([k, v]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                <td className={typeof v === 'number' ? (v > 0 ? 'qa-num--up' : v < 0 ? 'qa-num--down' : '') : ''}>
                  {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {(() => {
          const asset = assetFromCardData(part.data);
          if (!asset) return null;
          return (
            <button
              className="qa-btn qa-btn--sm qa-btn--accent"
              onClick={() => chatActions.setActiveAsset(convId, asset)}
            >
              ⧉ 在产物面板{asset.kind === 'strategy' ? '编辑策略' : '编辑因子'}
            </button>
          );
        })()}
      </div>
    );
  }

  if (part.kind === 'approval') {
    const d = (part.data ?? {}) as { approval_id?: string; action?: string; target?: string; summary?: string };
    const decision = resolved ?? null;
    return (
      <div className="qa-part qa-part--approval" role="region" aria-label="待审批事项">
        <div className="qa-row" style={{ gap: 8 }}>
          <span className="qa-badge qa-badge--accent">待审批</span>
          <strong>{d.action ?? '操作确认'}</strong>
          <span className="qa-muted">{d.target}</span>
        </div>
        <p style={{ margin: '8px 0' }}>{part.content || d.summary}</p>
        {runId && d.approval_id && !decision ? (
          <div className="qa-row">
            <button
              className="qa-btn qa-btn--primary qa-btn--sm"
              disabled={resolving}
              onClick={async () => {
                setResolving(true);
                try {
                  await chatApi.resolveApproval(runId, d.approval_id!, 'approve');
                  setResolved('approved');
                  uiActions.success('已批准');
                } catch (e) {
                  uiActions.error((e as Error).message);
                } finally {
                  setResolving(false);
                }
              }}
            >
              批准
            </button>
            <button
              className="qa-btn qa-btn--danger qa-btn--sm"
              disabled={resolving}
              onClick={async () => {
                setResolving(true);
                try {
                  await chatApi.resolveApproval(runId, d.approval_id!, 'reject');
                  setResolved('rejected');
                  uiActions.success('已拒绝');
                } catch (e) {
                  uiActions.error((e as Error).message);
                } finally {
                  setResolving(false);
                }
              }}
            >
              拒绝
            </button>
          </div>
        ) : (
          <span className="qa-badge">{decision === 'approved' ? '已批准' : decision === 'rejected' ? '已拒绝' : ''}</span>
        )}
      </div>
    );
  }
  return null;
}

/** 用户消息：可编辑重发（提示分支替换） */
function UserMessage({ convId, msg, running }: { convId: string; msg: ChatMessage; running: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(msg.content);
  const [busy, setBusy] = useState(false);

  const resend = async () => {
    setBusy(true);
    try {
      const resp = await chatApi.resend(msg.id, draft);
      // 截断分支：input 消息替换 + 新的 assistant 占位
      const list = chatStore.getState().messagesByConv[convId] ?? [];
      const idx = list.findIndex((m) => m.id === msg.id);
      const kept = idx >= 0 ? list.slice(0, idx) : list;
      chatActions.setMessages(convId, [
        ...kept,
        { ...msg, content: draft, created_at: new Date().toISOString() },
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
      setEditing(false);
      const { projectChatRun } = await import('../../lib/chatProjection');
      projectChatRun({
        conversationId: convId,
        runId: resp.run_id,
        eventsUrl: resp.events_url,
        outputMessageId: resp.output_message_id,
      });
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="qa-msg qa-msg--user" aria-label="用户消息">
      <div className="qa-msg-meta">
        <span>我</span>
        <time>{fmtDateTime(msg.created_at)}</time>
      </div>
      {editing ? (
        <div className="qa-msg-edit">
          <InlineNoticeWrap kind="warning">
            重新发送后，此消息之后的回复分支将被新运行结果替换；更早的对话保持不变。
          </InlineNoticeWrap>
          <textarea
            className="qa-textarea"
            rows={4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="编辑消息内容"
          />
          <div className="qa-row" style={{ justifyContent: 'flex-end' }}>
            <button className="qa-btn qa-btn--sm" onClick={() => setEditing(false)} disabled={busy}>
              取消
            </button>
            <button className="qa-btn qa-btn--primary qa-btn--sm" onClick={resend} disabled={busy || !draft.trim() || running}>
              {busy ? '提交中…' : '重新发送'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="qa-msg-bubble qa-msg-bubble--user">{msg.content}</div>
          <div className="qa-row qa-msg-actions">
            <button className="qa-btn qa-btn--ghost qa-btn--sm" onClick={() => { setDraft(msg.content); setEditing(true); }} disabled={running}>
              ✎ 编辑重发
            </button>
          </div>
        </>
      )}
    </article>
  );
}

function InlineNoticeWrap({ kind, children }: { kind: 'info' | 'warning' | 'danger' | 'success'; children: React.ReactNode }) {
  return <InlineNotice kind={kind}>{children}</InlineNotice>;
}

/** 助手消息 */
function AssistantMessage({ convId, msg, run }: { convId: string; msg: ChatMessage; run: { runId: string; status: string; startedAt: number; stopping: boolean } | null }): JSX.Element {
  const [elapsed, setElapsed] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!run) return;
    const t = window.setInterval(() => setElapsed(Date.now() - run.startedAt), 500);
    return () => window.clearInterval(t);
  }, [run]);

  const isStreaming = msg.status === 'running' || msg.status === 'queued';

  const setFeedback = async (fb: 'like' | 'dislike') => {
    const next = msg.feedback === fb ? null : fb; // 再次点击撤销；互斥
    try {
      await chatApi.feedback(msg.id, next);
      const list = chatStore.getState().messagesByConv[convId] ?? [];
      chatActions.setMessages(
        convId,
        list.map((m) => (m.id === msg.id ? { ...m, feedback: next } : m)),
      );
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  return (
    <article className="qa-msg qa-msg--assistant" aria-label="助手回复">
      <div className="qa-msg-meta">
        <span>QuantAstral</span>
        <time>{fmtDateTime(msg.created_at)}</time>
        {run && (
          <span className="qa-status qa-status--running">
            {RUN_STATUS_LABEL[run.status as keyof typeof RUN_STATUS_LABEL] ?? run.status} · {Math.floor(elapsed / 1000)}s
          </span>
        )}
        {!run && msg.status === 'failed' && <span className="qa-status qa-status--failed">失败</span>}
        {!run && msg.status === 'cancelled' && <span className="qa-status qa-status--cancelled">已取消</span>}
      </div>
      <div className="qa-msg-bubble qa-msg-bubble--assistant">
        {msg.parts.map((p) => (
          <PartView key={p.part_id} convId={convId} runId={run?.runId ?? null} part={p} />
        ))}
        {msg.parts.length === 0 && isStreaming && (
          <div className="qa-row" style={{ gap: 8 }}>
            <div className="qa-spinner" aria-hidden="true" />
            <span className="qa-muted">思考中…</span>
          </div>
        )}
        {msg.error && <InlineNoticeWrap kind="danger">{msg.error}</InlineNoticeWrap>}
      </div>
      {!isStreaming && msg.parts.length > 0 && (
        <div className="qa-row qa-msg-actions">
          <button
            className="qa-btn qa-btn--ghost qa-btn--sm"
            onClick={async () => {
              const text = msg.parts.filter((p) => p.kind === 'text').map((p) => p.content).join('\n');
              try {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              } catch { /* 剪贴板不可用 */ }
            }}
          >
            {copied ? '已复制' : '⧉ 复制'}
          </button>
          <button
            className="qa-btn qa-btn--ghost qa-btn--sm"
            aria-pressed={msg.feedback === 'like'}
            onClick={() => void setFeedback('like')}
          >
            👍{msg.feedback === 'like' ? ' ✓' : ''}
          </button>
          <button
            className="qa-btn qa-btn--ghost qa-btn--sm"
            aria-pressed={msg.feedback === 'dislike'}
            onClick={() => void setFeedback('dislike')}
          >
            👎{msg.feedback === 'dislike' ? ' ✓' : ''}
          </button>
        </div>
      )}
    </article>
  );
}

export function MessageTimeline({ convId }: { convId: string }) {
  const { messagesByConv, runsByConv } = useStore(chatStore);
  const messages = messagesByConv[convId] ?? [];
  const run = runsByConv[convId] ?? null;
  const bottomRef = useRef<HTMLDivElement>(null);

  // 新消息/流式更新时滚动到底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.parts.length]);

  // 运行中的停止控制（停止范围=当前对话运行）
  const stop = async () => {
    if (!run) return;
    try {
      await chatApi.cancelRun(run.runId);
      markStopping(convId);
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  return (
    <div className="qa-timeline" role="log" aria-label="对话消息">
      {messages.map((m) =>
        m.role === 'user' ? (
          <UserMessage key={m.id} convId={convId} msg={m} running={!!run} />
        ) : (
          <AssistantMessage key={m.id} convId={convId} msg={m} run={run} />
        ),
      )}
      {run?.stopping && (
        <div className="qa-row qa-muted" style={{ justifyContent: 'center', padding: 8 }}>
          <div className="qa-spinner" aria-hidden="true" /> 正在停止…
        </div>
      )}
      <div ref={bottomRef} />
      {run && !run.stopping && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: 8 }}>
          <button className="qa-btn qa-btn--sm" onClick={stop}>
            ⏹ 停止生成（仅停止当前对话运行）
          </button>
        </div>
      )}
    </div>
  );
}
