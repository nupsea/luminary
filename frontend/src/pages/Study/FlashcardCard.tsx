// FlashcardCard -- a single flashcard tile with flip animation, edit
// mode, delete confirmation, and a footer of FSRS / Bloom badges.
//
// Pure UI: state is local (showAnswer / editing / confirmDelete +
// edit field buffers), mutations are passed in via callbacks. No
// fetches, no store reads.

import { useState } from "react"
import { Check, ChevronDown, ChevronUp, Loader2, Pencil, Trash2, X } from "lucide-react"
import { AnimatePresence, motion } from "framer-motion"

import { Badge } from "@/components/ui/badge"
import { Button, IconButton } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Textarea } from "@/components/ui/input"
import { MarkdownRenderer } from "@/components/MarkdownRenderer"

import type { Flashcard } from "./types"

interface FlashcardCardProps {
  card: Flashcard
  onUpdate: (id: string, data: { question?: string; answer?: string }) => void
  onDelete: (id: string) => void
  isUpdating: boolean
  isDeleting: boolean
  selectionMode?: boolean
  selected?: boolean
  onToggleSelect?: (id: string) => void
}

const FLIP_LINK = "h-auto self-start px-0 py-0 text-caption text-brand hover:bg-transparent hover:text-brand/80"

export function FlashcardCard({
  card,
  onUpdate,
  onDelete,
  isUpdating,
  isDeleting,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: FlashcardCardProps) {
  const [showAnswer, setShowAnswer] = useState(false)
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editQuestion, setEditQuestion] = useState(card.question)
  const [editAnswer, setEditAnswer] = useState(card.answer)

  function handleEditSave() {
    onUpdate(card.id, { question: editQuestion, answer: editAnswer })
    setEditing(false)
  }

  function handleEditCancel() {
    setEditQuestion(card.question)
    setEditAnswer(card.answer)
    setEditing(false)
  }

  return (
    <Card className={`flex flex-col gap-3 ${selected ? "ring-2 ring-focus" : ""}`}>
      {selectionMode && (
        <label className="flex cursor-pointer items-center gap-2 text-caption text-ink-2">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelect?.(card.id)}
            className="h-4 w-4 accent-action"
          />
          Select for bulk delete
        </label>
      )}
      {card.section_heading && !editing && <p className="text-caption text-ink-2">{card.section_heading}</p>}
      {/* Flip container */}
      <div className="relative mt-2 min-h-[140px] w-full" style={{ perspective: "1000px" }}>
        <AnimatePresence mode="wait">
          {!editing && !showAnswer && (
            <motion.div
              key="front"
              initial={{ rotateX: -180, opacity: 0 }}
              animate={{ rotateX: 0, opacity: 1 }}
              exit={{ rotateX: 180, opacity: 0 }}
              transition={{ duration: 0.4, ease: "easeInOut" }}
              style={{ backfaceVisibility: "hidden" }}
              className="flex w-full flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="flex-1 text-body font-medium text-ink-1">{card.question}</p>
                {!confirmDelete && (
                  <div className="-mr-2 -mt-1 flex shrink-0">
                    <IconButton
                      label="Edit"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditing(true)
                      }}
                    >
                      <Pencil />
                    </IconButton>
                    <IconButton
                      label="Delete"
                      className="hover:text-negative-fg"
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmDelete(true)
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                )}
              </div>
              <Button variant="ghost" onClick={() => setShowAnswer(true)} className={`mt-1 ${FLIP_LINK}`}>
                <ChevronDown /> Make it flip
              </Button>
            </motion.div>
          )}

          {!editing && showAnswer && (
            <motion.div
              key="back"
              initial={{ rotateX: 180, opacity: 0 }}
              animate={{ rotateX: 0, opacity: 1 }}
              exit={{ rotateX: -180, opacity: 0 }}
              transition={{ duration: 0.4, ease: "easeInOut" }}
              style={{ backfaceVisibility: "hidden" }}
              className="flex w-full flex-col gap-2 rounded-lg border border-hairline bg-sunken p-3"
            >
              <p className="text-body font-medium text-ink-2">{card.question}</p>
              <hr className="border-hairline" />
              <MarkdownRenderer className="text-body text-ink-1">{card.answer}</MarkdownRenderer>
              <Button variant="ghost" onClick={() => setShowAnswer(false)} className={`mt-2 ${FLIP_LINK}`}>
                <ChevronUp /> Hide answer
              </Button>
            </motion.div>
          )}
        </AnimatePresence>

        {editing && (
          <div className="flex flex-col gap-3">
            <Textarea
              aria-label="Question"
              value={editQuestion}
              onChange={(e) => setEditQuestion(e.target.value)}
              className="resize-none"
              rows={2}
              placeholder="Question..."
            />
            <Textarea
              aria-label="Answer"
              value={editAnswer}
              onChange={(e) => setEditAnswer(e.target.value)}
              className="resize-none"
              rows={3}
              placeholder="Answer..."
            />
          </div>
        )}
      </div>
      {editing && (
        <div className="flex gap-2">
          <Button variant="primary" onClick={handleEditSave} disabled={isUpdating}>
            {isUpdating ? <Loader2 className="animate-spin" /> : <Check />}
            Save
          </Button>
          <Button onClick={handleEditCancel}>
            <X />
            Cancel
          </Button>
        </div>
      )}

      {confirmDelete && (
        <div className="flex items-center gap-2 rounded-md border border-negative/40 bg-negative-soft p-2 text-ui text-negative-fg">
          <span className="flex-1">Delete this flashcard?</span>
          <Button
            variant="danger"
            onClick={() => {
              onDelete(card.id)
              setConfirmDelete(false)
            }}
            disabled={isDeleting}
          >
            {isDeleting && <Loader2 className="animate-spin" />}
            Delete
          </Button>
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
        </div>
      )}

      {/* Footer: FSRS state badge + Bloom type/level badges */}
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
        <Badge className="capitalize">{card.fsrs_state}</Badge>
        {card.flashcard_type && (
          <Badge variant="info" className="capitalize">
            {card.flashcard_type.replace(/_/g, " ")}
          </Badge>
        )}
        {card.bloom_level != null && <Badge variant="brand">L{card.bloom_level}</Badge>}
        {card.is_user_edited && <span className="text-caption italic text-ink-2">edited</span>}
        <span className="ml-auto text-caption text-ink-2">
          {card.reps} rep{card.reps !== 1 ? "s" : ""}
        </span>
      </div>
    </Card>
  )
}
