/**
 * Centralized feature & limit entitlements per MarginPilot billing tier.
 * Tiers: "free" | "starter" | "essential" | "professional"
 */
export function getPlanEntitlements(activePlanKey = "free") {
  const plan = String(activePlanKey || "free").toLowerCase();
  const isFree = plan === "free";
  const isStarter = plan === "starter";
  const isEssential = plan === "essential";
  const isPro = plan === "professional";
  const isPaidPlus = isEssential || isPro;

  const allowedPeriods = isFree
    ? ["today"]
    : isStarter
      ? ["today", "yesterday", "7d"]
      : isEssential
        ? ["today", "yesterday", "7d", "30d"]
        : ["today", "yesterday", "7d", "30d", "90d", "year", "all", "custom"];

  const allowedReportCadences = isFree
    ? ["daily"]
    : isStarter || isEssential
      ? ["daily", "weekly"]
      : ["daily", "weekly", "monthly"];

  const productLimit = isFree ? 2 : isStarter ? 5 : isEssential ? 15 : Infinity;
  const maxUnitsSold = isFree ? 5 : isStarter ? 10 : isEssential ? 20 : Infinity;

  return {
    plan,
    isFree,
    isStarter,
    isEssential,
    isPro,
    isPaidPlus,
    allowedPeriods,
    defaultPeriod: isFree ? "today" : isStarter ? "7d" : "30d",
    allowedReportCadences,
    productLimit,
    maxUnitsSold,

    // Dashboard
    lockDashboardSummaryBoxes: isFree,
    lockDashboardHeroKpis: isFree,
    lockDashboardCostBreakdown: isFree || isStarter,
    lockDashboardLiveActivity: !isPro,

    // Analytics
    lockAnalyticsTrend: isFree || isStarter,
    lockAnalyticsWaterfall: isFree,
    lockAnalyticsHealthAlerts: !isPro,

    // Real-Time Summary Boxes (Smart Pricing, Profit Calculator, Hidden Cost)
    lockRealTimeSummaryBoxes: isFree || isStarter,
    lockProfitCalcSummaryBoxes: isFree || isStarter,
    lockHiddenCostSummaryBoxes: isFree || isStarter,

    // Comparison & Leakage Distribution
    lockComparisonSection: isFree || isStarter,
    lockLeakageDistribution: isFree || isStarter,

    // Product Profitability Ranking
    lockRankingTiers: isFree,
    lockRankingMarketingDrag: !isPro,

    // Discount Impact Analyzer
    lockDiscountKpiBoxes: isFree,
    lockDiscountCustomInput: isFree || isStarter,
    lockDiscountSalesWinners: !isPro,

    // Supplier Cost Tracker
    lockSupplierCustomHike: isFree || isStarter,

    // Automated Profit Reports
    lockReportsKpiBoxes: isFree,
    lockReportsTrend: isFree || isStarter,
    lockReportsDrivers: !isPro,

    // Competitor Price Intelligence
    lockCompetitorIntelPage: isFree,
    lockCompetitorEditButton: isFree || isStarter,
    lockCompetitorDeepDiveSummary: isFree || isStarter,
    lockCompetitorRivalCard: isFree || isStarter,
    lockCompetitorVarianceAndTakeaway: !isPro,

    // AI Sales Forecasting & AI Business Recommendations
    lockSalesForecastingPage: isFree || isStarter,
    lockBusinessRecommendPage: !isPro,

    // Inventory Profit Intelligence
    lockInventoryIntelPage: isFree || isStarter,
  };
}

export function applyProductLimit(list, limit) {
  if (!Array.isArray(list)) return [];
  if (!Number.isFinite(limit)) return list;
  return list.slice(0, limit);
}

export function applyUnitCap(list, maxUnits, limit) {
  const sliced = applyProductLimit(list, limit);
  if (!Number.isFinite(maxUnits)) return sliced;
  return sliced.map((item) => ({
    ...item,
    unitsSold: Math.min(Number(item.unitsSold || 0), maxUnits),
  }));
}
