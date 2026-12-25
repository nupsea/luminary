import { describe, expect, it } from "vitest"

import { linkAction } from "./links"

const IOS = "tauri://localhost/mobile.html"
const ANDROID = "http://tauri.localhost/mobile.html"

describe("linkAction", () => {
  it("opens web and mail links in the browser", () => {
    expect(linkAction("https://example.com/a", IOS)).toBe("open")
    expect(linkAction("http://example.com", ANDROID)).toBe("open")
    expect(linkAction("mailto:a@example.com", IOS)).toBe("open")
  })

  it("keeps an anchor in the page, such as a footnote", () => {
    expect(linkAction("#fn-1", IOS)).toBe("stay")
    expect(linkAction("#fn-1", ANDROID)).toBe("stay")
  })

  it("follows nothing that would replace the app", () => {
    expect(linkAction("/notes/abc", ANDROID)).toBe("none")
    expect(linkAction("other.html", IOS)).toBe("none")
    expect(linkAction("javascript:alert(1)", IOS)).toBe("none")
    expect(linkAction("intent://scan#Intent;end", ANDROID)).toBe("none")
    expect(linkAction("file:///etc/hosts", IOS)).toBe("none")
  })
})
