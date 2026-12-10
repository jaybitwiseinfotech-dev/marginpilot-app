const AppActivity = require("../models/AppActivity");

/**
 * Safely persist an app activity event without throwing into caller flows.
 */
async function logActivity({
  shop,
  module = "dashboard",
  moduleLabel = "MarginPilot AI",
  action = "activity",
  title,
  description = "",
  severity = "info",
  route = "/app/dashboard",
  metadata = {},
}) {
  if (!shop || !title) return null;

  try {
    const doc = await AppActivity.create({
      shop: String(shop).trim(),
      module,
      moduleLabel,
      action,
      title,
      description,
      severity,
      route,
      metadata,
    });
    return doc;
  } catch (err) {
    console.warn("[AppActivity] Failed to log activity:", err.message);
    return null;
  }
}

/**
 * Fetch recent persisted app activities for a shop.
 */
async function getRecentActivities(shop, { limit = 25, module = "all", days = 0 } = {}) {
  if (!shop) return [];

  const query = { shop: String(shop).trim() };
  if (module && module !== "all") {
    query.module = module;
  }
  if (Number(days) > 0) {
    const since = new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000);
    query.createdAt = { $gte: since };
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
  return AppActivity.find(query).sort({ createdAt: -1 }).limit(safeLimit).lean();
}

module.exports = {
  logActivity,
  getRecentActivities,
};
