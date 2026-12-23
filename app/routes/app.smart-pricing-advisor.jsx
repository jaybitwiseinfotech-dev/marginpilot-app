import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useFetcher, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Page,
  Card,
  Text,
  BlockStack,
  InlineStack,
  InlineGrid,
  TextField,
  Select,
  Button,
  ButtonGroup,
  Badge,
  IndexTable,
  Divider,
  Box,
  Modal,
  Thumbnail,
  Icon,
  Banner,
  Scrollable,
  Tooltip,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  SaveIcon,
  RefreshIcon,
  CheckIcon,
  ArrowRightIcon,
  ProductIcon,
  InfoIcon,
  ViewIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit, applyUnitCap } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import {
  fetchAllShopifyProducts,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";

const TIMING_RANGE_STORAGE_KEY = "mp_hidden_cost_timing_range_v1";
const TIMING_STORAGE_KEY = "mp_profit_calc_timing_v1";

function fmtMoney(val) {
  const num = Number(val || 0);
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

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
      const refTime = sess?.endTime || sess?.startTime;
      if (cutoffMs <= 0 || !refTime) return true;
      const ts = new Date(refTime).getTime();
      return !Number.isNaN(ts) && ts >= cutoffMs;
    })
    .slice()
    .sort((a, b) => new Date(b.endTime || b.startTime).getTime() - new Date(a.endTime || a.startTime).getTime());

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
      ts: new Date(s.endTime || s.startTime).getTime() || 0,
      profit: Number(s.endProfit ?? s.startProfit ?? 0),
      margin: Number(s.endMargin ?? s.startMargin ?? 0),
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

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop;
  const { activePlanKey } = await getActivePlanKey({ admin, billing });
  const planLimits = getPlanEntitlements(activePlanKey);
  const url = new URL(request.url);
  const requestedPeriod = url.searchParams.get("period") || planLimits.defaultPeriod;
  const orderPeriod = planLimits.allowedPeriods.includes(requestedPeriod)
    ? requestedPeriod
    : planLimits.defaultPeriod;
  const orderStartDate = url.searchParams.get("startDate") || "";
  const orderEndDate = url.searchParams.get("endDate") || "";

  let shopifyCollections = [];
  let shopifyProducts = [];

  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
      includeInventory: false,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.error("[GraphQL] Failed to query catalog:", err.message);
  }

  // Fetch stored cost profiles from MongoDB backend (ONLY products saved in AI Profit Calculator)
  let mongoProfiles = [];
  try {
    const pRes = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (pRes.ok) {
      const pData = await pRes.json();
      mongoProfiles = pData.data || [];
    }
  } catch (error) {
    console.warn("[Backend] MongoDB API call error:", error.message);
  }

  // Filter strictly to saved real products (same as in AI Profit Calculator)
  const savedProductsInitial = (mongoProfiles || []).filter(
    (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
  );

  // Fetch pricing summary and stored settings from backend
  let backendSummary = null;
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/pricing-advisor/summary?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      backendSummary = data.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Pricing Advisor API call error:", err.message);
  }

  // Fetch Hidden Cost Detector overrides so Smart Pricing Advisor considers Hidden Cost Detector values
  let hiddenCostSummary = null;
  try {
    const hcRes = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Hidden Cost summary API call error:", err.message);
  }

  const hiddenCostTimingRange =
    hiddenCostSummary?.settings?.merchantTimingRange ||
    backendSummary?.hiddenCostTimingRange ||
    "30d";

  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  // Format ONLY products that were saved in the AI Profit Calculator
  const catalog = savedProductsInitial.map((sp) => {
    const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
      findShopifyMatch(shopifyLookup, {
        productId: sp.productId,
        variantId: sp.variantId,
        sku: sp.sku,
        title: sp.title,
      });
    const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
    const imageUrl = sp.imageUrl || shopifyImg || "";
    const variantId = sp.variantId || matchedVariant?.id || "";
    const rawVariantTitle = matchedVariant?.title || "";
    const variantTitle =
      sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

    const recData = backendSummary?.recommendations?.find((r) => r.productId === sp.productId);
    const liveVariantPrice = parseFloat(matchedVariant?.price);
    const rawSalePrice =
      Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
        ? liveVariantPrice
        : sp.salePrice !== undefined && sp.salePrice !== null && Number(sp.salePrice) > 0
          ? Number(sp.salePrice)
          : recData?.currentPrice !== undefined && recData?.currentPrice !== null && Number(recData.currentPrice) > 0
            ? Number(recData.currentPrice)
            : Number(sp.salePrice ?? 0);
    const salePrice = Number.isFinite(rawSalePrice) ? rawSalePrice : 0;

    // Resolve all competitors saved in AI Profit Calculator / Hidden Cost Detector
    const rawCompetitors =
      Array.isArray(sp.competitors) && sp.competitors.length > 0
        ? sp.competitors
        : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
          ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
          : [];

    const resolvedCompetitors = rawCompetitors
      .map((comp, idx) => {
        const compPrice = Number(comp.salePrice || 0);
        if (compPrice <= 0 && !comp.storeName && !comp.title) return null;

        const compEco = calculateCompetitorEconomics(comp, sp, {
          hiddenCostSummary,
          compIdx: idx,
        });

        return {
          competitorId: compEco.competitorId,
          storeName: comp.storeName || `Competitor ${idx + 1}`,
          title: comp.title || sp.title,
          salePrice: compEco.salePrice,
          totalDeductions: compEco.totalCost,
          netProfit: compEco.netProfit,
          netMarginPercent: compEco.netMarginPercent,
        };
      })
      .filter(Boolean);

    const primaryComp = resolvedCompetitors[0] || null;
    const hasCompetitorProfile = Boolean(
      sp.hasCompetitorProfile ||
      resolvedCompetitors.length > 0 ||
      (sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title))
    );
    const resolvedCompPrice = primaryComp
      ? primaryComp.salePrice
      : hasCompetitorProfile && sp.competitorPrice > 0
        ? Number(sp.competitorPrice)
        : 0;
    const hasCompetitorData = hasCompetitorProfile && resolvedCompPrice > 0;
    const resolvedCompDeductions = primaryComp ? primaryComp.totalDeductions : 0;
    const resolvedCompProfit = primaryComp ? primaryComp.netProfit : 0;
    const resolvedCompMargin = primaryComp ? primaryComp.netMarginPercent : 0;

    const eco = calculateMerchantEconomics(
      { ...sp, variantId: sp.variantId || variantId },
      {
        hiddenCostSummary,
        liveSalePrice: salePrice,
      }
    );

    return {
      productId: sp.productId,
      variantId,
      variantTitle,
      title: sp.title,
      sku: sp.sku || matchedVariant?.sku || "N/A",
      imageUrl,
      collectionIds,
      salePrice: eco.salePrice,
      cogs: eco.cogs,
      shippingCost: eco.shippingCost,
      packagingCost: eco.packagingCost,
      handlingLabor: eco.handlingLabor,
      carrierDeficit: eco.carrierDeficit,
      gatewayRate: eco.gatewayRate,
      gatewayFixed: eco.gatewayFixed,
      leakageGatewayFee: eco.leakageGatewayFee,
      adSpendPerUnit: eco.adSpendPerUnit,
      discountPerUnit: eco.discountPerUnit,
      returnRate: eco.returnRate,
      returnCost: eco.returnCost,
      returnLoss: eco.returnLoss,
      hasCompetitorData,
      competitorPrice: resolvedCompPrice,
      competitorDeductions: resolvedCompDeductions,
      competitorNetProfit: resolvedCompProfit,
      competitorMarginPercent: resolvedCompMargin,
      competitor: hasCompetitorData ? (primaryComp || sp.competitor || null) : null,
      competitors: resolvedCompetitors,

      currentLoadedCost: eco.totalCost,
      currentNetProfit: eco.netProfit,
      currentMarginPercent: eco.netMarginPercent,

      merchantLastSavedAt: sp.merchantLastSavedAt || "",
      merchantSavedHistory: Array.isArray(sp.merchantSavedHistory) ? sp.merchantSavedHistory : [],
      merchantTimingSessions: Array.isArray(sp.merchantTimingSessions) ? sp.merchantTimingSessions : [],

      targetMarginPercent: recData?.targetMarginPercent || 25.0,
      effectiveTargetMarginPercent: recData?.effectiveTargetMarginPercent || recData?.targetMarginPercent || 25.0,
      durationMetrics: recData?.durationMetrics || null,
      durationAdjustment: recData?.durationAdjustment || null,
      recommendedPrice: recData?.recommendedPrice || Number((salePrice * 1.15).toFixed(2)),
      recommendedNetProfit: recData?.recommendedNetProfit || 12.50,
      recommendedMarginPercent: recData?.recommendedMarginPercent || 25.0,

      unitProfitLift: recData?.unitProfitLift || 5.00,
      monthlyProfitLift: recData?.monthlyProfitLift || 150.00,
      pricingVerdict: recData?.pricingVerdict || "UNDERPRICED",
      marketPosition: recData?.marketPosition || "MARKET_ALIGNED",
      marketRisk: recData?.marketRisk || "safe",
      advice: recData?.advice || "",
    };
  });

  // Fetch real-time store order profit & sales summaries for all standard periods in parallel
  // so switching Today / Yesterday / 7d / 30d / 90d / Year / All Time is instant with zero loading.
  const PRESET_PERIODS = ["today", "yesterday", "7d", "30d", "90d", "year", "all"];
  const realTimeProfitByPeriod = {};
  try {
    const entries = await Promise.all(
      PRESET_PERIODS.map(async (pKey) => {
        try {
          const rtRes = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?shop=${encodeURIComponent(shop)}&period=${encodeURIComponent(pKey)}`
          );
          if (rtRes.ok) {
            return [pKey, await rtRes.json()];
          }
        } catch {
          // ignore individual period failure
        }
        return [pKey, null];
      })
    );
    for (const [k, v] of entries) {
      if (v) realTimeProfitByPeriod[k] = v;
    }

    if (orderPeriod === "custom" && (orderStartDate || orderEndDate)) {
      const rtParams = new URLSearchParams({ shop, period: "custom" });
      if (orderStartDate) rtParams.set("startDate", orderStartDate);
      if (orderEndDate) rtParams.set("endDate", orderEndDate);
      const customRes = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?${rtParams.toString()}`);
      if (customRes.ok) {
        realTimeProfitByPeriod.custom = await customRes.json();
      }
    }
  } catch (err) {
    console.warn("[SmartPricingAdvisor] Real-time order profit fetch warning:", err.message);
  }

  return {
    shop,
    collections: shopifyCollections,
    shopifyProducts,
    catalog,
    backendSummary,
    hiddenCostTimingRange,
    realTimeProfitByPeriod,
    orderPeriod,
    activePlanKey,
    orderStartDate,
    orderEndDate,
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "fetch_custom_orders") {
    try {
      const startDate = String(formData.get("startDate") || "");
      const endDate = String(formData.get("endDate") || "");
      const rtParams = new URLSearchParams({ shop, period: "custom" });
      if (startDate) rtParams.set("startDate", startDate);
      if (endDate) rtParams.set("endDate", endDate);
      const rtRes = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?${rtParams.toString()}`);
      const data = rtRes.ok ? await rtRes.json() : null;
      return { success: true, ok: true, intent: "fetch_custom_orders", data };
    } catch (err) {
      return { success: false, ok: false, intent: "fetch_custom_orders", error: err?.message || "Failed to load custom range" };
    }
  }

  // 1. Save Store Defaults
  if (intent === "save-settings") {
    const payload = {
      shop,
      defaultTargetMarginPercent: parseFloat(formData.get("defaultTargetMarginPercent")) || 25.0,
      minimumMarginFloorPercent: parseFloat(formData.get("minimumMarginFloorPercent")) || 15.0,
      roundingStrategy: formData.get("roundingStrategy") || "99",
      maxCompetitorPremiumPercent: parseFloat(formData.get("maxCompetitorPremiumPercent")) || 10.0,
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/pricing-advisor/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return { success: true, intent, data };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // 2. Save SKU Override
  if (intent === "save-sku-override") {
    const payload = {
      shop,
      productId: formData.get("productId"),
      targetMarginPercent: parseFloat(formData.get("targetMarginPercent")) || 25.0,
      customCompetitorPrice: parseFloat(formData.get("customCompetitorPrice")) || 0,
      notes: formData.get("notes") || "",
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/pricing-advisor/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return { success: true, intent, data };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // 3. Apply Recommended Price to Live Shopify Store + MongoDB
  if (intent === "apply-price-to-shopify") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId");
    const newPrice = formData.get("newPrice");

    if (!productId || !newPrice) {
      return { success: false, error: "Product ID and new price are required" };
    }

    let shopifySuccess = false;
    let shopifyErrors = [];

    // Run Shopify GraphQL Mutation if variantId is available
    if (variantId) {
      try {
        const updateResponse = await admin.graphql(
          `#graphql
          mutation updateVariantPrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
            productVariantsBulkUpdate(productId: $productId, variants: $variants) {
              productVariants {
                id
                price
              }
              userErrors {
                field
                message
              }
            }
          }`,
          {
            variables: {
              productId,
              variants: [
                {
                  id: variantId,
                  price: String(newPrice),
                },
              ],
            },
          }
        );
        const updateJson = await updateResponse.json();
        shopifyErrors = updateJson.data?.productVariantsBulkUpdate?.userErrors || [];
        shopifySuccess = shopifyErrors.length === 0;
      } catch (err) {
        console.warn("[Shopify GraphQL] Variant update failed:", err.message);
      }
    }

    // Sync price in MongoDB
    try {
      await backendFetch(`${BACKEND_URL}/api/pricing-advisor/apply-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop, productId, newPrice: parseFloat(newPrice) }),
      });
    } catch (e) {
      console.warn("[Backend] Failed to update MongoDB profile price:", e.message);
    }

    return {
      success: true,
      intent,
      newPrice,
      productId,
      shopifySuccess,
      shopifyErrors,
    };
  }

  if (intent === "sync_orders") {
    try {
      const syncResult = await syncShopifyOrdersToBackend(admin, shop, { maxPages: 5 });
      await handlePageSyncAction({
        shop,
        module: "pricing-advisor",
        moduleLabel: "Smart Pricing Advisor",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time storefront units sold, sales revenue, costs, and pricing recommendations.",
        route: "/app/smart-pricing-advisor",
      });
      return { success: true, ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { success: false, ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

  if (intent === "product_order_history") {
    try {
      const params = new URLSearchParams({
        shop,
        productId: String(formData.get("productId") || ""),
        variantId: String(formData.get("variantId") || ""),
        title: String(formData.get("title") || ""),
      });
      const res = await backendFetch(`${BACKEND_URL}/api/orders/product-history?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, intent: "product_order_history", error: data?.error || "Failed to load product history" };
      }
      return { ok: true, intent: "product_order_history", data };
    } catch (err) {
      return { ok: false, intent: "product_order_history", error: err?.message || "Failed to load product history" };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "pricing-advisor",
      moduleLabel: "Smart Pricing Advisor",
      title: "Synced store catalog & pricing recommendations",
      description: "Refreshed target margin prices, loaded costs, and competitor benchmarks.",
      route: "/app/smart-pricing-advisor",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function SmartPricingAdvisor() {
  const {
    collections,
    catalog,
    backendSummary,
    hiddenCostTimingRange = "30d",
    realTimeProfitByPeriod = {},
    orderPeriod = "30d",
    orderStartDate = "",
    orderEndDate = "",
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const fetcher = useFetcher();
  const orderFetcher = useFetcher();
  const customOrderFetcher = useFetcher();
  const productHistoryFetcher = useFetcher();
  const shopify = useAppBridge();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Pricing recommendations synced & refreshed",
    refreshToast: "Smart Pricing Advisor refreshed",
  });
  const [searchParams] = useSearchParams();
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const isSyncingOrders = orderFetcher.state !== "idle";
  const [activeOrderPeriod, setActiveOrderPeriod] = useState(orderPeriod || "30d");
  const [customStart, setCustomStart] = useState(orderStartDate || "");
  const [customEnd, setCustomEnd] = useState(orderEndDate || "");

  const realTimeProfit = useMemo(() => {
    if (activeOrderPeriod === "custom") {
      if (customOrderFetcher.data?.intent === "fetch_custom_orders" && customOrderFetcher.data?.data) {
        return customOrderFetcher.data.data;
      }
      return realTimeProfitByPeriod?.custom || realTimeProfitByPeriod?.["30d"] || null;
    }
    return realTimeProfitByPeriod?.[activeOrderPeriod] || null;
  }, [activeOrderPeriod, realTimeProfitByPeriod, customOrderFetcher.data]);
  const [breakdownGranularity, setBreakdownGranularity] = useState("daily");
  const [rtDetailProduct, setRtDetailProduct] = useState(null);
  const [rtHistoryGranularity, setRtHistoryGranularity] = useState("daily");

  const isLoadingRtHistory = productHistoryFetcher.state !== "idle";
  const rtHistoryData =
    productHistoryFetcher.data?.intent === "product_order_history" && productHistoryFetcher.data?.ok
      ? productHistoryFetcher.data.data
      : null;

  const handleOrderPeriodChange = (nextPeriod) => {
    if (!planLimits.allowedPeriods.includes(nextPeriod)) return;
    setActiveOrderPeriod(nextPeriod);
  };

  const handleApplyCustomDates = () => {
    customOrderFetcher.submit(
      { intent: "fetch_custom_orders", startDate: customStart, endDate: customEnd },
      { method: "post" }
    );
  };

  const handleSyncOrders = () => {
    orderFetcher.submit({ intent: "sync_orders" }, { method: "post" });
  };

  const handleOpenRtProductModal = (item) => {
    setRtDetailProduct(item);
    setRtHistoryGranularity("daily");
    productHistoryFetcher.submit(
      {
        intent: "product_order_history",
        productId: item.productId || "",
        variantId: item.variantId || "",
        title: item.title || "",
      },
      { method: "post" }
    );
  };

  const [pageReady, setPageReady] = useState(false);
  const [activeTimingRange, setActiveTimingRange] = useState(hiddenCostTimingRange);
  const [localTimingMap, setLocalTimingMap] = useState({});

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    setActiveTimingRange(hiddenCostTimingRange);
    if (typeof window === "undefined") return;
    try {
      const rawRange = window.localStorage.getItem(TIMING_RANGE_STORAGE_KEY);
      if (rawRange) {
        const parsed = JSON.parse(rawRange);
        if (parsed?.merchantTimingRange) {
          setActiveTimingRange(parsed.merchantTimingRange);
        }
      }
      const rawTiming = window.localStorage.getItem(TIMING_STORAGE_KEY);
      if (rawTiming) {
        setLocalTimingMap(JSON.parse(rawTiming) || {});
      }
    } catch {
      // ignore storage errors
    }
  }, [hiddenCostTimingRange]);

  // Active SKU selected for the Smart Pricing Simulator
  const [selectedProduct, setSelectedProduct] = useState(
    catalog[0] || {
      productId: "",
      variantId: "",
      title: "No Saved Product Selected",
      sku: "N/A",
      imageUrl: "",
      salePrice: 50,
      cogs: 18,
      packagingCost: 1.80,
      handlingLabor: 1.20,
      carrierDeficit: 2.50,
      gatewayRate: 0.029,
      gatewayFixed: 0.30,
      adSpendPerUnit: 0,
      discountPerUnit: 0,
      returnRate: 0.06,
      returnCost: 14.50,
      hasCompetitorData: false,
      competitorPrice: 0,
      competitorDeductions: 0,
      targetMarginPercent: 25.0,
      roundingStrategy: "99",
    }
  );

  // Input states for active SKU simulator
  const [targetMarginInput, setTargetMarginInput] = useState(
    String(selectedProduct.targetMarginPercent || 25.0)
  );
  const [selectedCompetitorId, setSelectedCompetitorId] = useState(
    selectedProduct.competitors?.[0]?.competitorId || ""
  );
  const [rowSelectedCompetitors, setRowSelectedCompetitors] = useState({});
  const [competitorPriceInput, setCompetitorPriceInput] = useState(
    selectedProduct.competitorPrice > 0 ? String(selectedProduct.competitorPrice) : ""
  );
  const [competitorCostInput, setCompetitorCostInput] = useState(
    selectedProduct.competitorPrice > 0 && selectedProduct.competitorDeductions > 0
      ? String(selectedProduct.competitorDeductions)
      : ""
  );
  const [competitorInputErrors, setCompetitorInputErrors] = useState({});
  const [roundingStrategyInput, setRoundingStrategyInput] = useState(
    backendSummary?.settings?.roundingStrategy || "99"
  );

  useEffect(() => {
    const selectSku = searchParams.get("selectSku");
    const paramCompPrice = searchParams.get("competitorPrice");
    if (!selectSku || catalog.length === 0) return;

    const matched = catalog.find(
      (p) => p.sku === selectSku || p.productId === selectSku || p.variantId === selectSku
    );
    if (matched) {
      setSelectedProduct(matched);
      setTargetMarginInput(String(matched.targetMarginPercent || 25.0));
      const resolvedComp =
        paramCompPrice && !isNaN(parseFloat(paramCompPrice)) && parseFloat(paramCompPrice) > 0
          ? paramCompPrice
          : matched.competitorPrice > 0
            ? String(matched.competitorPrice)
            : "";
      setCompetitorPriceInput(resolvedComp);
      setCompetitorCostInput(
        matched.competitorPrice > 0 && matched.competitorDeductions > 0
          ? String(matched.competitorDeductions)
          : ""
      );
    }
  }, [searchParams, catalog]);

  // Settings Modal State
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    defaultTargetMarginPercent: String(backendSummary?.settings?.defaultTargetMarginPercent || 25.0),
    minimumMarginFloorPercent: String(backendSummary?.settings?.minimumMarginFloorPercent || 15.0),
    roundingStrategy: backendSummary?.settings?.roundingStrategy || "99",
    maxCompetitorPremiumPercent: String(backendSummary?.settings?.maxCompetitorPremiumPercent || 10.0),
  });

  // Collection modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState("collections");
  const [chosenCollection, setChosenCollection] = useState(null);
  const [collectionSearchQuery, setCollectionSearchQuery] = useState("");
  const [productSearchQuery, setProductSearchQuery] = useState("");

  const filteredModalCollections = useMemo(() => {
    if (!collectionSearchQuery.trim()) return collections;
    return collections.filter((c) => c.title.toLowerCase().includes(collectionSearchQuery.toLowerCase()));
  }, [collections, collectionSearchQuery]);

  const productsInChosenCollection = useMemo(() => {
    if (!chosenCollection || chosenCollection.id === "all") return catalog;
    return catalog.filter((p) => p.collectionIds && p.collectionIds.includes(chosenCollection.id));
  }, [catalog, chosenCollection]);

  const filteredModalProducts = useMemo(() => {
    if (!productSearchQuery.trim()) return productsInChosenCollection;
    return productsInChosenCollection.filter(
      (p) =>
        p.title.toLowerCase().includes(productSearchQuery.toLowerCase()) ||
        (p.sku && p.sku.toLowerCase().includes(productSearchQuery.toLowerCase()))
    );
  }, [productsInChosenCollection, productSearchQuery]);

  const modalCollectionsPagination = usePagination(filteredModalCollections);
  const modalProductsPagination = usePagination(filteredModalProducts);

  const handleSelectProduct = (prod) => {
    setSelectedProduct(prod);
    setTargetMarginInput(String(prod.targetMarginPercent || 25.0));
    setSelectedCompetitorId(prod.competitors?.[0]?.competitorId || "");
    setCompetitorPriceInput(
      prod.competitorPrice > 0 ? String(prod.competitorPrice) : ""
    );
    setCompetitorCostInput(
      prod.competitorPrice > 0 && prod.competitorDeductions > 0
        ? String(prod.competitorDeductions)
        : ""
    );

    // Smoothly scroll to the Interactive Simulator section
    if (typeof window !== "undefined") {
      const el = document.getElementById("smart-pricing-simulator-section");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    if (shopify?.toast) {
      shopify.toast.show(`Loaded "${prod.title}" into Interactive Simulator!`);
    }
  };

  // Live Smart Price Recommendation Formula
  const sim = useMemo(() => {
    const currentP = Math.max(0, parseFloat(selectedProduct.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(selectedProduct.cogs) || 0);
    const baseShipping = Math.max(0, parseFloat(selectedProduct.shippingCost) || 0);
    const pkg = Math.max(0, Number(selectedProduct.packagingCost ?? 1.80));
    const labor = Math.max(0, Number(selectedProduct.handlingLabor ?? 1.20));
    const shipDeficit = Math.max(0, Number(selectedProduct.carrierDeficit ?? 0));
    const gwRate = Number(selectedProduct.gatewayRate ?? 0.029);
    const gwFixed = Number(selectedProduct.gatewayFixed ?? 0.30);
    const adSpend = Math.max(0, Number(selectedProduct.adSpendPerUnit ?? 0));
    const discount = Math.max(0, Number(selectedProduct.discountPerUnit ?? 0));
    const retRate = Math.max(0, Number(selectedProduct.returnRate ?? 0.06));
    const retCost = Math.max(0, Number(selectedProduct.returnCost ?? 14.50));

    const targetMargin = Math.max(1, Math.min(85, parseFloat(targetMarginInput) || 25.0));
    const minimumFloor = Math.max(1, Math.min(85, parseFloat(backendSummary?.settings?.minimumMarginFloorPercent) || 15.0));
    const compPrice = Math.max(0, parseFloat(competitorPriceInput) || 0);
    const compCost = Math.max(0, parseFloat(competitorCostInput) || 0);

    // Current Economics (synced with AI Profit Calculator + Hidden Cost Detector + Profit Leakage Detector)
    const leakageGwFee = Math.max(0, Number(selectedProduct.leakageGatewayFee ?? 0));
    const currentGwFee = (currentP > 0 ? (currentP * gwRate) + gwFixed : 0) + leakageGwFee;
    const returnLoss =
      selectedProduct.returnLoss !== undefined && !isNaN(Number(selectedProduct.returnLoss))
        ? Number(selectedProduct.returnLoss)
        : retRate * retCost;
    const nonPriceLoadedCosts = cogs + baseShipping + pkg + labor + shipDeficit + adSpend + discount + returnLoss;
    const currentLoadedCost = nonPriceLoadedCosts + currentGwFee;
    const currentNetProfit = currentP - currentLoadedCost;
    const currentMarginPercent = currentP > 0 ? (currentNetProfit / currentP) * 100 : 0;

    // Duration-based profit & margin metrics from Hidden Cost Detector
    const timingKey = `${selectedProduct.productId || ""}::${selectedProduct.variantId || ""}`;
    const localEntry = localTimingMap[timingKey] || localTimingMap[`${selectedProduct.productId || ""}::`] || {};
    const mergedHistory =
      (Array.isArray(selectedProduct.merchantSavedHistory) && selectedProduct.merchantSavedHistory.length >= (localEntry.merchantSavedHistory?.length || 0))
        ? selectedProduct.merchantSavedHistory
        : (localEntry.merchantSavedHistory || []);
    const mergedSessions =
      (Array.isArray(selectedProduct.merchantTimingSessions) && selectedProduct.merchantTimingSessions.length >= (localEntry.merchantTimingSessions?.length || 0))
        ? selectedProduct.merchantTimingSessions
        : (localEntry.merchantTimingSessions || []);
    const mergedLastSavedAt = selectedProduct.merchantLastSavedAt || localEntry.merchantLastSavedAt || "";

    const durationMetrics = computeDurationMetrics({
      timingRange: activeTimingRange,
      savedHistory: mergedHistory,
      timingSessions: mergedSessions,
      lastSavedAt: mergedLastSavedAt,
      fallbackSalePrice: currentP,
      fallbackProfit: currentNetProfit,
      fallbackMargin: currentMarginPercent,
    });
    const durationAdjustment = computeDurationAdjustedTargetMargin({
      baseTargetMargin: targetMargin,
      minimumMarginFloor: minimumFloor,
      durationMetrics,
    });
    const effectiveTargetMargin = durationAdjustment.effectiveTargetMargin;
    const targetMarginDecimal = effectiveTargetMargin / 100;

    // Smart Price Recommendation Formula
    const denom = Math.max(0.05, 1 - gwRate - targetMarginDecimal);
    const rawRecommended = (nonPriceLoadedCosts + gwFixed + leakageGwFee) / denom;

    // Rounding
    let finalRecommended = rawRecommended;
    if (roundingStrategyInput === "99") {
      const floor = Math.floor(rawRecommended);
      finalRecommended = rawRecommended > (floor + 0.99) ? floor + 1.99 : floor + 0.99;
    } else if (roundingStrategyInput === "95") {
      const floor = Math.floor(rawRecommended);
      finalRecommended = rawRecommended > (floor + 0.95) ? floor + 1.95 : floor + 0.95;
    } else if (roundingStrategyInput === "round") {
      finalRecommended = Math.round(rawRecommended);
    } else {
      finalRecommended = Number(rawRecommended.toFixed(2));
    }

    // Recommended Price Economics
    const recGwFee = (finalRecommended * gwRate) + gwFixed + leakageGwFee;
    const recLoadedCost = nonPriceLoadedCosts + recGwFee;
    const recNetProfit = finalRecommended - recLoadedCost;
    const recMarginPercent = finalRecommended > 0 ? (recNetProfit / finalRecommended) * 100 : 0;

    // Competitor Unit Economics
    const compNetProfit = compPrice > 0 ? (compPrice - compCost) : 0;
    const compMarginPercent = compPrice > 0 ? (compNetProfit / compPrice) * 100 : 0;

    // Lift Metrics
    const unitProfitLift = recNetProfit - currentNetProfit;
    const marginLiftPoints = recMarginPercent - currentMarginPercent;
    const monthlyProfitLift = unitProfitLift * 30; // 30 units/month baseline
    const annualProfitLift = monthlyProfitLift * 12;

    // Head-to-Head Comparisons (AI Recommended vs Competitor)
    const compDelta = finalRecommended - compPrice;
    const compDeltaPercent = compPrice > 0 ? (compDelta / compPrice) * 100 : 0;
    const priceDiffVsComp = finalRecommended - compPrice;
    const profitDiffVsComp = recNetProfit - compNetProfit;
    const marginDiffVsComp = recMarginPercent - compMarginPercent;

    // Competitor Benchmark Positioning
    let marketPosition = "NO_COMPETITOR_DATA";
    let marketRisk = "safe";

    if (compPrice > 0) {
      if (finalRecommended <= compPrice * 0.95) {
        marketPosition = "COMPETITIVE_ADVANTAGE";
        marketRisk = "advantage";
      } else if (finalRecommended <= compPrice * 1.05) {
        marketPosition = "MARKET_ALIGNED";
        marketRisk = "safe";
      } else if (finalRecommended <= compPrice * 1.10) {
        marketPosition = "SLIGHT_PREMIUM";
        marketRisk = "moderate";
      } else {
        marketPosition = "UNCOMPETITIVE_RISK";
        marketRisk = "risk";
      }
    }

    return {
      currentPrice: currentP,
      currentLoadedCost: Number(currentLoadedCost.toFixed(2)),
      currentNetProfit: Number(currentNetProfit.toFixed(2)),
      currentMarginPercent: Number(currentMarginPercent.toFixed(1)),

      targetMargin: Number(effectiveTargetMargin.toFixed(1)),
      baseTargetMargin: Number(targetMargin.toFixed(1)),
      durationMetrics,
      durationAdjustment,
      recommendedPrice: Number(finalRecommended.toFixed(2)),
      recLoadedCost: Number(recLoadedCost.toFixed(2)),
      recNetProfit: Number(recNetProfit.toFixed(2)),
      recMarginPercent: Number(recMarginPercent.toFixed(1)),

      unitProfitLift: Number(unitProfitLift.toFixed(2)),
      marginLiftPoints: Number(marginLiftPoints.toFixed(1)),
      monthlyProfitLift: Number(monthlyProfitLift.toFixed(2)),
      annualProfitLift: Number(annualProfitLift.toFixed(2)),

      compPrice,
      compCost: Number(compCost.toFixed(2)),
      compNetProfit: Number(compNetProfit.toFixed(2)),
      compMarginPercent: Number(compMarginPercent.toFixed(1)),

      compDelta: Number(compDelta.toFixed(2)),
      compDeltaPercent: Number(compDeltaPercent.toFixed(1)),
      priceDiffVsComp: Number(priceDiffVsComp.toFixed(2)),
      profitDiffVsComp: Number(profitDiffVsComp.toFixed(2)),
      marginDiffVsComp: Number(marginDiffVsComp.toFixed(1)),
      marketPosition,
      marketRisk,
    };
  }, [selectedProduct, targetMarginInput, competitorPriceInput, competitorCostInput, roundingStrategyInput, activeTimingRange, localTimingMap, backendSummary]);

  // Catalog Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const filteredCatalog = useMemo(() => {
    return catalog.filter((p) => {
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        p.sku.toLowerCase().includes(searchTerm.toLowerCase());
      const matchStatus =
        statusFilter === "all" ||
        (statusFilter === "underpriced" && p.currentMarginPercent < p.targetMarginPercent) ||
        (statusFilter === "optimal" && p.currentMarginPercent >= p.targetMarginPercent) ||
        (statusFilter === "risk" && p.marketRisk === "risk");
      return matchSearch && matchStatus;
    });
  }, [catalog, searchTerm, statusFilter]);

  const {
    page: catalogPage,
    setPage: setCatalogPage,
    totalPages: catalogTotalPages,
    paginatedItems: paginatedCatalog,
    totalItems: catalogTotalItems,
  } = usePagination(applyProductLimit(filteredCatalog, planLimits.productLimit));

  // Summary KPI Metrics
  const summaryMetrics = useMemo(() => {
    let totalAnnualLift = 0;
    let underpriced = 0;
    let optimal = 0;
    let competitiveAdvantage = 0;
    let competitorRisk = 0;
    let totalCurrentMargin = 0;
    let totalRecMargin = 0;

    catalog.forEach((p) => {
      const lift = Math.max(0, p.unitProfitLift * 30 * 12);
      totalAnnualLift += lift;
      totalCurrentMargin += p.currentMarginPercent;
      totalRecMargin += p.recommendedMarginPercent;

      if (p.currentMarginPercent < p.targetMarginPercent) underpriced++;
      else optimal++;

      if (p.marketRisk === "advantage" || p.marketRisk === "safe") competitiveAdvantage++;
      else if (p.marketRisk === "risk") competitorRisk++;
    });

    const avgCurrent = catalog.length > 0 ? Number((totalCurrentMargin / catalog.length).toFixed(1)) : 0;
    const avgRec = catalog.length > 0 ? Number((totalRecMargin / catalog.length).toFixed(1)) : 0;

    return {
      totalCatalog: catalog.length,
      totalAnnualLift: Number(totalAnnualLift.toFixed(2)),
      avgCurrentMargin: avgCurrent,
      avgRecMargin: avgRec,
      underpriced,
      optimal,
      competitiveAdvantage,
      competitorRisk,
    };
  }, [catalog]);

  // Enrich real-time storefront sold products with cost, profit & AI recommended price
  const realTimeProductRows = useMemo(() => {
    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };
    const defaultTargetMargin = Math.max(
      1,
      Math.min(85, parseFloat(backendSummary?.settings?.defaultTargetMarginPercent) || 25.0)
    );
    const defaultGwRate = 0.029;
    const defaultGwFixed = 0.3;

    return (realTimeProfit?.productBreakdown || []).map((item) => {
      const targetPid = normId(item.productId);
      const targetVid = normId(item.variantId);
      const matchedCatalog =
        catalog.find(
          (p) =>
            normId(p.productId) === targetPid &&
            targetVid &&
            normId(p.variantId) === targetVid
        ) ||
        catalog.find((p) => normId(p.productId) === targetPid) ||
        catalog.find((p) => p.title === item.title) ||
        null;

      const units = Math.max(0, Number(item.unitsSold || 0));
      const netSalesVal = Number(item.netSales || 0);
      const actualUnitCost = matchedCatalog
        ? Number(matchedCatalog.currentLoadedCost || 0)
        : units > 0 && item.totalCost > 0
          ? Number((item.totalCost / units).toFixed(2))
          : 0;
      const totalCostVal =
        matchedCatalog && units > 0
          ? Number((actualUnitCost * units).toFixed(2))
          : Number(item.totalCost || 0);
      const netProfitVal =
        matchedCatalog && units > 0
          ? Number((netSalesVal - totalCostVal).toFixed(2))
          : Number(item.netProfit || 0);
      const marginPercentVal =
        matchedCatalog && netSalesVal > 0
          ? Number(((netProfitVal / netSalesVal) * 100).toFixed(1))
          : Number(item.marginPercent || 0);

      let recommendedPrice = matchedCatalog?.recommendedPrice || 0;
      let recommendedNetProfit = matchedCatalog?.recommendedNetProfit || 0;

      if (!matchedCatalog && actualUnitCost > 0) {
        const avgPrice = Number(item.avgSellingPrice || 0);
        const estNonGwCost = Math.max(0, actualUnitCost - (avgPrice * defaultGwRate + defaultGwFixed));
        const denom = Math.max(0.05, 1 - defaultGwRate - defaultTargetMargin / 100);
        const rawRec = (estNonGwCost + defaultGwFixed) / denom;
        const floor = Math.floor(rawRec);
        recommendedPrice = Number((rawRec > floor + 0.99 ? floor + 1.99 : floor + 0.99).toFixed(2));
        const recGw = recommendedPrice * defaultGwRate + defaultGwFixed;
        recommendedNetProfit = Number((recommendedPrice - (estNonGwCost + recGw)).toFixed(2));
      }

      const actualUnitProfit =
        matchedCatalog && units > 0
          ? Number((netProfitVal / units).toFixed(2))
          : Number(item.unitNetProfit || 0);
      const unitLift =
        recommendedPrice > 0 && (matchedCatalog || actualUnitCost > 0)
          ? Number((recommendedNetProfit - actualUnitProfit).toFixed(2))
          : 0;
      const periodLift = Number((unitLift * units).toFixed(2));

      const rawVar = item.variantTitle || matchedCatalog?.variantTitle || "";
      const variantTitle = rawVar && rawVar !== "Default Title" ? rawVar : "";

      return {
        ...item,
        totalCost: totalCostVal,
        netProfit: netProfitVal,
        marginPercent: marginPercentVal,
        unitNetProfit: actualUnitProfit,
        variantTitle,
        matchedCatalog,
        actualUnitCost,
        recommendedPrice,
        recommendedNetProfit,
        unitLift,
        periodLift,
      };
    });
  }, [realTimeProfit, catalog, backendSummary]);

  const totalRealTimeProfitLift = useMemo(() => {
    return Number(
      realTimeProductRows
        .reduce((sum, r) => sum + Math.max(0, Number(r.periodLift || 0)), 0)
        .toFixed(2)
    );
  }, [realTimeProductRows]);
  const visibleRealTimeProductRows = useMemo(() => {
    return applyUnitCap(realTimeProductRows, planLimits.maxUnitsSold, planLimits.productLimit);
  }, [realTimeProductRows, planLimits.maxUnitsSold, planLimits.productLimit]);
  const realTimeProductPagination = usePagination(visibleRealTimeProductRows);
  const selectedStorefrontProductRow = realTimeProductRows.find(
    (item) => item.matchedCatalog === selectedProduct
  );
  const outcomeRecommendedPrice =
    selectedStorefrontProductRow?.recommendedPrice > 0
      ? selectedStorefrontProductRow.recommendedPrice
      : sim.recommendedPrice;

  const activePeriodBreakdownRows = useMemo(() => {
    const b = realTimeProfit?.breakdowns;
    if (!b) return [];
    if (breakdownGranularity === "weekly") return b.weekly || [];
    if (breakdownGranularity === "monthly") return b.monthly || [];
    return b.daily || [];
  }, [realTimeProfit, breakdownGranularity]);

  // Handle Apply Price to Shopify
  const handleApplyPriceToShopify = (prod, priceToApply) => {
    if (!prod?.productId) return;

    const form = new FormData();
    form.append("intent", "apply-price-to-shopify");
    form.append("productId", prod.productId);
    form.append("variantId", prod.variantId || "");
    form.append("newPrice", String(priceToApply));

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(`Updating price for "${prod.title}" to $${priceToApply}...`);
    }
  };

  // Save Store Defaults
  const handleSaveStoreDefaults = () => {
    const form = new FormData();
    form.append("intent", "save-settings");
    form.append("defaultTargetMarginPercent", settingsForm.defaultTargetMarginPercent);
    form.append("minimumMarginFloorPercent", settingsForm.minimumMarginFloorPercent);
    form.append("roundingStrategy", settingsForm.roundingStrategy);
    form.append("maxCompetitorPremiumPercent", settingsForm.maxCompetitorPremiumPercent);

    fetcher.submit(form, { method: "POST" });
    setIsSettingsModalOpen(false);

    if (shopify?.toast) {
      shopify.toast.show("Store-wide smart pricing defaults updated!");
    }
  };

  const rowMarkup = paginatedCatalog.map((p, index) => {
    const isUnderpriced = p.currentMarginPercent < p.targetMarginPercent;
    const isSelected = selectedProduct.productId === p.productId;

    return (
      <IndexTable.Row id={p.productId} key={p.productId} position={index} selected={isSelected}>
        <IndexTable.Cell>
          <Button
            variant="plain"
            onClick={() => handleSelectProduct(p)}
            textAlign="left"
          >
            <InlineStack gap="200" blockAlign="center">
              <Thumbnail size="small" source={p.imageUrl || ProductIcon} alt={p.title} />
              <BlockStack gap="050">
                <InlineStack gap="150" blockAlign="center" wrap>
                  <Text variant="bodyMd" fontWeight="bold" as="span">
                    {p.title}
                  </Text>
                  {p.variantTitle && (
                    <Badge tone="attention" size="small">
                      {p.variantTitle}
                    </Badge>
                  )}
                </InlineStack>
                <Text variant="bodyXs" tone="subdued" as="span">
                  SKU: {p.sku || "N/A"}
                </Text>
              </BlockStack>
            </InlineStack>
          </Button>
        </IndexTable.Cell>
        <IndexTable.Cell>${p.salePrice.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.currentLoadedCost.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={p.currentMarginPercent > 15 ? "success" : "critical"}>
            {p.currentMarginPercent}%
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>{p.targetMarginPercent}%</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone="highlight">
            ${p.recommendedPrice.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          {Array.isArray(p.competitors) && p.competitors.length > 0 ? (() => {
            const rowCompKey = `${p.productId}::${p.variantId || ""}`;
            const activeCompId = rowSelectedCompetitors[rowCompKey] || p.competitors[0].competitorId || "comp-1";
            const activeComp =
              p.competitors.find((c, cIdx) => (c.competitorId || `comp-${cIdx + 1}`) === activeCompId) ||
              p.competitors[0];
            return (
              <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                <BlockStack gap="100">
                  {p.competitors.length > 1 ? (
                    <Select
                      label="Competitor Store"
                      labelHidden
                      options={p.competitors.map((comp, cIdx) => ({
                        label: `${comp.storeName} ($${Number(comp.salePrice || 0).toFixed(2)})`,
                        value: comp.competitorId || `comp-${cIdx + 1}`,
                      }))}
                      value={activeCompId}
                      onChange={(val) =>
                        setRowSelectedCompetitors((prev) => ({ ...prev, [rowCompKey]: val }))
                      }
                    />
                  ) : (
                    <Badge tone="magic" size="small">{activeComp.storeName}</Badge>
                  )}
                  <InlineStack gap="150" blockAlign="center" wrap>
                    <Text variant="bodyMd" fontWeight="semibold" as="span">
                      ${Number(activeComp.salePrice || 0).toFixed(2)}
                    </Text>
                    <Text variant="bodyXs" tone={Number(activeComp.netProfit || 0) >= 0 ? "success" : "critical"} as="span">
                      Profit: ${Number(activeComp.netProfit || 0).toFixed(2)} ({Number(activeComp.netMarginPercent || 0).toFixed(1)}%)
                    </Text>
                  </InlineStack>
                </BlockStack>
              </Box>
            );
          })() : p.competitorPrice > 0 ? (
            <BlockStack gap="050">
              <Text variant="bodyMd" fontWeight="semibold" as="span">
                ${p.competitorPrice.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Profit: ${Number(p.competitorNetProfit || 0).toFixed(2)} ({p.competitorMarginPercent}%)
              </Text>
            </BlockStack>
          ) : (
            "-"
          )}
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={p.unitProfitLift > 0 ? "success" : "subdued"}>
            {p.unitProfitLift > 0 ? `+$${p.unitProfitLift.toFixed(2)}` : "$0.00"}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge
            tone={
              p.marketRisk === "advantage"
                ? "success"
                : p.marketRisk === "safe"
                  ? "info"
                  : p.marketRisk === "moderate"
                    ? "warning"
                    : "critical"
            }
          >
            {p.marketRisk === "advantage"
              ? "ADVANTAGE"
              : p.marketRisk === "safe"
                ? "ALIGNED"
                : p.marketRisk === "moderate"
                  ? "PREMIUM"
                  : "PRICE RISK"}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={isUnderpriced ? "critical" : "success"}>
            {isUnderpriced ? "UNDERPRICED" : "OPTIMAL"}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <InlineStack gap="150" wrap={false}>
            <Button
              size="slim"
              variant={isSelected ? "primary" : "secondary"}
              icon={isSelected ? CheckIcon : RefreshIcon}
              onClick={() => handleSelectProduct(p)}
            >
              {isSelected ? "Simulating ✓" : "Select Product"}
            </Button>
            {isUnderpriced && (
              <Button
                size="slim"
                variant="secondary"
                icon={CheckIcon}
                onClick={() => handleApplyPriceToShopify(p, p.recommendedPrice)}
              >
                Apply
              </Button>
            )}
          </InlineStack>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for All Saved Products Pricing Opportunities Matrix
  const mobileCardMarkup = paginatedCatalog.map((p) => {
    const isUnderpriced = p.currentMarginPercent < p.targetMarginPercent;
    const isSelected = selectedProduct.productId === p.productId;
    const handleCardSelect = () => handleSelectProduct(p);

    return (
      <Box
        key={`spa-mobile-${p.productId}`}
        borderWidth="025"
        borderColor={isSelected ? "border-brand" : "border"}
        borderRadius="300"
        padding="300"
        background={isSelected ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <Button
            variant="plain"
            onClick={handleCardSelect}
            textAlign="left"
            fullWidth
          >
            <BlockStack gap="250">
              <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                <InlineStack gap="200" blockAlign="center" wrap={false}>
                  <Thumbnail size="small" source={p.imageUrl || ProductIcon} alt={p.title} />
                  <BlockStack gap="050">
                    <Text variant="bodyMd" fontWeight="bold" as="span">
                      {p.title}
                    </Text>
                    <Text variant="bodyXs" tone="subdued" as="span">
                      SKU: {p.sku || "N/A"}
                    </Text>
                  </BlockStack>
                </InlineStack>
                <Badge tone={isUnderpriced ? "critical" : "success"}>
                  {isUnderpriced ? "UNDERPRICED" : "OPTIMAL"}
                </Badge>
              </InlineStack>

              <InlineStack gap="100" wrap>
                {p.variantTitle && (
                  <Badge tone="attention" size="small">
                    {p.variantTitle}
                  </Badge>
                )}
                <Badge
                  size="small"
                  tone={
                    p.marketRisk === "advantage"
                      ? "success"
                      : p.marketRisk === "safe"
                        ? "info"
                        : p.marketRisk === "moderate"
                          ? "warning"
                          : "critical"
                  }
                >
                  {p.marketRisk === "advantage"
                    ? "ADVANTAGE"
                    : p.marketRisk === "safe"
                      ? "ALIGNED"
                      : p.marketRisk === "moderate"
                        ? "PREMIUM"
                        : "PRICE RISK"}
                </Badge>
                {isSelected && (
                  <Badge tone="success" size="small">
                    Simulating
                  </Badge>
                )}
              </InlineStack>

              <Box
                background="bg-surface-secondary"
                borderRadius="200"
                padding="250"
              >
                <InlineGrid columns={2} gap="200">
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Rec. Price
                    </Text>
                    <Text variant="bodyMd" fontWeight="bold" tone="highlight" as="span">
                      ${p.recommendedPrice.toFixed(2)}
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Unit Lift
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={p.unitProfitLift > 0 ? "success" : "subdued"}
                      as="span"
                    >
                      {p.unitProfitLift > 0 ? `+$${p.unitProfitLift.toFixed(2)}` : "$0.00"}
                    </Text>
                  </BlockStack>
                </InlineGrid>
              </Box>

              <InlineGrid columns={2} gap="200">
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Price
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.salePrice.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Loaded Cost
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.currentLoadedCost.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Current Margin
                  </Text>
                  <Text
                    variant="bodySm"
                    fontWeight="bold"
                    tone={p.currentMarginPercent > 15 ? "success" : "critical"}
                    as="span"
                  >
                    {p.currentMarginPercent}%
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Target
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    {p.targetMarginPercent}%
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Competitors
                  </Text>
                  {Array.isArray(p.competitors) && p.competitors.length > 0 ? (() => {
                    const rowCompKey = `${p.productId}::${p.variantId || ""}`;
                    const activeCompId = rowSelectedCompetitors[rowCompKey] || p.competitors[0].competitorId || "comp-1";
                    const activeComp =
                      p.competitors.find((c, cIdx) => (c.competitorId || `comp-${cIdx + 1}`) === activeCompId) ||
                      p.competitors[0];
                    return (
                      <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        <BlockStack gap="100">
                          {p.competitors.length > 1 ? (
                            <Select
                              label="Competitor Store"
                              labelHidden
                              options={p.competitors.map((comp, cIdx) => ({
                                label: `${comp.storeName} ($${Number(comp.salePrice || 0).toFixed(2)})`,
                                value: comp.competitorId || `comp-${cIdx + 1}`,
                              }))}
                              value={activeCompId}
                              onChange={(val) =>
                                setRowSelectedCompetitors((prev) => ({ ...prev, [rowCompKey]: val }))
                              }
                            />
                          ) : (
                            <Badge tone="magic" size="small">{activeComp.storeName}</Badge>
                          )}
                          <Text variant="bodyXs" as="span">
                            <strong>${Number(activeComp.salePrice || 0).toFixed(2)}</strong> • Profit:{" "}
                            <Text as="span" tone={Number(activeComp.netProfit || 0) >= 0 ? "success" : "critical"} fontWeight="semibold">
                              ${Number(activeComp.netProfit || 0).toFixed(2)} ({Number(activeComp.netMarginPercent || 0).toFixed(1)}%)
                            </Text>
                          </Text>
                        </BlockStack>
                      </Box>
                    );
                  })() : p.competitorPrice > 0 ? (
                    <Text variant="bodySm" fontWeight="semibold" as="span">
                      ${p.competitorPrice.toFixed(2)}{" "}
                      <Text variant="bodyXs" tone="subdued" as="span">
                        (Profit: ${Number(p.competitorNetProfit || 0).toFixed(2)} • {p.competitorMarginPercent}%)
                      </Text>
                    </Text>
                  ) : (
                    <Text variant="bodySm" tone="subdued" as="span">
                      -
                    </Text>
                  )}
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Button>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <Button
              size="slim"
              variant={isSelected ? "primary" : "secondary"}
              icon={isSelected ? CheckIcon : RefreshIcon}
              onClick={handleCardSelect}
            >
              {isSelected ? "Simulating ✓" : "Select Product"}
            </Button>
            {isUnderpriced && (
              <Button
                size="slim"
                variant="secondary"
                icon={CheckIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  handleApplyPriceToShopify(p, p.recommendedPrice);
                }}
              >
                Apply
              </Button>
            )}
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  return (
    <Page
      title="MarginPilot AI - Smart Pricing Advisor"
      subtitle="Recommends the best selling price based on fully loaded costs and target margins, cross-checked with competitor intelligence."
      secondaryActions={[syncAction, refreshAction]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Smart Pricing Advisor..."
            description="Computing target margin recommendations, loaded costs, and competitor intelligence."
          />
        ) : (
          <>
            <BlockStack gap="500">
              {/* 1. DOCUMENT SPECIFICATION BANNER */}
              <Banner tone="info">
                <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h4">
                      What Smart Pricing Advisor Does (From App Specification)
                    </Text>
                    <Text variant="bodySm" as="p">
                      Recommends the best selling price based on fully loaded costs and target margins - turning profit calculations into concrete pricing actions. Combines internal cost reality with external competitor market intelligence (Feature #4) so pricing decisions reflect both what the business needs and what the market supports.
                    </Text>
                  </BlockStack>
                </InlineStack>
              </Banner>

              {/* 2. TOP EXECUTIVE SUMMARY BAR */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      ANNUAL PROFIT LIFT
                    </Text>
                    <Text variant="heading2xl" as="p" tone="success">
                      +${summaryMetrics.totalAnnualLift.toFixed(2)}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Aligning underpriced SKUs
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      AVERAGE MARGIN LIFT
                    </Text>
                    <InlineStack gap="150" blockAlign="baseline">
                      <Text variant="headingXl" as="p" tone="subdued">
                        {summaryMetrics.avgCurrentMargin}%
                      </Text>
                      <Icon source={ArrowRightIcon} tone="subdued" />
                      <Text variant="headingXl" as="p" tone="success">
                        {summaryMetrics.avgRecMargin}%
                      </Text>
                    </InlineStack>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Store-wide net margin lift
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      UNDERPRICED SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {summaryMetrics.underpriced}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Below target margin
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      MARKET COMPETITIVE SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="highlight">
                      {summaryMetrics.competitiveAdvantage}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      At or below competitor price
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* 3. REAL-TIME STOREFRONT SALES, REVENUE & SMART PRICING (ACTUAL ORDERS) */}
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          Real-Time Storefront Sales, Revenue &amp; Recommended Pricing (Actual Orders)
                        </Text>
                        <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                          {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                        </Badge>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Live Shopify storefront units sold, sales &amp; revenue, loaded costs, and AI recommended price lift — daywise, weekwise, and monthwise.
                      </Text>
                    </BlockStack>
                    <Button
                      variant="primary"
                      icon={RefreshIcon}
                      loading={isSyncingOrders}
                      onClick={handleSyncOrders}
                    >
                      Sync Store Orders
                    </Button>
                  </InlineStack>

                  {orderFetcher.data?.intent === "sync_orders" && (
                    <Banner
                      tone={orderFetcher.data.ok ? "success" : "critical"}
                      title={
                        orderFetcher.data.ok
                          ? `Synced ${orderFetcher.data.syncedCount} orders from Shopify`
                          : `Order sync error: ${orderFetcher.data.error}`
                      }
                    />
                  )}

                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    {!mdUp ? (
                      <Box width="100%">
                        <Select
                          label="Date range"
                          labelHidden
                          options={[
                            { label: "Today", value: "today", disabled: !planLimits.allowedPeriods.includes("today") },
                            { label: "Yesterday", value: "yesterday", disabled: !planLimits.allowedPeriods.includes("yesterday") },
                            { label: "7 Days", value: "7d", disabled: !planLimits.allowedPeriods.includes("7d") },
                            { label: "30 Days", value: "30d", disabled: !planLimits.allowedPeriods.includes("30d") },
                            { label: "90 Days", value: "90d", disabled: !planLimits.allowedPeriods.includes("90d") },
                            { label: "This Year", value: "year", disabled: !planLimits.allowedPeriods.includes("year") },
                            { label: "All Time", value: "all", disabled: !planLimits.allowedPeriods.includes("all") },
                            { label: "Custom", value: "custom", disabled: !planLimits.allowedPeriods.includes("custom") },
                          ]}
                          value={activeOrderPeriod}
                          onChange={(val) => handleOrderPeriodChange(val)}
                        />
                      </Box>
                    ) : (
                      <ButtonGroup variant="segmented">
                        {[
                          { id: "today", label: "Today" },
                          { id: "yesterday", label: "Yesterday" },
                          { id: "7d", label: "7 Days" },
                          { id: "30d", label: "30 Days" },
                          { id: "90d", label: "90 Days" },
                          { id: "year", label: "This Year" },
                          { id: "all", label: "All Time" },
                          { id: "custom", label: "Custom" },
                        ].map((opt) => (
                          <Button
                            key={opt.id}
                            pressed={activeOrderPeriod === opt.id}
                            disabled={!planLimits.allowedPeriods.includes(opt.id)}
                            icon={!planLimits.allowedPeriods.includes(opt.id) ? LockIcon : undefined}
                            onClick={() => handleOrderPeriodChange(opt.id)}
                          >
                            {opt.label}
                          </Button>
                        ))}
                      </ButtonGroup>
                    )}

                    {activeOrderPeriod === "custom" && (
                      <InlineStack gap="200" blockAlign="end" wrap>
                        <TextField
                          label="Start Date"
                          type="date"
                          value={customStart}
                          onChange={setCustomStart}
                          autoComplete="off"
                        />
                        <TextField
                          label="End Date"
                          type="date"
                          value={customEnd}
                          onChange={setCustomEnd}
                          autoComplete="off"
                        />
                        <Button onClick={handleApplyCustomDates}>Apply Range</Button>
                      </InlineStack>
                    )}
                  </InlineStack>

                  {realTimeProfit?.summary ? (
                    <BlockStack gap="400">
                      <PlanLockOverlay
                        isLocked={planLimits.lockRealTimeSummaryBoxes}
                        title="Storefront Sales Summary Locked"
                        description="Summary storefront metrics are not available on the Free plan. Upgrade to unlock."
                      >
                        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                          <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                            <BlockStack gap="100">
                              <Text as="p" variant="bodySm" tone="subdued">Units Sold &amp; Orders</Text>
                              <Text as="p" variant="headingLg">
                                {realTimeProfit.summary.unitsSold} units
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Across {realTimeProfit.summary.orderCount} orders (AOV {fmtMoney(realTimeProfit.summary.avgOrderValue)})
                              </Text>
                            </BlockStack>
                          </Box>

                          <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                            <BlockStack gap="100">
                              <Text as="p" variant="bodySm" tone="subdued">Sales &amp; Revenue Happened</Text>
                              <Text as="p" variant="headingLg">
                                {fmtMoney(realTimeProfit.summary.totalRevenueWithShipping ?? realTimeProfit.summary.netSales)}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Net Sales {fmtMoney(realTimeProfit.summary.netSales)} · Gross {fmtMoney(realTimeProfit.summary.grossSales)}
                              </Text>
                            </BlockStack>
                          </Box>

                          <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                            <BlockStack gap="100">
                              <InlineStack align="space-between">
                                <Text as="p" variant="bodySm" tone="subdued">Actual Profit &amp; Cost</Text>
                                <Badge tone={realTimeProfit.summary.marginPercent >= 15 ? "success" : "warning"}>
                                  {`${realTimeProfit.summary.marginPercent}% margin`}
                                </Badge>
                              </InlineStack>
                              <Text
                                as="p"
                                variant="headingLg"
                                tone={realTimeProfit.summary.netProfit >= 0 ? "success" : "critical"}
                              >
                                {fmtMoney(realTimeProfit.summary.netProfit)}
                              </Text>
                              < Text as="p" variant="bodySm" tone="subdued">
                                Total Costs {fmtMoney(realTimeProfit.summary.totalAllCosts)}
                              </Text>
                            </BlockStack>
                          </Box>

                          <Box padding="300" background="bg-surface-success" borderRadius="200">
                            <BlockStack gap="100">
                              <Text as="p" variant="bodySm" tone="success" fontWeight="semibold">
                                Recommended Price Lift
                              </Text>
                              <Text as="p" variant="headingLg" tone="success">
                                +{fmtMoney(totalRealTimeProfitLift)}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Extra profit on {realTimeProfit.summary.unitsSold} sold units at AI prices
                              </Text>
                            </BlockStack>
                          </Box>
                        </InlineGrid>
                      </PlanLockOverlay>

                      {/* Daywise / Weekwise / Monthwise Breakdown */}
                      <BlockStack gap="300">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <BlockStack gap="050">
                            <Text as="h3" variant="headingSm">
                              Units Sold, Sales &amp; Revenue Breakdown ({breakdownGranularity === "daily" ? "Daywise" : breakdownGranularity === "weekly" ? "Weekwise" : "Monthwise"})
                            </Text>
                            <Text as="p" variant="bodyXs" tone="subdued">
                              Switch between Daywise, Weekwise, and Monthwise to see exact units sold, sales &amp; revenue, costs, and net profit.
                            </Text>
                          </BlockStack>
                          <ButtonGroup variant="segmented">
                            <Button
                              pressed={breakdownGranularity === "daily"}
                              onClick={() => setBreakdownGranularity("daily")}
                            >
                              Daywise
                            </Button>
                            <Button
                              pressed={breakdownGranularity === "weekly"}
                              onClick={() => setBreakdownGranularity("weekly")}
                            >
                              Weekwise
                            </Button>
                            <Button
                              pressed={breakdownGranularity === "monthly"}
                              onClick={() => setBreakdownGranularity("monthly")}
                            >
                              Monthwise
                            </Button>
                          </ButtonGroup>
                        </InlineStack>

                        {activePeriodBreakdownRows.length > 0 ? (
                          !mdUp ? (
                            <BlockStack gap="250">
                              {activePeriodBreakdownRows.slice(0, 15).map((row, idx) => (
                                <Box
                                  key={`spa-period-mobile-${row.key}-${idx}`}
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="300"
                                  padding="300"
                                  background="bg-surface"
                                >
                                  <BlockStack gap="250">
                                    <InlineStack align="space-between" blockAlign="center" gap="200">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {row.label}
                                      </Text>
                                      <Badge tone={row.marginPercent >= 25 ? "success" : row.marginPercent >= 10 ? "info" : row.marginPercent >= 0 ? "warning" : "critical"}>
                                        {`${row.marginPercent}%`}
                                      </Badge>
                                    </InlineStack>
                                    <InlineGrid columns={2} gap="200">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Orders</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{row.orders}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Units Sold</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{`${row.unitsSold} units`}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Gross Sales</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(row.grossSales)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Sales &amp; Revenue</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(row.totalRevenue)}</Text>
                                        {row.totalRevenue !== row.netSales && (
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Net Sales {fmtMoney(row.netSales)}
                                          </Text>
                                        )}
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Total Costs</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(row.totalCosts)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                        <Text as="span" variant="bodySm" fontWeight="bold" tone={row.netProfit >= 0 ? "success" : "critical"}>
                                          {fmtMoney(row.netProfit)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Avg Unit Price</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(row.avgUnitPrice)}</Text>
                                      </BlockStack>
                                    </InlineGrid>
                                  </BlockStack>
                                </Box>
                              ))}
                            </BlockStack>
                          ) : (
                            <IndexTable
                              resourceName={{ singular: "period", plural: "periods" }}
                              itemCount={activePeriodBreakdownRows.slice(0, 15).length}
                              selectable={false}
                              headings={[
                                { title: breakdownGranularity === "daily" ? "Day" : breakdownGranularity === "weekly" ? "Week" : "Month" },
                                { title: "Orders" },
                                { title: "Units Sold" },
                                { title: "Gross Sales" },
                                { title: "Net Sales & Revenue" },
                                { title: "Total Costs" },
                                { title: "Net Profit" },
                                { title: "Margin" },
                                { title: "Avg Unit Price" },
                              ]}
                            >
                              {activePeriodBreakdownRows.slice(0, 15).map((row, idx) => (
                                <IndexTable.Row id={`spa-period-${row.key}-${idx}`} key={`spa-period-${row.key}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd" fontWeight="semibold">
                                      {row.label}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{row.orders}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone="info">{`${row.unitsSold} units`}</Badge>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(row.grossSales)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" fontWeight="semibold">{fmtMoney(row.totalRevenue)}</Text>
                                      {row.totalRevenue !== row.netSales && (
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Net Sales {fmtMoney(row.netSales)}
                                        </Text>
                                      )}
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(row.totalCosts)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" fontWeight="semibold" tone={row.netProfit >= 0 ? "success" : "critical"}>
                                      {fmtMoney(row.netProfit)}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone={row.marginPercent >= 25 ? "success" : row.marginPercent >= 10 ? "info" : row.marginPercent >= 0 ? "warning" : "critical"}>
                                      {`${row.marginPercent}%`}
                                    </Badge>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(row.avgUnitPrice)}</IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                          )
                        ) : (
                          <Box padding="400" background="bg-surface-secondary" borderRadius="200">
                            <Text as="p" tone="subdued" alignment="center">
                              No storefront orders found for this period. Click &quot;Sync Store Orders&quot; or choose another date range.
                            </Text>
                          </Box>
                        )}
                      </BlockStack>

                      {/* Product-level Real Storefront Sales & Recommended Price */}
                      {realTimeProductRows.length > 0 && (
                        <BlockStack gap="200">
                          <Text as="h3" variant="headingSm">
                            Storefront Product Sales &amp; Recommended Price ({activeOrderPeriod})
                          </Text>
                          {!mdUp ? (
                            <BlockStack gap="300">
                              {realTimeProductPagination.paginatedItems.map((item, idx) => (
                                <Box
                                  key={`spa-rt-mobile-${item.productId}-${idx}`}
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="300"
                                  padding="300"
                                  background="bg-surface"
                                >
                                  <BlockStack gap="250">
                                    <InlineStack align="space-between" blockAlign="start" gap="200">
                                      <BlockStack gap="050">
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          {item.matchedCatalog ? (
                                            <Button
                                              variant="plain"
                                              textAlign="left"
                                              onClick={() => handleSelectProduct(item.matchedCatalog)}
                                            >
                                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                                {item.title}
                                              </Text>
                                            </Button>
                                          ) : (
                                            <Text as="span" variant="bodyMd" fontWeight="semibold">
                                              {item.title}
                                            </Text>
                                          )}
                                          {item.variantTitle && item.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {item.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                        <InlineStack gap="150" wrap>
                                          {item.sku && <Text as="span" variant="bodyXs" tone="subdued">SKU: {item.sku}</Text>}
                                          {!item.hasCostProfile && <Badge tone="warning">Missing COGS</Badge>}
                                        </InlineStack>
                                      </BlockStack>
                                      {item.recommendedPrice > 0 ? (
                                        <Badge tone="success">
                                          {`$${item.recommendedPrice.toFixed(2)}`}
                                        </Badge>
                                      ) : (
                                        <Text as="span" variant="bodySm" tone="subdued">-</Text>
                                      )}
                                    </InlineStack>
                                    <InlineGrid columns={2} gap="200">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Units Sold</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{item.unitsSold}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Sales &amp; Revenue</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.netSales)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Avg Actual Price</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.avgSellingPrice)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Cost / Unit</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          {item.actualUnitCost > 0 ? fmtMoney(item.actualUnitCost) : "-"}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Actual Profit</Text>
                                        <Text as="span" variant="bodySm" fontWeight="bold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                          {fmtMoney(item.netProfit)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {item.marginPercent}% margin
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Period Lift</Text>
                                        {item.periodLift > 0 ? (
                                          <Text as="span" variant="bodySm" fontWeight="semibold" tone="success">
                                            +{fmtMoney(item.periodLift)}
                                          </Text>
                                        ) : (
                                          <Text as="span" variant="bodySm" tone="subdued">$0.00</Text>
                                        )}
                                      </BlockStack>
                                    </InlineGrid>
                                    <InlineStack gap="200" wrap>
                                      <Button
                                        size="slim"
                                        icon={ViewIcon}
                                        onClick={() => handleOpenRtProductModal(item)}
                                      >
                                        History
                                      </Button>
                                      {item.matchedCatalog && item.recommendedPrice > 0 && (
                                        <Button
                                          size="slim"
                                          variant="primary"
                                          onClick={() => handleApplyPriceToShopify(item.matchedCatalog, item.recommendedPrice)}
                                        >
                                          Apply
                                        </Button>
                                      )}
                                    </InlineStack>
                                  </BlockStack>
                                </Box>
                              ))}
                            </BlockStack>
                          ) : (
                            <IndexTable
                              resourceName={{ singular: "sold product", plural: "sold products" }}
                              itemCount={realTimeProductPagination.paginatedItems.length}
                              selectable={false}
                              headings={[
                                { title: "Product" },
                                { title: "Units Sold" },
                                { title: "Sales & Revenue" },
                                { title: "Avg Actual Price" },
                                { title: "Cost / Unit" },
                                { title: "Actual Profit" },
                                { title: "Recommended Price" },
                                { title: "Period Lift" },
                                { title: "Actions" },
                              ]}
                            >
                              {realTimeProductPagination.paginatedItems.map((item, idx) => (
                                <IndexTable.Row id={`spa-rt-${item.productId}-${idx}`} key={`spa-rt-${item.productId}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        {item.matchedCatalog ? (
                                          <Button
                                            variant="plain"
                                            textAlign="left"
                                            onClick={() => handleSelectProduct(item.matchedCatalog)}
                                          >
                                            <Text as="span" variant="bodyMd" fontWeight="semibold">
                                              {item.title}
                                            </Text>
                                          </Button>
                                        ) : (
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {item.title}
                                          </Text>
                                        )}
                                        {item.variantTitle && item.variantTitle !== "Default Title" && (
                                          <Badge tone="attention" size="small">
                                            {item.variantTitle}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      <InlineStack gap="150">
                                        {item.sku && <Text as="span" variant="bodyXs" tone="subdued">SKU: {item.sku}</Text>}
                                        {!item.hasCostProfile && <Badge tone="warning">Missing COGS</Badge>}
                                      </InlineStack>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.avgSellingPrice)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.actualUnitCost > 0 ? fmtMoney(item.actualUnitCost) : "-"}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" fontWeight="semibold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.netProfit)}
                                      </Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        {item.marginPercent}% margin
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.recommendedPrice > 0 ? (
                                      <Badge tone="success">
                                        {`$${item.recommendedPrice.toFixed(2)}`}
                                      </Badge>
                                    ) : (
                                      <Text as="span" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.periodLift > 0 ? (
                                      <Text as="span" fontWeight="semibold" tone="success">
                                        +{fmtMoney(item.periodLift)}
                                      </Text>
                                    ) : (
                                      <Text as="span" tone="subdued">$0.00</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150">
                                      <Button
                                        size="slim"
                                        icon={ViewIcon}
                                        onClick={() => handleOpenRtProductModal(item)}
                                      >
                                        History
                                      </Button>
                                      {item.matchedCatalog && item.recommendedPrice > 0 && (
                                        <Button
                                          size="slim"
                                          variant="primary"
                                          onClick={() => handleApplyPriceToShopify(item.matchedCatalog, item.recommendedPrice)}
                                        >
                                          Apply
                                        </Button>
                                      )}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                          )}
                          <ListPagination
                            page={realTimeProductPagination.page}
                            totalPages={realTimeProductPagination.totalPages}
                            totalItems={realTimeProductPagination.totalItems}
                            onPageChange={realTimeProductPagination.setPage}
                          />
                        </BlockStack>
                      )}
                    </BlockStack>
                  ) : (
                    <Banner tone="info">
                      No store orders synced yet. Click &quot;Sync Store Orders&quot; above to pull real Shopify orders and view daywise, weekwise, and monthwise units sold, sales &amp; revenue, and AI recommended pricing.
                    </Banner>
                  )}
                </BlockStack>
              </Card>

              {/* 4. INTERACTIVE SMART PRICING SIMULATOR & INSPECTOR */}
              <Box id="smart-pricing-simulator-section">
                <Card>
                  <BlockStack gap="400">
                    {/* Header */}
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <BlockStack gap="100">
                        <InlineStack gap="200" blockAlign="center">
                          <Text variant="headingMd" as="h2">
                            Interactive Smart Pricing Simulator &amp; Fee Optimizer
                          </Text>
                          {selectedProduct?.productId && (
                            <Badge tone="success">ACTIVE SIMULATION</Badge>
                          )}
                        </InlineStack>
                        <Text variant="bodySm" tone="subdued" as="p">
                          Find the selling price needed to cover each product&apos;s costs and meet your target net margin.
                        </Text>
                      </BlockStack>
                    </InlineStack>

                    {/* Active Product Banner */}
                    {catalog.length === 0 || !selectedProduct?.productId ? (
                      <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <Text variant="bodyMd" tone="subdued" as="p">
                            No saved products available to simulate. Please save a product profile in the AI Profit Calculator first.
                          </Text>
                          <Button variant="primary" size="slim" url="/app">
                            Go to AI Profit Calculator
                          </Button>
                        </InlineStack>
                      </Box>
                    ) : (
                      <Box background="bg-surface-selected" padding="300" borderRadius="200" borderColor="border-focus" borderWidth="050">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                          <InlineStack gap="300" blockAlign="center">
                            <Thumbnail size="small" source={selectedProduct.imageUrl || ProductIcon} alt={selectedProduct.title} />
                            <BlockStack gap="050">
                              <InlineStack gap="200" blockAlign="center" wrap>
                                <Text variant="bodyMd" fontWeight="bold" as="span">
                                  Selected for Simulation: {selectedProduct.title}
                                </Text>
                                {selectedProduct.variantTitle && (
                                  <Badge tone="attention">Variant: {selectedProduct.variantTitle}</Badge>
                                )}
                                <Badge tone="info">SKU: {selectedProduct.sku || "N/A"}</Badge>
                              </InlineStack>
                              <Text variant="bodyXs" tone="subdued" as="p">
                                Current Price: <strong>${sim.currentPrice.toFixed(2)}</strong> | Loaded Cost: <strong>${sim.currentLoadedCost.toFixed(2)}</strong> | Current Profit: <strong>${sim.currentNetProfit.toFixed(2)} ({sim.currentMarginPercent}%)</strong>
                              </Text>
                            </BlockStack>
                          </InlineStack>
                          <Badge
                            tone={
                              sim.marketRisk === "advantage"
                                ? "success"
                                : sim.marketRisk === "safe"
                                  ? "info"
                                  : sim.marketRisk === "moderate"
                                    ? "warning"
                                    : "critical"
                            }
                          >
                            {sim.marketPosition.replace("_", " ")}
                          </Badge>
                        </InlineStack>
                      </Box>
                    )}

                    {/* Simulator Controls & Side-by-Side Comparison */}
                    <InlineGrid columns={{ xs: 1, md: "1.1fr 1.3fr" }} gap="500">
                      {/* Left: Input Levers */}
                      <BlockStack gap="300">
                        <Text variant="headingSm" as="h4">
                          Pricing Parameters &amp; Market Intelligence
                        </Text>

                        <PercentageField
                          label="Target Desired Net Margin (%)"
                          min={0}
                          max={100}
                          value={targetMarginInput}
                          onChange={setTargetMarginInput}
                          helpText="The net margin percentage you want to guarantee after all costs"
                          autoComplete="off"
                        />

                        <InlineGrid columns={{ xs: 1, sm: 2 }} gap="200">
                          <DollarField
                            label="Competitor Benchmark Price ($)"
                            value={competitorPriceInput}
                            onChange={(val) => {
                              const nextPrice = parseFloat(val) || 0;
                              const curCost = parseFloat(competitorCostInput) || 0;
                              if (val !== "" && curCost > 0 && nextPrice < curCost) {
                                setCompetitorInputErrors((prev) => ({
                                  ...prev,
                                  price:
                                    "Not a valid value: total costs exceed selling price and would cause negative profit.",
                                }));
                              } else {
                                setCompetitorInputErrors({});
                              }
                              setCompetitorPriceInput(val);
                            }}
                            error={competitorInputErrors.price}
                            helpText="Rival store selling price"
                            autoComplete="off"
                          />
                          <DollarField
                            label="Competitor Est. Deductions ($)"
                            value={competitorCostInput}
                            onChange={(val) => {
                              if (val !== "") {
                                const curPrice = parseFloat(competitorPriceInput) || 0;
                                const oldCost = parseFloat(competitorCostInput) || 0;
                                const nextCost = parseFloat(val) || 0;
                                if (
                                  curPrice > 0 &&
                                  nextCost > curPrice &&
                                  (oldCost <= curPrice || nextCost > oldCost)
                                ) {
                                  setCompetitorInputErrors((prev) => ({
                                    ...prev,
                                    cost: "Not a valid value: total costs exceed selling price and would cause negative profit.",
                                  }));
                                  return;
                                }
                              }
                              setCompetitorInputErrors((prev) => {
                                const next = { ...prev };
                                delete next.cost;
                                if ((parseFloat(competitorPriceInput) || 0) >= (parseFloat(val) || 0)) {
                                  delete next.price;
                                }
                                return next;
                              });
                              setCompetitorCostInput(val);
                            }}
                            error={competitorInputErrors.cost}
                            helpText="Est. competitor cost & fulfillment"
                            autoComplete="off"
                          />
                        </InlineGrid>

                        <Select
                          label="Price Rounding Strategy"
                          options={[
                            { label: "Psychological Charm Ending ($X.99)", value: "99" },
                            { label: "High-Value Ending ($X.95)", value: "95" },
                            { label: "Nearest Whole Dollar ($X.00)", value: "round" },
                            { label: "Exact Calculated Price", value: "exact" },
                          ]}
                          value={roundingStrategyInput}
                          onChange={(val) => setRoundingStrategyInput(val)}
                          helpText="Formats recommended prices to match customer expectations"
                        />

                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="100">
                            <Text variant="bodyXs" fontWeight="bold" as="p">
                              Underlying Fully Loaded Cost Structure:
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              • Base Supplier COGS: ${(parseFloat(selectedProduct.cogs) || 0).toFixed(2)}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              • Packaging & Labor: ${((parseFloat(selectedProduct.packagingCost) || 1.80) + (parseFloat(selectedProduct.handlingLabor) || 1.20)).toFixed(2)}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              • Carrier Shipping Gap: ${(parseFloat(selectedProduct.carrierDeficit) || 2.50).toFixed(2)}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              • Payment Gateway Fees: {((parseFloat(selectedProduct.gatewayRate) || 0.029) * 100).toFixed(1)}% + ${(parseFloat(selectedProduct.gatewayFixed) || 0.30).toFixed(2)}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              • Ad CAC & Returns: ${((parseFloat(selectedProduct.adSpendPerUnit) || 0) + ((parseFloat(selectedProduct.returnRate) || 0.06) * (parseFloat(selectedProduct.returnCost) || 14.50))).toFixed(2)}
                            </Text>
                            <Divider />
                            <Text variant="bodyXs" as="p">
                              • Competitor Est. Profit:{" "}
                              {sim.compPrice > 0 ? (
                                <>
                                  <strong>${sim.compNetProfit.toFixed(2)}</strong> ({sim.compMarginPercent.toFixed(1)}% margin)
                                </>
                              ) : (
                                <strong>---</strong>
                              )}
                            </Text>
                          </BlockStack>
                        </Box>
                      </BlockStack>

                      {/* Right: Side-by-Side Comparison & Recommendation Card */}
                      <Box
                        background={sim.unitProfitLift > 0 ? "bg-surface-success" : "bg-surface-secondary"}
                        padding="400"
                        borderRadius="300"
                        borderWidth="025"
                        borderColor={sim.unitProfitLift > 0 ? "border-success" : "border-secondary"}
                      >
                        <BlockStack gap="300">
                          <InlineStack align="space-between">
                            <Text variant="headingSm" as="h4">
                              Recommended Price &amp; Profit Lift Outcome
                            </Text>
                            <Badge tone={sim.unitProfitLift > 0 ? "success" : "info"}>
                              {sim.unitProfitLift > 0 ? `+${sim.marginLiftPoints}% MARGIN LIFT` : "OPTIMAL"}
                            </Badge>
                          </InlineStack>

                          {/* 3-Way Side-by-side comparison: Current Store vs AI Recommended vs Competitor Benchmark */}
                          <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
                            {/* Box 1: Current Price */}
                            <Box background="bg-surface" padding="300" borderRadius="200" borderColor="border-subdued" borderWidth="025">
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span" fontWeight="semibold">CURRENT PRICE</Text>
                                <Text variant="headingXl" as="p" fontWeight="bold">
                                  ${sim.currentPrice.toFixed(2)}
                                </Text>
                                <Text variant="bodySm" tone={sim.currentNetProfit > 0 ? "subdued" : "critical"} as="p">
                                  Profit: ${sim.currentNetProfit.toFixed(2)}
                                </Text>
                                <Text variant="bodyXs" tone={sim.currentNetProfit > 0 ? "subdued" : "critical"} as="p">
                                  ({sim.currentMarginPercent}% Margin)
                                </Text>
                              </BlockStack>
                            </Box>

                            {/* Box 2: AI Recommended Price */}
                            <Box background="bg-surface" padding="300" borderRadius="200" borderColor="border-success" borderWidth="050">
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="success" fontWeight="bold" as="span">
                                  RECOMMENDED PRICE
                                </Text>
                                <InlineStack gap="100" blockAlign="center" wrap={false}>
                                  <Text variant="headingXl" as="p" fontWeight="bold" tone="success">
                                    ${outcomeRecommendedPrice.toFixed(2)}
                                  </Text>
                                  <Tooltip content="Best selling price based on your costs and target margin.">
                                    <Box as="span">
                                      <Icon source={InfoIcon} tone="subdued" />
                                    </Box>
                                  </Tooltip>
                                </InlineStack>
                                {(() => {
                                  const realUnits = Math.max(0, Number(selectedStorefrontProductRow?.unitsSold || 0));
                                  const hasRealUnits = realUnits > 0;
                                  const recUnitProfit =
                                    selectedStorefrontProductRow?.recommendedPrice > 0 &&
                                      selectedStorefrontProductRow?.recommendedNetProfit !== undefined
                                      ? Number(selectedStorefrontProductRow.recommendedNetProfit)
                                      : sim.recNetProfit;
                                  const recMarginPct =
                                    outcomeRecommendedPrice > 0
                                      ? Number(((recUnitProfit / outcomeRecommendedPrice) * 100).toFixed(1))
                                      : sim.recMarginPercent;
                                  const suggestedTotalProfit = hasRealUnits
                                    ? Number((recUnitProfit * realUnits).toFixed(2))
                                    : recUnitProfit;
                                  return (
                                    <>
                                      <Text
                                        variant="bodySm"
                                        tone={suggestedTotalProfit >= 0 ? "success" : "critical"}
                                        as="p"
                                      >
                                        Suggested Profit{hasRealUnits ? ` (${realUnits} unit${realUnits === 1 ? "" : "s"})` : ""}: {fmtMoney(suggestedTotalProfit)}
                                      </Text>
                                      <Text
                                        variant="bodyXs"
                                        tone={recMarginPct >= 0 ? "subdued" : "critical"}
                                        as="p"
                                      >
                                        ({recMarginPct.toFixed(1)}% Margin{hasRealUnits && realUnits > 1 ? ` · ${fmtMoney(recUnitProfit)}/unit` : ""})
                                      </Text>
                                    </>
                                  );
                                })()}
                              </BlockStack>
                            </Box>

                            {/* Box 3: Competitor Benchmark */}
                            <Box background="bg-surface" padding="300" borderRadius="200" borderColor="border-highlight" borderWidth="025">
                              <BlockStack gap="050">
                                <InlineStack align="space-between" blockAlign="center" wrap>
                                  <Text variant="bodyXs" tone="highlight" fontWeight="bold" as="span">COMPETITOR STORE</Text>
                                  {Array.isArray(selectedProduct.competitors) && selectedProduct.competitors.length > 0 && (
                                    <Badge tone="magic" size="small">
                                      {selectedProduct.competitors.length} store{selectedProduct.competitors.length === 1 ? "" : "s"}
                                    </Badge>
                                  )}
                                </InlineStack>
                                {sim.compPrice > 0 ? (
                                  <>
                                    <Text variant="headingXl" as="p" fontWeight="bold" tone="highlight">
                                      ${sim.compPrice.toFixed(2)}
                                    </Text>
                                    <Text variant="bodySm" tone="subdued" as="p">
                                      Est. Profit: ${sim.compNetProfit.toFixed(2)}
                                    </Text>
                                    <Text variant="bodyXs" tone={sim.compMarginPercent >= 15 ? "subdued" : "critical"} as="p">
                                      ({sim.compMarginPercent.toFixed(1)}% Est. Margin)
                                    </Text>
                                  </>
                                ) : (
                                  <>
                                    <Text variant="headingXl" as="p" fontWeight="bold" tone="subdued">
                                      ---
                                    </Text>
                                    <Text variant="bodySm" tone="subdued" as="p">
                                      Est. Profit: ---
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      (Not set in Calculator / Hidden Cost)
                                    </Text>
                                  </>
                                )}
                                {Array.isArray(selectedProduct.competitors) && selectedProduct.competitors.length > 0 && (
                                  <Box paddingBlockStart="100">
                                    <Select
                                      label="Select Competitor Store"
                                      labelHidden
                                      options={selectedProduct.competitors.map((comp, idx) => ({
                                        label: `${comp.storeName} - $${Number(comp.salePrice || 0).toFixed(2)}`,
                                        value: comp.competitorId || `comp-${idx + 1}`,
                                      }))}
                                      value={selectedCompetitorId || selectedProduct.competitors[0].competitorId || "comp-1"}
                                      onChange={(val) => {
                                        setSelectedCompetitorId(val);
                                        const match = selectedProduct.competitors.find(
                                          (c, idx) => (c.competitorId || `comp-${idx + 1}`) === val
                                        );
                                        if (match) {
                                          setCompetitorPriceInput(String(match.salePrice || 0));
                                          setCompetitorCostInput(String(match.totalDeductions || 0));
                                        }
                                      }}
                                    />
                                  </Box>
                                )}
                              </BlockStack>
                            </Box>
                          </InlineGrid>

                          {/* Hidden Cost Detector Duration Profit & Margin Basis */}
                          <Box background="bg-surface" padding="300" borderRadius="200" borderColor="border-subdued" borderWidth="025">
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" wrap>
                                <Text variant="bodyXs" fontWeight="bold" as="span">
                                  Hidden Cost Duration Profit &amp; Margin Basis
                                </Text>
                                <Badge tone="info">
                                  {`Duration: ${sim.durationMetrics?.rangeLabel || "Last 30 Days"}`}
                                </Badge>
                              </InlineStack>
                              <InlineGrid columns={{ xs: 2, sm: 4 }} gap="200">
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="span">Avg Profit</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="span">
                                    ${(sim.durationMetrics?.avgProfit ?? 0).toFixed(2)}
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="span">Avg Margin</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="span">
                                    {(sim.durationMetrics?.avgMargin ?? 0).toFixed(1)}%
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="span">Margin Trend</Text>
                                  <Text
                                    variant="bodySm"
                                    fontWeight="semibold"
                                    tone={(sim.durationMetrics?.marginTrend ?? 0) >= 0 ? "success" : "critical"}
                                    as="span"
                                  >
                                    {(sim.durationMetrics?.marginTrend ?? 0) >= 0 ? "+" : ""}
                                    {(sim.durationMetrics?.marginTrend ?? 0).toFixed(1)}%
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="span">Records</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="span">
                                    {sim.durationMetrics?.recordCount ?? 0} saved
                                  </Text>
                                </BlockStack>
                              </InlineGrid>
                              <Text variant="bodyXs" tone="subdued" as="p">
                                {sim.durationAdjustment?.adjustmentReason}
                              </Text>
                            </BlockStack>
                          </Box>

                          {/* Head-to-Head Comparison vs Competitor */}
                          <Box background="bg-surface" padding="300" borderRadius="200" borderColor="border-subdued" borderWidth="025">
                            <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span" fontWeight="semibold">PRICE GAP VS COMPETITOR</Text>
                                {sim.compPrice > 0 ? (
                                  <>
                                    <Text variant="headingSm" as="p" tone={sim.priceDiffVsComp <= 0 ? "success" : "critical"}>
                                      {sim.priceDiffVsComp <= 0
                                        ? `-$${Math.abs(sim.priceDiffVsComp).toFixed(2)} (${Math.abs(sim.compDeltaPercent).toFixed(1)}% Cheaper)`
                                        : `+$${sim.priceDiffVsComp.toFixed(2)} (${sim.compDeltaPercent.toFixed(1)}% Higher)`}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      {sim.priceDiffVsComp <= 0 ? "You undercut competitor" : "Priced above competitor"}
                                    </Text>
                                  </>
                                ) : (
                                  <>
                                    <Text variant="headingSm" as="p" tone="subdued">---</Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">No competitor price set</Text>
                                  </>
                                )}
                              </BlockStack>

                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span" fontWeight="semibold">PROFIT EDGE / UNIT</Text>
                                {sim.compPrice > 0 ? (
                                  <>
                                    <Text variant="headingSm" as="p" tone={sim.profitDiffVsComp >= 0 ? "success" : "caution"}>
                                      {sim.profitDiffVsComp >= 0
                                        ? `+$${sim.profitDiffVsComp.toFixed(2)} More Profit`
                                        : `-$${Math.abs(sim.profitDiffVsComp).toFixed(2)} Less Profit`}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Recommended vs competitor return
                                    </Text>
                                  </>
                                ) : (
                                  <>
                                    <Text variant="headingSm" as="p" tone="subdued">---</Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">No competitor calculation</Text>
                                  </>
                                )}
                              </BlockStack>

                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span" fontWeight="semibold">NET MARGIN SPREAD</Text>
                                {sim.compPrice > 0 ? (
                                  <>
                                    <Text varia nt="headingSm" as="p" tone={sim.marginDiffVsComp >= 0 ? "success" : "subdued"}>
                                      {sim.marginDiffVsComp >= 0
                                        ? `+${sim.marginDiffVsComp.toFixed(1)}% Margin Lead`
                                        : `${sim.marginDiffVsComp.toFixed(1)}% Margin Gap`}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      {sim.recMarginPercent}% vs. {sim.compMarginPercent.toFixed(1)}% competitor
                                    </Text>
                                  </>
                                ) : (
                                  <>
                                    <Text variant="headingSm" as="p" tone="subdued">---</Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">No competitor margin set</Text>
                                  </>
                                )}
                              </BlockStack>
                            </InlineGrid>
                          </Box>

                          {/* Profit Lift Metrics */}
                          <Box background="bg-surface" padding="300" borderRadius="200">
                            <InlineGrid columns={3} gap="200">
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span">UNIT PROFIT LIFT</Text>
                                <Text variant="headingMd" as="p" tone={sim.unitProfitLift > 0 ? "success" : "subdued"}>
                                  {sim.unitProfitLift > 0 ? `+$${sim.unitProfitLift.toFixed(2)}` : "$0.00"}
                                </Text>
                              </BlockStack>
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span">MONTHLY LIFT (30 units)</Text>
                                <Text variant="headingMd" as="p" tone={sim.monthlyProfitLift > 0 ? "success" : "subdued"}>
                                  {sim.monthlyProfitLift > 0 ? `+$${sim.monthlyProfitLift.toFixed(2)}` : "$0.00"}
                                </Text>
                              </BlockStack>
                              <BlockStack gap="050">
                                <Text variant="bodyXs" tone="subdued" as="span">ANNUAL POTENTIAL</Text>
                                <Text variant="headingMd" as="p" tone={sim.annualProfitLift > 0 ? "success" : "subdued"}>
                                  {sim.annualProfitLift > 0 ? `+$${sim.annualProfitLift.toFixed(2)}` : "$0.00"}
                                </Text>
                              </BlockStack>
                            </InlineGrid>
                          </Box>

                          {/* Competitor Positioning Alert */}
                          {sim.compPrice > 0 && (
                            <Box
                              background={sim.marketRisk === "advantage" || sim.marketRisk === "safe" ? "bg-surface-info" : "bg-surface-caution"}
                              padding="300"
                              borderRadius="200"
                            >
                              <Text variant="bodyXs" as="p">
                                {sim.marketRisk === "advantage" && (
                                  <strong>✓ Strong Market Advantage: Recommended price (${sim.recommendedPrice.toFixed(2)}) is ${Math.abs(sim.compDelta).toFixed(2)} ({Math.abs(sim.compDeltaPercent).toFixed(1)}%) CHEAPER than competitor benchmark (${sim.compPrice.toFixed(2)}) while achieving your {sim.targetMargin}% margin!</strong>
                                )}
                                {sim.marketRisk === "safe" && (
                                  <strong>✓ Market Aligned: Recommended price (${sim.recommendedPrice.toFixed(2)}) closely matches competitor benchmark (${sim.compPrice.toFixed(2)}).</strong>
                                )}
                                {sim.marketRisk === "moderate" && (
                                  <span>Slight Premium: Recommended price is {sim.compDeltaPercent.toFixed(1)}% above competitor benchmark. Ensure your product offers superior packaging or faster shipping.</span>
                                )}
                                {sim.marketRisk === "risk" && (
                                  <strong>⚠️ Price Resistance Warning: Recommended price (${sim.recommendedPrice.toFixed(2)}) is {sim.compDeltaPercent.toFixed(1)}% above competitor benchmark (${sim.compPrice.toFixed(2)}). Consider lowering supplier COGS or shipping costs rather than pushing price too far above market.</strong>
                                )}
                              </Text>
                            </Box>
                          )}

                          {/* Primary Action Button */}
                          <InlineStack gap="200">
                            <Button
                              variant="primary"
                              icon={CheckIcon}
                              onClick={() => handleApplyPriceToShopify(selectedProduct, outcomeRecommendedPrice)}
                            >
                              Apply Recommended Price to Shopify (${outcomeRecommendedPrice.toFixed(2)})
                            </Button>
                          </InlineStack>
                        </BlockStack>
                      </Box>
                    </InlineGrid>
                  </BlockStack>
                </Card>
              </Box>

              {/* 5. ALL SAVED PRODUCTS PRICING OPPORTUNITIES MATRIX */}
              <Card padding="0">
                <Box padding="400">
                  <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                    <BlockStack gap="100">
                      <Text variant="headingMd" as="h3">
                        All Saved Products Pricing Opportunities Matrix
                      </Text>
                      <Text variant="bodySm" tone="subdued" as="p">
                        Displays only saved products from the AI Profit Calculator ({catalog.length} saved).
                      </Text>
                    </BlockStack>

                    <Box width={mdUp ? "auto" : "100%"}>
                      <InlineStack gap="300" wrap>
                        <Box minWidth={mdUp ? "220px" : "100%"} maxWidth={mdUp ? "220px" : "100%"}>
                          <TextField
                            label="Search SKU or Title"
                            labelHidden
                            placeholder="Search saved products..."
                            value={searchTerm}
                            onChange={(val) => setSearchTerm(val)}
                            autoComplete="off"
                          />
                        </Box>
                        <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                          <Select
                            label="Status Filter"
                            labelHidden
                            options={[
                              { label: "All Products", value: "all" },
                              { label: "Underpriced Only", value: "underpriced" },
                              { label: "Optimal Margin Only", value: "optimal" },
                              { label: "Competitor Price Risk", value: "risk" },
                            ]}
                            value={statusFilter}
                            onChange={(val) => setStatusFilter(val)}
                          />
                        </Box>
                      </InlineStack>
                    </Box>
                  </InlineStack>
                </Box>

                {catalog.length === 0 ? (
                  <Box padding="600">
                    <BlockStack gap="200" inlineAlign="center">
                      <Text variant="headingSm" tone="subdued" as="h4">
                        No Saved Products Found in AI Profit Calculator
                      </Text>
                      <Text variant="bodySm" tone="subdued" as="p">
                        Smart Pricing Advisor builds price recommendations on products saved from the AI Profit Calculator. Save a product profile in the AI Profit Calculator first.
                      </Text>
                      <Button variant="primary" url="/app">
                        Go to AI Profit Calculator
                      </Button>
                    </BlockStack>
                  </Box>
                ) : filteredCatalog.length === 0 ? (
                  <Box padding="600">
                    <Text tone="subdued" alignment="center" as="p">
                      No saved products match the search filter.
                    </Text>
                  </Box>
                ) : mdUp ? (
                  <IndexTable
                    resourceName={{ singular: "product", plural: "products" }}
                    itemCount={filteredCatalog.length}
                    headings={[
                      { title: "Product / SKU" },
                      { title: "Price" },
                      { title: "Loaded Cost" },
                      { title: "Current Margin" },
                      { title: "Target" },
                      { title: "Rec. Price" },
                      { title: "Competitor" },
                      { title: "Unit Lift" },
                      { title: "Market Position" },
                      { title: "Status" },
                      { title: "Action" },
                    ]}
                    selectable={false}
                  >
                    {rowMarkup}
                  </IndexTable>
                ) : (
                  <Box padding="400" paddingBlockStart="0">
                    <BlockStack gap="300">
                      {mobileCardMarkup}
                    </BlockStack>
                  </Box>
                )}
                <ListPagination
                  page={catalogPage}
                  totalPages={catalogTotalPages}
                  totalItems={catalogTotalItems}
                  onPageChange={setCatalogPage}
                />
              </Card>
            </BlockStack>

            {/* MODAL 1: STORE-WIDE PRICING RULES SETTINGS */}
            <Modal
              open={isSettingsModalOpen}
              onClose={() => setIsSettingsModalOpen(false)}
              title="Store-wide Smart Pricing Strategy Settings"
              primaryAction={{
                content: "Save Pricing Rules",
                icon: SaveIcon,
                onAction: handleSaveStoreDefaults,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setIsSettingsModalOpen(false),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="400">
                    <Text variant="bodySm" tone="subdued" as="p">
                      Configure baseline target margins and psychological pricing rules for your store. These rules automatically drive price recommendations across all saved products.
                    </Text>

                    <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                      <PercentageField
                        label="Default Target Net Margin (%)"
                        min={0}
                        max={100}
                        value={settingsForm.defaultTargetMarginPercent}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultTargetMarginPercent: val })}
                        helpText="Standard goal margin across catalog (e.g. 25%)"
                        autoComplete="off"
                      />
                      <PercentageField
                        label="Minimum Acceptable Margin Floor (%)"
                        max={100}
                        value={settingsForm.minimumMarginFloorPercent}
                        onChange={(val) => setSettingsForm({ ...settingsForm, minimumMarginFloorPercent: val })}
                        helpText="Margin below which a product is flagged critical"
                        autoComplete="off"
                      />
                      <Select
                        label="Default Price Rounding Strategy"
                        options={[
                          { label: "Psychological Charm Ending ($X.99)", value: "99" },
                          { label: "High-Value Ending ($X.95)", value: "95" },
                          { label: "Nearest Whole Dollar ($X.00)", value: "round" },
                          { label: "Exact Calculated Price", value: "exact" },
                        ]}
                        value={settingsForm.roundingStrategy}
                        onChange={(val) => setSettingsForm({ ...settingsForm, roundingStrategy: val })}
                        helpText="How recommended prices are formatted"
                      />
                      <PercentageField
                        label="Max Competitor Premium (%)"
                        min={0}
                        max={100}
                        value={settingsForm.maxCompetitorPremiumPercent}
                        onChange={(val) => setSettingsForm({ ...settingsForm, maxCompetitorPremiumPercent: val })}
                        helpText="Acceptable price tolerance above competitor benchmark"
                        autoComplete="off"
                      />
                    </InlineGrid>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 2: COLLECTION & PRODUCT CHOOSER (SAVED PRODUCTS) */}
            <Modal
              open={isModalOpen}
              onClose={() => setIsModalOpen(false)}
              title={
                modalStep === "collections"
                  ? "Step 1: Choose Collection"
                  : `Step 2: Choose Product (${chosenCollection?.title || "All"})`
              }
              primaryAction={{
                content: "Close",
                onAction: () => setIsModalOpen(false),
              }}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {modalStep === "collections" ? (
                    <BlockStack gap="400">
                      <TextField
                        label="Search Collections"
                        value={collectionSearchQuery}
                        onChange={(val) => setCollectionSearchQuery(val)}
                        placeholder="Search collection name..."
                        autoComplete="off"
                        prefix={<Icon source={SearchIcon} />}
                      />
                      <Scrollable shadow>
                        <BlockStack gap="200">
                          <Box
                            padding="300"
                            borderRadius="200"
                            background="bg-surface-secondary"
                            borderWidth="025"
                            borderColor="border-secondary"
                          >
                            <Button
                              variant="plain"
                              onClick={() => {
                                setChosenCollection({ id: "all", title: "All Saved Products" });
                                setModalStep("products");
                              }}
                              textAlign="left"
                              fullWidth
                            >
                              <InlineStack align="space-between" blockAlign="center">
                                <Text variant="bodyMd" fontWeight="bold" as="span">
                                  All Saved Products
                                </Text>
                                <Badge tone="info">{catalog.length} saved</Badge>
                              </InlineStack>
                            </Button>
                          </Box>

                          {modalCollectionsPagination.paginatedItems.map((col) => {
                            const countInSaved = catalog.filter(
                              (p) => p.collectionIds && p.collectionIds.includes(col.id)
                            ).length;

                            return (
                              <Box
                                key={col.id}
                                padding="300"
                                borderRadius="200"
                                background="bg-surface"
                                borderWidth="025"
                                borderColor="border-secondary"
                              >
                                <Button
                                  variant="plain"
                                  onClick={() => {
                                    setChosenCollection(col);
                                    setModalStep("products");
                                  }}
                                  textAlign="left"
                                  fullWidth
                                >
                                  <InlineStack align="space-between" blockAlign="center">
                                    <Text variant="bodyMd" as="span">
                                      {col.title}
                                    </Text>
                                    <Badge tone="subdued">{countInSaved} saved</Badge>
                                  </InlineStack>
                                </Button>
                              </Box>
                            );
                          })}
                          <ListPagination
                            page={modalCollectionsPagination.page}
                            totalPages={modalCollectionsPagination.totalPages}
                            totalItems={modalCollectionsPagination.totalItems}
                            onPageChange={modalCollectionsPagination.setPage}
                          />
                        </BlockStack>
                      </Scrollable>
                    </BlockStack>
                  ) : (
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center">
                        <Button variant="plain" onClick={() => setModalStep("collections")}>
                          ← Back to Collections
                        </Button>
                        <Badge tone="info">{chosenCollection?.title}</Badge>
                      </InlineStack>

                      <TextField
                        label="Search Products"
                        value={productSearchQuery}
                        onChange={(val) => setProductSearchQuery(val)}
                        placeholder="Search by product title or SKU..."
                        autoComplete="off"
                        prefix={<Icon source={SearchIcon} />}
                      />

                      <Scrollable shadow>
                        {filteredModalProducts.length === 0 ? (
                          <Box padding="400">
                            <Text tone="subdued" alignment="center" as="p">
                              No saved products found in this collection.
                            </Text>
                          </Box>
                        ) : (
                          <BlockStack gap="200">
                            {modalProductsPagination.paginatedItems.map((prod) => (
                              <Box
                                key={prod.productId}
                                padding="250"
                                borderRadius="200"
                                background={
                                  selectedProduct.productId === prod.productId
                                    ? "bg-surface-selected"
                                    : "bg-surface"
                                }
                                borderWidth="025"
                                borderColor="border-secondary"
                              >
                                <Button
                                  variant="plain"
                                  onClick={() => {
                                    handleSelectProduct(prod);
                                    setIsModalOpen(false);
                                  }}
                                  textAlign="left"
                                  fullWidth
                                >
                                  <InlineStack align="space-between" blockAlign="center">
                                    <InlineStack gap="300" blockAlign="center">
                                      <Thumbnail size="small" source={prod.imageUrl || ProductIcon} alt={prod.title} />
                                      <BlockStack gap="050">
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Text variant="bodyMd" fontWeight="bold" as="span">
                                            {prod.title}
                                          </Text>
                                          {prod.variantTitle && (
                                            <Badge tone="attention" size="small">
                                              {prod.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          SKU: {prod.sku} | Price: ${prod.salePrice.toFixed(2)} | Margin: {prod.currentMarginPercent}%
                                        </Text>
                                      </BlockStack>
                                    </InlineStack>
                                    <Badge tone={prod.currentMarginPercent < prod.targetMarginPercent ? "critical" : "success"}>
                                      {prod.currentMarginPercent < prod.targetMarginPercent ? "UNDERPRICED" : "OPTIMAL"}
                                    </Badge>
                                  </InlineStack>
                                </Button>
                              </Box>
                            ))}
                            <ListPagination
                              page={modalProductsPagination.page}
                              totalPages={modalProductsPagination.totalPages}
                              totalItems={modalProductsPagination.totalItems}
                              onPageChange={modalProductsPagination.setPage}
                            />
                          </BlockStack>
                        )}
                      </Scrollable>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 3: PRODUCT DAYWISE / WEEKWISE / MONTHWISE ORDER HISTORY */}
            <Modal
              open={Boolean(rtDetailProduct)}
              onClose={() => setRtDetailProduct(null)}
              title={
                rtDetailProduct
                  ? `Storefront Sales History: ${rtDetailProduct.title}`
                  : "Storefront Sales History"
              }
              primaryAction={{
                content: "Close",
                onAction: () => setRtDetailProduct(null),
              }}
            >
              <Modal.Section>
                {isLoadingRtHistory ? (
                  <Box padding="400">
                    <Text as="p" tone="subdued" alignment="center">
                      Loading daywise, weekwise, and monthwise sales history...
                    </Text>
                  </Box>
                ) : rtHistoryData ? (
                  <BlockStack gap="400">
                    <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
                      <Box padding="250" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="050">
                          <Text as="p" variant="bodyXs" tone="subdued">Total Units Sold</Text>
                          <Text as="p" variant="headingMd">{rtHistoryData.summary?.unitsSold || 0}</Text>
                        </BlockStack>
                      </Box>
                      <Box padding="250" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="050">
                          <Text as="p" variant="bodyXs" tone="subdued">Net Sales &amp; Revenue</Text>
                          <Text as="p" variant="headingMd">{fmtMoney(rtHistoryData.summary?.netSales)}</Text>
                        </BlockStack>
                      </Box>
                      <Box padding="250" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="050">
                          <Text as="p" variant="bodyXs" tone="subdued">Total Cost</Text>
                          <Text as="p" variant="headingMd">{fmtMoney(rtHistoryData.summary?.totalCost)}</Text>
                        </BlockStack>
                      </Box>
                      <Box padding="250" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="050">
                          <Text as="p" variant="bodyXs" tone="subdued">Net Profit</Text>
                          <Text as="p" variant="headingMd" tone={(rtHistoryData.summary?.netProfit || 0) >= 0 ? "success" : "critical"}>
                            {fmtMoney(rtHistoryData.summary?.netProfit)} ({rtHistoryData.summary?.marginPercent || 0}%)
                          </Text>
                        </BlockStack>
                      </Box>
                    </InlineGrid>

                    <ButtonGroup variant="segmented">
                      <Button
                        pressed={rtHistoryGranularity === "daily"}
                        onClick={() => setRtHistoryGranularity("daily")}
                      >
                        Daywise
                      </Button>
                      <Button
                        pressed={rtHistoryGranularity === "weekly"}
                        onClick={() => setRtHistoryGranularity("weekly")}
                      >
                        Weekwise
                      </Button>
                      <Button
                        pressed={rtHistoryGranularity === "monthly"}
                        onClick={() => setRtHistoryGranularity("monthly")}
                      >
                        Monthwise
                      </Button>
                    </ButtonGroup>

                    {(() => {
                      const rows =
                        rtHistoryGranularity === "weekly"
                          ? rtHistoryData.weekly || []
                          : rtHistoryGranularity === "monthly"
                            ? rtHistoryData.monthly || []
                            : rtHistoryData.daily || [];
                      if (rows.length === 0) {
                        return (
                          <Text as="p" tone="subdued" alignment="center">
                            No order history rows available for this granularity.
                          </Text>
                        );
                      }
                      return !mdUp ? (
                        <BlockStack gap="250">
                          {rows.map((r, idx) => (
                            <Box
                              key={`rt-hist-mobile-${r.key}-${idx}`}
                              borderWidth="025"
                              borderColor="border"
                              borderRadius="300"
                              padding="300"
                              background="bg-surface"
                            >
                              <BlockStack gap="250">
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text as="span" variant="bodyMd" fontWeight="semibold">
                                    {r.label}
                                  </Text>
                                  <Badge tone={r.marginPercent >= 25 ? "success" : r.marginPercent >= 10 ? "info" : r.marginPercent >= 0 ? "warning" : "critical"}>
                                    {`${r.marginPercent}%`}
                                  </Badge>
                                </InlineStack>
                                <InlineGrid columns={2} gap="200">
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Orders</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{r.orders}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Units Sold</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{r.unitsSold}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Sales &amp; Revenue</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(r.netSales)}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Cost</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(r.totalCost)}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone={r.netProfit >= 0 ? "success" : "critical"}>
                                      {fmtMoney(r.netProfit)}
                                    </Text>
                                  </BlockStack>
                                </InlineGrid>
                              </BlockStack>
                            </Box>
                          ))}
                        </BlockStack>
                      ) : (
                        <IndexTable
                          resourceName={{ singular: "period", plural: "periods" }}
                          itemCount={rows.length}
                          selectable={false}
                          headings={[
                            { title: "Period" },
                            { title: "Orders" },
                            { title: "Units Sold" },
                            { title: "Sales & Revenue" },
                            { title: "Cost" },
                            { title: "Net Profit" },
                            { title: "Margin" },
                          ]}
                        >
                          {rows.map((r, idx) => (
                            <IndexTable.Row id={`rt-hist-${r.key}-${idx}`} key={`rt-hist-${r.key}-${idx}`} position={idx}>
                              <IndexTable.Cell>{r.label}</IndexTable.Cell>
                              <IndexTable.Cell>{r.orders}</IndexTable.Cell>
                              <IndexTable.Cell>{r.unitsSold}</IndexTable.Cell>
                              <IndexTable.Cell>{fmtMoney(r.netSales)}</IndexTable.Cell>
                              <IndexTable.Cell>{fmtMoney(r.totalCost)}</IndexTable.Cell>
                              <IndexTable.Cell>
                                <Text as="span" fontWeight="semibold" tone={r.netProfit >= 0 ? "success" : "critical"}>
                                  {fmtMoney(r.netProfit)}
                                </Text>
                              </IndexTable.Cell>
                              <IndexTable.Cell>{r.marginPercent}%</IndexTable.Cell>
                            </IndexTable.Row>
                          ))}
                        </IndexTable>
                      );
                    })()}
                  </BlockStack>
                ) : (
                  <Text as="p" tone="subdued" alignment="center">
                    Unable to load product order history.
                  </Text>
                )}
              </Modal.Section>
            </Modal>
          </>
        )}
      </Box>
    </Page>
  );
}
