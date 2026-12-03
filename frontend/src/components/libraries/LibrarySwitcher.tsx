// The open space, at the top of the rail: its tile opens a list to switch spaces.

import { useEffect, useRef, useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { Check, Layers, Settings2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { openLibrary, useLibraries, type LibraryList } from "@/hooks/useLibraries"
import { apiPut, detailFromError } from "@/lib/apiClient"
import { libraryTitle } from "@/lib/libraryLook"
import { cn } from "@/lib/utils"

import { LibraryManager, LibraryTile } from "./LibraryManager"

const MENU_ITEM = "h-auto w-full justify-start whitespace-normal px-2 py-1.5 text-left font-normal"

function countsLine(contents: LibraryList["libraries"][number]["contents"]): string {
  if (!contents) return ""
  return `${contents.documents.toLocaleString()} docs · ${contents.flashcards.toLocaleString()} cards`
}

export function LibrarySwitcher() {
  const data = useLibraries()
  const [open, setOpen] = useState(false)
  const [managing, setManaging] = useState(false)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  const switchTo = useMutation({
    mutationFn: (library: string) => apiPut<LibraryList>("/libraries/active", { library }),
    onSuccess: (list) => openLibrary(list.active),
    onError: (err) => toast.error(detailFromError(err, "Could not open that space").message),
  })

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      const outside = (el: HTMLElement | null) => !el?.contains(e.target as Node)
      const done = e instanceof KeyboardEvent ? e.key === "Escape" : outside(menu.current) && outside(button.current)
      if (done) setOpen(false)
    }
    document.addEventListener("mousedown", close)
    document.addEventListener("keydown", close)
    return () => {
      document.removeEventListener("mousedown", close)
      document.removeEventListener("keydown", close)
    }
  }, [open])

  // A paired device is refused the list: it has no spaces to switch.
  if (!data) return null
  const active = data.libraries.find((l) => l.active)

  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        onClick={() => {
          setAnchor(button.current?.getBoundingClientRect() ?? null)
          setOpen((o) => !o)
        }}
        title={active ? `Space: ${libraryTitle(active)}` : "Spaces"}
        aria-label="Switch space"
        aria-expanded={open}
        className="mb-2 h-auto rounded-xl p-1 [&_svg]:size-[18px]"
      >
        {active ? <LibraryTile item={active} /> : <Layers aria-hidden />}
      </Button>

      {open && anchor && (
        <div
          ref={menu}
          role="menu"
          style={{ top: anchor.top, left: anchor.right + 8 }}
          className="fixed z-50 w-64 rounded-lg border border-hairline bg-popover p-1.5 text-popover-foreground shadow-overlay"
        >
          <p className="px-2 pb-1 pt-0.5 text-eyebrow font-semibold uppercase text-ink-2">Spaces</p>
          {data.libraries.map((lib) => (
            <Button
              key={lib.id}
              variant="ghost"
              role="menuitem"
              disabled={switchTo.isPending}
              onClick={() => (lib.active ? setOpen(false) : switchTo.mutate(lib.id))}
              className={cn(MENU_ITEM, "gap-2.5 [&_svg]:size-3.5", lib.active && "bg-hover")}
            >
              <LibraryTile item={lib} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-ink-1">{libraryTitle(lib)}</span>
                <span className="block truncate text-caption text-ink-2">
                  {switchTo.isPending && switchTo.variables === lib.id ? "Opening…" : countsLine(lib.contents)}
                </span>
              </span>
              {lib.active && <Check aria-hidden className="text-brand" />}
            </Button>
          ))}
          <div className="my-1 border-t border-hairline" />
          <Button
            variant="ghost"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              setManaging(true)
            }}
            className={cn(MENU_ITEM, "text-body text-ink-1 [&_svg]:size-3.5")}
          >
            <Settings2 aria-hidden className="text-ink-2" /> New, rename, move…
          </Button>
        </div>
      )}

      <Dialog open={managing} onOpenChange={setManaging}>
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Spaces</DialogTitle>
            <DialogDescription className="sr-only">Create, rename, open, remove and move spaces.</DialogDescription>
          </DialogHeader>
          <LibraryManager />
        </DialogContent>
      </Dialog>
    </>
  )
}
