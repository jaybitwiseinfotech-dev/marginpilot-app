/**
 * Product Profitability Ranking Service
 * Ranks store products from most profitable to least profitable based on true net profit.
 * Incorporates all deducted costs: COGS, shipping, payment gateway, ad spend, discounts, and returns.
 */

function determineProfitTier(netProfit, netMarginPercent) {
  if (netProfit <= 0 || netMarginPercent < 0) {
    return {
      tier: "BLEEDER",
      label: "Profit Bleeder",
      badgeTone: "critical",
      strategy: "Margin Drag - Needs Action",
      recommendedAction: "Urgent: Increase price via Smart Pricing Advisor or halt unprofitable discounting.",
      marketingAction: "Pause or reduce ad spend immediately.",
      priorityLevel: 1, // Urgent
    };
  }
  if (netMarginPercent >= 30) {
    return {
      tier: "STAR",
      label: "Star Product",
      badgeTone: "success",
      strategy: "High Margin Engine",
      recommendedAction: "Scale marketing and allocate ad budget to drive high-margin volume.",
      marketingAction: "Scale Facebook & Google Ads aggressively.",
      priorityLevel: 4, // Growth opportunity
    };
  }
  if (netMarginPercent >= 15) {
    return {
      tier: "HEALTHY",
      label: "Healthy Margin",
      badgeTone: "info",
      strategy: "Stable Cash Generator",
      recommendedAction: "Maintain stable pricing. Keep supplier costs and fulfillment in check.",
      marketingAction: "Maintain steady promotional presence.",
      priorityLevel: 3,
    };
  }
  return {
    tier: "LOW_MARGIN",
    label: "Low Margin",
    badgeTone: "warning",
    strategy: "Vulnerable Margin",
    recommendedAction: "Thin margins susceptible to fee or shipping increases. Audit hidden costs.",
    marketingAction: "Limit discounts and avoid high-CAC marketing campaigns.",
    priorityLevel: 2,
  };
}

/**
 * Normalizes and processes product profit metrics
 */
function processProductForRanking(product, index = 0, defaultVolume = 30) {
  const salePrice = Number(parseFloat(product.salePrice || 0).toFixed(2));
  const cogs = Number(parseFloat(product.cogs || 0).toFixed(2));
  const packagingCost = Number(parseFloat(product.packagingCost ?? 1.80).toFixed(2));
  const handlingLabor = Number(parseFloat(product.handlingLabor ?? 1.20).toFixed(2));
  const carrierDeficit = Number(parseFloat(product.carrierDeficit ?? 0).toFixed(2));
  const shippingCost = Number(parseFloat(product.shippingCost || 0).toFixed(2));
  const adSpendPerUnit = Number(parseFloat(product.adSpendPerUnit || 0).toFixed(2));
  const discountPerUnit = Number(parseFloat(product.discountPerUnit || 0).toFixed(2));

  // Calculate gateway fee consistently with Smart Pricing Advisor & Competitor Price Intelligence
  const rate = product.gatewayRate !== undefined ? product.gatewayRate : (product.paymentGatewayRate !== undefined ? product.paymentGatewayRate : 0.029);
  const fixed = product.gatewayFixed !== undefined ? product.gatewayFixed : (product.paymentGatewayFixed !== undefined ? product.paymentGatewayFixed : 0.30);
  const gatewayFee = salePrice > 0 ? Number((salePrice * rate + fixed).toFixed(2)) : 0;

  // Calculate or retrieve amortized return loss
  let returnLoss = product.amortizedReturnLoss;
  if (returnLoss === undefined || returnLoss === null || isNaN(returnLoss) || Number(returnLoss) <= 0) {
    const retRate = product.returnRate !== undefined ? product.returnRate : 0.06;
    const retCost = product.returnCostPerUnit !== undefined ? product.returnCostPerUnit : 15.0;
    returnLoss = Number((retRate * retCost).toFixed(2));
  } else {
    returnLoss = Number(parseFloat(returnLoss).toFixed(2));
  }

  // Total deductions
  const totalCost = Number(
    (cogs + packagingCost + handlingLabor + carrierDeficit + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2)
  );

  // Net Profit & Margin
  const netProfit = Number((salePrice - totalCost).toFixed(2));
  const netMarginPercent = salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

  const monthlyVolume = product.monthlySalesVolume || defaultVolume;
  const totalMonthlyProfit = Number((netProfit * monthlyVolume).toFixed(2));
  const totalMonthlyRevenue = Number((salePrice * monthlyVolume).toFixed(2));

  const tierInfo = determineProfitTier(netProfit, netMarginPercent);

  return {
    productId: product.productId || `prod-${index}`,
    variantId: product.variantId || "",
    title: product.title || "Untitled Product",
    sku: product.sku || "N/A",
    imageUrl: product.imageUrl || "",
    salePrice,
    cogs,
    shippingCost,
    gatewayFee,
    adSpendPerUnit,
    discountPerUnit,
    returnLoss,
    totalCost,
    netProfit,
    netMarginPercent,
    monthlyVolume,
    totalMonthlyProfit,
    totalMonthlyRevenue,
    tier: tierInfo.tier,
    tierLabel: tierInfo.label,
    badgeTone: tierInfo.badgeTone,
    strategy: tierInfo.strategy,
    recommendedAction: tierInfo.recommendedAction,
    marketingAction: tierInfo.marketingAction,
    priorityLevel: tierInfo.priorityLevel,
    updatedAt: product.updatedAt || new Date().toISOString(),
  };
}

