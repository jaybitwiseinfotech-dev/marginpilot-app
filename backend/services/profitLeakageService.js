/**
 * Profit Leakage Calculation Service
 * MarginPilot AI — Identifies and audits silent profit leakage points:
 * Compounding discounts, return losses, payment gateway fees, carrier shipping deficits, and ad CAC.
 */

/**
 * Calculates leakage metrics for an individual product profile
 */
function analyzeProductLeakage(product, index = 0) {
  const salePrice = Math.max(0, parseFloat(product.salePrice) || 0);
  const cogs = Math.max(0, parseFloat(product.cogs) || 0);
  const packagingCost = Math.max(0, parseFloat(product.packagingCost ?? 1.80) || 0);
  const handlingLabor = Math.max(0, parseFloat(product.handlingLabor ?? 1.20) || 0);
  const carrierDeficit = Math.max(0, parseFloat(product.carrierDeficit ?? 0) || 0);
  const shippingCost = Math.max(0, parseFloat(product.shippingCost) || 0);
  const adSpendPerUnit = Math.max(0, parseFloat(product.adSpendPerUnit) || 0);
  const discountPerUnit = Math.max(0, parseFloat(product.discountPerUnit) || 0);

  // Gateway fee: calculate consistently with rate + fixed
  const rate = parseFloat(product.gatewayRate ?? product.paymentGatewayRate ?? 0.029);
  const fixed = parseFloat(product.gatewayFixed ?? product.paymentGatewayFixed ?? 0.30);
  const gatewayFee = salePrice > 0 ? Number(((salePrice * rate) + fixed).toFixed(2)) : 0;

  // Return loss: amortizedReturnLoss if > 0, else returnRate * returnCostPerUnit
  const returnRate = Math.max(0, parseFloat(product.returnRate ?? 0.06) || 0);
  const returnCostPerUnit = Math.max(0, parseFloat(product.returnCost ?? product.returnCostPerUnit ?? 15.0) || 0);
  const savedAmortized = parseFloat(product.amortizedReturnLoss);
  const returnLoss = !isNaN(savedAmortized) && savedAmortized > 0
    ? savedAmortized
    : Number((returnRate * returnCostPerUnit).toFixed(2));

  // Monthly volume estimate if not provided
  const monthlyVolume = Math.max(1, parseInt(product.monthlyVolume, 10) || Math.max(20, Math.round(150 - index * 12)));

  // Gross Revenue & Total Deductions
  const grossRevenue = salePrice * monthlyVolume;
  const totalDeductions = Number(
    (cogs + packagingCost + handlingLabor + carrierDeficit + shippingCost + gatewayFee + discountPerUnit + returnLoss + adSpendPerUnit).toFixed(2)
  );
  const netProfit = Number((salePrice - totalDeductions).toFixed(2));
  const netMarginPercent = salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

  // Leak breakdown per unit and monthly
  const unitTotalLeak = discountPerUnit + gatewayFee + returnLoss + adSpendPerUnit;
  const monthlyDiscountLoss = discountPerUnit * monthlyVolume;
  const monthlyFeeLoss = gatewayFee * monthlyVolume;
  const monthlyReturnLoss = returnLoss * monthlyVolume;
  const monthlyAdLoss = adSpendPerUnit * monthlyVolume;
  const monthlyTotalLeak = unitTotalLeak * monthlyVolume;
  const leakPercentOfPrice = salePrice > 0 ? (unitTotalLeak / salePrice) * 100 : 0;

  // Severity Classification
  let severity = "PROTECTED";
  let severityLabel = "Protected / Healthy";
  let severityTone = "success";
  let primaryLeak = "Well Controlled";
  let recommendedFix = "Maintain healthy profit controls and margin buffer.";

  if (netProfit <= 0 || netMarginPercent < 5 || leakPercentOfPrice > 45) {
    severity = "CRITICAL";
    severityLabel = "Critical Bleed";
    severityTone = "critical";

    if (discountPerUnit >= returnLoss && discountPerUnit >= adSpendPerUnit && discountPerUnit > 0) {
      primaryLeak = `Compounding Discounts (-$${discountPerUnit.toFixed(2)}/unit)`;
      recommendedFix = "Cap promotional discounts to max 5-10% or raise base price to absorb promos.";
    } else if (returnLoss >= discountPerUnit && returnLoss >= adSpendPerUnit && returnLoss > 0) {
      primaryLeak = `High Customer Returns (${(returnRate * 100).toFixed(1)}% rate, -$${returnLoss.toFixed(2)}/unit)`;
      recommendedFix = "Audit return causes, provide detailed sizing/specs, or introduce a restocking fee.";
    } else if (adSpendPerUnit > 0) {
      primaryLeak = `High Ad CAC Friction (-$${adSpendPerUnit.toFixed(2)}/unit)`;
      recommendedFix = "Lower target ad CAC, tighten ad audience targeting, or optimize conversion rate.";
    } else {
      primaryLeak = `COGS & Overhead Drag (${leakPercentOfPrice.toFixed(1)}% leak)`;
      recommendedFix = "Renegotiate supplier costs or increase retail pricing immediately.";
    }
  } else if (netMarginPercent < 18 || leakPercentOfPrice > 25) {
    severity = "MODERATE";
    severityLabel = "Moderate Leak";
    severityTone = "warning";
    primaryLeak = `Fee & Promo Erosion (${leakPercentOfPrice.toFixed(1)}% of price)`;
    recommendedFix = "Bundle with higher-margin accessories or tighten coupon rules.";
  }

  return {
    productId: product.productId || `prod-${index}`,
    title: product.title || "Untitled Product",
    sku: product.sku || "N/A",
    imageUrl: product.imageUrl || "",
    salePrice: Number(salePrice.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    shippingCost: Number(shippingCost.toFixed(2)),
    gatewayFee: Number(gatewayFee.toFixed(2)),
    discountPerUnit: Number(discountPerUnit.toFixed(2)),
    returnRate: Number(returnRate.toFixed(4)),
    returnCostPerUnit: Number(returnCostPerUnit.toFixed(2)),
    returnLoss: Number(returnLoss.toFixed(2)),
    adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
    monthlyVolume,
    grossRevenue: Number(grossRevenue.toFixed(2)),
    totalDeductions: Number(totalDeductions.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMarginPercent: Number(netMarginPercent.toFixed(1)),
    unitTotalLeak: Number(unitTotalLeak.toFixed(2)),
    monthlyDiscountLoss: Number(monthlyDiscountLoss.toFixed(2)),
    monthlyFeeLoss: Number(monthlyFeeLoss.toFixed(2)),
    monthlyReturnLoss: Number(monthlyReturnLoss.toFixed(2)),
    monthlyAdLoss: Number(monthlyAdLoss.toFixed(2)),
    monthlyTotalLeak: Number(monthlyTotalLeak.toFixed(2)),
    leakPercentOfPrice: Number(leakPercentOfPrice.toFixed(1)),
    severity,
    severityLabel,
    severityTone,
    primaryLeak,
    recommendedFix,
    hasCompetitorProfile: Boolean(
      product.hasCompetitorProfile ||
      (product.competitor &&
        (product.competitor.storeName ||
          product.competitor.salePrice > 0 ||
          product.competitor.title))
    ),
    competitor: product.competitor || null,
    competitorPrice:
      product.competitorPrice !== undefined
        ? Number(product.competitorPrice)
        : product.competitor?.salePrice || 0,
  };
}

/**
 * Aggregates catalog-wide leakage summary statistics
 */
function calculateCatalogSummary(analyzedProducts = []) {
  if (!analyzedProducts.length) {
    return {
      totalProducts: 0,
      totalMonthlyLeak: 0,
      totalDiscountLeak: 0,
      totalFeeLeak: 0,
      totalReturnLeak: 0,
      totalAdLeak: 0,
      criticalCount: 0,
      moderateCount: 0,
      protectedCount: 0,
      leakBreakdown: {
        discountPct: 40,
        feePct: 15,
        returnPct: 20,
        adPct: 25,
      },
    };
  }

  let totalMonthlyLeak = 0;
  let totalDiscountLeak = 0;
  let totalFeeLeak = 0;
  let totalReturnLeak = 0;
  let totalAdLeak = 0;
  let criticalCount = 0;
  let moderateCount = 0;
  let protectedCount = 0;

  analyzedProducts.forEach((p) => {
    totalMonthlyLeak += p.monthlyTotalLeak;
    totalDiscountLeak += p.monthlyDiscountLoss;
    totalFeeLeak += p.monthlyFeeLoss;
    totalReturnLeak += p.monthlyReturnLoss;
    totalAdLeak += p.monthlyAdLoss;

    if (p.severity === "CRITICAL") criticalCount++;
    else if (p.severity === "MODERATE") moderateCount++;
    else protectedCount++;
  });

  const grandLeak = totalMonthlyLeak > 0 ? totalMonthlyLeak : 1;
  const leakBreakdown = {
    discountPct: Math.round((totalDiscountLeak / grandLeak) * 100),
    feePct: Math.round((totalFeeLeak / grandLeak) * 100),
    returnPct: Math.round((totalReturnLeak / grandLeak) * 100),
    adPct: Math.round((totalAdLeak / grandLeak) * 100),
  };

  return {
    totalProducts: analyzedProducts.length,
    totalMonthlyLeak: Math.round(totalMonthlyLeak),
    totalDiscountLeak: Math.round(totalDiscountLeak),
    totalFeeLeak: Math.round(totalFeeLeak),
    totalReturnLeak: Math.round(totalReturnLeak),
    totalAdLeak: Math.round(totalAdLeak),
    criticalCount,
    moderateCount,
    protectedCount,
    leakBreakdown,
  };
}

/**
 * Simulates margin recovery by plugging leakage (reducing discount or return rate)
 */
function simulatePlugMargin({
  salePrice = 50,
  cogs = 18,
  shippingCost = 5,
  gatewayFee = 1.75,
  adSpendPerUnit = 0,
  simulatedDiscount = 0,
  simulatedReturnRate = 0.03,
  returnCostPerUnit = 15.0,
  monthlyVolume = 100,
  originalNetProfit = 0,
}) {
  const price = Math.max(0, parseFloat(salePrice) || 0);
  const simDisc = Math.max(0, parseFloat(simulatedDiscount) || 0);
  const simRetRate = Math.max(0, parseFloat(simulatedReturnRate) || 0);
  const simRetLoss = simRetRate * (parseFloat(returnCostPerUnit) || 15);

  const simTotalDeductions =
    (parseFloat(cogs) || 0) +
    (parseFloat(shippingCost) || 0) +
    (parseFloat(gatewayFee) || 0) +
    simDisc +
    simRetLoss +
    (parseFloat(adSpendPerUnit) || 0);

  const simNetProfit = price - simTotalDeductions;
  const simMarginPercent = price > 0 ? (simNetProfit / price) * 100 : 0;
  const vol = Math.max(1, parseInt(monthlyVolume, 10) || 1);
  const recoveredProfitPerUnit = simNetProfit - (parseFloat(originalNetProfit) || 0);
  const monthlyRecoveredCash = recoveredProfitPerUnit * vol;

  return {
    simulatedNetProfit: Number(simNetProfit.toFixed(2)),
    simulatedMarginPercent: Number(simMarginPercent.toFixed(1)),
    recoveredProfitPerUnit: Number(recoveredProfitPerUnit.toFixed(2)),
    monthlyRecoveredCash: Number(Math.max(0, monthlyRecoveredCash).toFixed(2)),
  };
}

module.exports = {
  analyzeProductLeakage,
  calculateCatalogSummary,
  simulatePlugMargin,
};
