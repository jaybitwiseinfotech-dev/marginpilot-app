/**
 * Smart Pricing Advisor Calculation Service
 * Recommends the optimal selling price based on fully loaded costs and target margins.
 * Balances internal margin goals against external competitor market pricing (Feature 4).
 */

const TIMING_DURATION_MAP = {
  "24h": { label: "Today (24h)", value: "24h", ms: 24 * 60 * 60 * 1000 },
  "7d": { label: "Last 7 Days", value: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
  "30d": { label: "Last 30 Days", value: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
  "90d": { label: "Last 90 Days", value: "90d", ms: 90 * 24 * 60 * 60 * 1000 },
  all: { label: "All Time", value: "all", ms: 0 },
};

function computeDurationMetrics({
  timingRange = "30d",
  savedHistory = [],
  timingSessions = [],
  lastSavedAt = "",
  fallbackSalePrice = 0,
  fallbackProfit = 0,
  fallbackMargin = 0,
  nowMs = Date.now(),
}) {
  const rangeOpt = TIMING_DURATION_MAP[timingRange] || TIMING_DURATION_MAP["30d"];
  const cutoffMs = rangeOpt.ms > 0 ? nowMs - rangeOpt.ms : 0;

  const filteredHistory = (Array.isArray(savedHistory) ? savedHistory : [])
    .filter((entry) => {
      if (cutoffMs <= 0 || !entry?.savedAt) return true;
      const ts = new Date(entry.savedAt).getTime();
      return !Number.isNaN(ts) && ts >= cutoffMs;
    })
    .slice()
    .sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());

  const filteredSessions = (Array.isArray(timingSessions) ? timingSessions : [])
    .filter((sess) => {
      if (!sess?.endTime) return false;
      const ts = new Date(sess.endTime).getTime();
      return !Number.isNaN(ts) && (cutoffMs <= 0 || ts >= cutoffMs);
    })
    .slice()
    .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());

  const points = [];
  for (const h of filteredHistory) {
    points.push({
      ts: new Date(h.savedAt).getTime() || 0,
      profit: Number(h.netProfit || 0),
      margin: Number(h.netMarginPercent || 0),
    });
  }
  for (const s of filteredSessions) {
    points.push({
      ts: new Date(s.endTime).getTime() || 0,
      profit: Number(s.endProfit ?? 0),
      margin: Number(s.endMargin ?? 0),
    });
  }

  if (points.length === 0 && lastSavedAt && Number(fallbackSalePrice) > 0) {
    const lastTs = new Date(lastSavedAt).getTime();
    if (cutoffMs <= 0 || Number.isNaN(lastTs) || lastTs >= cutoffMs) {
      points.push({
        ts: Number.isNaN(lastTs) ? nowMs : lastTs,
        profit: Number(fallbackProfit || 0),
        margin: Number(fallbackMargin || 0),
      });
    }
  }

  points.sort((a, b) => b.ts - a.ts);

  const recordCount = points.length;
  const totalProfitGenerated = points.reduce((sum, p) => sum + p.profit, 0);
  const avgProfit = recordCount > 0 ? totalProfitGenerated / recordCount : 0;
  const avgMargin = recordCount > 0 ? points.reduce((sum, p) => sum + p.margin, 0) / recordCount : 0;
  const latestProfit = recordCount > 0 ? points[0].profit : 0;
  const earliestProfit = recordCount > 0 ? points[recordCount - 1].profit : 0;
  const profitTrend = recordCount >= 2 ? latestProfit - earliestProfit : 0;
  const latestMargin = recordCount > 0 ? points[0].margin : 0;
  const earliestMargin = recordCount > 0 ? points[recordCount - 1].margin : 0;
  const marginTrend = recordCount >= 2 ? latestMargin - earliestMargin : 0;

  return {
    timingRange: rangeOpt.value,
    rangeLabel: rangeOpt.label,
    recordCount,
    historyCount: filteredHistory.length,
    sessionCount: filteredSessions.length,
    totalProfitGenerated: Number(totalProfitGenerated.toFixed(2)),
    avgProfit: Number(avgProfit.toFixed(2)),
    avgMargin: Number(avgMargin.toFixed(1)),
    profitTrend: Number(profitTrend.toFixed(2)),
    marginTrend: Number(marginTrend.toFixed(1)),
  };
}

