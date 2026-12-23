import { BACKEND_URL, backendFetch } from "../env.server";

/**
 * Logs a manual page sync event to the MarginPilot backend activity feed.
 * Never throws so the UI sync flow completes even if the activity endpoint is unavailable.
 */
export async function handlePageSyncAction({
  shop,
  module,
  moduleLabel,
  title,
  description,
  route,
}) {
  try {
    await backendFetch(`${BACKEND_URL}/api/dashboard/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shop,
        module,
        moduleLabel,
        action: "manual_sync",
        title,
        description,
        severity: "success",
        route,
      }),
    });
  } catch (err) {
    console.warn(`[${moduleLabel}] Sync activity log skipped:`, err?.message || err);
  }

  return {
    ok: true,
    success: true,
    intent: "log_sync",
    syncedAt: new Date().toISOString(),
  };
}
