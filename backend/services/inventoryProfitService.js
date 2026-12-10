/**
 * Inventory Profit Intelligence Service
 * Implements Module #10 (Inventory Profit Intelligence) from MarginPilot AI Doc.
 * Highlights working capital tied up in low-profit products, calculates GMROI,
 * Days of Supply (DOS), and 4-quadrant inventory profit matrix categorization.
 */

/**
 * Evaluates inventory profitability, capital exposure, and turnover velocity for a single SKU.
 * @param {Object} item Product data with stock-on-hand, costs, and sales velocity
 */
function evaluateInventoryProductProfit(item) {
  const salePrice = Number(item.salePrice || 50);
  const cogs = Number(item.cogs || 15);
  const stockOnHand = Number(item.stockOnHand !== undefined ? item.stockOnHand : 120);
  const monthlyVolume = Number(item.monthlyVolume || 80);
  const dailyVelocity = Math.max(0.1, Number((monthlyVolume / 30).toFixed(2)));
  const shippingCost = Number(item.shippingCost || 6.5);
  const gatewayRate = 0.029;
  const gatewayFixed = 0.30;
  const gatewayFee = Number(((salePrice * gatewayRate) + gatewayFixed).toFixed(2));
  const adSpendPerUnit = Number(item.adSpendPerUnit || 12);
  const returnLoss = Number(item.returnLoss || 0.75);

  // 1. Loaded Unit Cost & True Net Profit (Doc Section 3 Waterfall)
  const unitLoadedCost = Number((cogs + shippingCost + gatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
  const unitNetProfit = Number((salePrice - unitLoadedCost).toFixed(2));
  const netMarginPercent = salePrice > 0 ? Number(((unitNetProfit / salePrice) * 100).toFixed(1)) : 0;

  // 2. Trapped Working Capital
  const trappedWholesaleCapital = Number((stockOnHand * cogs).toFixed(2));
  const trappedLoadedCapital = Number((stockOnHand * unitLoadedCost).toFixed(2));

  // 3. Days of Supply (DOS) / Velocity
  const daysOfSupply = dailyVelocity > 0 ? Math.round(stockOnHand / dailyVelocity) : 999;

  // 4. Annual Profit & GMROI (Gross Margin Return on Inventory Investment)
  // GMROI = Annual Net Profit Dollars / Trapped Wholesale Inventory Capital
  const annualNetProfitDollars = Number((unitNetProfit * (monthlyVolume * 12)).toFixed(2));
  const gmroi = trappedWholesaleCapital > 0
    ? Number(((annualNetProfitDollars / trappedWholesaleCapital) * 100).toFixed(1))
    : 0;

  // 5. 4-Quadrant Categorization
  // - STAR_GENERATOR: High Margin (>=18%), Fast Velocity (Days of Supply <= 60 or monthly >= 100)
  // - CASH_COW: Steady Margin (10-18%), Good Turnover (Days of Supply <= 90)
  // - REPRICE_CANDIDATE: Low Margin (<10%), Fast Turnover (Days of Supply <= 45) -> Prime for Smart Pricing Advisor
  // - TRAPPED_BLEEDER: Low/Negative Margin (<10%), Slow Turnover (Days of Supply > 90) -> Dead Working Capital Trap
  let quadrant = "CASH_COW";
  let quadrantLabel = "Cash Cow (Steady Profit)";
  let quadrantTone = "success";
  let recommendation = "Maintain baseline reorder buffer. Healthy turnover.";

  if (unitNetProfit <= 0 || netMarginPercent < 8) {
    if (daysOfSupply > 75) {
      quadrant = "TRAPPED_BLEEDER";
      quadrantLabel = "Trapped Capital Bleeder";
      quadrantTone = "critical";
      recommendation = `Capital Trap! $${trappedWholesaleCapital} frozen in ${stockOnHand} units with only ${netMarginPercent}% margin. Run clearance or bundle to unlock cash.`;
    } else {
      quadrant = "REPRICE_CANDIDATE";
      quadrantLabel = "Reprice Candidate (High Velocity, Low Margin)";
      quadrantTone = "warning";
      recommendation = `High demand (${daysOfSupply} days supply) but leaving profit on table. Raise price in Smart Pricing Advisor to boost margin.`;
    }
  } else if (netMarginPercent >= 18 && daysOfSupply <= 70) {
    quadrant = "STAR_GENERATOR";
    quadrantLabel = "Star Generator (High Profit & Fast)";
    quadrantTone = "success";
    recommendation = `Top profit driver! Never stock out. Reallocate freed working capital here for highest GMROI (${gmroi}%).`;
  } else if (daysOfSupply > 120) {
    quadrant = "SLOW_ACCUMULATOR";
    quadrantLabel = "Slow Stock Accumulator";
    quadrantTone = "warning";
    recommendation = `Excess stock (${daysOfSupply} days of supply). Pause purchase orders to prevent inventory depreciation.`;
  }

  // 6. Working Capital Liberation Potential (at 15% clearance discount)
  const clearanceDiscountRate = 0.15;
  const clearancePrice = Number((salePrice * (1 - clearanceDiscountRate)).toFixed(2));
  const clearanceGateway = Number(((clearancePrice * gatewayRate) + gatewayFixed).toFixed(2));
  const clearanceLoadedCost = Number((cogs + shippingCost + clearanceGateway + adSpendPerUnit + returnLoss).toFixed(2));
  const clearanceUnitProfit = Number((clearancePrice - clearanceLoadedCost).toFixed(2));
  const liberatedCashOnClearance = Number((clearancePrice * stockOnHand).toFixed(2));

  return {
    productId: item.productId,
    title: item.title,
    sku: item.sku,
    category: item.category || "General",
    vendor: item.vendor || item.supplierName || "Default Vendor",
    imageUrl: item.imageUrl || "",
    salePrice,
    cogs,
    stockOnHand,
    monthlyVolume,
    dailyVelocity,
    daysOfSupply,
    unitLoadedCost,
    unitNetProfit,
    netMarginPercent,
    trappedWholesaleCapital,
    trappedLoadedCapital,
    annualNetProfitDollars,
    gmroi,
    quadrant,
    quadrantLabel,
    quadrantTone,
    recommendation,
    clearancePrice,
    clearanceUnitProfit,
    liberatedCashOnClearance,
    shippingCost,
    gatewayFee,
    adSpendPerUnit,
    returnLoss,
  };
}

/**
 * Analyzes entire catalog for inventory profit intelligence
 */
function analyzeCatalogInventoryProfit(products = []) {
  const analyzed = products.map(evaluateInventoryProductProfit);

  let totalStockOnHand = 0;
  let totalTrappedWholesaleCapital = 0;
  let totalTrappedLoadedCapital = 0;
  let totalAnnualProfit = 0;

  let trappedBleederCapital = 0;
  let starGeneratorCapital = 0;
  let starCount = 0;
  let cowCount = 0;
  let repriceCount = 0;
  let bleederCount = 0;

  analyzed.forEach((item) => {
    totalStockOnHand += item.stockOnHand;
    totalTrappedWholesaleCapital += item.trappedWholesaleCapital;
    totalTrappedLoadedCapital += item.trappedLoadedCapital;
    totalAnnualProfit += item.annualNetProfitDollars;

    if (item.quadrant === "TRAPPED_BLEEDER" || item.quadrant === "SLOW_ACCUMULATOR") {
      trappedBleederCapital += item.trappedWholesaleCapital;
      bleederCount++;
    } else if (item.quadrant === "STAR_GENERATOR") {
      starGeneratorCapital += item.trappedWholesaleCapital;
      starCount++;
    } else if (item.quadrant === "REPRICE_CANDIDATE") {
      repriceCount++;
    } else {
      cowCount++;
    }
  });

  const portfolioGmroi = totalTrappedWholesaleCapital > 0
    ? Number(((totalAnnualProfit / totalTrappedWholesaleCapital) * 100).toFixed(1))
    : 0;

  const trappedBleederPercent = totalTrappedWholesaleCapital > 0
    ? Number(((trappedBleederCapital / totalTrappedWholesaleCapital) * 100).toFixed(1))
    : 0;

  return {
    summary: {
      totalStockOnHand,
      totalTrappedWholesaleCapital: Number(totalTrappedWholesaleCapital.toFixed(2)),
      totalTrappedLoadedCapital: Number(totalTrappedLoadedCapital.toFixed(2)),
      trappedBleederCapital: Number(trappedBleederCapital.toFixed(2)),
      trappedBleederPercent,
      starGeneratorCapital: Number(starGeneratorCapital.toFixed(2)),
      portfolioGmroi,
      starCount,
      cowCount,
      repriceCount,
      bleederCount,
      totalCount: analyzed.length,
    },
    items: analyzed,
  };
}

module.exports = {
  evaluateInventoryProductProfit,
  analyzeCatalogInventoryProfit,
};
