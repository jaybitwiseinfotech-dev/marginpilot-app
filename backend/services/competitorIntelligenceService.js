const CompetitorTracker = require("../models/CompetitorTracker");
const ProductCostProfile = require("../models/ProductCostProfile");

/**
 * Calculates competitor benchmarks, market positioning, and margin safety metrics.
 */
function calculateProductBenchmark(product) {
  const competitors = product.competitors || [];

  if (!competitors || competitors.length === 0) {
    return {
      lowestPrice: 0,
      highestPrice: 0,
      avgPrice: 0,
      priceGapDollar: 0,
      priceGapPercent: 0,
      position: "no_data",
      matchCompetitorProfit: 0,
      matchCompetitorMargin: 0,
      safetyStatus: "no_data",
    };
  }

  // Calculate prices including shipping if specified
  const effectivePrices = competitors.map((c) => {
    const p = parseFloat(c.price) || 0;
    const s = parseFloat(c.shipping) || 0;
    return p + s;
  });

  const lowestPrice = Math.min(...effectivePrices);
  const highestPrice = Math.max(...effectivePrices);
  const sum = effectivePrices.reduce((acc, curr) => acc + curr, 0);
  const avgPrice = Math.round((sum / effectivePrices.length) * 100) / 100;

  const myPrice = parseFloat(product.myPrice) || 0;
  const priceGapDollar = Math.round((myPrice - avgPrice) * 100) / 100;
  const priceGapPercent =
    avgPrice > 0 ? Math.round(((myPrice - avgPrice) / avgPrice) * 1000) / 10 : 0;

  let position = "at_market";
  if (priceGapPercent < -2.0) {
    position = "under_market"; // Opportunity to raise price
  } else if (priceGapPercent > 2.0) {
    position = "above_market"; // More expensive than average, sales volume risk
  }

  // Margin safety calculation: What happens to net profit if the merchant matches the lowest competitor?
  const totalCost = parseFloat(product.totalCost) || parseFloat(product.cogs) * 1.3 || 0;
  const matchPrice = lowestPrice;
  const estimatedGatewayFee = matchPrice * 0.029 + 0.30;
  const originalGatewayFee = myPrice * 0.029 + 0.30;
  const baseOperatingCost = Math.max(0, totalCost - originalGatewayFee);
  const matchCost = baseOperatingCost + estimatedGatewayFee;
  const matchCompetitorProfit = Math.round((matchPrice - matchCost) * 100) / 100;
  const matchCompetitorMargin =
    matchPrice > 0 ? Math.round((matchCompetitorProfit / matchPrice) * 1000) / 10 : 0;

  let safetyStatus = "safe_to_match";
  if (matchCompetitorProfit <= 0) {
    safetyStatus = "loss_risk";
  } else if (matchCompetitorMargin < 12.0) {
    safetyStatus = "risk_low_margin";
  }

  return {
    lowestPrice: Math.round(lowestPrice * 100) / 100,
    highestPrice: Math.round(highestPrice * 100) / 100,
    avgPrice,
    priceGapDollar,
    priceGapPercent,
    position,
    matchCompetitorProfit,
    matchCompetitorMargin,
    safetyStatus,
  };
}

/**
 * Seed realistic competitor benchmarks if a product has none yet.
 */
function generateSeedCompetitors(title, myPrice) {
  const price = parseFloat(myPrice) || 50;
  const variance = price * 0.08;

  return [
    {
      name: "Amazon Marketplace",
      url: "https://amazon.com",
      price: Math.round((price - variance * 0.7) * 100) / 100,
      shipping: 0,
      inStock: true,
      isSample: true,
      lastChecked: new Date(),
    },
    {
      name: "Direct Rival Store",
      url: "https://competitor-shop.com",
      price: Math.round((price + variance * 0.5) * 100) / 100,
      shipping: 4.99,
      inStock: true,
      isSample: true,
      lastChecked: new Date(Date.now() - 3600000 * 4),
    },
    {
      name: "Walmart Online",
      url: "https://walmart.com",
      price: Math.round(price * 100) / 100,
      shipping: 0,
      inStock: true,
      isSample: true,
      lastChecked: new Date(Date.now() - 3600000 * 12),
    },
  ];
}

/**
 * Sync products from saved ProductCostProfile into CompetitorTracker.
 */
