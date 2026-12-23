const ProductCostProfile = require("../models/ProductCostProfile");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");
const { recalculateOrdersForShop } = require("../services/orderProfitService");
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

/**
 * GET /api/profit-leakage/settings
 * Returns saved Manual Leakage Input Simulator overrides for merchant & competitor sections
 */
async function getLeakageSettings(req, res) {
  try {
    const shop = String(req.query.shop || "").trim();
    if (!shop) {
      return res.status(400).json({ success: false, message: "shop query parameter is required" });
    }

    const doc = await ProfitLeakageSettings.findOne({ shop }).lean();
    return res.json({
      success: true,
      shop,
      data: {
        merchant: doc?.merchantOverrides || {},
        competitor: doc?.competitorOverrides || {},
      },
    });
  } catch (error) {
    console.error("[ProfitLeakageController] getLeakageSettings error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load profit leakage settings",
      error: error.message,
    });
  }
}

/**
 * POST /api/profit-leakage/settings
 * Saves Manual Leakage Input Simulator overrides for a shop (merchant and/or competitor)
 */
async function saveLeakageSettings(req, res) {
  try {
    const { shop, section, overrides, merchant, competitor } = req.body || {};
    const cleanShop = String(shop || "").trim();
    if (!cleanShop) {
      return res.status(400).json({ success: false, message: "shop is required" });
    }

    const updateFields = {};
    if (section === "merchant" && overrides && typeof overrides === "object") {
      updateFields.merchantOverrides = overrides;
    } else if (section === "competitor" && overrides && typeof overrides === "object") {
      updateFields.competitorOverrides = overrides;
    } else {
      if (merchant && typeof merchant === "object") {
        updateFields.merchantOverrides = merchant;
      }
      if (competitor && typeof competitor === "object") {
        updateFields.competitorOverrides = competitor;
      }
    }

    const doc = await ProfitLeakageSettings.findOneAndUpdate(
      { shop: cleanShop },
      { $set: updateFields },
      { upsert: true, new: true }
    ).lean();

    try {
      await recalculateOrdersForShop(cleanShop);
    } catch (recalcErr) {
      console.warn("[ProfitLeakageController] recalculateOrdersForShop warning:", recalcErr.message);
    }

    return res.json({
      success: true,
      shop: cleanShop,
      data: {
        merchant: doc?.merchantOverrides || {},
        competitor: doc?.competitorOverrides || {},
      },
    });
  } catch (error) {
    console.error("[ProfitLeakageController] saveLeakageSettings error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to save profit leakage settings",
      error: error.message,
    });
  }
}

/**
 * DELETE /api/profit-leakage/settings
 * Clears saved Manual Leakage Input Simulator overrides for a section or whole shop
 */
async function clearLeakageSettings(req, res) {
  try {
    const shop = String(req.query.shop || req.body?.shop || "").trim();
    const section = String(req.query.section || req.body?.section || "").trim();
    if (!shop) {
      return res.status(400).json({ success: false, message: "shop is required" });
    }

    const updateFields = {};
    if (section === "merchant") {
      updateFields.merchantOverrides = {};
    } else if (section === "competitor") {
      updateFields.competitorOverrides = {};
    } else {
      updateFields.merchantOverrides = {};
      updateFields.competitorOverrides = {};
    }

    const doc = await ProfitLeakageSettings.findOneAndUpdate(
      { shop },
      { $set: updateFields },
      { upsert: true, new: true }
    ).lean();

    try {
      await recalculateOrdersForShop(shop);
    } catch (recalcErr) {
      console.warn("[ProfitLeakageController] recalculateOrdersForShop warning:", recalcErr.message);
    }

    return res.json({
      success: true,
      shop,
      data: {
        merchant: doc?.merchantOverrides || {},
        competitor: doc?.competitorOverrides || {},
      },
    });
  } catch (error) {
    console.error("[ProfitLeakageController] clearLeakageSettings error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to clear profit leakage settings",
      error: error.message,
    });
  }
}

module.exports = {
  getLeakageProducts,
  getLeakageSummary,
  simulatePlug,
  getLeakageSettings,
  saveLeakageSettings,
  clearLeakageSettings,
};
