/** Resolves after `ms` milliseconds. Shared by the client action flow and the server reconciler. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
