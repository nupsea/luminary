import { QueryClient } from "@tanstack/react-query"
import { expect, it } from "vitest"

import { refreshDocument } from "./refreshDocument"

it("marks the lists and the document's own text stale, and leaves other documents alone", () => {
  const client = new QueryClient()
  const keys = [["documents", { page: 1 }], ["documents-recent"], ["section-content", "a", 0, 20], ["section-meta", "a"], ["section-content", "b", 0, 20]]
  for (const key of keys) client.setQueryData(key, "old")

  refreshDocument(client, "a")

  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true, true, false])
})
