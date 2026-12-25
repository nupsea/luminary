import { describe, expect, it, vi } from "vitest"

import { BackStack } from "./back"

function harness() {
  const unregister = vi.fn(async () => {})
  let press: () => void = () => {}
  const listen = vi.fn(async (handler: () => void) => {
    press = handler
    return { unregister } as never
  })
  return { stack: new BackStack(listen), listen, unregister, press: () => press() }
}

describe("BackStack", () => {
  it("gives the press to the screen opened last, then to the one under it", async () => {
    const h = harness()
    const reader = vi.fn()
    const editor = vi.fn()
    h.stack.push(reader)
    const closeEditor = h.stack.push(editor)
    await Promise.resolve()
    h.press()
    expect(editor).toHaveBeenCalledOnce()
    closeEditor()
    h.press()
    expect(reader).toHaveBeenCalledOnce()
    expect(h.listen).toHaveBeenCalledOnce()
  })

  it("stops listening once no screen wants it, so the OS closes the app again", async () => {
    const h = harness()
    const done = h.stack.push(() => {})
    done()
    await new Promise((r) => setTimeout(r))
    expect(h.unregister).toHaveBeenCalledOnce()
  })

  it("keeps working where there is no back button to listen to", async () => {
    const stack = new BackStack(() => Promise.reject(new Error("not on this platform")))
    const done = stack.push(() => {})
    await new Promise((r) => setTimeout(r))
    expect(() => done()).not.toThrow()
  })
})
