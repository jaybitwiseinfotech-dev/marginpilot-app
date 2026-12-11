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
  SettingsIcon,
  InfoIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

const TIMING_RANGE_STORAGE_KEY = "mp_hidden_cost_timing_range_v1";
const TIMING_STORAGE_KEY = "mp_profit_calc_timing_v1";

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
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  let shopifyCollections = [];
  let shopifyProducts = [];

  try {
    const response = await admin.graphql(
      `#graphql
      query getStoreCatalogForPricing {
        collections(first: 50) {
          nodes {
            id
            title
            handle
            productsCount {
              count
            }
          }
        }
        products(first: 100) {
          nodes {
            id
            title
            handle
            featuredImage {
              url
            }
            collections(first: 10) {
              nodes {
                id
                title
              }
            }
            variants(first: 100) {
              nodes {
                id
                title
                price
                sku
                image {
                  url
                }
                inventoryItem {
                  unitCost {
                    amount
                  }
                }
              }
            }
          }
        }
      }`
    );
    const json = await response.json();
    shopifyCollections = json.data?.collections?.nodes || [];
    shopifyProducts = json.data?.products?.nodes || [];
  } catch (err) {
    console.error("[GraphQL] Failed to query catalog:", err.message);
  }

  // Fetch stored cost profiles from MongoDB backend (ONLY products saved in AI Profit Calculator)
  let mongoProfiles = [];
  try {
    const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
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
    const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/summary?shop=${encodeURIComponent(shop)}`);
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
    const hcRes = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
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

  // Format ONLY products that were saved in the AI Profit Calculator
  const catalog = savedProductsInitial.map((sp) => {
    const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
    const matchedVariant =
      matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
      matchedShopify?.variants?.nodes?.[0];
    const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
    const imageUrl = sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "";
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
    const cogs = sp.cogs !== undefined && sp.cogs !== null ? Number(sp.cogs) : 0;

    // Resolve all competitors saved in AI Profit Calculator / Hidden Cost Detector
    const rawCompetitors =
      Array.isArray(sp.competitors) && sp.competitors.length > 0
        ? sp.competitors
        : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
          ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
          : [];

    const resolvedCompetitors = rawCompetitors
      .map((comp, idx) => {
        const compId = comp.competitorId || `comp-${idx + 1}`;
        const compPrice = Number(comp.salePrice || 0);
        if (compPrice <= 0 && !comp.storeName && !comp.title) return null;

        const compOverride =
          hiddenCostSummary?.settings?.skuOverrides?.find(
            (o) => o.productId === `comp-${sp.productId}-${compId}`
          ) ||
          hiddenCostSummary?.settings?.skuOverrides?.find(
            (o) => o.productId === `comp-${sp.productId}` || o.productId === sp.productId
          );

        const pkgCost = Number(compOverride?.packagingCost ?? comp.packagingCost ?? hiddenCostSummary?.settings?.defaultPackagingCost ?? 1.80);
        const laborCost = Number(compOverride?.handlingLabor ?? comp.handlingLabor ?? hiddenCostSummary?.settings?.defaultHandlingLabor ?? 1.20);
        const carrierDef = Number(compOverride?.carrierDeficit ?? comp.carrierDeficit ?? 0);

        const gwRate = Number(comp.paymentGatewayRate ?? hiddenCostSummary?.settings?.defaultGatewayRate ?? 0.029);
        const gwFixed = Number(comp.paymentGatewayFixed ?? hiddenCostSummary?.settings?.defaultGatewayFixed ?? 0.30);
        const gwFee =
          comp.gatewayFee !== undefined && !isNaN(Number(comp.gatewayFee))
            ? Number(comp.gatewayFee)
            : Number((compPrice > 0 ? compPrice * gwRate + gwFixed : 0).toFixed(2));
        const retLoss =
          comp.returnLoss !== undefined && !isNaN(Number(comp.returnLoss))
            ? Number(comp.returnLoss)
            : Number((Number(comp.returnRate ?? 0.05) * Number(comp.returnCostPerUnit ?? 15)).toFixed(2));

        const baseDeductions = Number(
          (
            Number(comp.cogs ?? cogs) +
            Number(comp.shippingCost ?? 0) +
            gwFee +
            Number(comp.adSpendPerUnit ?? 0) +
            Number(comp.discountPerUnit ?? 0) +
            retLoss +
            pkgCost +
            laborCost +
            carrierDef
          ).toFixed(2)
        );
        const compDeductions =
          comp.totalDeductions !== undefined && Number(comp.totalDeductions) > 0 && !compOverride
            ? Number(comp.totalDeductions)
            : baseDeductions;
        const compProfit =
          comp.netProfit !== undefined && !compOverride
            ? Number(parseFloat(comp.netProfit).toFixed(2))
            : Number((compPrice - compDeductions).toFixed(2));
        const compMargin =
          comp.netMarginPercent !== undefined && !compOverride
            ? Number(parseFloat(comp.netMarginPercent).toFixed(1))
            : Number((compPrice > 0 ? ((compPrice - compDeductions) / compPrice) * 100 : 0).toFixed(1));

        return {
          competitorId: compId,
          storeName: comp.storeName || `Competitor ${idx + 1}`,
          title: comp.title || sp.title,
          salePrice: compPrice,
          totalDeductions: compDeductions,
          netProfit: compProfit,
          netMarginPercent: compMargin,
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

    const eco = calculateMerchantEconomics(sp, {
      hiddenCostSummary,
      liveSalePrice: salePrice,
    });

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

  return {
    shop,
    collections: shopifyCollections,
    shopifyProducts,
    catalog,
    backendSummary,
    hiddenCostTimingRange,
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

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
      const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/settings`, {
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
      const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/sku-override`, {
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
      await fetch(`${BACKEND_URL}/api/pricing-advisor/apply-price`, {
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
  const { collections, catalog, backendSummary, hiddenCostTimingRange = "30d" } = useLoaderData();
  const fetcher = useFetcher();
  const shopify = useAppBridge();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Pricing recommendations synced & refreshed",
    refreshToast: "Smart Pricing Advisor refreshed",
  });
  const [searchParams] = useSearchParams();
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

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

    // Current Economics (synced with AI Profit Calculator + Hidden Cost Detector)
    const currentGwFee = currentP > 0 ? (currentP * gwRate) + gwFixed : 0;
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
    const rawRecommended = (nonPriceLoadedCosts + gwFixed) / denom;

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
    const recGwFee = (finalRecommended * gwRate) + gwFixed;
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
  } = usePagination(filteredCatalog);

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
              <div role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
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
              </div>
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
                      <div role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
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
                      </div>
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
      primaryAction={{
        content: "Pricing Rules",
        icon: SettingsIcon,
        onAction: () => setIsSettingsModalOpen(true),
      }}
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
                    <Text variant="headingXs" as="h6" tone="subdued">
                      ANNUAL PROFIT LIFT POTENTIAL
                    </Text>
                    <Text variant="heading2xl" as="p" tone="success">
                      +${summaryMetrics.totalAnnualLift.toFixed(2)}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      Additional profit by aligning underpriced SKUs to target margins
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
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
                    <Text variant="bodyXs" as="p" tone="subdued">
                      Store-wide net margin improvement
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
                      UNDERPRICED SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {summaryMetrics.underpriced}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      Products currently generating below target margin
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
                      MARKET COMPETITIVE SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="highlight">
                      {summaryMetrics.competitiveAdvantage}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      Recommended prices equal to or below competitor benchmark
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* 3. WORKED EXAMPLE CARD: SOLVING THE $50 -> $3 MARGIN EROSION */}
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <Text variant="headingSm" as="h4">
                      The Pricing Solution: How Smart Pricing Fixes the $3 Profit Problem
                    </Text>
                    <Badge tone="magic">Spec Worked Example ($50 Price $\rightarrow$ $47 Loaded Cost)</Badge>
                  </InlineStack>

                  <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                    <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                      <BlockStack gap="100">
                        <Text variant="headingXs" tone="subdued" as="h6">
                          1. CURRENT PROBLEM (UNDERPRICED)
                        </Text>
                        <Text variant="bodySm" as="p">Selling Price: <strong>$50.00</strong></Text>
                        <Text variant="bodySm" as="p">Total Loaded Cost (COGS + Hidden): <strong>$47.00</strong></Text>
                        <Divider />
                        <InlineStack align="space-between">
                          <Text variant="headingSm" as="span">Actual Net Profit:</Text>
                          <Text variant="headingSm" tone="critical" as="span">$3.00 (6% Margin)</Text>
                        </InlineStack>
                        <Text variant="bodyXs" tone="subdued" as="p">
                          Merchant loses money on ad variance or return spikes.
                        </Text>
                      </BlockStack>

                      <BlockStack gap="100">
                        <Text variant="headingXs" tone="subdued" as="h6">
                          2. SMART PRICING ADVICE (25% TARGET)
                        </Text>
                        <Text variant="bodySm" as="p">Target Desired Net Margin: <strong>25.0%</strong></Text>
                        <Text variant="bodySm" as="p">Required Selling Price: <strong>$59.99</strong></Text>
                        <Text variant="bodySm" as="p">Competitor Benchmark Price: <strong>$62.00</strong></Text>
                        <Divider />
                        <InlineStack align="space-between">
                          <Text variant="headingSm" as="span">New Net Profit:</Text>
                          <Text variant="headingSm" tone="success" as="span">$12.95 (21.6% Net)</Text>
                        </InlineStack>
                      </BlockStack>

                      <BlockStack gap="100">
                        <Text variant="headingXs" tone="subdued" as="h6">
                          3. PROFIT LIFT &amp; MARKET SAFETY
                        </Text>
                        <Text variant="bodySm" as="p">Unit Profit Lift: <strong>+$9.95 per order</strong></Text>
                        <Text variant="bodySm" as="p">Monthly Lift (30 sales): <strong>+$298.50/mo</strong></Text>
                        <Divider />
                        <Box background="bg-surface-success" padding="200" borderRadius="100">
                          <Text variant="bodyXs" tone="success" as="p" fontWeight="semibold">
                            ✓ Competitive Advantage: $59.99 is still $2.01 cheaper than competitor ($62.00) while capturing +331% more profit!
                          </Text>
                        </Box>
                      </BlockStack>
                    </InlineGrid>
                  </Box>
                </BlockStack>
              </Card>

              {/* 4. INTERACTIVE SMART PRICING SIMULATOR & INSPECTOR */}
              <div id="smart-pricing-simulator-section">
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
                            onChange={(val) => setCompetitorPriceInput(val)}
                            helpText="Rival store selling price"
                            autoComplete="off"
                          />
                          <DollarField
                            label="Competitor Est. Deductions ($)"
                            value={competitorCostInput}
                            onChange={(val) => setCompetitorCostInput(val)}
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
                                  AI RECOMMENDED PRICE
                                </Text>
                                <InlineStack gap="100" blockAlign="center" wrap={false}>
                                  <Text variant="headingXl" as="p" fontWeight="bold" tone="success">
                                    ${sim.recommendedPrice.toFixed(2)}
                                  </Text>
                                  <Tooltip content="Best selling price based on your costs and target margin.">
                                    <Box as="span">
                                      <Icon source={InfoIcon} tone="subdued" />
                                    </Box>
                                  </Tooltip>
                                </InlineStack>
                                <Text variant="bodySm" tone="success" fontWeight="bold" as="p">
                                  Profit: ${sim.recNetProfit.toFixed(2)}
                                </Text>
                                <Text variant="bodyXs" tone="success" as="p">
                                  ({sim.recMarginPercent}% Margin / AI Target: {sim.targetMargin}%)
                                </Text>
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
                                    <Text variant="headingSm" as="p" tone={sim.marginDiffVsComp >= 0 ? "success" : "subdued"}>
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
                              onClick={() => handleApplyPriceToShopify(selectedProduct, sim.recommendedPrice)}
                            >
                              Apply Recommended Price to Shopify (${sim.recommendedPrice.toFixed(2)})
                            </Button>
                          </InlineStack>
                        </BlockStack>
                      </Box>
                    </InlineGrid>
                  </BlockStack>
                </Card>
              </div>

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
          </>
        )}
      </Box>
    </Page>
  );
}
