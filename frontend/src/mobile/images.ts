/**
 * Images a document's text names, and the server path each is fetched from (#454). The phone
 * downloads them with its token and shows them from IndexedDB, so they read offline.
 */

const MARKDOWN_IMAGE = /(!\[[^\]]*\]\(\s*<?)([^)\s>]+)/g
const HTML_IMAGE = /(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)/gi
const HAS_SCHEME = /^([a-z][a-z\d+.-]*:|\/\/)/i
const LOCAL_IMAGE = "__LUMINARY_IMG__/"

/** Every image source in *markdown*, passed through *swap*; an undefined result keeps it. */
function mapImageSources(markdown: string, swap: (src: string) => string | undefined): string {
  const replace = (_m: string, lead: string, src: string) => lead + (swap(src) ?? src)
  return markdown.replace(MARKDOWN_IMAGE, replace).replace(HTML_IMAGE, replace)
}

/**
 * The API path an image source resolves to, as MarkdownRenderer resolves it, or null for one
 * the server does not hold (another site, data:, blob:).
 */
export function imageServerPath(src: string, documentId: string): string | null {
  if (src.startsWith(LOCAL_IMAGE)) return `/images/local/${src.slice(LOCAL_IMAGE.length)}`
  if (HAS_SCHEME.test(src)) return null
  return `/documents/${documentId}/asset/${src.replace(/^\.?\//, "")}`
}

/** The server paths of every image in *texts*, once each. */
export function imagePathsIn(texts: string[], documentId: string): Set<string> {
  const paths = new Set<string>()
  for (const text of texts) {
    mapImageSources(text, (src) => {
      const path = imageServerPath(src, documentId)
      if (path) paths.add(path)
      return undefined
    })
  }
  return paths
}

// An <img> cannot carry the phone's token, so one naming the server only earns a 401. The
// renderer blanks this scheme: the image shows its alt text until the phone has saved it.
const NOT_SAVED = "about:blank"

/** *markdown* with each server image pointed at the phone's copy, or at nothing until it has one. */
export function withLocalImages(markdown: string, documentId: string, urls: Map<string, string>): string {
  return mapImageSources(markdown, (src) => {
    const path = imageServerPath(src, documentId)
    return path ? (urls.get(path) ?? NOT_SAVED) : undefined
  })
}
