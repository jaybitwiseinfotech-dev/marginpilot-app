/**
 * Discount Impact Calculation Service
 * MarginPilot AI — Module Group B #8: Discount Impact Analyzer
 * Evaluates proposed discounts, coupons, and markdowns against real margin before they run.
 */

/**
 * Calculates discount impact on an individual product profile
 * @param {Object} product - Product profile data
 * @param {Object} options - Simulation options (discountPercent, discountDollar, targetMargin)
 */
function analyzeProductDiscount(product, options = {}, index = 0) {
  const regularPrice = Math.max(0.01, parseFloat(product.salePrice) || 50.0);
  const cogs = Math.max(0, parseFloat(product.cogs) || 15.0);
  const packagingCost = Math.max(0, parseFloat(product.packagingCost ?? 1.8) || 0);
  const handlingLabor = Math.max(0, parseFloat(product.handlingLabor ?? 1.2) || 0);
  const carrierDeficit = Math.max(0, parseFloat(product.carrierDeficit ?? 0) || 0);
  const shippingCost = Math.max(0, parseFloat(product.shippingCost) || 0);
  const adSpendPerUnit = Math.max(0, parseFloat(product.adSpendPerUnit) || 0);
  const discountPerUnit = Math.max(0, parseFloat(product.discountPerUnit) || 0);

  // Gateway parameters
  const gatewayRate = parseFloat(product.gatewayRate ?? product.paymentGatewayRate ?? 0.029);
  const gatewayFixed = parseFloat(product.gatewayFixed ?? product.paymentGatewayFixed ?? 0.30);
  const regularGatewayFee = Number(((regularPrice * gatewayRate) + gatewayFixed).toFixed(2));

  // Return loss
  const returnRate = Math.max(0, parseFloat(product.returnRate ?? 0.06) || 0);
  const returnCostPerUnit = Math.max(0, parseFloat(product.returnCost ?? product.returnCostPerUnit ?? 15.0) || 0);
  const savedAmortized = parseFloat(product.amortizedReturnLoss);
  const returnLoss = !isNaN(savedAmortized) && savedAmortized > 0
    ? savedAmortized
    : Number((returnRate * returnCostPerUnit).toFixed(2));

  // Monthly volume
  const monthlyVolume = Math.max(1, parseInt(product.monthlyVolume, 10) || Math.max(20, Math.round(150 - index * 12)));

  // Regular baseline loaded cost & profit
  const regularLoadedCost = Number(
    (cogs + packagingCost + handlingLabor + carrierDeficit + shippingCost + regularGatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2)
  );
  const regularNetProfit = Number((regularPrice - regularLoadedCost).toFixed(2));
  const regularNetMargin = regularPrice > 0 ? Number(((regularNetProfit / regularPrice) * 100).toFixed(1)) : 0;

  // Determine discount amount
  let discountPercent = options.discountPercent !== undefined ? parseFloat(options.discountPercent) : 15.0;
  let discountAmount = 0;

  if (options.discountDollar !== undefined && options.discountDollar > 0) {
    discountAmount = parseFloat(options.discountDollar);
    discountPercent = regularPrice > 0 ? Number(((discountAmount / regularPrice) * 100).toFixed(1)) : 0;
  } else {
    discountAmount = Number(((regularPrice * discountPercent) / 100).toFixed(2));
  }

  // Discounted selling price
  const discountedPrice = Math.max(0, Number((regularPrice - discountAmount).toFixed(2)));

  // Post-discount payment processor fee (lower because transaction gross is lower)
  const discountedGatewayFee = discountedPrice > 0 ? Number(((discountedPrice * gatewayRate) + gatewayFixed).toFixed(2)) : 0;

  // Post-discount loaded cost
  const discountedLoadedCost = Number((cogs + shippingCost + discountedGatewayFee + adSpendPerUnit + returnLoss).toFixed(2));

  // Post-discount net profit per unit
  const discountedNetProfit = Number((discountedPrice - discountedLoadedCost).toFixed(2));
  const discountedNetMargin = discountedPrice > 0 ? Number(((discountedNetProfit / discountedPrice) * 100).toFixed(1)) : 0;

  // Sacrificed profit per unit & percentage of baseline profit wiped out
  const profitSacrificedPerUnit = Number((regularNetProfit - discountedNetProfit).toFixed(2));
  const profitErosionPercent = regularNetProfit > 0 ? Number(((profitSacrificedPerUnit / regularNetProfit) * 100).toFixed(1)) : 100;

  // Monthly dollar impact at current volume
  const monthlyBaselineProfit = Number((regularNetProfit * monthlyVolume).toFixed(2));
  const monthlyDiscountedProfit = Number((discountedNetProfit * monthlyVolume).toFixed(2));
  const monthlyProfitLoss = Number((monthlyBaselineProfit - monthlyDiscountedProfit).toFixed(2));

  // Break-even volume surge needed to match baseline total dollar profit
  let breakEvenVolumeSurgePercent = null;
  let breakEvenUnitsNeeded = null;

  if (discountedNetProfit > 0) {
    breakEvenVolumeSurgePercent = Number((((regularNetProfit / discountedNetProfit) - 1) * 100).toFixed(1));
    breakEvenUnitsNeeded = Math.ceil(monthlyBaselineProfit / discountedNetProfit);
  } else {
    breakEvenVolumeSurgePercent = -1; // Impossible / negative margin
    breakEvenUnitsNeeded = null;
  }

  // Maximum Safe Discount Floor (where unit profit hits $0.00)
  // 0 = P_disc - (COGS + Ship + P_disc * rate + fixed + Ad + Ret)
  // P_disc * (1 - rate) = COGS + Ship + fixed + Ad + Ret
  const fixedOverheadWithoutRate = cogs + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
  const breakEvenPrice = Number((fixedOverheadWithoutRate / (1 - gatewayRate)).toFixed(2));
  const maxSafeDiscountAmount = Math.max(0, Number((regularPrice - breakEvenPrice).toFixed(2)));
  const maxSafeDiscountPercent = regularPrice > 0 ? Math.max(0, Number(((maxSafeDiscountAmount / regularPrice) * 100).toFixed(1))) : 0;

  // Safety Classification
  let safetyTier = "SAFE";
  let safetyLabel = "Profitable & Safe";
  let safetyTone = "success";
  let recommendation = `Proposed ${discountPercent}% discount preserves healthy margins.`;

  if (discountedNetProfit <= 0 || discountedNetMargin < 5) {
    safetyTier = "DANGER_BLEED";
    safetyLabel = "Cash Bleed / Critical";
    safetyTone = "critical";
    recommendation = `Dangerous discount! Wipes out ${profitErosionPercent}% of profit. Cap discount at max ${maxSafeDiscountPercent}%.`;
  } else if (discountedNetMargin < 15) {
    safetyTier = "MARGIN_SQUEEZE";
    safetyLabel = "Margin Squeeze";
    safetyTone = "warning";
    recommendation = `Tight margin squeeze. Requires +${breakEvenVolumeSurgePercent}% unit volume surge to break even on profit dollars.`;
  }

  return {
    productId: product.productId || `prod-${index}`,
    title: product.title || "Untitled Product",
    sku: product.sku || "N/A",
    imageUrl: product.imageUrl || "",
    storeName: product.storeName || "",
    regularPrice,
    cogs,
    shippingCost,
    gatewayFee: regularGatewayFee,
    discountedGatewayFee,
    adSpendPerUnit,
    returnRate,
    returnCostPerUnit,
    returnLoss,
    monthlyVolume,
    regularLoadedCost,
    regularNetProfit,
    regularNetMargin,
    discountPercent,
    discountAmount,
    discountedPrice,
    discountedLoadedCost,
    discountedNetProfit,
    discountedNetMargin,
    profitSacrificedPerUnit,
    profitErosionPercent,
    monthlyBaselineProfit,
    monthlyDiscountedProfit,
    monthlyProfitLoss,
    breakEvenVolumeSurgePercent,
    breakEvenUnitsNeeded,
    maxSafeDiscountAmount,
    maxSafeDiscountPercent,
    safetyTier,
    safetyLabel,
    safetyTone,
    recommendation,
  };
}