/**
 * Ranks, filters, and summarizes products
 */
function rankProducts(productList = [], options = {}) {
  const {
    sortBy = "profit_desc",
    tierFilter = "ALL",
    search = "",
    minMargin = null,
    maxMargin = null,
  } = options;

  // Process all products
  let processed = productList.map((p, idx) => processProductForRanking(p, idx));

  // Filter out mock SKUs if any exist
  processed = processed.filter(
    (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
  );

  // Search filter
  if (search && search.trim() !== "") {
    const term = search.trim().toLowerCase();
    processed = processed.filter(
      (p) =>
        (p.title && p.title.toLowerCase().includes(term)) ||
        (p.sku && p.sku.toLowerCase().includes(term))
    );
  }

  // Tier filter
  if (tierFilter && tierFilter !== "ALL") {
    processed = processed.filter((p) => p.tier === tierFilter);
  }

  // Margin filters
  if (minMargin !== null && !isNaN(minMargin)) {
    processed = processed.filter((p) => p.netMarginPercent >= Number(minMargin));
  }
  if (maxMargin !== null && !isNaN(maxMargin)) {
    processed = processed.filter((p) => p.netMarginPercent <= Number(maxMargin));
  }

  // Sorting
  processed.sort((a, b) => {
    switch (sortBy) {
      case "profit_asc":
        return a.netProfit - b.netProfit;
      case "margin_desc":
        return b.netMarginPercent - a.netMarginPercent;
      case "margin_asc":
        return a.netMarginPercent - b.netMarginPercent;
      case "monthly_profit_desc":
        return b.totalMonthlyProfit - a.totalMonthlyProfit;
      case "monthly_profit_asc":
        return a.totalMonthlyProfit - b.totalMonthlyProfit;
      case "price_desc":
        return b.salePrice - a.salePrice;
      case "price_asc":
        return a.salePrice - b.salePrice;
      case "profit_desc":
      default:
        return b.netProfit - a.netProfit;
    }
  });

  // Assign sequential dynamic rankings (#1, #2, #3...)
  const rankedItems = processed.map((item, index) => ({
    rank: index + 1,
    ...item,
  }));

  // Calculate summary metrics across all processed products
  const totalProducts = rankedItems.length;
  let totalProfitSum = 0;
  let totalMarginSum = 0;
  let totalMonthlyProfitSum = 0;
  let starCount = 0;
  let healthyCount = 0;
  let lowMarginCount = 0;
  let bleederCount = 0;

  rankedItems.forEach((item) => {
    totalProfitSum += item.netProfit;
    totalMarginSum += item.netMarginPercent;
    totalMonthlyProfitSum += item.totalMonthlyProfit;
    if (item.tier === "STAR") starCount++;
    else if (item.tier === "HEALTHY") healthyCount++;
    else if (item.tier === "LOW_MARGIN") lowMarginCount++;
    else if (item.tier === "BLEEDER") bleederCount++;
  });

  const avgMargin = totalProducts > 0 ? Number((totalMarginSum / totalProducts).toFixed(1)) : 0;
  const avgProfit = totalProducts > 0 ? Number((totalProfitSum / totalProducts).toFixed(2)) : 0;

  // Best performer & worst performer
  const sortedByProfit = [...rankedItems].sort((a, b) => b.netProfit - a.netProfit);
  const topProfitDriver = sortedByProfit.length > 0 ? sortedByProfit[0] : null;
  const biggestDragger = sortedByProfit.length > 0 ? sortedByProfit[sortedByProfit.length - 1] : null;

  return {
    summary: {
      totalProducts,
      avgMargin,
      avgProfit,
      totalMonthlyProfit: Number(totalMonthlyProfitSum.toFixed(2)),
      starCount,
      healthyCount,
      lowMarginCount,
      bleederCount,
      marginDraggersCount: bleederCount + lowMarginCount,
      topProfitDriver: topProfitDriver
        ? {
            title: topProfitDriver.title,
            sku: topProfitDriver.sku,
            netProfit: topProfitDriver.netProfit,
            netMarginPercent: topProfitDriver.netMarginPercent,
            imageUrl: topProfitDriver.imageUrl,
          }
        : null,
      biggestDragger: biggestDragger
        ? {
            title: biggestDragger.title,
            sku: biggestDragger.sku,
            netProfit: biggestDragger.netProfit,
            netMarginPercent: biggestDragger.netMarginPercent,
            imageUrl: biggestDragger.imageUrl,
          }
        : null,
    },
    rankings: rankedItems,
  };
}

module.exports = {
  determineProfitTier,
  processProductForRanking,
  rankProducts,
};
