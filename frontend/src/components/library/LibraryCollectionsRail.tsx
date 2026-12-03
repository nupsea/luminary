import { ExternalLink, Plus } from "lucide-react"
import { useState } from "react"
import { useNavigate } from "react-router-dom"

import { CollectionTree } from "@/components/CollectionTree"
import { DOC_DRAG_MIME } from "@/lib/collectionUtils"
import { CreateCollectionDialog } from "@/components/CreateCollectionDialog"
import { Button, IconButton } from "@/components/ui/button"

interface LibraryCollectionsRailProps {
  selectedId: string | null
  onSelect: (id: string | null) => void
}

const RAIL_LINK = "h-6 gap-1 px-1.5 text-caption [&_svg]:size-3"

export function LibraryCollectionsRail({ selectedId, onSelect }: LibraryCollectionsRailProps) {
  const [formOpen, setFormOpen] = useState(false)
  const navigate = useNavigate()

  return (
    <aside className="flex flex-col gap-3 rounded-xl border border-hairline bg-raised p-3">
      <div className="flex items-center justify-between">
        <h3 className="lum-eyebrow">Collections</h3>
        <div className="flex items-center gap-1">
          {selectedId && (
            <Button
              variant="ghost"
              onClick={() => navigate(`/collections/${selectedId}`)}
              title="Open collection workspace"
              className={RAIL_LINK}
            >
              Open <ExternalLink aria-hidden />
            </Button>
          )}
          {selectedId && (
            <Button variant="ghost" onClick={() => onSelect(null)} className={RAIL_LINK}>
              Clear
            </Button>
          )}
          <IconButton label="New collection" onClick={() => setFormOpen(true)} className="size-6 [&_svg]:size-3.5">
            <Plus />
          </IconButton>
        </div>
      </div>

      <CollectionTree
        contains="document"
        memberType="document"
        dragMime={DOC_DRAG_MIME}
        selectedId={selectedId}
        onSelect={onSelect}
      />

      <CreateCollectionDialog open={formOpen} onClose={() => setFormOpen(false)} />
    </aside>
  )
}
