import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "../index.css"

import { handleLinks } from "./links"
import { MobileApp } from "./MobileApp"
import { openLink } from "./native"
import { startReadingPrefs } from "./readingPrefs"

startReadingPrefs()
handleLinks((url) => void openLink(url).catch(() => {}))

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MobileApp />
  </StrictMode>,
)
