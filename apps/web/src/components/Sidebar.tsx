// 侧栏：严格按 UI 规格 §3.1
// 品牌+对话工作台+新建会话 / 可滚动会话列表（置顶·重命名·删除）/ 可拖动分隔线 /
// 六模块入口 / 收起图标态 / 底部 通知(未读徽标)·算力·设置·账户
import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useStore } from '../stores/createStore';
import { chatActions, chatStore } from '../stores/chat';
import { prefsActions, prefsStore, DEFAULT_SESSIONS_HEIGHT } from '../stores/prefs';
import { authActions, authStore } from '../stores/auth';
import { uiActions } from '../stores/ui';
import { apiFetch } from '../lib/fetchClient';
import { fmtDateTime } from '../lib/format';
import './Sidebar.css';

/** 模块入口（图标以简洁 SVG 内联） */
const MODULES = [
  { to: '/strategies', label: '策略库', icon: '▤' },
  { to: '/factors', label: '因子库', icon: 'ƒ' },
  { to: '/history', label: '运行历史', icon: '🕘' },
  { to: '/tuning', label: '调优任务', icon: '⚙' },
  { to: '/simulation', label: '仿真盘', icon: '◉' },
  { to: '/market', label: 'Qube 行情', icon: '₪' },
];

/** 会话项：置顶/重命名/删除更多操作 */
function ConversationItem({ conv, collapsed }: { conv: { id: string; title: string; pinned: boolean; last_message_at: string | null; unread: number }; collapsed: boolean }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(conv.title);
  const navigate = useNavigate();

  const more = async (action: 'pin' | 'rename' | 'delete') => {
    setMenuOpen(false);
    if (action === 'pin') {
      await chatActions.patchConversation(conv.id, { pinned: !conv.pinned });
    } else if (action === 'rename') {
      setRenaming(true);
    } else {
      const ok = await uiActions.confirm({
        title: '删除会话',
        body: `将删除会话「${conv.title}」及其全部消息；已生成的策略/因子资产会保留。`,
        confirmText: '删除',
        danger: true,
      });
      if (ok) await chatActions.deleteConversation(conv.id);
    }
  };

  return (
    <li
      className={`qa-conv-item ${renaming ? 'qa-conv-item--renaming' : ''}`}
      onClick={() => {
        chatActions.setActiveConv(conv.id);
        navigate(`/?conv=${conv.id}`);
      }}
    >
      {renaming ? (
        <form
          className="qa-row"
          style={{ width: '100%' }}
          onClick={(e) => e.stopPropagation()}
          onSubmit={async (e) => {
            e.preventDefault();
            if (draft.trim()) await chatActions.patchConversation(conv.id, { title: draft.trim() });
            setRenaming(false);
          }}
        >
          <input
            className="qa-input"
            value={draft}
            autoFocus
            aria-label="会话名称"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setRenaming(false);
            }}
            onBlur={() => setRenaming(false)}
          />
        </form>
      ) : (
        <>
          {!collapsed && conv.pinned && <span aria-hidden="true">📌</span>}
          <button
            className="qa-conv-btn"
            title={conv.title}
            aria-label={`会话：${conv.title}${conv.pinned ? '（已置顶）' : ''}`}
            aria-current={chatStore.getState().activeConvId === conv.id}
          >
            <span className="qa-conv-title">{collapsed ? conv.title.slice(0, 1) : conv.title}</span>
            {!collapsed && conv.last_message_at && (
              <span className="qa-conv-time">{fmtDateTime(conv.last_message_at)}</span>
            )}
          </button>
          {conv.unread > 0 && !collapsed && <span className="qa-conv-unread">{conv.unread}</span>}
          {!collapsed && (
            <span className="qa-conv-more-wrap">
              <button
                className="qa-conv-more"
                aria-label={`会话「${conv.title}」更多操作`}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((v) => !v);
                }}
              >
                ⋯
              </button>
              {menuOpen && (
                <ul className="qa-conv-menu" role="menu">
                  <li role="menuitem" onClick={(e) => { e.stopPropagation(); void more('pin'); }}>
                    {conv.pinned ? '取消置顶' : '置顶'}
                  </li>
                  <li role="menuitem" onClick={(e) => { e.stopPropagation(); void more('rename'); }}>
                    重命名
                  </li>
                  <li role="menuitem" className="qa-conv-menu--danger" onClick={(e) => { e.stopPropagation(); void more('delete'); }}>
                    删除会话
                  </li>
                </ul>
              )}
            </span>
          )}
        </>
      )}
    </li>
  );
}

