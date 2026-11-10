import { Navigate, Route, Routes } from "react-router-dom";
import { BrowserRouter, Link } from "react-router-dom";
import { SettingsPage } from "./pages/SettingsPage";
import { initPrefs } from "./state/prefs";

initPrefs();

/** 侧栏 + 路由骨架。后续切片在此挂载工作台、策略库、因子库等入口。 */
const NAV = [{ to: "/settings", label: "设置" }];

export function Shell() {
  return (
    <div className="layout">
      <aside className="sidebar" data-testid="sidebar">
        <div className="logo">quant astral</div>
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
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={<div>工作台（建设中）</div>} />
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
