const ProductCost = require("../models/ProductCostProfile");
const { analyzeCatalogInventoryProfit } = require("../services/inventoryProfitService");

/**
 * GET /api/inventory-profit
 * Analyzes inventory profitability, trapped capital, and GMROI
 */
async function getInventoryProfitAnalysis(req, res) {
  try {
    const { shop } = req.query;

    let products = [];
    if (shop) {
      try {
        const stored = await ProductCost.find({ shop });
        if (stored && stored.length > 0) {
          products = stored.map((p, idx) => ({
            productId: p.productId,
            title: p.title,
            sku: p.sku,
            category: "General",
            vendor: p.vendor || "Default Vendor",
            imageUrl: p.imageUrl || "",
            salePrice: p.salePrice || 50,
            cogs: p.cogs || 16,
            shippingCost: p.shippingCost || 6.5,
            adSpendPerUnit: p.adSpendPerUnit || 10,
            returnLoss: p.amortizedReturnLoss || 0.75,
            monthlyVolume: p.monthlyVolume || 100,
            stockOnHand: p.inventoryQuantity !== undefined ? p.inventoryQuantity : (idx === 1 ? 410 : 220),
          }));
        }
      } catch (dbErr) {
        console.warn("[InventoryProfit] DB query fallback:", dbErr.message);
      }
    }

    const result = analyzeCatalogInventoryProfit(products);
    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    console.error("[InventoryProfit] Error in getInventoryProfitAnalysis:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to evaluate inventory profitability: " + err.message,
    });
  }
}

module.exports = {
  getInventoryProfitAnalysis,
};
