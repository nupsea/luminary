import { useCallback, useEffect, useState } from "react"

export type TextSize = "s" | "m" | "l" | "xl"
export type Page = "system" | "light" | "paper" | "dark"
export interface ReadingPrefs {
  size: TextSize
  page: Page
}

const KEY = "luminary-phone-reading"
const DEFAULT: ReadingPrefs = { size: "m", page: "system" }
const SIZES: Record<TextSize, string> = { s: "1rem", m: "1.125rem", l: "1.25rem", xl: "1.375rem" }
const PAGES: Page[] = ["system", "light", "paper", "dark"]
const DARK = "(prefers-color-scheme: dark)"

export function parsePrefs(raw: string | null): ReadingPrefs {
  try {
    const value = JSON.parse(raw ?? "{}") as Partial<ReadingPrefs>
    return {
      size: value.size && value.size in SIZES ? value.size : DEFAULT.size,
      page: value.page && PAGES.includes(value.page) ? value.page : DEFAULT.page,
    }
  } catch {
    return DEFAULT
  }
}

function applyPrefs(prefs: ReadingPrefs) {
  const root = document.documentElement
  const dark = prefs.page === "dark" || (prefs.page === "system" && window.matchMedia(DARK).matches)
  root.classList.toggle("dark", dark)
  root.classList.toggle("lum-page-paper", prefs.page === "paper")
  root.style.setProperty("--phone-text", SIZES[prefs.size])
}

/** Applies the saved choice before the first paint, and follows the phone's dark mode after. */
export function startReadingPrefs() {
  applyPrefs(parsePrefs(localStorage.getItem(KEY)))
  window.matchMedia(DARK).addEventListener("change", () => applyPrefs(parsePrefs(localStorage.getItem(KEY))))
}

/** The saved choice, and a change to part of it: merged into the latest, so two quick taps both stick. */
export function useReadingPrefs(): [ReadingPrefs, (change: Partial<ReadingPrefs>) => void] {
  const [prefs, setPrefs] = useState(() => parsePrefs(localStorage.getItem(KEY)))
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(prefs))
    applyPrefs(prefs)
  }, [prefs])
  const update = useCallback((change: Partial<ReadingPrefs>) => setPrefs((p) => ({ ...p, ...change })), [])
  return [prefs, update]
}
