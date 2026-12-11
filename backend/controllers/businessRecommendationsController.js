const ProductCost = require("../models/ProductCostProfile");
const CompetitorTracker = require("../models/CompetitorTracker");
const BusinessRecommendationState = require("../models/BusinessRecommendationState");
const { generateBusinessRecommendations } = require("../services/businessRecommendationsService");

/**
 * GET /api/business-recommendations
 * Generates prioritized executive business recommendations
 */
async function getBusinessRecommendations(req, res) {
  try {
    const { shop } = req.query;

    let products = [];
    if (shop) {
      try {
        const [stored, competitors] = await Promise.all([
          ProductCost.find({ shop }).lean(),
          CompetitorTracker.find({ shop }).lean().catch(() => []),
        ]);

        const compByProduct = new Map();
        (competitors || []).forEach((c) => {
          if (c.competitors && c.competitors.length > 0) {
            const prices = c.competitors.map((item) => Number(item.price || 0)).filter((v) => v > 0);
            if (prices.length > 0) {
              const avgComp = prices.reduce((a, b) => a + b, 0) / prices.length;
              compByProduct.set(c.productId, {
                salePrice: Number(avgComp.toFixed(2)),
                name: c.competitors[0]?.name || "Market Rival",
                outOfStockCount: c.competitors.filter((item) => item.inStock === false).length,
              });
            }
          }
        });

        if (stored && stored.length > 0) {
          products = stored.map((p, idx) => {
            const compInfo = compByProduct.get(p.productId);
            const rawComps =
              Array.isArray(p.competitors) && p.competitors.length > 0
                ? p.competitors
                : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
                  ? [p.competitor]
                  : compInfo
                    ? [{ storeName: compInfo.name, salePrice: compInfo.salePrice, outOfStockCount: compInfo.outOfStockCount }]
                    : [];

            const firstComp = rawComps[0] || {};
            return {
              productId: p.productId,
              title: p.title,
              sku: p.sku,
              category: "General",
              vendor: p.vendor || "Default Vendor",
              imageUrl: p.imageUrl || "",
              salePrice: p.salePrice || 50,
              previousCost: p.previousCost || (p.cogs ? p.cogs * 0.88 : 14),
              cogs: p.cogs || 16,
              shippingCost: p.shippingCost || 6.5,
              adSpendPerUnit: p.adSpendPerUnit || 10,
              returnLoss: p.amortizedReturnLoss || 0.75,
              monthlyVolume: p.monthlyVolume || 100,
              stockOnHand: p.inventoryQuantity !== undefined ? p.inventoryQuantity : idx === 1 ? 410 : 200,
              trendVelocity: p.trendVelocity || (idx % 2 === 0 ? 1.08 : 0.94),
              competitors: rawComps,
              competitor: {
                salePrice: Number(firstComp.salePrice || compInfo?.salePrice || (p.salePrice || 50) * 1.08),
                name: firstComp.storeName || compInfo?.name || "Market Rival",
                storeName: firstComp.storeName || compInfo?.name || "Market Rival",
                outOfStockCount: compInfo?.outOfStockCount || 0,
              },
            };
          });
        }
      } catch (dbErr) {
        console.warn("[Recommendations] DB query fallback:", dbErr.message);
      }
    }

    const result = generateBusinessRecommendations(products);
    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    console.error("[Recommendations] Error generating recommendations:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to generate business recommendations: " + err.message,
    });
  }
}

/**
 * GET /api/business-recommendations/states
 * Returns persisted recommendation action states ({ [recommendationId]: "done" | "dismissed" }) for a shop
 */
async function getRecommendationStates(req, res) {
  try {
    const shop = req.query.shop || "demo.myshopify.com";
    const rows = await BusinessRecommendationState.find({ shop }).lean();
    const stateMap = {};
    rows.forEach((row) => {
      if (row.recommendationId && (row.status === "done" || row.status === "dismissed")) {
        stateMap[row.recommendationId] = row.status;
      }
    });
    return res.json({
      success: true,
      data: stateMap,
    });
  } catch (err) {
    console.error("[Recommendations] Error loading recommendation states:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to load recommendation states: " + err.message,
    });
  }
}

/**
 * POST /api/business-recommendations/states
 * Persists or clears a recommendation's status ("done" | "dismissed" | null) for a shop
 */
async function updateRecommendationState(req, res) {
  try {
    const { shop = "demo.myshopify.com", recommendationId, status } = req.body || {};
    if (!recommendationId || typeof recommendationId !== "string") {
      return res.status(400).json({
        success: false,
        error: "recommendationId is required",
      });
    }

    if (status === "done" || status === "dismissed") {
      await BusinessRecommendationState.findOneAndUpdate(
        { shop, recommendationId },
        { shop, recommendationId, status },
        { upsert: true, new: true }
      );
      return res.json({
        success: true,
        data: { recommendationId, status },
      });
    }

    await BusinessRecommendationState.deleteOne({ shop, recommendationId });
    return res.json({
      success: true,
      data: { recommendationId, status: null },
    });
  } catch (err) {
    console.error("[Recommendations] Error updating recommendation state:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to update recommendation state: " + err.message,
    });
  }
}

module.exports = {
  getBusinessRecommendations,
  getRecommendationStates,
  updateRecommendationState,
};
