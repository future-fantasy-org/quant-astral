// 组件冒烟：AppShell/侧栏导航与策略库三态
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../Sidebar';
import { StrategiesPage } from '../../pages/strategy/StrategiesPage';
import { authActions } from '../../stores/auth';

function envelope(data: unknown) {
  return { code: 0, message: 'ok', data, request_id: 'r', timestamp: 1 };
}

function okFetch(urls: Record<string, unknown>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    for (const [k, v] of Object.entries(urls)) {
      if (url.includes(k)) return Promise.resolve(new Response(JSON.stringify(envelope(v)), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(envelope({ items: [], total: 0, has_more: false, next_offset: null })), { status: 200 }));
  });
}

describe('Sidebar', () => {
  it('渲染品牌、六模块入口与底部入口', async () => {
    authActions.login('t', { id: 'u1', username: 'demo' });
    vi.stubGlobal('fetch', okFetch({ '/chat/conversations': { items: [], total: 0, has_more: false, next_offset: null } }));
    render(
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>,
    );
    expect(screen.getByText('QuantAstral')).toBeInTheDocument();
    for (const label of ['策略库', '因子库', '运行历史', '调优任务', '仿真盘', 'Qube 行情']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    await waitFor(() => expect(screen.getByRole('button', { name: /新建会话/ })).toBeInTheDocument());
    vi.unstubAllGlobals();
    authActions.logout();
  });
});

describe('StrategiesPage', () => {
  it('空数据显示空态与新建入口', async () => {
    vi.stubGlobal('fetch', okFetch({ '/strategy/page': { items: [], total: 0, has_more: false, next_offset: null } }));
    render(
      <MemoryRouter>
        <StrategiesPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(/暂无策略/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '＋ 股票策略' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('渲染策略卡片与市场筛选', async () => {
    vi.stubGlobal(
      'fetch',
      okFetch({
        '/strategy/page': {
          items: [
            {
              id: 's1', name: '双均线策略', description: 'MA5/MA20 金叉买入', market: 'stock',
              reference_market: 'stock', updated_at: '2026-11-01T10:00:00+08:00',
              last_run_summary: { status: 'succeeded', total_return: 0.12, sharpe: 1.3, max_drawdown: -0.08, created_at: '2026-11-01T10:00:00+08:00' },
              equity_thumbnail: [{ ts: '2026-01-01', equity: 1 }, { ts: '2026-06-01', equity: 1.1 }, { ts: '2026-11-01', equity: 1.12 }],
            },
          ],
          total: 1, has_more: false, next_offset: null,
        },
      }),
    );
    render(
      <MemoryRouter>
        <StrategiesPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('双均线策略')).toBeInTheDocument());
    expect(screen.getByText('12.0%')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '期货' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
