/** 侧栏铃铛通知面板：未读数 30s 轮询，浮层列表滚动加载，一键已读（幂等）。 */
import { useCallback, useEffect, useState } from "react";
import { apiFetchFull } from "../api/client";

export interface NotificationMessage {
  id: number;
  title: string;
  content: string;
  type: string;
  status: string;
  createdAt: string;
}

export function useUnreadCount(pollMs = 30_000) {
  const [unread, setUnread] = useState<number>(0);
  const load = useCallback(async () => {
    try {
      const body = await apiFetchFull<{ unreadCount: number }>(
        "/pandaApi/systemMessage/summary"
      );
      setUnread(body.unreadCount);
    } catch {
      /* 通知服务不可用不阻塞页面 */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  return { unread, reload: load };
}

export function NotificationPanel() {
  const { unread, reload } = useUnreadCount();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<NotificationMessage[]>([]);
  const [pageNo, setPageNo] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  const loadMessages = useCallback(async (page: number, append: boolean) => {
    try {
      const body = await apiFetchFull<{
        messages: NotificationMessage[];
        hasMore: boolean;
      }>(`/pandaApi/systemMessage/getMessages?pageNo=${page}&pageSize=10`);
      setMessages((prev) =>
        append ? [...prev, ...body.messages] : body.messages
      );
      setHasMore(body.hasMore);
      setPageNo(page);
    } catch {
      /* 列表加载失败保持现状 */
    }
  }, []);

  const toggle = () => {
    if (!open) void loadMessages(1, false);
    setOpen((v) => !v);
  };

  const readAll = async () => {
    try {
      await apiFetchFull("/pandaApi/systemMessage/read-all");
      await reload();
      void loadMessages(1, false);
    } catch {
      /* 已读失败保持现状 */
    }
  };

  return (
    <div className="notif" data-testid="notification-panel">
      <button
        type="button"
        data-testid="notification-bell"
        onClick={toggle}
        aria-label="通知"
      >
        🔔
        {unread > 0 && (
          <span className="notif-badge" data-testid="notification-unread">
            {unread}
          </span>
        )}
      </button>
      {open && (
        <div className="notif-pop" data-testid="notification-list">
          <div className="notif-head">
            <span>通知</span>
            <button type="button" data-testid="notification-read-all" onClick={() => void readAll()}>
              一键已读
            </button>
          </div>
          <ul>
            {messages.map((m) => (
              <li key={m.id} data-status={m.status}>
                <strong>{m.title}</strong>
                <p>{m.content}</p>
              </li>
            ))}
            {messages.length === 0 && <li className="notif-empty">暂无通知</li>}
          </ul>
          {hasMore && (
            <button
              type="button"
              data-testid="notification-more"
              onClick={() => void loadMessages(pageNo + 1, true)}
            >
              加载更多
            </button>
          )}
        </div>
      )}
    </div>
  );
}
