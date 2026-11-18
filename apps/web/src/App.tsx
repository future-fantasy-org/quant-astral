import { useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/toast'
import { AppShell } from '@/components/AppShell'
import { useApp } from '@/store/app'
import { onUnauthorized } from '@/lib/api'
import LoginPage from '@/pages/Login'
import WorkbenchPage from '@/pages/workbench'
import StrategiesPage from '@/pages/Strategies'
import StrategyDetailPage from '@/pages/StrategyDetail'
import FactorsPage from '@/pages/Factors'
import FactorDetailPage from '@/pages/FactorDetail'
import HistoryPage from '@/pages/History'
import TuningPage from '@/pages/Tuning'
import SimulationPage from '@/pages/Simulation'
import SimulationDetailPage from '@/pages/SimulationDetail'
import MarketPage from '@/pages/Market'
import SettingsPage from '@/pages/Settings'
import NotificationsPage from '@/pages/Notifications'
import CreditsPage from '@/pages/Credits'
import ProfilePage from '@/pages/Profile'
import SkillsPage from '@/pages/Skills'
import TranslationPage from '@/pages/Translation'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = useApp((s) => s.token)
  const location = useLocation()
  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return <>{children}</>
}

export default function App() {
  const init = useApp((s) => s.init)
  useEffect(() => {
    init()
    onUnauthorized(() => {
      useApp.getState().logout()
    })
  }, [init])

  return (
    <TooltipProvider delayDuration={300}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route path="/" element={<WorkbenchPage />} />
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
          <Route path="/credits" element={<CreditsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/skills" element={<SkillsPage />} />
          <Route path="/translation" element={<TranslationPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster />
    </TooltipProvider>
  )
}
