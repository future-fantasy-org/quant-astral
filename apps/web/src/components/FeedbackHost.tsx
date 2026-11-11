// 全局 toast + 确认弹窗容器：挂在 AppShell 顶层
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../stores/createStore';
import { uiActions, uiStore } from '../stores/ui';

export function ToastHost() {
  const { toasts } = useStore(uiStore);
  return (
    <div className="qa-toast-container" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`qa-toast qa-toast--${t.kind}`}>
          {t.kind === 'success' ? '✓ ' : t.kind === 'error' ? '✕ ' : ''}
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** 确认弹窗：焦点移入、Escape 关闭、关闭后焦点返回触发按钮（§6） */
export function ConfirmHost() {
  const { confirm } = useStore(uiStore);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [nameInput, setNameInput] = useState('');

  // 打开新确认时重置名称输入并把焦点移入弹窗
  useEffect(() => {
    setNameInput('');
    if (!confirm) return;
    if (confirm.confirmName) inputRef.current?.focus();
    else cancelRef.current?.focus();
  }, [confirm]);

  if (!confirm) return null;
  const nameOk = !confirm.confirmName || nameInput.trim() === confirm.confirmName.expect;

  const close = (ok: boolean) => {
    if (ok && !nameOk) return;
    uiActions.settleConfirm(ok);
  };

  return (
    <div
      className="qa-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={confirm.title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close(false);
      }}
    >
      <div className="qa-modal">
        <div className="qa-modal-header">
          <h2 style={{ fontSize: 'var(--qa-fs-title)' }}>{confirm.title}</h2>
        </div>
        <div className="qa-modal-body">
          {confirm.body && <p style={{ marginTop: 0, whiteSpace: 'pre-wrap' }}>{confirm.body}</p>}
          {confirm.confirmName && (
            <div className="qa-field">
              <label htmlFor="qa-confirm-name">
                {confirm.confirmName.label}（请输入「{confirm.confirmName.expect}」以确认）
              </label>
              <input
                id="qa-confirm-name"
                ref={inputRef}
                className="qa-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                aria-invalid={!nameOk}
              />
            </div>
          )}
        </div>
        <div className="qa-modal-footer">
          <button ref={cancelRef} className="qa-btn" onClick={() => close(false)}>
            {confirm.cancelText ?? '取消'}
          </button>
          <button
            className={`qa-btn ${confirm.danger ? 'qa-btn--danger' : 'qa-btn--primary'}`}
            disabled={!nameOk}
            onClick={() => close(true)}
          >
            {confirm.confirmText ?? '确认'}
          </button>
        </div>
      </div>
    </div>
  );
}
