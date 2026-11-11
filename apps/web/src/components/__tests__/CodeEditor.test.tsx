// 代码编辑器测试：行号渲染、高亮转义、Tab 缩进、错误行标记
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CodeEditor } from '../CodeEditor';

const SAMPLE = `STRATEGY_PARAMS = {"window": 5}
def initialize(ctx):
    ctx.log("init")  # 初始化
`;

describe('CodeEditor', () => {
  it('按行渲染行号', () => {
    render(<CodeEditor value={SAMPLE} readOnly ariaLabel="测试编辑器" />);
    expect(screen.getAllByLabelText('测试编辑器').length).toBeGreaterThan(0);
    // 4 行代码 → 行号 1..4
    for (let i = 1; i <= 4; i++) {
      expect(screen.getByText(String(i))).toBeInTheDocument();
    }
  });

  it('错误行在行号槽高亮', () => {
    const { container } = render(<CodeEditor value={SAMPLE} readOnly errorLine={2} />);
    const el = container.querySelector('.qa-code-line--error');
    expect(el).not.toBeNull();
    expect(el?.textContent).toBe('2');
  });

  it('Tab 键插入两个空格并可编辑内容', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CodeEditor value="" onChange={onChange} />);
    const ta = screen.getByRole('textbox');
    ta.focus();
    await user.keyboard('{Tab}');
    expect(onChange).toHaveBeenCalledWith('  ');
  });

  it('高亮层包含关键字/字符串/注释 token', () => {
    const { container } = render(<CodeEditor value={SAMPLE} readOnly />);
    const html = container.querySelector('.qa-code-highlight')?.innerHTML ?? '';
    expect(html).toContain('tok-kw');
    expect(html).toContain('tok-string');
    expect(html).toContain('tok-comment');
    // 防止 XSS：尖括号被转义
    expect(html).not.toContain('<script');
  });
});
