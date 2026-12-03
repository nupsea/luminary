/** A labelled form control for the goal dialogs; `optional` marks the label instead of the text. */
export function GoalField({ label, optional, children }: { label: string; optional?: boolean; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-ui font-medium text-ink-1">
        {label}
        {optional && <span className="ml-1 font-normal text-ink-2">optional</span>}
      </span>
      {children}
    </label>
  )
}
