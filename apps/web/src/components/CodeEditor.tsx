// 代码编辑器：行号 + 简易 Python 语法高亮（token 正则）+ 只读切换
// 实现：透明 textarea 叠加高亮 <pre>；两层数据同源，滚动同步
import { useMemo, useRef } from 'react';
import './CodeEditor.css';

/** 简易 Python tokenizer：注释/字符串/关键字/数字/内置 */
const TOKEN_RE =
  /(#[^\n]*)|('''[\s\S]*?'''|"""[\s\S]*?"""|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")|\b(def|class|if|elif|else|for|while|return|import|from|as|in|not|and|or|is|None|True|False|try|except|finally|with|lambda|global|pass|break|continue)\b|\b(\d+\.?\d*)\b|\b(initialize|handle_bar|handle_tick|STRATEGY_PARAMS|Factor|compute|ctx|math|statistics|rank|mean|std|ts_max|ts_min|ts_rank|delay|log|abs|sign)\b/g;

function highlight(code: string): string {
  const esc = code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return esc.replace(TOKEN_RE, (m, comment, str, kw, num, builtin) => {
    if (comment) return `<span class="tok-comment">${comment}</span>`;
    if (str) return `<span class="tok-string">${str}</span>`;
    if (kw) return `<span class="tok-kw">${kw}</span>`;
    if (num) return `<span class="tok-num">${num}</span>`;
    if (builtin) return `<span class="tok-builtin">${builtin}</span>`;
    return m;
  });
}

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  errorLine,
  ariaLabel = '策略代码编辑器',
}: {
  value: string;
  onChange?: (v: string) => void;
  readOnly?: boolean;
  /** 校验错误定位行（高亮背景） */
  errorLine?: number;
  ariaLabel?: string;
}) {
  const preRef = useRef<HTMLPreElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const lines = useMemo(() => value.split('\n'), [value]);
  const html = useMemo(() => highlight(value), [value]);

  const syncScroll = () => {
    if (preRef.current && taRef.current) {
      preRef.current.scrollTop = taRef.current.scrollTop;
      preRef.current.scrollLeft = taRef.current.scrollLeft;
    }
  };

  // Tab 输入两个空格
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const { selectionStart: s, selectionEnd: en } = ta;
      const next = value.slice(0, s) + '  ' + value.slice(en);
      onChange?.(next);
      requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2));
    }
  };

  return (
    <div className={`qa-code-editor ${readOnly ? 'qa-code-editor--readonly' : ''}`} aria-label={ariaLabel}>
      <div className="qa-code-gutter" aria-hidden="true">
        {lines.map((_, i) => (
          <div key={i} className={errorLine === i + 1 ? 'qa-code-line--error' : ''}>
            {i + 1}
          </div>
        ))}
      </div>
      <div className="qa-code-body">
        <pre ref={preRef} className="qa-code-highlight" aria-hidden="true">
          <code dangerouslySetInnerHTML={{ __html: `${html}\n` }} />
        </pre>
        <textarea
          ref={taRef}
          className="qa-code-input"
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          aria-label={ariaLabel}
          onChange={(e) => onChange?.(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}
