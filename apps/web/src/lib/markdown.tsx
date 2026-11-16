import React from 'react'

/** 轻量 markdown 渲染：标题/粗斜体/代码/代码块/列表/引用/表格/链接/换行 */

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index))
    const tok = m[0]
    const key = `${keyPrefix}-${i++}`
    if (tok.startsWith('`')) nodes.push(<code key={key}>{tok.slice(1, -1)}</code>)
    else if (tok.startsWith('**')) nodes.push(<strong key={key}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('*')) nodes.push(<em key={key}>{tok.slice(1, -1)}</em>)
    else {
      const mm = /\[([^\]]+)\]\(([^)]+)\)/.exec(tok)!
      nodes.push(<a key={key} href={mm[2]} target="_blank" rel="noreferrer">{mm[1]}</a>)
    }
    last = m.index + tok.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function renderMarkdown(src: string): React.ReactNode {
  const lines = src.split('\n')
  const out: React.ReactNode[] = []
  let i = 0
  let key = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('```')) {
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(lines[i])
        i++
      }
      i++ // closing fence
      out.push(
        <pre key={key++}>
          <code>{buf.join('\n')}</code>
        </pre>,
      )
      continue
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    if (h) {
      const Tag = (['h1', 'h2', 'h3'] as const)[h[1].length - 1]
      out.push(<Tag key={key++}>{renderInline(h[2], `h${key}`)}</Tag>)
      i++
      continue
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line)
      const items: string[] = []
      while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''))
        i++
      }
      const Tag = ordered ? 'ol' : 'ul'
      out.push(
        <Tag key={key++}>
          {items.map((it, j) => (
            <li key={j}>{renderInline(it, `li${key}-${j}`)}</li>
          ))}
        </Tag>,
      )
      continue
    }
    if (line.startsWith('> ')) {
      const buf: string[] = []
      while (i < lines.length && lines[i].startsWith('> ')) {
        buf.push(lines[i].slice(2))
        i++
      }
      out.push(<blockquote key={key++}>{renderInline(buf.join('\n'), `bq${key}`)}</blockquote>)
      continue
    }
    if (/^\|.*\|$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1])) {
      const parseRow = (l: string) =>
        l.slice(1, -1).split('|').map((c) => c.trim())
      const head = parseRow(lines[i])
      i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\|.*\|$/.test(lines[i])) {
        rows.push(parseRow(lines[i]))
        i++
      }
      out.push(
        <table key={key++}>
          <thead>
            <tr>{head.map((c, j) => <th key={j}>{renderInline(c, `th${j}`)}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{r.map((c, ci) => <td key={ci}>{renderInline(c, `td${ri}-${ci}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      )
      continue
    }
    if (line.trim() === '') {
      i++
      continue
    }
    // 普通段落：连续非空行合并
    const buf: string[] = []
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,3}\s|```|> |\||\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) {
      buf.push(lines[i])
      i++
    }
    if (buf.length) {
      out.push(<p key={key++}>{renderInline(buf.join('\n'), `p${key}`)}</p>)
    } else {
      i++
    }
  }
  return <>{out}</>
}

export function codeToHtml(code: string): string {
  return `<pre>${escapeHtml(code)}</pre>`
}