function computeDurationAdjustedTargetMargin({
  baseTargetMargin = 25,
  minimumMarginFloor = 15,
  durationMetrics,
}) {
  const base = Math.max(1, Math.min(85, parseFloat(baseTargetMargin) || 25));
  const floor = Math.max(1, Math.min(85, parseFloat(minimumMarginFloor) || 15));

  if (!durationMetrics || durationMetrics.recordCount === 0) {
    return {
      effectiveTargetMargin: Number(base.toFixed(1)),
      adjustmentDelta: 0,
      adjustmentReason: `No saved profit/margin history in ${durationMetrics?.rangeLabel || "selected duration"}; using baseline ${base.toFixed(1)}% target.`,
    };
  }

  const avgM = durationMetrics.avgMargin;
  const trendM = durationMetrics.marginTrend;
  const avgP = durationMetrics.avgProfit;
  let effective = base;
  let adjustmentReason = "";

  if (avgP <= 0 || avgM < floor) {
    const recovery = Math.min(
      10,
      Math.max(2, (floor - avgM) * 0.4 + (trendM < 0 ? Math.abs(trendM) * 0.3 : 0))
    );
    effective = Math.min(85, Math.max(base, floor) + recovery);
    adjustmentReason = `${durationMetrics.rangeLabel} avg margin (${avgM.toFixed(1)}%) & profit ($${avgP.toFixed(2)}) fell below floor; AI added +${(effective - base).toFixed(1)}% recovery margin.`;
  } else if (avgM < base) {
    if (trendM < 0) {
      const recovery = Math.min(6, Math.abs(trendM) * 0.4);
      effective = Math.min(85, base + recovery);
      adjustmentReason = `Margin declined ${Math.abs(trendM).toFixed(1)}% in ${durationMetrics.rangeLabel} (avg ${avgM.toFixed(1)}%); AI added +${recovery.toFixed(1)}% buffer.`;
    } else {
      effective = base;
      adjustmentReason = `${durationMetrics.rangeLabel} avg margin (${avgM.toFixed(1)}%) is below ${base.toFixed(1)}% target; pricing to reach ${base.toFixed(1)}%.`;
    }
  } else {
    const momentum = trendM > 0 ? Math.min(3, trendM * 0.25) : 0;
    effective = Math.min(85, avgM + momentum);
    adjustmentReason = `Generated ${avgM.toFixed(1)}% avg margin ($${avgP.toFixed(2)} avg profit) in ${durationMetrics.rangeLabel}; AI anchored price to ${effective.toFixed(1)}% margin.`;
  }

  effective = Number(effective.toFixed(1));
  return {
    effectiveTargetMargin: effective,
    adjustmentDelta: Number((effective - base).toFixed(1)),
    adjustmentReason,
  };
}

function roundPrice(rawPrice, strategy = "99") {
  if (rawPrice <= 0) return 0;

  switch (strategy) {
    case "99": {
      const floor = Math.floor(rawPrice);
      const candidate = floor + 0.99;
      return rawPrice > candidate ? floor + 1.99 : candidate;
    }
    case "95": {
      const floor = Math.floor(rawPrice);
      const candidate = floor + 0.95;
      return rawPrice > candidate ? floor + 1.95 : candidate;
    }
    case "round": {
      return Math.ceil(rawPrice);
    }
    case "exact":
    default:
      return Math.ceil(rawPrice * 100) / 100;
  }
}

function roundPriceAtOrBelow(price, strategy = "99") {
  if (price <= 0) return 0;

  switch (strategy) {
    case "99": {
      const floor = Math.floor(price);
      return floor + 0.99 <= price ? floor + 0.99 : Math.max(0, floor - 1 + 0.99);
    }
    case "95": {
      const floor = Math.floor(price);
      return floor + 0.95 <= price ? floor + 0.95 : Math.max(0, floor - 1 + 0.95);
    }
    case "round":
      return Math.floor(price);
    case "exact":
    default:
      return Number(price.toFixed(2));
  }
}

