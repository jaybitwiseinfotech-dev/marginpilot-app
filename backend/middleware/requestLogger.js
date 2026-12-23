const { logActivity } = require("../services/activityService");

const MUTATION_ACTIVITY_MAP = [
  {
    prefix: "/api/profit",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    module: "profit-calculator",
    moduleLabel: "AI Profit Calculator",
    route: "/app",
    skipPaths: ["/simulate"],
    describe: (req) => {
      const title = req.body?.title || req.body?.productTitle || "Product Cost Profile";
      if (req.method === "DELETE") return { action: "profile_deleted", title: `Removed cost profile: ${title}`, severity: "warning" };
      if (req.originalUrl.includes("settings")) return { action: "settings_updated", title: "Updated store profit default settings", severity: "info" };
      return { action: "profile_saved", title: `Saved cost profile for ${title}`, severity: "success" };
    },
  },
  {
    prefix: "/api/hidden-costs",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    module: "hidden-costs",
    moduleLabel: "Hidden Cost Detector",
    route: "/app/hidden-cost-detector",
    skipPaths: ["/audit"],
    describe: (req) => {
      if (req.originalUrl.includes("settings")) {
        return { action: "settings_updated", title: "Updated hidden cost & fulfillment rules", severity: "info" };
      }
      if (req.originalUrl.includes("delete") || req.method === "DELETE") {
        return { action: "override_deleted", title: "Removed SKU hidden cost override", severity: "warning" };
      }
      return { action: "override_saved", title: "Saved SKU hidden cost override", severity: "info" };
    },
  },
  {
    prefix: "/api/pricing-advisor",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    module: "pricing-advisor",
    moduleLabel: "Smart Pricing Advisor",
    route: "/app/smart-pricing-advisor",
    skipPaths: ["/simulate"],
    describe: (req) => {
      if (req.originalUrl.includes("apply-price")) {
        const title = req.body?.title || "Product";
        return {
          action: "price_applied",
          title: `Applied recommended price for ${title}`,
          severity: "success",
        };
      }
      if (req.originalUrl.includes("sku-override")) {
        return {
          action: "sku_override_saved",
          title: "Saved SKU target margin override",
          severity: "info",
        };
      }
      return {
        action: "strategy_updated",
        title: "Updated smart pricing strategy & target margins",
        severity: "success",
      };
    },
  },
  {
    prefix: "/api/competitor-intelligence",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    module: "competitor-intelligence",
    moduleLabel: "Competitor Intelligence",
    route: "/app/competitor-price-intelligence",
    describe: (req) => {
      const product = req.body?.productTitle || req.body?.title || req.body?.competitorName || "Catalog Item";
      if (req.method === "DELETE") return { action: "tracker_removed", title: `Removed competitor tracker for ${product}`, severity: "warning" };
      return { action: "competitor_tracked", title: `Updated competitor price tracking (${product})`, severity: "info" };
    },
  },
  {
    prefix: "/api/supplier-costs",
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    module: "supplier-costs",
    moduleLabel: "Supplier Cost Tracker",
    route: "/app/supplier-cost-tracker",
    describe: (req) => {
      const product = req.body?.title || req.body?.supplierName || "Supplier Cost";
      return { action: "supplier_cost_updated", title: `Updated supplier cost record: ${product}`, severity: "info" };
    },
  },
  {
    prefix: "/api/business-recommendations/states",
    methods: ["POST"],
    module: "ai-recommendations",
    moduleLabel: "AI Recommendations",
    route: "/app/ai-business-recommendations",
    describe: (req) => {
      const status = req.body?.status || "updated";
      return {
        action: "recommendation_updated",
        title: `Marked AI recommendation as ${status}`,
        severity: status === "done" ? "success" : "info",
      };
    },
  },
];

/**
 * Lightweight HTTP request logger for API endpoints + automatic activity capture for mutations.
 */
function requestLogger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    if (res.statusCode >= 400) {
      const safePath = String(req.originalUrl || "").split("?")[0];
      console.error(`[API] ${req.method} ${safePath} -> ${res.statusCode} (${durationMs}ms)`);
    }

    if (res.statusCode >= 200 && res.statusCode < 400) {
      const rule = MUTATION_ACTIVITY_MAP.find(
        (r) =>
          req.originalUrl.startsWith(r.prefix) &&
          r.methods.includes(req.method) &&
          !(r.skipPaths || []).some((sp) => req.originalUrl.includes(sp))
      );
      if (rule) {
        const shop = req.body?.shop || req.query?.shop;
        if (shop) {
          const details = rule.describe(req);
          logActivity({
            shop,
            module: rule.module,
            moduleLabel: rule.moduleLabel,
            action: details.action,
            title: details.title,
            description: `${req.method} ${req.originalUrl.split("?")[0]} completed in ${durationMs}ms`,
            severity: details.severity,
            route: rule.route,
          });
        }
      }
    }
  });
  next();
}

module.exports = requestLogger;
