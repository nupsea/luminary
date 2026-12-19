/**
 * Cmd+F in Notes finds: in a note it opens find and replace (from the editor, from the title and
 * from reading view), and on the notes list it focuses the search box unless a dialog is open (#635).
 *
 *   make dev                  # app must already be serving
 *   node scripts/verify-notes-find.mjs
 *
 * Creates one note and deletes it. No model.
 */
import { chromium } from "playwright-core"

const APP = process.env.LUMINARY_URL ?? "http://localhost:5173"
const API = process.env.LUMINARY_API ?? "http://localhost:7820"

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

const title = `notes-find-check ${Date.now()}`
const resp = await fetch(`${API}/notes`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title, content: "alpha beta gamma\n\nbeta again" }),
})
const note = await resp.json()
if (!note.id) {
  console.log("FAIL: could not create a note", JSON.stringify(note).slice(0, 200))
  process.exit(1)
}

const browser = await launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message.slice(0, 160)))
const panel = page.locator(".cm-panel.cm-search")
const findInput = panel.locator("input[name=search]")
const activePlaceholder = () => page.evaluate(() => document.activeElement?.getAttribute("placeholder"))

try {
  await page.goto(`${APP}/notes/${note.id}`, { waitUntil: "domcontentloaded" })
  await page.locator(".cm-content").first().waitFor({ timeout: 15000 })

  await page.locator(".cm-content").first().click()
  await page.keyboard.press("ControlOrMeta+f")
  check("Cmd+F in the editor opens find", await panel.isVisible())
  check("the find box has focus", await findInput.evaluate((el) => el === document.activeElement))
  await page.keyboard.type("beta")
  await page.waitForTimeout(300)
  const matches = await page.locator(".cm-searchMatch").count()
  check("matches are marked in the note", matches === 2, `${matches} marked`)
  await page.keyboard.press("Escape")
  check("Esc closes find", !(await panel.isVisible()))
  check("Esc keeps the note open", page.url().endsWith(`/notes/${note.id}`), page.url())

  await page.locator(`input[value="${title}"]`).first().click()
  await page.keyboard.press("ControlOrMeta+f")
  check("Cmd+F from the title opens find", await panel.isVisible())
  await page.keyboard.press("Escape")

  await page.locator(`input[value="${title}"]`).first().click()
  await page.keyboard.press("ControlOrMeta+e")
  await page.waitForTimeout(300)
  check("reading view hides the editor", (await page.locator(".cm-content").count()) === 0)
  await page.keyboard.press("ControlOrMeta+f")
  await page.waitForTimeout(500)
  check("Cmd+F in reading view returns to the editor with find open", await panel.isVisible())

  await page.goto(`${APP}/notes`, { waitUntil: "domcontentloaded" })
  await page.locator('input[placeholder="Search notes..."]').waitFor({ timeout: 15000 })
  await page.locator("body").click({ position: { x: 5, y: 5 } })
  await page.keyboard.press("ControlOrMeta+f")
  check("Cmd+F on the notes list focuses its search", (await activePlaceholder()) === "Search notes...",
    String(await activePlaceholder()))

  await page.getByRole("button", { name: "New collection" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input").first().click()
  // The dialog's focus trap would hide a stolen focus, so read whether the list claimed the key.
  await page.evaluate(() => window.addEventListener("keydown", (e) => { window.findClaimed = e.defaultPrevented }))
  await page.keyboard.press("ControlOrMeta+f")
  const claimed = await page.evaluate(() => window.findClaimed)
  check("Cmd+F in an open dialog is left to the dialog", claimed === false, `claimed: ${claimed}`)
  await page.keyboard.press("Escape")
} finally {
  await browser.close()
  await fetch(`${API}/notes/${note.id}`, { method: "DELETE" })
}

if (failures.length) {
  console.log(`\n${failures.length} failed`)
  process.exit(1)
}
console.log("\nall passed")
