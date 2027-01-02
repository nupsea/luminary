import { type QueryClient } from "@tanstack/react-query"

/** After an import: the lists, and everything held about the document. A re-import replaces its
 * sections, and a reader left with the old ones shows an empty page until it is reloaded. */
export function refreshDocument(queryClient: QueryClient, documentId: string): void {
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === "documents" || queryKey[0] === "documents-recent" || queryKey.includes(documentId),
  })
}
