import * as React from 'react'
import { cn } from '@/lib/utils'

/** .table-wrap + table：soft 表头、tabular-nums 数字列（列 className 传 .tnum） */
export function Table({
  className,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="max-w-full overflow-auto rounded-[9px] border border-line">
      <table className={cn('w-full border-collapse tnum', className)} {...props} />
    </div>
  )
}

export function Th({ className, ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope="col"
      className={cn(
        'border-b border-line bg-soft px-[12px] py-[9px] text-left text-[0.85rem] font-semibold whitespace-nowrap',
        className,
      )}
      {...props}
    />
  )
}

export function Td({ className, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn('border-b border-line px-[12px] py-[9px] text-left align-top', className)} {...props} />
}

export function Tr({ className, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr className={cn('[&>td]:last:border-b-0', className)} {...props} />
  )
}

/** 通用数据表：headers/rows 二维数组（单元格可为 ReactNode） */
export function DataTable({
  headers,
  rows,
  empty = '暂无记录',
  className,
}: {
  headers: React.ReactNode[]
  rows: React.ReactNode[][]
  empty?: string
  className?: string
}) {
  return (
    <Table className={className}>
      <thead>
        <tr>
          {headers.map((h, i) => (
            <Th key={i}>{h}</Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map((row, i) => (
            <Tr key={i}>
              {row.map((cell, j) => (
                <Td key={j}>{cell ?? '—'}</Td>
              ))}
            </Tr>
          ))
        ) : (
          <tr>
            <Td className="text-muted" colSpan={headers.length}>
              {empty}
            </Td>
          </tr>
        )}
      </tbody>
    </Table>
  )
}
