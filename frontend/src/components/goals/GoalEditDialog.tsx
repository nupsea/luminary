// Edits title, description and target. A goal's type and links are fixed at creation.

import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input, Select, Textarea } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { type Goal, type TargetUnit, type UpdateGoalArgs, updateGoal } from "@/lib/goalsApi"
import { GoalField as Field } from "./GoalField"
import { TARGET_UNITS, parseTarget } from "./goalTypeMeta"

interface Props {
  goal: Goal | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function GoalEditDialog({ goal, open, onOpenChange }: Props) {
  const qc = useQueryClient()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [targetValue, setTargetValue] = useState<string>("")
  const [targetUnit, setTargetUnit] = useState<TargetUnit>("minutes")
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open && goal) {
      setTitle(goal.title)
      setDescription(goal.description ?? "")
      setTargetValue(goal.target_value !== null ? String(goal.target_value) : "")
      setTargetUnit((goal.target_unit ?? "minutes") as TargetUnit)
      setError(null)
    }
  }, [open, goal])

  const mutation = useMutation({
    mutationFn: (args: UpdateGoalArgs) => {
      if (!goal) throw new Error("No goal to update")
      return updateGoal(goal.id, args)
    },
    onSuccess: (updated) => {
      void qc.invalidateQueries({ queryKey: ["goals"] })
      void qc.invalidateQueries({ queryKey: ["goal", updated.id] })
      onOpenChange(false)
    },
    onError: (err: Error) => setError(err.message || "Could not update goal"),
  })

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError("Title is required")
      return
    }
    const target = parseTarget(targetValue)
    if ("error" in target) {
      setError(target.error)
      return
    }
    mutation.mutate({
      title: cleanTitle,
      description: description.trim() || null,
      target_value: target.value,
      target_unit: target.value !== null ? targetUnit : null,
    })
  }

  if (!goal) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit goal</DialogTitle>
          <DialogDescription>The type and links are fixed once a goal is created.</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Description" optional>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Target" optional>
              <Input type="number" min={1} value={targetValue} onChange={(e) => setTargetValue(e.target.value)} />
            </Field>
            <Field label="Unit">
              <Select value={targetUnit} onChange={(e) => setTargetUnit(e.target.value as TargetUnit)}>
                {TARGET_UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </Select>
            </Field>
          </div>

          {error && <Notice tone="negative">{error}</Notice>}

          <DialogFooter className="gap-2">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
