// Bottom-right camera controls for the Viz page: zoom in / zoom out
// / fit to screen. Pure presentation; the page owns the Sigma camera
// methods and passes them in as callbacks.

import { Maximize2, Minus, Plus } from "lucide-react"

import { IconButton } from "@/components/ui/button"

interface CameraControlsProps {
  visible: boolean
  onZoomIn: () => void
  onZoomOut: () => void
  onReset: () => void
}

const CONTROL = "bg-raised/95 shadow-sm backdrop-blur-sm"

export function CameraControls({
  visible,
  onZoomIn,
  onZoomOut,
  onReset,
}: CameraControlsProps) {
  if (!visible) return null
  return (
    <div className="absolute bottom-4 right-4 z-10 flex flex-col gap-1 max-sm:bottom-3 max-sm:right-3">
      <IconButton label="Zoom in" variant="secondary" onClick={onZoomIn} className={CONTROL}>
        <Plus />
      </IconButton>
      <IconButton label="Zoom out" variant="secondary" onClick={onZoomOut} className={CONTROL}>
        <Minus />
      </IconButton>
      <div className="mx-1 h-px bg-hairline" />
      <IconButton label="Fit to screen" variant="secondary" onClick={onReset} className={CONTROL}>
        <Maximize2 />
      </IconButton>
    </div>
  )
}
