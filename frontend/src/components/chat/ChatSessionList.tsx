import { useEffect, useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { MessageSquarePlus, Pencil, Search, Trash2, X, Check } from "lucide-react"
import { toast } from "sonner"

import {
  type ChatSessionListItem,
  deleteChatSession,
  listChatSessions,
  renameChatSession,
} from "@/lib/chatSessionsApi"
import { apiGet } from "@/lib/apiClient"
import { Button, IconButton } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const ROW_ACTION = "h-7 w-7 [&_svg]:size-3.5"

interface ChatSessionListProps {
  activeSessionId: string | null
  onSelect: (sessionId: string) => void
  onNewChat: () => void
}

export function ChatSessionList({
  activeSessionId,
  onSelect,
  onNewChat,
}: ChatSessionListProps) {
  const qc = useQueryClient()
  const [rawQuery, setRawQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [pendingDelete, setPendingDelete] = useState<ChatSessionListItem | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(rawQuery), 250)
    return () => clearTimeout(t)
  }, [rawQuery])

  const { data: sessions, isLoading } = useQuery({
    queryKey: ["chat-sessions", debouncedQuery],
    queryFn: () => listChatSessions(debouncedQuery || undefined),
    staleTime: 5_000,
  })

  const renameMut = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      renameChatSession(id, { title }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["chat-sessions"] })
      setRenamingId(null)
    },
    onError: () => toast.error("Could not rename chat"),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteChatSession(id),
    onSuccess: (_, id) => {
      void qc.invalidateQueries({ queryKey: ["chat-sessions"] })
      if (activeSessionId === id) onNewChat()
      toast.success("Chat deleted")
    },
    onError: () => toast.error("Delete failed"),
  })

  const startRename = (s: ChatSessionListItem) => {
    setRenamingId(s.id)
    setRenameValue(s.title)
  }

  const [groupBy, setGroupBy] = useState<"recent" | "doc">("recent")

  // Grouping by document needs each session's source document title. Fetch a
  // generous page of documents once, only when that mode is active, map id -> title.
  const { data: docsPage } = useQuery({
    queryKey: ["chat-group-docs"],
    queryFn: () =>
      apiGet<{ items: Array<{ id: string; title: string }> }>("/documents", {
        page: 1,
        page_size: 100, // endpoint max; covers typical libraries
        sort: "newest",
      }),
    enabled: groupBy === "doc",
    staleTime: 60_000,
  })
  const docTitle = useMemo(() => {
    const m = new Map<string, string>()
    for (const d of docsPage?.items ?? []) m.set(d.id, d.title)
    return m
  }, [docsPage])

  const grouped = useMemo(() => {
    if (!sessions) return [] as Array<{ label: string; items: ChatSessionListItem[] }>

    if (groupBy === "doc") {
      // One bucket per source document (its title); library-wide chats and chats
      // whose document is unknown/deleted get their own buckets.
      const buckets = new Map<string, ChatSessionListItem[]>()
      for (const s of sessions) {
        let label: string
        if (s.scope === "all") {
          label = "Library-wide"
        } else {
          const id = s.document_ids[0]
          label = (id && docTitle.get(id)) || "Unknown document"
        }
        const arr = buckets.get(label) ?? []
        if (!buckets.has(label)) buckets.set(label, arr)
        arr.push(s)
      }
      return [...buckets.entries()]
        .map(([label, items]) => ({
          label,
          items: items
            .slice()
            .sort((a, b) => +new Date(b.last_message_at) - +new Date(a.last_message_at)),
        }))
        .sort(
          (a, b) =>
            +new Date(b.items[0].last_message_at) - +new Date(a.items[0].last_message_at),
        )
    }

    const buckets: Record<string, ChatSessionListItem[]> = {
      Today: [],
      Yesterday: [],
      "This week": [],
      Older: [],
    }
    // Relative-time bucketing for display only; re-render variability is harmless.
    // eslint-disable-next-line react-hooks/purity
    const now = Date.now()
    for (const s of sessions) {
      const ts = new Date(s.last_message_at).getTime()
      const ageHours = (now - ts) / 3_600_000
      if (ageHours < 24) buckets.Today.push(s)
      else if (ageHours < 48) buckets.Yesterday.push(s)
      else if (ageHours < 24 * 7) buckets["This week"].push(s)
      else buckets.Older.push(s)
    }
    return Object.entries(buckets)
      .filter(([, items]) => items.length > 0)
      .map(([label, items]) => ({ label, items }))
  }, [sessions, groupBy, docTitle])

  return (
    <div className="flex h-full flex-col border-r border-hairline bg-rail">
      <div className="px-3 pt-3 pb-2">
        <Button onClick={onNewChat} className="w-full">
          <MessageSquarePlus />
          New chat
        </Button>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search
            size={12}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-2"
          />
          <Input
            type="search"
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-8 pl-7 pr-8 text-ui"
          />
          {rawQuery && (
            <IconButton
              label="Clear search"
              tooltip={false}
              onClick={() => setRawQuery("")}
              className={cn("absolute right-0.5 top-1/2 -translate-y-1/2", ROW_ACTION)}
            >
              <X />
            </IconButton>
          )}
        </div>
      </div>

      <div className="px-3 pb-2">
        <SegmentedControl
          label="Group chats"
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: "recent", label: "Recent" },
            { value: "doc", label: "By document" },
          ]}
          className="w-full"
        />
      </div>

      <div className="flex-1 overflow-y-auto px-1.5 pb-3">
        {isLoading ? (
          <div className="space-y-2 px-2 py-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-3/4" />
          </div>
        ) : !sessions || sessions.length === 0 ? (
          <div className="px-3 py-8 text-center text-caption text-ink-2">
            {debouncedQuery
              ? "No chats match your search."
              : "No chats yet. Send a message to start one."}
          </div>
        ) : (
          grouped.map((group) => (
            <div key={group.label} className="mb-3">
              <div className="lum-eyebrow px-2 pt-2 pb-1">
                {group.label}
              </div>
              {group.items.map((s) => {
                const isActive = s.id === activeSessionId
                const isRenaming = renamingId === s.id
                return (
                  <div
                    key={s.id}
                    className={cn(
                      "group flex items-start gap-1 rounded-md px-2 py-1.5 text-caption transition-colors",
                      isActive ? "bg-hover" : "hover:bg-hover",
                    )}
                  >
                    {isRenaming ? (
                      <div className="flex flex-1 items-center gap-1">
                        <Input
                          autoFocus
                          aria-label="Chat title"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              renameMut.mutate({ id: s.id, title: renameValue })
                            } else if (e.key === "Escape") {
                              setRenamingId(null)
                            }
                          }}
                          className="h-7 flex-1 px-1.5 text-caption"
                        />
                        <IconButton
                          label="Save rename"
                          tooltip={false}
                          onClick={() => renameMut.mutate({ id: s.id, title: renameValue })}
                          className={ROW_ACTION}
                        >
                          <Check />
                        </IconButton>
                        <IconButton label="Cancel rename" tooltip={false} onClick={() => setRenamingId(null)} className={ROW_ACTION}>
                          <X />
                        </IconButton>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelect(s.id)}
                          aria-current={isActive ? "true" : undefined}
                          className="min-w-0 flex-1 rounded-sm text-left"
                        >
                          <span className="block truncate font-medium text-ink-1">{s.title}</span>
                          {s.preview && <span className="mt-0.5 block truncate text-ink-2">{s.preview}</span>}
                        </button>
                        {/* Touch has no hover, so below `sm` the actions stay out. */}
                        <div className="-mr-1 hidden items-center group-focus-within:flex group-hover:flex max-sm:flex">
                          <IconButton label="Rename chat" onClick={() => startRename(s)} className={ROW_ACTION}>
                            <Pencil />
                          </IconButton>
                          <IconButton
                            label="Delete chat"
                            onClick={() => setPendingDelete(s)}
                            className={cn(ROW_ACTION, "hover:text-danger")}
                          >
                            <Trash2 />
                          </IconButton>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          ))
        )}
      </div>

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <DialogContent className="max-w-sm">
          <DialogTitle className="text-title">Delete this chat?</DialogTitle>
          <DialogDescription className="text-ui">
            This will permanently remove "{pendingDelete?.title}" and all of its messages. This cannot be undone.
          </DialogDescription>
          <DialogFooter className="gap-2">
            <Button onClick={() => setPendingDelete(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!pendingDelete) return
                const id = pendingDelete.id
                setPendingDelete(null)
                deleteMut.mutate(id)
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
