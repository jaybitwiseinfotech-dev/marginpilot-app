const StoreSettings = require("../models/StoreSettings");
const HiddenCostSettings = require("../models/HiddenCostSettings");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");
const PricingStrategySettings = require("../models/PricingStrategySettings");
const ProductCostProfile = require("../models/ProductCostProfile");
const CompetitorTracker = require("../models/CompetitorTracker");
const BusinessRecommendationState = require("../models/BusinessRecommendationState");
const { getRecentActivities } = require("./activityService");
const { resolveProfitLeakageDeductions } = require("./profitLeakageHelper");

function round2(v) {
  return Number((Number(v) || 0).toFixed(2));
}

function round1(v) {
  return Number((Number(v) || 0).toFixed(1));
}

function classifyTier(marginPercent) {
  if (marginPercent < 0) return "loss";
  if (marginPercent < 10) return "at_risk";
  if (marginPercent < 25) return "moderate";
  return "healthy";
}

/**
 * Build a dashboard summary strictly from real MongoDB app activity & saved records.
 * Never fabricates default COGS, shipping, ad spend, or unit volume for unconfigured products.
 */
async function buildDashboardSummary({
  shop,
  products = [],
  activityLimit = 30,
  activityModule = "all",
  days = 0,
}) {
  const cleanShop = String(shop || "").trim();

  const [
    storeSettings,
    hiddenCostSettings,
    profitLeakageSettings,
    pricingSettings,
    savedProfiles,
    competitorTrackers,
    recommendationStates,
    persistedActivities,
  ] = await Promise.all([
    cleanShop ? StoreSettings.findOne({ shop: cleanShop }).lean() : null,
    cleanShop ? HiddenCostSettings.findOne({ shop: cleanShop }).lean() : null,
    cleanShop ? ProfitLeakageSettings.findOne({ shop: cleanShop }).lean() : null,
    cleanShop ? PricingStrategySettings.findOne({ shop: cleanShop }).lean() : null,
    cleanShop ? ProductCostProfile.find({ shop: cleanShop }).sort({ updatedAt: -1 }).lean() : [],
    cleanShop ? CompetitorTracker.find({ shop: cleanShop }).sort({ updatedAt: -1 }).lean() : [],
    cleanShop ? BusinessRecommendationState.find({ shop: cleanShop }).lean() : [],
    cleanShop ? getRecentActivities(cleanShop, { limit: activityLimit, module: activityModule, days }) : [],
  ]);

  const targetMargin = Number(
    pricingSettings?.defaultTargetMarginPercent ?? storeSettings?.targetMarginPercent ?? 25
  );

  // Index incoming Shopify catalog items only for metadata enrichment & total catalog count
  const shopifyMap = new Map();
  const uniqueShopifyProductIds = new Set();
  if (Array.isArray(products)) {
    for (const sp of products) {
      if (sp?.productId) uniqueShopifyProductIds.add(sp.productId);
      const key = `${sp.productId || sp.id || ""}::${sp.variantId || ""}`;
      shopifyMap.set(key, sp);
      if (sp?.productId && !shopifyMap.has(`${sp.productId}::`)) {
        shopifyMap.set(`${sp.productId}::`, sp);
      }
    }
  }
  const shopifyCatalogCount = uniqueShopifyProductIds.size || (Array.isArray(products) ? products.length : 0);

  let totalGrossSales = 0;
  let totalDiscounts = 0;
  let totalNetSales = 0;
  let totalCogs = 0;
  let totalShipping = 0;
  let totalGateway = 0;
  let totalAds = 0;
  let totalReturns = 0;
  let totalLoadedCost = 0;
  let totalNetProfit = 0;
  let estimatedRecovery = 0;

  let healthyCount = 0;
  let moderateCount = 0;
  let atRiskCount = 0;
  let lossCount = 0;
  let totalCompetitorBenchmarks = 0;
  let benchmarkedProductsCount = 0;
  let undercutProductsCount = 0;
  let headroomProductsCount = 0;

  const productRows = [];
  const topRiskProducts = [];
  const topWinners = [];

  for (const prof of savedProfiles) {
    const liveMeta =
      shopifyMap.get(`${prof.productId}::${prof.variantId || ""}`) ||
      shopifyMap.get(`${prof.productId}::`);

    const salePrice = Number(prof.salePrice ?? 0);
    if (salePrice <= 0) continue;

    const cogs = Number(prof.cogs ?? 0);
    const shippingCost = Number(prof.shippingCost ?? 0);
    const baseDiscountPerUnit = Number(prof.discountPerUnit ?? 0);
    const adSpendPerUnit = Number(prof.adSpendPerUnit ?? 0);

    const gatewayRate = Number(prof.paymentGatewayRate ?? 0.029);
    const gatewayFixed = Number(prof.paymentGatewayFixed ?? 0.3);
    const baseGatewayFee = round2(salePrice * gatewayRate + gatewayFixed);

    const returnRate = Number(prof.returnRate ?? 0.06);
    const returnCostPerUnit = Number(prof.returnCostPerUnit ?? 15.0);
    const savedAmortized = Number(prof.amortizedReturnLoss);
    const baseAmortizedReturnLoss =
      prof.amortizedReturnLoss !== undefined &&
        prof.amortizedReturnLoss !== null &&
        Number.isFinite(savedAmortized) &&
        savedAmortized > 0
        ? savedAmortized
        : round2(returnRate * returnCostPerUnit);

    const hcOverride = hiddenCostSettings?.skuOverrides?.find(
      (o) => o.productId === prof.productId
    );
    const packagingCost = Math.max(
      0,
      Number(hcOverride?.packagingCost ?? prof.packagingCost ?? hiddenCostSettings?.defaultPackagingCost ?? 1.8) || 0
    );
    const handlingLabor = Math.max(
      0,
      Number(hcOverride?.handlingLabor ?? prof.handlingLabor ?? hiddenCostSettings?.defaultHandlingLabor ?? 1.2) || 0
    );
    const carrierDeficit = Math.max(
      0,
      Number(hcOverride?.carrierDeficit ?? prof.carrierDeficit ?? 0) || 0
    );

    const enrichedProf = {
      ...prof,
      variantId: prof.variantId || liveMeta?.variantId || "",
    };
    const leakage = resolveProfitLeakageDeductions(enrichedProf, salePrice, profitLeakageSettings, "merchant");
    const discountPerUnit = round2(baseDiscountPerUnit + leakage.discountAmount);
    const gatewayFee = round2(baseGatewayFee + leakage.gatewayFee);
    const amortizedReturnLoss = round2(baseAmortizedReturnLoss + leakage.returnLoss);

    const netSales = round2(Math.max(0, salePrice - discountPerUnit));
    const loadedCost = round2(
      cogs +
      packagingCost +
      handlingLabor +
      carrierDeficit +
      shippingCost +
      gatewayFee +
      adSpendPerUnit +
      amortizedReturnLoss
    );
    const netProfit = round2(salePrice - (loadedCost + discountPerUnit));
    const marginPercent = salePrice > 0 ? round1((netProfit / salePrice) * 100) : 0;

    const tier = classifyTier(marginPercent);

    totalGrossSales += salePrice;
    totalDiscounts += discountPerUnit;
    totalNetSales += netSales;
    totalCogs += cogs;
    totalShipping += shippingCost;
    totalGateway += gatewayFee;
    totalAds += adSpendPerUnit;
    totalReturns += amortizedReturnLoss;
    totalLoadedCost += loadedCost;
    totalNetProfit += netProfit;

    if (tier === "healthy") healthyCount += 1;
    else if (tier === "moderate") moderateCount += 1;
    else if (tier === "at_risk") atRiskCount += 1;
    else lossCount += 1;

    if (marginPercent < targetMargin && salePrice > 0) {
      const targetProfit = round2(salePrice * (targetMargin / 100));
      const gap = Math.max(0, round2(targetProfit - netProfit));
      estimatedRecovery += gap;
    }

    const rawComps =
      Array.isArray(prof.competitors) && prof.competitors.length > 0
        ? prof.competitors
        : prof.competitor && (prof.competitor.storeName || prof.competitor.salePrice > 0 || prof.competitor.title)
          ? [prof.competitor]
          : [];

    const normalizedComps = rawComps
      .map((c, cIdx) => {
        const cPrice = Number(c.salePrice || 0);
        if (cPrice <= 0 && !c.storeName && !c.title) return null;
        const compId = c.competitorId || `comp-${cIdx + 1}`;
        const compItemKey = `comp-${prof.productId}::${prof.variantId || ""}::${compId}`;
        const compLeakage = resolveProfitLeakageDeductions(
          { itemKey: compItemKey, productId: prof.productId, variantId: prof.variantId, competitorId: compId },
          cPrice,
          profitLeakageSettings,
          "competitor"
        );
        const cBaseCost =
          c.totalDeductions !== undefined && Number(c.totalDeductions) > 0
            ? Number(c.totalDeductions)
            : Number(c.cogs || 0) +
            Number(c.shippingCost || 0) +
            Number(c.adSpendPerUnit || 0) +
            Number(c.discountPerUnit || 0) +
            Number(c.returnLoss || 0) +
            round2(cPrice * Number(c.paymentGatewayRate ?? 0.029) + Number(c.paymentGatewayFixed ?? 0.3));
        const cCost = round2(cBaseCost + compLeakage.totalDeduction);
        const cProfit =
          !compLeakage.hasOverride && c.netProfit !== undefined && !isNaN(Number(c.netProfit))
            ? round2(c.netProfit)
            : round2(cPrice - cCost);
        const cMargin =
          !compLeakage.hasOverride && c.netMarginPercent !== undefined && !isNaN(Number(c.netMarginPercent))
            ? round1(c.netMarginPercent)
            : cPrice > 0
              ? round1((cProfit / cPrice) * 100)
              : 0;
        return {
          competitorId: c.competitorId || `comp-${cIdx + 1}`,
          storeName: c.storeName || `Competitor ${cIdx + 1}`,
          salePrice: round2(cPrice),
          netProfit: cProfit,
          netMarginPercent: cMargin,
        };
      })
      .filter(Boolean);

    let competitorMinPrice = 0;
    let competitorMaxPrice = 0;
    let competitorAvgPrice = 0;
    let competitorAvgMargin = 0;
    if (normalizedComps.length > 0) {
      benchmarkedProductsCount += 1;
      totalCompetitorBenchmarks += normalizedComps.length;
      const prices = normalizedComps.map((c) => c.salePrice).filter((v) => v > 0);
      if (prices.length > 0) {
        competitorMinPrice = Math.min(...prices);
        competitorMaxPrice = Math.max(...prices);
        competitorAvgPrice = round2(prices.reduce((a, b) => a + b, 0) / prices.length);
        if (competitorMinPrice < salePrice - 0.5) undercutProductsCount += 1;
        if (salePrice < competitorAvgPrice - 0.5) headroomProductsCount += 1;
      }
      competitorAvgMargin = round1(
        normalizedComps.reduce((a, c) => a + c.netMarginPercent, 0) / normalizedComps.length
      );
    }

    const summaryItem = {
      productId: prof.productId,
      variantId: prof.variantId || "",
      variantTitle: prof.variantTitle || "",
      title: prof.title || liveMeta?.title || "Product",
      sku: prof.sku || liveMeta?.sku || "SKU",
      imageUrl: prof.imageUrl || liveMeta?.imageUrl || "",
      salePrice: round2(salePrice),
      cogs: round2(cogs),
      netSales,
      netProfit,
      marginPercent,
      tier,
      hasSavedProfile: true,
      competitorCount: normalizedComps.length,
      competitorMinPrice,
      competitorMaxPrice,
      competitorAvgPrice,
      competitorAvgMargin,
      competitors: normalizedComps,
      updatedAt: prof.updatedAt || prof.createdAt,
    };

    productRows.push(summaryItem);
    if (tier === "loss" || tier === "at_risk") {
      topRiskProducts.push(summaryItem);
    } else if (tier === "healthy") {
      topWinners.push(summaryItem);
    }
  }

  topRiskProducts.sort((a, b) => a.netProfit - b.netProfit);
  topWinners.sort((a, b) => b.netProfit - a.netProfit);

  const netMarginPercent = totalGrossSales > 0 ? round1((totalNetProfit / totalGrossSales) * 100) : 0;

  // Setup checklist based on real DB activity
  const setupChecklist = [
    {
      id: "catalog-synced",
      title: "Connect Shopify catalog",
      description:
        shopifyCatalogCount > 0
          ? `${shopifyCatalogCount} product${shopifyCatalogCount === 1 ? "" : "s"} available from your Shopify store.`
          : "Sync your Shopify store products to calculate real margins.",
      completed: shopifyCatalogCount > 0 || savedProfiles.length > 0,
      actionLabel: "Open Profit Calculator",
      route: "/app",
    },
    {
      id: "cost-profiles",
      title: "Save product COGS & cost profiles",
      description:
        savedProfiles.length > 0
          ? `${savedProfiles.length} product cost profile${savedProfiles.length === 1 ? "" : "s"} saved in MarginPilot.`
          : "Save at least one product's COGS, shipping, and ad spend for accurate tracking.",
      completed: savedProfiles.length > 0,
      actionLabel: "Configure Costs",
      route: "/app",
    },
    {
      id: "hidden-costs",
      title: "Configure hidden cost & fulfillment rules",
      description: hiddenCostSettings
        ? "Packaging, handling labor, carrier deficit, and return defaults are active."
        : "Set default packaging, carrier deficit, and return rates to catch silent margin leaks.",
      completed: Boolean(hiddenCostSettings),
      actionLabel: "Set Hidden Costs",
      route: "/app/hidden-cost-detector",
    },
    {
      id: "pricing-strategy",
      title: "Set target margin & pricing strategy",
      description: pricingSettings
        ? `Target margin set to ${targetMargin}% with smart pricing guardrails.`
        : "Define your target net margin % so Smart Pricing Advisor can recommend prices.",
      completed: Boolean(pricingSettings),
      actionLabel: "Set Pricing Rules",
      route: "/app/smart-pricing-advisor",
    },
    {
      id: "competitor-tracking",
      title: "Track competitor prices",
      description:
        totalCompetitorBenchmarks > 0
          ? `Monitoring ${totalCompetitorBenchmarks} competitor store${totalCompetitorBenchmarks === 1 ? "" : "s"} across ${benchmarkedProductsCount} product${benchmarkedProductsCount === 1 ? "" : "s"}.`
          : competitorTrackers.length > 0
            ? `Monitoring ${competitorTrackers.length} product${competitorTrackers.length === 1 ? "" : "s"} against market competitors.`
            : "Add competitor URLs or prices to benchmark your store pricing.",
      completed: totalCompetitorBenchmarks > 0 || competitorTrackers.length > 0,
      actionLabel: "Track Competitors",
      route: "/app/competitor-price-intelligence",
    },
  ];

  // Priority actionable alerts based on real saved profiles
  const alerts = [];
  if (savedProfiles.length === 0) {
    alerts.push({
      id: "no-saved-profiles",
      severity: "info",
      title: "No saved product cost profiles yet",
      description: "Save your real supplier COGS and shipping costs in AI Profit Calculator to populate dashboard profit metrics.",
      actionLabel: "Open Calculator",
      route: "/app",
    });
  } else {
    if (lossCount > 0) {
      alerts.push({
        id: "loss-skus",
        severity: "critical",
        title: `${lossCount} saved product${lossCount === 1 ? " is" : "s are"} losing money after full costs`,
        description: "Review negative-margin SKUs in Smart Pricing Advisor or Hidden Cost Detector.",
        actionLabel: "Fix Pricing",
        route: "/app/smart-pricing-advisor",
      });
    }
    if (atRiskCount > 0) {
      alerts.push({
        id: "at-risk-skus",
        severity: "warning",
        title: `${atRiskCount} saved product${atRiskCount === 1 ? " has" : "s have"} thin margins (<10%)`,
        description: "Discounts or ad spend spikes can push these items into net loss.",
        actionLabel: "Audit Leakage",
        route: "/app/profit-leakage-detector",
      });
    }
    if (undercutProductsCount > 0) {
      alerts.push({
        id: "competitor-undercut",
        severity: "warning",
        title: `${undercutProductsCount} product${undercutProductsCount === 1 ? " is" : "s are"} priced above lowest tracked competitor`,
        description: "Review rival store pricing and unit economics in Competitor Price Intelligence.",
        actionLabel: "Compare Competitors",
        route: "/app/competitor-price-intelligence",
      });
    }
    if (headroomProductsCount > 0) {
      alerts.push({
        id: "competitor-headroom",
        severity: "info",
        title: `${headroomProductsCount} product${headroomProductsCount === 1 ? " has" : "s have"} price-raise headroom below competitor average`,
        description: "You can test higher retail prices in Smart Pricing Advisor while staying competitive.",
        actionLabel: "Optimize Prices",
        route: "/app/smart-pricing-advisor",
      });
    }
    if (alerts.length === 0) {
      alerts.push({
        id: "all-healthy",
        severity: "success",
        title: "All profiled products are operating at healthy margins",
        description: "Explore AI Business Recommendations to scale your highest-margin winners.",
        actionLabel: "View Recommendations",
        route: "/app/ai-business-recommendations",
      });
    }
  }

  // Synthesize historical activity from DB records if AppActivity log is empty so far
  let activities = persistedActivities;
  if ((!activities || activities.length === 0) && (activityModule === "all" || !activityModule)) {
    const bootstrapped = [];
    for (const prof of savedProfiles.slice(0, 5)) {
      bootstrapped.push({
        _id: `boot-prof-${prof._id}`,
        module: "profit-calculator",
        moduleLabel: "AI Profit Calculator",
        action: "profile_saved",
        title: `Cost profile saved for ${prof.title}`,
        description: `Sale $${round2(prof.salePrice)} · COGS $${round2(prof.cogs)}`,
        severity: "success",
        route: "/app",
        createdAt: prof.updatedAt || prof.createdAt,
      });
    }
    if (hiddenCostSettings) {
      bootstrapped.push({
        _id: `boot-hc-${hiddenCostSettings._id}`,
        module: "hidden-costs",
        moduleLabel: "Hidden Cost Detector",
        action: "settings_updated",
        title: "Hidden cost rules configured",
        description: `Packaging $${round2(hiddenCostSettings.defaultPackagingCost)} · Carrier deficit $${round2(hiddenCostSettings.defaultCarrierDeficit)}`,
        severity: "info",
        route: "/app/hidden-cost-detector",
        createdAt: hiddenCostSettings.updatedAt || hiddenCostSettings.createdAt,
      });
    }
    if (pricingSettings) {
      bootstrapped.push({
        _id: `boot-ps-${pricingSettings._id}`,
        module: "pricing-advisor",
        moduleLabel: "Smart Pricing Advisor",
        action: "strategy_updated",
        title: "Pricing strategy configured",
        description: `Target net margin: ${pricingSettings.defaultTargetMarginPercent ?? 25}%`,
        severity: "info",
        route: "/app/smart-pricing-advisor",
        createdAt: pricingSettings.updatedAt || pricingSettings.createdAt,
      });
    }
    for (const ct of competitorTrackers.slice(0, 3)) {
      bootstrapped.push({
        _id: `boot-ct-${ct._id}`,
        module: "competitor-intelligence",
        moduleLabel: "Competitor Intelligence",
        action: "competitor_tracked",
        title: `Tracking competitor pricing for ${ct.title || "Product"}`,
        description: `${Array.isArray(ct.competitors) ? ct.competitors.length : 0} competitor(s) monitored`,
        severity: "info",
        route: "/app/competitor-price-intelligence",
        createdAt: ct.updatedAt || ct.createdAt,
      });
    }
    bootstrapped.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    activities = bootstrapped.slice(0, activityLimit);
  }

  const completedRecs = recommendationStates.filter((r) => r.status === "done").length;

  return {
    shop: cleanShop,
    syncedAt: new Date().toISOString(),
    kpis: {
      grossSales: round2(totalGrossSales),
      discounts: round2(totalDiscounts),
      netSales: round2(totalNetSales),
      cogs: round2(totalCogs),
      shipping: round2(totalShipping),
      gateway: round2(totalGateway),
      ads: round2(totalAds),
      returns: round2(totalReturns),
      totalLoadedCost: round2(totalLoadedCost),
      netProfit: round2(totalNetProfit),
      netMarginPercent,
      estimatedRecovery: round2(estimatedRecovery),
      totalProductsTracked: productRows.length,
      shopifyCatalogCount,
      savedProfilesCount: savedProfiles.length,
      competitorTrackersCount: Math.max(totalCompetitorBenchmarks, competitorTrackers.length),
      competitorBenchmarksCount: totalCompetitorBenchmarks,
      benchmarkedProductsCount,
      completedRecommendationsCount: completedRecs,
      hasHiddenCostSettings: Boolean(hiddenCostSettings),
      hasPricingSettings: Boolean(pricingSettings),
      healthyCount,
      moderateCount,
      atRiskCount,
      lossCount,
      targetMarginPercent: targetMargin,
    },
    productRows,
    setupChecklist,
    alerts,
    topRiskProducts: topRiskProducts.slice(0, 5),
    topWinners: topWinners.slice(0, 5),
    activities,
  };
}

module.exports = {
  buildDashboardSummary,
};
