// 偏好 store 测试：主题解析、DOM 应用与持久化
import { beforeEach, describe, expect, it } from 'vitest';
import { prefsActions, prefsStore, resolvedTheme } from '../prefs';

describe('prefsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    prefsStore.setState({ theme: 'system', fontSize: 'md' });
  });

  it('resolvedTheme：light/direct、system 回退到 light（jsdom 无深色偏好）', () => {
    expect(resolvedTheme('light')).toBe('light');
    expect(resolvedTheme('dark')).toBe('dark');
    expect(resolvedTheme('system')).toBe('light');
  });

  it('setTheme 即时作用于 html[data-theme] 并持久化', () => {
    prefsActions.setTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(JSON.parse(localStorage.getItem('qa_prefs') ?? '{}').theme).toBe('dark');
  });

  it('setFontSize 作用于 html[data-fontsize]', () => {
    prefsActions.setFontSize('lg');
    expect(document.documentElement.dataset.fontsize).toBe('lg');
  });

  it('会话列表高度钳制在 [120, 640]', () => {
    prefsActions.setSessionsHeight(9999);
    expect(prefsStore.getState().sessionsHeight).toBe(640);
    prefsActions.setSessionsHeight(1);
    expect(prefsStore.getState().sessionsHeight).toBe(120);
  });
});
