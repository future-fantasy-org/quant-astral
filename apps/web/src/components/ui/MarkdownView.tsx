import React from 'react'
import { cn, highlightPython } from '@/lib/utils'

function renderInline(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push(text.slice(last, match.index))
    }
    const seg = match[0]
    if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push(
        <strong key={key++} className="font-semibold text-foreground">
          {seg.slice(2, -2)}
        </strong>
      )
    } else if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push(
        <code
          key={key++}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px] text-primary"
        >
          {seg.slice(1, -1)}
        </code>
      )
    } else if (seg.startsWith('*') && seg.endsWith('*')) {
      tokens.push(
        <em key={key++} className="italic">
          {seg.slice(1, -1)}
        </em>
      )
    }
    last = re.lastIndex
  }
  if (last < text.length) {
    tokens.push(text.slice(last))
  }
  return tokens
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
}

function isSeparatorRow(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed)
}

export function MarkdownView({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  if (!content) return null
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim().toLowerCase()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++ // skip closing ```
      const codeStr = codeLines.join('\n')
      blocks.push(
        <div key={key++} className="my-2 rounded-xl border border-border bg-card-subtle overflow-hidden">
          {lang && (
            <div className="px-3 py-1 border-b border-border text-[10.5px] font-mono uppercase tracking-wider text-muted-foreground">
              {lang}
            </div>
          )}
          <pre className="p-3 overflow-x-auto font-mono text-[12px] leading-[1.6] text-foreground">
            {lang === 'python' || lang === 'py' ? (
              <code dangerouslySetInnerHTML={{ __html: highlightPython(codeStr) }} />
            ) : (
              <code>{codeStr}</code>
            )}
          </pre>
        </div>
      )
      continue
    }

    // Blank line
    if (!line.trim()) {
      i++
      continue
    }

    // Heading
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/)
    if (hMatch) {
      const level = hMatch[1].length
      const text = hMatch[2].trim()
      const cls =
        level === 1
          ? 'text-[16px] font-semibold tracking-tight mt-2 mb-1 text-foreground'
          : level === 2
            ? 'text-[14.5px] font-semibold tracking-tight mt-2.5 mb-1 text-foreground'
            : 'text-[13.5px] font-semibold mt-2 mb-0.5 text-foreground'
      blocks.push(
        <div key={key++} className={cls}>
          {renderInline(text)}
        </div>
      )
      i++
      continue
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      const headers = parseTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(parseTableRow(lines[i]))
        i++
      }
      blocks.push(
        <div key={key++} className="my-2 overflow-x-auto rounded-xl border border-border">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-border bg-card-subtle text-left text-[11px] font-semibold text-muted-foreground">
                {headers.map((h, idx) => (
                  <th key={idx} className="px-3 py-2 whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="hover:bg-card-subtle/60">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3 py-1.5 font-mono tabular-nums text-foreground">
                      {renderInline(r[cIdx] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote
          key={key++}
          className="my-1.5 border-l-2 border-primary/50 pl-3 text-[13px] text-muted-foreground italic"
        >
          {renderInline(quoteLines.join(' '))}
        </blockquote>
      )
      continue
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={key++} className="my-1.5 list-disc pl-5 space-y-1 text-[13.5px] leading-[1.65]">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ul>
      )
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={key++} className="my-1.5 list-decimal pl-5 space-y-1 text-[13.5px] leading-[1.65]">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ol>
      )
      continue
    }

    // Regular paragraph (group consecutive plain lines)
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>') &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1]))
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push(
      <p key={key++} className="text-[13.5px] leading-[1.68] text-foreground">
        {renderInline(paraLines.join('\n'))}
      </p>
    )
  }

  return <div className={cn('flex flex-col gap-1.5 break-words', className)}>{blocks}</div>
}
