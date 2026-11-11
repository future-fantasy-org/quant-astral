// 登录页组件冒烟：注册/登录切换、提交成功写入 token
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { LoginPage } from '../LoginPage';
import { authStore } from '../../stores/auth';

vi.mock('react-router-dom', async (importOriginal) => {
  const mod = await importOriginal<typeof import('react-router-dom')>();
  return { ...mod, useNavigate: () => vi.fn() };
});

/** 表单提交按钮（与顶部“登录/注册”模式切换按钮区分） */
function submitButton(): HTMLButtonElement {
  return screen
    .getAllByRole('button')
    .map((b) => b as HTMLButtonElement)
    .find((b) => b.type === 'submit')!;
}

describe('LoginPage', () => {
  it('渲染品牌与登录表单，可切换到注册', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.getByAltText('QuantAstral 标志')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '注册' }));
    expect(submitButton()).toHaveTextContent('注册并登录');
  });

  it('提交登录成功后保存 token', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: 0,
            message: 'ok',
            data: { token: 'abc', user: { id: 'u1', username: 'demo' } },
            request_id: 'r',
            timestamp: 1,
          }),
          { status: 200 },
        ),
      ),
    );
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    await user.type(screen.getByLabelText('用户名'), 'demo');
    await user.type(screen.getByLabelText('密码'), 'demo123');
    await user.click(submitButton());
    await waitFor(() => expect(authStore.getState().token).toBe('abc'));
    vi.unstubAllGlobals();
  });
});
