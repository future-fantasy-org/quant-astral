import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { apiRequest } from '@/lib/api'
import { cn, fmtTime } from '@/lib/utils'
import { useAppStore } from '@/store/appStore'
import { Icon } from '@/components/ui/icons'
import { Badge, Button, Card, EmptyState, Input, KpiStrip } from '@/components/ui/primitives'
import { Dialog, DialogContent, SelectBox, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays'
import type { AdminModelInfo, IamAuditLog, IamMenu, IamRole, UserInfo } from '@/types/api'

const FALLBACK_MENUS: IamMenu[] = [
  { key: 'workbench', label: 'AI 量化工作台', path: '/' },
  { key: 'strategies', label: '策略库', path: '/strategies' },
  { key: 'factors', label: '因子库', path: '/factors' },
  { key: 'history', label: '运行历史', path: '/history' },
  { key: 'tuning', label: '调优任务', path: '/tuning' },
  { key: 'simulation', label: '仿真盘', path: '/simulation' },
  { key: 'market', label: '星图行情', path: '/market' },
  { key: 'admin', label: '系统管理', path: '/admin' },
]

const ACTION_LABELS: Record<string, string> = {
  user_create: '创建用户',
  user_update: '更新权限/状态',
  reset_password: '重置密码',
  wallet_adjust: '算力调账',
  role_create: '创建角色',
  role_update: '修改角色权限',
  role_delete: '删除角色',
  change_password: '修改密码',
}

export function AdminPage() {
  const { user: me, refreshMe, fetchGlobalStatus, pushToast } = useAppStore()
  const [tab, setTab] = useState<'users' | 'roles' | 'models' | 'audit'>('users')
  const [loading, setLoading] = useState(true)

  const [menus, setMenus] = useState<IamMenu[]>(FALLBACK_MENUS)
  const [roles, setRoles] = useState<IamRole[]>([])
  const [users, setUsers] = useState<UserInfo[]>([])
  const [adminModels, setAdminModels] = useState<AdminModelInfo[]>([])
  const [auditLogs, setAuditLogs] = useState<IamAuditLog[]>([])

  // User filters
  const [q, setQ] = useState('')
  const [roleFilter, setRoleFilter] = useState('__all__')
  const [statusFilter, setStatusFilter] = useState('__all__')

  // Create User Modal
  const [createUserOpen, setCreateUserOpen] = useState(false)
  const [nuUsername, setNuUsername] = useState('')
  const [nuDisplay, setNuDisplay] = useState('')
  const [nuPassword, setNuPassword] = useState('')
  const [nuRole, setNuRole] = useState('user')
  const [nuPower, setNuPower] = useState('10000')
  const [nuModels, setNuModels] = useState<string[]>([])
  const [savingUser, setSavingUser] = useState(false)

  // Wallet Adjust Modal
  const [walletUser, setWalletUser] = useState<UserInfo | null>(null)
  const [walletDelta, setWalletDelta] = useState('1000')
  const [walletReason, setWalletReason] = useState('')
  const [adjusting, setAdjusting] = useState(false)

  // User Permission & Model Modal
  const [permUser, setPermUser] = useState<UserInfo | null>(null)
  const [permDisplay, setPermDisplay] = useState('')
  const [permRole, setPermRole] = useState('user')
  const [permExtra, setPermExtra] = useState<string[]>([])
  const [permDenied, setPermDenied] = useState<string[]>([])
  const [permModels, setPermModels] = useState<string[]>([])
  const [savingPerm, setSavingPerm] = useState(false)

  // Reset Password Modal
  const [pwdUser, setPwdUser] = useState<UserInfo | null>(null)
  const [pwdNew, setPwdNew] = useState('')
  const [resettingPwd, setResettingPwd] = useState(false)

  // Role Edits & Create Role Modal
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string[]>>({})
  const [createRoleOpen, setCreateRoleOpen] = useState(false)
  const [nrName, setNrName] = useState('')
  const [nrDisplay, setNrDisplay] = useState('')
  const [nrDesc, setNrDesc] = useState('')
  const [nrMenus, setNrMenus] = useState<string[]>(['workbench', 'strategies', 'factors', 'history', 'tuning'])

  // Model Modal
  const [modelModalOpen, setModelModalOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<AdminModelInfo | null>(null)
  const [mId, setMId] = useState('')
  const [mName, setMName] = useState('')
  const [mDesc, setMDesc] = useState('')
  const [mBaseUrl, setMBaseUrl] = useState('')
  const [mApiKey, setMApiKey] = useState('')
  const [mClearKey, setMClearKey] = useState(false)
  const [mCost, setMCost] = useState('5')
  const [mAccess, setMAccess] = useState<'public' | 'restricted'>('public')
  const [mEfforts, setMEfforts] = useState<('low' | 'medium' | 'high')[]>(['low', 'medium', 'high'])
  const [mEnabled, setMEnabled] = useState(true)
  const [mDefault, setMDefault] = useState(false)
  const [mSort, setMSort] = useState('50')
  const [savingModel, setSavingModel] = useState(false)
  const [testingModelId, setTestingModelId] = useState<string | null>(null)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [mRes, rRes, uRes, modRes, aRes] = await Promise.all([
        apiRequest<IamMenu[]>('/iam/menus').catch(() => FALLBACK_MENUS),
        apiRequest<IamRole[]>('/iam/roles'),
        apiRequest<UserInfo[]>('/iam/users'),
        apiRequest<AdminModelInfo[]>('/chat/admin/models'),
        apiRequest<IamAuditLog[]>('/iam/audit-logs?limit=80').catch(() => []),
      ])
      setMenus(mRes?.length ? mRes : FALLBACK_MENUS)
      setRoles(rRes || [])
      const nextDrafts: Record<string, string[]> = {}
      ;(rRes || []).forEach((r) => {
        nextDrafts[r.name] = [...r.menus]
      })
      setRoleDrafts(nextDrafts)
      setUsers(uRes || [])
      setAdminModels(modRes || [])
      setAuditLogs(aRes || [])
    } catch (err: any) {
      pushToast({ title: '加载管理数据失败', description: err.message, variant: 'error' })
    } finally {
      setLoading(false)
    }
  }, [pushToast])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const restrictedModels = useMemo(
    () => adminModels.filter((m) => m.access_level === 'restricted'),
    [adminModels]
  )

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (roleFilter !== '__all__' && u.role !== roleFilter) return false
      if (statusFilter !== '__all__' && u.status !== statusFilter) return false
      if (q.trim()) {
        const s = q.trim().toLowerCase()
        if (!u.username.toLowerCase().includes(s) && !(u.display_name || '').toLowerCase().includes(s)) {
          return false
        }
      }
      return true
    })
  }, [users, roleFilter, statusFilter, q])

  const kpiItems = useMemo(() => {
    const activeCount = users.filter((u) => u.status === 'active').length
    const adminCount = users.filter((u) => u.role === 'admin').length
    const grantCount = users.reduce((acc, u) => acc + (u.allowed_models?.length || 0), 0)
    return [
      { label: '系统用户总数', value: String(users.length), hint: `活跃 ${activeCount} 人` },
      { label: '管理员人数', value: String(adminCount), hint: `角色模板 ${roles.length} 个` },
      { label: '模型目录总数', value: String(adminModels.length), hint: `启用 ${adminModels.filter((m) => m.enabled).length} 个` },
      { label: '专属模型授权', value: String(grantCount), hint: '受限模型独立授权人次' },
    ]
  }, [users, roles, adminModels])

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!nuUsername.trim() || nuPassword.length < 6) {
      pushToast({ title: '请填写有效用户名及至少 6 位密码', variant: 'error' })
      return
    }
    setSavingUser(true)
    try {
      await apiRequest('/iam/users', {
        method: 'POST',
        body: {
          username: nuUsername.trim(),
          display_name: nuDisplay.trim() || nuUsername.trim(),
          password: nuPassword,
          role: nuRole,
          initial_power: Number(nuPower) || 10000,
          allowed_models: nuModels,
        },
      })
      setCreateUserOpen(false)
      setNuUsername('')
      setNuDisplay('')
      setNuPassword('')
      setNuRole('user')
      setNuPower('10000')
      setNuModels([])
      pushToast({ title: '用户创建成功', variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '创建用户失败', description: err.message, variant: 'error' })
    } finally {
      setSavingUser(false)
    }
  }

  const handleAdjustWallet = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!walletUser) return
    const delta = Number(walletDelta)
    if (!delta || Number.isNaN(delta)) {
      pushToast({ title: '请输入非零算力调整额度', variant: 'error' })
      return
    }
    setAdjusting(true)
    try {
      const res = await apiRequest<{ computing_power: number }>(`/iam/users/${walletUser.id}/wallet-adjust`, {
        method: 'POST',
        body: { delta, reason: walletReason.trim() },
      })
      pushToast({
        title: `已为 ${walletUser.username} 调整算力 ${delta > 0 ? `+${delta}` : delta}`,
        description: `当前余额 ${Number(res.computing_power).toLocaleString()} 算力点`,
        variant: 'success',
      })
      setWalletUser(null)
      setWalletReason('')
      await Promise.all([loadAll(), fetchGlobalStatus()])
    } catch (err: any) {
      pushToast({ title: '算力调账失败', description: err.message, variant: 'error' })
    } finally {
      setAdjusting(false)
    }
  }

  const openPermModal = (u: UserInfo) => {
    setPermUser(u)
    setPermDisplay(u.display_name || u.username)
    setPermRole(u.role || 'user')
    setPermExtra(u.extra_menus || [])
    setPermDenied(u.denied_menus || [])
    setPermModels(u.allowed_models || [])
  }

  const cycleMenuOverride = (menuKey: string) => {
    const roleDefault = roles.find((r) => r.name === permRole)?.menus.includes(menuKey) ?? false
    const inExtra = permExtra.includes(menuKey)
    const inDenied = permDenied.includes(menuKey)
    if (!inExtra && !inDenied) {
      // Currently following role default -> toggle to opposite explicit override
      if (roleDefault) setPermDenied((p) => [...p, menuKey])
      else setPermExtra((p) => [...p, menuKey])
    } else {
      // Clear override back to role default
      setPermExtra((p) => p.filter((x) => x !== menuKey))
      setPermDenied((p) => p.filter((x) => x !== menuKey))
    }
  }

  const handleSavePerm = async () => {
    if (!permUser) return
    setSavingPerm(true)
    try {
      await apiRequest(`/iam/users/${permUser.id}`, {
        method: 'PATCH',
        body: {
          display_name: permDisplay.trim() || permUser.username,
          role: permRole,
          extra_menus: permExtra,
          denied_menus: permDenied,
          allowed_models: permModels,
        },
      })
      pushToast({ title: `已更新 ${permUser.username} 权限配置`, variant: 'success' })
      const isSelf = permUser.id === me?.id
      setPermUser(null)
      await loadAll()
      if (isSelf) await refreshMe()
    } catch (err: any) {
      pushToast({ title: '更新权限失败', description: err.message, variant: 'error' })
    } finally {
      setSavingPerm(false)
    }
  }

  const handleToggleUserStatus = async (u: UserInfo) => {
    const nextStatus = u.status === 'active' ? 'disabled' : 'active'
    try {
      await apiRequest(`/iam/users/${u.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      })
      pushToast({ title: nextStatus === 'active' ? `已启用 ${u.username}` : `已禁用 ${u.username}`, variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '操作失败', description: err.message, variant: 'error' })
    }
  }

  const handleResetPwd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pwdUser || pwdNew.length < 6) {
      pushToast({ title: '新密码长度至少为 6 位', variant: 'error' })
      return
    }
    setResettingPwd(true)
    try {
      await apiRequest(`/iam/users/${pwdUser.id}/reset-password`, {
        method: 'POST',
        body: { new_password: pwdNew },
      })
      pushToast({ title: `已重置 ${pwdUser.username} 登录密码`, variant: 'success' })
      setPwdUser(null)
      setPwdNew('')
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '重置密码失败', description: err.message, variant: 'error' })
    } finally {
      setResettingPwd(false)
    }
  }

  const handleSaveRole = async (r: IamRole) => {
    try {
      await apiRequest(`/iam/roles/${r.name}`, {
        method: 'PATCH',
        body: { menus: roleDrafts[r.name] || r.menus },
      })
      pushToast({ title: `已保存角色「${r.display_name}」菜单权限`, variant: 'success' })
      await Promise.all([loadAll(), refreshMe()])
    } catch (err: any) {
      pushToast({ title: '保存角色失败', description: err.message, variant: 'error' })
    }
  }

  const handleCreateRole = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!nrName.trim() || !nrDisplay.trim()) {
      pushToast({ title: '请填写角色标识和名称', variant: 'error' })
      return
    }
    try {
      await apiRequest('/iam/roles', {
        method: 'POST',
        body: { name: nrName.trim().toLowerCase(), display_name: nrDisplay.trim(), description: nrDesc.trim(), menus: nrMenus },
      })
      setCreateRoleOpen(false)
      setNrName('')
      setNrDisplay('')
      setNrDesc('')
      pushToast({ title: '自定义角色已创建', variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '创建角色失败', description: err.message, variant: 'error' })
    }
  }

  const handleDeleteRole = async (r: IamRole) => {
    try {
      await apiRequest(`/iam/roles/${r.name}`, { method: 'DELETE' })
      pushToast({ title: `已删除角色 ${r.display_name}`, variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '删除角色失败', description: err.message, variant: 'error' })
    }
  }

  const openModelModal = (m?: AdminModelInfo) => {
    if (m) {
      setEditingModel(m)
      setMId(m.id)
      setMName(m.name)
      setMDesc(m.description || '')
      setMBaseUrl(m.base_url || '')
      setMApiKey('')
      setMClearKey(false)
      setMCost(String(m.cost_per_call ?? 5))
      setMAccess(m.access_level || 'public')
      setMEfforts(m.reasoning_efforts?.length ? m.reasoning_efforts : ['low', 'medium', 'high'])
      setMEnabled(m.enabled)
      setMDefault(!!m.is_default)
      setMSort(String(m.sort_order ?? 100))
    } else {
      setEditingModel(null)
      setMId('')
      setMName('')
      setMDesc('')
      setMBaseUrl('')
      setMApiKey('')
      setMClearKey(false)
      setMCost('10')
      setMAccess('restricted')
      setMEfforts(['low', 'medium', 'high'])
      setMEnabled(true)
      setMDefault(false)
      setMSort('50')
    }
    setModelModalOpen(true)
  }

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mId.trim() || !mName.trim()) {
      pushToast({ title: '模型 ID 与名称不能为空', variant: 'error' })
      return
    }
    setSavingModel(true)
    try {
      if (editingModel) {
        const body: Record<string, any> = {
          name: mName.trim(),
          description: mDesc.trim(),
          base_url: mBaseUrl.trim(),
          cost_per_call: Math.max(0, Number(mCost) || 0),
          access_level: mAccess,
          reasoning_efforts: mEfforts.length ? mEfforts : ['medium'],
          enabled: mEnabled,
          is_default: mDefault,
          sort_order: Number(mSort) || 100,
        }
        if (mClearKey) body.api_key = ''
        else if (mApiKey.trim()) body.api_key = mApiKey.trim()
        await apiRequest(`/chat/admin/models/${encodeURIComponent(editingModel.id)}`, { method: 'PATCH', body })
        pushToast({ title: `已更新模型 ${mName.trim()}`, variant: 'success' })
      } else {
        await apiRequest('/chat/admin/models', {
          method: 'POST',
          body: {
            id: mId.trim(),
            name: mName.trim(),
            description: mDesc.trim(),
            base_url: mBaseUrl.trim(),
            api_key: mApiKey.trim(),
            cost_per_call: Math.max(0, Number(mCost) || 0),
            access_level: mAccess,
            reasoning_efforts: mEfforts.length ? mEfforts : ['medium'],
            enabled: mEnabled,
            is_default: mDefault,
            sort_order: Number(mSort) || 100,
          },
        })
        pushToast({ title: `已添加模型 ${mName.trim()}`, variant: 'success' })
      }
      setModelModalOpen(false)
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '保存模型失败', description: err.message, variant: 'error' })
    } finally {
      setSavingModel(false)
    }
  }

  const handleTestModel = async (m: AdminModelInfo) => {
    setTestingModelId(m.id)
    try {
      const res = await apiRequest<{ ok: boolean; latency_ms: number; reply_preview?: string; error?: string }>(
        `/chat/admin/models/${encodeURIComponent(m.id)}/test`,
        { method: 'POST' }
      )
      if (res.ok) {
        pushToast({
          title: `模型 ${m.name} 连通正常 (${res.latency_ms}ms)`,
          description: res.reply_preview || 'OK',
          variant: 'success',
        })
      } else {
        pushToast({ title: `模型 ${m.name} 测试失败`, description: res.error || '请检查配置', variant: 'error' })
      }
    } catch (err: any) {
      pushToast({ title: '连通测试异常', description: err.message, variant: 'error' })
    } finally {
      setTestingModelId(null)
    }
  }

  const handleSetDefaultModel = async (m: AdminModelInfo) => {
    try {
      await apiRequest(`/chat/admin/models/${encodeURIComponent(m.id)}`, {
        method: 'PATCH',
        body: { enabled: true, is_default: true },
      })
      pushToast({ title: `已将 ${m.name} 设为默认模型`, variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '设置失败', description: err.message, variant: 'error' })
    }
  }

  const handleToggleModelEnabled = async (m: AdminModelInfo) => {
    try {
      await apiRequest(`/chat/admin/models/${encodeURIComponent(m.id)}`, {
        method: 'PATCH',
        body: { enabled: !m.enabled },
      })
      pushToast({ title: m.enabled ? `已停用 ${m.name}` : `已启用 ${m.name}`, variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '切换状态失败', description: err.message, variant: 'error' })
    }
  }

  const handleDeleteModel = async (m: AdminModelInfo) => {
    try {
      await apiRequest(`/chat/admin/models/${encodeURIComponent(m.id)}`, { method: 'DELETE' })
      pushToast({ title: `已删除模型 ${m.name}`, variant: 'success' })
      await loadAll()
    } catch (err: any) {
      pushToast({ title: '删除模型失败', description: err.message, variant: 'error' })
    }
  }

  return (
    <div className="h-full overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1320px] flex flex-col gap-4 sm:gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Icon name="shield" size={18} className="text-primary" />
              <h1 className="text-lg font-semibold tracking-tight">系统管理与权限中心</h1>
              <Badge variant="accent">IAM RBAC</Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              独立 IAM 微服务治理：用户生命周期、菜单级 RBAC 权限、算力调账与动态大模型路由配置
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={13} className={loading ? 'animate-spin' : ''} /> 刷新数据
          </Button>
        </div>

        <KpiStrip items={kpiItems} />

        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="users">用户与权限 ({users.length})</TabsTrigger>
            <TabsTrigger value="roles">角色与菜单矩阵 ({roles.length})</TabsTrigger>
            <TabsTrigger value="models">大模型动态配置 ({adminModels.length})</TabsTrigger>
            <TabsTrigger value="audit">安全审计日志 ({auditLogs.length})</TabsTrigger>
          </TabsList>

          {/* 1. Users & Permissions */}
          <TabsContent value="users" className="mt-4 flex flex-col gap-3.5">
            <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
              <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px]">
                <Icon name="search" size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="搜索用户名或显示名称..."
                  className="pl-8 h-8"
                />
              </div>
              <SelectBox
                value={roleFilter}
                onValueChange={setRoleFilter}
                options={[
                  { value: '__all__', label: '全部角色' },
                  ...roles.map((r) => ({ value: r.name, label: r.display_name })),
                ]}
              />
              <SelectBox
                value={statusFilter}
                onValueChange={setStatusFilter}
                options={[
                  { value: '__all__', label: '全部状态' },
                  { value: 'active', label: '仅活跃' },
                  { value: 'disabled', label: '已禁用' },
                ]}
              />
              <Button size="sm" onClick={() => setCreateUserOpen(true)}>
                <Icon name="plus" size={13} /> 新建用户
              </Button>
            </Card>

            <Card className="overflow-hidden p-0">
              {filteredUsers.length === 0 ? (
                <EmptyState icon="user" title="未找到匹配用户" description="可调整筛选条件或点击新建用户" />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">用户</th>
                        <th className="px-3 py-2.5 font-medium">角色</th>
                        <th className="px-3 py-2.5 font-medium">状态</th>
                        <th className="px-3 py-2.5 font-medium">算力余额</th>
                        <th className="px-3 py-2.5 font-medium">菜单权限</th>
                        <th className="px-3 py-2.5 font-medium">专属模型授权</th>
                        <th className="px-4 py-2.5 font-medium text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border whitespace-nowrap">
                      {filteredUsers.map((u) => (
                        <tr key={u.id} className="hover:bg-accent/40 transition-colors">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="h-7 w-7 rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold text-[11px]">
                                {(u.display_name || u.username).slice(0, 2).toUpperCase()}
                              </div>
                              <div>
                                <div className="font-medium text-foreground flex items-center gap-1.5">
                                  <span>{u.display_name || u.username}</span>
                                  {u.id === me?.id && <Badge variant="neutral">当前</Badge>}
                                </div>
                                <div className="font-mono text-[11px] text-muted-foreground">@{u.username}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            <Badge variant={u.role === 'admin' ? 'accent' : 'neutral'}>
                              {u.role_display_name || u.role}
                            </Badge>
                          </td>
                          <td className="px-3 py-3">
                            {u.status === 'active' ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-ok-soft px-2 py-0.5 text-[11px] font-medium text-ok">
                                <span className="h-1.5 w-1.5 rounded-full bg-ok" /> 活跃
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-err-soft px-2 py-0.5 text-[11px] font-medium text-err">
                                <span className="h-1.5 w-1.5 rounded-full bg-err" /> 已禁用
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 font-mono tabular-nums font-semibold text-brass">
                            {u.computing_power !== undefined ? Number(u.computing_power).toLocaleString() : '—'}
                          </td>
                          <td className="px-3 py-3">
                            <span className="font-mono">{u.menus?.length ?? 0}</span>
                            <span className="text-muted-foreground"> / {menus.length} 项</span>
                            {((u.extra_menus?.length || 0) > 0 || (u.denied_menus?.length || 0) > 0) && (
                              <Badge variant="brass" className="ml-1.5">已覆盖</Badge>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            {u.role === 'admin' ? (
                              <span className="text-muted-foreground">全部模型</span>
                            ) : u.allowed_models?.length ? (
                              <div className="flex flex-wrap gap-1">
                                {u.allowed_models.map((mid) => (
                                  <Badge key={mid} variant="accent" className="font-mono text-[10.5px]">
                                    {mid}
                                  </Badge>
                                ))}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">仅公开模型</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              <Button
                                size="xs"
                                variant="secondary"
                                onClick={() => {
                                  setWalletUser(u)
                                  setWalletDelta('2000')
                                  setWalletReason('')
                                }}
                              >
                                <Icon name="zap" size={12} /> 算力
                              </Button>
                              <Button size="xs" variant="secondary" onClick={() => openPermModal(u)}>
                                <Icon name="sliders" size={12} /> 权限/模型
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => {
                                  setPwdUser(u)
                                  setPwdNew('')
                                }}
                              >
                                重置密码
                              </Button>
                              {u.id !== me?.id && (
                                <Button
                                  size="xs"
                                  variant={u.status === 'active' ? 'destructive-soft' : 'secondary'}
                                  onClick={() => handleToggleUserStatus(u)}
                                >
                                  {u.status === 'active' ? '禁用' : '启用'}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </TabsContent>

          {/* 2. Roles & Menu Matrix */}
          <TabsContent value="roles" className="mt-4 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <p className="text-xs text-muted-foreground flex-1 min-w-[220px]">
                配置角色默认可访问的功能菜单，粒度覆盖全部一级功能模块（可在「用户与权限」对单用户额外授予或禁止）。
              </p>
              <Button size="sm" onClick={() => setCreateRoleOpen(true)} className="shrink-0">
                <Icon name="plus" size={13} /> 新建自定义角色
              </Button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {roles.map((r) => {
                const draftMenus = roleDrafts[r.name] || r.menus
                const dirty =
                  draftMenus.length !== r.menus.length || draftMenus.some((k) => !r.menus.includes(k))
                return (
                  <Card key={r.name} className="p-4 flex flex-col gap-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold">{r.display_name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">({r.name})</span>
                          {r.is_system && <Badge variant="neutral">系统内置</Badge>}
                          <Badge variant="brass">{r.user_count} 人</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">{r.description || '自定义角色权限模板'}</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!r.is_system && (
                          <Button
                            size="xs"
                            variant="destructive-soft"
                            disabled={r.user_count > 0}
                            onClick={() => handleDeleteRole(r)}
                            title={r.user_count > 0 ? '该角色下仍有用户' : '删除角色'}
                          >
                            <Icon name="trash" size={12} />
                          </Button>
                        )}
                        <Button size="xs" disabled={!dirty} onClick={() => handleSaveRole(r)}>
                          保存权限
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {menus.map((m) => {
                        const checked = draftMenus.includes(m.key)
                        const locked = r.name === 'admin' && m.key === 'admin'
                        return (
                          <button
                            key={m.key}
                            type="button"
                            disabled={locked}
                            onClick={() => {
                              if (locked) return
                              setRoleDrafts((prev) => {
                                const cur = prev[r.name] || r.menus
                                return {
                                  ...prev,
                                  [r.name]: checked ? cur.filter((x) => x !== m.key) : [...cur, m.key],
                                }
                              })
                            }}
                            className={cn(
                              'flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs transition-colors text-left cursor-pointer',
                              checked
                                ? 'border-primary/40 bg-primary/8 text-foreground font-medium'
                                : 'border-border bg-card-subtle text-muted-foreground hover:border-primary/30',
                              locked && 'opacity-70 cursor-not-allowed'
                            )}
                          >
                            <Icon name={checked ? 'checkCircle' : 'cube'} size={13} className={checked ? 'text-primary' : 'opacity-40'} />
                            <span className="truncate">{m.label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </Card>
                )
              })}
            </div>
          </TabsContent>

          {/* 3. Dynamic LLM Models */}
          <TabsContent value="models" className="mt-4 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <p className="text-xs text-muted-foreground flex-1 min-w-[220px]">
                动态维护工作台可用大模型：支持独立配置 Base URL、API Key（留空继承系统全局环境变量）、单次调用算力成本与访问分级。
              </p>
              <Button size="sm" onClick={() => openModelModal()} className="shrink-0">
                <Icon name="plus" size={13} /> 新增模型
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {adminModels.map((m) => (
                <Card key={m.id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Icon name="sparkles" size={15} className="text-primary" />
                      <span className="text-sm font-semibold">{m.name}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{m.id}</code>
                      {m.is_default && <Badge variant="accent">默认模型</Badge>}
                      <Badge variant={m.access_level === 'restricted' ? 'brass' : 'neutral'}>
                        {m.access_level === 'restricted' ? '需授权访问' : '全员公开'}
                      </Badge>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                          m.enabled ? 'bg-ok-soft text-ok' : 'bg-err-soft text-err'
                        )}
                      >
                        {m.enabled ? '已启用' : '已停用'}
                      </span>
                    </div>
                    {m.description && <p className="text-xs text-muted-foreground">{m.description}</p>}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground mt-0.5">
                      <span>
                        算力成本：<strong className="font-mono text-brass">{m.cost_per_call}</strong> 算力/次
                      </span>
                      <span>
                        Base URL：<code className="font-mono text-foreground">{m.base_url || '继承全局默认'}</code>
                      </span>
                      <span>
                        API Key：<code className="font-mono text-foreground">{m.has_custom_api_key ? m.api_key_masked : '继承全局默认'}</code>
                      </span>
                      <span>推理档位：{m.reasoning_efforts.join(' / ')}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={testingModelId === m.id}
                      onClick={() => handleTestModel(m)}
                    >
                      <Icon name="play" size={11} /> {testingModelId === m.id ? '测试中...' : '连通测试'}
                    </Button>
                    <Button size="xs" variant="secondary" onClick={() => openModelModal(m)}>
                      <Icon name="edit" size={11} /> 编辑
                    </Button>
                    {!m.is_default && (
                      <>
                        <Button size="xs" variant="ghost" onClick={() => handleSetDefaultModel(m)}>
                          设为默认
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => handleToggleModelEnabled(m)}>
                          {m.enabled ? '停用' : '启用'}
                        </Button>
                        <Button size="xs" variant="destructive-soft" onClick={() => handleDeleteModel(m)}>
                          <Icon name="trash" size={11} />
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* 4. Audit Logs */}
          <TabsContent value="audit" className="mt-4">
            <Card className="overflow-hidden p-0">
              {auditLogs.length === 0 ? (
                <EmptyState icon="fileText" title="暂无审计记录" description="管理操作将自动记录到 IAM 审计表" />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-card-subtle text-muted-foreground whitespace-nowrap">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">时间</th>
                        <th className="px-3 py-2.5 font-medium">操作人</th>
                        <th className="px-3 py-2.5 font-medium">动作</th>
                        <th className="px-3 py-2.5 font-medium">目标</th>
                        <th className="px-4 py-2.5 font-medium">变更详情</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border whitespace-nowrap">
                      {auditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-accent/35">
                          <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                            {fmtTime(log.created_at)}
                          </td>
                          <td className="px-3 py-2.5 font-medium">{log.actor_name || log.actor_id}</td>
                          <td className="px-3 py-2.5">
                            <Badge variant="neutral">{ACTION_LABELS[log.action] || log.action}</Badge>
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px]">{log.target_id}</td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground max-w-[440px] truncate">
                            {log.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* Create User Modal */}
      <Dialog open={createUserOpen} onOpenChange={setCreateUserOpen}>
        <DialogContent title="新建系统用户" size="sm">
          <form onSubmit={handleCreateUser} className="flex flex-col gap-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">用户名 *</label>
                <Input value={nuUsername} onChange={(e) => setNuUsername(e.target.value)} placeholder="quant_alice" required />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">显示名称</label>
                <Input value={nuDisplay} onChange={(e) => setNuDisplay(e.target.value)} placeholder="Alice" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">初始密码 *（≥6位）</label>
                <Input type="password" value={nuPassword} onChange={(e) => setNuPassword(e.target.value)} required />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">初始算力额度</label>
                <Input type="number" min={0} value={nuPower} onChange={(e) => setNuPower(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">分配角色</label>
              <SelectBox
                value={nuRole}
                onValueChange={setNuRole}
                options={roles.map((r) => ({ value: r.name, label: `${r.display_name} (${r.name})` }))}
              />
            </div>
            {restrictedModels.length > 0 && nuRole !== 'admin' && (
              <div className="flex flex-col gap-1.5">
                <label className="text-muted-foreground font-medium">受限大模型授权</label>
                <div className="flex flex-wrap gap-1.5">
                  {restrictedModels.map((m) => {
                    const checked = nuModels.includes(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setNuModels((prev) => (checked ? prev.filter((x) => x !== m.id) : [...prev, m.id]))
                        }
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs cursor-pointer',
                          checked ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground'
                        )}
                      >
                        <Icon name={checked ? 'check' : 'plus'} size={11} />
                        <span className="font-mono">{m.name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCreateUserOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={savingUser}>
                {savingUser ? '创建中...' : '确认创建'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Wallet Adjust Modal */}
      <Dialog open={!!walletUser} onOpenChange={(v) => !v && setWalletUser(null)}>
        <DialogContent title={`算力调账 · ${walletUser?.display_name || walletUser?.username || ''}`} size="sm">
          <form onSubmit={handleAdjustWallet} className="flex flex-col gap-3.5 text-xs">
            <div className="rounded-xl border border-border bg-card-subtle p-3 flex items-center justify-between">
              <span className="text-muted-foreground">当前算力余额</span>
              <span className="font-mono text-base font-semibold text-brass">
                {walletUser?.computing_power !== undefined ? Number(walletUser.computing_power).toLocaleString() : '—'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {['500', '2000', '10000', '-500'].map((amt) => (
                <Button key={amt} type="button" size="xs" variant="secondary" onClick={() => setWalletDelta(amt)}>
                  {Number(amt) > 0 ? `+${amt}` : amt}
                </Button>
              ))}
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">调整额度（正数增加，负数扣减）</label>
              <Input type="number" value={walletDelta} onChange={(e) => setWalletDelta(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">调账原因备注</label>
              <Input value={walletReason} onChange={(e) => setWalletReason(e.target.value)} placeholder="如：科研项目配额发放 / 调试补偿" />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" size="sm" onClick={() => setWalletUser(null)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={adjusting}>
                {adjusting ? '提交中...' : '确认调账'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Permission & Model Modal */}
      <Dialog open={!!permUser} onOpenChange={(v) => !v && setPermUser(null)}>
        <DialogContent title={`权限与模型授权 · @${permUser?.username || ''}`} size="md">
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">显示名称</label>
                <Input value={permDisplay} onChange={(e) => setPermDisplay(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">所属角色</label>
                <SelectBox
                  value={permRole}
                  onValueChange={setPermRole}
                  options={roles.map((r) => ({ value: r.name, label: `${r.display_name} (${r.name})` }))}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-muted-foreground font-medium">菜单权限覆盖（点击切换：继承角色 / 额外授予 / 显式禁止）</label>
                {permRole === 'admin' && <span className="text-primary">管理员默认拥有全部菜单</span>}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {menus.map((m) => {
                  const roleDefault = roles.find((r) => r.name === permRole)?.menus.includes(m.key) ?? false
                  const isExtra = permExtra.includes(m.key)
                  const isDenied = permDenied.includes(m.key)
                  const effective = permRole === 'admin' || ((roleDefault || isExtra) && !isDenied)
                  const tag = permRole === 'admin' ? '管理员全量' : isExtra ? '额外授予' : isDenied ? '已禁止' : roleDefault ? '角色默认' : '无权限'
                  return (
                    <button
                      key={m.key}
                      type="button"
                      disabled={permRole === 'admin'}
                      onClick={() => cycleMenuOverride(m.key)}
                      className={cn(
                        'flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer',
                        effective ? 'border-primary/40 bg-primary/8' : 'border-border bg-card-subtle text-muted-foreground',
                        permRole === 'admin' && 'opacity-70 cursor-not-allowed'
                      )}
                    >
                      <span className="font-medium text-foreground truncate">{m.label}</span>
                      <span className={cn('text-[10.5px]', isExtra ? 'text-ok' : isDenied ? 'text-err' : 'text-muted-foreground')}>
                        {tag}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-muted-foreground font-medium">
                受限大模型访问授权 {permRole === 'admin' ? '（管理员自动拥有全部模型）' : ''}
              </label>
              {restrictedModels.length === 0 ? (
                <div className="text-muted-foreground">当前没有标记为「需授权访问」的模型。</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {restrictedModels.map((m) => {
                    const checked = permRole === 'admin' || permModels.includes(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={permRole === 'admin'}
                        onClick={() =>
                          setPermModels((prev) => (prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]))
                        }
                        className={cn(
                          'flex items-center justify-between rounded-lg border px-3 py-2 text-left cursor-pointer',
                          checked ? 'border-primary/45 bg-primary/8' : 'border-border bg-card-subtle text-muted-foreground',
                          permRole === 'admin' && 'opacity-70 cursor-not-allowed'
                        )}
                      >
                        <div>
                          <div className="font-medium text-foreground">{m.name}</div>
                          <div className="font-mono text-[10.5px] text-muted-foreground">
                            {m.id} · {m.cost_per_call} 算力/次
                          </div>
                        </div>
                        <Icon name={checked ? 'checkCircle' : 'plus'} size={15} className={checked ? 'text-primary' : 'opacity-40'} />
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setPermUser(null)}>
                取消
              </Button>
              <Button size="sm" onClick={handleSavePerm} disabled={savingPerm}>
                {savingPerm ? '保存中...' : '保存权限配置'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Reset Password Modal */}
      <Dialog open={!!pwdUser} onOpenChange={(v) => !v && setPwdUser(null)}>
        <DialogContent title={`重置密码 · @${pwdUser?.username || ''}`} size="sm">
          <form onSubmit={handleResetPwd} className="flex flex-col gap-3 text-xs">
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-warn">
              重置密码后，该用户当前所有活跃登录凭证（JWT）将立即失效。
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">设置新密码（至少 6 位）</label>
              <Input type="password" value={pwdNew} onChange={(e) => setPwdNew(e.target.value)} placeholder="••••••" required />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" size="sm" onClick={() => setPwdUser(null)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={resettingPwd}>
                {resettingPwd ? '提交中...' : '确认重置密码'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Role Modal */}
      <Dialog open={createRoleOpen} onOpenChange={setCreateRoleOpen}>
        <DialogContent title="新建自定义角色" size="sm">
          <form onSubmit={handleCreateRole} className="flex flex-col gap-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">角色标识（英文）*</label>
                <Input value={nrName} onChange={(e) => setNrName(e.target.value)} placeholder="analyst" required />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">角色显示名称 *</label>
                <Input value={nrDisplay} onChange={(e) => setNrDisplay(e.target.value)} placeholder="量化研究员" required />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">角色说明</label>
              <Input value={nrDesc} onChange={(e) => setNrDesc(e.target.value)} placeholder="仅研究与回测，不包含模拟盘权限" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-muted-foreground font-medium">初始菜单权限</label>
              <div className="grid grid-cols-2 gap-1.5">
                {menus.map((m) => {
                  const checked = nrMenus.includes(m.key)
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() =>
                        setNrMenus((prev) => (checked ? prev.filter((x) => x !== m.key) : [...prev, m.key]))
                      }
                      className={cn(
                        'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left cursor-pointer',
                        checked ? 'border-primary bg-primary/10 font-medium' : 'border-border text-muted-foreground'
                      )}
                    >
                      <Icon name={checked ? 'check' : 'cube'} size={12} />
                      <span>{m.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCreateRoleOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm">
                创建角色
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Model Create/Edit Modal */}
      <Dialog open={modelModalOpen} onOpenChange={setModelModalOpen}>
        <DialogContent title={editingModel ? `编辑模型 · ${editingModel.name}` : '新增大模型配置'} size="md">
          <form onSubmit={handleSaveModel} className="flex flex-col gap-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">模型 ID *</label>
                <Input
                  value={mId}
                  onChange={(e) => setMId(e.target.value)}
                  disabled={!!editingModel}
                  placeholder="deepseek-reasoner"
                  required
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">展示名称 *</label>
                <Input value={mName} onChange={(e) => setMName(e.target.value)} placeholder="DeepSeek R1 推演版" required />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-muted-foreground font-medium">模型简介</label>
              <Input value={mDesc} onChange={(e) => setMDesc(e.target.value)} placeholder="擅长复杂因子公式推导与长上下文策略优化" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">Base URL（留空继承全局）</label>
                <Input value={mBaseUrl} onChange={(e) => setMBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
              </div>
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label className="text-muted-foreground font-medium">API Key（留空保持/继承）</label>
                  {editingModel?.has_custom_api_key && (
                    <button
                      type="button"
                      onClick={() => {
                        setMClearKey((v) => !v)
                        setMApiKey('')
                      }}
                      className="text-[11px] text-primary hover:underline cursor-pointer"
                    >
                      {mClearKey ? '保留自定义 Key' : '恢复继承全局'}
                    </button>
                  )}
                </div>
                <Input
                  type="password"
                  value={mApiKey}
                  disabled={mClearKey}
                  onChange={(e) => setMApiKey(e.target.value)}
                  placeholder={mClearKey ? '将清除并改用全局 Key' : editingModel?.api_key_masked || 'sk-...'}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">访问级别</label>
                <SelectBox
                  value={mAccess}
                  onValueChange={(v) => setMAccess(v as 'public' | 'restricted')}
                  options={[
                    { value: 'public', label: '全员公开 (public)' },
                    { value: 'restricted', label: '需授权 (restricted)' },
                  ]}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">单次消耗算力</label>
                <Input type="number" min={0} value={mCost} onChange={(e) => setMCost(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-muted-foreground font-medium">排序权重</label>
                <Input type="number" value={mSort} onChange={(e) => setMSort(e.target.value)} />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground font-medium">推理档位：</span>
                {(['low', 'medium', 'high'] as const).map((eff) => {
                  const active = mEfforts.includes(eff)
                  return (
                    <button
                      key={eff}
                      type="button"
                      onClick={() =>
                        setMEfforts((prev) =>
                          active ? (prev.length > 1 ? prev.filter((x) => x !== eff) : prev) : [...prev, eff]
                        )
                      }
                      className={cn(
                        'rounded border px-2 py-0.5 font-mono cursor-pointer',
                        active ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                      )}
                    >
                      {eff}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setMEnabled((v) => !v)}
                  className={cn(
                    'rounded border px-2.5 py-1 cursor-pointer',
                    mEnabled ? 'border-ok/40 bg-ok-soft text-ok' : 'border-border text-muted-foreground'
                  )}
                >
                  {mEnabled ? '状态：启用' : '状态：停用'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMDefault((v) => !v)
                    setMEnabled(true)
                  }}
                  className={cn(
                    'rounded border px-2.5 py-1 cursor-pointer',
                    mDefault ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                  )}
                >
                  {mDefault ? '设为默认模型' : '非默认'}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setModelModalOpen(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={savingModel}>
                {savingModel ? '保存中...' : editingModel ? '保存修改' : '添加模型'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