async function syncFromSavedProfiles(shop) {
  const profiles = await ProductCostProfile.find({ shop }).lean();
  if (!profiles || profiles.length === 0) {
    return [];
  }

  const existingTrackers = await CompetitorTracker.find({ shop });
  const trackerMap = new Map(existingTrackers.map((t) => [t.productId, t]));

  const results = [];

  for (const profile of profiles) {
    let tracker = trackerMap.get(profile.productId);

    if (!tracker) {
      const seedCompetitors = generateSeedCompetitors(profile.title, profile.salePrice);
      tracker = new CompetitorTracker({
        shop,
        productId: profile.productId,
        variantId: profile.variantId || "",
        sku: profile.sku || "",
        title: profile.title,
        imageUrl: profile.imageUrl || "",
        myPrice: profile.salePrice,
        cogs: profile.cogs,
        totalCost: profile.totalCost,
        netProfit: profile.netProfit,
        marginPercent: profile.marginPercent,
        competitors: seedCompetitors,
        priceHistory: [
          {
            date: new Date(Date.now() - 86400000 * 3),
            competitorName: "Amazon Marketplace",
            oldPrice: Math.round((profile.salePrice + 3) * 100) / 100,
            newPrice: seedCompetitors[0].price,
            changeAmount: Math.round((seedCompetitors[0].price - (profile.salePrice + 3)) * 100) / 100,
            changeType: "drop",
          },
        ],
      });
      tracker.benchmark = calculateProductBenchmark(tracker);
      await tracker.save();
    } else {
      tracker.myPrice = profile.salePrice;
      tracker.cogs = profile.cogs;
      tracker.totalCost = profile.totalCost;
      tracker.netProfit = profile.netProfit;
      tracker.marginPercent = profile.marginPercent;
      tracker.benchmark = calculateProductBenchmark(tracker);
      await tracker.save();
    }
    results.push(tracker);
  }

  return results;
}

/**
 * Add or update competitor for a product.
 */
async function saveCompetitor(shop, productId, competitorData) {
  let tracker = await CompetitorTracker.findOne({ shop, productId });
  if (!tracker) {
    const profile = await ProductCostProfile.findOne({ shop, productId });
    if (!profile) {
      throw new Error("Product cost profile not found. Please save product in AI Profit Calculator first.");
    }
    tracker = new CompetitorTracker({
      shop,
      productId,
      variantId: profile.variantId || "",
      sku: profile.sku || "",
      title: profile.title,
      imageUrl: profile.imageUrl || "",
      myPrice: profile.salePrice,
      cogs: profile.cogs,
      totalCost: profile.totalCost,
      netProfit: profile.netProfit,
      marginPercent: profile.marginPercent,
      competitors: [],
      priceHistory: [],
    });
  }

  const { id, name, url, price, shipping, inStock } = competitorData;
  const numPrice = parseFloat(price) || 0;
  const numShipping = parseFloat(shipping) || 0;

  if (id) {
    const comp = tracker.competitors.id(id);
    if (comp) {
      const oldPrice = comp.price;
      if (Math.abs(oldPrice - numPrice) > 0.01) {
        const diff = Math.round((numPrice - oldPrice) * 100) / 100;
        tracker.priceHistory.unshift({
          date: new Date(),
          competitorName: name || comp.name,
          oldPrice,
          newPrice: numPrice,
          changeAmount: diff,
          changeType: diff < 0 ? "drop" : "increase",
        });
      }
      comp.name = name || comp.name;
      comp.url = url !== undefined ? url : comp.url;
      comp.price = numPrice;
      comp.shipping = numShipping;
      comp.inStock = inStock !== undefined ? inStock : comp.inStock;
      comp.isSample = false;
      comp.lastChecked = new Date();
    }
  } else {
    tracker.competitors.push({
      name,
      url: url || "",
      price: numPrice,
      shipping: numShipping,
      inStock: inStock !== undefined ? inStock : true,
      isSample: false,
      lastChecked: new Date(),
    });
  }

  tracker.benchmark = calculateProductBenchmark(tracker);
  await tracker.save();

  return tracker;
}

/**
 * Remove a competitor entry.
 */
async function removeCompetitor(shop, productId, competitorId) {
  const tracker = await CompetitorTracker.findOne({ shop, productId });
  if (!tracker) throw new Error("Product tracker not found");

  tracker.competitors = tracker.competitors.filter((c) => c._id.toString() !== competitorId);
  tracker.benchmark = calculateProductBenchmark(tracker);
  await tracker.save();

  return tracker;
}

/**
 * Get aggregated summary metrics for the Competitor Price Intelligence dashboard.
 */
async function getSummary(shop) {
  await syncFromSavedProfiles(shop);

  const trackers = await CompetitorTracker.find({ shop }).sort({ updatedAt: -1 });

  let totalTracked = trackers.length;
  let underMarketCount = 0;
  let atMarketCount = 0;
  let aboveMarketCount = 0;
  let lossRiskCount = 0;
  let totalCompetitorsTracked = 0;

  const allPriceChanges = [];

  for (const t of trackers) {
    totalCompetitorsTracked += (t.competitors || []).length;

    if (t.benchmark) {
      if (t.benchmark.position === "under_market") underMarketCount++;
      else if (t.benchmark.position === "at_market") atMarketCount++;
      else if (t.benchmark.position === "above_market") aboveMarketCount++;

      if (t.benchmark.safetyStatus === "loss_risk") lossRiskCount++;
    }

    if (t.priceHistory && t.priceHistory.length > 0) {
      for (const ph of t.priceHistory) {
        allPriceChanges.push({
          productId: t.productId,
          productTitle: t.title,
          sku: t.sku,
          ...ph.toObject(),
        });
      }
    }
  }

  allPriceChanges.sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    totalTracked,
    totalCompetitorsTracked,
    underMarketCount,
    atMarketCount,
    aboveMarketCount,
    lossRiskCount,
    recentPriceChanges: allPriceChanges.slice(0, 15),
    products: trackers,
  };
}

module.exports = {
  calculateProductBenchmark,
  syncFromSavedProfiles,
  saveCompetitor,
  removeCompetitor,
  getSummary,
};
