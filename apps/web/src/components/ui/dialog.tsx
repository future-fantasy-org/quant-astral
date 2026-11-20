/*
 * Dialog —— 严格对齐 prototype/sol-6.2 style.css 的 <dialog> 规格：
 * width:100%; max-width:min(660px,calc(100%-24px)); max-height:87dvh; 圆角 14px;
 * 边框 1px line; padding:0; 阴影 0 16px 60px #24184030; 遮罩 #22183150;
 * head sticky 吸顶（12px 16px、底边框、白底、h2 左 + icon-only ghost 关闭钮右）；
 * body 16px padding、超高时 body 内部滚动（head 保持可见）；
 * 打开聚焦 body 第一个输入，关闭归还触发元素，Escape 关闭。
 * props API（Dialog/DialogTrigger/DialogClose/DialogContent{title}）保持稳定，B/C/D 直接使用。
 */
import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { cn } from '@/lib/utils'
import { Icon } from '@/lib/icons'
import { Button } from './button'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

export function DialogContent({
  className,
  children,
  title,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { title: string }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        className={cn(
          'fixed inset-0 z-40 bg-[#22183150]',
          'data-[state=open]:animate-[qa-fade-in_140ms_ease-out]',
        )}
      />
      <DialogPrimitive.Content
        className={cn(
          'fixed top-1/2 left-1/2 z-50 flex max-h-[87dvh] w-[calc(100%-24px)] max-w-[660px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden',
          'rounded-[14px] border border-line bg-paper shadow-dialog outline-none',
          'data-[state=open]:animate-[qa-dialog-in_160ms_ease-out]',
          className,
        )}
        onOpenAutoFocus={(e) => {
          // 原型：聚焦 body 第一个输入/select/textarea，没有则第一个按钮
          e.preventDefault()
          const content = e.currentTarget as HTMLElement | null
          if (!content) return
          const first =
            content.querySelector<HTMLElement>('.dialog-body input:not([type=hidden]), .dialog-body textarea, .dialog-body select') ??
            content.querySelector<HTMLElement>('.dialog-body [autofocus]') ??
            content.querySelector<HTMLElement>('.dialog-body button')
          first?.focus({ preventScroll: true })
        }}
        {...props}
      >
        <div className="dialog-head sticky top-0 z-2 flex shrink-0 items-center justify-between gap-[12px] border-b border-line bg-paper px-[16px] py-[12px]">
          <DialogPrimitive.Title className="text-[1.19rem] font-bold tracking-[-0.017em]">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="icon" aria-label="关闭">
              <Icon name="close" />
            </Button>
          </DialogPrimitive.Close>
        </div>
        <div className="dialog-body min-h-0 flex-1 overflow-auto p-[16px]">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

/** 原型 .dialog-actions：flex-end、gap 8px、可换行 */
export function DialogActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('dialog-actions flex flex-wrap justify-end gap-[8px]', className)} {...props} />
}
