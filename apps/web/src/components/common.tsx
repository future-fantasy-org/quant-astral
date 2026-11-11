// 共享基础组件：三态视图、弹窗、分页器、内联提示
import { useEffect, useRef, type ReactNode } from 'react';

/** loading / empty / error 三态视图（契约 §9：所有列表页必备） */
export function StateView({
  state,
  loadingText = '加载中…',
  emptyText = '暂无数据',
  error,
  onRetry,
  children,
}: {
  state: 'loading' | 'empty' | 'error' | 'success';
  loadingText?: string;
  emptyText?: string;
  error?: string | null;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  if (state === 'loading') {
    return (
      <div className="qa-state" role="status" aria-label={loadingText}>
        <div className="qa-spinner" aria-hidden="true" />
        <span>{loadingText}</span>
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div className="qa-state" role="alert">
        <span>⚠️ {error ?? '加载失败'}</span>
        {onRetry && (
          <button className="qa-btn qa-btn--sm" onClick={onRetry}>
            重试
          </button>
        )}
      </div>
    );
  }
  if (state === 'empty') {
    return (
      <div className="qa-state">
        <span>{emptyText}</span>
        {children}
      </div>
    );
  }
  return <>{children}</>;
}

/** 通用受控弹窗：Escape 关闭、焦点管理 */
export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeBtnRef.current?.focus();
  }, []);
  return (
    <div
      className="qa-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className={`qa-modal ${wide ? 'qa-modal--wide' : ''}`}>
        <div className="qa-modal-header">
          <h2 style={{ fontSize: 'var(--qa-fs-title)' }}>{title}</h2>
          <button
            ref={closeBtnRef}
            className="qa-btn qa-btn--ghost qa-btn--sm"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>
        <div className="qa-modal-body">{children}</div>
        {footer && <div className="qa-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

/** 简易分页器：offset/limit 风格，匹配契约分页参数 */
export function Pager({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (offset: number) => void;
}) {
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <nav className="qa-row" aria-label="分页" style={{ justifyContent: 'flex-end', padding: 8 }}>
      <button
        className="qa-btn qa-btn--sm"
        disabled={offset <= 0}
        onClick={() => onChange(Math.max(0, offset - limit))}
      >
        上一页
      </button>
      <span className="qa-muted" style={{ fontSize: 'var(--qa-fs-caption)' }}>
        第 {page} / {pages} 页 · 共 {total} 条
      </span>
      <button
        className="qa-btn qa-btn--sm"
        disabled={offset + limit >= total}
        onClick={() => onChange(offset + limit)}
      >
        下一页
      </button>
    </nav>
  );
}

/** 内联提示条 */
export function InlineNotice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'warning' | 'danger' | 'success';
  children: ReactNode;
}) {
  const color =
    kind === 'warning'
      ? 'var(--qa-warning)'
      : kind === 'danger'
        ? 'var(--qa-danger)'
        : kind === 'success'
          ? 'var(--qa-success)'
          : 'var(--qa-info)';
  return (
    <div
      role={kind === 'danger' ? 'alert' : 'note'}
      style={{
        borderLeft: `3px solid ${color}`,
        background: 'var(--qa-surface-muted)',
        borderRadius: 'var(--qa-radius-sm)',
        padding: '8px 12px',
        fontSize: 'var(--qa-fs-caption)',
        color: 'var(--qa-text-secondary)',
      }}
    >
      {children}
    </div>
  );
}

/** 页面头部：标题 + 说明 + 页面级操作 */
export function PageHeader({
  title,
  desc,
  actions,
}: {
  title: string;
  desc?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="qa-page-header">
      <div>
        <h1>{title}</h1>
        {desc && <p className="qa-page-desc">{desc}</p>}
      </div>
      {actions && <div className="qa-row">{actions}</div>}
    </header>
  );
}
