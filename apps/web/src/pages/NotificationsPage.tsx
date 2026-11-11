// 通知中心：滚动加载 + 单条/全部已读
import { useCallback, useEffect, useState } from 'react';
import { apiFetch, apiGetPage } from '../lib/fetchClient';
import type { Page } from '../types/api';
import { PageHeader, StateView } from '../components/common';
import { fmtDateTime } from '../lib/format';
import { uiActions } from '../stores/ui';

interface SysMessage {
  id: string;
  title: string;
  content: string;
  type: string;
  status: string; // read | unread
  createdAt: string;
}

export function NotificationsPage() {
  const [items, setItems] = useState<SysMessage[]>([]);
  const [state, setState] = useState<'loading' | 'error' | 'success' | 'empty'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageSize = 20;

  const load = useCallback(() => {
    setState('loading');
    apiGetPage<SysMessage>('/pandaApi/systemMessage/getMessages', { pageNo: 1, pageSize, offset: 0 })
      .then((p: Page<SysMessage> & { items: SysMessage[] }) => {
        setItems(p.items);
        setState(p.items.length === 0 ? 'empty' : 'success');
      })
      .catch((e) => {
        setError((e as Error).message);
        setState('error');
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const p = await apiGetPage<SysMessage>('/pandaApi/systemMessage/getMessages', { pageNo: Math.floor(offset / pageSize) + 2, pageSize, offset: offset + pageSize });
      setItems((prev) => [...prev, ...p.items]);
      setOffset((o) => o + pageSize);
    } catch (e) {
      uiActions.error((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const markRead = async (ids: string[] | 'all') => {
    try {
      await apiFetch('/pandaApi/systemMessage/markRead', { method: 'POST', body: { ids } });
      if (ids === 'all') setItems((prev) => prev.map((m) => ({ ...m, status: 'read' })));
      else setItems((prev) => prev.map((m) => (ids.includes(m.id) ? { ...m, status: 'read' } : m)));
    } catch (e) {
      uiActions.error((e as Error).message);
    }
  };

  return (
    <div className="qa-page" style={{ maxWidth: 760 }}>
      <PageHeader
        title="通知"
        desc="任务完成、取消与算力扣费消息。"
        actions={
          items.some((m) => m.status === 'unread') ? (
            <button className="qa-btn" onClick={() => void markRead('all')}>全部标为已读</button>
          ) : null
        }
      />
      <StateView state={state} error={error} onRetry={load} emptyText="暂无通知">
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {items.map((m) => (
            <li key={m.id} className={`qa-card qa-card-pad ${m.status === 'unread' ? 'qa-notice--unread' : ''}`}>
              <div className="qa-row qa-row--between">
                <strong>{m.status === 'unread' && <span aria-label="未读" style={{ color: 'var(--qa-accent-strong)' }}>● </span>}{m.title}</strong>
                <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>{fmtDateTime(m.createdAt)}</span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 'var(--qa-fs-caption)', color: 'var(--qa-text-secondary)' }}>{m.content}</p>
              {m.status === 'unread' && (
                <button className="qa-btn qa-btn--sm" style={{ marginTop: 8 }} onClick={() => void markRead([m.id])}>标为已读</button>
              )}
            </li>
          ))}
        </ul>
        {items.length >= pageSize && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <button className="qa-btn" disabled={loadingMore} onClick={loadMore}>{loadingMore ? '加载中…' : '加载更多'}</button>
          </div>
        )}
      </StateView>
    </div>
  );
}
