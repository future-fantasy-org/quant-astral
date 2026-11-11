// 全局 UI 反馈：toast 队列 + promise 化确认弹窗
import { createStore } from './createStore';

export interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface ConfirmRequest {
  id: number;
  title: string;
  body?: string;
  /** 确认按钮文案（危险操作应为“删除”等明确动词） */
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  /** 需要用户输入名称确认（如删除策略） */
  confirmName?: { label: string; expect: string };
  resolve: (ok: boolean) => void;
}

interface UiState {
  toasts: ToastItem[];
  confirm: ConfirmRequest | null;
}

export const uiStore = createStore<UiState>({ toasts: [], confirm: null });

let nextId = 1;

export const uiActions = {
  toast(text: string, kind: ToastItem['kind'] = 'info'): void {
    const id = nextId++;
    uiStore.setState((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    window.setTimeout(() => uiActions.dismissToast(id), 4200);
  },
  success(text: string): void {
    uiActions.toast(text, 'success');
  },
  error(text: string): void {
    uiActions.toast(text, 'error');
  },
  dismissToast(id: number): void {
    uiStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  /** 弹出确认框；resolve(true) 表示用户确认 */
  confirm(opts: Omit<ConfirmRequest, 'id' | 'resolve'>): Promise<boolean> {
    return new Promise((resolve) => {
      uiStore.setState({
        confirm: { ...opts, id: nextId++, resolve },
      });
    });
  },
  /** 供 ConfirmDialog 调用 */
  settleConfirm(ok: boolean): void {
    const req = uiStore.getState().confirm;
    if (!req) return;
    uiStore.setState({ confirm: null });
    req.resolve(ok);
  },
};
