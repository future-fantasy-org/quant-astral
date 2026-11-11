// 应用根组件：路由表 + 登录守卫
import { Navigate, Route, Routes } from 'react-router-dom';
import { useStore } from './stores/createStore';
import { authStore } from './stores/auth';
import { AppShell } from './components/AppShell';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { ChatPage } from './pages/chat/ChatPage';
import { StrategiesPage } from './pages/strategy/StrategiesPage';
import { StrategyDetailPage } from './pages/strategy/StrategyDetailPage';
import { FactorsPage } from './pages/factor/FactorsPage';
import { FactorDetailPage } from './pages/factor/FactorDetailPage';
import { HistoryPage } from './pages/HistoryPage';
import { TuningPage } from './pages/TuningPage';
import { SimulationPage } from './pages/simulation/SimulationPage';
import { SimulationDetailPage } from './pages/simulation/SimulationDetailPage';
import { MarketPage } from './pages/market/MarketPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { WalletPage } from './pages/WalletPage';

/** 登录守卫：未登录跳 /login */
function RequireAuth({ children }: { children: JSX.Element }) {
  const { token } = useStore(authStore);
  if (!token) return <Navigate to="/login" replace />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/" element={<ChatPage />} />
        <Route path="/strategies" element={<StrategiesPage />} />
        <Route path="/strategies/:id" element={<StrategyDetailPage />} />
        <Route path="/factors" element={<FactorsPage />} />
        <Route path="/factors/:id" element={<FactorDetailPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/tuning" element={<TuningPage />} />
        <Route path="/simulation" element={<SimulationPage />} />
        <Route path="/simulation/:id" element={<SimulationDetailPage />} />
        <Route path="/market" element={<MarketPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/wallet" element={<WalletPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
