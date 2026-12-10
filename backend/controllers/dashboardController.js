const { buildDashboardSummary } = require("../services/dashboardService");
const { logActivity, getRecentActivities } = require("../services/activityService");

async function getDashboard(req, res, next) {
  try {
    const shop = req.query.shop || "";
    const activityLimit = Number(req.query.limit || 30);
    const activityModule = req.query.module || "all";
    const days = Number(req.query.days || 0);

    const data = await buildDashboardSummary({
      shop,
      products: [],
      activityLimit,
      activityModule,
      days,
    });

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function computeDashboard(req, res, next) {
  try {
    const { shop = "", products = [], limit = 30, module = "all", days = 0 } = req.body || {};

    const data = await buildDashboardSummary({
      shop,
      products,
      activityLimit: Number(limit) || 30,
      activityModule: module,
      days: Number(days) || 0,
    });

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getActivityFeed(req, res, next) {
  try {
    const shop = req.query.shop || "";
    const limit = Number(req.query.limit || 25);
    const module = req.query.module || "all";

    const activities = await getRecentActivities(shop, { limit, module });
    res.json({ success: true, activities });
  } catch (err) {
    next(err);
  }
}

async function createActivityEvent(req, res, next) {
  try {
    const { shop, module, moduleLabel, action, title, description, severity, route, metadata } = req.body || {};
    if (!shop || !title) {
      return res.status(400).json({ success: false, error: "shop and title are required" });
    }

    const doc = await logActivity({
      shop,
      module,
      moduleLabel,
      action,
      title,
      description,
      severity,
      route,
      metadata,
    });

    res.status(201).json({ success: true, activity: doc });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDashboard,
  computeDashboard,
  getActivityFeed,
  createActivityEvent,
};
