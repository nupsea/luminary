import { ApiError, detailFromError } from "@/lib/apiClient"

/**
 * What to tell the reader when a list failed to load. A server that answered gave its
 * reason, so that reason is shown: "check that the backend is running" was shown for a
 * refusal by a running backend, such as an origin that is not paired. Only a request
 * nothing answered reads as unreachable.
 */
export function loadFailureText(err: unknown, what: string): string {
  if (err instanceof ApiError) return detailFromError(err, `Could not load ${what}.`).message
  return `Could not reach Luminary to load ${what}. If it is still starting, retry in a moment.`
}
