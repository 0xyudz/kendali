/**
 * Next.js calls `register()` once per server process, before the first request
 * is handled. Enabling SQLite WAL here means readers never block the writer
 * from the very first query instead of waiting for the first health check.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureSqliteJournalMode } = await import("./server/db");
  await ensureSqliteJournalMode();
}
