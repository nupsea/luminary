/**
 * What a tapped link does on the phone: an anchor in the page stays, a web or mail link goes to
 * the phone's browser, and anything else (another page of the app, an unknown scheme) does
 * nothing, since following it would replace the app.
 */
export function linkAction(href: string, here: string): "stay" | "open" | "none" {
  let url: URL
  try {
    url = new URL(href, here)
  } catch {
    return "none"
  }
  const page = new URL(here)
  // Not origin: tauri:// and mailto: both have the opaque origin "null".
  if (url.protocol === page.protocol && url.host === page.host) {
    return url.pathname === page.pathname && url.hash ? "stay" : "none"
  }
  return ["http:", "https:", "mailto:"].includes(url.protocol) ? "open" : "none"
}

/** Sends every link tap through linkAction; a handler that already took the tap wins. */
export function handleLinks(open: (url: string) => void) {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented) return
    const link = (event.target as Element | null)?.closest?.("a[href]")
    if (!link) return
    const href = link.getAttribute("href") ?? ""
    const action = linkAction(href, location.href)
    if (action === "stay") return
    event.preventDefault()
    if (action === "open") open(new URL(href, location.href).href)
  })
}
