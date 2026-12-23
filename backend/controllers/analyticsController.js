const ProductCost = require("../models/ProductCostProfile");
const CompetitorTracker = require("../models/CompetitorTracker");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");
const {
  buildStoreAnalytics,
  buildCompetitorAnalytics,
} = require("../services/analyticsService");

function mergeProfileCompetitorsIntoTrackers(profiles = [], trackers = []) {
  const merged = Array.isArray(trackers) ? [...trackers] : [];
  const byProductId = new Map();
  for (const t of merged) {
    if (t?.productId) {
      byProductId.set(t.productId, t);
    }
  }

  for (const p of profiles || []) {
    const rawComps =
      Array.isArray(p.competitors) && p.competitors.length > 0
        ? p.competitors
        : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
          ? [p.competitor]
          : [];
    if (rawComps.length === 0) continue;

    const myPrice = Number(p.salePrice || 0);
    const totalCost = Number(
      p.totalDeductions ||
      (Number(p.cogs || 0) +
        Number(p.shippingCost || 0) +
        Number(p.adSpendPerUnit || 0) +
        Number(p.amortizedReturnLoss || p.returnLoss || 0) +
        (myPrice > 0 ? myPrice * 0.029 + 0.3 : 0))
    );
    const myMarginPercent =
      p.netMarginPercent !== undefined
        ? Number(p.netMarginPercent)
        : myPrice > 0
          ? Number((((myPrice - totalCost) / myPrice) * 100).toFixed(1))
          : 0;

    const mappedComps = rawComps.map((c, idx) => ({
      _id: c.competitorId || `comp-${idx + 1}`,
      name: c.storeName || c.name || `Competitor ${idx + 1}`,
      price: Number(c.salePrice || 0),
      shipping: Number(c.shippingCost || 0),
      url: c.url || "",
      inStock: c.inStock !== false,
      lastChecked: c.savedAt || p.updatedAt || null,
    }));

    const existing = byProductId.get(p.productId);
    if (existing) {
      const existingList = Array.isArray(existing.competitors) ? [...existing.competitors] : [];
      const seenNames = new Set(existingList.map((ec) => `${(ec.name || "").toLowerCase()}::${Number(ec.price || 0)}`));
      for (const mc of mappedComps) {
        const key = `${mc.name.toLowerCase()}::${mc.price}`;
        if (!seenNames.has(key)) {
          existingList.push(mc);
          seenNames.add(key);
        }
      }
      existing.competitors = existingList;
    } else {
      const trackerObj = {
        _id: `prof-track-${p.productId}`,
        productId: p.productId,
        variantId: p.variantId || "",
        variantTitle: p.variantTitle || "",
        title: p.title || "Tracked Product",
        sku: p.sku || "",
        imageUrl: p.imageUrl || "",
        myPrice,
        totalCost,
        marginPercent: myMarginPercent,
        competitors: mappedComps,
        updatedAt: p.updatedAt || p.createdAt || null,
      };
      merged.push(trackerObj);
      byProductId.set(p.productId, trackerObj);
    }
  }

  return merged;
}

async function getAnalytics(req, res, next) {
  try {
    const { shop = "demo.myshopify.com", range = "30d", vendor = "all", tier = "all" } = req.query;

    let dbProducts = [];
    let competitorTrackers = [];
    let profitLeakageSettings = null;

    try {
      [dbProducts, competitorTrackers, profitLeakageSettings] = await Promise.all([
        ProductCost.find({ shop }).lean(),
        CompetitorTracker.find({ shop }).lean(),
        ProfitLeakageSettings.findOne({ shop }).lean(),
      ]);
    } catch (dbErr) {
      console.warn("[Analytics] MongoDB query skipped:", dbErr.message);
    }

    const mergedTrackers = mergeProfileCompetitorsIntoTrackers(dbProducts, competitorTrackers);
    const analytics = buildStoreAnalytics(dbProducts, { range, vendor, tier, profitLeakageSettings });
    const competitorAnalytics = buildCompetitorAnalytics(mergedTrackers);

    return res.json({
      success: true,
      source: dbProducts.length > 0 ? "mongodb" : "empty",
      data: analytics,
      competitorAnalytics,
    });
  } catch (error) {
    next(error);
  }
}

async function computeAnalyticsFromCatalog(req, res, next) {
  try {
    const {
      shop = "demo.myshopify.com",
      products = [],
      competitorTrackers = null,
      range = "30d",
      vendor = "all",
      tier = "all",
    } = req.body || {};

    let trackers = Array.isArray(competitorTrackers) ? competitorTrackers : [];
    if (!Array.isArray(competitorTrackers)) {
      try {
        trackers = await CompetitorTracker.find({ shop }).lean();
      } catch (dbErr) {
        console.warn("[Analytics] CompetitorTracker query skipped:", dbErr.message);
      }
    }

    const sourceProducts = Array.isArray(products) ? products : [];
    const mergedTrackers = mergeProfileCompetitorsIntoTrackers(sourceProducts, trackers);
    const analytics = buildStoreAnalytics(sourceProducts, { range, vendor, tier });
    const competitorAnalytics = buildCompetitorAnalytics(mergedTrackers);

    return res.json({
      success: true,
      source: sourceProducts.length > 0 ? "app_worked" : "empty",
      data: analytics,
      competitorAnalytics,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getAnalytics,
  computeAnalyticsFromCatalog,
};
