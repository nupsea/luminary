import { useMemo } from "react"
import { encode } from "uqr"

import { pairingPayload, type PairingInvite } from "@/lib/pairingQr"

// Drawn from the module matrix rather than an SVG string, so nothing is set as raw HTML.
export function PairingQr({ invite }: { invite: PairingInvite }) {
  const data = useMemo(() => encode(pairingPayload(invite), { ecc: "M", border: 2 }).data, [invite])
  const size = data.length
  const cells = useMemo(
    () =>
      data.flatMap((row, y) =>
        row.map((dark, x) => (dark ? <rect key={`${x},${y}`} x={x} y={y} width={1} height={1} /> : null)),
      ),
    [data],
  )
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="h-44 w-44 rounded-sm"
      shapeRendering="crispEdges"
      role="img"
      aria-label="Pairing QR code: scan it with Luminary on your phone"
    >
      <rect width={size} height={size} fill="hsl(var(--lum-qr-light))" />
      <g fill="hsl(var(--lum-qr-dark))">{cells}</g>
    </svg>
  )
}
