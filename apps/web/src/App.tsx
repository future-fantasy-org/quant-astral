import { Navigate, Route, Routes } from "react-router-dom";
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
import { initPrefs } from "./state/prefs";
import { NotificationPanel } from "./components/NotificationPanel";
import { WalletBadge } from "./components/WalletBadge";

initPrefs();

/** 侧栏 + 路由骨架。工作台占位；策略库/因子库/详情/运行结果/运行历史已挂载。 */
const NAV = [
  { to: "/", label: "工作台" },
  { to: "/market", label: "行情" },
  { to: "/transcribe", label: "外部转写" },
  { to: "/strategies", label: "策略库" },
  { to: "/factors", label: "因子库" },
  { to: "/history", label: "运行历史" },
  { to: "/tunings", label: "参数调优" },
  { to: "/simulations", label: "仿真盘" },
  { to: "/settings", label: "设置" },
];

export function Shell() {
  return (
    <div className="layout">
      <aside className="sidebar" data-testid="sidebar">
        <div className="logo">quant astral</div>
        <WalletBadge />
        <nav>
          {NAV.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              data-testid={`nav-${n.to.slice(1)}`}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <NotificationPanel />
      </aside>
      <main className="main">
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
      </main>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}
