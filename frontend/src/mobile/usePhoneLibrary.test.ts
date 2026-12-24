import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { RESYNC_MS, resyncWhileVisible } from "./usePhoneLibrary"

class FakePage extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible"

  show(state: DocumentVisibilityState) {
    this.visibilityState = state
    this.dispatchEvent(new Event("visibilitychange"))
  }
}

describe("resyncWhileVisible", () => {
  let page: FakePage
  const sync = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    page = new FakePage()
    sync.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it("syncs when the app comes back on screen, not when it leaves", () => {
    const stop = resyncWhileVisible(sync, page)
    page.show("hidden")
    expect(sync).not.toHaveBeenCalled()
    page.show("visible")
    expect(sync).toHaveBeenCalledTimes(1)
    stop()
  })

  it("syncs on a timer only while on screen", () => {
    const stop = resyncWhileVisible(sync, page)
    vi.advanceTimersByTime(RESYNC_MS)
    expect(sync).toHaveBeenCalledTimes(1)
    page.visibilityState = "hidden"
    vi.advanceTimersByTime(RESYNC_MS * 3)
    expect(sync).toHaveBeenCalledTimes(1)
    stop()
  })

  it("stops both when cleaned up", () => {
    resyncWhileVisible(sync, page)()
    vi.advanceTimersByTime(RESYNC_MS * 2)
    page.show("visible")
    expect(sync).not.toHaveBeenCalled()
  })
})
