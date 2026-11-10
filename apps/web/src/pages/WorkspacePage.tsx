import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { apiDownload, apiFetch, apiPage, getAuthHeaders, API_PREFIX_EXPORT } from "../api/client";
import { useWallet } from "../state/wallet";
import {
  applyEvent,
  emptyProjection,
  type ChatPart,
  type ProjectionState,
} from "../state/chatProjection";

export interface Conversation {
  id: number;
  title: string;
  pinned: boolean;
  archived: boolean;
}

export interface ChatMessage {
  id: number;
  role: string;
  content: string;
  parts: ChatPart[];
  run_id: string | null;
  status: string | null;
  feedback: string | null;
}

export interface MessageSnapshot {
  conversation_id: number;
  messages: ChatMessage[];
  active_run: { id: string; status: string; events_url: string } | null;
  has_more: boolean;
}

export interface QuantSkill {
  id: string;
  name: string;
  description: string;
}

interface SubmitResult {
  conversation_id: number;
  input_message_id: number;
  output_message_id: number;
  run_id: string;
  status: string;
  events_url: string;
}

/** SSE 事件帧（服务端 event: <type>, data: JSON）。 */
interface SseEventData {
  seq: number;
  type: string;
  data: Record<string, unknown>;
}

/** 工作台：会话列表 + 消息流（SSE 增量投影）+ 输入区。 */
export function WorkspacePage() {
  const { id: routeId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const conversationId = routeId ? Number(routeId) : null;

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [projection, setProjection] = useState<ProjectionState>(emptyProjection);
  const [activeRun, setActiveRun] = useState<MessageSnapshot["active_run"]>(null);
  const [input, setInput] = useState("");
  const [model, setModel] = useState("default");
  const [effort, setEffort] = useState("medium");
  const [approvalMode, setApprovalMode] = useState("manual");
  const [status, setStatus] = useState("");
  const [selectedSkills, setSelectedSkills] = useState<QuantSkill[]>([]);
  const [skillPanel, setSkillPanel] = useState<{ open: boolean; query: string }>({ open: false, query: "" });
  const [skillResults, setSkillResults] = useState<QuantSkill[]>([]);
  const esRef = useRef<EventSource | null>(null);
  const projRef = useRef<ProjectionState>(emptyProjection);
  projRef.current = projection;

  const loadConversations = useCallback(async () => {
    try {
      const page = await apiPage<Conversation>("/chat/conversations", { offset: 0, limit: 50 });
      setConversations(page.items);
    } catch {
      /* 会话列表加载失败不阻塞页面 */
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const loadMessages = useCallback(async (cid: number) => {
    let snap: MessageSnapshot;
    try {
      snap = await apiFetch<MessageSnapshot>(`/chat/conversations/${cid}/messages`);
    } catch {
      return;
    }
    setMessages(snap.messages.slice().reverse());
    setActiveRun(snap.active_run);
    if (!snap.active_run) setProjection(emptyProjection);
    return snap;
  }, []);

  useEffect(() => {
    if (conversationId == null || Number.isNaN(conversationId)) {
      setMessages([]);
      setActiveRun(null);
      return;
    }
    void loadMessages(conversationId);
  }, [conversationId, loadMessages]);

  // SSE 订阅：增量投影，seq 去重由 reducer 保证
  useEffect(() => {
    if (!activeRun) return;
    const token = (getAuthHeaders().Authorization ?? "").replace("Bearer ", "");
    const startSeq = projRef.current.lastSeq;
    const es = new EventSource(
      `${API_PREFIX_EXPORT}${activeRun.events_url}?access_token=${encodeURIComponent(token)}&after_seq=${startSeq}`
    );
    esRef.current = es;
    const handler = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as SseEventData;
        const type = parsed.type ?? (ev.type as string);
        setProjection((prev) => applyEvent(prev, { seq: parsed.seq, type, data: parsed.data }));
        if (type === "run_terminal") {
          es.close();
          esRef.current = null;
          setActiveRun(null);
          if (conversationId != null) void loadMessages(conversationId);
          void loadConversations();
        }
      } catch {
        /* 忽略无法解析的帧 */
      }
    };
    for (const t of ["part_created", "part_appended", "part_updated", "run_terminal", "approval_created", "artifact_created", "run_created", "skill_run_created", "skill_run_terminal"]) {
      es.addEventListener(t, handler as EventListener);
    }
    return () => {
      es.close();
      esRef.current = null;
    };
  }, [activeRun, conversationId, loadMessages, loadConversations]);

  // `/` 触发技能检索浮层：输入以 / 结尾（或 / 后跟随检索词）时打开
  useEffect(() => {
    const m = /(?:^|\s)\/([^\s]*)$/.exec(input);
    if (m) {
      setSkillPanel({ open: true, query: m[1] });
    } else if (skillPanel.open) {
      setSkillPanel({ open: false, query: "" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  useEffect(() => {
    if (!skillPanel.open) return;
    const ctrl = new AbortController();
    apiPage<QuantSkill>("/quant-skills", { q: skillPanel.query || undefined, offset: 0, limit: 10 })
      .then((p) => setSkillResults(p.items))
      .catch(() => setSkillResults([]));
    void ctrl;
  }, [skillPanel.open, skillPanel.query]);

  const pickSkill = (sk: QuantSkill) => {
    setSelectedSkills((prev) => (prev.some((x) => x.id === sk.id) ? prev : [...prev, sk]));
    setInput((v) => v.replace(/(?:^|\s)\/[^\s]*$/, "").trimEnd());
    setSkillPanel({ open: false, query: "" });
  };

  const removeSkill = (id: string) => {
    setSelectedSkills((prev) => prev.filter((x) => x.id !== id));
  };

  const submit = async () => {
    const text = input.trim();
    if (!text && selectedSkills.length === 0) return;
    setInput("");
    setStatus("");
    try {
      const res = await apiFetch<SubmitResult>("/chat/runs", {
        method: "POST",
        body: JSON.stringify({
          input: text,
          model,
          reasoning_effort: effort,
          approval_mode: approvalMode,
          conversation_id: conversationId ?? undefined,
          skill_id: selectedSkills[0]?.id,
        }),
      });
      setSelectedSkills([]);
      setProjection(emptyProjection);
      setActiveRun({ id: res.run_id, status: res.status, events_url: res.events_url });
      void useWallet.getState().refresh(); // 任务受理后刷新算力余额
      if (conversationId == null || res.conversation_id !== conversationId) {
        navigate(`/conversations/${res.conversation_id}`);
      } else {
        await loadMessages(conversationId);
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "发送失败");
    }
  };

  const stop = async () => {
    if (!activeRun) return;
    await apiFetch(`/chat/runs/${activeRun.id}/cancel`, { method: "POST" });
    setStatus("正在停止…");
  };

  const resolveApproval = async (runId: string, approvalId: unknown, decision: string) => {
    await apiFetch(
      `/chat/runs/${runId}/strategy-create-approvals/${approvalId}/resolve`,
      { method: "POST", body: JSON.stringify({ decision }) }
    );
    if (conversationId != null) await loadMessages(conversationId);
  };

  const setFeedback = async (mid: number, feedback: string | null) => {
    await apiFetch(`/chat/messages/${mid}/feedback`, {
      method: "PUT",
      body: JSON.stringify({ feedback }),
    });
    setMessages((prev) =>
      prev.map((m) => (m.id === mid ? { ...m, feedback } : m))
    );
  };

  const newConversation = () => navigate("/");
  const togglePin = async (c: Conversation) => {
    await apiFetch(`/chat/conversations/${c.id}`, {
      method: "PATCH",
      body: JSON.stringify({ pinned: !c.pinned }),
    });
    void loadConversations();
  };
  const rename = async (c: Conversation) => {
    const title = window.prompt("重命名会话", c.title);
    if (!title) return;
    await apiFetch(`/chat/conversations/${c.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    });
    void loadConversations();
  };
  const remove = async (c: Conversation) => {
    await apiFetch(`/chat/conversations/${c.id}`, { method: "DELETE" });
    if (conversationId === c.id) navigate("/");
    void loadConversations();
  };

  const streamingParts = projection.parts;

  return (
    <div data-testid="workspace" className="workspace">
      <aside className="conversation-list" data-testid="conversation-list">
        <button data-testid="new-conversation" onClick={newConversation}>
          新建会话
        </button>
        <ul>
          {conversations.map((c) => (
            <li key={c.id} style={{ fontWeight: c.pinned ? 700 : 400 }}>
              <button data-testid={`conv-${c.id}`} onClick={() => navigate(`/conversations/${c.id}`)}>
                {c.pinned ? "📌 " : ""}
                {c.title}
              </button>
              <button aria-label={`pin-${c.id}`} onClick={() => void togglePin(c)}>
                {c.pinned ? "取消置顶" : "置顶"}
              </button>
              <button aria-label={`rename-${c.id}`} onClick={() => void rename(c)}>
                重命名
              </button>
              <button aria-label={`delete-${c.id}`} onClick={() => void remove(c)}>
                删除
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="chat-area">
        <div className="messages" data-testid="messages">
          {messages.map((m) => (
            <div key={m.id} data-testid={`message-${m.id}`} className={`msg msg-${m.role}`}>
              <span className="role">{m.role === "user" ? "我" : "助手"}</span>
              {m.parts.length > 0 ? (
                <MessageParts
                  parts={m.parts}
                  runId={m.run_id}
                  onResolve={resolveApproval}
                />
              ) : (
                <span>{m.content}</span>
              )}
              {m.role === "assistant" && m.status !== "running" && (
                <span className="feedback" data-testid={`feedback-${m.id}`}>
                  <button
                    aria-label={`like-${m.id}`}
                    style={{ opacity: m.feedback === "like" ? 1 : 0.5 }}
                    onClick={() => void setFeedback(m.id, m.feedback === "like" ? null : "like")}
                  >
                    👍
                  </button>
                  <button
                    aria-label={`dislike-${m.id}`}
                    style={{ opacity: m.feedback === "dislike" ? 1 : 0.5 }}
                    onClick={() => void setFeedback(m.id, m.feedback === "dislike" ? null : "dislike")}
                  >
                    👎
                  </button>
                </span>
              )}
            </div>
          ))}
          {streamingParts.length > 0 && (
            <div data-testid="streaming-parts" className="msg msg-assistant">
              <span className="role">助手</span>
              <MessageParts parts={streamingParts} runId={activeRun?.id ?? null} onResolve={resolveApproval} />
              {projection.runStatus === "running" || activeRun ? (
                <span className="spinner" data-testid="activity-spinner" role="status" aria-label="执行中" />
              ) : null}
              {projection.error && <span style={{ color: "red" }}>{projection.error}</span>}
            </div>
          )}
        </div>

        {status && <div role="status">{status}</div>}

        <div className="composer" data-testid="composer">
          {selectedSkills.length > 0 && (
            <div data-testid="skill-chips" className="skill-chips">
              {selectedSkills.map((sk) => (
                <span key={sk.id} className="skill-chip" data-testid={`skill-chip-${sk.id}`}>
                  {sk.name}
                  <button aria-label={`remove-skill-${sk.id}`} onClick={() => removeSkill(sk.id)}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {skillPanel.open && (
            <div data-testid="skill-overlay" className="skill-overlay">
              {skillResults.length === 0 && <div>无匹配技能</div>}
              {skillResults.map((sk) => (
                <button key={sk.id} data-testid={`skill-option-${sk.id}`} onClick={() => pickSkill(sk)}>
                  {sk.name}（{sk.id}）— {sk.description}
                </button>
              ))}
            </div>
          )}
          <textarea
            data-testid="chat-input"
            value={input}
            rows={3}
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-options">
            <select data-testid="model-select" value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="default">默认模型</option>
              <option value="gpt-4o">gpt-4o</option>
            </select>
            <select data-testid="effort-select" value={effort} onChange={(e) => setEffort(e.target.value)}>
              <option value="low">思考:低</option>
              <option value="medium">思考:中</option>
              <option value="high">思考:高</option>
            </select>
            <select
              data-testid="approval-select"
              value={approvalMode}
              onChange={(e) => setApprovalMode(e.target.value)}
            >
              <option value="manual">人工确认</option>
              <option value="auto">自动执行</option>
            </select>
            <button data-testid="send-btn" onClick={() => void submit()}>
              发送
            </button>
            {activeRun && (
              <button data-testid="stop-btn" onClick={() => void stop()}>
                停止生成
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

/** 渲染消息部件：文本、活动、卡片（含审批卡）。 */
export function MessageParts({
  parts,
  runId,
  onResolve,
}: {
  parts: ChatPart[];
  runId: string | null;
  onResolve: (runId: string, approvalId: unknown, decision: string) => Promise<void>;
}) {
  return (
    <div className="parts">
      {parts.map((p) => {
        if (p.kind === "card" && p.category === "approval") {
          const data = (p.data ?? {}) as Record<string, unknown>;
          const validation = (data.validation ?? {}) as { ok?: boolean };
          return (
            <div key={p.id} className="approval-card" data-testid={`approval-${String(data.approval_id)}`}>
              <div>
                待审批：{String(data.name ?? "")}（{String(data.market ?? "")}）
                {validation.ok === false && <span style={{ color: "red" }}> 校验未通过</span>}
              </div>
              {typeof data.kind === "string" && data.kind !== "strategy_create" && (
                <div>动作类型：{String(data.kind)}</div>
              )}
              <pre className="approval-code">{String(data.code ?? "")}</pre>
              <button
                data-testid={`approve-${String(data.approval_id)}`}
                onClick={() => runId && void onResolve(runId, data.approval_id, "approved")}
              >
                批准
              </button>
              <button
                data-testid={`reject-${String(data.approval_id)}`}
                onClick={() => runId && void onResolve(runId, data.approval_id, "rejected")}
              >
                拒绝
              </button>
            </div>
          );
        }
        if (p.kind === "card" && p.category === "skill_run") {
          const data = (p.data ?? {}) as Record<string, unknown>;
          const artifacts = (data.artifacts ?? []) as Record<string, unknown>[];
          return (
            <div key={p.id} className="skill-run-card" data-testid={`skill-run-${String(data.run_id)}`}>
              <h4>QuantSkill 运行：{String(data.skill_id ?? "")}</h4>
              <dl data-testid="skill-run-fields">
                <dt>command</dt>
                <dd data-testid="skill-run-command">{String(data.command ?? "")}</dd>
                <dt>status</dt>
                <dd data-testid="skill-run-status">{String(data.status ?? "")}</dd>
                <dt>exit_code</dt>
                <dd data-testid="skill-run-exit-code">{String(data.exit_code ?? "--")}</dd>
                <dt>validation_status</dt>
                <dd data-testid="skill-run-validation">{String(data.validation_status ?? "")}</dd>
              </dl>
              <details data-testid="skill-run-stdout">
                <summary>stdout</summary>
                <pre>{String(data.stdout ?? "")}</pre>
              </details>
              {(data.stderr ? <pre data-testid="skill-run-stderr">{String(data.stderr)}</pre> : null)}
              <div data-testid="skill-run-files">
                {artifacts.map((a) => (
                  <div key={String(a.path)} data-testid={`skill-file-${String(a.path)}`}>
                    [{String(a.kind === "generated" ? "生成" : "源")}] {String(a.path)}（{String(a.size_bytes)}B）{" "}
                    <a
                      href="#download"
                      onClick={(e) => {
                        e.preventDefault();
                        void apiDownload(String(a.download_url), String(a.path).split("/").pop() ?? String(a.path));
                      }}
                    >
                      下载
                    </a>
                  </div>
                ))}
              </div>
            </div>
          );
        }
        if (p.kind === "card") {
          return (
            <div key={p.id} className="card" data-testid={`card-${p.category ?? p.id}`}>
              {p.category === "artifact" && (
                <span>
                  已创建资产：{String((p.data as Record<string, unknown>)?.name ?? "")}
                </span>
              )}
              {p.category === "intent" && (
                <span>
                  转写意图待确认，缺失项：
                  {((p.data as Record<string, unknown>)?.missing as string[] | undefined)?.join("、")}
                </span>
              )}
              {p.category === "backtest" && (
                <span>已提交回测运行：{String((p.data as Record<string, unknown>)?.run_id ?? "")}</span>
              )}
            </div>
          );
        }
        if (p.kind === "activity") {
          return (
            <div key={p.id} className="activity" data-testid={`activity-${p.id}`}>
              {p.status === "running" ? "⏳ " : "✓ "}
              {p.category ?? ""}
            </div>
          );
        }
        return (
          <p key={p.id} className="text-part">
            {p.text}
          </p>
        );
      })}
    </div>
  );
}
