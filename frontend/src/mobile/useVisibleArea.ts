import { useEffect, useState } from "react"

export interface VisibleArea {
  top: number
  height: number
}

function read(): VisibleArea {
  const vv = window.visualViewport
  return vv ? { top: vv.offsetTop, height: vv.height } : { top: 0, height: window.innerHeight }
}

/**
 * The part of the screen the keyboard leaves visible. iOS lays the keyboard over the page
 * instead of shrinking it, so a bar fixed to the bottom of the page would sit under it.
 */
export function useVisibleArea(): VisibleArea {
  const [area, setArea] = useState(read)
  useEffect(() => {
    const vv = window.visualViewport
    const update = () => setArea(read())
    vv?.addEventListener("resize", update)
    vv?.addEventListener("scroll", update)
    window.addEventListener("resize", update)
    return () => {
      vv?.removeEventListener("resize", update)
      vv?.removeEventListener("scroll", update)
      window.removeEventListener("resize", update)
    }
  }, [])
  return area
}
