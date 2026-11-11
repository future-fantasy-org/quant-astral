// 应用外壳：侧栏 + 路由出口 + 全局 toast/confirm
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { ConfirmHost, ToastHost } from './FeedbackHost';

export function AppShell() {
  return (
    <div style={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
      <Sidebar />
      <main
        className="qa-main"
        style={{ flex: 1, minWidth: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}
      >
        <Outlet />
      </main>
      <ToastHost />
      <ConfirmHost />
    </div>
  );
}
