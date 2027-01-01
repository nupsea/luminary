import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/apiClient"

import { onRefusal, RESYNC_MS, resyncWhileVisible } from "./usePhoneLibrary"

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
    const net = new EventTarget()
    resyncWhileVisible(sync, page, RESYNC_MS, net)()
    vi.advanceTimersByTime(RESYNC_MS * 2)
    page.show("visible")
    net.dispatchEvent(new Event("online"))
    expect(sync).not.toHaveBeenCalled()
  })

  it("syncs the moment the phone's network returns, if on screen", () => {
    const net = new EventTarget()
    const stop = resyncWhileVisible(sync, page, RESYNC_MS, net)
    net.dispatchEvent(new Event("online"))
    expect(sync).toHaveBeenCalledTimes(1)
    page.visibilityState = "hidden"
    net.dispatchEvent(new Event("online"))
    expect(sync).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe("onRefusal", () => {
  const refusal = (code?: string) => new ApiError(401, "Unauthorized", JSON.stringify({ detail: "no", code }))

  it("deletes the saved copy only for a revoke, or a 401 from a server before codes", () => {
    expect(onRefusal(refusal("device_revoked"))).toBe("delete")
    expect(onRefusal(refusal())).toBe("delete")
  })

  it("keeps it when the server does not know this phone, and for every other failure", () => {
    expect(onRefusal(refusal("device_unknown"))).toBe("keep")
    expect(onRefusal(new ApiError(500, "Server Error", "{}"))).toBeNull()
    expect(onRefusal(new ApiError(403, "Forbidden", JSON.stringify({ code: "device_revoked" })))).toBeNull()
    expect(onRefusal(new TypeError("Failed to fetch"))).toBeNull()
  })
})