function calculateSmartPrice({
  currentPrice = 50,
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
  targetMarginPercent = 25.0,
  minimumMarginFloorPercent = 15.0,
  competitorPrice = 0,
  competitorNetProfit,
  competitorMarginPercent,
  roundingStrategy = "99",
  maxCompetitorPremiumPercent = 10.0,
  monthlySalesVolume = 30,
  timingRange = "30d",
  savedHistory = [],
  timingSessions = [],
  lastSavedAt = "",
}) {
  const currentP = Math.max(0, parseFloat(currentPrice) || 0);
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
  const baseTargetMargin = Math.max(1, Math.min(85, parseFloat(targetMarginPercent) || 25.0));
  const compPrice = Math.max(0, parseFloat(competitorPrice) || 0);
  const maxPremium = Math.max(0, parseFloat(maxCompetitorPremiumPercent) || 10.0);
  const volume = Math.max(1, parseInt(monthlySalesVolume, 10) || 30);

  // 1. Current Unit Economics
  const currentGwFee = currentP > 0 ? (currentP * gwRate) + gwFixed : 0;
  const currentReturnLoss = retRate * retFee;
  const fixedNonPriceCosts = prodCogs + pkgCost + labor + shipDeficit + adSpend + discount + currentReturnLoss;
  const currentLoadedCost = fixedNonPriceCosts + currentGwFee;
  const currentNetProfit = currentP - currentLoadedCost;
  const currentMarginPercent = currentP > 0 ? (currentNetProfit / currentP) * 100 : 0;

  // 1b. Hidden Cost Detector Duration Profit & Margin Analysis
  const durationMetrics = computeDurationMetrics({
    timingRange,
    savedHistory,
    timingSessions,
    lastSavedAt,
    fallbackSalePrice: currentP,
    fallbackProfit: currentNetProfit,
    fallbackMargin: currentMarginPercent,
  });
  const durationAdjustment = computeDurationAdjustedTargetMargin({
    baseTargetMargin,
    minimumMarginFloor: minimumMarginFloorPercent,
    durationMetrics,
  });
  const effectiveTargetMargin = durationAdjustment.effectiveTargetMargin;
  const targetMarginDecimal = Math.max(0.01, Math.min(0.90, effectiveTargetMargin / 100));

  // 2. Solve for Target Selling Price
  const denominator = Math.max(0.05, 1 - gwRate - targetMarginDecimal);
  const rawTargetPrice = (fixedNonPriceCosts + gwFixed) / denominator;
  const recommendedPrice = roundPrice(rawTargetPrice, roundingStrategy);

  // 3. Recommended Price Unit Economics
  const recGwFee = (recommendedPrice * gwRate) + gwFixed;
  const recLoadedCost = fixedNonPriceCosts + recGwFee;
  const recNetProfit = recommendedPrice - recLoadedCost;
  const recMarginPercent = recommendedPrice > 0 ? (recNetProfit / recommendedPrice) * 100 : 0;

  const competitorProfit = Number.isFinite(Number(competitorNetProfit))
    ? Number(competitorNetProfit)
    : 0;
  const competitorMargin = Number.isFinite(Number(competitorMarginPercent))
    ? Number(competitorMarginPercent)
    : 0;
  const suggestedTargetMargin = Math.max(
    effectiveTargetMargin,
    Math.min(85, Math.max(0, competitorMargin))
  );
  const suggestedProfitFloor = Math.max(0, competitorProfit);
  const suggestedMarginPrice =
    (fixedNonPriceCosts + gwFixed) / Math.max(0.05, 1 - gwRate - (suggestedTargetMargin / 100));
  const suggestedProfitPrice =
    (fixedNonPriceCosts + gwFixed + suggestedProfitFloor) / Math.max(0.05, 1 - gwRate);
  const benchmarkSafePrice = roundPrice(
    Math.max(suggestedMarginPrice, suggestedProfitPrice),
    roundingStrategy
  );
  const competitorSuggestedCandidate = roundPriceAtOrBelow(compPrice, roundingStrategy);
  const competitorCandidateProfit =
    competitorSuggestedCandidate - (fixedNonPriceCosts + competitorSuggestedCandidate * gwRate + gwFixed);
  const competitorCandidateMargin =
    competitorSuggestedCandidate > 0 ? (competitorCandidateProfit / competitorSuggestedCandidate) * 100 : 0;
  const canMeetTargetAtCompetitorPrice =
    compPrice > 0 &&
    competitorCandidateMargin >= suggestedTargetMargin &&
    competitorCandidateProfit >= suggestedProfitFloor;
  const suggestedPrice = compPrice > 0
    ? (canMeetTargetAtCompetitorPrice ? competitorSuggestedCandidate : benchmarkSafePrice)
    : 0;
  const suggestedLoadedCost = suggestedPrice > 0
    ? fixedNonPriceCosts + (suggestedPrice * gwRate) + gwFixed
    : 0;
  const suggestedNetProfit = suggestedPrice > 0 ? suggestedPrice - suggestedLoadedCost : 0;
  const suggestedMarginPercent =
    suggestedPrice > 0 ? (suggestedNetProfit / suggestedPrice) * 100 : 0;
  // 4. Profit Lift Metrics
  const unitProfitLift = recNetProfit - currentNetProfit;
  const marginLiftPercentPoints = recMarginPercent - currentMarginPercent;
  const monthlyProfitLift = unitProfitLift * volume;
  const annualProfitLift = monthlyProfitLift * 12;

  // 5. Market Positioning vs. Competitor Benchmark (Feature 4 Pairing)
  let marketPosition = "NO_COMPETITOR_DATA";
  let marketRisk = "safe";
  let competitorDelta = 0;
  let competitorDeltaPercent = 0;

  if (compPrice > 0) {
    competitorDelta = recommendedPrice - compPrice;
    competitorDeltaPercent = (competitorDelta / compPrice) * 100;

    if (recommendedPrice <= compPrice * 0.95) {
      marketPosition = "COMPETITIVE_ADVANTAGE";
      marketRisk = "advantage";
    } else if (recommendedPrice <= compPrice * 1.05) {
      marketPosition = "MARKET_ALIGNED";
      marketRisk = "safe";
    } else if (recommendedPrice <= compPrice * (1 + maxPremium / 100)) {
      marketPosition = "SLIGHT_PREMIUM";
      marketRisk = "moderate";
    } else {
      marketPosition = "UNCOMPETITIVE_RISK";
      marketRisk = "risk";
    }
  }

  // 6. Pricing Strategy Verdict & Advice
  let pricingVerdict = "OPTIMAL";
  let advice = "";

  if (currentMarginPercent < 15 && recommendedPrice > currentP) {
    pricingVerdict = "UNDERPRICED";
    advice = `Current price of $${currentP.toFixed(2)} yields only ${currentMarginPercent.toFixed(1)}% net margin. Raising to recommended $${recommendedPrice.toFixed(2)} secures your ${effectiveTargetMargin}% duration-adjusted target margin and captures +$${unitProfitLift.toFixed(2)} per unit sold.`;
  } else if (currentMarginPercent >= effectiveTargetMargin && currentP >= recommendedPrice) {
    pricingVerdict = "TARGET_EXCEEDED";
    advice = `Product already achieves ${currentMarginPercent.toFixed(1)}% margin (exceeding your ${effectiveTargetMargin}% duration-adjusted target). Current price is healthy.`;
  } else {
    pricingVerdict = "ADJUSTMENT_RECOMMENDED";
    advice = `Adjust price to $${recommendedPrice.toFixed(2)} to secure your ${effectiveTargetMargin}% duration-adjusted net margin.`;
  }

  if (marketRisk === "risk") {
    advice += ` ⚠️ Warning: Recommended price ($${recommendedPrice.toFixed(2)}) is ${competitorDeltaPercent.toFixed(1)}% above competitor benchmark ($${compPrice.toFixed(2)}). Consider lowering supplier COGS or shipping gap before raising price above market tolerance.`;
  }

  return {
    currentPrice: Number(currentP.toFixed(2)),
    currentLoadedCost: Number(currentLoadedCost.toFixed(2)),
    currentNetProfit: Number(currentNetProfit.toFixed(2)),
    currentMarginPercent: Number(currentMarginPercent.toFixed(1)),

    targetMarginPercent: Number(parseFloat(targetMarginPercent).toFixed(1)),
    effectiveTargetMarginPercent: effectiveTargetMargin,
    durationMetrics,
    durationAdjustment,
    recommendedPrice: Number(recommendedPrice.toFixed(2)),
    recommendedLoadedCost: Number(recLoadedCost.toFixed(2)),
    recommendedNetProfit: Number(recNetProfit.toFixed(2)),
    recommendedMarginPercent: Number(recMarginPercent.toFixed(1)),
    suggestedPrice: Number(suggestedPrice.toFixed(2)),
    suggestedNetProfit: Number(suggestedNetProfit.toFixed(2)),
    suggestedMarginPercent: Number(suggestedMarginPercent.toFixed(1)),
    suggestionTargetMarginPercent: Number(suggestedTargetMargin.toFixed(1)),
    suggestionProfitFloor: Number(suggestedProfitFloor.toFixed(2)),
    suggestionMode: compPrice <= 0
      ? "NO_COMPETITOR_DATA"
      : canMeetTargetAtCompetitorPrice
        ? "COMPETITIVE"
        : "BENCHMARK_PROTECTED",

    unitProfitLift: Number(unitProfitLift.toFixed(2)),
    marginLiftPercentPoints: Number(marginLiftPercentPoints.toFixed(1)),
    monthlyProfitLift: Number(monthlyProfitLift.toFixed(2)),
    annualProfitLift: Number(annualProfitLift.toFixed(2)),

    competitorPrice: Number(compPrice.toFixed(2)),
    competitorNetProfit: Number(competitorProfit.toFixed(2)),
    competitorMarginPercent: Number(competitorMargin.toFixed(1)),
    competitorDelta: Number(competitorDelta.toFixed(2)),
    competitorDeltaPercent: Number(competitorDeltaPercent.toFixed(1)),
    marketPosition,
    marketRisk,
    pricingVerdict,
    advice,
  };
}

module.exports = {
  calculateSmartPrice,
  roundPrice,
  roundPriceAtOrBelow,
  computeDurationMetrics,
  computeDurationAdjustedTargetMargin,
};

