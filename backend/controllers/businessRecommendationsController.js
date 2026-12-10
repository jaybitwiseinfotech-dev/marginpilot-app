const ProductCost = require("../models/ProductCostProfile");
const CompetitorTracker = require("../models/CompetitorTracker");
const BusinessRecommendationState = require("../models/BusinessRecommendationState");
const { generateBusinessRecommendations } = require("../services/businessRecommendationsService");

// Default demo product catalog with full 5-pillar signals (Profit, Cost, Pricing, Competitor, Forecasting)
const DEMO_RECOMMENDATION_PRODUCTS = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    category: "Electronics",
    vendor: "Shenzhen PowerTech Co.",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    previousCost: 18.5,
    cogs: 22.0, // +$3.50 supplier hike
    shippingCost: 6.5,
    adSpendPerUnit: 18.0,
    returnLoss: 0.75,
    monthlyVolume: 260,
    stockOnHand: 340,
    trendVelocity: 1.12, // +12% demand forecast
    competitor: {
      salePrice: 74.99, // $5.00 competitor headroom
    },
  },
  {
    productId: "demo-2",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    category: "Accessories",
    vendor: "Dongguan Opto Electronics",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    previousCost: 22.0,
    cogs: 28.0, // +$6.00 supplier hike, pushes unit profit negative
    shippingCost: 8.5,
    adSpendPerUnit: 16.0,
    returnLoss: 2.1,
    monthlyVolume: 80,
    stockOnHand: 410, // 153 days of supply
    trendVelocity: 0.84, // -16% declining forecast
    competitor: {
      salePrice: 54.99, // No headroom to raise price
    },
  },
  {
    productId: "demo-3",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    category: "Office",
    vendor: "Hangzhou Craftsmen Ltd.",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    previousCost: 11.0,
    cogs: 12.0,
    shippingCost: 6.2,
    adSpendPerUnit: 8.0,
    returnLoss: 0.3,
    monthlyVolume: 120,
    stockOnHand: 220,
    trendVelocity: 1.06, // +6% steady growth
    competitor: {
      salePrice: 39.99, // $5.00 competitor headroom
    },
  },
  {
    productId: "demo-5",
    title: "Mechanical Ergonomic Split Keyboard",
    sku: "KEY-MECH-01",
    category: "Electronics",
    vendor: "KeyPro Technology Co.",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    previousCost: 38.0,
    cogs: 42.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.5,
    returnLoss: 0.45,
    monthlyVolume: 140,
    stockOnHand: 110, // ~24 days of stock left with +14% demand growth
    trendVelocity: 1.14,
    competitor: {
      salePrice: 139.99, // $10.00 headroom
    },
  },
];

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

    if (!products.length) {
      products = DEMO_RECOMMENDATION_PRODUCTS;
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
  DEMO_RECOMMENDATION_PRODUCTS,
};
