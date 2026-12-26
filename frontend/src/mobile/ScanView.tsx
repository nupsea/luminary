import { useEffect } from "react"

import { Button } from "@/components/ui/button"

import { useBack } from "./back"

/** The page over the camera while it scans: a frame to aim with, and the way back. */
export function ScanView({ onCancel }: { onCancel: () => void }) {
  useBack(onCancel)
  useEffect(() => {
    document.documentElement.classList.add("lum-scanning")
    return () => document.documentElement.classList.remove("lum-scanning")
  }, [])

  return (
    <div className="lum-scan lum-safe-area fixed inset-0 z-50 flex flex-col items-center justify-between px-6">
      <p className="lum-scan-hint relative z-10 text-center text-ui">Point the camera at the code on your computer.</p>
      <div className="lum-scan-window aspect-square w-64 max-w-full rounded-lg" aria-hidden />
      <Button size="md" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}
