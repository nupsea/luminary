/**
 * The Brief, in a real browser.
 *
 * What no unit test can see: that the Key Points face renders the stored Brief,
 * and that a claim's "Show passage" lands the reading pane on the passage that
 * claim names -- marked, in view, and not some other passage. The last half is
 * why the mark's own text is compared with the claim's excerpt: a mark that
 * appears anywhere would pass a check that only asked whether one exists.
 *
 *   make backend && (cd frontend && npm run dev)   # app must already be serving
 *   make verify-brief
 *
 * Read-only: it needs a document that already has a Brief and never writes one.
 * Exits non-zero if any check fails.
 */
import { chromium } from "playwright-core"

const APP = process.env.LUMINARY_URL ?? "http://localhost:5173"
const API = process.env.LUMINARY_API ?? "http://localhost:7820"
const SHOT = process.env.BRIEF_SCREENSHOT ?? ""

async function launch() {
  for (const channel of [undefined, "chrome", "msedge", "chromium"]) {
    try { return await chromium.launch(channel ? { channel } : {}) } catch { /* try next */ }
  }
  throw new Error("No Chromium-family browser. Install one with `npx playwright install chromium`.")
}

const failures = []
function check(name, ok, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` -- ${detail}` : ""}`)
  if (!ok) failures.push(name)
}

const normal = (text) =>
  (text ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).join(" ")

/**
 * The mark is this claim's passage when its text is part of the claim's excerpt
 * and it sits in the claim's section. Containment, not a run length: a chunk
 * stores Markdown, so `**Data engineering.** Have your agent...` renders its lead
 * as its own element and the marker can only take "Data engineering." -- the
 * right passage, two words long. The wrong-passage case this must refuse is a
 * mark whose text the excerpt does not contain ("is an internal interface").
 */
function isOwnPassage(seen, claim) {
  if (!seen || !normal(seen.text)) return false
  const inExcerpt = normal(claim.excerpt).includes(normal(seen.text))
  const inSection = !claim.section_id || seen.sectionId === claim.section_id
  return inExcerpt && inSection
}

async function findDocumentWithBrief() {
  if (process.env.BRIEF_DOC_ID) return process.env.BRIEF_DOC_ID
  const res = await fetch(`${API}/documents?page=1&page_size=100`)
  const items = (await res.json()).items ?? []
  const prose = items.filter((d) => ["md", "html", "txt"].includes(d.format))
  for (const doc of prose) {
    const brief = await (await fetch(`${API}/summarize/${doc.id}/brief`)).json()
    if ((brief.brief?.claims?.length ?? 0) >= 2) return doc.id
  }
  return null
}

const docId = await findDocumentWithBrief()
if (!docId) {
  console.log("FAIL: no prose document has a Brief with two or more claims")
  process.exit(1)
}
const { brief } = await (await fetch(`${API}/summarize/${docId}/brief`)).json()
console.log(`document ${docId}: ${brief.claims.length} claims`)

const browser = await launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const pageErrors = []
page.on("pageerror", (err) => pageErrors.push(err.message.slice(0, 200)))

await page.goto(`${APP}/library?doc=${docId}`, { waitUntil: "domcontentloaded" })
await page.waitForTimeout(3000)
await page.getByRole("button", { name: "Insights", exact: true }).first().click()
await page.getByRole("button", { name: "Key Points", exact: true }).first().click()

const section = page.locator("section").filter({ hasText: "What this document says" })
await section.first().waitFor({ timeout: 10000 }).catch(() => {})
check("Key Points shows the Brief", (await section.count()) === 1)
if (brief.thesis) {
  check("the thesis is on screen", await section.getByText(brief.thesis, { exact: true }).isVisible())
}
check(
  "every stored claim is listed",
  (await section.locator("li").count()) === brief.claims.length,
  `${await section.locator("li").count()} listed, ${brief.claims.length} stored`,
)
check(
  "the provenance line claims only what is true by construction",
  await section.getByText("taken word for word from the passage its claim names").isVisible(),
)

async function reveal(index) {
  const claim = brief.claims[index]
  await section.locator("li").nth(index).getByRole("button", { name: /Show passage/ }).click()
  let seen = null
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(300)
    seen = await page.evaluate(() => {
      const mark = document.querySelector(".luminary-citation-mark, [data-citation-highlight]")
      if (!mark) return null
      const rect = mark.getBoundingClientRect()
      const onScreen = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0)
      return {
        text: mark.textContent ?? "",
        inView: onScreen >= Math.min(rect.height, 40),
        sectionId: mark.closest("[data-section-id]")?.getAttribute("data-section-id") ?? null,
      }
    })
    if (seen?.inView && isOwnPassage(seen, claim)) break
  }
  const where = index === 0 ? "the first claim" : "the last claim"
  check(`${where}: a passage is marked`, Boolean(seen))
  check(`${where}: the mark is in view`, Boolean(seen?.inView))
  check(
    `${where}: the mark is that claim's own passage`,
    isOwnPassage(seen, claim),
    seen ? `marked "${seen.text.slice(0, 70)}"` : "",
  )
  // Reported, not failed: a short mark on the right passage is the shared marker
  // stopping at inline formatting, which this check does not own.
  const covered = seen ? normal(seen.text).split(" ").length : 0
  const quoted = normal(claim.excerpt).split(" ").length
  if (seen && isOwnPassage(seen, claim) && covered * 2 < quoted) {
    console.log(`  note ${where}: the mark covers ${covered} of the excerpt's ${quoted} words`)
  }
}

await reveal(0)
await reveal(brief.claims.length - 1)

check("nothing opened over the document", (await page.locator('[role="dialog"]').count()) === 0)
check("the reader is still on the document", page.url().includes(`doc=${docId}`))
check("the page raised no errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "))

if (SHOT) await page.screenshot({ path: SHOT })
await browser.close()
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed")
process.exit(failures.length ? 1 : 0)
