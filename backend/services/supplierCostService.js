/**
 * Supplier Cost Tracker Service
 * Implements Module #9 (Supplier Cost Tracker) from MarginPilot AI Doc.
 * Tracks changes in supplier and product wholesale costs, logs historical audit trails,
 * calculates margin drift, and suggests compensating retail price adjustments.
 */

/**
 * Calculates supplier cost change metrics, margin drift, and price adjustments for a product.
 * @param {Object} item Product data with previous and current supplier cost
 */
function evaluateSupplierCostImpact(item) {
  const salePrice = Number(item.salePrice || 50);
  const currentCost = Number(item.currentCost !== undefined ? item.currentCost : (item.cogs || 15));
  const previousCost = Number(item.previousCost !== undefined ? item.previousCost : (currentCost * 0.85)); // default prior baseline
  const packagingCost = Math.max(0, Number(item.packagingCost ?? 1.8) || 0);
  const handlingLabor = Math.max(0, Number(item.handlingLabor ?? 1.2) || 0);
  const carrierDeficit = Math.max(0, Number(item.carrierDeficit ?? 0) || 0);
  const shippingCost = Math.max(0, Number(item.shippingCost ?? 0) || 0);
  const gatewayRate = Number(item.gatewayRate ?? item.paymentGatewayRate ?? 0.029);
  const gatewayFixed = Number(item.gatewayFixed ?? item.paymentGatewayFixed ?? 0.30);
  const gatewayFee = salePrice > 0 ? Number(((salePrice * gatewayRate) + gatewayFixed).toFixed(2)) : 0;
  const adSpendPerUnit = Math.max(0, Number(item.adSpendPerUnit ?? 0) || 0);
  const discountPerUnit = Math.max(0, Number(item.discountPerUnit ?? 0) || 0);
  const retRate = Math.max(0, Number(item.returnRate ?? 0.06) || 0);
  const retCost = Math.max(0, Number(item.returnCost ?? item.returnCostPerUnit ?? 15) || 0);
  const savedAmortized = Number(item.amortizedReturnLoss);
  const returnLoss =
    item.amortizedReturnLoss !== undefined && !isNaN(savedAmortized) && savedAmortized > 0
      ? savedAmortized
      : Number((retRate * retCost).toFixed(2));
  const monthlyVolume = Number(item.monthlyVolume || 100);

  // 1. Cost Fluctuation
  const costDiff = Number((currentCost - previousCost).toFixed(2));
  const costChangePercent = previousCost > 0 ? Number(((costDiff / previousCost) * 100).toFixed(1)) : 0;

  // 2. Previous Baseline Loaded Cost & Net Margin
  const prevLoadedCost = Number((previousCost + packagingCost + handlingLabor + carrierDeficit + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2));
  const prevNetProfit = Number((salePrice - prevLoadedCost).toFixed(2));
  const prevNetMargin = salePrice > 0 ? Number(((prevNetProfit / salePrice) * 100).toFixed(1)) : 0;

  // 3. New / Current Loaded Cost & Net Margin
  const currentLoadedCost = Number((currentCost + packagingCost + handlingLabor + carrierDeficit + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2));
  const currentNetProfit = Number((salePrice - currentLoadedCost).toFixed(2));
  const currentNetMargin = salePrice > 0 ? Number(((currentNetProfit / salePrice) * 100).toFixed(1)) : 0;

  // 4. Margin Drift & Profit Erosion
  const profitErodedPerUnit = Number((prevNetProfit - currentNetProfit).toFixed(2));
  const marginDriftPoints = Number((prevNetMargin - currentNetMargin).toFixed(1));
  const profitErosionPercent = prevNetProfit > 0 ? Math.min(999, Number(((profitErodedPerUnit / prevNetProfit) * 100).toFixed(1))) : 100;
  const monthlyProfitImpact = Number((profitErodedPerUnit * monthlyVolume).toFixed(2));

  // 5. Compensated Selling Price (to restore baseline net margin %)
  const targetMarginRate = prevNetMargin > 0 ? prevNetMargin / 100 : 0.20;
  const fixedOverheadWithoutGatewayRate = currentCost + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
  const denominator = 1 - gatewayRate - targetMarginRate;
  let suggestedCompensatedPrice = salePrice;
  if (denominator > 0.05) {
    suggestedCompensatedPrice = Number((fixedOverheadWithoutGatewayRate / denominator).toFixed(2));
  } else {
    suggestedCompensatedPrice = Number((salePrice + costDiff).toFixed(2));
  }
  const suggestedPriceHike = Number((suggestedCompensatedPrice - salePrice).toFixed(2));

  // 6. Classification & Recommendation
  let status = "STABLE";
  let statusLabel = "Stable / Optimal";
  let statusTone = "success";
  let recommendation = "Supplier cost is stable. Margin intact.";

  if (costDiff > 0) {
    if (costChangePercent > 12 || currentNetProfit <= 0 || currentNetMargin < 5) {
      status = "CRITICAL_INFLATION";
      statusLabel = currentNetProfit <= 0 ? "Cash Loss Bleed" : "Critical Margin Squeeze";
      statusTone = "critical";
      recommendation = `Cost increased by +${costChangePercent}%! Erases ${profitErosionPercent}% of profit. Renegotiate MOQ tiers or raise price to $${suggestedCompensatedPrice}.`;
    } else if (costChangePercent > 3 || currentNetMargin < 15) {
      status = "MODERATE_HIKE";
      statusLabel = "Moderate Cost Hike";
      statusTone = "warning";
      recommendation = `Supplier increased cost by +$${costDiff} (+${costChangePercent}%). Net margin dropped from ${prevNetMargin}% to ${currentNetMargin}%.`;
    }
  } else if (costDiff < 0) {
    status = "COST_REDUCED";
    statusLabel = "Cost Savings Achieved";
    statusTone = "success";
    recommendation = `Cost decreased by ${Math.abs(costChangePercent)}%! Net margin expanded by +${Math.abs(marginDriftPoints)}% points.`;
  }

  return {
    productId: item.productId,
    title: item.title,
    sku: item.sku,
    category: item.category || "General",
    supplierName: item.supplierName || "Default Vendor",
    supplierLeadTimeDays: item.supplierLeadTimeDays || 14,
    minimumOrderQty: item.minimumOrderQty || 50,
    imageUrl: item.imageUrl || "",
    salePrice,
    previousCost,
    currentCost,
    costDiff,
    costChangePercent,
    prevLoadedCost,
    prevNetProfit,
    prevNetMargin,
    currentLoadedCost,
    currentNetProfit,
    currentNetMargin,
    profitErodedPerUnit,
    marginDriftPoints,
    profitErosionPercent,
    monthlyVolume,
    monthlyProfitImpact,
    suggestedCompensatedPrice,
    suggestedPriceHike,
    status,
    statusLabel,
    statusTone,
    recommendation,
    shippingCost,
    gatewayFee,
    adSpendPerUnit,
    returnLoss,
    history: item.history || [
      { date: "2026-06-15", cost: previousCost, note: "Initial PO Contract" },
      { date: "2026-10-01", cost: currentCost, note: "Supplier Price Revision" },
    ],
  };
}

