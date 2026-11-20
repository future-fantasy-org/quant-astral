/*
 * 展示格式化：金额/百分比/负号 U+2212/tabular-nums。
 * 数字列请配 .tnum 类（tokens.css 定义 font-variant-numeric: tabular-nums）。
 */

/** 负号统一 U+2212（数学负号），例：-1,234.5 → −1,234.5 */
export function toMinus(s: string): string {
  return s.replace(/^-/, '−')
}

/** 金额千分位。opts.minus 控制是否把负号换成 U+2212（默认换） */
export function formatAmount(value: number | null | undefined, digits = 2, minus = true): string {
  if (value == null || Number.isNaN(value)) return '—'
  const s = value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return minus ? toMinus(s) : s
}

/** 百分比：0.1234 → 12.3%；负值用 U+2212 */
export function formatPercent(value: number | null | undefined, digits = 1, signed = false): string {
  if (value == null || Number.isNaN(value)) return '—'
  const v = value * 100
  const s = `${v > 0 && signed ? '+' : ''}${v.toFixed(digits)}%`
  return toMinus(s)
}

/** 有符号数值（涨跌幅），正加 +，负用 − */
export function formatSigned(value: number | null | undefined, digits = 2): string {
  if (value == null || Number.isNaN(value)) return '—'
  const s = `${value > 0 ? '+' : ''}${value.toFixed(digits)}`
  return toMinus(s)
}

/** ISO 时间 → 本地 'YYYY-MM-DD HH:mm'；日期口径失败返回原文 */
export function formatDateTime(iso: string | null | undefined, withSeconds = false): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return withSeconds ? `${base}:${pad(d.getSeconds())}` : base
}

export function formatDate(iso: string | null | undefined): string {
  return formatDateTime(iso).slice(0, 10)
}

/** 价格：智能小数位（整数不带小数，否则 2-4 位） */
export function formatPrice(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '—'
  if (Number.isInteger(value)) return value.toLocaleString('zh-CN')
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })
}

/** 运行状态 → [文案, badge tone]，与原型 core.js statuses 一致 */
export const RUN_STATUS: Record<string, { label: string; tone: 'warn' | 'accent' | 'good' | 'bad' | 'default' }> = {
  queued: { label: '排队中', tone: 'warn' },
  running: { label: '运行中', tone: 'accent' },
  cancelling: { label: '取消中', tone: 'warn' },
  waiting_approval: { label: '待确认', tone: 'warn' },
  succeeded: { label: '已完成', tone: 'good' },
  done: { label: '已完成', tone: 'good' },
  cancelled: { label: '已取消', tone: 'default' },
  failed: { label: '失败', tone: 'bad' },
}

export function runStatus(status: string | null | undefined) {
  return RUN_STATUS[status ?? ''] ?? { label: status ?? '—', tone: 'default' as const }
}
