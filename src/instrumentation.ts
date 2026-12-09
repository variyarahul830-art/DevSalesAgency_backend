/** Runs once on server start, then daily, so salesperson GPS history never grows past the retention window. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { cleanupOldLocations } = await import("./lib/retention");
  const run = () => cleanupOldLocations().catch((err) => console.error("Location history cleanup failed", err));

  run();
  setInterval(run, 24 * 60 * 60 * 1000);
}
