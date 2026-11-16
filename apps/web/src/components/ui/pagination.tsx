import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from './button'

export function Pagination({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number
  limit: number
  total: number
  onChange: (offset: number) => void
}) {
  const page = Math.floor(offset / limit) + 1
  const pages = Math.max(1, Math.ceil(total / limit))
  if (total <= limit && offset === 0) return null
  return (
    <div className="flex items-center justify-end gap-2 py-2 text-xs text-muted">
      <span className="tnum">共 {total} 条 · 第 {page}/{pages} 页</span>
      <Button variant="outline" size="iconSm" aria-label="上一页" disabled={offset <= 0} onClick={() => onChange(Math.max(0, offset - limit))}>
        <ChevronLeft />
      </Button>
      <Button variant="outline" size="iconSm" aria-label="下一页" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
        <ChevronRight />
      </Button>
    </div>
  )
}
