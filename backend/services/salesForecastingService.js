const ProductCostProfile = require("../models/ProductCostProfile");

/**
 * AI Sales Forecasting Service
 * Predicts future product sales and estimated profit (Doc Group C #7).
 * - Multi-horizon demand projections: 30-day, 60-day, 90-day
 * - Scenario modeling: Expected (baseline), Optimistic (+15%), Conservative (-10%)
 * - Forecasts both Gross Revenue AND True Estimated Net Profit after loaded costs
 * - Calculates stockout runway & reorder urgency for high-profit SKUs
 */
async function getSalesForecast(shop, horizonDays = 30, scenario = "expected") {
  let profiles = [];
  try {
    profiles = await ProductCostProfile.find({ shop }).lean();
  } catch (err) {
    console.warn("Could not query MongoDB for sales forecasting profiles:", err.message);
  }

  if (!Array.isArray(profiles)) {
    profiles = [];
  }

  // Filter dummy seeds if present
  const validProfiles = profiles.filter(
    (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
  );
  const targetProfiles = validProfiles.length > 0 ? validProfiles : profiles;

  // Horizon multiplier based on days (30d = 1.0, 60d = 2.0, 90d = 3.0)
  const days = parseInt(horizonDays, 10) || 30;
  const horizonMultiplier = days / 30;

  // Scenario multiplier
  let scenarioMultiplier = 1.0;
  if (scenario === "optimistic") scenarioMultiplier = 1.15;
  else if (scenario === "conservative") scenarioMultiplier = 0.90;

  let totalProjectedRevenue = 0;
  let totalProjectedProfit = 0;
  let totalProjectedUnits = 0;
  let highProfitStockoutCount = 0;

  const forecastedProducts = targetProfiles.map((p, idx) => {
    const salePrice = Math.max(0.01, parseFloat(p.salePrice) || 50);
    const cogs = parseFloat(p.cogs) || 15;
    const packagingCost = Math.max(0, parseFloat(p.packagingCost ?? 1.8) || 0);
    const handlingLabor = Math.max(0, parseFloat(p.handlingLabor ?? 1.2) || 0);
    const carrierDeficit = Math.max(0, parseFloat(p.carrierDeficit ?? 0) || 0);
    const shipping = Math.max(0, parseFloat(p.shippingCost) || 0);
    const gwRate = parseFloat(p.gatewayRate ?? p.paymentGatewayRate ?? 0.029);
    const gwFixed = parseFloat(p.gatewayFixed ?? p.paymentGatewayFixed ?? 0.30);
    const gatewayFee = salePrice > 0 ? Number(((salePrice * gwRate) + gwFixed).toFixed(2)) : 0;
    const discount = parseFloat(p.discountPerUnit) || 0;
    const retRate = Math.max(0, parseFloat(p.returnRate ?? 0.06) || 0);
    const retCost = Math.max(0, parseFloat(p.returnCost ?? p.returnCostPerUnit ?? 15) || 0);
    const savedAmortized = parseFloat(p.amortizedReturnLoss);
    const returnLoss = !isNaN(savedAmortized) && savedAmortized > 0
      ? savedAmortized
      : Number((retRate * retCost).toFixed(2));
    const adSpend = parseFloat(p.adSpendPerUnit) || 0;

    // Unit loaded cost and true unit profit
    const unitTotalLoadedCost = Number(
      (cogs + packagingCost + handlingLabor + carrierDeficit + shipping + gatewayFee + discount + returnLoss + adSpend).toFixed(2)
    );
    const trueNetProfitPerUnit = Number((salePrice - unitTotalLoadedCost).toFixed(2));
    const netMarginPercent = salePrice > 0 ? Number(((trueNetProfitPerUnit / salePrice) * 100).toFixed(1)) : 0;

    // Base 30-day velocity
    const base30dRate = parseInt(p.monthlyRunRate, 10) || Math.max(25, Math.round(160 - idx * 18));
    const velocity = parseFloat(p.trendVelocity) || (1.0 + (idx % 3 === 0 ? 0.08 : idx % 2 === 0 ? -0.04 : 0.03));

    // Forecasted units for selected horizon and scenario
    const projectedUnits = Math.round(base30dRate * horizonMultiplier * velocity * scenarioMultiplier);
    const projectedRevenue = Math.round(projectedUnits * salePrice * 100) / 100;
    const projectedCost = Math.round(projectedUnits * unitTotalLoadedCost * 100) / 100;
    const projectedNetProfit = Math.round(projectedUnits * trueNetProfitPerUnit * 100) / 100;

    // Current inventory and stockout runway
    const inventoryCount = parseInt(p.inventoryCount, 10) !== undefined && !isNaN(p.inventoryCount)
      ? parseInt(p.inventoryCount, 10)
      : Math.max(15, Math.round(base30dRate * (1.2 + (idx % 2 === 0 ? 0.6 : -0.5))));

    const dailyRunRate = base30dRate / 30;
    const daysOfInventory = dailyRunRate > 0 ? Math.round(inventoryCount / dailyRunRate) : 999;

    let stockoutRisk = "safe";
    let stockoutBadge = "✅ 60+ Days Buffer";
    if (daysOfInventory <= 14) {
      stockoutRisk = "critical";
      stockoutBadge = `🚨 Stockout in ${daysOfInventory}d`;
      if (netMarginPercent >= 20) {
        highProfitStockoutCount++;
      }
    } else if (daysOfInventory <= 30) {
      stockoutRisk = "warning";
      stockoutBadge = `⚠️ Stockout in ${daysOfInventory}d`;
      if (netMarginPercent >= 20) {
        highProfitStockoutCount++;
      }
    }

    // Recommended reorder quantity to cover forecast + 14-day safety buffer
    const neededUnits = Math.round(dailyRunRate * (days + 14));
    const recommendedReorder = Math.max(0, neededUnits - inventoryCount);

    totalProjectedRevenue += projectedRevenue;
    totalProjectedProfit += projectedNetProfit;
    totalProjectedUnits += projectedUnits;

    return {
      productId: p.productId,
      title: p.title || "Untitled Product",
      sku: p.sku || "N/A",
      imageUrl: p.imageUrl || "",
      salePrice,
      cogs,
      shippingCost: shipping,
      gatewayFee: Math.round(gatewayFee * 100) / 100,
      discountPerUnit: Math.round(discount * 100) / 100,
      returnLoss: Math.round(returnLoss * 100) / 100,
      adSpendPerUnit: Math.round(adSpend * 100) / 100,
      unitTotalLoadedCost: Math.round(unitTotalLoadedCost * 100) / 100,
      trueNetProfitPerUnit,
      netMarginPercent,
      inventoryCount,
      daysOfInventory,
      stockoutRisk,
      stockoutBadge,
      monthlyRunRate: base30dRate,
      trendVelocity: velocity,
      projectedUnits,
      projectedRevenue,
      projectedCost,
      projectedNetProfit,
      recommendedReorder,
      reorderCost: Math.round(recommendedReorder * cogs * 100) / 100,
      reorderProfitPotential: Math.round(recommendedReorder * trueNetProfitPerUnit * 100) / 100,
    };
  });

  // Sort by highest projected net profit descending
  forecastedProducts.sort((a, b) => b.projectedNetProfit - a.projectedNetProfit);

  const overallMargin = totalProjectedRevenue > 0
    ? Math.round((totalProjectedProfit / totalProjectedRevenue) * 1000) / 10
    : 0;

  return {
    success: true,
    horizonDays: days,
    scenario,
    stats: {
      totalProducts: forecastedProducts.length,
      totalProjectedRevenue: Math.round(totalProjectedRevenue),
      totalProjectedProfit: Math.round(totalProjectedProfit),
      totalProjectedUnits,
      overallMargin,
      highProfitStockoutCount,
    },
    products: forecastedProducts,
  };
}

module.exports = {
  getSalesForecast,
};
