/** 展示格式化：数字带符号与双通道（符号+颜色） */

/** 用 U+2212（−）表示负号，对齐原型排版 */
function minus(s: string): string {
  return s.replace(/-/g, '−')
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || Number.isNaN(v)) return '—'
  const s = v >= 0 ? '+' : ''
  return `${s}${minus((v * 100).toFixed(digits))}%`
}

export function fmtPctPlain(v: number | null | undefined, digits = 2): string {
  if (v == null || Number.isNaN(v)) return '—'
  return minus((v * 100).toFixed(digits))
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v == null || Number.isNaN(v)) return '—'
  return v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function fmtInt(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return '—'
  return Math.round(v).toLocaleString('zh-CN')
}

export function fmtMoney(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return '—'
  const abs = Math.abs(v)
  const sign = v < 0 ? '−' : ''
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)} 亿`
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)} 万`
  return `${sign}${abs.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
}

export function fmtSigned(v: number | null | undefined, digits = 2): string {
  if (v == null || Number.isNaN(v)) return '—'
  const s = v > 0 ? '+' : ''
  return `${s}${minus(v.toFixed(digits))}`
}

export function trendClass(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v) || v === 0) return 'text-muted'
  return v > 0 ? 'text-up' : 'text-down'
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.length > 16 ? iso.slice(11, 19) : iso
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`
}

export function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export const MARKET_LABEL: Record<string, string> = {
  stock: '股票',
  futures: '期货',
  etf: 'ETF',
}

export const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '待审批',
  cancelling: '取消中',
  cancel_requested: '已请求取消',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  stopped: '已停止',
  starting: '启动中',
  stopping: '停止中',
  unknown: '状态未知',
  passed: '通过',
}

export function pValue(p: number | null | undefined): string {
  if (p == null || Number.isNaN(p)) return '—'
  return p < 0.001 ? '<0.001' : p.toFixed(3)
}
