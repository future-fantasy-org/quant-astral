import type { MouseEvent, ReactNode, CSSProperties } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { BrowserRouter, Link } from "react-router-dom";
import { SettingsPage } from "./pages/SettingsPage";
import { StrategyLibraryPage } from "./pages/StrategyLibraryPage";
import { AssetDetailPage } from "./pages/AssetDetailPage";
import { BacktestResultPage } from "./pages/BacktestResultPage";
import { FactorResultPage } from "./pages/FactorResultPage";
import { RunHistoryPage } from "./pages/RunHistoryPage";
import { TuningPage } from "./pages/TuningPage";
import { SimulationListPage } from "./pages/SimulationListPage";
import { SimulationDetailPage } from "./pages/SimulationDetailPage";
import { WorkspacePage } from "./pages/WorkspacePage";
import { MarketPage } from "./pages/MarketPage";
import { TranscribePage } from "./pages/TranscribePage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";
import { initPrefs } from "./state/prefs";
import { NotificationPanel } from "./components/NotificationPanel";
import { WalletBadge } from "./components/WalletBadge";
import { getToken, logout, useCurrentUser } from "./state/auth";

import homeIcon from "./assets/icons/Workspace-Base.svg";
import marketIcon from "./assets/icons/Table.svg";
import transcribeIcon from "./assets/icons/microphone.svg";
import strategyIcon from "./assets/icons/doc.svg";
import factorIcon from "./assets/icons/symbol.svg";
import historyIcon from "./assets/icons/history.svg";
import tuningIcon from "./assets/icons/Switch.svg";
import simulationIcon from "./assets/icons/Play.svg";
import settingsIcon from "./assets/icons/settings.svg";
import logoutIcon from "./assets/icons/logout.svg";

initPrefs();

/** 侧栏 + 顶栏 + 内容区壳（TraeWork dashboard showcase 结构）。 */
const NAV: { to: string; label: string; icon: string }[] = [
  { to: "/", label: "工作台", icon: homeIcon },
  { to: "/market", label: "行情", icon: marketIcon },
  { to: "/transcribe", label: "外部转写", icon: transcribeIcon },
  { to: "/strategies", label: "策略库", icon: strategyIcon },
  { to: "/factors", label: "因子库", icon: factorIcon },
  { to: "/history", label: "运行历史", icon: historyIcon },
  { to: "/tunings", label: "参数调优", icon: tuningIcon },
  { to: "/simulations", label: "仿真盘", icon: simulationIcon },
  { to: "/settings", label: "设置", icon: settingsIcon },
];

const TITLES: Record<string, string> = {
  "/": "工作台",
  "/market": "行情",
  "/transcribe": "外部转写",
  "/strategies": "策略库",
  "/factors": "因子库",
  "/history": "运行历史",
  "/tunings": "参数调优",
  "/simulations": "仿真盘",
  "/settings": "设置",
};

function pageTitle(pathname: string): string {
  if (TITLES[pathname]) return TITLES[pathname];
  const seg = pathname.split("/").filter(Boolean)[0] ?? "";
  return TITLES[`/${seg}`] ?? "quant astral";
}

/** 路由守卫：无 token → 跳 /login，登录后回跳原路径；token 失效由 client.ts 401 兜底。 */
export function AuthGuard({ children }: { children: ReactNode }) {
  const location = useLocation();
  if (!getToken()) {
    const redirect = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?redirect=${redirect}`} replace />;
  }
  return <>{children}</>;
}

function SidebarUser() {
  const user = useCurrentUser();
  const navigate = useNavigate();

  const onLogout = (e: MouseEvent) => {
    e.preventDefault();
    void logout().then(() => navigate("/login", { replace: true }));
  };

  return (
    <div className="userbox" data-testid="sidebar-user">
      <span className="userbox__name" data-testid="sidebar-username">
        {user?.username ?? "未登录"}
      </span>
      <button type="button" data-testid="logout-button" onClick={onLogout} aria-label="退出登录">
        <span className="ticon" style={{ "--icon-url": `url(${logoutIcon})` } as CSSProperties} />
        退出
      </button>
    </div>
  );
}

export function Shell() {
  const location = useLocation();
  return (
    <div className="layout">
      <aside className="sidebar" data-testid="sidebar">
        <div className="brand">
          <span className="brand__logo">qa</span>
          <Link to="/" className="brand__name">
            quant astral
          </Link>
        </div>
        <nav className="sidebar__section">

          <div className="sidebar__section-title">导航</div>
          {NAV.map((n) => {
            const active =
              n.to === "/" ? location.pathname === "/" : location.pathname.startsWith(n.to);
            return (
              <Link
                key={n.to}
                to={n.to}
                data-testid={`nav-${n.to.slice(1)}`}
                className={`nav-item${active ? " is-active" : ""}`}
              >
                <span className="ticon" style={{ "--icon-url": `url(${n.icon})` } as CSSProperties} />
                <span className="nav-item__label">{n.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar__footer">
          <SidebarUser />
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <span className="topbar__title" data-testid="page-title">
            {pageTitle(location.pathname)}
          </span>
          <div className="topbar__actions">
            <NotificationPanel />
            <WalletBadge />
          </div>
        </header>
        <div className="content">
          <Routes>
            <Route path="/" element={<WorkspacePage />} />
            <Route path="/conversations/:id" element={<WorkspacePage />} />
            <Route path="/market" element={<MarketPage />} />
            <Route path="/transcribe" element={<TranscribePage />} />
            <Route path="/strategies" element={<StrategyLibraryPage kind="strategy" />} />
            <Route path="/factors" element={<StrategyLibraryPage kind="factor" />} />
            <Route path="/strategies/:id" element={<AssetDetailPage />} />
            <Route path="/factors/:id" element={<AssetDetailPage />} />
            <Route path="/strategies/:id/runs/:runId" element={<BacktestResultPage />} />
            <Route path="/factors/:id/runs/:runId" element={<FactorResultPage />} />
            <Route path="/history" element={<RunHistoryPage />} />
            <Route path="/tunings" element={<TuningPage />} />
            <Route path="/simulations" element={<SimulationListPage />} />
            <Route path="/simulations/:id" element={<SimulationDetailPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route
          path="*"
          element={
            <AuthGuard>
              <Shell />
            </AuthGuard>
          }
        />
      </Routes>
    </BrowserRouter>
  );
}