/**
 * Evaluates entire catalog under a simulated discount scenario
 */
function analyzeCatalogDiscount(catalog = [], options = {}) {
  const analyzed = catalog.map((p, idx) => analyzeProductDiscount(p, options, idx));

  let totalBaselineProfit = 0;
  let totalDiscountedProfit = 0;
  let totalMonthlyLoss = 0;
  let dangerBleedCount = 0;
  let marginSqueezeCount = 0;
  let safeCount = 0;
  let sumMaxSafeDiscount = 0;

  analyzed.forEach((item) => {
    totalBaselineProfit += item.monthlyBaselineProfit;
    totalDiscountedProfit += item.monthlyDiscountedProfit;
    totalMonthlyLoss += item.monthlyProfitLoss;
    sumMaxSafeDiscount += item.maxSafeDiscountPercent;

    if (item.safetyTier === "DANGER_BLEED") dangerBleedCount++;
    else if (item.safetyTier === "MARGIN_SQUEEZE") marginSqueezeCount++;
    else safeCount++;
  });

  const count = analyzed.length || 1;
  const avgMaxSafeDiscount = Number((sumMaxSafeDiscount / count).toFixed(1));
  const overallProfitErosionPercent = totalBaselineProfit > 0 ? Number(((totalMonthlyLoss / totalBaselineProfit) * 100).toFixed(1)) : 0;
  const avgVolumeSurgeNeeded = totalDiscountedProfit > 0 ? Number((((totalBaselineProfit / totalDiscountedProfit) - 1) * 100).toFixed(1)) : -1;

  return {
    summary: {
      totalProducts: analyzed.length,
      simulatedDiscountPercent: options.discountPercent || 15.0,
      totalBaselineMonthlyProfit: Math.round(totalBaselineProfit),
      totalDiscountedMonthlyProfit: Math.round(totalDiscountedProfit),
      totalMonthlyProfitLoss: Math.round(totalMonthlyLoss),
      overallProfitErosionPercent,
      avgMaxSafeDiscount,
      avgVolumeSurgeNeeded,
      dangerBleedCount,
      marginSqueezeCount,
      safeCount,
    },
    products: analyzed,
  };
}

module.exports = {
  analyzeProductDiscount,
  analyzeCatalogDiscount,
};
