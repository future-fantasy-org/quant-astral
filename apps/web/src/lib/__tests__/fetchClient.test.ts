// fetchClient 冒烟测试：信封解包 / 业务错误 / 401 跳转
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, ApiError } from '../fetchClient';
import { authActions, authStore } from '../../stores/auth';

function mockFetchOnce(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

describe('apiFetch 信封解包', () => {
  beforeEach(() => {
    authActions.login('t-token', { id: 'u1', username: 'demo' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    authActions.logout();
  });

  it('code=0 时返回 data', async () => {
    const fetchMock = mockFetchOnce(200, {
      code: 0,
      message: 'ok',
      data: { hello: 'world' },
      request_id: 'r1',
      timestamp: 1,
    });
    vi.stubGlobal('fetch', fetchMock);
    const data = await apiFetch<{ hello: string }>('/demo');
    expect(data).toEqual({ hello: 'world' });
    // 请求应带 Bearer 头
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer t-token');
  });

  it('code≠0 抛 ApiError 且保留 code/message', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchOnce(200, { code: 43001, message: '代码校验未通过', data: null, request_id: 'r2', timestamp: 1 }),
    );
    await expect(apiFetch('/demo')).rejects.toMatchObject({
      name: 'ApiError',
      code: 43001,
      message: '代码校验未通过',
    });
  });

  it('HTTP 401 业务码时清除 token 并跳转 /login', async () => {
    authActions.login('bad', { id: 'u1', username: 'demo' });
    vi.stubGlobal(
      'fetch',
      mockFetchOnce(200, { code: 40101, message: '未认证', data: null, request_id: 'r3', timestamp: 1 }),
    );
    const hrefSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { ...window.location, set href(v: string) { hrefSpy(v); } },
      configurable: true,
    });
    await expect(apiFetch('/demo')).rejects.toBeInstanceOf(ApiError);
    expect(authStore.getState().token).toBeNull();
    expect(hrefSpy).toHaveBeenCalledWith('/login');
    delete (window as { location?: unknown }).location;
  });

  it('网络失败抛可读错误', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fail to fetch')));
    await expect(apiFetch('/demo')).rejects.toMatchObject({ code: -1 });
  });
});
