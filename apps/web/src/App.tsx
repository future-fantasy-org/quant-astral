import React from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { hasMenu, useAppStore } from '@/store/appStore'
import { TooltipProvider } from '@/components/ui/overlays'
import { AppShell } from '@/components/layout/AppShell'
import { LoginPage } from '@/pages/LoginPage'
import { WorkbenchPage } from '@/pages/WorkbenchPage'
import { StrategiesPage } from '@/pages/StrategiesPage'
import { StrategyDetailPage } from '@/pages/StrategyDetailPage'
import { FactorsPage } from '@/pages/FactorsPage'
import { FactorDetailPage } from '@/pages/FactorDetailPage'
import { HistoryPage } from '@/pages/HistoryPage'
import { TuningPage } from '@/pages/TuningPage'
import { SimulationPage } from '@/pages/SimulationPage'
import { MarketPage } from '@/pages/MarketPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { ComputePage } from '@/pages/ComputePage'
import { NotificationsPage } from '@/pages/NotificationsPage'
import { AdminPage } from '@/pages/AdminPage'

const MENU_PATHS: { key: string; path: string }[] = [
  { key: 'workbench', path: '/' },
  { key: 'strategies', path: '/strategies' },
  { key: 'factors', path: '/factors' },
  { key: 'history', path: '/history' },
  { key: 'tuning', path: '/tuning' },
  { key: 'simulation', path: '/simulation' },
  { key: 'market', path: '/market' },
  { key: 'admin', path: '/admin' },
]

function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = useAppStore((s) => s.token)
  if (!token) return <Navigate to="/login" replace />
  return <>{children}</>
}

function RequireMenu({ menuKey, children }: { menuKey: string; children: React.ReactNode }) {
  const user = useAppStore((s) => s.user)
  if (hasMenu(user, menuKey)) return <>{children}</>
  const first = MENU_PATHS.find((m) => m.key !== menuKey && hasMenu(user, m.key))
  if (first) return <Navigate to={first.path} replace />
  return (
    <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
      当前账号暂无可用菜单权限，请联系管理员分配。
    </div>
  )
}

export function App() {
  return (
    <TooltipProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route index element={<RequireMenu menuKey="workbench"><WorkbenchPage /></RequireMenu>} />
            <Route path="strategies" element={<RequireMenu menuKey="strategies"><StrategiesPage /></RequireMenu>} />
            <Route path="strategies/:id" element={<RequireMenu menuKey="strategies"><StrategyDetailPage /></RequireMenu>} />
            <Route path="factors" element={<RequireMenu menuKey="factors"><FactorsPage /></RequireMenu>} />
            <Route path="factors/:id" element={<RequireMenu menuKey="factors"><FactorDetailPage /></RequireMenu>} />
            <Route path="history" element={<RequireMenu menuKey="history"><HistoryPage /></RequireMenu>} />
            <Route path="tuning" element={<RequireMenu menuKey="tuning"><TuningPage /></RequireMenu>} />
            <Route path="simulation" element={<RequireMenu menuKey="simulation"><SimulationPage /></RequireMenu>} />
            <Route path="simulation/:id" element={<RequireMenu menuKey="simulation"><SimulationPage /></RequireMenu>} />
            <Route path="market" element={<RequireMenu menuKey="market"><MarketPage /></RequireMenu>} />
            <Route path="admin" element={<RequireMenu menuKey="admin"><AdminPage /></RequireMenu>} />
            <Route path="compute" element={<ComputePage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  )
}

export default App
