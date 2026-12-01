import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function fmtPct(val: number | null | undefined, digits = 2, isDecimal = false, showPlus = true): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—'
  const v = isDecimal ? val * 100 : val
  const sign = v > 0 && showPlus ? '+' : ''
  return `${sign}${v.toFixed(digits)}%`
}

export function fmtNum(val: number | null | undefined, digits = 2, showPlus = false): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—'
  const sign = val > 0 && showPlus ? '+' : ''
  return `${sign}${val.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

export function signColor(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return 'text-muted-foreground'
  if (val > 0) return 'text-pos'
  if (val < 0) return 'text-neg'
  return 'text-foreground'
}

export function marketLabel(market?: string | null, refMarket?: string | null): string {
  if (refMarket === 'etf' || market === 'etf') return 'ETF'
  if (market === 'futures') return '期货'
  return '股票'
}

export function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Single-pass Python syntax highlighter (never matches injected HTML attributes) */
export function highlightPython(code: string): string {
  const kwSet = new Set([
    'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'in',
    'from', 'import', 'as', 'and', 'or', 'not', 'True', 'False',
    'None', 'with', 'try', 'except', 'pass', 'while', 'break', 'continue', 'lambda',
  ])
  const tokenRe = /(#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b\d+(?:\.\d+)?\b|\b[a-zA-Z_]\w*\b)/g
  return (code || '').replace(tokenRe, (tok, _g, offset, full) => {
    const safe = escHtml(tok)
    if (tok.startsWith('#')) return `<span class="syn-cm">${safe}</span>`
    if (tok.startsWith('"') || tok.startsWith("'")) return `<span class="syn-str">${safe}</span>`
    if (/^\d/.test(tok)) return `<span class="syn-num">${safe}</span>`
    if (kwSet.has(tok)) return `<span class="syn-kw">${safe}</span>`
    if (full[offset + tok.length] === '(') return `<span class="syn-fn">${safe}</span>`
    return safe
  })
}

export function downloadBlob(filename: string, content: string | Blob, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob(['\uFEFF' + content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
