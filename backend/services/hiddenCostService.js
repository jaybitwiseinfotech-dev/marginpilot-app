/**
 * Hidden Cost Detector Calculation Service
 * Precisely aligns with MarginPilot AI Specification:
 * Identifies shipping deficits, payment fees, packaging & handling labor,
 * advertising CAC, discounts, and amortized returns.
 * Surfaces the "Apparent Profit vs True Profit" gap that Shopify standard reports hide.
 */

function auditHiddenCost({
  salePrice = 50,
  cogs = 18,
  packagingCost = 1.80,
  handlingLabor = 1.20,
  carrierDeficit = 2.50,
  gatewayRate = 0.029,
  gatewayFixed = 0.30,
  adSpendPerUnit = 0,
  discountPerUnit = 0,
  returnRate = 0.06,
  returnCost = 14.50,
}) {
  const price = Math.max(0, parseFloat(salePrice) || 0);
  const prodCogs = Math.max(0, parseFloat(cogs) || 0);
  const pkgCost = Math.max(0, parseFloat(packagingCost) || 0);
  const labor = Math.max(0, parseFloat(handlingLabor) || 0);
  const shipDeficit = Math.max(0, parseFloat(carrierDeficit) || 0);
  const gwRate = parseFloat(gatewayRate) || 0.029;
  const gwFixed = parseFloat(gatewayFixed) || 0.30;
  const adSpend = Math.max(0, parseFloat(adSpendPerUnit) || 0);
  const discount = Math.max(0, parseFloat(discountPerUnit) || 0);
  const retRate = Math.max(0, parseFloat(returnRate) || 0);
  const retFee = Math.max(0, parseFloat(returnCost) || 0);

  // 1. Apparent Profit (what standard Shopify sales reports show)
  const apparentProfit = price - prodCogs;
  const apparentMarginPercent = price > 0 ? (apparentProfit / price) * 100 : 0;

  // 2. Hidden Operational Costs (the invisible drains that standard reports miss)
  const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
  const amortizedReturnLoss = retRate * retFee;
  const packagingAndHandling = pkgCost + labor;

  const totalHiddenCost =
    packagingAndHandling +
    shipDeficit +
    gatewayFee +
    adSpend +
    discount +
    amortizedReturnLoss;

  // 3. True Net Profit & Fully Loaded Cost
  const totalLoadedCost = prodCogs + totalHiddenCost;
  const trueNetProfit = price - totalLoadedCost;
  const trueMarginPercent = price > 0 ? (trueNetProfit / price) * 100 : 0;
  const hiddenCostRatio = price > 0 ? (totalHiddenCost / price) * 100 : 0;
  
  // Percentage of apparent profit wiped out by hidden operational costs
  const profitErosionPercent = apparentProfit > 0 
    ? Math.min(100, Math.max(0, (totalHiddenCost / apparentProfit) * 100))
    : 100;

  // Risk Classification
  let riskLevel = "low";
  if (trueNetProfit <= 0 || hiddenCostRatio > 25) {
    riskLevel = "critical";
  } else if (hiddenCostRatio >= 15 || trueMarginPercent < 15) {
    riskLevel = "moderate";
  }

  // Diagnostic Insights on Silent Leakage
  const leakages = [];
  if (shipDeficit > 0 && price > 0 && (shipDeficit / price) >= 0.08) {
    leakages.push({
      category: "Shipping Deficit",
      cost: Number(shipDeficit.toFixed(2)),
      percent: Number(((shipDeficit / price) * 100).toFixed(1)),
      severity: "high",
      message: `Carrier fee exceeds customer-paid shipping by $${shipDeficit.toFixed(2)} (${((shipDeficit / price) * 100).toFixed(1)}% of price). Subsidized shipping eats margin.`,
    });
  }

  if (packagingAndHandling > 0 && price > 0 && (packagingAndHandling / price) >= 0.06) {
    leakages.push({
      category: "Packaging & Handling",
      cost: Number(packagingAndHandling.toFixed(2)),
      percent: Number(((packagingAndHandling / price) * 100).toFixed(1)),
      severity: "medium",
      message: `Boxes, poly mailers ($${pkgCost.toFixed(2)}) and packing labor ($${labor.toFixed(2)}) absorb $${packagingAndHandling.toFixed(2)} per order (${((packagingAndHandling / price) * 100).toFixed(1)}%).`,
    });
  }

  if (gatewayFee > 0 && price > 0 && (gatewayFee / price) >= 0.035) {
    leakages.push({
      category: "Payment Gateway Take-Rate",
      cost: Number(gatewayFee.toFixed(2)),
      percent: Number(((gatewayFee / price) * 100).toFixed(1)),
      severity: "medium",
      message: `Payment processor take-rate consumes $${gatewayFee.toFixed(2)} (${((gatewayFee / price) * 100).toFixed(1)}%). Consider setting minimum cart rules for high-fee payment methods.`,
    });
  }

  if (adSpend > 0 && price > 0 && (adSpend / price) >= 0.20) {
    leakages.push({
      category: "Advertising Expense (CAC)",
      cost: Number(adSpend.toFixed(2)),
      percent: Number(((adSpend / price) * 100).toFixed(1)),
      severity: "high",
      message: `Customer acquisition ad spend siphons $${adSpend.toFixed(2)} (${((adSpend / price) * 100).toFixed(1)}% of sale price), directly compressing unit margin.`,
    });
  }

  if (discount > 0 && price > 0 && (discount / price) >= 0.10) {
    leakages.push({
      category: "Discounts & Promotions",
      cost: Number(discount.toFixed(2)),
      percent: Number(((discount / price) * 100).toFixed(1)),
      severity: "medium",
      message: `Promotional discount cuts $${discount.toFixed(2)} (${((discount / price) * 100).toFixed(1)}%) per order before other operational costs are deducted.`,
    });
  }

  if (amortizedReturnLoss > 0 && price > 0 && (amortizedReturnLoss / price) >= 0.02) {
    leakages.push({
      category: "Return Amortization",
      cost: Number(amortizedReturnLoss.toFixed(2)),
      percent: Number(((amortizedReturnLoss / price) * 100).toFixed(1)),
      severity: "high",
      message: `Restocking and return losses quietly erode $${amortizedReturnLoss.toFixed(2)} per unit sold at a ${(retRate * 100).toFixed(0)}% return rate.`,
    });
  }

  return {
    salePrice: Number(price.toFixed(2)),
    cogs: Number(prodCogs.toFixed(2)),
    apparentProfit: Number(apparentProfit.toFixed(2)),
    apparentMarginPercent: Number(apparentMarginPercent.toFixed(1)),
    packagingCost: Number(pkgCost.toFixed(2)),
    handlingLabor: Number(labor.toFixed(2)),
    packagingAndHandling: Number(packagingAndHandling.toFixed(2)),
    carrierDeficit: Number(shipDeficit.toFixed(2)),
    gatewayFee: Number(gatewayFee.toFixed(2)),
    adSpendPerUnit: Number(adSpend.toFixed(2)),
    discountPerUnit: Number(discount.toFixed(2)),
    amortizedReturnLoss: Number(amortizedReturnLoss.toFixed(2)),
    totalHiddenCost: Number(totalHiddenCost.toFixed(2)),
    totalLoadedCost: Number(totalLoadedCost.toFixed(2)),
    trueNetProfit: Number(trueNetProfit.toFixed(2)),
    trueMarginPercent: Number(trueMarginPercent.toFixed(1)),
    hiddenCostRatio: Number(hiddenCostRatio.toFixed(1)),
    profitErosionPercent: Number(profitErosionPercent.toFixed(1)),
    hiddenProfitGap: Number(totalHiddenCost.toFixed(2)),
    riskLevel,
    leakages,
  };
}

module.exports = {
  auditHiddenCost,
};
