/*
 * B/C/D 队友交付前的占位页。各自任务会整文件替换，替换后路由即时生效（App.tsx 无需改动）。
 */
export interface PagePlaceholderProps {
  title: string
  owner: string
  description?: string
}

export default function PagePlaceholder({ title, owner, description }: PagePlaceholderProps) {
  return (
    <article className="page h-full overflow-auto rounded-panel border border-line bg-paper">
      <header className="page-head flex flex-wrap items-center justify-between gap-3 border-b border-line px-[25px] pt-[23px] pb-[19px] max-[630px]:px-3.5 max-[630px]:py-3.5">
        <div>
          <h1>{title}</h1>
          <p className="mt-1 text-muted">{description ?? `${owner}任务交付后将在此提供完整页面`}</p>
        </div>
      </header>
      <div className="page-body px-[25px] py-[21px] max-[630px]:p-3.5">
        <div className="grid gap-3.5 rounded-card border border-dashed border-line bg-soft p-8 text-center text-muted">
          <p>
            该页面属于 <b className="text-ink">{owner}</b> 的交付范围，当前为前端重建 A 的占位。
          </p>
          <p className="text-sm">设计参考：prototype/sol-6.2/（视觉 token 已就绪，公共组件见 src/components/ui/*）</p>
        </div>
      </div>
    </article>
  )
}
