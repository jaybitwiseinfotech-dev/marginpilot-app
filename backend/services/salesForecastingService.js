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

  // Fallback catalog if DB is empty or offline
  if (!profiles || profiles.length === 0) {
    profiles = [
      {
        productId: "prod_001",
        title: "Wireless Ergonomic Mechanical Keyboard",
        sku: "KB-WL-01",
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        cogs: 42.0,
        shippingCost: 8.5,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 14.5,
        discountPerUnit: 5.0,
        returnRate: 0.025,
        returnCostPerUnit: 18.0,
        inventoryCount: 320,
        monthlyRunRate: 140, // units per 30 days
        trendVelocity: 1.08, // +8% momentum
      },
      {
        productId: "prod_002",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        cogs: 22.0,
        shippingCost: 6.5,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 24.0,
        discountPerUnit: 12.0,
        returnRate: 0.075,
        returnCostPerUnit: 15.0,
        inventoryCount: 85,
        monthlyRunRate: 260,
        trendVelocity: 1.15,
      },
      {
        productId: "prod_003",
        title: "Anodized Aluminum Laptop Stand",
        sku: "ACC-STND",
        imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
        salePrice: 49.99,
        cogs: 18.5,
        shippingCost: 5.5,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 7.2,
        discountPerUnit: 3.5,
        returnRate: 0.018,
        returnCostPerUnit: 12.0,
        inventoryCount: 410,
        monthlyRunRate: 155,
        trendVelocity: 1.02,
      },
      {
        productId: "prod_004",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        imageUrl: "",
        salePrice: 24.99,
        cogs: 6.8,
        shippingCost: 3.8,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 4.8,
        discountPerUnit: 2.0,
        returnRate: 0.015,
        returnCostPerUnit: 8.0,
        inventoryCount: 650,
        monthlyRunRate: 200,
        trendVelocity: 0.98,
      },
      {
        productId: "prod_005",
        title: "Vegan Leather Desk Mat (Extended XXL)",
        sku: "MAT-XXL",
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 34.99,
        cogs: 12.0,
        shippingCost: 6.2,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 11.0,
        discountPerUnit: 7.5,
        returnRate: 0.045,
        returnCostPerUnit: 10.0,
        inventoryCount: 120,
        monthlyRunRate: 95,
        trendVelocity: 1.04,
      },
      {
        productId: "prod_006",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        cogs: 28.0,
        shippingCost: 8.5,
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.3,
        adSpendPerUnit: 16.5,
        discountPerUnit: 8.0,
        returnRate: 0.085,
        returnCostPerUnit: 20.0,
        inventoryCount: 90,
        monthlyRunRate: 60,
        trendVelocity: 0.95,
      },
    ];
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
