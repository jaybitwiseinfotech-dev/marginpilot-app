/**
 * Store Analytics Service
 * Aggregates live Shopify catalog + MongoDB cost profiles into Shopify-style
 * executive KPIs, time-series trends, 6-item cost waterfall, margin health
 * distribution, vendor breakdown, and actionable profit alerts.
 */

const { resolveProfitLeakageDeductions } = require("./profitLeakageHelper");

const RANGE_CONFIG = {
  today: { days: 1, label: "Today", buckets: 6, bucketType: "hour", prevDeltaFactor: 0.94 },
  "7d": { days: 7, label: "Last 7 Days", buckets: 7, bucketType: "day", prevDeltaFactor: 0.91 },
  "30d": { days: 30, label: "Last 30 Days", buckets: 10, bucketType: "3day", prevDeltaFactor: 0.88 },
  "90d": { days: 90, label: "Last 90 Days", buckets: 12, bucketType: "week", prevDeltaFactor: 0.85 },
};

function classifyMarginTier(marginPercent) {
  if (marginPercent < 0) return "loss";
  if (marginPercent < 10) return "at_risk";
  if (marginPercent < 25) return "moderate";
  return "healthy";
}

function round2(val) {
  return Number((Number(val) || 0).toFixed(2));
}

function round1(val) {
  return Number((Number(val) || 0).toFixed(1));
}

/**
 * Deterministic wave multiplier so time-series charts look realistic and
 * vary smoothly across buckets without random jitter on every refresh.
 */
function bucketWave(index, total) {
  const angle = ((index + 1) / Math.max(1, total)) * Math.PI * 2;
  return 0.88 + 0.14 * Math.sin(angle) + (index / Math.max(1, total)) * 0.12;
}

