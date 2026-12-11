const ProductCostProfile = require("../models/ProductCostProfile");
const {
  analyzeProductLeakage,
  calculateCatalogSummary,
  simulatePlugMargin,
} = require("../services/profitLeakageService");

/**
 * GET /api/profit-leakage/products
 * Returns all audited catalog products with unit & monthly leakage metrics
 */
async function getLeakageProducts(req, res) {
  try {
    const shop = req.query.shop || "default-shop.myshopify.com";

    const dbProfiles = await ProductCostProfile.find({ shop }).lean();
    const filtered = (dbProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    const analyzed = filtered.map((prod, idx) => analyzeProductLeakage(prod, idx));

    return res.json({
      success: true,
      shop,
      count: analyzed.length,
      data: analyzed,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] getLeakageProducts error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to audit profit leakage",
      error: error.message,
    });
  }
}

/**
 * GET /api/profit-leakage/summary
 * Returns store-wide KPI aggregates and distribution of profit leakage
 */
async function getLeakageSummary(req, res) {
  try {
    const shop = req.query.shop || "default-shop.myshopify.com";

    const dbProfiles = await ProductCostProfile.find({ shop }).lean();
    const filtered = (dbProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    const analyzed = filtered.map((prod, idx) => analyzeProductLeakage(prod, idx));
    const summary = calculateCatalogSummary(analyzed);

    return res.json({
      success: true,
      shop,
      summary,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] getLeakageSummary error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to generate leakage summary",
      error: error.message,
    });
  }
}

/**
 * POST /api/profit-leakage/simulate-plug
 * Simulates recovering lost margins by adjusting discount caps or return rates
 */
async function simulatePlug(req, res) {
  try {
    const simulationResult = simulatePlugMargin(req.body || {});
    return res.json({
      success: true,
      data: simulationResult,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] simulatePlug error:", error);
    return res.status(500).json({
      success: false,
      message: "Simulation failed",
      error: error.message,
    });
  }
}

module.exports = {
  getLeakageProducts,
  getLeakageSummary,
  simulatePlug,
};
