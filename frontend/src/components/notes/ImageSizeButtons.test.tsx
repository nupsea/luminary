import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ImageSizeButtons } from "./ImageSizeButtons"

const pressed = (alt: string) =>
  [...renderToStaticMarkup(<ImageSizeButtons alt={alt} onSetSize={() => {}} />).matchAll(/<button[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => tag.includes('aria-pressed="true"'))
    .map((tag) => tag.match(/aria-label="Image size: (\w+)"/)?.[1])

describe("ImageSizeButtons", () => {
  it("marks the size the image is drawn at, medium when it names none", () => {
    expect(pressed("Pic|small")).toEqual(["small"])
    expect(pressed("Pic|large")).toEqual(["large"])
    expect(pressed("Pic")).toEqual(["medium"])
  })
})
