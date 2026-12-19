/**
 * Offers the reader makes once per chapter in a reading session ("Later" means not now, not never).
 * Kept in sessionStorage: without it an offer can repeat this session, and nothing worse.
 */

function read(key: string): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[])
  } catch {
    return new Set()
  }
}

export function wasAsked(key: string, id: string): boolean {
  return read(key).has(id)
}

export function markAsked(key: string, id: string): void {
  const asked = read(key)
  asked.add(id)
  try {
    sessionStorage.setItem(key, JSON.stringify([...asked]))
  } catch {
    // Storage full or blocked: the offer may come back this session.
  }
}
