// W9 产物面板测试：asset_card 提取、面板状态与宽度持久化、面板体冒烟
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { assetFromCardData, AssetPanelHost } from '../AssetPanel';
import { chatActions, chatStore } from '../../../stores/chat';
import { prefsActions, prefsStore } from '../../../stores/prefs';
import { authActions } from '../../../stores/auth';

function envelope(data: unknown) {
  return { code: 0, message: 'ok', data, request_id: 'r', timestamp: 1 };
}

describe('assetFromCardData', () => {
  it('从 asset_card 数据提取策略/因子引用', () => {
    expect(assetFromCardData({ strategy_id: 's1', name: 'x' })).toEqual({ kind: 'strategy', id: 's1' });
    expect(assetFromCardData({ factor_id: 'f1', name: 'y' })).toEqual({ kind: 'factor', id: 'f1' });
    expect(assetFromCardData({ name: '无引用' })).toBeNull();
    expect(assetFromCardData(null)).toBeNull();
  });
});

describe('产物面板状态', () => {
  it('setActiveAsset 按会话设置/清除且互不影响其它会话', () => {
    chatActions.setActiveAsset('c1', { kind: 'strategy', id: 's1' });
    chatActions.setActiveAsset('c2', { kind: 'factor', id: 'f1' });
    expect(chatStore.getState().assetByConv.c1).toEqual({ kind: 'strategy', id: 's1' });
    chatActions.setActiveAsset('c1', null);
    expect(chatStore.getState().assetByConv.c1).toBeUndefined();
    expect(chatStore.getState().assetByConv.c2).toEqual({ kind: 'factor', id: 'f1' });
  });

  it('面板宽度钳制并持久化', () => {
    prefsActions.setAssetPanelWidth(9999);
    expect(prefsStore.getState().assetPanelWidth).toBe(760);
    prefsActions.setAssetPanelWidth(50);
    expect(prefsStore.getState().assetPanelWidth).toBe(300);
    expect(JSON.parse(localStorage.getItem('qa_prefs') ?? '{}').assetPanelWidth).toBe(300);
  });
});

describe('AssetPanelHost', () => {
  it('无活动产物不渲染；有策略产物时加载并展示编辑入口', async () => {
    authActions.login('t', { id: 'u1', username: 'demo' });
    const { container, unmount } = render(
      <MemoryRouter>
        <AssetPanelHost convId="cx" />
      </MemoryRouter>,
    );
    expect(container.querySelector('.qa-asset-panel')).toBeNull();
    unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/strategy/s9')) {
          return Promise.resolve(
            new Response(
              JSON.stringify(
                envelope({
                  id: 's9', name: '双均线', description: 'desc', market: 'stock', reference_market: 'stock',
                  code: 'STRATEGY_PARAMS = {}\ndef initialize(ctx):\n    pass\n',
                  parameters: { backtest: {}, strategy: {} }, revision: 1,
                  created_at: '2026-01-01T00:00:00+08:00', updated_at: '2026-01-01T00:00:00+08:00',
                }),
              ),
              { status: 200 },
            ),
          );
        }
        if (url.includes('/validate-code')) {
          return Promise.resolve(new Response(JSON.stringify(envelope({ ok: true, errors: [], code_hash: 'h' })), { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify(envelope({ items: [], total: 0, has_more: false, next_offset: null })), { status: 200 }),
        );
      }),
    );

    chatActions.setActiveAsset('cx', { kind: 'strategy', id: 's9' });
    render(
      <MemoryRouter>
        <AssetPanelHost convId="cx" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('双均线')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '▶ 运行回测' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /保存/ })).toBeDisabled(); // 无修改时禁用
    expect(screen.getByRole('separator', { name: /产物面板宽度/ })).toBeInTheDocument();

    vi.unstubAllGlobals();
    authActions.logout();
    chatActions.setActiveAsset('cx', null);
  });
});