export function Sidebar() {
  const { conversations, conversationsLoading, conversationsError } = useStore(chatStore);
  const { sidebarCollapsed, sessionsHeight } = useStore(prefsStore);
  const { user } = useStore(authStore);
  const [unread, setUnread] = useState(0);
  const [computing, setComputing] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    void chatActions.loadConversations();
  }, []);

  // 未读数与算力徽标（后端不可用时静默降级为不显示）
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const s = await apiFetch<{ unreadCount: number }>('/pandaApi/systemMessage/summary');
        if (alive) setUnread(s.unreadCount);
      } catch { /* 静默 */ }
      try {
        const w = await apiFetch<{ computingPower: number }>('/pandaApi/userWallet/myWallet');
        if (alive) setComputing(w.computingPower);
      } catch { /* 静默 */ }
    };
    void load();
    const timer = window.setInterval(load, 30000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // 可拖动分隔线：拖动调整会话列表高度，双击恢复默认
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      prefsActions.setSessionsHeight(e.clientY - 40);
    };
    const onUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const collapsed = sidebarCollapsed;

  return (
    <aside className={`qa-sidebar ${collapsed ? 'qa-sidebar--collapsed' : ''}`} aria-label="全局导航">
      {/* 品牌 + 对话工作台 */}
      <div className="qa-sidebar-top">
        <NavLink to="/" className="qa-brand" aria-label="QuantAstral 对话工作台">
          <img src="/logo.svg" alt="" width={collapsed ? 26 : 30} height={collapsed ? 26 : 30} />
          {!collapsed && <span className="qa-brand-name">QuantAstral</span>}
        </NavLink>
        {!collapsed && (
          <button
            className="qa-new-chat"
            onClick={async () => {
              const conv = await chatActions.createConversation();
              navigate(`/?conv=${conv.id}`);
            }}
          >
            ✚ 新建会话
          </button>
        )}
        {collapsed && (
          <button className="qa-sidebar-icon-btn" aria-label="新建会话" title="新建会话"
            onClick={async () => {
              const conv = await chatActions.createConversation();
              navigate(`/?conv=${conv.id}`);
            }}>
            ✚
          </button>
        )}
      </div>

      {/* 可滚动会话列表 */}
      {!collapsed && (
        <>
          <div className="qa-conv-scroll" style={{ maxHeight: sessionsHeight }}>
            {conversationsLoading ? (
              <div className="qa-state" style={{ minHeight: 60, color: 'var(--qa-sidebar-text)' }}>
                <div className="qa-spinner" aria-hidden="true" />
              </div>
            ) : conversationsError ? (
              <div className="qa-sidebar-hint">会话加载失败</div>
            ) : conversations.length === 0 ? (
              <div className="qa-sidebar-hint">暂无会话，点击上方“新建会话”开始</div>
            ) : (
              <ul className="qa-conv-list">
                {[...conversations]
                  .sort((a, b) => Number(b.pinned) - Number(a.pinned))
                  .map((c) => <ConversationItem key={c.id} conv={c} collapsed={false} />)}
              </ul>
            )}
          </div>
          {/* 可拖动分隔线（键盘可达：role=separator + arrow keys） */}
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="会话列表高度分隔线，可拖动或用上下方向键调整"
            tabIndex={0}
            className="qa-divider"
            onMouseDown={() => {
              draggingRef.current = true;
              document.body.style.cursor = 'row-resize';
            }}
            onDoubleClick={() => prefsActions.setSessionsHeight(DEFAULT_SESSIONS_HEIGHT)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') prefsActions.setSessionsHeight(sessionsHeight - 24);
              if (e.key === 'ArrowDown') prefsActions.setSessionsHeight(sessionsHeight + 24);
            }}
          />
        </>
      )}
      {collapsed && conversations.length > 0 && (
        <div className="qa-conv-scroll qa-conv-scroll--mini">
          <ul className="qa-conv-list">
            {conversations.slice(0, 8).map((c) => <ConversationItem key={c.id} conv={c} collapsed />)}
          </ul>
        </div>
      )}

      {/* 六个模块入口 */}
      <nav className="qa-modules" aria-label="研究模块">
        {MODULES.map((m) => (
          <NavLink
            key={m.to}
            to={m.to}
            className={({ isActive }) => `qa-module-link ${isActive ? 'qa-module-link--active' : ''}`}
            title={m.label}
          >
            <span aria-hidden="true">{m.icon}</span>
            {!collapsed && <span>{m.label}</span>}
          </NavLink>
        ))}
      </nav>

      {/* 收起控制 */}
      <button
        className="qa-collapse-btn"
        onClick={prefsActions.toggleSidebar}
        aria-label={collapsed ? '展开导航' : '收起导航'}
        title={collapsed ? '展开导航' : '收起导航'}
      >
        <span aria-hidden="true">{collapsed ? '»' : '«'}</span>
        {!collapsed && <span>收起</span>}
      </button>

      {/* 底部：通知 / 算力 / 设置 / 账户 */}
      <div className="qa-sidebar-bottom">
        <button
          className="qa-bottom-btn"
          title="通知"
          aria-label={`通知${unread > 0 ? `，${unread} 条未读` : ''}`}
          onClick={() => navigate('/notifications')}
        >
          🔔{!collapsed && <span>通知</span>}
          {unread > 0 && <span className="qa-unread-badge">{unread > 99 ? '99+' : unread}</span>}
        </button>
        <button
          className="qa-bottom-btn"
          title={computing === null ? '算力' : `剩余算力 ${computing}`}
          aria-label={`算力${computing === null ? '' : `：${computing}`}`}
          onClick={() => navigate('/wallet')}
        >
          ⚡{!collapsed && <span>算力{computing !== null ? ` ${computing}` : ''}</span>}
        </button>
        <NavLink to="/settings" className="qa-bottom-btn" title="设置" aria-label="设置">
          ⚙{!collapsed && <span>设置</span>}
        </NavLink>
        <button
          className="qa-bottom-btn"
          title={user?.username ?? '账户'}
          aria-label={`账户：${user?.username ?? '未登录'}`}
          onClick={async () => {
            const ok = await uiActions.confirm({
              title: '退出登录',
              body: '将清除本地登录状态并返回登录页。',
              confirmText: '退出',
            });
            if (ok) {
              authActions.logout();
              navigate('/login');
            }
          }}
        >
          👤{!collapsed && <span>{user?.username ?? '账户'}</span>}
        </button>
      </div>
    </aside>
  );
}
