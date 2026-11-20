/*
 * 图标库 —— path 精确抄自 prototype/sol-6.2/core.js（24×24 viewBox，stroke 风格）。
 * 星轨仪 mark 直接抄 core.js mark() 的 SVG path。
 * B/C/D 队友：import { Icon } from '@/lib/icons'，<Icon name="chat" />。
 */
import { cn } from './utils'

const PATHS: Record<string, string> = {
  chat: '<path d="M20 10.8a7.8 7.8 0 0 1-7.7 7.9H5l1.5-4A7.8 7.8 0 1 1 20 10.8Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  bars: '<path d="M4 20v-5m5 5V9m5 11V5m5 15v-9"/>',
  clock: '<circle cx="12" cy="12" r="8.7"/><path d="M12 6.8v5.7l3.8 2.2"/>',
  tune: '<path d="M4 7h3m4 0h9M4 17h10m4 0h2"/><circle cx="9" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
  chart: '<path d="m3 17 6-6 4 4 8-9m-6 0h6v6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 6-2 7-2 9h16c0-2-2-3-2-9Zm-8 12a2 2 0 0 0 4 0"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  settings:
    '<path d="M10 3h4l.8 2.4 2 .9 2.2-1 2 3.4-1.7 1.8v3l1.7 1.8-2 3.4-2.2-1-2 .9L14 21h-4l-.8-2.4-2-.9-2.2 1-2-3.4 1.7-1.8v-3L3 8.7l2-3.4 2.2 1 2-.9Z"/><circle cx="12" cy="12" r="3"/>',
  user: '<circle cx="12" cy="7" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4m-9 4h6m-6 4h6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
  spark: '<path d="M12 2c0 6 4 10 10 10-6 0-10 4-10 10 0-6-4-10-10-10 6 0 10-4 10-10Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15 15 5 5"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  edit: '<path d="m4 16-1 5 5-1L21 7l-4-4L4 16Zm11-11 4 4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  panel: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M14 5v14"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5m-9 5v10"/>',
}

const ALIASES: Record<string, string> = {
  report: 'file',
  chevron: 'right',
  settings2: 'tune',
  sliders: 'tune',
  trend: 'chart',
  history: 'clock',
  document: 'file',
  refresh: 'clock',
  activity: 'chart',
  x: 'close',
  chevronDown: 'down',
}

export type IconName = keyof typeof PATHS

export function iconPath(name: string): string {
  return PATHS[name] ?? PATHS[ALIASES[name] ?? ''] ?? PATHS.cube
}

export function Icon({
  name,
  size = 17,
  className,
}: {
  name: string
  size?: number
  className?: string
}) {
  return (
    <svg
      className={cn('icon shrink-0 align-middle', className)}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: iconPath(name) }}
    />
  )
}

/** 星轨仪 mark —— QuantAstral logo，path 直接抄 prototype/sol-6.2/core.js mark() */
export function Mark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={cn('shrink-0', className)}
      width={size}
      height={size}
      viewBox="0 0 34 34"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      aria-hidden="true"
    >
      <path d="M17 2 32 17 17 32 2 17 17 2Z" />
      <ellipse cx="17" cy="17" rx="14" ry="6.2" transform="rotate(-30 17 17)" />
      <circle cx="17" cy="17" r="5.4" />
      <circle cx="26.1" cy="7.7" r="2.2" fill="currentColor" stroke="white" />
    </svg>
  )
}
