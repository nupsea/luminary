import { RotateCcw, Type, X } from "lucide-react"
import { useEffect, useRef } from "react"

import { Button, IconButton } from "@/components/ui/button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { cn } from "@/lib/utils"

const PANEL_ICON = "size-6 [&_svg]:size-3.5"

import type { ReadingProfile } from "./readingProfile"
import {
  READER_PREF_LIMITS,
  type FamilyPreference,
  type ReaderPreferences,
  type TintPreference,
} from "./useReaderPreferences"

const PROFILE_LABEL: Record<ReadingProfile, string> = {
  prose: "Prose",
  article: "Article",
  paper: "Paper",
  technical: "Technical",
  dialogue: "Dialogue",
  script: "Script",
  reference: "Reference",
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="lum-eyebrow">{label}</p>
      {children}
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (v: number) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-line-strong accent-action"
      />
      <span className="w-12 shrink-0 text-right text-caption tabular-nums text-ink-2">
        {display}
      </span>
    </div>
  )
}

interface ReaderSettingsProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  profile: ReadingProfile
  /** The measure in force, so "Auto" can show what it resolved to. */
  effectiveMeasureCh: number
  prefs: ReaderPreferences
  onUpdate: <K extends keyof ReaderPreferences>(key: K, value: ReaderPreferences[K]) => void
  onReset: () => void
}

export function ReaderSettings({
  open,
  onOpenChange,
  profile,
  effectiveMeasureCh,
  prefs,
  onUpdate,
  onReset,
}: ReaderSettingsProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      onOpenChange(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onOpenChange(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, onOpenChange])

  return (
    <div className="relative">
      <IconButton
        ref={buttonRef}
        label="Reading settings"
        variant="secondary"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className={cn("size-7 bg-raised/80 backdrop-blur [&_svg]:size-3.5", open ? "text-ink-1" : "text-ink-2")}
      >
        <Type />
      </IconButton>

      {open && (
        <div
          ref={panelRef}
          className="absolute right-0 top-full z-50 mt-1 w-72 space-y-4 rounded-lg border border-hairline bg-raised p-3 shadow-overlay"
        >
          <div className="flex items-center justify-between">
            <p className="text-caption font-medium text-ink-1">
              Reading
              <span className="ml-1.5 font-normal text-ink-2">
                {PROFILE_LABEL[profile]}
              </span>
            </p>
            <div className="flex items-center">
              <IconButton label="Reset to this document's defaults" onClick={onReset} className={PANEL_ICON}>
                <RotateCcw />
              </IconButton>
              <IconButton label="Close reading settings" tooltip={false} onClick={() => onOpenChange(false)} className={PANEL_ICON}>
                <X />
              </IconButton>
            </div>
          </div>

          <Row label="Typeface">
            <SegmentedControl<FamilyPreference>
              label="Typeface"
              value={prefs.family}
              onChange={(v) => onUpdate("family", v)}
              className="flex w-full"
              options={[
                { value: "auto", label: "Auto" },
                { value: "serif", label: "Serif" },
                { value: "sans", label: "Sans" },
              ]}
            />
          </Row>

          <Row label="Text size">
            <Slider
              label="Text size"
              value={prefs.fontScale}
              {...READER_PREF_LIMITS.fontScale}
              display={`${Math.round(prefs.fontScale * 100)}%`}
              onChange={(v) => onUpdate("fontScale", v)}
            />
          </Row>

          <Row label="Line spacing">
            <Slider
              label="Line spacing"
              value={prefs.lineHeight}
              {...READER_PREF_LIMITS.lineHeight}
              display={prefs.lineHeight.toFixed(1)}
              onChange={(v) => onUpdate("lineHeight", v)}
            />
          </Row>

          <Row label="Line width">
            <Slider
              label="Line width"
              value={prefs.measureCh ?? effectiveMeasureCh}
              {...READER_PREF_LIMITS.measureCh}
              display={
                prefs.measureCh === null ? `${effectiveMeasureCh}` : `${prefs.measureCh}`
              }
              onChange={(v) => onUpdate("measureCh", v)}
            />
            <p className="text-caption text-ink-2">
              {prefs.measureCh === null ? (
                `Auto — ${effectiveMeasureCh} characters per line`
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => onUpdate("measureCh", null)}
                  className="h-auto px-0 text-caption font-normal text-ink-2 underline underline-offset-2 hover:bg-transparent hover:text-ink-1"
                >
                  Back to auto
                </Button>
              )}
            </p>
          </Row>

          <Row label="Background">
            <SegmentedControl<TintPreference>
              label="Background"
              value={prefs.tint}
              onChange={(v) => onUpdate("tint", v)}
              className="flex w-full"
              options={[
                { value: "auto", label: "Default" },
                { value: "paper", label: "Paper" },
              ]}
            />
          </Row>
        </div>
      )}
    </div>
  )
}
