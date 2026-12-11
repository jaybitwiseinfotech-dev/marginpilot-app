const ProductCostProfile = require("../models/ProductCostProfile");
const { analyzeCatalogDiscount, analyzeProductDiscount } = require("../services/discountImpactService");

/**
 * GET /api/discount-impact
 * Evaluates catalog discount impact with query params (?shop=&discountPercent=&discountDollar=)
 */
async function getDiscountAnalysis(req, res) {
  try {
    const shop = req.query.shop || "demo.myshopify.com";
    const discountPercent = req.query.discountPercent !== undefined ? parseFloat(req.query.discountPercent) : 15.0;
    const discountDollar = req.query.discountDollar !== undefined ? parseFloat(req.query.discountDollar) : 0;

    let catalog = [];
    try {
      const dbProducts = await ProductCostProfile.find({ shop });
      const valid = (dbProducts || []).filter(
        (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
      );
      if (valid.length > 0) {
        catalog = valid;
      }
    } catch {
      catalog = [];
    }

    const result = analyzeCatalogDiscount(catalog, { discountPercent, discountDollar });

    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

/**
 * POST /api/discount-impact/simulate
 * Simulates custom discount options on a provided product profile
 */
async function simulateSingleProductDiscount(req, res) {
  try {
    const { product, discountPercent, discountDollar } = req.body;
    if (!product) {
      return res.status(400).json({ success: false, error: "Product payload required" });
    }

    const analyzed = analyzeProductDiscount(product, { discountPercent, discountDollar });
    res.json({
      success: true,
      data: analyzed,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

module.exports = {
  getDiscountAnalysis,
  simulateSingleProductDiscount,
};
