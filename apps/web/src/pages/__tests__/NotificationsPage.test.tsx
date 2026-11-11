// 通知接口路径断言：必须走 /pandaApi/systemMessage 前缀（集成核对修正项）
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { NotificationsPage } from '../NotificationsPage';
import { authActions } from '../../stores/auth';

function envelope(data: unknown) {
  return { code: 0, message: 'ok', data, request_id: 'r', timestamp: 1 };
}

const MESSAGES = envelope({
  items: [
    { id: 'm1', title: '回测完成', content: '策略 X 回测成功', type: 'task', status: 'unread', createdAt: '2026-11-11T10:00:00+08:00' },
    { id: 'm2', title: '算力扣费', content: '扣除 50 算力', type: 'wallet', status: 'read', createdAt: '2026-11-11T09:00:00+08:00' },
  ],
  total: 2,
  has_more: false,
  next_offset: null,
});

describe('NotificationsPage 接口路径', () => {
  it('getMessages 请求 /pandaApi/systemMessage/getMessages', async () => {
    authActions.login('t', { id: 'u1', username: 'demo' });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(MESSAGES), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('回测完成')).toBeInTheDocument());
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.startsWith('/pandaApi/systemMessage/getMessages'))).toBe(true);
    expect(urls.some((u) => u.includes('/pandaApi/getMessages') && !u.includes('systemMessage'))).toBe(false);
    vi.unstubAllGlobals();
    authActions.logout();
  });

  it('全部已读调用 /pandaApi/systemMessage/markRead', async () => {
    const user = userEvent.setup();
    authActions.login('t', { id: 'u1', username: 'demo' });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('markRead')) return Promise.resolve(new Response(JSON.stringify(envelope({ unreadCount: 0 })), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify(MESSAGES), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>,
    );
    const btn = await screen.findByRole('button', { name: '全部标为已读' });
    await user.click(btn);
    await waitFor(() => {
      const markCall = fetchMock.mock.calls.find(([u]) => String(u).includes('markRead'));
      expect(markCall).toBeDefined();
      expect(String(markCall![0])).toBe('/pandaApi/systemMessage/markRead');
    });
    vi.unstubAllGlobals();
    authActions.logout();
  });
});
