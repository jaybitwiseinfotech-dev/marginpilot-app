const ProductCost = require("../models/ProductCostProfile");
const { compileProfitReport } = require("../services/profitReportsService");

/**
 * GET /api/profit-reports
 * Returns compiled profitability report statement
 */
async function getProfitReport(req, res) {
  try {
    const { shop, cadence = "weekly" } = req.query;

    let products = [];
    if (shop) {
      try {
        const stored = await ProductCost.find({ shop });
        if (stored && stored.length > 0) {
          products = stored.map((p) => {
            const rawComps =
              Array.isArray(p.competitors) && p.competitors.length > 0
                ? p.competitors
                : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
                  ? [p.competitor]
                  : [];
            return {
              productId: p.productId,
              title: p.title,
              sku: p.sku,
              vendor: p.vendor || "Default Vendor",
              imageUrl: p.imageUrl || "",
              salePrice: p.salePrice || 50,
              cogs: p.cogs || 16,
              shippingCost: p.shippingCost || 6.5,
              adSpendPerUnit: p.adSpendPerUnit || 10,
              returnLoss: p.amortizedReturnLoss || 0.75,
              monthlyVolume: p.monthlyVolume || 100,
              competitors: rawComps,
            };
          });
        }
      } catch (dbErr) {
        console.warn("[ProfitReports] DB query fallback:", dbErr.message);
      }
    }

    const report = compileProfitReport(products, cadence);
    return res.json({
      success: true,
      data: report,
    });
  } catch (err) {
    console.error("[ProfitReports] Error compiling profit report:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to compile profit report: " + err.message,
    });
  }
}

module.exports = {
  getProfitReport,
};
