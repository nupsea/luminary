// The chat with nothing in it yet.

import { LuminaryGlyph } from "@/components/icons/LuminaryGlyph"

export function ChatEmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-hairline bg-sunken">
        <LuminaryGlyph size={30} />
      </div>
      <div className="space-y-1.5">
        <h2 className="lum-h3">{title}</h2>
        <p className="mx-auto max-w-sm text-body text-ink-2">{body}</p>
      </div>
    </div>
  )
}