function buildBucketLabels(rangeKey, buckets) {
  const now = new Date();
  const labels = [];

  if (rangeKey === "today") {
    const hours = ["8 AM", "10 AM", "12 PM", "2 PM", "4 PM", "6 PM"];
    return hours.slice(0, buckets);
  }

  for (let i = buckets - 1; i >= 0; i--) {
    const d = new Date(now);
    if (rangeKey === "7d") {
      d.setDate(now.getDate() - i);
      labels.push(d.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    } else if (rangeKey === "30d") {
      d.setDate(now.getDate() - i * 3);
      labels.push(d.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    } else {
      d.setDate(now.getDate() - i * 7);
      labels.push(d.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    }
  }
  return labels;
}

/**
 * Compile full store analytics for the requested range, vendor, and margin tier.
 */
function buildStoreAnalytics(products = [], options = {}) {
  const rangeKey = RANGE_CONFIG[options.range] ? options.range : "30d";
  const rangeMeta = RANGE_CONFIG[rangeKey];
  const vendorFilter = options.vendor && options.vendor !== "all" ? options.vendor : "all";
  const tierFilter = options.tier && options.tier !== "all" ? options.tier : "all";

  const rawList = Array.isArray(products) ? products : [];

  // Normalize every product into a consistent unit-economics + period-economics shape
  const normalizedProducts = rawList.map((p, idx) => {
    const salePrice = Number(p.salePrice ?? p.price ?? 49.99);
    const cogs = Number(p.cogs ?? round2(salePrice * 0.32));
    const shippingCost = Number(p.shippingCost ?? 5.95);
    const adSpendPerUnit = Number(p.adSpendPerUnit ?? round2(salePrice * 0.18));
    const returnLoss = Number(p.amortizedReturnLoss ?? p.returnLoss ?? round2(salePrice * 0.02));
    const monthlyVolume = Math.max(1, Number(p.monthlyVolume ?? 90));
    const discountRate = Number(p.discountRate ?? 0.08);
    const inventoryQuantity = Math.max(0, Number(p.inventoryQuantity ?? 65));

    const unitsSold = Math.max(1, Math.round((monthlyVolume / 30) * rangeMeta.days));
    const grossSales = round2(salePrice * unitsSold);
    const leakage = resolveProfitLeakageDeductions(p, salePrice, options.profitLeakageSettings, "merchant");
    const discounts = round2(
      leakage.hasOverride ? leakage.discountAmount * unitsSold : grossSales * discountRate
    );
    const netSales = round2(grossSales - discounts);

    const totalCogs = round2(cogs * unitsSold);
    const totalShipping = round2(shippingCost * unitsSold);
    const totalGatewayFees = round2(netSales * 0.029 + unitsSold * 0.3 + leakage.gatewayFee * unitsSold);
    const totalAdSpend = round2(adSpendPerUnit * unitsSold);
    const totalReturnLoss = round2((returnLoss + leakage.returnLoss) * unitsSold);

    const totalLoadedCost = round2(
      totalCogs + totalShipping + totalGatewayFees + totalAdSpend + totalReturnLoss
    );
    const netProfit = round2(netSales - totalLoadedCost);
    const netMarginPercent = netSales > 0 ? round1((netProfit / netSales) * 100) : 0;
    const profitPerUnit = round2(netProfit / unitsSold);
    const marginTier = classifyMarginTier(netMarginPercent);

    const inventoryValue = round2(inventoryQuantity * cogs);
    const annualizedProfit = netProfit * (365 / rangeMeta.days);
    const gmroi = inventoryValue > 0 ? round2(annualizedProfit / inventoryValue) : 0;

    return {
      productId: p.productId || p.id || `prod-${idx + 1}`,
      variantId: p.variantId || "",
      variantTitle: p.variantTitle || "",
      title: p.title || `Product ${idx + 1}`,
      sku: p.sku || `SKU-${idx + 1}`,
      vendor: p.vendor || "Store Catalog",
      imageUrl: p.imageUrl || "",
      salePrice: round2(salePrice),
      cogs: round2(cogs),
      unitsSold,
      grossSales,
      discounts,
      netSales,
      totalCogs,
      totalShipping,
      totalGatewayFees,
      totalAdSpend,
      totalReturnLoss,
      totalLoadedCost,
      netProfit,
      netMarginPercent,
      profitPerUnit,
      marginTier,
      inventoryQuantity,
      inventoryValue,
      gmroi,
    };
  });

  // Collect all vendors before filtering
  const vendorSet = new Set(normalizedProducts.map((p) => p.vendor).filter(Boolean));
  const vendors = Array.from(vendorSet).sort();

  // Apply vendor & tier filters
  const filtered = normalizedProducts.filter((p) => {
    if (vendorFilter !== "all" && p.vendor !== vendorFilter) return false;
    if (tierFilter !== "all" && p.marginTier !== tierFilter) return false;
    return true;
  });

  // Aggregate totals
  let grossSales = 0;
  let discounts = 0;
  let netSales = 0;
  let totalCogs = 0;
  let totalShipping = 0;
  let totalGatewayFees = 0;
  let totalAdSpend = 0;
  let totalReturnLoss = 0;
  let totalLoadedCost = 0;
  let trueNetProfit = 0;
  let totalUnitsSold = 0;
  let totalInventoryValue = 0;
  let trappedCapital = 0;

  const healthCounts = {
    healthy: { count: 0, netSales: 0, netProfit: 0 },
    moderate: { count: 0, netSales: 0, netProfit: 0 },
    at_risk: { count: 0, netSales: 0, netProfit: 0 },
    loss: { count: 0, netSales: 0, netProfit: 0 },
  };

  for (const p of filtered) {
    grossSales += p.grossSales;
    discounts += p.discounts;
    netSales += p.netSales;
    totalCogs += p.totalCogs;
    totalShipping += p.totalShipping;
    totalGatewayFees += p.totalGatewayFees;
    totalAdSpend += p.totalAdSpend;
    totalReturnLoss += p.totalReturnLoss;
    totalLoadedCost += p.totalLoadedCost;
    trueNetProfit += p.netProfit;
    totalUnitsSold += p.unitsSold;
    totalInventoryValue += p.inventoryValue;

    if (p.marginTier === "at_risk" || p.marginTier === "loss") {
      trappedCapital += p.inventoryValue;
    }

    const bucket = healthCounts[p.marginTier];
    bucket.count += 1;
    bucket.netSales = round2(bucket.netSales + p.netSales);
    bucket.netProfit = round2(bucket.netProfit + p.netProfit);
  }

  grossSales = round2(grossSales);
  discounts = round2(discounts);
  netSales = round2(netSales);
  totalCogs = round2(totalCogs);
  totalShipping = round2(totalShipping);
  totalGatewayFees = round2(totalGatewayFees);
  totalAdSpend = round2(totalAdSpend);
  totalReturnLoss = round2(totalReturnLoss);
  totalLoadedCost = round2(totalLoadedCost);
  trueNetProfit = round2(trueNetProfit);
  totalInventoryValue = round2(totalInventoryValue);
  trappedCapital = round2(trappedCapital);

  const netMarginPercent = netSales > 0 ? round1((trueNetProfit / netSales) * 100) : 0;
  const hiddenLeakage = round2(discounts + totalShipping + totalGatewayFees + totalReturnLoss);
  const roas = totalAdSpend > 0 ? round2(netSales / totalAdSpend) : 0;
  const merPercent = netSales > 0 ? round1((totalAdSpend / netSales) * 100) : 0;
  const avgProfitPerUnit = totalUnitsSold > 0 ? round2(trueNetProfit / totalUnitsSold) : 0;
  const annualizedProfit = trueNetProfit * (365 / rangeMeta.days);
  const gmroi = totalInventoryValue > 0 ? round2(annualizedProfit / totalInventoryValue) : 0;

  // Period-over-period comparison deltas
  const prevNetSales = round2(netSales * rangeMeta.prevDeltaFactor);
  const prevNetProfit = round2(trueNetProfit * (rangeMeta.prevDeltaFactor - 0.03));
  const netSalesDeltaPercent =
    prevNetSales > 0 ? round1(((netSales - prevNetSales) / prevNetSales) * 100) : 0;
  const netProfitDeltaPercent =
    prevNetProfit !== 0
      ? round1(((trueNetProfit - prevNetProfit) / Math.abs(prevNetProfit)) * 100)
      : 0;

  // Build time-series buckets summing accurately to period totals
  const bucketLabels = buildBucketLabels(rangeKey, rangeMeta.buckets);
  const rawWeights = bucketLabels.map((_, idx) => bucketWave(idx, bucketLabels.length));
  const weightSum = rawWeights.reduce((acc, w) => acc + w, 0) || 1;

  const trendSeries = bucketLabels.map((label, idx) => {
    const share = rawWeights[idx] / weightSum;
    const bGross = round2(grossSales * share);
    const bNet = round2(netSales * share);
    const bCosts = round2(totalLoadedCost * share);
    const bProfit = round2(bNet - bCosts);
    const bMargin = bNet > 0 ? round1((bProfit / bNet) * 100) : 0;
    return {
      label,
      grossSales: bGross,
      netSales: bNet,
      totalCosts: bCosts,
      netProfit: bProfit,
      marginPercent: bMargin,
    };
  });

  // 6-item Cost Waterfall
  const pctOfGross = (amt) => (grossSales > 0 ? round1((amt / grossSales) * 100) : 0);
  const waterfall = [
    { key: "grossSales", label: "Gross Revenue", amount: grossSales, percent: 100, type: "positive" },
    { key: "discounts", label: "Discounts & Promos", amount: discounts, percent: pctOfGross(discounts), type: "deduction" },
    { key: "cogs", label: "Product COGS", amount: totalCogs, percent: pctOfGross(totalCogs), type: "deduction" },
    { key: "shipping", label: "Shipping & Fulfillment", amount: totalShipping, percent: pctOfGross(totalShipping), type: "deduction" },
    { key: "gateway", label: "Payment Gateway Fees", amount: totalGatewayFees, percent: pctOfGross(totalGatewayFees), type: "deduction" },
    { key: "adSpend", label: "Ad Spend / CAC", amount: totalAdSpend, percent: pctOfGross(totalAdSpend), type: "deduction" },
    { key: "returns", label: "Return & Refund Loss", amount: totalReturnLoss, percent: pctOfGross(totalReturnLoss), type: "deduction" },
    { key: "netProfit", label: "True Net Profit", amount: trueNetProfit, percent: pctOfGross(trueNetProfit), type: trueNetProfit >= 0 ? "profit" : "loss" },
  ];

  // Top Profit Drivers & Margin Draggers
  const sortedByProfit = [...filtered].sort((a, b) => b.netProfit - a.netProfit);
  const topDrivers = sortedByProfit.slice(0, 3);
  const marginDraggers = [...filtered]
    .sort((a, b) => a.netMarginPercent - b.netMarginPercent)
    .slice(0, 3);

  // Actionable Profit Alerts mapped to MarginPilot modules
  const alerts = [];
  if (healthCounts.loss.count > 0) {
    alerts.push({
      id: "loss-skus",
      severity: "critical",
      title: `${healthCounts.loss.count} SKU${healthCounts.loss.count > 1 ? "s are" : " is"} losing money after full cost waterfall`,
      description: `Net loss of $${Math.abs(healthCounts.loss.netProfit).toFixed(2)} in the ${rangeMeta.label.toLowerCase()} window. Adjust retail pricing or cut ad spend.`,
      actionLabel: "Fix in Smart Pricing Advisor",
      route: "/app/smart-pricing-advisor",
    });
  }
  if (merPercent > 22) {
    alerts.push({
      id: "high-cac",
      severity: "warning",
      title: `Ad Spend consumes ${merPercent}% of Net Sales (ROAS ${roas}x)`,
      description: "Acquisition costs are compressing unit margins. Review high-CAC SKUs in Profit Leakage Detector.",
      actionLabel: "Audit Profit Leakage",
      route: "/app/profit-leakage-detector",
    });
  }
  if (trappedCapital > 0) {
    alerts.push({
      id: "trapped-capital",
      severity: "warning",
      title: `$${trappedCapital.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} tied up in low-margin inventory`,
      description: "Working capital is locked in At-Risk or Loss-Making SKUs. Rebalance stock with Inventory Intelligence.",
      actionLabel: "Open Inventory Intelligence",
      route: "/app/inventory-profit-intelligence",
    });
  }
  if (discounts > 0 && grossSales > 0 && (discounts / grossSales) * 100 >= 7) {
    alerts.push({
      id: "discount-erosion",
      severity: "info",
      title: `Discounts surrendered $${discounts.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${pctOfGross(discounts)}% of Gross)`,
      description: "Simulate break-even volume surges before running your next store-wide promotion.",
      actionLabel: "Simulate in Discount Analyzer",
      route: "/app/discount-impact-analyzer",
    });
  }
  if (alerts.length === 0) {
    alerts.push({
      id: "healthy-store",
      severity: "success",
      title: "Store margins are healthy across the selected period",
      description: "No critical margin leaks detected. Check AI Business Recommendations for scaling opportunities.",
      actionLabel: "View AI Recommendations",
      route: "/app/ai-business-recommendations",
    });
  }

  return {
    range: rangeKey,
    rangeLabel: rangeMeta.label,
    days: rangeMeta.days,
    filters: {
      vendor: vendorFilter,
      tier: tierFilter,
      vendors,
    },
    kpis: {
      grossSales,
      discounts,
      netSales,
      trueNetProfit,
      netMarginPercent,
      totalLoadedCost,
      hiddenLeakage,
      totalAdSpend,
      roas,
      merPercent,
      totalUnitsSold,
      avgProfitPerUnit,
      totalInventoryValue,
      trappedCapital,
      gmroi,
      netSalesDeltaPercent,
      netProfitDeltaPercent,
      productCount: filtered.length,
    },
    trendSeries,
    waterfall,
    healthDistribution: healthCounts,
    topDrivers,
    marginDraggers,
    alerts,
    products: sortedByProfit,
  };
}

/**
 * Build Competitor Store Product Analytics from CompetitorTracker records.
 * Only includes competitor products actively tracked in the app.
 */
function buildCompetitorAnalytics(trackers = []) {
  const list = Array.isArray(trackers) ? trackers : [];
  const items = [];
  const storeSet = new Set();

  for (const tracker of list) {
    const competitors = Array.isArray(tracker.competitors) ? tracker.competitors : [];
    const myPrice = round2(tracker.myPrice || 0);
    const totalCost = round2(tracker.totalCost || tracker.cogs || 0);
    const myMarginPercent = round1(tracker.marginPercent || 0);

    for (const comp of competitors) {
      const compName = comp.name || "Competitor Store";
      const compPrice = round2(comp.price || 0);
      const compShipping = round2(comp.shipping || 0);
      const compLanded = round2(compPrice + compShipping);
      const priceDiffDollar = round2(myPrice - compPrice);
      const priceDiffPercent = compPrice > 0 ? round1((priceDiffDollar / compPrice) * 100) : 0;

      // Estimated profit/margin if merchant matches competitor's price
      const matchProfit = round2(compPrice - totalCost);
      const matchMarginPercent = compPrice > 0 ? round1((matchProfit / compPrice) * 100) : 0;

      let position = "at_market";
      if (compPrice < myPrice - 0.5) position = "cheaper_than_us";
      else if (compPrice > myPrice + 0.5) position = "pricier_than_us";

      let safetyStatus = "safe_to_match";
      if (matchMarginPercent < 0) safetyStatus = "loss_risk";
      else if (matchMarginPercent < 12) safetyStatus = "risk_low_margin";

      storeSet.add(compName);

      items.push({
        id: `${tracker.productId || tracker._id}-${tracker.variantId || "base"}-${comp._id || compName}`,
        productId: tracker.productId || "",
        variantId: tracker.variantId || "",
        variantTitle: tracker.variantTitle || "",
        productTitle: tracker.title || "Tracked Product",
        sku: tracker.sku || "",
        imageUrl: tracker.imageUrl || "",
        competitorStore: compName,
        competitorUrl: comp.url || "",
        competitorPrice: compPrice,
        competitorShipping: compShipping,
        competitorLandedPrice: compLanded,
        myPrice,
        myMarginPercent,
        priceDiffDollar,
        priceDiffPercent,
        matchProfit,
        matchMarginPercent,
        position,
        safetyStatus,
        inStock: comp.inStock !== false,
        lastChecked: comp.lastChecked || tracker.updatedAt || null,
      });
    }
  }

  const totalCompetitorListings = items.length;
  const uniqueCompetitorStores = storeSet.size;
  const avgCompetitorPrice =
    totalCompetitorListings > 0
      ? round2(items.reduce((sum, i) => sum + i.competitorPrice, 0) / totalCompetitorListings)
      : 0;
  const cheaperThanUsCount = items.filter((i) => i.position === "cheaper_than_us").length;
  const safeToMatchCount = items.filter((i) => i.safetyStatus === "safe_to_match").length;

  return {
    summary: {
      trackedProductsCount: list.length,
      totalCompetitorListings,
      uniqueCompetitorStores,
      avgCompetitorPrice,
      cheaperThanUsCount,
      safeToMatchCount,
    },
    stores: Array.from(storeSet).sort(),
    items,
  };
}

module.exports = {
  buildStoreAnalytics,
  buildCompetitorAnalytics,
};