/**
 * Analyzes an entire catalog for supplier cost fluctuations
 */
function analyzeCatalogSupplierCosts(products = []) {
  const analyzed = products.map(evaluateSupplierCostImpact);

  let totalBaselineCogs = 0;
  let totalCurrentCogs = 0;
  let totalMonthlyProfitLoss = 0;
  let stableCount = 0;
  let moderateCount = 0;
  let criticalCount = 0;

  analyzed.forEach((item) => {
    const vol = item.monthlyVolume || 100;
    totalBaselineCogs += item.previousCost * vol;
    totalCurrentCogs += item.currentCost * vol;
    totalMonthlyProfitLoss += item.monthlyProfitImpact;

    if (item.status === "CRITICAL_INFLATION") criticalCount++;
    else if (item.status === "MODERATE_HIKE") moderateCount++;
    else stableCount++;
  });

  const totalCostInflationDiff = totalCurrentCogs - totalBaselineCogs;
  const overallCogsInflationPercent = totalBaselineCogs > 0 ? (totalCostInflationDiff / totalBaselineCogs) * 100 : 0;

  return {
    summary: {
      totalBaselineCogs: Number(totalBaselineCogs.toFixed(2)),
      totalCurrentCogs: Number(totalCurrentCogs.toFixed(2)),
      totalCostInflationDiff: Number(totalCostInflationDiff.toFixed(2)),
      overallCogsInflationPercent: Number(overallCogsInflationPercent.toFixed(1)),
      totalMonthlyProfitLoss: Number(totalMonthlyProfitLoss.toFixed(2)),
      stableCount,
      moderateCount,
      criticalCount,
      totalCount: analyzed.length,
    },
    items: analyzed,
  };
}

module.exports = {
  evaluateSupplierCostImpact,
  analyzeCatalogSupplierCosts,
};
