/*
 * 路由表（集中在此，B/C/D 页面文件就位即生效，无需改本文件）。
 * 除 /login 外全部套 AppShell；懒加载防爆 chunk。
 */
import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useAppStore } from '@/store/app'
import { AppShell } from '@/components/AppShell'
import { Toaster } from '@/components/ui/toast'
import { TooltipProvider } from '@/components/ui/tooltip'
import Login from '@/pages/Login'
import Workbench from '@/pages/Workbench'

const Strategies = lazy(() => import('@/pages/research/Strategies'))
const StrategyDetail = lazy(() => import('@/pages/research/StrategyDetail'))
const Factors = lazy(() => import('@/pages/research/Factors'))
const FactorDetail = lazy(() => import('@/pages/research/FactorDetail'))
const History = lazy(() => import('@/pages/research/History'))
const Tuning = lazy(() => import('@/pages/research/Tuning'))
const Simulation = lazy(() => import('@/pages/simulation/Simulation'))
const SimulationDetail = lazy(() => import('@/pages/simulation/SimulationDetail'))
const Market = lazy(() => import('@/pages/market/Market'))
const Skills = lazy(() => import('@/pages/misc/Skills'))
const Translation = lazy(() => import('@/pages/misc/Translation'))
const Notifications = lazy(() => import('@/pages/misc/Notifications'))
const Credits = lazy(() => import('@/pages/misc/Credits'))
const Settings = lazy(() => import('@/pages/misc/Settings'))
const Profile = lazy(() => import('@/pages/misc/Profile'))

function PageFallback() {
  return (
    <div className="grid h-full place-items-center">
      <div className="h-10 w-40 animate-pulse rounded-xl bg-soft" />
    </div>
  )
}

function RequireAuth({ children }: { children: React.ReactElement }) {
  const token = useAppStore((s) => s.token)
  const location = useLocation()
  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return children
}

export default function App() {
  return (
    <BrowserRouter>
      <TooltipProvider delayDuration={300}>
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route
              element={
                <RequireAuth>
                  <AppShell />
                </RequireAuth>
              }
            >
              <Route path="/" element={<Workbench />} />
              <Route path="/strategies" element={<Strategies />} />
              <Route path="/strategies/:id" element={<StrategyDetail />} />
              <Route path="/factors" element={<Factors />} />
              <Route path="/factors/:id" element={<FactorDetail />} />
              <Route path="/history" element={<History />} />
              <Route path="/tuning" element={<Tuning />} />
              <Route path="/simulation" element={<Simulation />} />
              <Route path="/simulation/:id" element={<SimulationDetail />} />
              <Route path="/market" element={<Market />} />
              <Route path="/skills" element={<Skills />} />
              <Route path="/translation" element={<Translation />} />
              <Route path="/notifications" element={<Notifications />} />
              <Route path="/credits" element={<Credits />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/profile" element={<Profile />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        <Toaster />
      </TooltipProvider>
    </BrowserRouter>
  )
}
