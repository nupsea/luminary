import { ChevronDown } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface DisclosureProps {
  title: React.ReactNode
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}

/** A bordered section whose body opens from its title row. */
export function Disclosure({ title, open, onToggle, children }: DisclosureProps) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-hairline bg-raised p-4">
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={onToggle}
        className="h-auto justify-between whitespace-normal px-0 py-0 text-left text-title font-semibold text-ink-1 hover:bg-transparent"
      >
        {title}
        <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
      </Button>
      {open && <div className="flex flex-col gap-4 pt-2">{children}</div>}
    </section>
  )
}
