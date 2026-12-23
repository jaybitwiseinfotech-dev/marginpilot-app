import { useState, useMemo, useEffect, useCallback } from "react";
import { useLoaderData, useFetcher, useNavigate } from "react-router";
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
  Tabs,
  ProgressBar,
  Scrollable,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  SaveIcon,
  RefreshIcon,
  ArrowRightIcon,
  ProductIcon,
  SettingsIcon,
  StoreIcon,
  DeleteIcon,
  EditIcon,
  ViewIcon,
  FolderIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit, applyUnitCap } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import {
  fetchAllShopifyProducts,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageRateField from "../components/PercentageRateField";
import DollarField from "../components/DollarField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";
import {
  TimingSessionCards,
  TimingSnapshotCards,
} from "../components/TimingOverviewMobileCards";

const TIMING_DURATION_OPTIONS = [
  { label: "Today (24h)", value: "24h", ms: 24 * 60 * 60 * 1000 },
  { label: "Last 7 Days", value: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
  { label: "Last 30 Days", value: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
  { label: "Last 90 Days", value: "90d", ms: 90 * 24 * 60 * 60 * 1000 },
  { label: "All Time", value: "all", ms: 0 },
];

function formatSavedDateTime(iso) {
  if (!iso) return "Not saved yet";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not saved yet";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return `${days}d ${remHrs}h`;
}

const TIMING_STORAGE_KEY = "mp_profit_calc_timing_v1";
const TIMING_RANGE_STORAGE_KEY = "mp_hidden_cost_timing_range_v1";

function readLocalTimingRange() {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TIMING_RANGE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalTimingRange(patch) {
  if (typeof window === "undefined") return;
  try {
    const cur = readLocalTimingRange();
    window.localStorage.setItem(TIMING_RANGE_STORAGE_KEY, JSON.stringify({ ...cur, ...patch }));
  } catch {
    // ignore storage quota errors
  }
}

function readLocalTimingMap() {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TIMING_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalTimingEntry(key, patch) {
  if (typeof window === "undefined" || !key) return;
  try {
    const map = readLocalTimingMap();
    map[key] = { ...(map[key] || {}), ...patch };
    window.localStorage.setItem(TIMING_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function getCompEntryKey(item) {
  if (!item) return "";
  if (item.entryKey) return item.entryKey;
  return `${item.productId || ""}::${item.variantId || ""}::${item.competitorId || ""}`;
}

function mergeCatalogWithTiming(incomingList, prevList = []) {
  const localMap = readLocalTimingMap();
  const prevMap = new Map();
  for (const p of prevList || []) {
    const k = getCompEntryKey(p);
    if (k && k !== "::::") prevMap.set(k, p);
  }

  return (incomingList || []).map((item) => {
    const k = getCompEntryKey(item);
    const prev = prevMap.get(k);
    const local =
      localMap[k] ||
      localMap[`${item?.productId || ""}::${item?.variantId || ""}`] ||
      localMap[`${item?.productId || ""}::`];

    const pickLonger = (a, b, c) => {
      const lists = [Array.isArray(a) ? a : [], Array.isArray(b) ? b : [], Array.isArray(c) ? c : []];
      return lists.sort((x, y) => y.length - x.length)[0];
    };

    return {
      ...item,
      merchantLastSavedAt: item.merchantLastSavedAt || prev?.merchantLastSavedAt || local?.merchantLastSavedAt || "",
      competitorLastSavedAt: item.competitorLastSavedAt || prev?.competitorLastSavedAt || local?.competitorLastSavedAt || "",
      merchantSavedHistory: pickLonger(item.merchantSavedHistory, prev?.merchantSavedHistory, local?.merchantSavedHistory),
      competitorSavedHistory: pickLonger(item.competitorSavedHistory, prev?.competitorSavedHistory, local?.competitorSavedHistory),
      merchantTimingSessions: pickLonger(item.merchantTimingSessions, prev?.merchantTimingSessions, local?.merchantTimingSessions),
      competitorTimingSessions: pickLonger(item.competitorTimingSessions, prev?.competitorTimingSessions, local?.competitorTimingSessions),
    };
  });
}

export const shouldRevalidate = ({ formData, defaultShouldRevalidate }) => {
  const intent = formData?.get("intent");
  if (intent === "over-timing" || intent === "save-timing-range") {
    return false;
  }
  return defaultShouldRevalidate;
};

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
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.error("[GraphQL] Failed to query catalog:", err.message);
  }

  // Fetch stored cost profiles from MongoDB backend (products saved in AI Profit Calculator)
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

  // Fetch summary and stored settings from backend
  let backendSummary = null;
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      backendSummary = data.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Hidden costs API call error:", err.message);
  }

  // =========================================================================
  // SECTION 1: MERCHANT OWN STORE PRODUCTS (Merchant Own Store Calculation)
  // =========================================================================
  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
  const merchantSaved = savedProductsInitial.filter((p) => !p.isCompetitorOnly);

  const merchantCatalog = merchantSaved.map((sp) => {
    const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
      findShopifyMatch(shopifyLookup, {
        productId: sp.productId,
        variantId: sp.variantId,
        sku: sp.sku,
        title: sp.title,
      });
    const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
    const imageUrl = sp.imageUrl || shopifyImg || "";
    const rawVariantTitle = matchedVariant?.title || "";
    const variantTitle =
      sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

    const savedSalePrice = Number(sp.salePrice);
    const liveVariantPrice = parseFloat(matchedVariant?.price);
    const enrichedSp = {
      ...sp,
      variantId: sp.variantId || matchedVariant?.id || "",
    };
    const eco = calculateMerchantEconomics(enrichedSp, {
      hiddenCostSummary: backendSummary,
      liveSalePrice:
        Number.isFinite(savedSalePrice) && savedSalePrice > 0
          ? savedSalePrice
          : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
            ? liveVariantPrice
            : null,
    });

    const salePrice = eco.salePrice;
    const cogs = eco.cogs;
    const rawStockOnHand = matchedVariant?.inventoryQuantity ?? sp.inventoryQuantity;
    const parsedStockOnHand = Number(rawStockOnHand);
    const stockOnHand =
      rawStockOnHand !== undefined &&
        rawStockOnHand !== null &&
        rawStockOnHand !== "" &&
        Number.isFinite(parsedStockOnHand)
        ? parsedStockOnHand
        : null;

    const paymentGatewayRate = eco.gatewayRate;
    const paymentGatewayFixed = eco.gatewayFixed;
    const gatewayFee = eco.gatewayFee;
    const adSpend = eco.adSpendPerUnit;
    const discount = eco.discountPerUnit;
    const returnRate = eco.returnRate;
    const returnCostPerUnit = eco.returnCost;
    const returnLoss = eco.returnLoss;

    const packagingCost = eco.packagingCost;
    const handlingLabor = eco.handlingLabor;
    const carrierDeficit = eco.carrierDeficit;

    const totalHiddenCost = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
    const trueNetProfit = eco.netProfit;
    const trueMarginPercent = eco.netMarginPercent;
    const apparentProfit = Number((trueNetProfit + totalHiddenCost).toFixed(2));
    const apparentMarginPercent = salePrice > 0 ? Number(((apparentProfit / salePrice) * 100).toFixed(1)) : 0;
    const hiddenRatio = salePrice > 0 ? Number(((totalHiddenCost / salePrice) * 100).toFixed(1)) : 0;
    const profitErosionPercent = apparentProfit > 0 ? Number(((totalHiddenCost / apparentProfit) * 100).toFixed(1)) : 100;

    let riskLevel = "low";
    if (trueNetProfit <= 0 || hiddenRatio > 25) {
      riskLevel = "critical";
    } else if (hiddenRatio >= 15 || trueMarginPercent < 15) {
      riskLevel = "moderate";
    }

    return {
      productId: sp.productId,
      variantId: sp.variantId || matchedVariant?.id || "",
      variantTitle,
      title: sp.title,
      sku: sp.sku || matchedVariant?.sku || "N/A",
      imageUrl,
      collectionIds,
      salePrice,
      cogs,
      stockOnHand,
      apparentProfit,
      apparentMarginPercent,
      shippingCost: sp.shippingCost || 0,
      packagingCost,
      handlingLabor,
      carrierDeficit,
      gatewayFee,
      paymentGatewayRate,
      paymentGatewayFixed,
      adSpendPerUnit: adSpend,
      discountPerUnit: discount,
      returnRate,
      returnCostPerUnit,
      amortizedReturnLoss: returnLoss,
      leakageGatewayFee: eco.leakageGatewayFee,
      leakageReturnLoss: eco.leakageReturnLoss,
      leakageDiscountAmount: eco.leakageDiscountAmount,
      leakageDeductionTotal: eco.leakageDeductionTotal,
      totalHiddenCost,
      trueNetProfit,
      trueMarginPercent,
      hiddenRatio,
      profitErosionPercent,
      riskLevel,
      merchantLastSavedAt: sp.merchantLastSavedAt || sp.updatedAt || sp.createdAt || "",
      merchantSavedHistory: Array.isArray(sp.merchantSavedHistory) ? sp.merchantSavedHistory : [],
      merchantTimingSessions: Array.isArray(sp.merchantTimingSessions) ? sp.merchantTimingSessions : [],
    };
  });

  // =========================================================================
  // SECTION 2: COMPETITOR STORE PRODUCTS (Competitor Store Calculation)
  // =========================================================================
  const competitorSaved = savedProductsInitial.filter(
    (p) =>
      p.hasCompetitorProfile ||
      (Array.isArray(p.competitors) && p.competitors.length > 0) ||
      (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
  );

  const competitorCatalog = competitorSaved.flatMap((sp) => {
    const compsList =
      Array.isArray(sp.competitors) && sp.competitors.length > 0
        ? sp.competitors
        : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
          ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
          : [];

    return compsList.map((comp, idx) => {
      const compEco = calculateCompetitorEconomics(comp, sp, {
        hiddenCostSummary: backendSummary,
        compIdx: idx,
      });
      const compId = compEco.competitorId;
      const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
      const matchedVariant =
        matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
        matchedShopify?.variants?.nodes?.[0];
      const rawVar = comp.variantTitle || sp.variantTitle || matchedVariant?.title || "";
      const variantTitle = rawVar && rawVar !== "Default Title" ? rawVar : "";
      const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
      const imageUrl = comp.imageUrl || sp.imageUrl || matchedShopify?.featuredImage?.url || "";

      const salePrice = compEco.salePrice;
      const cogs = compEco.cogs;
      const baseShipping = compEco.shippingCost;
      const paymentGatewayRate = compEco.gatewayRate;
      const paymentGatewayFixed = compEco.gatewayFixed;
      const gatewayFee = compEco.gatewayFee;
      const adSpend = compEco.adSpendPerUnit;
      const discount = compEco.discountPerUnit;
      const returnRate = compEco.returnRate;
      const returnCostPerUnit = compEco.returnCost;
      const returnLoss = compEco.returnLoss;

      const packagingCost = compEco.packagingCost;
      const handlingLabor = compEco.handlingLabor;
      const carrierDeficit = compEco.carrierDeficit;

      const totalHiddenCost = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
      const trueNetProfit = compEco.netProfit;
      const trueMarginPercent = compEco.netMarginPercent;
      const apparentProfit = Number((trueNetProfit + totalHiddenCost).toFixed(2));
      const apparentMarginPercent = salePrice > 0 ? Number(((apparentProfit / salePrice) * 100).toFixed(1)) : 0;
      const hiddenRatio = salePrice > 0 ? Number(((totalHiddenCost / salePrice) * 100).toFixed(1)) : 0;
      const profitErosionPercent = apparentProfit > 0 ? Number(((totalHiddenCost / apparentProfit) * 100).toFixed(1)) : 100;

      let riskLevel = "low";
      if (trueNetProfit <= 0 || hiddenRatio > 25) {
        riskLevel = "critical";
      } else if (hiddenRatio >= 15 || trueMarginPercent < 15) {
        riskLevel = "moderate";
      }

      return {
        productId: sp.productId,
        variantId: sp.variantId || "",
        variantTitle,
        competitorId: compId,
        entryKey: `${sp.productId}::${sp.variantId || ""}::${compId}`,
        competitorStore: comp.storeName || "Competitor Store",
        title: comp.title || `${sp.title} (Competitor)`,
        merchantTitle: sp.title,
        merchantSku: sp.sku || "N/A",
        merchantSalePrice: Number(sp.salePrice || 0),
        sku: sp.sku ? `${sp.sku}-COMP` : "COMP-SKU",
        imageUrl,
        collectionIds,
        salePrice,
        cogs,
        apparentProfit,
        apparentMarginPercent,
        shippingCost: baseShipping,
        packagingCost,
        handlingLabor,
        carrierDeficit,
        gatewayFee,
        paymentGatewayRate,
        paymentGatewayFixed,
        adSpendPerUnit: adSpend,
        discountPerUnit: discount,
        returnRate,
        returnCostPerUnit,
        amortizedReturnLoss: returnLoss,
        totalHiddenCost,
        trueNetProfit,
        trueMarginPercent,
        hiddenRatio,
        profitErosionPercent,
        riskLevel,
        competitorLastSavedAt: comp.savedAt || sp.competitorLastSavedAt || sp.updatedAt || sp.createdAt || "",
        competitorSavedHistory: Array.isArray(sp.competitorSavedHistory) ? sp.competitorSavedHistory : [],
        competitorTimingSessions: Array.isArray(sp.competitorTimingSessions) ? sp.competitorTimingSessions : [],
      };
    });
  });

  // Fetch real-time store order profit summaries for all standard periods in parallel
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
    console.warn("[HiddenCostDetector] Real-time order profit fetch warning:", err.message);
  }

  return {
    shop,
    collections: shopifyCollections,
    shopifyProducts,
    catalog: merchantCatalog,
    merchantCatalog,
    competitorCatalog,
    backendSummary,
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

  if (intent === "sync_orders") {
    try {
      const syncResult = await syncShopifyOrdersToBackend(admin, shop, { maxPages: 5 });
      await handlePageSyncAction({
        shop,
        module: "hidden-cost-detector",
        moduleLabel: "Hidden Cost Detector",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time store hidden cost audit, shipping deficits, gateway fees, and refunds.",
        route: "/app/hidden-cost-detector",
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

  if (intent === "save-rt-product-costs") {
    const rawPid = String(formData.get("productId") || "").trim();
    const rawVid = String(formData.get("variantId") || "").trim();
    const productId = rawPid.startsWith("gid://")
      ? rawPid
      : rawPid
        ? `gid://shopify/Product/${rawPid}`
        : `rt-${Date.now()}`;
    const variantId = rawVid.startsWith("gid://")
      ? rawVid
      : rawVid
        ? `gid://shopify/ProductVariant/${rawVid}`
        : "";

    const costPayload = {
      shop,
      productId,
      variantId,
      variantTitle: String(formData.get("variantTitle") || ""),
      title: String(formData.get("title") || "Untitled Product"),
      sku: String(formData.get("sku") || ""),
      imageUrl: String(formData.get("imageUrl") || ""),
      salePrice: parseFloat(formData.get("salePrice")) || 0,
      cogs: parseFloat(formData.get("cogs")) || 0,
      shippingCost: parseFloat(formData.get("shippingCost")) || 0,
      paymentGatewayRate: parseFloat(formData.get("gatewayRate")) || 0.029,
      paymentGatewayFixed: parseFloat(formData.get("gatewayFixed")) || 0.30,
      adSpendPerUnit: parseFloat(formData.get("adSpendPerUnit")) || 0,
      discountPerUnit: parseFloat(formData.get("discountPerUnit")) || 0,
      returnRate: parseFloat(formData.get("returnRate")) || 0.05,
      returnCostPerUnit: parseFloat(formData.get("returnCost")) || 15,
      saveTarget: "merchant",
    };

    const overridePayload = {
      shop,
      productId,
      packagingCost: parseFloat(formData.get("packagingCost")) || 0,
      handlingLabor: parseFloat(formData.get("handlingLabor")) || 0,
      carrierDeficit: parseFloat(formData.get("carrierDeficit")) || 0,
      gatewayRate: parseFloat(formData.get("gatewayRate")) || 0.029,
      gatewayFixed: parseFloat(formData.get("gatewayFixed")) || 0.30,
      returnRate: parseFloat(formData.get("returnRate")) || 0.05,
      returnCost: parseFloat(formData.get("returnCost")) || 15,
    };

    try {
      const [costRes, ovRes] = await Promise.all([
        backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(costPayload),
        }),
        backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(overridePayload),
        }),
      ]);
      const costData = await costRes.json();
      const ovData = await ovRes.json();
      return { success: costRes.ok && ovRes.ok, ok: costRes.ok && ovRes.ok, intent, costData, ovData };
    } catch (e) {
      return { success: false, ok: false, intent, error: e.message };
    }
  }

  if (intent === "save-settings") {
    const payload = {
      shop,
      defaultPackagingCost: parseFloat(formData.get("defaultPackagingCost")) || 1.80,
      defaultHandlingLabor: parseFloat(formData.get("defaultHandlingLabor")) || 1.20,
      defaultCarrierDeficit: parseFloat(formData.get("defaultCarrierDeficit")) || 2.50,
      defaultGatewayRate: parseFloat(formData.get("defaultGatewayRate")) || 0.029,
      defaultGatewayFixed: parseFloat(formData.get("defaultGatewayFixed")) || 0.30,
      defaultReturnRate: parseFloat(formData.get("defaultReturnRate")) || 0.06,
      defaultReturnProcessingCost: parseFloat(formData.get("defaultReturnProcessingCost")) || 14.50,
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/hidden-costs/settings`, {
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

  if (intent === "save-sku-override") {
    const payload = {
      shop,
      productId: formData.get("productId"),
      packagingCost: parseFloat(formData.get("packagingCost")) || 0,
      handlingLabor: parseFloat(formData.get("handlingLabor")) || 0,
      carrierDeficit: parseFloat(formData.get("carrierDeficit")) || 0,
      gatewayRate: parseFloat(formData.get("gatewayRate")) || 0.029,
      gatewayFixed: parseFloat(formData.get("gatewayFixed")) || 0.30,
      returnRate: parseFloat(formData.get("returnRate")) || 0.05,
      returnCost: parseFloat(formData.get("returnCost")) || 0,
      notes: formData.get("notes") || "",
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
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

  if (intent === "save-competitor-override") {
    const productId = formData.get("productId");
    const competitorId = formData.get("competitorId") || "";
    const overrideKey = competitorId ? `comp-${productId}-${competitorId}` : `comp-${productId}`;
    const payload = {
      shop,
      productId: overrideKey,
      packagingCost: parseFloat(formData.get("packagingCost")) || 0,
      handlingLabor: parseFloat(formData.get("handlingLabor")) || 0,
      carrierDeficit: parseFloat(formData.get("carrierDeficit")) || 0,
      gatewayRate: parseFloat(formData.get("gatewayRate")) || 0.029,
      gatewayFixed: parseFloat(formData.get("gatewayFixed")) || 0.30,
      returnRate: parseFloat(formData.get("returnRate")) || 0.05,
      returnCost: parseFloat(formData.get("returnCost")) || 0,
      notes: formData.get("notes") || "Competitor hidden cost override",
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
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

  if (intent === "delete-merchant") {
    const productId = formData.get("productId");
    try {
      await backendFetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&target=all`,
        { method: "DELETE" }
      );
      await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}`,
        { method: "DELETE" }
      );
      return { success: true, intent, productId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "delete-competitor") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId") || "";
    const competitorId = formData.get("competitorId") || "";
    const overrideKey = competitorId ? `comp-${productId}-${competitorId}` : `comp-${productId}`;
    try {
      await backendFetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&variantId=${encodeURIComponent(variantId)}&target=competitor&competitorId=${encodeURIComponent(competitorId)}`,
        { method: "DELETE" }
      );
      await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(overrideKey)}`,
        { method: "DELETE" }
      );
      return { success: true, intent, productId, competitorId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "edit-merchant") {
    const productId = formData.get("productId");
    const packagingCost = parseFloat(formData.get("packagingCost")) || 0;
    const handlingLabor = parseFloat(formData.get("handlingLabor")) || 0;
    const carrierDeficit = parseFloat(formData.get("carrierDeficit")) || 0;
    const gatewayRate = parseFloat(formData.get("gatewayRate")) || 0.029;
    const gatewayFixed = parseFloat(formData.get("gatewayFixed")) || 0.30;
    const returnRate = parseFloat(formData.get("returnRate")) || 0.06;
    const returnCost = parseFloat(formData.get("returnCost")) || 0;
    const salePrice = parseFloat(formData.get("salePrice")) || 0;
    const cogs = parseFloat(formData.get("cogs")) || 0;
    const adSpendPerUnit = parseFloat(formData.get("adSpendPerUnit")) || 0;
    const discountPerUnit = parseFloat(formData.get("discountPerUnit")) || 0;

    const payloadOverride = {
      shop,
      productId,
      packagingCost,
      handlingLabor,
      carrierDeficit,
      gatewayRate,
      gatewayFixed,
      returnRate,
      returnCost,
      notes: formData.get("notes") || "",
    };

    const profitPayload = {
      shop,
      productId,
      variantId: formData.get("variantId") || "",
      title: formData.get("title") || "",
      sku: formData.get("sku") || "",
      imageUrl: formData.get("imageUrl") || "",
      salePrice,
      cogs,
      shippingCost: carrierDeficit,
      paymentGatewayRate: gatewayRate,
      paymentGatewayFixed: gatewayFixed,
      adSpendPerUnit,
      discountPerUnit,
      returnRate,
      returnCostPerUnit: returnCost,
    };

    try {
      await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOverride),
      });
      await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profitPayload),
      });
      return { success: true, intent, productId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "edit-competitor") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId") || "";
    const competitorId = formData.get("competitorId") || "";
    const overrideKey = competitorId ? `comp-${productId}-${competitorId}` : `comp-${productId}`;
    const packagingCost = parseFloat(formData.get("packagingCost")) || 0;
    const handlingLabor = parseFloat(formData.get("handlingLabor")) || 0;
    const carrierDeficit = parseFloat(formData.get("carrierDeficit")) || 0;
    const gatewayRate = parseFloat(formData.get("gatewayRate")) || 0.029;
    const gatewayFixed = parseFloat(formData.get("gatewayFixed")) || 0.30;
    const returnRate = parseFloat(formData.get("returnRate")) || 0.06;
    const returnCost = parseFloat(formData.get("returnCost")) || 0;
    const salePrice = parseFloat(formData.get("salePrice")) || 0;
    const cogs = parseFloat(formData.get("cogs")) || 0;
    const adSpendPerUnit = parseFloat(formData.get("adSpendPerUnit")) || 0;
    const discountPerUnit = parseFloat(formData.get("discountPerUnit")) || 0;

    const payloadOverride = {
      shop,
      productId: overrideKey,
      packagingCost,
      handlingLabor,
      carrierDeficit,
      gatewayRate,
      gatewayFixed,
      returnRate,
      returnCost,
      notes: formData.get("notes") || "Competitor hidden cost override",
    };

    const competitorObj = {
      ...(competitorId ? { competitorId } : {}),
      storeName: formData.get("competitorStore") || "Competitor Store",
      title: formData.get("title") || "",
      salePrice,
      cogs,
      shippingCost: parseFloat(formData.get("shippingCost")) || 0,
      paymentGatewayRate: gatewayRate,
      paymentGatewayFixed: gatewayFixed,
      gatewayFee: Number((salePrice > 0 ? salePrice * gatewayRate + gatewayFixed : 0).toFixed(2)),
      adSpendPerUnit,
      discountPerUnit,
      returnRate,
      returnCostPerUnit: returnCost,
      returnLoss: Number((returnRate * returnCost).toFixed(2)),
    };

    try {
      await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOverride),
      });
      await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          productId,
          variantId,
          title: formData.get("merchantTitle") || formData.get("title"),
          competitor: competitorObj,
        }),
      });
      return { success: true, intent, productId, competitorId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "over-timing") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId") || "";
    const saveTarget = formData.get("saveTarget") || "merchant";
    let timingSession = undefined;
    try {
      const raw = formData.get("timingSession");
      if (raw) timingSession = JSON.parse(raw);
    } catch {
      // ignore invalid json
    }

    try {
      await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          productId,
          variantId,
          title: formData.get("title") || "Product",
          salePrice: parseFloat(formData.get("salePrice")) || 0,
          cogs: parseFloat(formData.get("cogs")) || 0,
          shippingCost: parseFloat(formData.get("shippingCost")) || 0,
          saveTarget,
          timingSession,
        }),
      });
      return { success: true, intent, productId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "save-timing-range") {
    const merchantTimingRange = formData.get("merchantTimingRange");
    const competitorTimingRange = formData.get("competitorTimingRange");
    const payload = { shop };
    if (merchantTimingRange) payload.merchantTimingRange = merchantTimingRange;
    if (competitorTimingRange) payload.competitorTimingRange = competitorTimingRange;
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/hidden-costs/settings`, {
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

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "hidden-costs",
      moduleLabel: "Hidden Cost Detector",
      title: "Synced store catalog & hidden cost audit",
      description: "Refreshed SKU overrides, store defaults, and hidden cost breakdowns.",
      route: "/app/hidden-cost-detector",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function HiddenCostDetector() {
  const {
    collections,
    shopifyProducts = [],
    merchantCatalog = [],
    competitorCatalog = [],
    backendSummary,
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

  const fmtMoney = (n) => {
    const num = Number(n || 0);
    return num < 0 ? `-$${Math.abs(num).toFixed(2)}` : `$${num.toFixed(2)}`;
  };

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

  const productHistoryFetcher = useFetcher();
  const [rtDetailProduct, setRtDetailProduct] = useState(null);
  const [rtHistoryGranularity, setRtHistoryGranularity] = useState("daily");
  const isLoadingRtHistory = productHistoryFetcher.state !== "idle";
  const rtHistoryData =
    productHistoryFetcher.data?.intent === "product_order_history" && productHistoryFetcher.data?.ok
      ? productHistoryFetcher.data.data
      : null;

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
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Hidden cost audit synced & refreshed",
    refreshToast: "Hidden Cost Detector refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Active Section Tab State:
  // 0 = Section 1: Merchant Own Store Calculation
  // 1 = Section 2: Competitor Store Calculation
  // 2 = Section 3: Comparison Product Calculation
  const [selectedSectionTab, setSelectedSectionTab] = useState(0);

  // Local state for catalogs to support instant edit/delete and preserve timing sessions
  const [merchantList, setMerchantList] = useState(() => mergeCatalogWithTiming(merchantCatalog));
  const [competitorList, setCompetitorList] = useState(() => mergeCatalogWithTiming(competitorCatalog));

  useEffect(() => {
    setMerchantList((prev) => mergeCatalogWithTiming(merchantCatalog, prev));
  }, [merchantCatalog]);

  useEffect(() => {
    setCompetitorList((prev) => mergeCatalogWithTiming(competitorCatalog, prev));
  }, [competitorCatalog]);

  // Section 1: Merchant Edit & Delete State
  const [editMerchantModalOpen, setEditMerchantModalOpen] = useState(false);
  const [viewCalcModalData, setViewCalcModalData] = useState(null);
  const [editMerchantData, setEditMerchantData] = useState(null);
  const [editMerchantErrors, setEditMerchantErrors] = useState({});
  const [deleteMerchantModalOpen, setDeleteMerchantModalOpen] = useState(false);
  const [deleteMerchantItem, setDeleteMerchantItem] = useState(null);

  // Section 2: Competitor Edit & Delete State
  const [editCompetitorModalOpen, setEditCompetitorModalOpen] = useState(false);
  const [editCompetitorData, setEditCompetitorData] = useState(null);
  const [editCompetitorErrors, setEditCompetitorErrors] = useState({});
  const [deleteCompetitorModalOpen, setDeleteCompetitorModalOpen] = useState(false);
  const [deleteCompetitorItem, setDeleteCompetitorItem] = useState(null);

  const computeEditHiddenCostMetrics = useCallback((data) => {
    const parseNonNeg = (val) => Math.max(0, parseFloat(val) || 0);
    const price = parseNonNeg(data?.salePrice);
    const cogs = parseNonNeg(data?.cogs);
    const baseShipping = parseNonNeg(data?.shippingCost);
    const pkg = parseNonNeg(data?.packagingCost);
    const labor = parseNonNeg(data?.handlingLabor);
    const deficit = parseNonNeg(data?.carrierDeficit);
    const gwRate = parseNonNeg(data?.gatewayRate);
    const gwFixed = parseNonNeg(data?.gatewayFixed);
    const ads = parseNonNeg(data?.adSpendPerUnit);
    const discount = parseNonNeg(data?.discountPerUnit);
    const retRate = parseNonNeg(data?.returnRate);
    const retCost = parseNonNeg(data?.returnCost);

    const gatewayFee = Number((price > 0 ? price * gwRate + gwFixed : 0).toFixed(2));
    const returnLoss = Number((retRate * retCost).toFixed(2));
    const rawApparentProfit = Number((price - cogs - baseShipping - gatewayFee - ads - discount - returnLoss).toFixed(2));
    const rawApparentMarginPercent = price > 0 ? Number(((rawApparentProfit / price) * 100).toFixed(1)) : 0;
    const totalHidden = Number((pkg + labor + deficit).toFixed(2));
    const rawTrueNetProfit = Number((rawApparentProfit - totalHidden).toFixed(2));
    const rawTrueMarginPercent = price > 0 ? Number(((rawTrueNetProfit / price) * 100).toFixed(1)) : 0;
    const hiddenRatio = price > 0 ? Number(((totalHidden / price) * 100).toFixed(1)) : 0;

    const apparentProfit = Math.max(0, rawApparentProfit);
    const apparentMarginPercent = Math.max(0, rawApparentMarginPercent);
    const trueNetProfit = Math.max(0, rawTrueNetProfit);
    const trueMarginPercent = Math.max(0, rawTrueMarginPercent);

    let riskLevel = "low";
    if (rawTrueNetProfit <= 0 || hiddenRatio > 25) {
      riskLevel = "critical";
    } else if (hiddenRatio >= 15 || trueMarginPercent < 15) {
      riskLevel = "moderate";
    }

    return {
      price,
      cogs,
      pkg,
      labor,
      deficit,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalHidden,
      apparentProfit,
      apparentMarginPercent,
      rawTrueNetProfit,
      trueNetProfit,
      trueMarginPercent,
      hiddenRatio,
      riskLevel,
    };
  }, []);

  // Live calculation inside Merchant Edit Modal
  const editMerchantCalc = useMemo(() => {
    if (!editMerchantData) return null;
    return computeEditHiddenCostMetrics(editMerchantData);
  }, [editMerchantData, computeEditHiddenCostMetrics]);

  // Live calculation inside Competitor Edit Modal
  const editCompetitorCalc = useMemo(() => {
    if (!editCompetitorData) return null;
    return computeEditHiddenCostMetrics(editCompetitorData);
  }, [editCompetitorData, computeEditHiddenCostMetrics]);

  const makeEditInputHandler = (data, setData, setErrors) => (field, value) => {
    if (!data) return;

    if (value !== "") {
      const candidate = { ...data, [field]: value };
      const currentMetrics = computeEditHiddenCostMetrics(data);
      const nextMetrics = computeEditHiddenCostMetrics(candidate);
      const oldNum = parseFloat(data[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (
        field !== "salePrice" &&
        nextMetrics.rawTrueNetProfit < 0 &&
        (currentMetrics.rawTrueNetProfit >= 0 || worsensProfit)
      ) {
        setErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.rawTrueNetProfit >= 0) {
        setErrors({});
      } else if (field === "salePrice") {
        setErrors((prev) => ({
          ...prev,
          salePrice: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
      } else {
        setErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }

    setData((prev) => ({ ...prev, [field]: value }));
  };

  const handleEditMerchantInputChange = makeEditInputHandler(
    editMerchantData,
    setEditMerchantData,
    setEditMerchantErrors
  );

  const handleEditCompetitorInputChange = makeEditInputHandler(
    editCompetitorData,
    setEditCompetitorData,
    setEditCompetitorErrors
  );

  // Handlers for Merchant Edit & Delete
  const handleOpenEditMerchant = (p) => {
    setEditMerchantErrors({});
    setEditMerchantData({
      productId: p.productId,
      variantId: p.variantId || "",
      title: p.title,
      sku: p.sku || "",
      imageUrl: p.imageUrl || "",
      salePrice: String(p.salePrice ?? 50),
      cogs: String(p.cogs ?? 18),
      shippingCost: String(p.shippingCost ?? 0),
      packagingCost: String(p.packagingCost ?? 1.80),
      handlingLabor: String(p.handlingLabor ?? 1.20),
      carrierDeficit: String(p.carrierDeficit ?? 0),
      gatewayRate: String(p.paymentGatewayRate ?? p.gatewayRate ?? "0.029"),
      gatewayFixed: String(p.paymentGatewayFixed ?? p.gatewayFixed ?? "0.30"),
      adSpendPerUnit: String(p.adSpendPerUnit ?? 0),
      discountPerUnit: String(p.discountPerUnit ?? 0),
      returnRate: String(p.returnRate ?? "0.05"),
      returnCost: String(p.returnCostPerUnit ?? p.returnCost ?? "15.00"),
      notes: p.notes || "",
    });
    setEditMerchantModalOpen(true);
  };

  const handleSaveEditMerchant = () => {
    if (!editMerchantData || !editMerchantCalc) return;
    if (editMerchantCalc.rawTrueNetProfit < 0) {
      setEditMerchantErrors((prev) => ({
        ...prev,
        salePrice: "Not a valid value: total costs exceed selling price and would cause negative profit.",
      }));
      return;
    }

    const updatedItem = {
      ...editMerchantData,
      salePrice: editMerchantCalc.price,
      cogs: editMerchantCalc.cogs,
      packagingCost: editMerchantCalc.pkg,
      handlingLabor: editMerchantCalc.labor,
      carrierDeficit: editMerchantCalc.deficit,
      gatewayFee: editMerchantCalc.gatewayFee,
      gatewayRate: parseFloat(editMerchantData.gatewayRate) || 0.029,
      gatewayFixed: parseFloat(editMerchantData.gatewayFixed) || 0.30,
      adSpendPerUnit: editMerchantCalc.ads,
      discountPerUnit: editMerchantCalc.discount,
      amortizedReturnLoss: editMerchantCalc.returnLoss,
      returnRate: parseFloat(editMerchantData.returnRate) || 0.06,
      returnCost: parseFloat(editMerchantData.returnCost) || 15.0,
      totalHiddenCost: editMerchantCalc.totalHidden,
      apparentProfit: editMerchantCalc.apparentProfit,
      apparentMarginPercent: editMerchantCalc.apparentMarginPercent,
      trueNetProfit: editMerchantCalc.trueNetProfit,
      trueMarginPercent: editMerchantCalc.trueMarginPercent,
      hiddenRatio: editMerchantCalc.hiddenRatio,
      riskLevel: editMerchantCalc.riskLevel,
    };

    setMerchantList((prev) =>
      prev.map((item) => (item.productId === updatedItem.productId ? { ...item, ...updatedItem } : item))
    );

    if (selectedProduct?.productId === updatedItem.productId) {
      setSelectedProduct((prev) => ({ ...prev, ...updatedItem }));
      setSkuInputs({
        salePrice: String(updatedItem.salePrice),
        cogs: String(updatedItem.cogs),
        packagingCost: String(updatedItem.packagingCost),
        handlingLabor: String(updatedItem.handlingLabor),
        carrierDeficit: String(updatedItem.carrierDeficit),
        gatewayRate: String(updatedItem.gatewayRate),
        gatewayFixed: String(updatedItem.gatewayFixed),
        adSpendPerUnit: String(updatedItem.adSpendPerUnit),
        discountPerUnit: String(updatedItem.discountPerUnit),
        returnRate: String(updatedItem.returnRate),
        returnCost: String(updatedItem.returnCost),
      });
    }

    const form = new FormData();
    form.append("intent", "edit-merchant");
    form.append("productId", editMerchantData.productId);
    form.append("variantId", editMerchantData.variantId || "");
    form.append("title", editMerchantData.title);
    form.append("sku", editMerchantData.sku || "");
    form.append("imageUrl", editMerchantData.imageUrl || "");
    form.append("salePrice", editMerchantData.salePrice);
    form.append("cogs", editMerchantData.cogs);
    form.append("packagingCost", editMerchantData.packagingCost);
    form.append("handlingLabor", editMerchantData.handlingLabor);
    form.append("carrierDeficit", editMerchantData.carrierDeficit);
    form.append("gatewayRate", editMerchantData.gatewayRate);
    form.append("gatewayFixed", editMerchantData.gatewayFixed);
    form.append("adSpendPerUnit", editMerchantData.adSpendPerUnit);
    form.append("discountPerUnit", editMerchantData.discountPerUnit);
    form.append("returnRate", editMerchantData.returnRate);
    form.append("returnCost", editMerchantData.returnCost);
    form.append("notes", editMerchantData.notes || "");
    fetcher.submit(form, { method: "POST" });

    setEditMerchantModalOpen(false);
    if (shopify?.toast) {
      shopify.toast.show(`Updated hidden cost profile for ${editMerchantData.title}`);
    }
  };

  const handleOpenDeleteMerchant = (p) => {
    setDeleteMerchantItem(p);
    setDeleteMerchantModalOpen(true);
  };

  const handleConfirmDeleteMerchant = () => {
    if (!deleteMerchantItem) return;
    const deletedId = deleteMerchantItem.productId;
    const filtered = merchantList.filter((item) => item.productId !== deletedId);
    setMerchantList(filtered);
    if (selectedProduct?.productId === deletedId) {
      if (filtered.length > 0) {
        handleSelectProduct(filtered[0]);
      } else {
        setSelectedProduct(null);
      }
    }

    const form = new FormData();
    form.append("intent", "delete-merchant");
    form.append("productId", deletedId);
    fetcher.submit(form, { method: "POST" });

    setDeleteMerchantModalOpen(false);
    setDeleteMerchantItem(null);

    if (shopify?.toast) {
      shopify.toast.show(`Deleted hidden cost profile for ${deleteMerchantItem.title}`);
    }
  };

  // Handlers for Competitor Edit & Delete
  const handleOpenEditCompetitor = (c) => {
    setEditCompetitorErrors({});
    setEditCompetitorData({
      productId: c.productId,
      variantId: c.variantId || "",
      title: c.title,
      merchantTitle: c.merchantTitle || "",
      merchantSku: c.merchantSku || "",
      competitorStore: c.competitorStore || "Competitor Store",
      sku: c.sku || "",
      imageUrl: c.imageUrl || "",
      salePrice: String(c.salePrice ?? 48),
      cogs: String(c.cogs ?? 17),
      shippingCost: String(c.shippingCost ?? 0),
      packagingCost: String(c.packagingCost ?? 1.80),
      handlingLabor: String(c.handlingLabor ?? 1.20),
      carrierDeficit: String(c.carrierDeficit ?? 0),
      gatewayRate: String(c.paymentGatewayRate ?? c.gatewayRate ?? "0.029"),
      gatewayFixed: String(c.paymentGatewayFixed ?? c.gatewayFixed ?? "0.30"),
      adSpendPerUnit: String(c.adSpendPerUnit ?? 0),
      discountPerUnit: String(c.discountPerUnit ?? 0),
      returnRate: String(c.returnRate ?? "0.05"),
      returnCost: String(c.returnCostPerUnit ?? c.returnCost ?? "15.00"),
      notes: c.notes || "",
    });
    setEditCompetitorModalOpen(true);
  };

  const handleSaveEditCompetitor = () => {
    if (!editCompetitorData || !editCompetitorCalc) return;
    if (editCompetitorCalc.rawTrueNetProfit < 0) {
      setEditCompetitorErrors((prev) => ({
        ...prev,
        salePrice: "Not a valid value: total costs exceed selling price and would cause negative profit.",
      }));
      return;
    }

    const updatedItem = {
      ...editCompetitorData,
      salePrice: editCompetitorCalc.price,
      cogs: editCompetitorCalc.cogs,
      packagingCost: editCompetitorCalc.pkg,
      handlingLabor: editCompetitorCalc.labor,
      carrierDeficit: editCompetitorCalc.deficit,
      gatewayFee: editCompetitorCalc.gatewayFee,
      gatewayRate: parseFloat(editCompetitorData.gatewayRate) || 0.029,
      gatewayFixed: parseFloat(editCompetitorData.gatewayFixed) || 0.30,
      adSpendPerUnit: editCompetitorCalc.ads,
      discountPerUnit: editCompetitorCalc.discount,
      amortizedReturnLoss: editCompetitorCalc.returnLoss,
      returnRate: parseFloat(editCompetitorData.returnRate) || 0.06,
      returnCost: parseFloat(editCompetitorData.returnCost) || 15.0,
      totalHiddenCost: editCompetitorCalc.totalHidden,
      apparentProfit: editCompetitorCalc.apparentProfit,
      apparentMarginPercent: editCompetitorCalc.apparentMarginPercent,
      trueNetProfit: editCompetitorCalc.trueNetProfit,
      trueMarginPercent: editCompetitorCalc.trueMarginPercent,
      hiddenRatio: editCompetitorCalc.hiddenRatio,
      riskLevel: editCompetitorCalc.riskLevel,
    };

    const updatedKey = getCompEntryKey(updatedItem);
    setCompetitorList((prev) =>
      prev.map((item) => (getCompEntryKey(item) === updatedKey ? { ...item, ...updatedItem } : item))
    );

    if (getCompEntryKey(selectedCompetitorProduct) === updatedKey) {
      setSelectedCompetitorProduct((prev) => ({ ...prev, ...updatedItem }));
      setCompetitorSkuInputs({
        salePrice: String(updatedItem.salePrice),
        cogs: String(updatedItem.cogs),
        packagingCost: String(updatedItem.packagingCost),
        handlingLabor: String(updatedItem.handlingLabor),
        carrierDeficit: String(updatedItem.carrierDeficit),
        gatewayRate: String(updatedItem.gatewayRate),
        gatewayFixed: String(updatedItem.gatewayFixed),
        adSpendPerUnit: String(updatedItem.adSpendPerUnit),
        discountPerUnit: String(updatedItem.discountPerUnit),
        returnRate: String(updatedItem.returnRate),
        returnCost: String(updatedItem.returnCost),
      });
    }

    const form = new FormData();
    form.append("intent", "edit-competitor");
    form.append("productId", editCompetitorData.productId);
    form.append("variantId", editCompetitorData.variantId || "");
    form.append("competitorId", editCompetitorData.competitorId || "");
    form.append("title", editCompetitorData.title);
    form.append("merchantTitle", editCompetitorData.merchantTitle || "");
    form.append("competitorStore", editCompetitorData.competitorStore || "Competitor Store");
    form.append("salePrice", editCompetitorData.salePrice);
    form.append("cogs", editCompetitorData.cogs);
    form.append("shippingCost", editCompetitorData.shippingCost || "0");
    form.append("packagingCost", editCompetitorData.packagingCost);
    form.append("handlingLabor", editCompetitorData.handlingLabor);
    form.append("carrierDeficit", editCompetitorData.carrierDeficit);
    form.append("gatewayRate", editCompetitorData.gatewayRate);
    form.append("gatewayFixed", editCompetitorData.gatewayFixed);
    form.append("adSpendPerUnit", editCompetitorData.adSpendPerUnit);
    form.append("discountPerUnit", editCompetitorData.discountPerUnit);
    form.append("returnRate", editCompetitorData.returnRate);
    form.append("returnCost", editCompetitorData.returnCost);
    form.append("notes", editCompetitorData.notes || "");
    fetcher.submit(form, { method: "POST" });

    setEditCompetitorModalOpen(false);
    if (shopify?.toast) {
      shopify.toast.show(`Updated competitor profile for ${editCompetitorData.title}`);
    }
  };

  const handleOpenDeleteCompetitor = (c) => {
    setDeleteCompetitorItem(c);
    setDeleteCompetitorModalOpen(true);
  };

  const handleConfirmDeleteCompetitor = () => {
    if (!deleteCompetitorItem) return;
    const deletedId = deleteCompetitorItem.productId;
    const deletedKey = getCompEntryKey(deleteCompetitorItem);
    const filtered = competitorList.filter((item) => getCompEntryKey(item) !== deletedKey);
    setCompetitorList(filtered);
    if (getCompEntryKey(selectedCompetitorProduct) === deletedKey) {
      if (filtered.length > 0) {
        handleSelectCompetitorProduct(filtered[0]);
      } else {
        setSelectedCompetitorProduct(null);
      }
    }

    const form = new FormData();
    form.append("intent", "delete-competitor");
    form.append("productId", deletedId);
    form.append("variantId", deleteCompetitorItem.variantId || "");
    form.append("competitorId", deleteCompetitorItem.competitorId || "");
    fetcher.submit(form, { method: "POST" });

    setDeleteCompetitorModalOpen(false);
    setDeleteCompetitorItem(null);

    if (shopify?.toast) {
      shopify.toast.show(`Deleted competitor profile for ${deleteCompetitorItem.title}`);
    }
  };

  // =========================================================================
  // STATE: SECTION 1 (MERCHANT OWN STORE PRODUCTS)
  // =========================================================================
  const [selectedProduct, setSelectedProduct] = useState(
    merchantCatalog[0] || {
      productId: "",
      title: "No Saved Product Selected",
      sku: "N/A",
      imageUrl: "",
      salePrice: 50,
      cogs: 18,
      packagingCost: 1.80,
      handlingLabor: 1.20,
      carrierDeficit: 2.50,
      gatewayFee: 1.75,
      adSpendPerUnit: 0,
      discountPerUnit: 0,
      amortizedReturnLoss: 0.90,
    }
  );

  const [skuInputs, setSkuInputs] = useState(() => ({
    salePrice: String(selectedProduct?.salePrice ?? 50),
    cogs: String(selectedProduct?.cogs ?? 18),
    packagingCost: String(selectedProduct?.packagingCost ?? 1.80),
    handlingLabor: String(selectedProduct?.handlingLabor ?? 1.20),
    carrierDeficit: String(selectedProduct?.carrierDeficit ?? 0),
    gatewayRate: String(selectedProduct?.paymentGatewayRate ?? 0.029),
    gatewayFixed: String(selectedProduct?.paymentGatewayFixed ?? 0.30),
    adSpendPerUnit: String(selectedProduct?.adSpendPerUnit ?? 0),
    discountPerUnit: String(selectedProduct?.discountPerUnit ?? 0),
    returnRate: String(selectedProduct?.returnRate ?? 0.05),
    returnCost: String(selectedProduct?.returnCostPerUnit ?? 15.00),
    leakageGatewayFee: String(selectedProduct?.leakageGatewayFee ?? 0),
    leakageReturnLoss: String(selectedProduct?.leakageReturnLoss ?? 0),
  }));
  const [merchantCostErrors, setMerchantCostErrors] = useState({});
  const [merchantTimingRange, setMerchantTimingRange] = useState(
    () => backendSummary?.settings?.merchantTimingRange || readLocalTimingRange().merchantTimingRange || "30d"
  );
  const [competitorTimingRange, setCompetitorTimingRange] = useState(
    () => backendSummary?.settings?.competitorTimingRange || readLocalTimingRange().competitorTimingRange || "30d"
  );

  const handleTimingRangeChange = useCallback(
    (section, nextRange) => {
      if (section === "competitor") {
        setCompetitorTimingRange(nextRange);
        writeLocalTimingRange({ competitorTimingRange: nextRange });
      } else {
        setMerchantTimingRange(nextRange);
        writeLocalTimingRange({ merchantTimingRange: nextRange });
      }
      const form = new FormData();
      form.append("intent", "save-timing-range");
      form.append(
        section === "competitor" ? "competitorTimingRange" : "merchantTimingRange",
        nextRange
      );
      fetcher.submit(form, { method: "POST" });
    },
    [fetcher]
  );
  const [timingOverviewModal, setTimingOverviewModal] = useState({ open: false, section: "merchant", session: null });
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Settings Modal State
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    defaultPackagingCost: String(backendSummary?.settings?.defaultPackagingCost || 1.80),
    defaultHandlingLabor: String(backendSummary?.settings?.defaultHandlingLabor || 1.20),
    defaultCarrierDeficit: String(backendSummary?.settings?.defaultCarrierDeficit || 2.50),
    defaultGatewayRate: String(backendSummary?.settings?.defaultGatewayRate || 0.029),
    defaultGatewayFixed: String(backendSummary?.settings?.defaultGatewayFixed || 0.30),
    defaultReturnRate: String(backendSummary?.settings?.defaultReturnRate || 0.06),
    defaultReturnProcessingCost: String(backendSummary?.settings?.defaultReturnProcessingCost || 14.50),
  });

  // Collection modal state (Merchant Section)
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
    if (!chosenCollection || chosenCollection.id === "all") return merchantList;
    return merchantList.filter((p) => p.collectionIds && p.collectionIds.includes(chosenCollection.id));
  }, [merchantList, chosenCollection]);

  const filteredModalProducts = useMemo(() => {
    if (!productSearchQuery.trim()) return productsInChosenCollection;
    return productsInChosenCollection.filter(
      (p) =>
        p.title.toLowerCase().includes(productSearchQuery.toLowerCase()) ||
        (p.sku && p.sku.toLowerCase().includes(productSearchQuery.toLowerCase()))
    );
  }, [productsInChosenCollection, productSearchQuery]);

  const handleSelectProduct = (prod) => {
    setSelectedProduct(prod);
    setMerchantCostErrors({});
    setSkuInputs({
      salePrice: String(prod.salePrice ?? 50),
      cogs: String(prod.cogs ?? 18),
      packagingCost: String(prod.packagingCost ?? 1.80),
      handlingLabor: String(prod.handlingLabor ?? 1.20),
      carrierDeficit: String(prod.carrierDeficit ?? 0),
      gatewayRate: String(prod.paymentGatewayRate ?? 0.029),
      gatewayFixed: String(prod.paymentGatewayFixed ?? 0.30),
      adSpendPerUnit: String(prod.adSpendPerUnit ?? 0),
      discountPerUnit: String(prod.discountPerUnit ?? 0),
      returnRate: String(prod.returnRate ?? 0.05),
      returnCost: String(prod.returnCostPerUnit ?? 15.00),
      leakageGatewayFee: String(prod.leakageGatewayFee ?? 0),
      leakageReturnLoss: String(prod.leakageReturnLoss ?? 0),
    });
    setTimeout(() => {
      const el = document.getElementById("merchant-inspector-card");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
  };

  const computeMerchantMetrics = useCallback((rawInputs, baseShippingVal) => {
    const parseNonNeg = (val) => {
      const n = parseFloat(val);
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    };
    const price = parseNonNeg(rawInputs.salePrice);
    const cogs = parseNonNeg(rawInputs.cogs);
    const pkg = parseNonNeg(rawInputs.packagingCost);
    const labor = parseNonNeg(rawInputs.handlingLabor);
    const shipDeficit = parseNonNeg(rawInputs.carrierDeficit);
    const gwRate = parseNonNeg(rawInputs.gatewayRate);
    const gwFixed = parseNonNeg(rawInputs.gatewayFixed);
    const adSpend = parseNonNeg(rawInputs.adSpendPerUnit);
    const discount = parseNonNeg(rawInputs.discountPerUnit);
    const retRate = parseNonNeg(rawInputs.returnRate);
    const retFee = parseNonNeg(rawInputs.returnCost);
    const leakageGwFee = parseNonNeg(rawInputs.leakageGatewayFee);
    const leakageRetLoss = parseNonNeg(rawInputs.leakageReturnLoss);

    const baseShipping = Number(baseShippingVal ?? 0);
    const gatewayFee = (price > 0 ? (price * gwRate) + gwFixed : 0) + leakageGwFee;
    const returnLoss = (retRate * retFee) + leakageRetLoss;
    const packagingAndHandling = pkg + labor;

    const apparentProfit = price - cogs - baseShipping - gatewayFee - adSpend - discount - returnLoss;
    const apparentMarginPercent = price > 0 ? (apparentProfit / price) * 100 : 0;

    const totalHidden = packagingAndHandling + shipDeficit;
    const totalLoaded = cogs + baseShipping + gatewayFee + adSpend + discount + returnLoss + totalHidden;
    const trueProfit = apparentProfit - totalHidden;
    const trueMargin = price > 0 ? (trueProfit / price) * 100 : 0;
    const hiddenRatio = price > 0 ? (totalHidden / price) * 100 : 0;
    const profitErosion = apparentProfit > 0 ? Math.min(100, Math.max(0, (totalHidden / apparentProfit) * 100)) : 100;

    return {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      retRate,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    };
  }, []);

  const handleMerchantInputChange = (field, value) => {
    const baseShipping = selectedProduct?.shippingCost ?? 0;
    if (value !== "") {
      const candidate = { ...skuInputs, [field]: value };
      const currentMetrics = computeMerchantMetrics(skuInputs, baseShipping);
      const nextMetrics = computeMerchantMetrics(candidate, baseShipping);
      const oldNum = parseFloat(skuInputs[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (nextMetrics.trueProfit < 0 && (currentMetrics.trueProfit >= 0 || worsensProfit)) {
        setMerchantCostErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.trueProfit >= 0) {
        setMerchantCostErrors({});
      } else {
        setMerchantCostErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setMerchantCostErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }

    setSkuInputs((prev) => ({ ...prev, [field]: value }));
  };

  // Live Inspector Calculation: Merchant
  const calc = useMemo(() => {
    const {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      retRate,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    } = computeMerchantMetrics(skuInputs, selectedProduct?.shippingCost);

    let riskLevel = "low";
    if (trueProfit <= 0 || hiddenRatio > 25) {
      riskLevel = "critical";
    } else if (hiddenRatio >= 15 || trueMargin < 15) {
      riskLevel = "moderate";
    }

    const pct = (val) => (price > 0 ? ((val / price) * 100).toFixed(1) : "0");

    const diagnosticAlerts = [];
    if (shipDeficit > 0 && price > 0 && (shipDeficit / price) >= 0.08) {
      diagnosticAlerts.push(
        `Shipping Deficit Leak: Carrier cost exceeds shipping charged by $${shipDeficit.toFixed(2)} (${pct(shipDeficit)}% of price). Subsidized shipping eats unit profit.`
      );
    }
    if (packagingAndHandling > 0 && price > 0 && (packagingAndHandling / price) >= 0.06) {
      diagnosticAlerts.push(
        `Packaging & Handling Drain: Materials ($${pkg.toFixed(2)}) + packing labor ($${labor.toFixed(2)}) absorb $${packagingAndHandling.toFixed(2)} per order.`
      );
    }
    if (adSpend > 0 && price > 0 && (adSpend / price) >= 0.15) {
      diagnosticAlerts.push(
        `High Customer Acquisition Cost (CAC): Ad spend of $${adSpend.toFixed(2)} (${pct(adSpend)}% of price) leaves very little cushion for fulfillment.`
      );
    }
    if (discount > 0 && price > 0 && (discount / price) >= 0.10) {
      diagnosticAlerts.push(
        `Promotional Discount Drain: Discounts reduce price by $${discount.toFixed(2)} (${pct(discount)}%) before operational overhead is settled.`
      );
    }
    if (returnLoss > 0 && price > 0 && (returnLoss / price) >= 0.03) {
      diagnosticAlerts.push(
        `Return Loss Amortization: Restocking and returns quietly siphon $${returnLoss.toFixed(2)} per unit at ${(retRate * 100).toFixed(0)}% return rate.`
      );
    }

    return {
      price,
      cogs,
      apparentProfit: Number(apparentProfit.toFixed(2)),
      apparentMarginPercent: Number(apparentMarginPercent.toFixed(1)),
      pkg,
      labor,
      packagingAndHandling: Number(packagingAndHandling.toFixed(2)),
      shipDeficit,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      adSpend,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalHidden: Number(totalHidden.toFixed(2)),
      totalLoaded: Number(totalLoaded.toFixed(2)),
      trueProfit: Number(trueProfit.toFixed(2)),
      trueMargin: Number(trueMargin.toFixed(1)),
      hiddenRatio: Number(hiddenRatio.toFixed(1)),
      profitErosion: Number(profitErosion.toFixed(1)),
      riskLevel,
      pct,
      diagnosticAlerts,
    };
  }, [skuInputs, selectedProduct, computeMerchantMetrics]);

  // Catalog Filters: Merchant Section
  const [searchTerm, setSearchTerm] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");

  const filteredCatalog = useMemo(() => {
    return merchantList.filter((p) => {
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        p.sku.toLowerCase().includes(searchTerm.toLowerCase());
      const matchRisk = riskFilter === "all" || p.riskLevel === riskFilter;
      return matchSearch && matchRisk;
    });
  }, [merchantList, searchTerm, riskFilter]);

  const merchantPagination = usePagination(applyProductLimit(filteredCatalog, planLimits.productLimit));

  // Dynamic Metrics across Merchant Catalog
  const summaryMetrics = useMemo(() => {
    let totalHidden = 0;
    let totalApparentProfit = 0;
    let totalTrueProfit = 0;
    let totalRevenue = 0;
    let critical = 0;
    let moderate = 0;
    let low = 0;
    let shipTotal = 0;
    let pkgTotal = 0;
    let gwTotal = 0;
    let adTotal = 0;
    let discountTotal = 0;
    let retTotal = 0;

    merchantList.forEach((p) => {
      totalRevenue += p.salePrice;
      totalApparentProfit += p.apparentProfit;
      totalTrueProfit += p.trueNetProfit;
      totalHidden += p.totalHiddenCost;
      shipTotal += p.carrierDeficit;
      pkgTotal += p.packagingCost + p.handlingLabor;
      gwTotal += p.gatewayFee;
      adTotal += p.adSpendPerUnit || 0;
      discountTotal += p.discountPerUnit || 0;
      retTotal += p.amortizedReturnLoss;

      if (p.riskLevel === "critical") critical++;
      else if (p.riskLevel === "moderate") moderate++;
      else low++;
    });

    const avgHidden = merchantList.length > 0 ? Number((totalHidden / merchantList.length).toFixed(2)) : 0;
    const avgApparentMargin = totalRevenue > 0 ? Number(((totalApparentProfit / totalRevenue) * 100).toFixed(1)) : 0;
    const avgTrueMargin = totalRevenue > 0 ? Number(((totalTrueProfit / totalRevenue) * 100).toFixed(1)) : 0;
    const profitErosion = totalApparentProfit > 0 ? Number(((totalHidden / totalApparentProfit) * 100).toFixed(1)) : 0;

    const culprits = [
      { name: "Shipping Deficit", total: shipTotal },
      { name: "Packaging & Labor", total: pkgTotal },
      { name: "Payment Processor Fees", total: gwTotal },
      { name: "Advertising (CAC)", total: adTotal },
      { name: "Discounts & Promo", total: discountTotal },
      { name: "Return Losses", total: retTotal },
    ].sort((a, b) => b.total - a.total);

    const largest = culprits[0] || { name: "Shipping Deficit", total: 0 };
    const largestPct = totalHidden > 0 ? Number(((largest.total / totalHidden) * 100).toFixed(0)) : 0;

    return {
      totalCatalog: merchantList.length,
      totalHiddenDrain: Number(totalHidden.toFixed(2)),
      avgHiddenPerUnit: avgHidden,
      avgApparentMargin,
      avgTrueMargin,
      profitErosion,
      criticalCount: critical,
      moderateCount: moderate,
      lowCount: low,
      largestCulprit: `${largest.name} (${largestPct}%)`,
    };
  }, [merchantList]);

  // Save SKU fee override: Merchant
  const handleSaveSkuOverride = () => {
    if (!selectedProduct?.productId) return;

    const form = new FormData();
    form.append("intent", "save-sku-override");
    form.append("productId", selectedProduct.productId);
    form.append("packagingCost", skuInputs.packagingCost);
    form.append("handlingLabor", skuInputs.handlingLabor);
    form.append("carrierDeficit", skuInputs.carrierDeficit);
    form.append("gatewayRate", skuInputs.gatewayRate);
    form.append("gatewayFixed", skuInputs.gatewayFixed);
    form.append("returnRate", skuInputs.returnRate);
    form.append("returnCost", skuInputs.returnCost);

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(`Saved hidden cost configuration for ${selectedProduct.title}!`);
    }
  };

  // Mark Merchant Timing "Over": save Start Time & End Time and open duration summary
  const handleMerchantOverTiming = () => {
    if (!selectedProduct?.productId) return;
    const endTime = new Date().toISOString();
    if (!selectedProduct?.productId) return;
    const key = `${selectedProduct.productId}::${selectedProduct.variantId || ""}`;
    const listRec = merchantList.find((p) => p.productId === selectedProduct.productId) || selectedProduct;
    const sessions = Array.isArray(listRec?.merchantTimingSessions) ? listRec.merchantTimingSessions : [];
    const lastSession = sessions[sessions.length - 1];
    const startTime =
      listRec?.merchantLastSavedAt ||
      lastSession?.endTime ||
      endTime;

    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const durationMs = !Number.isNaN(startMs) ? Math.max(0, endMs - startMs) : 0;

    const history = Array.isArray(listRec?.merchantSavedHistory) ? listRec.merchantSavedHistory : [];
    const startSnap = history.find((h) => h.savedAt === startTime) || history[0];
    const startProfit = Math.max(0, Number(startSnap?.netProfit ?? listRec?.trueNetProfit ?? listRec?.apparentProfit ?? calc.trueProfit));
    const startMargin = Math.max(0, Number(startSnap?.netMarginPercent ?? listRec?.trueMarginPercent ?? listRec?.apparentMarginPercent ?? calc.trueMargin));
    const endProfit = Math.max(0, calc.trueProfit);
    const endMargin = Math.max(0, calc.trueMargin);
    const rawStockOnHand = startSnap?.stockOnHand ?? listRec?.stockOnHand ?? selectedProduct?.stockOnHand;
    const parsedStockOnHand = Number(rawStockOnHand);
    const stockOnHand =
      rawStockOnHand !== undefined &&
        rawStockOnHand !== null &&
        rawStockOnHand !== "" &&
        Number.isFinite(parsedStockOnHand)
        ? parsedStockOnHand
        : null;
    const startTrueNetProfit = Number(startSnap?.trueNetProfit ?? listRec?.trueNetProfit ?? startProfit);
    const startTotalProfit =
      stockOnHand === null ? null : Number((startTrueNetProfit * stockOnHand).toFixed(2));
    const endTotalProfit =
      stockOnHand === null ? null : Number((calc.trueProfit * stockOnHand).toFixed(2));

    const sessionPayload = {
      startTime,
      endTime,
      durationMs,
      startProfit,
      startMargin,
      endProfit,
      endMargin,
      startStockOnHand: stockOnHand,
      endStockOnHand: stockOnHand,
      startTotalProfit,
      endTotalProfit,
      salePrice: calc.price,
      totalDeductions: calc.totalLoaded,
      status: endProfit <= 0 ? "losing" : endMargin < 15 ? "warning" : "healthy",
    };

    const nextSessions = [...sessions, sessionPayload].slice(-50);
    setMerchantList((prev) =>
      prev.map((p) =>
        p.productId === selectedProduct.productId ? { ...p, merchantTimingSessions: nextSessions } : p
      )
    );
    setSelectedProduct((prev) => (prev ? { ...prev, merchantTimingSessions: nextSessions } : prev));
    writeLocalTimingEntry(key, { merchantTimingSessions: nextSessions });

    const form = new FormData();
    form.append("intent", "over-timing");
    form.append("saveTarget", "merchant");
    form.append("productId", selectedProduct.productId);
    form.append("variantId", selectedProduct.variantId || "");
    form.append("title", selectedProduct.title || "Product");
    form.append("salePrice", String(calc.price));
    form.append("cogs", String(calc.cogs));
    form.append("shippingCost", String(selectedProduct.shippingCost || 0));
    form.append("timingSession", JSON.stringify(sessionPayload));
    fetcher.submit(form, { method: "POST" });

    setNowMs(Date.now());
    setTimingOverviewModal({ open: true, section: "merchant", session: sessionPayload });
    if (shopify?.toast) {
      shopify.toast.show(`Saved timing session (${formatDuration(durationMs)}) for ${selectedProduct.title}`);
    }
  };

  // Save Store Defaults
  const handleSaveStoreDefaults = () => {
    const form = new FormData();
    form.append("intent", "save-settings");
    form.append("defaultPackagingCost", settingsForm.defaultPackagingCost);
    form.append("defaultHandlingLabor", settingsForm.defaultHandlingLabor);
    form.append("defaultCarrierDeficit", settingsForm.defaultCarrierDeficit);
    form.append("defaultGatewayRate", settingsForm.defaultGatewayRate);
    form.append("defaultGatewayFixed", settingsForm.defaultGatewayFixed);
    form.append("defaultReturnRate", settingsForm.defaultReturnRate);
    form.append("defaultReturnProcessingCost", settingsForm.defaultReturnProcessingCost);

    fetcher.submit(form, { method: "POST" });
    setIsSettingsModalOpen(false);

    if (shopify?.toast) {
      shopify.toast.show("Store-wide hidden cost defaults updated!");
    }
  };

  // =========================================================================
  // STATE: SECTION 2 (COMPETITOR STORE PRODUCTS)
  // =========================================================================
  const [selectedCompetitorProduct, setSelectedCompetitorProduct] = useState(
    competitorCatalog[0] || {
      productId: "",
      title: "No Competitor Product Configured",
      competitorStore: "Competitor Store",
      merchantTitle: "N/A",
      merchantSku: "N/A",
      sku: "COMP-SKU",
      imageUrl: "",
      salePrice: 48,
      cogs: 17,
      shippingCost: 0,
      packagingCost: 1.80,
      handlingLabor: 1.20,
      carrierDeficit: 0,
      gatewayFee: 1.69,
      paymentGatewayRate: 0.029,
      paymentGatewayFixed: 0.30,
      adSpendPerUnit: 0,
      discountPerUnit: 0,
      returnRate: 0.05,
      returnCostPerUnit: 15.0,
      amortizedReturnLoss: 0.90,
    }
  );

  const [competitorSkuInputs, setCompetitorSkuInputs] = useState(() => ({
    salePrice: String(selectedCompetitorProduct?.salePrice ?? 48),
    cogs: String(selectedCompetitorProduct?.cogs ?? 17),
    packagingCost: String(selectedCompetitorProduct?.packagingCost ?? 1.80),
    handlingLabor: String(selectedCompetitorProduct?.handlingLabor ?? 1.20),
    carrierDeficit: String(selectedCompetitorProduct?.carrierDeficit ?? 0),
    gatewayRate: String(selectedCompetitorProduct?.paymentGatewayRate ?? 0.029),
    gatewayFixed: String(selectedCompetitorProduct?.paymentGatewayFixed ?? 0.30),
    adSpendPerUnit: String(selectedCompetitorProduct?.adSpendPerUnit ?? 0),
    discountPerUnit: String(selectedCompetitorProduct?.discountPerUnit ?? 0),
    returnRate: String(selectedCompetitorProduct?.returnRate ?? 0.05),
    returnCost: String(selectedCompetitorProduct?.returnCostPerUnit ?? 15.00),
  }));
  const [competitorCostErrors, setCompetitorCostErrors] = useState({});

  const [isCompModalOpen, setIsCompModalOpen] = useState(false);
  const [compModalSearchQuery, setCompModalSearchQuery] = useState("");

  const filteredModalCompetitors = useMemo(() => {
    if (!compModalSearchQuery.trim()) return competitorList;
    return competitorList.filter(
      (c) =>
        c.title.toLowerCase().includes(compModalSearchQuery.toLowerCase()) ||
        c.competitorStore.toLowerCase().includes(compModalSearchQuery.toLowerCase()) ||
        c.merchantTitle.toLowerCase().includes(compModalSearchQuery.toLowerCase()) ||
        (c.sku && c.sku.toLowerCase().includes(compModalSearchQuery.toLowerCase()))
    );
  }, [competitorList, compModalSearchQuery]);

  const modalCollectionsPagination = usePagination(filteredModalCollections);
  const modalProductsPagination = usePagination(filteredModalProducts);
  const modalCompetitorsPagination = usePagination(filteredModalCompetitors);

  const handleSelectCompetitorProduct = (prod) => {
    setSelectedCompetitorProduct(prod);
    setCompetitorCostErrors({});
    setCompetitorSkuInputs({
      salePrice: String(prod.salePrice ?? 48),
      cogs: String(prod.cogs ?? 17),
      packagingCost: String(prod.packagingCost ?? 1.80),
      handlingLabor: String(prod.handlingLabor ?? 1.20),
      carrierDeficit: String(prod.carrierDeficit ?? 0),
      gatewayRate: String(prod.paymentGatewayRate ?? 0.029),
      gatewayFixed: String(prod.paymentGatewayFixed ?? 0.30),
      adSpendPerUnit: String(prod.adSpendPerUnit ?? 0),
      discountPerUnit: String(prod.discountPerUnit ?? 0),
      returnRate: String(prod.returnRate ?? 0.05),
      returnCost: String(prod.returnCostPerUnit ?? 15.00),
      leakageGatewayFee: String(prod.leakageGatewayFee ?? 0),
      leakageReturnLoss: String(prod.leakageReturnLoss ?? 0),
    });
    setTimeout(() => {
      const el = document.getElementById("competitor-inspector-card");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
  };

  const computeCompetitorMetrics = useCallback((rawInputs, baseShippingVal) => {
    const parseNonNeg = (val) => {
      const n = parseFloat(val);
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    };
    const price = parseNonNeg(rawInputs.salePrice);
    const cogs = parseNonNeg(rawInputs.cogs);
    const pkg = parseNonNeg(rawInputs.packagingCost);
    const labor = parseNonNeg(rawInputs.handlingLabor);
    const shipDeficit = parseNonNeg(rawInputs.carrierDeficit);
    const gwRate = parseNonNeg(rawInputs.gatewayRate);
    const gwFixed = parseNonNeg(rawInputs.gatewayFixed);
    const adSpend = parseNonNeg(rawInputs.adSpendPerUnit);
    const discount = parseNonNeg(rawInputs.discountPerUnit);
    const retRate = parseNonNeg(rawInputs.returnRate);
    const retFee = parseNonNeg(rawInputs.returnCost);
    const leakageGwFee = parseNonNeg(rawInputs.leakageGatewayFee);
    const leakageRetLoss = parseNonNeg(rawInputs.leakageReturnLoss);

    const baseShipping = Number(baseShippingVal ?? 0);
    const gatewayFee = (price > 0 ? (price * gwRate) + gwFixed : 0) + leakageGwFee;
    const returnLoss = (retRate * retFee) + leakageRetLoss;
    const packagingAndHandling = pkg + labor;

    const apparentProfit = price - cogs - baseShipping - gatewayFee - adSpend - discount - returnLoss;
    const apparentMarginPercent = price > 0 ? (apparentProfit / price) * 100 : 0;

    const totalHidden = packagingAndHandling + shipDeficit;
    const totalLoaded = cogs + baseShipping + gatewayFee + adSpend + discount + returnLoss + totalHidden;
    const trueProfit = apparentProfit - totalHidden;
    const trueMargin = price > 0 ? (trueProfit / price) * 100 : 0;
    const hiddenRatio = price > 0 ? (totalHidden / price) * 100 : 0;
    const profitErosion = apparentProfit > 0 ? Math.min(100, Math.max(0, (totalHidden / apparentProfit) * 100)) : 100;

    return {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    };
  }, []);

  const handleCompetitorInputChange = (field, value) => {
    const baseShipping = selectedCompetitorProduct?.shippingCost ?? 0;
    if (value !== "") {
      const candidate = { ...competitorSkuInputs, [field]: value };
      const currentMetrics = computeCompetitorMetrics(competitorSkuInputs, baseShipping);
      const nextMetrics = computeCompetitorMetrics(candidate, baseShipping);
      const oldNum = parseFloat(competitorSkuInputs[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (
        field !== "salePrice" &&
        nextMetrics.trueProfit < 0 &&
        (currentMetrics.trueProfit >= 0 || worsensProfit)
      ) {
        setCompetitorCostErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.trueProfit >= 0) {
        setCompetitorCostErrors({});
      } else {
        setCompetitorCostErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setCompetitorCostErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }

    setCompetitorSkuInputs((prev) => ({ ...prev, [field]: value }));
  };

  // Live Inspector Calculation: Competitor
  const competitorCalc = useMemo(() => {
    const {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    } = computeCompetitorMetrics(competitorSkuInputs, selectedCompetitorProduct?.shippingCost);

    let riskLevel = "low";
    if (trueProfit <= 0 || hiddenRatio > 25) {
      riskLevel = "critical";
    } else if (hiddenRatio >= 15 || trueMargin < 15) {
      riskLevel = "moderate";
    }

    const pct = (val) => (price > 0 ? ((val / price) * 100).toFixed(1) : "0");

    const diagnosticAlerts = [];
    if (shipDeficit > 0 && price > 0 && (shipDeficit / price) >= 0.08) {
      diagnosticAlerts.push(
        `Competitor Shipping Subsidization: Carrier fee deficit of $${shipDeficit.toFixed(2)} (${pct(shipDeficit)}% of price) reduces rival's real pocket margin.`
      );
    }
    if (packagingAndHandling > 0 && price > 0 && (packagingAndHandling / price) >= 0.06) {
      diagnosticAlerts.push(
        `Competitor Packaging & Labor: Box overhead ($${pkg.toFixed(2)}) + labor ($${labor.toFixed(2)}) absorbs $${packagingAndHandling.toFixed(2)} per order.`
      );
    }
    if (adSpend > 0 && price > 0 && (adSpend / price) >= 0.15) {
      diagnosticAlerts.push(
        `Competitor Acquisition Burden: Ad CAC of $${adSpend.toFixed(2)} (${pct(adSpend)}% of price) eats into their unit profit cushion.`
      );
    }
    if (returnLoss > 0 && price > 0 && (returnLoss / price) >= 0.03) {
      diagnosticAlerts.push(
        `Competitor Return Loss: Return and restocking attrition drains $${returnLoss.toFixed(2)} per sold unit.`
      );
    }

    return {
      price,
      cogs,
      apparentProfit: Number(apparentProfit.toFixed(2)),
      apparentMarginPercent: Number(apparentMarginPercent.toFixed(1)),
      pkg,
      labor,
      packagingAndHandling: Number(packagingAndHandling.toFixed(2)),
      shipDeficit,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      adSpend,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalHidden: Number(totalHidden.toFixed(2)),
      totalLoaded: Number(totalLoaded.toFixed(2)),
      trueProfit: Number(trueProfit.toFixed(2)),
      trueMargin: Number(trueMargin.toFixed(1)),
      hiddenRatio: Number(hiddenRatio.toFixed(1)),
      profitErosion: Number(profitErosion.toFixed(1)),
      riskLevel,
      pct,
      diagnosticAlerts,
    };
  }, [competitorSkuInputs, computeCompetitorMetrics, selectedCompetitorProduct?.shippingCost]);

  // Catalog Filters: Competitor Section
  const [competitorSearchTerm, setCompetitorSearchTerm] = useState("");
  const [competitorRiskFilter, setCompetitorRiskFilter] = useState("all");

  const filteredCompetitorCatalog = useMemo(() => {
    return competitorList.filter((c) => {
      const matchSearch =
        c.title.toLowerCase().includes(competitorSearchTerm.toLowerCase()) ||
        c.competitorStore.toLowerCase().includes(competitorSearchTerm.toLowerCase()) ||
        c.merchantTitle.toLowerCase().includes(competitorSearchTerm.toLowerCase()) ||
        c.sku.toLowerCase().includes(competitorSearchTerm.toLowerCase());
      const matchRisk = competitorRiskFilter === "all" || c.riskLevel === competitorRiskFilter;
      return matchSearch && matchRisk;
    });
  }, [competitorList, competitorSearchTerm, competitorRiskFilter]);

  const competitorPagination = usePagination(applyProductLimit(filteredCompetitorCatalog, planLimits.productLimit));

  // Dynamic Metrics across Competitor Catalog
  const competitorSummaryMetrics = useMemo(() => {
    let totalHidden = 0;
    let totalApparentProfit = 0;
    let totalTrueProfit = 0;
    let totalRevenue = 0;
    let critical = 0;
    let moderate = 0;
    let low = 0;
    let shipTotal = 0;
    let pkgTotal = 0;
    let gwTotal = 0;
    let adTotal = 0;
    let discountTotal = 0;
    let retTotal = 0;

    competitorList.forEach((c) => {
      totalRevenue += c.salePrice;
      totalApparentProfit += c.apparentProfit;
      totalTrueProfit += c.trueNetProfit;
      totalHidden += c.totalHiddenCost;
      shipTotal += c.carrierDeficit;
      pkgTotal += c.packagingCost + c.handlingLabor;
      gwTotal += c.gatewayFee;
      adTotal += c.adSpendPerUnit || 0;
      discountTotal += c.discountPerUnit || 0;
      retTotal += c.amortizedReturnLoss;

      if (c.riskLevel === "critical") critical++;
      else if (c.riskLevel === "moderate") moderate++;
      else low++;
    });

    const avgHidden = competitorList.length > 0 ? Number((totalHidden / competitorList.length).toFixed(2)) : 0;
    const avgApparentMargin = totalRevenue > 0 ? Number(((totalApparentProfit / totalRevenue) * 100).toFixed(1)) : 0;
    const avgTrueMargin = totalRevenue > 0 ? Number(((totalTrueProfit / totalRevenue) * 100).toFixed(1)) : 0;
    const profitErosion = totalApparentProfit > 0 ? Number(((totalHidden / totalApparentProfit) * 100).toFixed(1)) : 0;

    const culprits = [
      { name: "Shipping Deficit", total: shipTotal },
      { name: "Packaging & Labor", total: pkgTotal },
      { name: "Payment Processor Fees", total: gwTotal },
      { name: "Advertising (CAC)", total: adTotal },
      { name: "Discounts & Promo", total: discountTotal },
      { name: "Return Losses", total: retTotal },
    ].sort((a, b) => b.total - a.total);

    const largest = culprits[0] || { name: "Shipping Deficit", total: 0 };
    const largestPct = totalHidden > 0 ? Number(((largest.total / totalHidden) * 100).toFixed(0)) : 0;

    return {
      totalCatalog: competitorList.length,
      totalHiddenDrain: Number(totalHidden.toFixed(2)),
      avgHiddenPerUnit: avgHidden,
      avgApparentMargin,
      avgTrueMargin,
      profitErosion,
      criticalCount: critical,
      moderateCount: moderate,
      lowCount: low,
      largestCulprit: `${largest.name} (${largestPct}%)`,
    };
  }, [competitorList]);

  // =========================================================================
  // SECTION 3: COMPARISON PRODUCT CALCULATION STATE & ARBITRAGE ENGINE
  // =========================================================================
  const [comparisonMerchantProductId, setComparisonMerchantProductId] = useState(
    () => merchantList[0]?.productId || ""
  );
  const [comparisonCompetitorProductId, setComparisonCompetitorProductId] = useState(
    () => competitorList[0]?.productId || ""
  );
  const [comparisonSearchTerm, setComparisonSearchTerm] = useState("");
  const [comparisonRiskFilter, setComparisonRiskFilter] = useState("all");

  useEffect(() => {
    if (!comparisonMerchantProductId && merchantList.length > 0) {
      setComparisonMerchantProductId(merchantList[0].productId);
    }
  }, [merchantList, comparisonMerchantProductId]);

  useEffect(() => {
    if (!comparisonCompetitorProductId && competitorList.length > 0) {
      setComparisonCompetitorProductId(competitorList[0].productId);
    }
  }, [competitorList, comparisonCompetitorProductId]);

  const selectedComparisonMerchant = useMemo(() => {
    return (
      merchantList.find((p) => p.productId === comparisonMerchantProductId) ||
      merchantList[0] ||
      null
    );
  }, [merchantList, comparisonMerchantProductId]);

  const selectedComparisonCompetitor = useMemo(() => {
    return (
      competitorList.find((c) => c.productId === comparisonCompetitorProductId) ||
      competitorList[0] ||
      null
    );
  }, [competitorList, comparisonCompetitorProductId]);

  const comparisonArbitrage = useMemo(() => {
    const m = selectedComparisonMerchant;
    const c = selectedComparisonCompetitor;
    const mPrice = Number(m?.salePrice || 0);
    const cPrice = Number(c?.salePrice || 0);
    const mHidden = Number(m?.totalHiddenCost || 0);
    const cHidden = Number(c?.totalHiddenCost || 0);
    const mTrueProfit = Number(m?.trueNetProfit || 0);
    const cTrueProfit = Number(c?.trueNetProfit || 0);
    const mTrueMargin = Number(m?.trueMarginPercent || 0);
    const cTrueMargin = Number(c?.trueMarginPercent || 0);

    const priceDiff = Number((mPrice - cPrice).toFixed(2));
    const hiddenDrainDiff = Number((mHidden - cHidden).toFixed(2));
    const profitEdge = Number((mTrueProfit - cTrueProfit).toFixed(2));
    const marginDiff = Number((mTrueMargin - cTrueMargin).toFixed(1));

    let verdict = "Select both a Merchant Own Store product and a Competitor Store product to run a head-to-head hidden cost arbitrage audit.";
    if (m && c) {
      if (cTrueProfit <= 0 && mTrueProfit > 0) {
        verdict = `${c.competitorStore} is priced $${Math.abs(priceDiff).toFixed(2)} ${priceDiff > 0 ? "lower" : "higher"}, but their $${cHidden.toFixed(2)} hidden cost drain leaves them losing $${Math.abs(cTrueProfit).toFixed(2)}/unit (${cTrueMargin.toFixed(1)}% true net). Hold your price — do not price-match a bleeding rival!`;
      } else if (hiddenDrainDiff > 1) {
        verdict = `Your store carries $${hiddenDrainDiff.toFixed(2)} more hidden cost drain per unit ($${mHidden.toFixed(2)} vs $${cHidden.toFixed(2)}). Trimming your packaging, shipping deficit, or ad CAC would recover $${hiddenDrainDiff.toFixed(2)}/unit in true net profit.`;
      } else if (profitEdge > 0) {
        verdict = `You hold a +$${profitEdge.toFixed(2)}/unit true net profit advantage (${marginDiff >= 0 ? "+" : ""}${marginDiff.toFixed(1)}% margin) with $${Math.abs(hiddenDrainDiff).toFixed(2)} ${hiddenDrainDiff <= 0 ? "lower" : "higher"} hidden drain than ${c.competitorStore}.`;
      } else {
        verdict = `${c.competitorStore} nets $${Math.abs(profitEdge).toFixed(2)}/unit more true profit (${Math.abs(marginDiff).toFixed(1)}% higher true margin). Audit your top hidden cost culprits in Section 1 to close the gap.`;
      }
    }

    return {
      mPrice,
      cPrice,
      mHidden,
      cHidden,
      mTrueProfit,
      cTrueProfit,
      mTrueMargin,
      cTrueMargin,
      priceDiff,
      hiddenDrainDiff,
      profitEdge,
      marginDiff,
      verdict,
    };
  }, [selectedComparisonMerchant, selectedComparisonCompetitor]);

  const pairedComparisonList = useMemo(() => {
    return competitorList.map((c) => {
      const matchedMerchant =
        merchantList.find((m) => m.productId === c.originalProductId) ||
        merchantList.find((m) => m.sku && c.merchantSku && m.sku === c.merchantSku) ||
        merchantList[0] ||
        null;

      const mPrice = Number(matchedMerchant?.salePrice || 0);
      const mHidden = Number(matchedMerchant?.totalHiddenCost || 0);
      const mTrueProfit = Number(matchedMerchant?.trueNetProfit || 0);
      const mTrueMargin = Number(matchedMerchant?.trueMarginPercent || 0);

      const cPrice = Number(c.salePrice || 0);
      const cHidden = Number(c.totalHiddenCost || 0);
      const cTrueProfit = Number(c.trueNetProfit || 0);
      const cTrueMargin = Number(c.trueMarginPercent || 0);

      const priceDiff = Number((mPrice - cPrice).toFixed(2));
      const hiddenGap = Number((mHidden - cHidden).toFixed(2));
      const profitEdge = Number((mTrueProfit - cTrueProfit).toFixed(2));
      const marginDiff = Number((mTrueMargin - cTrueMargin).toFixed(1));
      const worstRisk =
        matchedMerchant?.riskLevel === "critical" || c.riskLevel === "critical"
          ? "critical"
          : matchedMerchant?.riskLevel === "moderate" || c.riskLevel === "moderate"
            ? "moderate"
            : "low";

      return {
        id: `${matchedMerchant?.productId || "none"}__${c.productId}`,
        merchant: matchedMerchant,
        competitor: c,
        mPrice,
        cPrice,
        mHidden,
        cHidden,
        mTrueProfit,
        cTrueProfit,
        mTrueMargin,
        cTrueMargin,
        priceDiff,
        hiddenGap,
        profitEdge,
        marginDiff,
        riskLevel: worstRisk,
      };
    });
  }, [merchantList, competitorList]);

  const filteredComparisonList = useMemo(() => {
    const q = comparisonSearchTerm.trim().toLowerCase();
    return pairedComparisonList.filter((row) => {
      const matchSearch =
        !q ||
        (row.merchant?.title || "").toLowerCase().includes(q) ||
        (row.merchant?.sku || "").toLowerCase().includes(q) ||
        (row.competitor?.title || "").toLowerCase().includes(q) ||
        (row.competitor?.competitorStore || "").toLowerCase().includes(q);
      const matchRisk = comparisonRiskFilter === "all" || row.riskLevel === comparisonRiskFilter;
      return matchSearch && matchRisk;
    });
  }, [pairedComparisonList, comparisonSearchTerm, comparisonRiskFilter]);

  const comparisonPagination = usePagination(applyProductLimit(filteredComparisonList, planLimits.productLimit));

  const comparisonSummaryMetrics = useMemo(() => {
    const count = pairedComparisonList.length;
    const avgHiddenGap =
      count > 0
        ? Number((pairedComparisonList.reduce((acc, r) => acc + r.hiddenGap, 0) / count).toFixed(2))
        : 0;
    const avgProfitEdge =
      count > 0
        ? Number((pairedComparisonList.reduce((acc, r) => acc + r.profitEdge, 0) / count).toFixed(2))
        : 0;
    const merchantWins = pairedComparisonList.filter((r) => r.profitEdge >= 0).length;
    const rivalBleeding = pairedComparisonList.filter((r) => r.cTrueProfit <= 0).length;
    return {
      count,
      avgHiddenGap,
      avgProfitEdge,
      merchantWins,
      rivalBleeding,
    };
  }, [pairedComparisonList]);

  // Real-Time Store Hidden Costs & Profit Audit (Actual Synced Orders + SKU Hidden Cost Profiles)
  const [rtCostModalItem, setRtCostModalItem] = useState(null);
  const [rtCostErrors, setRtCostErrors] = useState({});
  const [rtCostForm, setRtCostForm] = useState({
    salePrice: "0",
    cogs: "0",
    shippingCost: "0",
    packagingCost: "1.80",
    handlingLabor: "1.20",
    carrierDeficit: "0",
    gatewayRate: "0.029",
    gatewayFixed: "0.30",
    adSpendPerUnit: "0",
    discountPerUnit: "0",
    returnRate: "0.05",
    returnCost: "15.00",
  });

  const computeRtCostProfit = (form) => {
    const price = Math.max(0, parseFloat(form.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(form.cogs) || 0);
    const shippingCost = Math.max(0, parseFloat(form.shippingCost) || 0);
    const pkg = Math.max(0, parseFloat(form.packagingCost) || 0);
    const labor = Math.max(0, parseFloat(form.handlingLabor) || 0);
    const carrierDeficit = Math.max(0, parseFloat(form.carrierDeficit) || 0);
    const gwRate = Math.max(0, parseFloat(form.gatewayRate) || 0);
    const gwFixed = Math.max(0, parseFloat(form.gatewayFixed) || 0);
    const adSpend = Math.max(0, parseFloat(form.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(form.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(form.returnRate) || 0);
    const retCost = Math.max(0, parseFloat(form.returnCost) || 0);
    const gatewayFee = price > 0 ? price * gwRate + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const totalCost = cogs + shippingCost + pkg + labor + carrierDeficit + gatewayFee + adSpend + discount + returnLoss;
    return price - totalCost;
  };

  const handleRtCostInputChange = (field, value) => {
    if (value !== "") {
      const candidate = { ...rtCostForm, [field]: value };
      const currentProfit = computeRtCostProfit(rtCostForm);
      const nextProfit = computeRtCostProfit(candidate);
      const oldNum = parseFloat(rtCostForm[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (
        field !== "salePrice" &&
        nextProfit < 0 &&
        (currentProfit >= 0 || worsensProfit)
      ) {
        setRtCostErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextProfit >= 0) {
        setRtCostErrors({});
      } else if (field === "salePrice") {
        setRtCostErrors((prev) => ({
          ...prev,
          salePrice: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
      } else {
        setRtCostErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setRtCostErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }

    setRtCostForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleOpenRtCostModal = (item) => {
    setRtCostErrors({});
    setRtCostModalItem(item);
    setRtCostForm({
      salePrice: String(Number(item.avgSellingPrice || 0).toFixed(2)),
      cogs: "0",
      shippingCost: "0",
      packagingCost: String(settingsForm.defaultPackagingCost || "1.80"),
      handlingLabor: String(settingsForm.defaultHandlingLabor || "1.20"),
      carrierDeficit: String(settingsForm.defaultCarrierDeficit || "0"),
      gatewayRate: String(settingsForm.defaultGatewayRate || "0.029"),
      gatewayFixed: String(settingsForm.defaultGatewayFixed || "0.30"),
      adSpendPerUnit: "0",
      discountPerUnit: "0",
      returnRate: String(settingsForm.defaultReturnRate || "0.05"),
      returnCost: String(settingsForm.defaultReturnProcessingCost || "15.00"),
    });
  };

  const handleSaveRtProductCosts = () => {
    if (!rtCostModalItem) return;
    const form = new FormData();
    form.append("intent", "save-rt-product-costs");
    form.append("productId", rtCostModalItem.productId || "");
    form.append("variantId", rtCostModalItem.variantId || "");
    form.append("variantTitle", rtCostModalItem.variantTitle || "");
    form.append("title", rtCostModalItem.title || "Untitled Product");
    form.append("sku", rtCostModalItem.sku || "");
    form.append("salePrice", rtCostForm.salePrice);
    form.append("cogs", rtCostForm.cogs);
    form.append("shippingCost", rtCostForm.shippingCost);
    form.append("packagingCost", rtCostForm.packagingCost);
    form.append("handlingLabor", rtCostForm.handlingLabor);
    form.append("carrierDeficit", rtCostForm.carrierDeficit);
    form.append("gatewayRate", rtCostForm.gatewayRate);
    form.append("gatewayFixed", rtCostForm.gatewayFixed);
    form.append("adSpendPerUnit", rtCostForm.adSpendPerUnit);
    form.append("discountPerUnit", rtCostForm.discountPerUnit);
    form.append("returnRate", rtCostForm.returnRate);
    form.append("returnCost", rtCostForm.returnCost);
    fetcher.submit(form, { method: "POST" });
    setRtCostModalItem(null);
    if (shopify?.toast) {
      shopify.toast.show(`Saved costs & hidden cost profile for ${rtCostModalItem.title}`);
    }
  };

  const handleSelectRealTimeProduct = (item) => {
    if (!item) return;
    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };
    const targetPid = normId(item.productId);
    const targetVid = normId(item.variantId);

    const matchedProfileMatchesVariant =
      item.matchedProfile &&
      (!targetVid || normId(item.matchedProfile.variantId) === targetVid);

    const matchedMerchant =
      (matchedProfileMatchesVariant ? item.matchedProfile : null) ||
      (targetVid
        ? merchantList.find(
          (m) =>
            normId(m.productId) === targetPid &&
            normId(m.variantId) === targetVid
        )
        : null) ||
      (!targetVid
        ? merchantList.find((m) => targetPid && normId(m.productId) === targetPid) ||
        merchantList.find((m) => m.sku && item.sku && m.sku === item.sku) ||
        merchantList.find((m) => m.title && item.title && m.title === item.title)
        : null);

    let targetProduct = matchedMerchant;
    if (!targetProduct) {
      const matchedShopify = (shopifyProducts || []).find(
        (sp) => targetPid && normId(sp.id) === targetPid
      );
      const matchedVariant =
        matchedShopify?.variants?.nodes?.find(
          (v) => targetVid && normId(v.id) === targetVid
        ) || matchedShopify?.variants?.nodes?.[0];

      targetProduct = {
        productId: matchedShopify?.id || (targetPid ? `gid://shopify/Product/${targetPid}` : `rt-${item.title || "item"}`),
        variantId: matchedVariant?.id || (targetVid ? `gid://shopify/ProductVariant/${targetVid}` : ""),
        variantTitle: item.variantTitle || (matchedVariant?.title && matchedVariant.title !== "Default Title" ? matchedVariant.title : ""),
        title: item.title || matchedShopify?.title || "Untitled Product",
        sku: item.sku || matchedVariant?.sku || "N/A",
        imageUrl: matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
        salePrice: Number(item.avgSellingPrice || matchedVariant?.price || 0),
        cogs: Number(item.unitCogs || matchedVariant?.inventoryItem?.unitCost?.amount || 0),
        shippingCost: Number(item.unitShippingCost || 0),
        packagingCost: parseFloat(settingsForm.defaultPackagingCost || "1.80") || 1.8,
        handlingLabor: parseFloat(settingsForm.defaultHandlingLabor || "1.20") || 1.2,
        carrierDeficit: parseFloat(settingsForm.defaultCarrierDeficit || "0") || 0,
        paymentGatewayRate: parseFloat(settingsForm.defaultGatewayRate || "0.029") || 0.029,
        paymentGatewayFixed: parseFloat(settingsForm.defaultGatewayFixed || "0.30") || 0.3,
        adSpendPerUnit: Number(item.unitAdSpend || 0),
        discountPerUnit: 0,
        returnRate: parseFloat(settingsForm.defaultReturnRate || "0.05") || 0.05,
        returnCostPerUnit: parseFloat(settingsForm.defaultReturnProcessingCost || "15.00") || 15,
      };
    }

    setSelectedSectionTab(0);
    handleSelectProduct(targetProduct);
  };

  const realTimeHiddenAudit = useMemo(() => {
    if (!realTimeProfit?.summary) return null;
    const s = realTimeProfit.summary;
    const breakdown = Array.isArray(realTimeProfit.productBreakdown) ? realTimeProfit.productBreakdown : [];
    const defaultPkg = parseFloat(settingsForm.defaultPackagingCost || 1.8) || 0;
    const defaultLabor = parseFloat(settingsForm.defaultHandlingLabor || 1.2) || 0;
    const defaultDeficit = parseFloat(settingsForm.defaultCarrierDeficit || 0) || 0;

    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };

    let totalPkgAndLabor = 0;
    let totalCarrierDeficit = 0;

    const enrichedBreakdown = breakdown.map((item) => {
      const targetPid = normId(item.productId);
      const targetVid = normId(item.variantId);
      const matched =
        merchantList.find(
          (m) =>
            normId(m.productId) === targetPid &&
            targetVid &&
            normId(m.variantId) === targetVid
        ) ||
        merchantList.find((m) => targetPid && normId(m.productId) === targetPid) ||
        merchantList.find((m) => m.sku && item.sku && m.sku === item.sku) ||
        merchantList.find((m) => m.title && item.title && m.title === item.title);
      const units = Number(item.unitsSold || 0);
      const pkgLaborPerUnit = matched
        ? Number(matched.packagingCost || 0) + Number(matched.handlingLabor || 0)
        : defaultPkg + defaultLabor;
      const deficitPerUnit = matched ? Number(matched.carrierDeficit || 0) : defaultDeficit;
      const itemPkgLabor = pkgLaborPerUnit * units;
      const itemDeficit = deficitPerUnit * units;

      totalPkgAndLabor += itemPkgLabor;
      totalCarrierDeficit += itemDeficit;

      const netSales = Number(item.netSales || 0);
      const baseNetProfit = Number(item.netProfit || 0);
      const baseTotalCost = Number(item.totalCost || 0);
      const itemExtraHidden = itemPkgLabor + itemDeficit;
      const itemTrueNetProfit = baseNetProfit - itemExtraHidden;
      const itemTrueMargin = netSales > 0 ? Number(((itemTrueNetProfit / netSales) * 100).toFixed(1)) : 0;
      const itemTotalHidden = Math.max(0, netSales - itemTrueNetProfit - (Number(item.cogs || 0) > 0 ? Number(item.cogs) * units : 0));

      return {
        ...item,
        matchedProfile: matched || null,
        itemPkgLabor: Number(itemPkgLabor.toFixed(2)),
        itemDeficit: Number(itemDeficit.toFixed(2)),
        itemExtraHidden: Number(itemExtraHidden.toFixed(2)),
        itemAllCosts: Number((baseTotalCost + itemExtraHidden).toFixed(2)),
        itemTrueNetProfit: Number(itemTrueNetProfit.toFixed(2)),
        itemTrueMargin,
        itemTotalHidden: Number(itemTotalHidden.toFixed(2)),
      };
    });

    const netSales = Number(s.netSales || 0);
    const totalCogs = Number(s.totalCogs || 0);
    const apparentProfit = netSales - totalCogs;
    const totalHiddenDrains =
      Number(s.totalShippingCost || 0) +
      Number(s.totalGatewayFee || 0) +
      Number(s.totalAdSpendAllocated || 0) +
      Number(s.totalSimDiscount || 0) +
      Number(s.totalReturnCost || 0) +
      totalPkgAndLabor +
      totalCarrierDeficit;
    const trueNetProfit = Number(s.netProfit || 0) - totalPkgAndLabor - totalCarrierDeficit;
    const trueMarginPercent = netSales > 0 ? Number(((trueNetProfit / netSales) * 100).toFixed(1)) : 0;
    const hiddenRatioPercent = netSales > 0 ? Number(((totalHiddenDrains / netSales) * 100).toFixed(1)) : 0;
    const avgHiddenPerOrder = Number(s.orderCount || 0) > 0 ? totalHiddenDrains / Number(s.orderCount) : 0;

    return {
      summary: {
        ...s,
        apparentProfit: Number(apparentProfit.toFixed(2)),
        totalPkgAndLabor: Number(totalPkgAndLabor.toFixed(2)),
        totalCarrierDeficit: Number(totalCarrierDeficit.toFixed(2)),
        totalHiddenDrains: Number(totalHiddenDrains.toFixed(2)),
        trueNetProfit: Number(trueNetProfit.toFixed(2)),
        trueMarginPercent,
        hiddenRatioPercent,
        avgHiddenPerOrder: Number(avgHiddenPerOrder.toFixed(2)),
      },
      productBreakdown: enrichedBreakdown,
    };
  }, [realTimeProfit, merchantList, settingsForm]);

  const visibleRealTimeHiddenBreakdown = useMemo(() => {
    return applyUnitCap(realTimeHiddenAudit?.productBreakdown || [], planLimits.maxUnitsSold, planLimits.productLimit);
  }, [realTimeHiddenAudit?.productBreakdown, planLimits.maxUnitsSold, planLimits.productLimit]);
  const realTimeHiddenPagination = usePagination(visibleRealTimeHiddenBreakdown);

  // Save Competitor fee override
  const handleSaveCompetitorOverride = () => {
    if (!selectedCompetitorProduct?.productId) return;

    const form = new FormData();
    form.append("intent", "save-competitor-override");
    form.append("productId", selectedCompetitorProduct.productId);
    form.append("competitorId", selectedCompetitorProduct.competitorId || "");
    form.append("packagingCost", competitorSkuInputs.packagingCost);
    form.append("handlingLabor", competitorSkuInputs.handlingLabor);
    form.append("carrierDeficit", competitorSkuInputs.carrierDeficit);
    form.append("gatewayRate", competitorSkuInputs.gatewayRate);
    form.append("gatewayFixed", competitorSkuInputs.gatewayFixed);
    form.append("returnRate", competitorSkuInputs.returnRate);
    form.append("returnCost", competitorSkuInputs.returnCost);
    form.append("notes", `Competitor store calculation: ${selectedCompetitorProduct.competitorStore}`);

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(`Saved hidden cost configuration for competitor ${selectedCompetitorProduct.title}!`);
    }
  };

  // Mark Competitor Timing "Over": save Start Time & End Time and open duration summary
  const handleCompetitorOverTiming = () => {
    if (!selectedCompetitorProduct?.productId) return;
    const endTime = new Date().toISOString();
    if (!selectedCompetitorProduct?.productId) return;
    const key = `${selectedCompetitorProduct.productId}::${selectedCompetitorProduct.variantId || ""}`;
    const listRec =
      competitorList.find((p) => p.productId === selectedCompetitorProduct.productId) ||
      selectedCompetitorProduct;
    const sessions = Array.isArray(listRec?.competitorTimingSessions)
      ? listRec.competitorTimingSessions
      : [];
    const lastSession = sessions[sessions.length - 1];
    const startTime =
      listRec?.competitorLastSavedAt ||
      lastSession?.endTime ||
      endTime;

    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const durationMs = !Number.isNaN(startMs) ? Math.max(0, endMs - startMs) : 0;

    const history = Array.isArray(listRec?.competitorSavedHistory) ? listRec.competitorSavedHistory : [];
    const startSnap = history.find((h) => h.savedAt === startTime) || history[0];
    const startProfit = Math.max(
      0,
      Number(startSnap?.netProfit ?? listRec?.trueNetProfit ?? listRec?.apparentProfit ?? competitorCalc.trueProfit)
    );
    const startMargin = Math.max(
      0,
      Number(startSnap?.netMarginPercent ?? listRec?.trueMarginPercent ?? listRec?.apparentMarginPercent ?? competitorCalc.trueMargin)
    );
    const endProfit = Math.max(0, competitorCalc.trueProfit);
    const endMargin = Math.max(0, competitorCalc.trueMargin);

    const sessionPayload = {
      startTime,
      endTime,
      durationMs,
      startProfit,
      startMargin,
      endProfit,
      endMargin,
      salePrice: competitorCalc.price,
      totalDeductions: competitorCalc.totalLoaded,
      status: endProfit <= 0 ? "losing" : endMargin < 15 ? "warning" : "healthy",
    };

    const nextSessions = [...sessions, sessionPayload].slice(-50);
    const activeCompKey = getCompEntryKey(selectedCompetitorProduct);
    setCompetitorList((prev) =>
      prev.map((p) =>
        getCompEntryKey(p) === activeCompKey
          ? { ...p, competitorTimingSessions: nextSessions }
          : p
      )
    );
    setSelectedCompetitorProduct((prev) => (prev ? { ...prev, competitorTimingSessions: nextSessions } : prev));
    writeLocalTimingEntry(key, { competitorTimingSessions: nextSessions });

    const form = new FormData();
    form.append("intent", "over-timing");
    form.append("saveTarget", "competitor");
    form.append("productId", selectedCompetitorProduct.productId);
    form.append("variantId", selectedCompetitorProduct.variantId || "");
    form.append("title", selectedCompetitorProduct.merchantTitle || selectedCompetitorProduct.title || "Product");
    form.append("salePrice", String(selectedCompetitorProduct.merchantSalePrice || competitorCalc.price));
    form.append("cogs", String(competitorCalc.cogs));
    form.append("shippingCost", String(competitorCalc.shipDeficit));
    form.append("timingSession", JSON.stringify(sessionPayload));
    fetcher.submit(form, { method: "POST" });

    setNowMs(Date.now());
    setTimingOverviewModal({ open: true, section: "competitor", session: sessionPayload });
    if (shopify?.toast) {
      shopify.toast.show(`Saved competitor timing session (${formatDuration(durationMs)})`);
    }
  };

  // =========================================================================
  // ROW MARKUP: SECTION 1 (MERCHANT OWN STORE PRODUCTS)
  // =========================================================================
  const merchantRowMarkup = merchantPagination.paginatedItems.map((p, index) => {
    const isSelected = selectedProduct?.productId === p.productId;
    return (
      <IndexTable.Row id={p.productId} key={p.productId} position={index} selected={isSelected}>
        <IndexTable.Cell>
          <Button
            variant="tertiary"
            textAlign="left"
            onClick={() => handleSelectProduct(p)}
          >
            <InlineStack gap="200" blockAlign="center">
              <Thumbnail size="small" source={p.imageUrl || ProductIcon} alt={p.title} />
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                <InlineStack gap="150" blockAlign="center" wrap>
                  {p.variantTitle && (
                    <Badge tone="attention" size="small">
                      {p.variantTitle}
                    </Badge>
                  )}
                  <Badge tone="info">SKU: {p.sku || "N/A"}</Badge>
                </InlineStack>
              </BlockStack>
            </InlineStack>
          </Button>
        </IndexTable.Cell>
        <IndexTable.Cell>${p.salePrice.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.cogs.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="semibold" tone="subdued">
            ${p.apparentProfit.toFixed(2)} ({p.apparentMarginPercent}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>${(p.packagingCost + p.handlingLabor).toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.carrierDeficit.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.gatewayFee.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${(p.adSpendPerUnit + p.discountPerUnit).toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.amortizedReturnLoss.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={p.hiddenRatio > 25 ? "critical" : p.hiddenRatio > 15 ? "caution" : "subdued"}>
            ${p.totalHiddenCost.toFixed(2)} ({p.hiddenRatio}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={p.trueNetProfit > 0 ? "success" : "critical"}>
            ${p.trueNetProfit.toFixed(2)} ({p.trueMarginPercent}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="bold" tone={p.trueNetProfit * (p.stockOnHand ?? 0) > 0 ? "success" : "critical"}>
              {p.stockOnHand === null
                ? "-"
                : `$${(p.trueNetProfit * p.stockOnHand).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            </Text>
            <Text variant="bodySm" tone="subdued">
              Stock: {p.stockOnHand === null ? "Unavailable" : `${p.stockOnHand.toLocaleString()} units`}
            </Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={p.riskLevel === "low" ? "success" : p.riskLevel === "moderate" ? "warning" : "critical"}>
            {p.riskLevel === "critical" ? "CRITICAL LEAK" : p.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <BlockStack gap="100">
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={ViewIcon}
                  onClick={() => setViewCalcModalData({ type: "merchant", item: p })}
                >
                  View
                </Button>
                <Button
                  size="slim"
                  icon={EditIcon}
                  onClick={() => handleOpenEditMerchant(p)}
                >
                  Edit
                </Button>
              </InlineStack>
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={DeleteIcon}
                  tone="critical"
                  variant="tertiary"
                  onClick={() => handleOpenDeleteMerchant(p)}
                >
                  Delete
                </Button>
                <Button
                  size="slim"
                  icon={RefreshIcon}
                  variant={isSelected ? "primary" : "secondary"}
                  onClick={() => handleSelectProduct(p)}
                >
                  {isSelected ? "Inspecting" : "Inspect"}
                </Button>
              </InlineStack>
            </BlockStack>
          </Box>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Section 1 (Merchant Own Store Products)
  const merchantMobileCardMarkup = merchantPagination.paginatedItems.map((p) => {
    const isSelected = selectedProduct?.productId === p.productId;
    const handleCardSelect = () => handleSelectProduct(p);

    return (
      <Box
        key={`merchant-hc-mobile-${p.productId}`}
        borderWidth="025"
        borderColor={isSelected ? "border-brand" : "border"}
        borderRadius="300"
        padding="300"
        background={isSelected ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <Button
            variant="tertiary"
            fullWidth
            textAlign="left"
            onClick={handleCardSelect}
          >
            <BlockStack gap="250">
              <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                <InlineStack gap="200" blockAlign="center" wrap={false}>
                  <Thumbnail size="small" source={p.imageUrl || ProductIcon} alt={p.title} />
                  <BlockStack gap="050">
                    <Text variant="bodyMd" fontWeight="bold" as="span">
                      {p.title}
                    </Text>
                    <InlineStack gap="100" blockAlign="center" wrap>
                      {p.variantTitle && (
                        <Badge tone="attention" size="small">
                          {p.variantTitle}
                        </Badge>
                      )}
                      <Badge tone="info" size="small">
                        SKU: {p.sku || "N/A"}
                      </Badge>
                      {isSelected && (
                        <Badge tone="success" size="small">
                          Inspecting
                        </Badge>
                      )}
                    </InlineStack>
                  </BlockStack>
                </InlineStack>
                <Badge tone={p.riskLevel === "low" ? "success" : p.riskLevel === "moderate" ? "warning" : "critical"}>
                  {p.riskLevel === "critical" ? "CRITICAL LEAK" : p.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
                </Badge>
              </InlineStack>

              <Box
                background="bg-surface-secondary"
                borderRadius="200"
                padding="250"
              >
                <InlineGrid columns={2} gap="200">
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      True Net Profit
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={p.trueNetProfit > 0 ? "success" : "critical"}
                      as="span"
                    >
                      ${p.trueNetProfit.toFixed(2)} ({p.trueMarginPercent}%)
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Hidden Drain
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={p.hiddenRatio > 25 ? "critical" : p.hiddenRatio > 15 ? "caution" : "subdued"}
                      as="span"
                    >
                      ${p.totalHiddenCost.toFixed(2)} ({p.hiddenRatio}%)
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Total Profit &amp; Stock
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={p.trueNetProfit * (p.stockOnHand ?? 0) > 0 ? "success" : "critical"}
                      as="span"
                    >
                      {p.stockOnHand === null
                        ? "Unavailable (no stock data)"
                        : `$${(p.trueNetProfit * p.stockOnHand).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} • ${p.stockOnHand.toLocaleString()} units`}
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
                    COGS
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.cogs.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Apparent Profit
                  </Text>
                  <Text variant="bodySm" fontWeight="semibold" tone="subdued" as="span">
                    ${p.apparentProfit.toFixed(2)} ({p.apparentMarginPercent}%)
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Packaging
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${(p.packagingCost + p.handlingLabor).toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Shipping Gap
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.carrierDeficit.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Gateway
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.gatewayFee.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Ad &amp; Promo
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${(p.adSpendPerUnit + p.discountPerUnit).toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Returns
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.amortizedReturnLoss.toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Button>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <InlineStack gap="150" blockAlign="center">
              <Button
                size="slim"
                icon={ViewIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  setViewCalcModalData({ type: "merchant", item: p });
                }}
              >
                View
              </Button>
              <Button
                size="slim"
                icon={EditIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenEditMerchant(p);
                }}
              >
                Edit
              </Button>
              <Button
                size="slim"
                icon={DeleteIcon}
                tone="critical"
                variant="tertiary"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenDeleteMerchant(p);
                }}
              >
                Delete
              </Button>
            </InlineStack>
            <Button
              size="slim"
              icon={RefreshIcon}
              variant={isSelected ? "primary" : "secondary"}
              onClick={handleCardSelect}
            >
              {isSelected ? "Inspecting" : "Inspect"}
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  // =========================================================================
  // ROW MARKUP: SECTION 2 (COMPETITOR STORE PRODUCTS)
  // =========================================================================
  const competitorRowMarkup = competitorPagination.paginatedItems.map((c, index) => {
    const rowKey = getCompEntryKey(c) || `${c.productId}-${index}`;
    const isSelected = getCompEntryKey(selectedCompetitorProduct) === getCompEntryKey(c);
    return (
      <IndexTable.Row id={rowKey} key={rowKey} position={index} selected={isSelected}>
        <IndexTable.Cell>
          <Button
            variant="tertiary"
            textAlign="left"
            onClick={() => handleSelectCompetitorProduct(c)}
          >
            <InlineStack gap="200" blockAlign="center">
              <Thumbnail size="small" source={c.imageUrl || StoreIcon} alt={c.title} />
              <BlockStack gap="050">
                <InlineStack gap="150" blockAlign="center" wrap>
                  <Badge tone="attention">{c.competitorStore}</Badge>
                  <Text variant="bodyMd" fontWeight="bold" as="span">
                    {c.title}
                  </Text>
                  {c.variantTitle && c.variantTitle !== "Default Title" && (
                    <Badge tone="attention" size="small">
                      {c.variantTitle}
                    </Badge>
                  )}
                </InlineStack>
                <Text variant="bodyXs" tone="subdued" as="span">
                  Benchmarked Own SKU: {c.merchantSku} ({c.merchantTitle})
                </Text>
              </BlockStack>
            </InlineStack>
          </Button>
        </IndexTable.Cell>
        <IndexTable.Cell>${c.salePrice.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${c.cogs.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="semibold" tone="subdued">
            ${c.apparentProfit.toFixed(2)} ({c.apparentMarginPercent}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>${(c.packagingCost + c.handlingLabor).toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${c.carrierDeficit.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${c.gatewayFee.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${(c.adSpendPerUnit + c.discountPerUnit).toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${c.amortizedReturnLoss.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={c.hiddenRatio > 25 ? "critical" : c.hiddenRatio > 15 ? "caution" : "subdued"}>
            ${c.totalHiddenCost.toFixed(2)} ({c.hiddenRatio}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="bold" tone={c.trueNetProfit > 0 ? "success" : "critical"}>
            ${c.trueNetProfit.toFixed(2)} ({c.trueMarginPercent}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={c.riskLevel === "low" ? "success" : c.riskLevel === "moderate" ? "warning" : "critical"}>
            {c.riskLevel === "critical" ? "CRITICAL LEAK" : c.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <BlockStack gap="100">
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={ViewIcon}
                  onClick={() => setViewCalcModalData({ type: "competitor", item: c })}
                >
                  View
                </Button>
                <Button
                  size="slim"
                  icon={EditIcon}
                  onClick={() => handleOpenEditCompetitor(c)}
                >
                  Edit
                </Button>
              </InlineStack>
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={DeleteIcon}
                  tone="critical"
                  variant="tertiary"
                  onClick={() => handleOpenDeleteCompetitor(c)}
                >
                  Delete
                </Button>
                <Button
                  size="slim"
                  icon={RefreshIcon}
                  variant={isSelected ? "primary" : "secondary"}
                  onClick={() => handleSelectCompetitorProduct(c)}
                >
                  {isSelected ? "Inspecting" : "Inspect"}
                </Button>
                <Button
                  size="slim"
                  icon={StoreIcon}
                  variant="secondary"
                  onClick={() => {
                    const matched =
                      merchantList.find((m) => m.productId === c.originalProductId) ||
                      merchantList[0];
                    if (matched) setComparisonMerchantProductId(matched.productId);
                    setComparisonCompetitorProductId(c.productId);
                    setSelectedSectionTab(2);
                    if (typeof window !== "undefined") {
                      window.scrollTo({ top: 350, behavior: "smooth" });
                    }
                  }}
                >
                  Compare
                </Button>
              </InlineStack>
            </BlockStack>
          </Box>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Section 2 (Competitor Store Products)
  const competitorMobileCardMarkup = competitorPagination.paginatedItems.map((c, index) => {
    const isSelected = selectedCompetitorProduct?.productId === c.productId;
    const handleCardSelect = () => handleSelectCompetitorProduct(c);

    return (
      <Box
        key={`comp-hc-mobile-${c.productId}-${index}`}
        borderWidth="025"
        borderColor={isSelected ? "border-brand" : "border"}
        borderRadius="300"
        padding="300"
        background={isSelected ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <Button
            variant="tertiary"
            fullWidth
            textAlign="left"
            onClick={handleCardSelect}
          >
            <BlockStack gap="250">
              <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                <InlineStack gap="200" blockAlign="center" wrap={false}>
                  <Thumbnail size="small" source={c.imageUrl || StoreIcon} alt={c.title} />
                  <BlockStack gap="050">
                    <InlineStack gap="100" blockAlign="center" wrap>
                      <Text variant="bodyMd" fontWeight="bold" as="span">
                        {c.title}
                      </Text>
                      {c.variantTitle && c.variantTitle !== "Default Title" && (
                        <Badge tone="attention" size="small">
                          {c.variantTitle}
                        </Badge>
                      )}
                    </InlineStack>
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Benchmarked Own SKU: {c.merchantSku} ({c.merchantTitle})
                    </Text>
                  </BlockStack>
                </InlineStack>
                <Badge tone={c.riskLevel === "low" ? "success" : c.riskLevel === "moderate" ? "warning" : "critical"}>
                  {c.riskLevel === "critical" ? "CRITICAL LEAK" : c.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
                </Badge>
              </InlineStack>

              <InlineStack gap="100" wrap>
                <Badge tone="attention" size="small">
                  {c.competitorStore}
                </Badge>
                {isSelected && (
                  <Badge tone="success" size="small">
                    Inspecting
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
                      True Net Profit
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={c.trueNetProfit > 0 ? "success" : "critical"}
                      as="span"
                    >
                      ${c.trueNetProfit.toFixed(2)} ({c.trueMarginPercent}%)
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Hidden Drain
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={c.hiddenRatio > 25 ? "critical" : c.hiddenRatio > 15 ? "caution" : "subdued"}
                      as="span"
                    >
                      ${c.totalHiddenCost.toFixed(2)} ({c.hiddenRatio}%)
                    </Text>
                  </BlockStack>
                </InlineGrid>
              </Box>

              <InlineGrid columns={2} gap="200">
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Competitor Price
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${c.salePrice.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    COGS
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${c.cogs.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Apparent Profit
                  </Text>
                  <Text variant="bodySm" fontWeight="semibold" tone="subdued" as="span">
                    ${c.apparentProfit.toFixed(2)} ({c.apparentMarginPercent}%)
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Packaging
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${(c.packagingCost + c.handlingLabor).toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Shipping Gap
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${c.carrierDeficit.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Gateway
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${c.gatewayFee.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Ad &amp; Promo
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${(c.adSpendPerUnit + c.discountPerUnit).toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Returns
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${c.amortizedReturnLoss.toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Button>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <InlineStack gap="150" blockAlign="center">
              <Button
                size="slim"
                icon={ViewIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  setViewCalcModalData({ type: "competitor", item: c });
                }}
              >
                View
              </Button>
              <Button
                size="slim"
                icon={EditIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenEditCompetitor(c);
                }}
              >
                Edit
              </Button>
              <Button
                size="slim"
                icon={DeleteIcon}
                tone="critical"
                variant="tertiary"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenDeleteCompetitor(c);
                }}
              >
                Delete
              </Button>
            </InlineStack>
            <InlineStack gap="150" blockAlign="center">
              <Button
                size="slim"
                icon={RefreshIcon}
                variant={isSelected ? "primary" : "secondary"}
                onClick={handleCardSelect}
              >
                {isSelected ? "Inspecting" : "Inspect"}
              </Button>
              <Button
                size="slim"
                icon={StoreIcon}
                variant="secondary"
                onClick={(e) => {
                  e.stopPropagation();
                  const matched =
                    merchantList.find((m) => m.productId === c.originalProductId) ||
                    merchantList[0];
                  if (matched) setComparisonMerchantProductId(matched.productId);
                  setComparisonCompetitorProductId(c.productId);
                  setSelectedSectionTab(2);
                  if (typeof window !== "undefined") {
                    window.scrollTo({ top: 350, behavior: "smooth" });
                  }
                }}
              >
                Compare
              </Button>
            </InlineStack>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  // =========================================================================
  // ROW MARKUP: SECTION 3 (COMPARISON PRODUCT CALCULATION MATRIX)
  // =========================================================================
  const handleSelectComparisonRow = useCallback((row) => {
    if (!row) return;
    if (row.merchant?.productId) setComparisonMerchantProductId(row.merchant.productId);
    if (row.competitor?.productId) setComparisonCompetitorProductId(row.competitor.productId);
    setSelectedSectionTab(2);
    if (typeof document !== "undefined") {
      const target = document.getElementById("hc-comparison-calc-section");
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (typeof window !== "undefined") {
        window.scrollTo({ top: 350, behavior: "smooth" });
      }
    }
  }, []);

  const comparisonRowMarkup = comparisonPagination.paginatedItems.map((row, index) => {
    const isActivePair =
      selectedComparisonMerchant?.productId === row.merchant?.productId &&
      selectedComparisonCompetitor?.productId === row.competitor?.productId;

    return (
      <IndexTable.Row
        id={row.id}
        key={row.id}
        position={index}
        selected={isActivePair}
        onClick={() => handleSelectComparisonRow(row)}
      >
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            <Thumbnail size="small" source={row.merchant?.imageUrl || ProductIcon} alt={row.merchant?.title || "Merchant"} />
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {row.merchant?.title || "No Merchant Product"}
                </Text>
                {row.merchant?.variantTitle && row.merchant.variantTitle !== "Default Title" && (
                  <Badge tone="attention" size="small">
                    {row.merchant.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <Text variant="bodyXs" tone="subdued" as="span">
                SKU: {row.merchant?.sku || "N/A"} • ${row.mPrice.toFixed(2)}
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            <Thumbnail size="small" source={row.competitor?.imageUrl || StoreIcon} alt={row.competitor?.title || "Competitor"} />
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {row.competitor?.title}
                </Text>
                {row.competitor?.variantTitle && row.competitor.variantTitle !== "Default Title" && (
                  <Badge tone="attention" size="small">
                    {row.competitor.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <Badge tone="attention" size="small">{row.competitor?.competitorStore}</Badge>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" fontWeight="semibold" tone={row.priceDiff <= 0 ? "success" : "caution"} as="span">
            {row.priceDiff < 0
              ? `-$${Math.abs(row.priceDiff).toFixed(2)} cheaper`
              : row.priceDiff > 0
                ? `+$${row.priceDiff.toFixed(2)} higher`
                : "Equal price"}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" tone="critical" fontWeight="medium" as="span">
            ${row.mHidden.toFixed(2)} vs ${row.cHidden.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" fontWeight="bold" tone={row.mTrueProfit > 0 ? "success" : "critical"} as="span">
            ${row.mTrueProfit.toFixed(2)} ({row.mTrueMargin.toFixed(1)}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" fontWeight="bold" tone={row.cTrueProfit > 0 ? "success" : "critical"} as="span">
            ${row.cTrueProfit.toFixed(2)} ({row.cTrueMargin.toFixed(1)}%)
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" fontWeight="bold" tone={row.profitEdge >= 0 ? "success" : "critical"} as="span">
            {row.profitEdge >= 0 ? `+$${row.profitEdge.toFixed(2)}` : `-$${Math.abs(row.profitEdge).toFixed(2)}`}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={row.riskLevel === "low" ? "success" : row.riskLevel === "moderate" ? "warning" : "critical"}>
            {row.riskLevel === "critical" ? "CRITICAL LEAK" : row.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Button
              size="slim"
              icon={StoreIcon}
              variant={isActivePair ? "primary" : "secondary"}
              onClick={() => handleSelectComparisonRow(row)}
            >
              {isActivePair ? "Comparing" : "Compare"}
            </Button>
          </Box>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  const comparisonMobileCardMarkup = comparisonPagination.paginatedItems.map((row, index) => {
    const isActivePair =
      selectedComparisonMerchant?.productId === row.merchant?.productId &&
      selectedComparisonCompetitor?.productId === row.competitor?.productId;

    return (
      <Box
        key={`comp-pair-mobile-${row.id}-${index}`}
        role="button"
        tabIndex={0}
        onClick={() => handleSelectComparisonRow(row)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleSelectComparisonRow(row);
          }
        }}
        style={{ cursor: "pointer" }}
      >
        <Box
          borderWidth="025"
          borderColor={isActivePair ? "border-brand" : "border"}
          borderRadius="300"
          padding="300"
          background={isActivePair ? "bg-surface-selected" : "bg-surface"}
        >
          <BlockStack gap="250">
            <InlineStack align="space-between" blockAlign="start" gap="200">
              <BlockStack gap="050">
                <InlineStack gap="100" blockAlign="center" wrap>
                  <Text variant="bodyMd" fontWeight="bold" as="span">
                    {row.merchant?.title || "Merchant Product"}
                  </Text>
                  {row.merchant?.variantTitle && row.merchant.variantTitle !== "Default Title" && (
                    <Badge tone="attention" size="small">
                      {row.merchant.variantTitle}
                    </Badge>
                  )}
                  <Text variant="bodyMd" fontWeight="bold" as="span">
                    vs {row.competitor?.title}
                  </Text>
                  {row.competitor?.variantTitle && row.competitor.variantTitle !== "Default Title" && (
                    <Badge tone="attention" size="small">
                      {row.competitor.variantTitle}
                    </Badge>
                  )}
                </InlineStack>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {row.competitor?.competitorStore} • Price Diff: {row.priceDiff >= 0 ? `+$${row.priceDiff.toFixed(2)}` : `-$${Math.abs(row.priceDiff).toFixed(2)}`}
                </Text>
              </BlockStack>
              <Badge tone={row.riskLevel === "low" ? "success" : row.riskLevel === "moderate" ? "warning" : "critical"}>
                {row.riskLevel === "critical" ? "CRITICAL LEAK" : row.riskLevel === "moderate" ? "MODERATE" : "HEALTHY"}
              </Badge>
            </InlineStack>
            <InlineGrid columns={2} gap="200">
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">Hidden Drain (You vs Rival)</Text>
                <Text variant="bodySm" fontWeight="bold" tone="critical" as="span">
                  ${row.mHidden.toFixed(2)} vs ${row.cHidden.toFixed(2)}
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">True Profit Edge</Text>
                <Text variant="bodySm" fontWeight="bold" tone={row.profitEdge >= 0 ? "success" : "critical"} as="span">
                  {row.profitEdge >= 0 ? `+$${row.profitEdge.toFixed(2)}` : `-$${Math.abs(row.profitEdge).toFixed(2)}`}
                </Text>
              </BlockStack>
            </InlineGrid>
            <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <Button
                size="slim"
                icon={StoreIcon}
                variant={isActivePair ? "primary" : "secondary"}
                fullWidth
                onClick={() => handleSelectComparisonRow(row)}
              >
                {isActivePair ? "Comparing" : "Load in Comparison"}
              </Button>
            </Box>
          </BlockStack>
        </Box>
      </Box>
    );
  });

  return (
    <Page
      title="MarginPilot AI - Hidden Cost Detector"
      subtitle="Audits invisible shipping deficits, packaging, processor take-rates, ad CAC, and return losses for Merchant Own Store and Competitor Store products."
      primaryAction={{
        content: "Store Defaults",
        icon: SettingsIcon,
        onAction: () => setIsSettingsModalOpen(true),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "AI Profit Calculator",
          icon: ArrowRightIcon,
          onAction: () => navigate("/app/profit-calculator"),
        },
        {
          content: "Competitor Intelligence",
          icon: StoreIcon,
          onAction: () => navigate("/app/competitor-price-intelligence"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Hidden Cost Detector..."
            description="Auditing invisible shipping deficits, processor take-rates, ad CAC, and return losses."
          />
        ) : (
          <>
            <BlockStack gap="500">
              {/* DOCUMENT SPEC BANNER */}
              <Banner tone="info">
                <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h4">
                      What Hidden Cost Detector Does (App Specification & Market Intelligence)
                    </Text>
                    <Text variant="bodySm" as="p">
                      Identifies shipping deficits, transaction take-rates, packaging, ad CAC, discounts, and return losses. Surfaces the gap between reported gross profit and true net profit for <strong>both your own store products</strong> (Merchant Own Store Calculation) and <strong>rival stores</strong> (Competitor Store Calculation).
                    </Text>
                  </BlockStack>
                </InlineStack>
              </Banner>

              {/* 1. TOP AUDIT 3-BOX KPI SUMMARY BAR (Dynamically reflective of active section) */}
              <InlineGrid columns={{ xs: 1, sm: 3, md: 3 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
                      {selectedSectionTab === 0
                        ? "TOTAL HIDDEN DRAIN (OWN STORE)"
                        : selectedSectionTab === 1
                          ? "TOTAL COMPETITOR HIDDEN DRAIN"
                          : "AVG HIDDEN DRAIN GAP"}
                    </Text>
                    <Text variant="heading2xl" as="p" tone={selectedSectionTab === 2 && comparisonSummaryMetrics.avgHiddenGap <= 0 ? "success" : "critical"}>
                      {selectedSectionTab === 0
                        ? `$${summaryMetrics.totalHiddenDrain.toFixed(2)}`
                        : selectedSectionTab === 1
                          ? `$${competitorSummaryMetrics.totalHiddenDrain.toFixed(2)}`
                          : `${comparisonSummaryMetrics.avgHiddenGap >= 0 ? "+" : "-"}$${Math.abs(comparisonSummaryMetrics.avgHiddenGap).toFixed(2)}`}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      {selectedSectionTab === 0
                        ? `Eats ${summaryMetrics.profitErosion}% of apparent profit across ${summaryMetrics.totalCatalog} saved SKUs`
                        : selectedSectionTab === 1
                          ? `Eats ${competitorSummaryMetrics.profitErosion}% of apparent profit across ${competitorSummaryMetrics.totalCatalog} competitor SKUs`
                          : `Avg hidden cost difference across ${comparisonSummaryMetrics.count} paired comparisons`}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
                      {selectedSectionTab === 0
                        ? "REPORTED VS TRUE MARGIN"
                        : selectedSectionTab === 1
                          ? "COMPETITOR APPARENT VS TRUE MARGIN"
                          : "AVG TRUE PROFIT EDGE"}
                    </Text>
                    {selectedSectionTab === 2 ? (
                      <>
                        <Text
                          variant="heading2xl"
                          as="p"
                          tone={comparisonSummaryMetrics.avgProfitEdge >= 0 ? "success" : "critical"}
                        >
                          {comparisonSummaryMetrics.avgProfitEdge >= 0
                            ? `+$${comparisonSummaryMetrics.avgProfitEdge.toFixed(2)}`
                            : `-$${Math.abs(comparisonSummaryMetrics.avgProfitEdge).toFixed(2)}`}
                        </Text>
                        <Text variant="bodyXs" as="p" tone="subdued">
                          True net profit advantage per unit vs rivals
                        </Text>
                      </>
                    ) : (
                      <>
                        <InlineStack gap="150" blockAlign="baseline">
                          <Text variant="headingXl" as="p" tone="subdued">
                            {selectedSectionTab === 0 ? `${summaryMetrics.avgApparentMargin}%` : `${competitorSummaryMetrics.avgApparentMargin}%`}
                          </Text>
                          <Icon source={ArrowRightIcon} tone="subdued" />
                          <Text
                            variant="headingXl"
                            as="p"
                            tone={
                              (selectedSectionTab === 0 ? summaryMetrics.avgTrueMargin : competitorSummaryMetrics.avgTrueMargin) > 15
                                ? "success"
                                : "critical"
                            }
                          >
                            {selectedSectionTab === 0 ? `${summaryMetrics.avgTrueMargin}%` : `${competitorSummaryMetrics.avgTrueMargin}%`}
                          </Text>
                        </InlineStack>
                        <Text variant="bodyXs" as="p" tone="subdued">
                          {selectedSectionTab === 0
                            ? "Shopify apparent margin vs. true net margin"
                            : "Competitor apparent margin vs. true net pocket margin"}
                        </Text>
                      </>
                    )}
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued">
                      {selectedSectionTab === 0
                        ? "CRITICAL LEAKAGE SKUS"
                        : selectedSectionTab === 1
                          ? "CRITICAL LEAKAGE COMPETITORS"
                          : "RIVALS BLEEDING MARGIN"}
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {selectedSectionTab === 0
                        ? summaryMetrics.criticalCount
                        : selectedSectionTab === 1
                          ? competitorSummaryMetrics.criticalCount
                          : comparisonSummaryMetrics.rivalBleeding}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      {selectedSectionTab === 0
                        ? ">25% hidden drain or negative true profit"
                        : selectedSectionTab === 1
                          ? ">25% hidden drain or losing money on rival stores"
                          : "Competitor listings with negative true net profit"}
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* 1b. REAL-TIME STORE HIDDEN COSTS & PROFIT (ACTUAL ORDERS) */}
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          Real-Time Store Hidden Costs &amp; Profit (Actual Orders)
                        </Text>
                        <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                          {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                        </Badge>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Actual units sold, shipping deficits, payment fees, ad CAC, discounts, refunds, and packaging/handling drains across your selected time period.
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

                  {realTimeHiddenAudit?.summary ? (
                    <BlockStack gap="400">
                      <PlanLockOverlay
                        isLocked={planLimits.lockHiddenCostSummaryBoxes}
                        title="Real-Time Hidden Cost Summary Locked"
                        description="Summary hidden cost metrics require Essential or Professional plan. Upgrade to unlock."
                      >
                        <BlockStack gap="400">
                          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <InlineStack align="space-between" wrap={false}>
                                  <Text as="p" variant="bodySm" tone="subdued" truncate>Real Hidden Drain</Text>
                                  <Badge tone={realTimeHiddenAudit.summary.hiddenRatioPercent > 25 ? "critical" : "warning"}>
                                    {`${realTimeHiddenAudit.summary.hiddenRatioPercent}% of sales`}
                                  </Badge>
                                </InlineStack>
                                <Text as="p" variant="headingLg" tone="critical">
                                  {fmtMoney(realTimeHiddenAudit.summary.totalHiddenDrains)}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" truncate>
                                  Avg {fmtMoney(realTimeHiddenAudit.summary.avgHiddenPerOrder)} hidden / order
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <InlineStack align="space-between" wrap={false}>
                                  <Text as="p" variant="bodySm" tone="subdued" truncate>True Net Profit</Text>
                                  <Badge tone={realTimeHiddenAudit.summary.trueMarginPercent >= 15 ? "success" : "warning"}>
                                    {`${realTimeHiddenAudit.summary.trueMarginPercent}% margin`}
                                  </Badge>
                                </InlineStack>
                                <Text
                                  as="p"
                                  variant="headingLg"
                                  tone={realTimeHiddenAudit.summary.trueNetProfit >= 0 ? "success" : "critical"}
                                >
                                  {fmtMoney(realTimeHiddenAudit.summary.trueNetProfit)}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" truncate>
                                  Apparent Profit: {fmtMoney(realTimeHiddenAudit.summary.apparentProfit)}
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <Text as="p" variant="bodySm" tone="subdued" truncate>Hidden Drain Breakdown</Text>
                                <Text as="p" variant="headingLg">
                                  {fmtMoney(realTimeHiddenAudit.summary.netSales)}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" truncate>
                                  Ship {fmtMoney(realTimeHiddenAudit.summary.totalShippingCost + realTimeHiddenAudit.summary.totalCarrierDeficit)} · Fees {fmtMoney(realTimeHiddenAudit.summary.totalGatewayFee)} · Ads {fmtMoney(realTimeHiddenAudit.summary.totalAdSpendAllocated)} · Pkg/Lab {fmtMoney(realTimeHiddenAudit.summary.totalPkgAndLabor)} · Ret {fmtMoney(realTimeHiddenAudit.summary.totalReturnCost)}
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <Text as="p" variant="bodySm" tone="subdued" truncate>Orders &amp; Units Audited</Text>
                                <Text as="p" variant="headingLg">
                                  {realTimeHiddenAudit.summary.unitsSold} units
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" truncate>
                                  Across {realTimeHiddenAudit.summary.orderCount} orders (AOV {fmtMoney(realTimeHiddenAudit.summary.avgOrderValue)})
                                </Text>
                              </BlockStack>
                            </Box>
                          </InlineGrid>

                          {realTimeHiddenAudit.summary.missingCostOrders > 0 && (
                            <Banner tone="warning">
                              {realTimeHiddenAudit.summary.missingCostOrders} order(s) include products without a saved COGS profile in AI Profit Calculator. Save those products to refine true net profit.
                            </Banner>
                          )}
                        </BlockStack>
                      </PlanLockOverlay>

                      {realTimeHiddenAudit.productBreakdown?.length > 0 ? (
                        <BlockStack gap="200">
                          <Text as="h3" variant="headingSm">
                            Actual Product Hidden Cost Breakdown ({activeOrderPeriod})
                          </Text>
                          {!mdUp ? (
                            <BlockStack gap="300">
                              {realTimeHiddenPagination.paginatedItems.map((item, idx) => (
                                <Box
                                  key={`rt-hc-mobile-${item.productId}-${idx}`}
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
                                          <Button
                                            variant="plain"
                                            textAlign="left"
                                            onClick={() => handleSelectRealTimeProduct(item)}
                                          >
                                            <Text as="span" variant="bodyMd" fontWeight="semibold">
                                              {item.title}
                                            </Text>
                                          </Button>
                                          {item.variantTitle && item.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {item.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                        <InlineStack gap="150" wrap>
                                          {item.sku && (
                                            <Text as="span" variant="bodyXs" tone="subdued">
                                              SKU: {item.sku}
                                            </Text>
                                          )}
                                          {!item.hasCostProfile && <Badge tone="warning">Missing COGS Profile</Badge>}
                                        </InlineStack>
                                      </BlockStack>
                                      {item.hasCostProfile ? (
                                        <Badge tone={item.itemTrueMargin >= 25 ? "success" : item.itemTrueMargin >= 15 ? "info" : item.itemTrueMargin >= 0 ? "warning" : "critical"}>
                                          {`${item.itemTrueMargin}%`}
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
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Sales</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.netSales)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Pkg &amp; Labor + Deficit</Text>
                                        <Text as="span" variant="bodySm" tone="critical" fontWeight="medium">
                                          {fmtMoney(item.itemExtraHidden)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Total All Costs</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          {item.hasCostProfile ? fmtMoney(item.itemAllCosts) : "-"}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">True Net Profit</Text>
                                        {item.hasCostProfile ? (
                                          <Text as="span" variant="bodySm" fontWeight="bold" tone={item.itemTrueNetProfit >= 0 ? "success" : "critical"}>
                                            {fmtMoney(item.itemTrueNetProfit)}
                                          </Text>
                                        ) : (
                                          <Text as="span" variant="bodySm" tone="subdued">-</Text>
                                        )}
                                      </BlockStack>
                                    </InlineGrid>
                                    <InlineStack gap="200" wrap>
                                      <Button
                                        size="slim"
                                        icon={ViewIcon}
                                        onClick={() => handleOpenRtProductModal(item)}
                                      >
                                        View
                                      </Button>
                                      {item.matchedProfile ? (
                                        <Button
                                          size="slim"
                                          onClick={() => {
                                            handleSelectProduct(item.matchedProfile);
                                            setSelectedSectionTab(0);
                                          }}
                                        >
                                          Inspect SKU
                                        </Button>
                                      ) : (
                                        <Button
                                          size="slim"
                                          variant="primary"
                                          onClick={() => handleOpenRtCostModal(item)}
                                        >
                                          Set Costs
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
                              itemCount={realTimeHiddenPagination.paginatedItems.length}
                              selectable={false}
                              headings={[
                                { title: "Product" },
                                { title: "Units Sold" },
                                { title: "Net Sales" },
                                { title: "Pkg & Labor + Deficit" },
                                { title: "Total All Costs" },
                                { title: "True Net Profit" },
                                { title: "True Margin" },
                                { title: "Action" },
                              ]}
                            >
                              {realTimeHiddenPagination.paginatedItems.map((item, idx) => (
                                <IndexTable.Row id={`rt-hc-${item.productId}-${idx}`} key={`rt-hc-${item.productId}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        <Button
                                          variant="plain"
                                          textAlign="left"
                                          onClick={() => handleSelectRealTimeProduct(item)}
                                        >
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {item.title}
                                          </Text>
                                        </Button>
                                        {item.variantTitle && item.variantTitle !== "Default Title" && (
                                          <Badge tone="attention" size="small">
                                            {item.variantTitle}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      <InlineStack gap="150">
                                        {item.sku && <Text as="span" variant="bodySm" tone="subdued">SKU: {item.sku}</Text>}
                                        {!item.hasCostProfile && <Badge tone="warning">Missing COGS Profile</Badge>}
                                      </InlineStack>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" tone="critical" fontWeight="medium">
                                      {fmtMoney(item.itemExtraHidden)}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? fmtMoney(item.itemAllCosts) : <Text as="p" alignment="center" tone="subdued">-</Text>}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? (
                                      <Text as="span" fontWeight="semibold" tone={item.itemTrueNetProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.itemTrueNetProfit)}
                                      </Text>
                                    ) : (
                                      <Text as="p" alignment="center" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? (
                                      <Badge tone={item.itemTrueMargin >= 25 ? "success" : item.itemTrueMargin >= 15 ? "info" : item.itemTrueMargin >= 0 ? "warning" : "critical"}>
                                        {`${item.itemTrueMargin}%`}
                                      </Badge>
                                    ) : (
                                      <Text as="p" alignment="center" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150" wrap={false}>
                                      <Button
                                        size="slim"
                                        icon={ViewIcon}
                                        onClick={() => handleOpenRtProductModal(item)}
                                      >
                                        View
                                      </Button>
                                      {item.matchedProfile ? (
                                        <Button
                                          size="slim"
                                          onClick={() => {
                                            handleSelectProduct(item.matchedProfile);
                                            setSelectedSectionTab(0);
                                          }}
                                        >
                                          Inspect SKU
                                        </Button>
                                      ) : (
                                        <Button
                                          size="slim"
                                          variant="primary"
                                          onClick={() => handleOpenRtCostModal(item)}
                                        >
                                          Set Costs
                                        </Button>
                                      )}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                          )}
                          <ListPagination
                            page={realTimeHiddenPagination.page}
                            totalPages={realTimeHiddenPagination.totalPages}
                            totalItems={realTimeHiddenPagination.totalItems}
                            onPageChange={realTimeHiddenPagination.setPage}
                          />
                        </BlockStack>
                      ) : (
                        <Banner tone="info">
                          No orders found in this time range. Click &quot;Sync Store Orders&quot; above to pull your store&apos;s real orders.
                        </Banner>
                      )}
                    </BlockStack>
                  ) : (
                    <Banner tone="warning">
                      Backend real-time order service unavailable. Ensure the backend server is running.
                    </Banner>
                  )}
                </BlockStack>
              </Card>

              {/* 2. THREE-SECTION CALCULATION SUITE: MERCHANT OWN STORE vs COMPETITOR STORE vs COMPARISON */}
              <Card padding="0">
                <Tabs
                  tabs={[
                    {
                      id: "merchant-section",
                      content: "Merchant Own Store Calculation",
                      accessibilityLabel: "Merchant Own Store Calculation",
                      badge: merchantList.length ? String(merchantList.length) : undefined,
                      panelID: "merchant-section-panel",
                    },
                    {
                      id: "competitor-section",
                      content: "Competitor Store Calculation",
                      accessibilityLabel: "Competitor Store Calculation",
                      badge: competitorList.length ? String(competitorList.length) : undefined,
                      panelID: "competitor-section-panel",
                    },
                    {
                      id: "comparison-section",
                      content: "Comparison Product Calculation",
                      accessibilityLabel: "Comparison Product Calculation",
                      badge: pairedComparisonList.length ? String(pairedComparisonList.length) : undefined,
                      panelID: "comparison-section-panel",
                    },
                  ]}
                  selected={selectedSectionTab}
                  onSelect={(idx) => setSelectedSectionTab(idx)}
                  fitted
                />
              </Card>

              {/* ========================================================================= */}
              {/* SECTION 1: MERCHANT OWN STORE PRODUCTS (Merchant Own Store Calculation) */}
              {/* ========================================================================= */}
              {selectedSectionTab === 0 && (
                <BlockStack gap="500">
                  {/* INTERACTIVE SKU HIDDEN COST INSPECTOR & SIMULATOR (Merchant) */}
                  <Box id="merchant-inspector-card">
                    <Card>
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                          <BlockStack gap="100">
                            <Text variant="headingMd" as="h2">
                              Merchant SKU Hidden Cost Inspector &amp; Fee Breakdown
                            </Text>
                            <Text variant="bodySm" tone="subdued" as="p">
                              Inspect the invisible cost footprint for any saved product in your store based on Merchant Own Store Calculation.
                            </Text>
                          </BlockStack>

                          <InlineStack gap="300" wrap blockAlign="center">
                            <Button
                              variant="primary"
                              icon={FolderIcon}
                              onClick={() => {
                                setModalStep("collections");
                                setIsModalOpen(true);
                              }}
                            >
                              Choose Collection &amp; Product
                            </Button>
                            <Button
                              variant="secondary"
                              icon={ArrowRightIcon}
                              onClick={() => navigate("/app/profit-calculator")}
                            >
                              Open AI Profit Calculator
                            </Button>
                          </InlineStack>
                        </InlineStack>

                        {!selectedProduct?.productId ? (
                          <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <Text variant="bodyMd" tone="subdued" as="p">
                                No saved products available to audit. Please save a product profile in the AI Profit Calculator first.
                              </Text>
                              <Button variant="primary" size="slim" url="/app/profit-calculator">
                                Go to AI Profit Calculator
                              </Button>
                            </InlineStack>
                          </Box>
                        ) : (
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                              <InlineStack gap="300" blockAlign="center">
                                <Thumbnail size="small" source={selectedProduct.imageUrl || ProductIcon} alt={selectedProduct.title} />
                                <BlockStack gap="050">
                                  <InlineStack gap="200" blockAlign="center" wrap>
                                    <Text variant="bodyMd" fontWeight="bold" as="span">
                                      Auditing: {selectedProduct.title}
                                    </Text>
                                    {selectedProduct.variantTitle && (
                                      <Badge tone="attention">Variant: {selectedProduct.variantTitle}</Badge>
                                    )}
                                    <Badge tone="info">SKU: {selectedProduct.sku || "N/A"}</Badge>
                                    <Badge tone="success">Merchant Own Store</Badge>
                                  </InlineStack>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Sale Price: <strong>${calc.price.toFixed(2)}</strong> | Base Supplier COGS: <strong>${calc.cogs.toFixed(2)}</strong> | Apparent Profit: <strong>${calc.apparentProfit.toFixed(2)} ({calc.apparentMarginPercent}%)</strong>
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                              <Badge tone={calc.riskLevel === "low" ? "success" : calc.riskLevel === "moderate" ? "warning" : "critical"}>
                                {calc.riskLevel === "critical" ? "CRITICAL RISK" : calc.riskLevel === "moderate" ? "MODERATE DRAIN" : "HEALTHY"}
                              </Badge>
                            </InlineStack>
                          </Box>
                        )}

                        {/* Inspector Layout: Left = Fee Inputs / Right = Visual Waterfall & Outcome */}
                        <InlineGrid columns={{ xs: 1, md: "1.2fr 1fr" }} gap="500">
                          {/* Left: Itemized Hidden Fee Inputs */}
                          <BlockStack gap="300">
                            <Text variant="headingSm" as="h4">
                              Itemized Operational Costs (Per Unit)
                            </Text>

                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <DollarField
                                label="Box & Packaging Materials ($)"
                                value={skuInputs.packagingCost}
                                onChange={(val) => handleMerchantInputChange("packagingCost", val)}
                                error={merchantCostErrors.packagingCost}
                                helpText="Mailer, bubble wrap, custom tape, box"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Fulfillment / Packing Labor ($)"
                                value={skuInputs.handlingLabor}
                                onChange={(val) => handleMerchantInputChange("handlingLabor", val)}
                                error={merchantCostErrors.handlingLabor}
                                helpText="Labor overhead to pack & label"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Carrier Shipping Deficit ($)"
                                value={skuInputs.carrierDeficit}
                                onChange={(val) => handleMerchantInputChange("carrierDeficit", val)}
                                error={merchantCostErrors.carrierDeficit}
                                helpText="Actual carrier label minus shipping charged"
                                autoComplete="off"
                              />
                              <PercentageRateField
                                label="Payment Gateway Rate (%)"
                                value={skuInputs.gatewayRate}
                                onChange={(val) => handleMerchantInputChange("gatewayRate", val)}
                                error={merchantCostErrors.gatewayRate}
                                helpText="Stripe / Shopify Payments rate (e.g. 2.9 for 2.9%)"
                              />
                              <DollarField
                                label="Payment Fixed Fee ($)"
                                value={skuInputs.gatewayFixed}
                                onChange={(val) => handleMerchantInputChange("gatewayFixed", val)}
                                error={merchantCostErrors.gatewayFixed}
                                helpText="Fixed fee per transaction ($0.30)"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Advertising Expense (CAC) ($)"
                                value={skuInputs.adSpendPerUnit}
                                onChange={(val) => handleMerchantInputChange("adSpendPerUnit", val)}
                                error={merchantCostErrors.adSpendPerUnit}
                                helpText="Marketing CAC attributed per unit"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Discounts & Promo ($)"
                                value={skuInputs.discountPerUnit}
                                onChange={(val) => handleMerchantInputChange("discountPerUnit", val)}
                                error={merchantCostErrors.discountPerUnit}
                                helpText="Average promotional markdown deduction"
                                autoComplete="off"
                              />
                              <PercentageRateField
                                label="Return Rate (%)"
                                value={skuInputs.returnRate}
                                onChange={(val) => handleMerchantInputChange("returnRate", val)}
                                error={merchantCostErrors.returnRate}
                                helpText="Historical refund / return rate (e.g. 6 for 6%)"
                              />
                            </InlineGrid>
                          </BlockStack>

                          {/* Right: Outcome Card with Polaris Waterfall */}
                          <Box
                            background={calc.riskLevel === "low" ? "bg-surface-success" : calc.riskLevel === "moderate" ? "bg-surface-caution" : "bg-surface-critical"}
                            padding="400"
                            borderRadius="300"
                            borderWidth="025"
                            borderColor={calc.riskLevel === "low" ? "border-success" : calc.riskLevel === "moderate" ? "border-caution" : "border-critical"}
                          >
                            <BlockStack gap="300">
                              <InlineStack align="space-between">
                                <Text variant="headingSm" as="h4">
                                  True Loaded Profit Outcome (Merchant Store)
                                </Text>
                                <Badge tone={calc.riskLevel === "low" ? "success" : calc.riskLevel === "moderate" ? "warning" : "critical"}>
                                  {calc.hiddenRatio}% HIDDEN DRAIN
                                </Badge>
                              </InlineStack>

                              <InlineStack align="start" blockAlign="baseline" gap="200">
                                <Text variant="heading2xl" as="span" fontWeight="bold">
                                  ${Math.max(0, calc.trueProfit).toFixed(2)}
                                </Text>
                                <Text variant="headingMd" as="span" tone={calc.trueProfit > 0 ? "success" : "critical"}>
                                  ({Math.max(0, calc.trueMargin)}% Net Margin)
                                </Text>
                              </InlineStack>

                              <Text variant="bodySm" tone="subdued" as="p">
                                Apparent Profit: <strong>${calc.apparentProfit.toFixed(2)}</strong> | Hidden Leakage: <strong>-${calc.totalHidden.toFixed(2)}</strong> ({calc.profitErosion}% eroded)
                              </Text>

                              {/* Polaris Waterfall Bar */}
                              <BlockStack gap="100">
                                <Text variant="bodyXs" fontWeight="semibold" as="span">
                                  Revenue Absorption Waterfall:
                                </Text>
                                <ProgressBar
                                  progress={Math.max(0, Math.min(100, 100 - calc.trueMargin))}
                                  size="small"
                                  tone={calc.trueProfit > 0 ? "highlight" : "critical"}
                                />

                                <InlineStack gap="150" wrap>
                                  <Badge tone="info">COGS {calc.pct(calc.cogs)}%</Badge>
                                  <Badge tone="magic">Packaging {calc.pct(calc.packagingAndHandling)}%</Badge>
                                  <Badge tone="warning">Shipping Gap {calc.pct(calc.shipDeficit)}%</Badge>
                                  <Badge tone="read-only">Gateway {calc.pct(calc.gatewayFee)}%</Badge>
                                  <Badge tone="subdued">Ad & Promo {calc.pct(calc.adSpend + calc.discount)}%</Badge>
                                  <Badge tone="critical">Returns {calc.pct(calc.returnLoss)}%</Badge>
                                </InlineStack>
                              </BlockStack>

                              {/* Diagnostic Alerts */}
                              {calc.diagnosticAlerts.length > 0 && (
                                <BlockStack gap="100">
                                  <Text variant="bodyXs" fontWeight="bold" as="p">
                                    Detected Leakage Points:
                                  </Text>
                                  {calc.diagnosticAlerts.map((msg, i) => (
                                    <Text key={i} variant="bodyXs" as="p">
                                      • {msg}
                                    </Text>
                                  ))}
                                </BlockStack>
                              )}

                              <Button variant="primary" icon={SaveIcon} onClick={handleSaveSkuOverride} fullWidth>
                                Save Merchant SKU Hidden Cost Profile
                              </Button>

                              <Divider />

                              {/* Merchant Save Timing & Over Button (from AI Profit Calculator) */}
                              <BlockStack gap="200">
                                {(() => {
                                  const rec =
                                    merchantList.find((p) => p.productId === selectedProduct?.productId) ||
                                    selectedProduct;
                                  const sessions = Array.isArray(rec?.merchantTimingSessions) ? rec.merchantTimingSessions : [];
                                  const latestSess = sessions[sessions.length - 1];
                                  return (
                                    <BlockStack gap="100">
                                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                        <Text variant="bodyXs" fontWeight="semibold" as="span">
                                          Saved Timing &amp; Over
                                        </Text>
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Start: {formatSavedDateTime(rec?.merchantLastSavedAt)}
                                        </Text>
                                      </InlineStack>
                                      {latestSess?.endTime && (
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Last End: {formatSavedDateTime(latestSess.endTime)} ({formatDuration(latestSess.durationMs)})
                                        </Text>
                                      )}
                                    </BlockStack>
                                  );
                                })()}
                                <InlineStack gap="200" blockAlign="center" wrap>
                                  <Box minWidth="140px">
                                    <Select
                                      label="Duration"
                                      labelHidden
                                      options={TIMING_DURATION_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
                                      value={merchantTimingRange}
                                      onChange={(val) => handleTimingRangeChange("merchant", val)}
                                    />
                                  </Box>
                                  <Button variant="secondary" tone="critical" onClick={handleMerchantOverTiming}>
                                    Over
                                  </Button>
                                  <Button
                                    icon={ViewIcon}
                                    onClick={() => {
                                      setNowMs(Date.now());
                                      setTimingOverviewModal({ open: true, section: "merchant", session: null });
                                    }}
                                  >
                                    Overview
                                  </Button>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>
                        </InlineGrid>
                      </BlockStack>
                    </Card>
                  </Box>

                  {/* CATALOG HIDDEN COST VULNERABILITY MATRIX (Merchant) */}
                  <Card padding="0">
                    <Box padding="400">
                      <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                        <BlockStack gap="100">
                          <Text variant="headingMd" as="h3">
                            Merchant Store Hidden Cost Vulnerability Matrix
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Displays saved products from the AI Profit Calculator ({merchantList.length} saved) evaluated by Merchant Own Store Calculation.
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
                                label="Risk Filter"
                                labelHidden
                                options={[
                                  { label: "All Vulnerabilities", value: "all" },
                                  { label: "Critical Leak (>25%)", value: "critical" },
                                  { label: "Moderate Drain (15-25%)", value: "moderate" },
                                  { label: "Low Impact (<15%)", value: "low" },
                                ]}
                                value={riskFilter}
                                onChange={(val) => setRiskFilter(val)}
                              />
                            </Box>
                          </InlineStack>
                        </Box>
                      </InlineStack>
                    </Box>

                    {merchantList.length === 0 ? (
                      <Box padding="600">
                        <BlockStack gap="200" inlineAlign="center">
                          <Text variant="headingSm" tone="subdued" as="h4">
                            No Saved Products Found in AI Profit Calculator
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            The Hidden Cost Detector audits products saved from the AI Profit Calculator. Save a product profile in the AI Profit Calculator first.
                          </Text>
                          <Button variant="primary" url="/app/profit-calculator">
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
                        itemCount={merchantPagination.totalItems}
                        headings={[
                          { title: "Product / SKU" },
                          { title: "Price" },
                          { title: "COGS" },
                          { title: "Apparent Profit" },
                          { title: "Packaging" },
                          { title: "Shipping Gap" },
                          { title: "Gateway" },
                          { title: "Ad & Promo" },
                          { title: "Returns" },
                          { title: "Hidden Drain" },
                          { title: "True Net Profit" },
                          { title: "Total Profit / Stock" },
                          { title: "Status" },
                          { title: "Action" },
                        ]}
                        selectable={false}
                      >
                        {merchantRowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {merchantMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )}
                    <ListPagination
                      page={merchantPagination.page}
                      totalPages={merchantPagination.totalPages}
                      totalItems={merchantPagination.totalItems}
                      onPageChange={merchantPagination.setPage}
                    />
                  </Card>
                </BlockStack>
              )}

              {/* ========================================================================= */}
              {/* SECTION 2: COMPETITOR STORE PRODUCTS (Competitor Store Calculation) */}
              {/* ========================================================================= */}
              {selectedSectionTab === 1 && (
                <BlockStack gap="500">
                  {/* INTERACTIVE COMPETITOR HIDDEN COST INSPECTOR & SIMULATOR */}
                  <Box id="competitor-inspector-card">
                    <Card>
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <BlockStack gap="100">
                            <Text variant="headingMd" as="h2">
                              Competitor Store Hidden Cost Inspector & Fee Simulator
                            </Text>
                            <Text variant="bodySm" tone="subdued" as="p">
                              Simulate and inspect the hidden operational fee burden of competitor store products configured in Competitor Store Calculation.
                            </Text>
                          </BlockStack>

                          <InlineStack gap="300" wrap blockAlign="center">
                            <Button variant="primary" icon={StoreIcon} onClick={() => setIsCompModalOpen(true)}>
                              Choose Competitor Product
                            </Button>
                            <Button variant="secondary" icon={ArrowRightIcon} onClick={() => navigate("/app/profit-calculator")}>
                              Open AI Profit Calculator
                            </Button>
                          </InlineStack>
                        </InlineStack>

                        {competitorList.length === 0 || !selectedCompetitorProduct?.productId ? (
                          <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <BlockStack gap="100">
                                <Text variant="bodyMd" fontWeight="semibold" as="p">
                                  No competitor store calculations found yet
                                </Text>
                                <Text variant="bodySm" tone="subdued" as="p">
                                  Add a competitor product profile under the &quot;Competitor Store Calculation&quot; tab in the AI Profit Calculator or Competitor Price Intelligence to audit rival hidden costs.
                                </Text>
                              </BlockStack>
                              <Button variant="primary" size="slim" url="/app/profit-calculator">
                                Go to AI Profit Calculator
                              </Button>
                            </InlineStack>
                          </Box>
                        ) : (
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                            <InlineStack align="space-between" blockAlign="center" wrap={false} gap="300">
                              <Box minWidth="0">
                                <InlineStack gap="300" blockAlign="center" wrap={false}>
                                  <Thumbnail size="small" source={selectedCompetitorProduct.imageUrl || StoreIcon} alt={selectedCompetitorProduct.title} />
                                  <BlockStack gap="050">
                                    <InlineStack gap="200" align="start" blockAlign="center" wrap>
                                      <Text variant="bodyMd" fontWeight="bold" as="span">
                                        Auditing Rival: {selectedCompetitorProduct.title}
                                      </Text>
                                      <Badge tone="attention">{selectedCompetitorProduct.competitorStore}</Badge>
                                    </InlineStack>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Benchmarked Store SKU: <strong>{selectedCompetitorProduct.merchantSku}</strong> ({selectedCompetitorProduct.merchantTitle}) | Rival Price: <strong>${competitorCalc.price.toFixed(2)}</strong> | COGS: <strong>${competitorCalc.cogs.toFixed(2)}</strong> | Apparent Profit: <strong>${competitorCalc.apparentProfit.toFixed(2)} ({competitorCalc.apparentMarginPercent}%)</strong>
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              </Box>
                              <Badge tone={competitorCalc.riskLevel === "low" ? "success" : competitorCalc.riskLevel === "moderate" ? "warning" : "critical"}>
                                {competitorCalc.riskLevel === "critical" ? "RIVAL BLEEDING MARGIN" : competitorCalc.riskLevel === "moderate" ? "MODERATE RIVAL DRAIN" : "HEALTHY RIVAL"}
                              </Badge>
                            </InlineStack>
                          </Box>
                        )}

                        {/* Inspector Layout: Left = Fee Inputs / Right = Visual Waterfall & Outcome */}
                        <InlineGrid columns={{ xs: 1, md: "1.2fr 1fr" }} gap="500">
                          {/* Left: Itemized Hidden Fee Inputs */}
                          <BlockStack gap="300">
                            <Text variant="headingSm" as="h4">
                              Competitor Operational Cost Breakdown (Per Unit)
                            </Text>

                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <DollarField
                                label="Competitor Sale Price ($)"
                                value={competitorSkuInputs.salePrice}
                                onChange={(val) => handleCompetitorInputChange("salePrice", val)}
                                error={competitorCostErrors.salePrice}
                                helpText="Rival store retail listing price"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Competitor COGS / Unit Cost ($)"
                                value={competitorSkuInputs.cogs}
                                onChange={(val) => handleCompetitorInputChange("cogs", val)}
                                error={competitorCostErrors.cogs}
                                helpText="Estimated supplier item cost"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Box & Packaging Materials ($)"
                                value={competitorSkuInputs.packagingCost}
                                onChange={(val) => handleCompetitorInputChange("packagingCost", val)}
                                error={competitorCostErrors.packagingCost}
                                helpText="Estimated packaging materials overhead"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Fulfillment / Packing Labor ($)"
                                value={competitorSkuInputs.handlingLabor}
                                onChange={(val) => handleCompetitorInputChange("handlingLabor", val)}
                                error={competitorCostErrors.handlingLabor}
                                helpText="Estimated warehouse and handling labor"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Carrier Shipping Deficit ($)"
                                value={competitorSkuInputs.carrierDeficit}
                                onChange={(val) => handleCompetitorInputChange("carrierDeficit", val)}
                                error={competitorCostErrors.carrierDeficit}
                                helpText="Unrecovered shipping deficit on rival orders"
                                autoComplete="off"
                              />
                              <PercentageRateField
                                label="Payment Gateway Rate (%)"
                                value={competitorSkuInputs.gatewayRate}
                                onChange={(val) => handleCompetitorInputChange("gatewayRate", val)}
                                error={competitorCostErrors.gatewayRate}
                                helpText="Merchant processing rate (e.g. 2.9 for 2.9%)"
                              />
                              <DollarField
                                label="Payment Fixed Fee ($)"
                                value={competitorSkuInputs.gatewayFixed}
                                onChange={(val) => handleCompetitorInputChange("gatewayFixed", val)}
                                error={competitorCostErrors.gatewayFixed}
                                helpText="Processor transaction fee"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Estimated Ad Spend CAC ($)"
                                value={competitorSkuInputs.adSpendPerUnit}
                                onChange={(val) => handleCompetitorInputChange("adSpendPerUnit", val)}
                                error={competitorCostErrors.adSpendPerUnit}
                                helpText="Competitor marketing acquisition per unit"
                                autoComplete="off"
                              />
                              <DollarField
                                label="Discounts & Promo ($)"
                                value={competitorSkuInputs.discountPerUnit}
                                onChange={(val) => handleCompetitorInputChange("discountPerUnit", val)}
                                error={competitorCostErrors.discountPerUnit}
                                helpText="Competitor promotional discount markdown"
                                autoComplete="off"
                              />
                              <PercentageRateField
                                label="Return Rate (%)"
                                value={competitorSkuInputs.returnRate}
                                onChange={(val) => handleCompetitorInputChange("returnRate", val)}
                                error={competitorCostErrors.returnRate}
                                helpText="Competitor refund and return rate (e.g. 6 for 6%)"
                              />
                            </InlineGrid>
                          </BlockStack>

                          {/* Right: Outcome Card with Polaris Waterfall */}
                          <Box
                            background={competitorCalc.riskLevel === "low" ? "bg-surface-success" : competitorCalc.riskLevel === "moderate" ? "bg-surface-caution" : "bg-surface-critical"}
                            padding="400"
                            borderRadius="300"
                            borderWidth="025"
                            borderColor={competitorCalc.riskLevel === "low" ? "border-success" : competitorCalc.riskLevel === "moderate" ? "border-caution" : "border-critical"}
                          >
                            <BlockStack gap="300">
                              <InlineStack align="space-between">
                                <Text variant="headingSm" as="h4">
                                  Loaded Competitor Net Profit
                                </Text>
                                <Badge tone={competitorCalc.riskLevel === "low" ? "success" : competitorCalc.riskLevel === "moderate" ? "warning" : "critical"}>
                                  {competitorCalc.hiddenRatio}% HIDDEN DRAIN
                                </Badge>
                              </InlineStack>

                              <InlineStack align="start" blockAlign="baseline" gap="200">
                                <Text variant="heading2xl" as="span" fontWeight="bold">
                                  ${Math.max(0, competitorCalc.trueProfit).toFixed(2)}
                                </Text>
                                <Text variant="headingMd" as="span" tone={competitorCalc.trueProfit > 0 ? "success" : "critical"}>
                                  ({Math.max(0, competitorCalc.trueMargin)}% Net Margin)
                                </Text>
                              </InlineStack>

                              <Text variant="bodySm" tone="subdued" as="p">
                                Apparent Profit: <strong>${competitorCalc.apparentProfit.toFixed(2)}</strong> | Hidden Leakage: <strong>-${competitorCalc.totalHidden.toFixed(2)}</strong> ({competitorCalc.profitErosion}% eroded)
                              </Text>

                              {/* Polaris Waterfall Bar */}
                              <BlockStack gap="100">
                                <Text variant="bodyXs" fontWeight="semibold" as="span">
                                  Competitor Revenue Absorption Waterfall:
                                </Text>
                                <ProgressBar
                                  progress={Math.max(0, Math.min(100, 100 - competitorCalc.trueMargin))}
                                  size="small"
                                  tone={competitorCalc.trueProfit > 0 ? "highlight" : "critical"}
                                />

                                <InlineStack gap="150" wrap>
                                  <Badge tone="info">COGS {competitorCalc.pct(competitorCalc.cogs)}%</Badge>
                                  <Badge tone="magic">Packaging {competitorCalc.pct(competitorCalc.packagingAndHandling)}%</Badge>
                                  <Badge tone="warning">Shipping Gap {competitorCalc.pct(competitorCalc.shipDeficit)}%</Badge>
                                  <Badge tone="read-only">Gateway {competitorCalc.pct(competitorCalc.gatewayFee)}%</Badge>
                                  <Badge tone="subdued">Ad & Promo {competitorCalc.pct(competitorCalc.adSpend + competitorCalc.discount)}%</Badge>
                                  <Badge tone="critical">Returns {competitorCalc.pct(competitorCalc.returnLoss)}%</Badge>
                                </InlineStack>
                              </BlockStack>

                              {/* Diagnostic Alerts */}
                              {competitorCalc.diagnosticAlerts.length > 0 && (
                                <BlockStack gap="100">
                                  <Text variant="bodyXs" fontWeight="bold" as="p">
                                    Detected Rival Vulnerabilities:
                                  </Text>
                                  {competitorCalc.diagnosticAlerts.map((msg, i) => (
                                    <Text key={i} variant="bodyXs" as="p">
                                      • {msg}
                                    </Text>
                                  ))}
                                </BlockStack>
                              )}

                              <Button variant="primary" icon={SaveIcon} onClick={handleSaveCompetitorOverride} fullWidth>
                                Save Competitor Hidden Cost Profile
                              </Button>

                              <Divider />

                              {/* Competitor Save Timing & Over Button (from AI Profit Calculator) */}
                              <BlockStack gap="200">
                                {(() => {
                                  const rec =
                                    competitorList.find((p) => p.productId === selectedCompetitorProduct?.productId) ||
                                    selectedCompetitorProduct;
                                  const sessions = Array.isArray(rec?.competitorTimingSessions)
                                    ? rec.competitorTimingSessions
                                    : [];
                                  const latestSess = sessions[sessions.length - 1];
                                  return (
                                    <BlockStack gap="100">
                                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                        <Text variant="bodyXs" fontWeight="semibold" as="span">
                                          Saved Timing &amp; Over
                                        </Text>
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Start: {formatSavedDateTime(rec?.competitorLastSavedAt)}
                                        </Text>
                                      </InlineStack>
                                      {latestSess?.endTime && (
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Last End: {formatSavedDateTime(latestSess.endTime)} ({formatDuration(latestSess.durationMs)})
                                        </Text>
                                      )}
                                    </BlockStack>
                                  );
                                })()}
                                <InlineStack gap="200" blockAlign="center" wrap>
                                  <Box minWidth="140px">
                                    <Select
                                      label="Duration"
                                      labelHidden
                                      options={TIMING_DURATION_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
                                      value={competitorTimingRange}
                                      onChange={(val) => handleTimingRangeChange("competitor", val)}
                                    />
                                  </Box>
                                  <Button variant="secondary" tone="critical" onClick={handleCompetitorOverTiming}>
                                    Over
                                  </Button>
                                  <Button
                                    icon={ViewIcon}
                                    onClick={() => {
                                      setNowMs(Date.now());
                                      setTimingOverviewModal({ open: true, section: "competitor", session: null });
                                    }}
                                  >
                                    Overview
                                  </Button>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>
                        </InlineGrid>
                      </BlockStack>
                    </Card>
                  </Box>

                  {/* COMPETITOR HIDDEN COST VULNERABILITY MATRIX */}
                  <Card padding="0">
                    <Box padding="400">
                      <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                        <BlockStack gap="100">
                          <Text variant="headingMd" as="h3">
                            Competitor Store Hidden Cost Vulnerability Matrix
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Displays saved competitor products from Competitor Store Calculation ({competitorList.length} saved) evaluated by loaded hidden costs.
                          </Text>
                        </BlockStack>

                        <Box width={mdUp ? "auto" : "100%"}>
                          <InlineStack gap="300" wrap>
                            <Box minWidth={mdUp ? "240px" : "100%"} maxWidth={mdUp ? "240px" : "100%"}>
                              <TextField
                                label="Search Competitor or Title"
                                labelHidden
                                placeholder="Search competitor, store, or SKU..."
                                value={competitorSearchTerm}
                                onChange={(val) => setCompetitorSearchTerm(val)}
                                autoComplete="off"
                              />
                            </Box>
                            <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                              <Select
                                label="Risk Filter"
                                labelHidden
                                options={[
                                  { label: "All Vulnerabilities", value: "all" },
                                  { label: "Critical Leak (>25%)", value: "critical" },
                                  { label: "Moderate Drain (15-25%)", value: "moderate" },
                                  { label: "Low Impact (<15%)", value: "low" },
                                ]}
                                value={competitorRiskFilter}
                                onChange={(val) => setCompetitorRiskFilter(val)}
                              />
                            </Box>
                          </InlineStack>
                        </Box>
                      </InlineStack>
                    </Box>

                    {competitorList.length === 0 ? (
                      <Box padding="600">
                        <BlockStack gap="200" inlineAlign="center">
                          <Text variant="headingSm" tone="subdued" as="h4">
                            No Saved Competitor Products Found
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Enter competitor details in the AI Profit Calculator under &quot;Competitor Store Calculation&quot; to track their hidden fee footprint here.
                          </Text>
                          <Button variant="primary" url="/app/profit-calculator">
                            Go to AI Profit Calculator
                          </Button>
                        </BlockStack>
                      </Box>
                    ) : filteredCompetitorCatalog.length === 0 ? (
                      <Box padding="600">
                        <Text tone="subdued" alignment="center" as="p">
                          No competitor products match the search filter.
                        </Text>
                      </Box>
                    ) : mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "competitor product", plural: "competitor products" }}
                        itemCount={competitorPagination.totalItems}
                        headings={[
                          { title: "Competitor Product & Store" },
                          { title: "Competitor Price" },
                          { title: "COGS" },
                          { title: "Apparent Profit" },
                          { title: "Packaging" },
                          { title: "Shipping Gap" },
                          { title: "Gateway" },
                          { title: "Ad & Promo" },
                          { title: "Returns" },
                          { title: "Hidden Drain" },
                          { title: "True Net Profit" },
                          { title: "Status" },
                          { title: "Action" },
                        ]}
                        selectable={false}
                      >
                        {competitorRowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {competitorMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )}
                    <ListPagination
                      page={competitorPagination.page}
                      totalPages={competitorPagination.totalPages}
                      totalItems={competitorPagination.totalItems}
                      onPageChange={competitorPagination.setPage}
                    />
                  </Card>
                </BlockStack>
              )}

              {/* ========================================================================= */}
              {/* SECTION 3: COMPARISON PRODUCT CALCULATION (Merchant vs Competitor) */}
              {/* ========================================================================= */}
              {selectedSectionTab === 2 && (
                <BlockStack gap="500">
                  <PlanLockOverlay
                    isLocked={planLimits.lockComparisonSection}
                    title="Comparison Product Calculation Locked"
                    description="Comparison Product Calculation requires Essential or Professional plan. Upgrade to unlock."
                  >
                    <Box id="hc-comparison-calc-section">
                      <Card>
                        <BlockStack gap="400">
                          <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                            <BlockStack gap="100">
                              <Text variant="headingMd" as="h2">
                                Comparison Product Calculation (Hidden Cost Arbitrage)
                              </Text>
                              <Text variant="bodySm" tone="subdued" as="p">
                                Select a Merchant Own Store product and a Competitor Store product to compare hidden cost drain, apparent vs. true net profit, and margin arbitrage.
                              </Text>
                            </BlockStack>
                            <Badge tone="info">Arbitrage &amp; Hidden Drain Engine</Badge>
                          </InlineStack>

                          {merchantList.length === 0 || competitorList.length === 0 ? (
                            <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                              <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                <BlockStack gap="100">
                                  <Text variant="bodyMd" fontWeight="semibold" as="p">
                                    Both Merchant and Competitor saved products are required for comparison
                                  </Text>
                                  <Text variant="bodySm" tone="subdued" as="p">
                                    Save at least one Merchant Own Store product and one Competitor Store product in the AI Profit Calculator to run head-to-head hidden cost comparisons.
                                  </Text>
                                </BlockStack>
                                <Button variant="primary" size="slim" url="/app/profit-calculator">
                                  Go to AI Profit Calculator
                                </Button>
                              </InlineStack>
                            </Box>
                          ) : (
                            <>
                              {/* Two Product Selection Dropdowns */}
                              <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                                <BlockStack gap="300">
                                  <Text variant="headingSm" as="h3">
                                    Select Products for Hidden Cost Comparison
                                  </Text>
                                  <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                                    <BlockStack gap="150">
                                      <Select
                                        label="Select Merchant Own Store Product"
                                        options={merchantList.map((p) => ({
                                          label: `${p.title}${p.variantTitle ? ` [${p.variantTitle}]` : ""} (${p.sku || "No SKU"} • $${Number(p.salePrice || 0).toFixed(2)})`,
                                          value: p.productId,
                                        }))}
                                        value={selectedComparisonMerchant?.productId || ""}
                                        onChange={(val) => setComparisonMerchantProductId(val)}
                                      />
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Source: Merchant Own Store saved hidden cost profiles
                                      </Text>
                                    </BlockStack>

                                    <BlockStack gap="150">
                                      <Select
                                        label="Select Competitor Store Product"
                                        options={competitorList.map((c) => ({
                                          label: `${c.competitorStore || "Competitor"} - ${c.title}${c.variantTitle ? ` [${c.variantTitle}]` : ""} ($${Number(c.salePrice || 0).toFixed(2)})`,
                                          value: c.productId,
                                        }))}
                                        value={selectedComparisonCompetitor?.productId || ""}
                                        onChange={(val) => setComparisonCompetitorProductId(val)}
                                      />
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Source: Competitor Store saved hidden cost profiles
                                      </Text>
                                    </BlockStack>
                                  </InlineGrid>
                                </BlockStack>
                              </Box>

                              {/* Side-by-Side Product Cards & Head-to-Head Hidden Cost Arbitrage */}
                              <InlineGrid columns={{ xs: 1, md: "1fr 1fr" }} gap="400">
                                {/* Left Column: Side-by-Side Product Cards */}
                                <BlockStack gap="300">
                                  {/* Merchant Product Summary Card */}
                                  <Card>
                                    <BlockStack gap="200">
                                      <InlineStack align="space-between" blockAlign="center">
                                        <Text variant="headingSm" as="h4">
                                          Merchant Store Product
                                        </Text>
                                        <Badge tone="info">Your Store</Badge>
                                      </InlineStack>
                                      <InlineStack gap="300" blockAlign="center">
                                        <Box borderWidth="025" borderColor="border-secondary" borderRadius="200" overflowX="hidden" overflowY="hidden">
                                          <Thumbnail
                                            size="medium"
                                            source={selectedComparisonMerchant?.imageUrl || ProductIcon}
                                            alt={selectedComparisonMerchant?.title || "Merchant Product"}
                                          />
                                        </Box>
                                        <BlockStack gap="050">
                                          <InlineStack gap="150" blockAlign="center" wrap>
                                            <Text variant="bodyMd" fontWeight="bold" as="p">
                                              {selectedComparisonMerchant?.title || "No Merchant Product Selected"}
                                            </Text>
                                            {selectedComparisonMerchant?.variantTitle && selectedComparisonMerchant.variantTitle !== "Default Title" && (
                                              <Badge tone="attention" size="small">
                                                {selectedComparisonMerchant.variantTitle}
                                              </Badge>
                                            )}
                                          </InlineStack>
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            SKU: {selectedComparisonMerchant?.sku || "N/A"} | Apparent Profit: ${Number(selectedComparisonMerchant?.apparentProfit || 0).toFixed(2)}
                                          </Text>
                                          <Text variant="bodySm" as="p">
                                            Price: <strong>${comparisonArbitrage.mPrice.toFixed(2)}</strong> | Hidden Drain:{" "}
                                            <Text as="span" fontWeight="bold" tone="critical">
                                              -${comparisonArbitrage.mHidden.toFixed(2)}
                                            </Text>{" "}
                                            | True Net:{" "}
                                            <Text
                                              as="span"
                                              fontWeight="bold"
                                              tone={comparisonArbitrage.mTrueProfit >= 0 ? "success" : "critical"}
                                            >
                                              ${comparisonArbitrage.mTrueProfit.toFixed(2)} ({comparisonArbitrage.mTrueMargin.toFixed(1)}%)
                                            </Text>
                                          </Text>
                                        </BlockStack>
                                      </InlineStack>
                                    </BlockStack>
                                  </Card>

                                  {/* Competitor Product Summary Card */}
                                  <Card>
                                    <BlockStack gap="200">
                                      <InlineStack align="space-between" blockAlign="center">
                                        <Text variant="headingSm" as="h4">
                                          Competitor Target Product
                                        </Text>
                                        <Badge tone="magic">{selectedComparisonCompetitor?.competitorStore || "Competitor Store"}</Badge>
                                      </InlineStack>
                                      <InlineStack gap="300" blockAlign="center">
                                        <Box borderWidth="025" borderColor="border-secondary" borderRadius="200" overflowX="hidden" overflowY="hidden">
                                          <Thumbnail
                                            size="medium"
                                            source={selectedComparisonCompetitor?.imageUrl || StoreIcon}
                                            alt={selectedComparisonCompetitor?.title || "Competitor Product"}
                                          />
                                        </Box>
                                        <BlockStack gap="050">
                                          <InlineStack gap="150" blockAlign="center" wrap>
                                            <Text variant="bodyMd" fontWeight="bold" as="p">
                                              {selectedComparisonCompetitor?.title || "No Competitor Product Selected"}
                                            </Text>
                                            {selectedComparisonCompetitor?.variantTitle && selectedComparisonCompetitor.variantTitle !== "Default Title" && (
                                              <Badge tone="attention" size="small">
                                                {selectedComparisonCompetitor.variantTitle}
                                              </Badge>
                                            )}
                                          </InlineStack>
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            Store: {selectedComparisonCompetitor?.competitorStore || "Competitor"} | Apparent Profit: ${Number(selectedComparisonCompetitor?.apparentProfit || 0).toFixed(2)}
                                          </Text>
                                          <Text variant="bodySm" as="p">
                                            Price: <strong>${comparisonArbitrage.cPrice.toFixed(2)}</strong> | Hidden Drain:{" "}
                                            <Text as="span" fontWeight="bold" tone="critical">
                                              -${comparisonArbitrage.cHidden.toFixed(2)}
                                            </Text>{" "}
                                            | True Net:{" "}
                                            <Text
                                              as="span"
                                              fontWeight="bold"
                                              tone={comparisonArbitrage.cTrueProfit >= 0 ? "success" : "critical"}
                                            >
                                              ${comparisonArbitrage.cTrueProfit.toFixed(2)} ({comparisonArbitrage.cTrueMargin.toFixed(1)}%)
                                            </Text>
                                          </Text>
                                        </BlockStack>
                                      </InlineStack>
                                    </BlockStack>
                                  </Card>
                                </BlockStack>

                                {/* Right Column: Head-to-Head Hidden Cost & Margin Arbitrage */}
                                <Card>
                                  <BlockStack gap="300">
                                    <InlineStack align="space-between" blockAlign="center" wrap>
                                      <Text variant="headingSm" as="h4">
                                        Head-to-Head Hidden Cost Arbitrage
                                      </Text>
                                      <Badge tone="magic">Store vs Competitor</Badge>
                                    </InlineStack>

                                    <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                      <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                        <BlockStack gap="050">
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            Price Difference
                                          </Text>
                                          <Text
                                            variant="bodyMd"
                                            fontWeight="bold"
                                            tone={comparisonArbitrage.priceDiff <= 0 ? "success" : "caution"}
                                            as="p"
                                          >
                                            {comparisonArbitrage.priceDiff < 0
                                              ? `-$${Math.abs(comparisonArbitrage.priceDiff).toFixed(2)} (Cheaper)`
                                              : comparisonArbitrage.priceDiff > 0
                                                ? `+$${comparisonArbitrage.priceDiff.toFixed(2)} (Higher)`
                                                : "$0.00 (Same)"}
                                          </Text>
                                        </BlockStack>
                                      </Box>

                                      <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                        <BlockStack gap="050">
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            Hidden Drain Gap
                                          </Text>
                                          <Text
                                            variant="bodyMd"
                                            fontWeight="bold"
                                            tone={comparisonArbitrage.hiddenDrainDiff <= 0 ? "success" : "critical"}
                                            as="p"
                                          >
                                            {comparisonArbitrage.hiddenDrainDiff <= 0
                                              ? `-$${Math.abs(comparisonArbitrage.hiddenDrainDiff).toFixed(2)} (Lower Drain)`
                                              : `+$${comparisonArbitrage.hiddenDrainDiff.toFixed(2)} (Higher Drain)`}
                                          </Text>
                                        </BlockStack>
                                      </Box>

                                      <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                        <BlockStack gap="050">
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            True Profit Edge / Unit
                                          </Text>
                                          <Text
                                            variant="bodyMd"
                                            fontWeight="bold"
                                            tone={comparisonArbitrage.profitEdge >= 0 ? "success" : "critical"}
                                            as="p"
                                          >
                                            {comparisonArbitrage.profitEdge >= 0
                                              ? `+$${comparisonArbitrage.profitEdge.toFixed(2)}`
                                              : `-$${Math.abs(comparisonArbitrage.profitEdge).toFixed(2)}`}
                                          </Text>
                                        </BlockStack>
                                      </Box>

                                      <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                        <BlockStack gap="050">
                                          <Text variant="bodyXs" tone="subdued" as="p">
                                            True Margin Difference
                                          </Text>
                                          <Text
                                            variant="bodyMd"
                                            fontWeight="bold"
                                            tone={comparisonArbitrage.marginDiff >= 0 ? "success" : "critical"}
                                            as="p"
                                          >
                                            {comparisonArbitrage.marginDiff >= 0
                                              ? `+${comparisonArbitrage.marginDiff.toFixed(1)}%`
                                              : `${comparisonArbitrage.marginDiff.toFixed(1)}%`}
                                          </Text>
                                        </BlockStack>
                                      </Box>
                                    </InlineGrid>

                                    {/* Itemized Hidden Cost Comparison */}
                                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                                      <BlockStack gap="150">
                                        <Text variant="bodyXs" fontWeight="bold" as="p">
                                          Itemized Hidden Cost Comparison (Your Store vs Rival):
                                        </Text>
                                        <InlineStack align="space-between">
                                          <Text variant="bodyXs" tone="subdued" as="span">Packaging &amp; Handling:</Text>
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            ${((selectedComparisonMerchant?.packagingCost || 0) + (selectedComparisonMerchant?.handlingLabor || 0)).toFixed(2)} vs ${((selectedComparisonCompetitor?.packagingCost || 0) + (selectedComparisonCompetitor?.handlingLabor || 0)).toFixed(2)}
                                          </Text>
                                        </InlineStack>
                                        <InlineStack align="space-between">
                                          <Text variant="bodyXs" tone="subdued" as="span">Carrier Shipping Gap:</Text>
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            ${Number(selectedComparisonMerchant?.carrierDeficit || 0).toFixed(2)} vs ${Number(selectedComparisonCompetitor?.carrierDeficit || 0).toFixed(2)}
                                          </Text>
                                        </InlineStack>
                                        <InlineStack align="space-between">
                                          <Text variant="bodyXs" tone="subdued" as="span">Gateway Processing:</Text>
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            ${Number(selectedComparisonMerchant?.gatewayFee || 0).toFixed(2)} vs ${Number(selectedComparisonCompetitor?.gatewayFee || 0).toFixed(2)}
                                          </Text>
                                        </InlineStack>
                                        <InlineStack align="space-between">
                                          <Text variant="bodyXs" tone="subdued" as="span">Ad CAC &amp; Promo:</Text>
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            ${((selectedComparisonMerchant?.adSpendPerUnit || 0) + (selectedComparisonMerchant?.discountPerUnit || 0)).toFixed(2)} vs ${((selectedComparisonCompetitor?.adSpendPerUnit || 0) + (selectedComparisonCompetitor?.discountPerUnit || 0)).toFixed(2)}
                                          </Text>
                                        </InlineStack>
                                        <InlineStack align="space-between">
                                          <Text variant="bodyXs" tone="subdued" as="span">Return Amortization:</Text>
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            ${Number(selectedComparisonMerchant?.amortizedReturnLoss || 0).toFixed(2)} vs ${Number(selectedComparisonCompetitor?.amortizedReturnLoss || 0).toFixed(2)}
                                          </Text>
                                        </InlineStack>
                                      </BlockStack>
                                    </Box>

                                    {/* AI Strategic Verdict */}
                                    <Box
                                      background="bg-surface-magic"
                                      padding="300"
                                      borderRadius="200"
                                      borderColor="border-magic"
                                      borderWidth="025"
                                    >
                                      <BlockStack gap="100">
                                        <Text variant="bodyXs" fontWeight="bold" as="p">
                                          AI Strategic Verdict:
                                        </Text>
                                        <Text variant="bodyXs" as="p">
                                          {comparisonArbitrage.verdict}
                                        </Text>
                                      </BlockStack>
                                    </Box>

                                    <InlineGrid columns={2} gap="200">
                                      <Button
                                        variant="secondary"
                                        onClick={() => {
                                          if (selectedComparisonMerchant) {
                                            handleSelectProduct(selectedComparisonMerchant);
                                            setSelectedSectionTab(0);
                                          }
                                        }}
                                      >
                                        Inspect Own SKU
                                      </Button>
                                      <Button
                                        variant="secondary"
                                        onClick={() => {
                                          if (selectedComparisonCompetitor) {
                                            handleSelectCompetitorProduct(selectedComparisonCompetitor);
                                            setSelectedSectionTab(1);
                                          }
                                        }}
                                      >
                                        Inspect Rival SKU
                                      </Button>
                                    </InlineGrid>
                                  </BlockStack>
                                </Card>
                              </InlineGrid>
                            </>
                          )}
                        </BlockStack>
                      </Card>
                    </Box>
                  </PlanLockOverlay>

                  {/* COMPARISON HIDDEN COST VULNERABILITY MATRIX */}
                  <Card padding="0">
                    <Box padding="400">
                      <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                        <BlockStack gap="100">
                          <Text variant="headingMd" as="h3">
                            Comparison Hidden Cost Matrix - Merchant vs Competitor
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Head-to-head hidden operational drain and true net profit comparison across paired store and rival SKUs ({filteredComparisonList.length} pairs).
                          </Text>
                        </BlockStack>

                        <Box width={mdUp ? "auto" : "100%"}>
                          <InlineStack gap="300" wrap>
                            <Box minWidth={mdUp ? "240px" : "100%"} maxWidth={mdUp ? "240px" : "100%"}>
                              <TextField
                                label="Search Comparison or Store"
                                labelHidden
                                placeholder="Search product, store, or SKU..."
                                value={comparisonSearchTerm}
                                onChange={(val) => setComparisonSearchTerm(val)}
                                autoComplete="off"
                              />
                            </Box>
                            <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                              <Select
                                label="Risk Filter"
                                labelHidden
                                options={[
                                  { label: "All Vulnerabilities", value: "all" },
                                  { label: "Critical Leak (>25%)", value: "critical" },
                                  { label: "Moderate Drain (15-25%)", value: "moderate" },
                                  { label: "Low Impact (<15%)", value: "low" },
                                ]}
                                value={comparisonRiskFilter}
                                onChange={(val) => setComparisonRiskFilter(val)}
                              />
                            </Box>
                          </InlineStack>
                        </Box>
                      </InlineStack>
                    </Box>

                    {pairedComparisonList.length === 0 ? (
                      <Box padding="600">
                        <BlockStack gap="200" inlineAlign="center">
                          <Text variant="headingSm" tone="subdued" as="h4">
                            No Paired Comparison Products Found
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Save Merchant and Competitor products in the AI Profit Calculator to compare their hidden cost structures here.
                          </Text>
                          <Button variant="primary" url="/app/profit-calculator">
                            Go to AI Profit Calculator
                          </Button>
                        </BlockStack>
                      </Box>
                    ) : filteredComparisonList.length === 0 ? (
                      <Box padding="600">
                        <Text tone="subdued" alignment="center" as="p">
                          No paired products match the search filter.
                        </Text>
                      </Box>
                    ) : mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "comparison pair", plural: "comparison pairs" }}
                        itemCount={comparisonPagination.totalItems}
                        headings={[
                          { title: "Your Product" },
                          { title: "Competitor Target" },
                          { title: "Price Comparison" },
                          { title: "Hidden Drain (You vs Rival)" },
                          { title: "Your True Net" },
                          { title: "Rival True Net" },
                          { title: "Profit Edge" },
                          { title: "Status" },
                          { title: "Action" },
                        ]}
                        selectable={false}
                      >
                        {comparisonRowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {comparisonMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )}
                    <ListPagination
                      page={comparisonPagination.page}
                      totalPages={comparisonPagination.totalPages}
                      totalItems={comparisonPagination.totalItems}
                      onPageChange={comparisonPagination.setPage}
                    />
                  </Card>
                </BlockStack>
              )}
            </BlockStack>

            {/* MODAL 1: STORE-WIDE DEFAULT SETTINGS */}
            <Modal
              open={isSettingsModalOpen}
              onClose={() => setIsSettingsModalOpen(false)}
              title="Store-wide Hidden Cost Default Rates"
              primaryAction={{
                content: "Save Store Defaults",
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
                      Configure baseline store defaults for operational expenses that do not appear in product supplier invoices. These rates apply automatically to both Merchant and Competitor calculation baselines unless overridden per SKU.
                    </Text>

                    <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                      <DollarField
                        label="Default Box & Packaging ($)"
                        value={settingsForm.defaultPackagingCost}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultPackagingCost: val })}
                        helpText="Custom box, mailer, tape, packing paper, flyer"
                        autoComplete="off"
                      />
                      <DollarField
                        label="Default Handling Labor ($)"
                        value={settingsForm.defaultHandlingLabor}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultHandlingLabor: val })}
                        helpText="Labor cost to pick, pack, and prepare an order"
                        autoComplete="off"
                      />
                      <DollarField
                        label="Default Carrier Deficit ($)"
                        value={settingsForm.defaultCarrierDeficit}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultCarrierDeficit: val })}
                        helpText="Average carrier fee minus shipping charged"
                        autoComplete="off"
                      />
                      <PercentageRateField
                        label="Payment Gateway Rate (%)"
                        value={settingsForm.defaultGatewayRate}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultGatewayRate: val })}
                        helpText="Percentage charged by payment processor (e.g. 2.9 for 2.9%)"
                      />
                      <DollarField
                        label="Payment Gateway Fixed ($)"
                        value={settingsForm.defaultGatewayFixed}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultGatewayFixed: val })}
                        helpText="Per transaction fee (typically $0.30)"
                        autoComplete="off"
                      />
                      <PercentageRateField
                        label="Default Return Rate (%)"
                        value={settingsForm.defaultReturnRate}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultReturnRate: val })}
                        helpText="Store average return rate (e.g. 6 for 6%)"
                      />
                      <DollarField
                        label="Return Processing Cost ($)"
                        value={settingsForm.defaultReturnProcessingCost}
                        onChange={(val) => setSettingsForm({ ...settingsForm, defaultReturnProcessingCost: val })}
                        helpText="Restocking, reverse shipping, inspection fee"
                        autoComplete="off"
                      />
                    </InlineGrid>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 2: COLLECTION & PRODUCT CHOOSER (MERCHANT PRODUCTS) */}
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
                            padding="200"
                            borderRadius="200"
                            background="bg-surface-secondary"
                            borderWidth="025"
                            borderColor="border"
                          >
                            <Button
                              variant="tertiary"
                              fullWidth
                              textAlign="left"
                              onClick={() => {
                                setChosenCollection({ id: "all", title: "All Saved Products" });
                                setModalStep("products");
                              }}
                            >
                              <InlineStack align="space-between" blockAlign="center">
                                <Text variant="bodyMd" fontWeight="bold" as="span">
                                  All Saved Products
                                </Text>
                                <Badge tone="info">{merchantList.length} saved</Badge>
                              </InlineStack>
                            </Button>
                          </Box>

                          {modalCollectionsPagination.paginatedItems.map((col) => {
                            const countInSaved = merchantList.filter(
                              (p) => p.collectionIds && p.collectionIds.includes(col.id)
                            ).length;

                            return (
                              <Box
                                key={col.id}
                                padding="200"
                                borderRadius="200"
                                background="bg-surface"
                                borderWidth="025"
                                borderColor="border"
                              >
                                <Button
                                  variant="tertiary"
                                  fullWidth
                                  textAlign="left"
                                  onClick={() => {
                                    setChosenCollection(col);
                                    setModalStep("products");
                                  }}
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
                                padding="200"
                                borderRadius="200"
                                background={
                                  selectedProduct?.productId === prod.productId
                                    ? "bg-surface-selected"
                                    : "bg-surface"
                                }
                                borderWidth="025"
                                borderColor="border"
                              >
                                <Button
                                  variant="tertiary"
                                  fullWidth
                                  textAlign="left"
                                  onClick={() => {
                                    handleSelectProduct(prod);
                                    setIsModalOpen(false);
                                  }}
                                >
                                  <InlineStack align="space-between" blockAlign="center">
                                    <InlineStack gap="300" blockAlign="center">
                                      <Thumbnail size="small" source={prod.imageUrl || ProductIcon} alt={prod.title} />
                                      <BlockStack gap="050">
                                        <Text variant="bodyMd" fontWeight="bold" as="span">
                                          {prod.title}
                                        </Text>
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          SKU: {prod.sku} | Price: ${prod.salePrice.toFixed(2)} | COGS: ${prod.cogs.toFixed(2)}
                                        </Text>
                                      </BlockStack>
                                    </InlineStack>
                                    <Badge tone={prod.riskLevel === "low" ? "success" : prod.riskLevel === "moderate" ? "warning" : "critical"}>
                                      {prod.riskLevel === "critical" ? "CRITICAL" : prod.riskLevel === "moderate" ? "MODERATE" : "HEALTHY"}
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

            {/* MODAL 3: COMPETITOR PRODUCT CHOOSER */}
            <Modal
              open={isCompModalOpen}
              onClose={() => setIsCompModalOpen(false)}
              title="Select Competitor Store Product"
              primaryAction={{
                content: "Close",
                onAction: () => setIsCompModalOpen(false),
              }}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="400">
                    <TextField
                      label="Search Competitors"
                      value={compModalSearchQuery}
                      onChange={(val) => setCompModalSearchQuery(val)}
                      placeholder="Search by competitor store, title, or SKU..."
                      autoComplete="off"
                      prefix={<Icon source={SearchIcon} />}
                    />

                    <Scrollable shadow>
                      {filteredModalCompetitors.length === 0 ? (
                        <Box padding="400">
                          <Text tone="subdued" alignment="center" as="p">
                            No competitor products found. Add them under Competitor Store Calculation in the AI Profit Calculator.
                          </Text>
                        </Box>
                      ) : (
                        <BlockStack gap="200">
                          {modalCompetitorsPagination.paginatedItems.map((comp) => (
                            <Box
                              key={comp.productId}
                              padding="200"
                              borderRadius="200"
                              background={
                                selectedCompetitorProduct?.productId === comp.productId
                                  ? "bg-surface-selected"
                                  : "bg-surface"
                              }
                              borderWidth="025"
                              borderColor="border"
                            >
                              <Button
                                variant="tertiary"
                                fullWidth
                                textAlign="left"
                                onClick={() => {
                                  handleSelectCompetitorProduct(comp);
                                  setIsCompModalOpen(false);
                                }}
                              >
                                <InlineStack align="space-between" blockAlign="center">
                                  <InlineStack gap="300" blockAlign="center">
                                    <Thumbnail size="small" source={comp.imageUrl || StoreIcon} alt={comp.title} />
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center">
                                        <Badge tone="attention">{comp.competitorStore}</Badge>
                                        <Text variant="bodyMd" fontWeight="bold" as="span">
                                          {comp.title}
                                        </Text>
                                      </InlineStack>
                                      <Text variant="bodyXs" tone="subdued" as="span">
                                        Benchmarked: {comp.merchantSku} ({comp.merchantTitle}) | Price: ${comp.salePrice.toFixed(2)} | COGS: ${comp.cogs.toFixed(2)}
                                      </Text>
                                    </BlockStack>
                                  </InlineStack>
                                  <Badge tone={comp.riskLevel === "low" ? "success" : comp.riskLevel === "moderate" ? "warning" : "critical"}>
                                    {comp.riskLevel === "critical" ? "CRITICAL" : comp.riskLevel === "moderate" ? "MODERATE" : "HEALTHY"}
                                  </Badge>
                                </InlineStack>
                              </Button>
                            </Box>
                          ))}
                          <ListPagination
                            page={modalCompetitorsPagination.page}
                            totalPages={modalCompetitorsPagination.totalPages}
                            totalItems={modalCompetitorsPagination.totalItems}
                            onPageChange={modalCompetitorsPagination.setPage}
                          />
                        </BlockStack>
                      )}
                    </Scrollable>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 4: EDIT MERCHANT HIDDEN COST PROFILE */}
            <Modal
              open={editMerchantModalOpen}
              onClose={() => {
                setEditMerchantModalOpen(false);
                setEditMerchantErrors({});
              }}
              title={`Edit Hidden Cost Profile - ${editMerchantData?.title || ""}`}
              primaryAction={{
                content: "Save Profile Changes",
                icon: SaveIcon,
                onAction: handleSaveEditMerchant,
                disabled: Boolean(editMerchantCalc && editMerchantCalc.rawTrueNetProfit < 0),
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => {
                    setEditMerchantModalOpen(false);
                    setEditMerchantErrors({});
                  },
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {editMerchantData && editMerchantCalc && (
                    <BlockStack gap="400">
                      <Banner
                        tone={
                          editMerchantCalc.riskLevel === "critical"
                            ? "critical"
                            : editMerchantCalc.riskLevel === "moderate"
                              ? "warning"
                              : "success"
                        }
                        title={`Status: ${editMerchantCalc.riskLevel.toUpperCase()} - True Net Profit: $${editMerchantCalc.trueNetProfit.toFixed(2)} (${editMerchantCalc.trueMarginPercent}%)`}
                      >
                        <Text variant="bodySm" as="p">
                          Apparent Profit: ${editMerchantCalc.apparentProfit.toFixed(2)} ({editMerchantCalc.apparentMarginPercent}%) | Total Hidden Drain: ${editMerchantCalc.totalHidden.toFixed(2)} ({editMerchantCalc.hiddenRatio}% of price)
                        </Text>
                      </Banner>

                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <TextField
                          label="Product Title"
                          value={editMerchantData.title}
                          onChange={(val) => setEditMerchantData({ ...editMerchantData, title: val })}
                          autoComplete="off"
                        />
                        <TextField
                          label="SKU"
                          value={editMerchantData.sku}
                          onChange={(val) => setEditMerchantData({ ...editMerchantData, sku: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Sale Price ($)"
                          value={editMerchantData.salePrice}
                          onChange={(val) => handleEditMerchantInputChange("salePrice", val)}
                          error={editMerchantErrors.salePrice}
                          autoComplete="off"
                        />
                        <DollarField
                          label="COGS / Supplier Cost ($)"
                          value={editMerchantData.cogs}
                          onChange={(val) => handleEditMerchantInputChange("cogs", val)}
                          error={editMerchantErrors.cogs}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Packaging Material Cost ($)"
                          value={editMerchantData.packagingCost}
                          onChange={(val) => handleEditMerchantInputChange("packagingCost", val)}
                          error={editMerchantErrors.packagingCost}
                          helpText="Box, poly mailer, tape, flyers"
                          autoComplete="off"
                        />
                        <DollarField
                          label="Handling & Fulfillment Labor ($)"
                          value={editMerchantData.handlingLabor}
                          onChange={(val) => handleEditMerchantInputChange("handlingLabor", val)}
                          error={editMerchantErrors.handlingLabor}
                          helpText="Staff pick, pack, label labor per unit"
                          autoComplete="off"
                        />
                        <DollarField
                          label="Shipping Gap / Carrier Deficit ($)"
                          value={editMerchantData.carrierDeficit}
                          onChange={(val) => handleEditMerchantInputChange("carrierDeficit", val)}
                          error={editMerchantErrors.carrierDeficit}
                          helpText="Carrier rate minus shipping collected"
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Payment Gateway Rate (%)"
                          value={editMerchantData.gatewayRate}
                          onChange={(val) => handleEditMerchantInputChange("gatewayRate", val)}
                          error={editMerchantErrors.gatewayRate}
                          helpText="e.g. 2.9 for 2.9%"
                        />
                        <DollarField
                          label="Payment Gateway Fixed ($)"
                          value={editMerchantData.gatewayFixed}
                          onChange={(val) => handleEditMerchantInputChange("gatewayFixed", val)}
                          error={editMerchantErrors.gatewayFixed}
                          helpText="Per transaction fee (typically $0.30)"
                          autoComplete="off"
                        />
                        <DollarField
                          label="Ad Spend / CAC Per Unit ($)"
                          value={editMerchantData.adSpendPerUnit}
                          onChange={(val) => handleEditMerchantInputChange("adSpendPerUnit", val)}
                          error={editMerchantErrors.adSpendPerUnit}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Discount / Promo Per Unit ($)"
                          value={editMerchantData.discountPerUnit}
                          onChange={(val) => handleEditMerchantInputChange("discountPerUnit", val)}
                          error={editMerchantErrors.discountPerUnit}
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Return Rate (%)"
                          value={editMerchantData.returnRate}
                          onChange={(val) => handleEditMerchantInputChange("returnRate", val)}
                          error={editMerchantErrors.returnRate}
                          helpText="e.g. 6 for 6%"
                        />
                        <DollarField
                          label="Return Processing Cost ($)"
                          value={editMerchantData.returnCost}
                          onChange={(val) => handleEditMerchantInputChange("returnCost", val)}
                          error={editMerchantErrors.returnCost}
                          helpText="Restocking, return shipping, inspection"
                          autoComplete="off"
                        />
                        <TextField
                          label="Operational Notes"
                          value={editMerchantData.notes}
                          onChange={(val) => setEditMerchantData({ ...editMerchantData, notes: val })}
                          autoComplete="off"
                        />
                      </InlineGrid>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 5: DELETE MERCHANT CONFIRMATION */}
            <Modal
              open={deleteMerchantModalOpen}
              onClose={() => setDeleteMerchantModalOpen(false)}
              title="Delete Hidden Cost Profile"
              primaryAction={{
                content: "Delete Profile",
                destructive: true,
                onAction: handleConfirmDeleteMerchant,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setDeleteMerchantModalOpen(false),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="300">
                    <Banner tone="critical">
                      <Text variant="bodyMd" as="p">
                        Are you sure you want to delete the cost profile for <strong>{deleteMerchantItem?.title}</strong> (SKU: {deleteMerchantItem?.sku || "N/A"})?
                      </Text>
                    </Banner>
                    <Text variant="bodySm" tone="subdued" as="p">
                      This will remove the product and all associated SKU-level hidden cost overrides from the Hidden Cost Detector.
                    </Text>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 6: EDIT COMPETITOR HIDDEN COST PROFILE */}
            <Modal
              open={editCompetitorModalOpen}
              onClose={() => {
                setEditCompetitorModalOpen(false);
                setEditCompetitorErrors({});
              }}
              title={`Edit Competitor Profile - ${editCompetitorData?.title || ""}`}
              primaryAction={{
                content: "Save Competitor Changes",
                icon: SaveIcon,
                onAction: handleSaveEditCompetitor,
                disabled: Boolean(editCompetitorCalc && editCompetitorCalc.rawTrueNetProfit < 0),
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => {
                    setEditCompetitorModalOpen(false);
                    setEditCompetitorErrors({});
                  },
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {editCompetitorData && editCompetitorCalc && (
                    <BlockStack gap="400">
                      <Banner
                        tone={
                          editCompetitorCalc.riskLevel === "critical"
                            ? "critical"
                            : editCompetitorCalc.riskLevel === "moderate"
                              ? "warning"
                              : "success"
                        }
                        title={`Status: ${editCompetitorCalc.riskLevel.toUpperCase()} - Competitor True Profit: $${editCompetitorCalc.trueNetProfit.toFixed(2)} (${editCompetitorCalc.trueMarginPercent}%)`}
                      >
                        <Text variant="bodySm" as="p">
                          Apparent Profit: ${editCompetitorCalc.apparentProfit.toFixed(2)} ({editCompetitorCalc.apparentMarginPercent}%) | Total Hidden Drain: ${editCompetitorCalc.totalHidden.toFixed(2)} ({editCompetitorCalc.hiddenRatio}% of price)
                        </Text>
                      </Banner>

                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <TextField
                          label="Competitor Store Name"
                          value={editCompetitorData.competitorStore}
                          onChange={(val) => setEditCompetitorData({ ...editCompetitorData, competitorStore: val })}
                          autoComplete="off"
                        />
                        <TextField
                          label="Competitor Product Title"
                          value={editCompetitorData.title}
                          onChange={(val) => setEditCompetitorData({ ...editCompetitorData, title: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Competitor Sale Price ($)"
                          value={editCompetitorData.salePrice}
                          onChange={(val) => handleEditCompetitorInputChange("salePrice", val)}
                          error={editCompetitorErrors.salePrice}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Estimated COGS ($)"
                          value={editCompetitorData.cogs}
                          onChange={(val) => handleEditCompetitorInputChange("cogs", val)}
                          error={editCompetitorErrors.cogs}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Packaging Material Cost ($)"
                          value={editCompetitorData.packagingCost}
                          onChange={(val) => handleEditCompetitorInputChange("packagingCost", val)}
                          error={editCompetitorErrors.packagingCost}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Handling Labor ($)"
                          value={editCompetitorData.handlingLabor}
                          onChange={(val) => handleEditCompetitorInputChange("handlingLabor", val)}
                          error={editCompetitorErrors.handlingLabor}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Shipping Gap / Deficit ($)"
                          value={editCompetitorData.carrierDeficit}
                          onChange={(val) => handleEditCompetitorInputChange("carrierDeficit", val)}
                          error={editCompetitorErrors.carrierDeficit}
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Payment Gateway Rate (%)"
                          value={editCompetitorData.gatewayRate}
                          onChange={(val) => handleEditCompetitorInputChange("gatewayRate", val)}
                          error={editCompetitorErrors.gatewayRate}
                          helpText="e.g. 2.9 for 2.9%"
                        />
                        <DollarField
                          label="Payment Gateway Fixed ($)"
                          value={editCompetitorData.gatewayFixed}
                          onChange={(val) => handleEditCompetitorInputChange("gatewayFixed", val)}
                          error={editCompetitorErrors.gatewayFixed}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Ad Spend / CAC Per Unit ($)"
                          value={editCompetitorData.adSpendPerUnit}
                          onChange={(val) => handleEditCompetitorInputChange("adSpendPerUnit", val)}
                          error={editCompetitorErrors.adSpendPerUnit}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Discount / Promo Per Unit ($)"
                          value={editCompetitorData.discountPerUnit}
                          onChange={(val) => handleEditCompetitorInputChange("discountPerUnit", val)}
                          error={editCompetitorErrors.discountPerUnit}
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Return Rate (%)"
                          value={editCompetitorData.returnRate}
                          onChange={(val) => handleEditCompetitorInputChange("returnRate", val)}
                          error={editCompetitorErrors.returnRate}
                          helpText="e.g. 6 for 6%"
                        />
                        <DollarField
                          label="Return Processing Cost ($)"
                          value={editCompetitorData.returnCost}
                          onChange={(val) => handleEditCompetitorInputChange("returnCost", val)}
                          error={editCompetitorErrors.returnCost}
                          autoComplete="off"
                        />
                        <TextField
                          label="Notes"
                          value={editCompetitorData.notes}
                          onChange={(val) => setEditCompetitorData({ ...editCompetitorData, notes: val })}
                          autoComplete="off"
                        />
                      </InlineGrid>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 7: DELETE COMPETITOR CONFIRMATION */}
            <Modal
              open={deleteCompetitorModalOpen}
              onClose={() => setDeleteCompetitorModalOpen(false)}
              title="Delete Competitor Benchmark"
              primaryAction={{
                content: "Delete Benchmark",
                destructive: true,
                onAction: handleConfirmDeleteCompetitor,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setDeleteCompetitorModalOpen(false),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="300">
                    <Banner tone="critical">
                      <Text variant="bodyMd" as="p">
                        Are you sure you want to delete the competitor benchmark <strong>{deleteCompetitorItem?.title}</strong> ({deleteCompetitorItem?.competitorStore})?
                      </Text>
                    </Banner>
                    <Text variant="bodySm" tone="subdued" as="p">
                      This will remove the competitor comparison and its hidden fee overrides from the Hidden Cost Detector.
                    </Text>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL 8: VIEW HIDDEN COST CALCULATION BREAKDOWN */}
            <Modal
              open={Boolean(viewCalcModalData)}
              onClose={() => setViewCalcModalData(null)}
              title={`Hidden Cost Calculation: ${viewCalcModalData?.item?.title || "Product"}`}
              secondaryActions={[
                {
                  content: "Close",
                  onAction: () => setViewCalcModalData(null),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {viewCalcModalData && (() => {
                    const { type, item } = viewCalcModalData;
                    const price = Number(item.salePrice || 0);
                    const cogs = Number(item.cogs || 0);
                    const apparentProfit = Number((item.apparentProfit !== undefined ? item.apparentProfit : price - cogs).toFixed(2));
                    const apparentMargin = Number((item.apparentMarginPercent !== undefined ? item.apparentMarginPercent : price > 0 ? (apparentProfit / price) * 100 : 0).toFixed(1));
                    const pkgLabor = Number(((item.packagingCost || 0) + (item.handlingLabor || 0)).toFixed(2));
                    const carrierDeficit = Number(item.carrierDeficit || 0);
                    const gatewayFee = Number(item.gatewayFee || 0);
                    const marketingPromo = Number(((item.adSpendPerUnit || 0) + (item.discountPerUnit || 0)).toFixed(2));
                    const returnLoss = Number(item.amortizedReturnLoss || 0);
                    const totalHidden = Number((item.totalHiddenCost !== undefined ? item.totalHiddenCost : pkgLabor + carrierDeficit + gatewayFee + marketingPromo + returnLoss).toFixed(2));
                    const trueProfit = Number((item.trueNetProfit !== undefined ? item.trueNetProfit : apparentProfit - totalHidden).toFixed(2));
                    const trueMargin = Number((item.trueMarginPercent !== undefined ? item.trueMarginPercent : price > 0 ? (trueProfit / price) * 100 : 0).toFixed(1));
                    const hiddenRatio = Number((item.hiddenRatio !== undefined ? item.hiddenRatio : price > 0 ? (totalHidden / price) * 100 : 0).toFixed(1));

                    return (
                      <BlockStack gap="400">
                        <InlineStack gap="300" blockAlign="center">
                          <Thumbnail size="small" source={item.imageUrl || ProductIcon} alt={item.title} />
                          <BlockStack gap="050">
                            <Text variant="bodyMd" fontWeight="bold">{item.title}</Text>
                            <Text variant="bodyXs" tone="subdued">
                              SKU: {item.sku || "N/A"} • {type === "competitor" ? item.competitorStore || "Competitor Store" : "Merchant Own Store"}
                            </Text>
                          </BlockStack>
                        </InlineStack>

                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="200">
                            <Text variant="bodySm" fontWeight="bold">Step-by-Step Hidden Cost Calculation</Text>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodySm">1. Selling Price</Text>
                              <Text variant="bodySm" fontWeight="semibold">${price.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">2. AI Profit Calculator Deductions (COGS, Ship, Fee, Ads, Ret)</Text>
                              <Text variant="bodySm" tone="subdued">-${(price - apparentProfit).toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" fontWeight="semibold">AI Profit Calculator Net Profit (Starting Point)</Text>
                              <Text variant="bodySm" fontWeight="semibold">${apparentProfit.toFixed(2)} ({apparentMargin}%)</Text>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">3. Hidden Packaging &amp; Fulfillment Labor</Text>
                              <Text variant="bodySm" tone="critical">-${pkgLabor.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">4. Extra Carrier / Shipping Deficit</Text>
                              <Text variant="bodySm" tone="critical">-${carrierDeficit.toFixed(2)}</Text>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodySm" fontWeight="semibold" tone="caution">Total Hidden Drain</Text>
                              <Text variant="bodySm" fontWeight="semibold" tone="caution">-${totalHidden.toFixed(2)} ({hiddenRatio}% of price)</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyMd" fontWeight="bold" tone={trueProfit > 0 ? "success" : "critical"}>
                                True Net Profit (${apparentProfit.toFixed(2)} − ${totalHidden.toFixed(2)})
                              </Text>
                              <Text variant="bodyMd" fontWeight="bold" tone={trueProfit > 0 ? "success" : "critical"}>
                                ${trueProfit.toFixed(2)} ({trueMargin}%)
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        </Box>
                      </BlockStack>
                    );
                  })()}
                </Box>
              </Modal.Section>
            </Modal>

            {/* Profit & Margin Timing Overview Modal */}
            <Modal
              open={timingOverviewModal.open}
              onClose={() => setTimingOverviewModal((prev) => ({ ...prev, open: false }))}
              title={
                timingOverviewModal.section === "competitor"
                  ? "Competitor Profit & Margin Timing Overview"
                  : "Merchant Profit & Margin Timing Overview"
              }
              size="large"
              secondaryActions={[
                {
                  content: "Close",
                  onAction: () => setTimingOverviewModal((prev) => ({ ...prev, open: false })),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {(() => {
                    const isComp = timingOverviewModal.section === "competitor";
                    const activeRange = isComp ? competitorTimingRange : merchantTimingRange;
                    const setActiveRange = (val) => handleTimingRangeChange(isComp ? "competitor" : "merchant", val);
                    const rangeOpt = TIMING_DURATION_OPTIONS.find((o) => o.value === activeRange) || TIMING_DURATION_OPTIONS[2];
                    const targetProd = isComp
                      ? competitorList.find((p) => p.productId === selectedCompetitorProduct?.productId) || selectedCompetitorProduct
                      : merchantList.find((p) => p.productId === selectedProduct?.productId) || selectedProduct;

                    let rawHistory = isComp
                      ? targetProd?.competitorSavedHistory || []
                      : targetProd?.merchantSavedHistory || [];

                    if (rawHistory.length === 0 && targetProd?.productId) {
                      const fallbackSavedAt = isComp
                        ? targetProd.competitorLastSavedAt
                        : targetProd.merchantLastSavedAt;
                      if (fallbackSavedAt && Number(targetProd.salePrice || 0) > 0) {
                        const fallbackProfit = Math.max(0, Number(targetProd.trueNetProfit ?? targetProd.apparentProfit ?? 0));
                        const fallbackMargin = Math.max(0, Number(targetProd.trueMarginPercent ?? targetProd.apparentMarginPercent ?? 0));
                        rawHistory = [
                          {
                            savedAt: fallbackSavedAt,
                            salePrice: Number(targetProd.salePrice || 0),
                            totalDeductions: Number((Number(targetProd.salePrice || 0) - fallbackProfit).toFixed(2)),
                            netProfit: fallbackProfit,
                            netMarginPercent: fallbackMargin,
                            status: fallbackProfit <= 0 ? "losing" : fallbackMargin < 15 ? "warning" : "healthy",
                          },
                        ];
                      }
                    }

                    const cutoffMs = rangeOpt.ms > 0 ? nowMs - rangeOpt.ms : 0;
                    const filteredHistory = rawHistory
                      .filter((entry) => {
                        if (cutoffMs <= 0 || !entry.savedAt) return true;
                        const ts = new Date(entry.savedAt).getTime();
                        return Number.isNaN(ts) || ts >= cutoffMs;
                      })
                      .slice()
                      .sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());

                    const count = filteredHistory.length;
                    const avgProfit =
                      count > 0
                        ? filteredHistory.reduce((s, r) => s + Math.max(0, Number(r.netProfit || 0)), 0) / count
                        : 0;
                    const avgMargin =
                      count > 0
                        ? filteredHistory.reduce((s, r) => s + Math.max(0, Number(r.netMarginPercent || 0)), 0) / count
                        : 0;
                    const latest = filteredHistory[0];
                    const earliest = filteredHistory[count - 1];
                    const profitDelta =
                      count >= 2
                        ? Math.max(0, Number(latest.netProfit || 0)) - Math.max(0, Number(earliest.netProfit || 0))
                        : 0;
                    const marginDelta =
                      count >= 2
                        ? Math.max(0, Number(latest.netMarginPercent || 0)) - Math.max(0, Number(earliest.netMarginPercent || 0))
                        : 0;

                    const timingSessions = (
                      isComp
                        ? targetProd?.competitorTimingSessions || []
                        : targetProd?.merchantTimingSessions || []
                    )
                      .slice()
                      .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
                    const latestSession = timingOverviewModal.session || timingSessions[0] || null;

                    return (
                      <BlockStack gap="400">
                        {latestSession && (
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" wrap>
                                <Text variant="headingXs" as="h5">
                                  Latest Completed Timing Session (Start → End)
                                </Text>
                                <Badge tone="info">{`Duration: ${formatDuration(latestSession.durationMs)}`}</Badge>
                              </InlineStack>
                              <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="p">Start Time (Profile Saved)</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="p">
                                    {formatSavedDateTime(latestSession.startTime)}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Profit: ${Number(latestSession.startProfit || 0).toFixed(2)} ({Number(latestSession.startMargin || 0).toFixed(1)}%)
                                  </Text>
                                  {!isComp && (
                                    <Text variant="bodyXs" as="p">
                                      Total Profit:{" "}
                                      {(() => {
                                        const fallbackStock = latestSession.startStockOnHand ?? targetProd?.stockOnHand;
                                        const val = latestSession.startTotalProfit ?? (fallbackStock !== null && fallbackStock !== undefined ? Number((Number(latestSession.startProfit || 0) * Number(fallbackStock)).toFixed(2)) : null);
                                        return val === null || val === undefined
                                          ? "Unavailable"
                                          : `$${Number(val).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                                      })()}
                                      {" • "}Stock: {latestSession.startStockOnHand ?? targetProd?.stockOnHand ?? "Unavailable"}
                                      {(latestSession.startStockOnHand ?? targetProd?.stockOnHand) !== null && (latestSession.startStockOnHand ?? targetProd?.stockOnHand) !== undefined ? " units" : ""}
                                    </Text>
                                  )}
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="p">End Time (Marked Over)</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="p">
                                    {formatSavedDateTime(latestSession.endTime)}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Profit: ${Number(latestSession.endProfit || 0).toFixed(2)} ({Number(latestSession.endMargin || 0).toFixed(1)}%)
                                  </Text>
                                  {!isComp && (
                                    <Text variant="bodyXs" as="p">
                                      Total Profit:{" "}
                                      {(() => {
                                        const fallbackStock = latestSession.endStockOnHand ?? targetProd?.stockOnHand;
                                        const val = latestSession.endTotalProfit ?? (fallbackStock !== null && fallbackStock !== undefined ? Number((Number(latestSession.endProfit || 0) * Number(fallbackStock)).toFixed(2)) : null);
                                        return val === null || val === undefined
                                          ? "Unavailable"
                                          : `$${Number(val).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                                      })()}
                                      {" • "}Stock: {latestSession.endStockOnHand ?? targetProd?.stockOnHand ?? "Unavailable"}
                                      {(latestSession.endStockOnHand ?? targetProd?.stockOnHand) !== null && (latestSession.endStockOnHand ?? targetProd?.stockOnHand) !== undefined ? " units" : ""}
                                    </Text>
                                  )}
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="p">Profit &amp; Margin Change</Text>
                                  {(() => {
                                    const pDiff = Number(latestSession.endProfit || 0) - Number(latestSession.startProfit || 0);
                                    const mDiff = Number(latestSession.endMargin || 0) - Number(latestSession.startMargin || 0);
                                    return (
                                      <Text
                                        variant="bodyMd"
                                        fontWeight="bold"
                                        tone={pDiff >= 0 ? "success" : "critical"}
                                        as="p"
                                      >
                                        {pDiff >= 0 ? `+$${pDiff.toFixed(2)}` : `-$${Math.abs(pDiff).toFixed(2)}`} (
                                        {mDiff >= 0 ? `+${mDiff.toFixed(1)}%` : `${mDiff.toFixed(1)}%`})
                                      </Text>
                                    );
                                  })()}
                                  {!isComp &&
                                    latestSession.startTotalProfit !== null &&
                                    latestSession.startTotalProfit !== undefined &&
                                    latestSession.endTotalProfit !== null &&
                                    latestSession.endTotalProfit !== undefined && (
                                      <Text
                                        variant="bodySm"
                                        fontWeight="semibold"
                                        tone={latestSession.endTotalProfit - latestSession.startTotalProfit >= 0 ? "success" : "critical"}
                                        as="p"
                                      >
                                        Total Profit Change:{" "}
                                        {latestSession.endTotalProfit - latestSession.startTotalProfit >= 0 ? "+" : "-"}$
                                        {Math.abs(latestSession.endTotalProfit - latestSession.startTotalProfit).toFixed(2)}
                                      </Text>
                                    )}
                                </BlockStack>
                              </InlineGrid>
                            </BlockStack>
                          </Box>
                        )}

                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <BlockStack gap="050">
                            <Text variant="headingSm" as="h4">
                              {targetProd?.title || "Selected Product"}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              Showing saved {isComp ? "competitor" : "merchant"} profit &amp; margin snapshots from AI Profit Calculator for:{" "}
                              <strong>{rangeOpt.label}</strong>
                            </Text>
                          </BlockStack>
                          <Box minWidth="180px">
                            <Select
                              label="Time Duration"
                              labelHidden
                              options={TIMING_DURATION_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
                              value={activeRange}
                              onChange={setActiveRange}
                            />
                          </Box>
                        </InlineStack>

                        <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued" as="p">Saved Snapshots</Text>
                              <Text variant="headingMd" fontWeight="bold" as="p">{count}</Text>
                            </BlockStack>
                          </Box>
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued" as="p">Avg Net Profit</Text>
                              <Text variant="headingMd" fontWeight="bold" as="p">${avgProfit.toFixed(2)}</Text>
                            </BlockStack>
                          </Box>
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued" as="p">Avg Net Margin</Text>
                              <Text variant="headingMd" fontWeight="bold" as="p">{avgMargin.toFixed(1)}%</Text>
                            </BlockStack>
                          </Box>
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued" as="p">Period Change</Text>
                              <Text
                                variant="headingMd"
                                fontWeight="bold"
                                tone={profitDelta >= 0 ? "success" : "critical"}
                                as="p"
                              >
                                {profitDelta >= 0 ? `+$${profitDelta.toFixed(2)}` : `-$${Math.abs(profitDelta).toFixed(2)}`} (
                                {marginDelta >= 0 ? `+${marginDelta.toFixed(1)}%` : `${marginDelta.toFixed(1)}%`})
                              </Text>
                            </BlockStack>
                          </Box>
                        </InlineGrid>

                        {filteredHistory.length === 0 ? (
                          <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                            <Text variant="bodySm" tone="subdued" as="p" alignment="center">
                              No saved snapshots recorded in this time duration yet. Save this product profile in AI Profit Calculator to track profit and margin over time.
                            </Text>
                          </Box>
                        ) : (
                          <>
                            {mdUp && (
                              <IndexTable
                                resourceName={{ singular: "snapshot", plural: "snapshots" }}
                                itemCount={filteredHistory.length}
                                selectable={false}
                                headings={[
                                  { title: "Saved Date & Time" },
                                  { title: "Selling Price" },
                                  { title: "Total Costs" },
                                  { title: "Net Profit" },
                                  { title: "Net Margin %" },
                                  { title: "Status" },
                                ]}
                              >
                                {filteredHistory.map((row, idx) => (
                                  <IndexTable.Row id={`${idx}-${row.savedAt}`} key={`${idx}-${row.savedAt}`} position={idx}>
                                    <IndexTable.Cell>{formatSavedDateTime(row.savedAt)}</IndexTable.Cell>
                                    <IndexTable.Cell>${Number(row.salePrice || 0).toFixed(2)}</IndexTable.Cell>
                                    <IndexTable.Cell>${Number(row.totalDeductions || 0).toFixed(2)}</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <Text as="span" fontWeight="semibold">
                                        ${Math.max(0, Number(row.netProfit || 0)).toFixed(2)}
                                      </Text>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{Math.max(0, Number(row.netMarginPercent || 0)).toFixed(1)}%</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <Badge
                                        tone={
                                          row.status === "healthy"
                                            ? "success"
                                            : row.status === "warning"
                                              ? "warning"
                                              : "critical"
                                        }
                                      >
                                        {String(row.status || "healthy").toUpperCase()}
                                      </Badge>
                                    </IndexTable.Cell>
                                  </IndexTable.Row>
                                ))}
                              </IndexTable>
                            )}
                            <TimingSnapshotCards
                              snapshots={filteredHistory}
                              formatSavedDateTime={formatSavedDateTime}
                            />
                          </>
                        )}

                        {timingSessions.length > 0 && (
                          <>
                            {mdUp && (
                              <BlockStack gap="200">
                                <Text variant="headingXs" as="h5">
                                  Completed Start → End Timing Sessions ({timingSessions.length})
                                </Text>
                                <IndexTable
                                  resourceName={{ singular: "session", plural: "sessions" }}
                                  itemCount={timingSessions.length}
                                  selectable={false}
                                  headings={[
                                    { title: "Start Time" },
                                    { title: "End Time" },
                                    { title: "Duration" },
                                    { title: "Start Profit / Margin" },
                                    { title: "End Profit / Margin" },
                                    ...(!isComp
                                      ? [
                                        { title: "Start Total Profit / Stock" },
                                        { title: "End Total Profit / Stock" },
                                      ]
                                      : []),
                                  ]}
                                >
                                  {timingSessions.map((sess, idx) => (
                                    <IndexTable.Row id={`sess-${idx}-${sess.endTime}`} key={`sess-${idx}-${sess.endTime}`} position={idx}>
                                      <IndexTable.Cell>{formatSavedDateTime(sess.startTime)}</IndexTable.Cell>
                                      <IndexTable.Cell>{formatSavedDateTime(sess.endTime)}</IndexTable.Cell>
                                      <IndexTable.Cell>{formatDuration(sess.durationMs)}</IndexTable.Cell>
                                      <IndexTable.Cell>
                                        ${Number(sess.startProfit || 0).toFixed(2)} ({Number(sess.startMargin || 0).toFixed(1)}%)
                                      </IndexTable.Cell>
                                      <IndexTable.Cell>
                                        ${Number(sess.endProfit || 0).toFixed(2)} ({Number(sess.endMargin || 0).toFixed(1)}%)
                                      </IndexTable.Cell>
                                      {!isComp && (
                                        <IndexTable.Cell>
                                          {(() => {
                                            const fallbackStock = sess.startStockOnHand ?? targetProd?.stockOnHand;
                                            const val = sess.startTotalProfit ?? (fallbackStock !== null && fallbackStock !== undefined ? Number((Number(sess.startProfit || 0) * Number(fallbackStock)).toFixed(2)) : null);
                                            return val === null || val === undefined
                                              ? "Unavailable"
                                              : `$${Number(val).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${Number(fallbackStock || 0).toLocaleString()} units`;
                                          })()}
                                        </IndexTable.Cell>
                                      )}
                                      {!isComp && (
                                        <IndexTable.Cell>
                                          {(() => {
                                            const fallbackStock = sess.endStockOnHand ?? targetProd?.stockOnHand;
                                            const val = sess.endTotalProfit ?? (fallbackStock !== null && fallbackStock !== undefined ? Number((Number(sess.endProfit || 0) * Number(fallbackStock)).toFixed(2)) : null);
                                            return val === null || val === undefined
                                              ? "Unavailable"
                                              : `$${Number(val).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${Number(fallbackStock || 0).toLocaleString()} units`;
                                          })()}
                                        </IndexTable.Cell>
                                      )}
                                    </IndexTable.Row>
                                  ))}
                                </IndexTable>
                              </BlockStack>
                            )}
                            <TimingSessionCards
                              sessions={timingSessions}
                              formatSavedDateTime={formatSavedDateTime}
                              formatDuration={formatDuration}
                            />
                          </>
                        )}
                      </BlockStack>
                    );
                  })()}
                </Box>
              </Modal.Section>
            </Modal>

            {/* MODAL: SET PRODUCT COSTS & HIDDEN COSTS FOR REAL-TIME ORDER ITEM */}
            <Modal
              open={Boolean(rtCostModalItem)}
              onClose={() => setRtCostModalItem(null)}
              title={`Set Costs & Hidden Costs — ${rtCostModalItem?.title || ""}`}
              primaryAction={{
                content: "Save Costs & Audit",
                icon: SaveIcon,
                onAction: handleSaveRtProductCosts,
              }}
              secondaryActions={[
                {
                  content: "Open in AI Profit Calculator",
                  icon: ArrowRightIcon,
                  onClick: () => {
                    setRtCostModalItem(null);
                    navigate("/app/profit-calculator");
                  },
                },
                {
                  content: "Cancel",
                  onAction: () => setRtCostModalItem(null),
                },
              ]}
            >
              <Modal.Section>
                <BlockStack gap="400">
                  <Text as="p" variant="bodySm" tone="subdued">
                    Set the COGS and hidden operational costs for <strong>{rtCostModalItem?.title}</strong>
                    {rtCostModalItem?.sku ? ` (SKU: ${rtCostModalItem.sku})` : ""} so real-time synced orders compute true net profit and hidden drain.
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <DollarField
                      label="Sale Price ($)"
                      value={rtCostForm.salePrice}
                      onChange={(val) => handleRtCostInputChange("salePrice", val)}
                      error={rtCostErrors.salePrice}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Product Cost / COGS ($)"
                      value={rtCostForm.cogs}
                      onChange={(val) => handleRtCostInputChange("cogs", val)}
                      error={rtCostErrors.cogs}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Base Shipping Cost ($)"
                      value={rtCostForm.shippingCost}
                      onChange={(val) => handleRtCostInputChange("shippingCost", val)}
                      error={rtCostErrors.shippingCost}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Carrier Shipping Deficit ($)"
                      value={rtCostForm.carrierDeficit}
                      onChange={(val) => handleRtCostInputChange("carrierDeficit", val)}
                      error={rtCostErrors.carrierDeficit}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Box & Packaging ($)"
                      value={rtCostForm.packagingCost}
                      onChange={(val) => handleRtCostInputChange("packagingCost", val)}
                      error={rtCostErrors.packagingCost}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Handling / Packing Labor ($)"
                      value={rtCostForm.handlingLabor}
                      onChange={(val) => handleRtCostInputChange("handlingLabor", val)}
                      error={rtCostErrors.handlingLabor}
                      autoComplete="off"
                    />
                    <PercentageRateField
                      label="Payment Gateway Rate (%)"
                      value={rtCostForm.gatewayRate}
                      onChange={(val) => handleRtCostInputChange("gatewayRate", val)}
                      error={rtCostErrors.gatewayRate}
                    />
                    <DollarField
                      label="Payment Fixed Fee ($)"
                      value={rtCostForm.gatewayFixed}
                      onChange={(val) => handleRtCostInputChange("gatewayFixed", val)}
                      error={rtCostErrors.gatewayFixed}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Ad Spend / CAC ($)"
                      value={rtCostForm.adSpendPerUnit}
                      onChange={(val) => handleRtCostInputChange("adSpendPerUnit", val)}
                      error={rtCostErrors.adSpendPerUnit}
                      autoComplete="off"
                    />
                    <DollarField
                      label="Discount / Promo ($)"
                      value={rtCostForm.discountPerUnit}
                      onChange={(val) => handleRtCostInputChange("discountPerUnit", val)}
                      error={rtCostErrors.discountPerUnit}
                      autoComplete="off"
                    />
                    <PercentageRateField
                      label="Return Rate (%)"
                      value={rtCostForm.returnRate}
                      onChange={(val) => handleRtCostInputChange("returnRate", val)}
                      error={rtCostErrors.returnRate}
                    />
                    <DollarField
                      label="Return Processing Cost ($)"
                      value={rtCostForm.returnCost}
                      onChange={(val) => handleRtCostInputChange("returnCost", val)}
                      error={rtCostErrors.returnCost}
                      autoComplete="off"
                    />
                  </InlineGrid>
                </BlockStack>
              </Modal.Section>
            </Modal>

            {/* MODAL: REAL-TIME PRODUCT DAY-WISE, MONTH-WISE, YEAR-WISE HIDDEN COST & PROFIT BREAKDOWN */}
            <Modal
              open={Boolean(rtDetailProduct)}
              onClose={() => setRtDetailProduct(null)}
              title={rtDetailProduct ? `${rtDetailProduct.title} — Hidden Cost, Profit & Margin Breakdown` : "Product Profit Breakdown"}
              size="large"
              secondaryActions={[
                {
                  content: "Close",
                  onAction: () => setRtDetailProduct(null),
                },
              ]}
            >
              <Modal.Section>
                {isLoadingRtHistory ? (
                  <Box padding="600">
                    <Text as="p" alignment="center" tone="subdued">
                      Loading day-to-day, month-wise, and year-wise hidden cost &amp; profit breakdown...
                    </Text>
                  </Box>
                ) : productHistoryFetcher.data?.intent === "product_order_history" && !productHistoryFetcher.data?.ok ? (
                  <Banner tone="critical">
                    {productHistoryFetcher.data?.error || "Unable to load product profit history."}
                  </Banner>
                ) : rtHistoryData ? (() => {
                  const defaultPkg = parseFloat(settingsForm.defaultPackagingCost || "1.80") || 0;
                  const defaultLabor = parseFloat(settingsForm.defaultHandlingLabor || "1.20") || 0;
                  const defaultDeficit = parseFloat(settingsForm.defaultCarrierDeficit || "0") || 0;
                  const mp = rtDetailProduct?.matchedProfile;
                  const pkgLaborPerUnit = mp ? (Number(mp.packagingCost || 0) + Number(mp.handlingLabor || 0)) : (defaultPkg + defaultLabor);
                  const deficitPerUnit = mp ? Number(mp.carrierDeficit || 0) : defaultDeficit;
                  const extraHiddenPerUnit = pkgLaborPerUnit + deficitPerUnit;

                  const sumUnits = Number(rtHistoryData.summary.unitsSold || 0);
                  const sumNetSales = Number(rtHistoryData.summary.netSales || 0);
                  const sumExtraPkgLabor = pkgLaborPerUnit * sumUnits;
                  const sumExtraDeficit = deficitPerUnit * sumUnits;
                  const sumExtraHidden = extraHiddenPerUnit * sumUnits;
                  const sumTotalCost = Number(rtHistoryData.summary.totalCost || 0) + sumExtraHidden;
                  const sumTrueProfit = Number(rtHistoryData.summary.netProfit || 0) - sumExtraHidden;
                  const sumTrueMargin = sumNetSales > 0 ? Number(((sumTrueProfit / sumNetSales) * 100).toFixed(1)) : 0;
                  const hasProfile = Boolean(rtDetailProduct?.hasCostProfile || mp);

                  const rowsRaw =
                    rtHistoryGranularity === "monthly"
                      ? rtHistoryData.monthly
                      : rtHistoryGranularity === "yearly"
                        ? rtHistoryData.yearly
                        : rtHistoryData.daily;

                  const rows = (rowsRaw || []).map((row) => {
                    const u = Number(row.unitsSold || 0);
                    const ns = Number(row.netSales || 0);
                    const extra = extraHiddenPerUnit * u;
                    const totalCost = Number(row.totalCost || 0) + extra;
                    const trueProfit = Number(row.netProfit || 0) - extra;
                    const trueMargin = ns > 0 ? Number(((trueProfit / ns) * 100).toFixed(1)) : 0;
                    return {
                      ...row,
                      extraHidden: extra,
                      trueTotalCost: totalCost,
                      trueNetProfit: trueProfit,
                      trueMarginPercent: trueMargin,
                    };
                  });

                  const periodHeading =
                    rtHistoryGranularity === "monthly"
                      ? "Month"
                      : rtHistoryGranularity === "yearly"
                        ? "Year"
                        : "Date";

                  return (
                    <BlockStack gap="400">
                      <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">Total Units Sold</Text>
                            <Text as="p" variant="headingMd">{rtHistoryData.summary.unitsSold}</Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Across {rtHistoryData.summary.orders} order(s)
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Net Sales</Text>
                            <Text as="p" variant="headingMd">{fmtMoney(sumNetSales)}</Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Avg {fmtMoney(rtHistoryData.summary.avgSellingPrice)} / unit
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Hidden + Total Cost</Text>
                            <Text as="p" variant="headingMd" tone={hasProfile ? "critical" : "subdued"}>
                              {hasProfile ? fmtMoney(sumTotalCost) : "-"}
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              {hasProfile
                                ? `Pkg/Labor ${fmtMoney(sumExtraPkgLabor)} · Deficit ${fmtMoney(sumExtraDeficit)}`
                                : "Missing COGS / Costs"}
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time True Net Profit</Text>
                            {hasProfile ? (
                              <>
                                <Text
                                  as="p"
                                  variant="headingMd"
                                  tone={sumTrueProfit >= 0 ? "success" : "critical"}
                                >
                                  {fmtMoney(sumTrueProfit)}
                                </Text>
                                <Badge tone={sumTrueMargin >= 25 ? "success" : sumTrueMargin >= 15 ? "info" : sumTrueMargin >= 0 ? "warning" : "critical"}>
                                  {`${sumTrueMargin}% true margin`}
                                </Badge>
                              </>
                            ) : (
                              <>
                                <Text as="p" variant="headingMd" tone="subdued">-</Text>
                                <Badge tone="warning">Missing COGS &amp; Costs</Badge>
                              </>
                            )}
                          </BlockStack>
                        </Box>
                      </InlineGrid>

                      <Text as="p" variant="bodySm" tone="subdued">
                        {hasProfile
                          ? `Cost & Hidden Breakdown — COGS: ${fmtMoney(rtHistoryData.summary.cogs)} · Shipping: ${fmtMoney(rtHistoryData.summary.shipping)} · Carrier Deficit: ${fmtMoney(sumExtraDeficit)} · Pkg & Labor: ${fmtMoney(sumExtraPkgLabor)} · Gateway Fees: ${fmtMoney(rtHistoryData.summary.gatewayFee)} · Ads: ${fmtMoney(rtHistoryData.summary.ads)} · Discount: ${fmtMoney(rtHistoryData.summary.simDiscount)} · Returns: ${fmtMoney(rtHistoryData.summary.returnLoss)}`
                          : "No COGS or unit cost profile saved for this product yet. Click Set Costs in the table to calculate Total Cost, True Net Profit, and True Margin."}
                      </Text>

                      <Divider />

                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <Text as="h3" variant="headingSm">
                          Hidden Cost, Profit &amp; Margin Timeline
                        </Text>
                        <ButtonGroup variant="segmented">
                          <Button
                            pressed={rtHistoryGranularity === "daily"}
                            onClick={() => setRtHistoryGranularity("daily")}
                          >
                            Day-to-Day
                          </Button>
                          <Button
                            pressed={rtHistoryGranularity === "monthly"}
                            onClick={() => setRtHistoryGranularity("monthly")}
                          >
                            Month-wise
                          </Button>
                          <Button
                            pressed={rtHistoryGranularity === "yearly"}
                            onClick={() => setRtHistoryGranularity("yearly")}
                          >
                            Year-wise
                          </Button>
                        </ButtonGroup>
                      </InlineStack>

                      {rows.length === 0 ? (
                        <Banner tone="info">
                          No synced order history found for this product.
                        </Banner>
                      ) : !mdUp ? (
                        <BlockStack gap="250">
                          {rows.map((row, idx) => (
                            <Box
                              key={`rth-hc-mobile-${row.key}-${idx}`}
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
                                  {hasProfile ? (
                                    <Badge tone={row.trueMarginPercent >= 25 ? "success" : row.trueMarginPercent >= 15 ? "info" : row.trueMarginPercent >= 0 ? "warning" : "critical"}>
                                      {`${row.trueMarginPercent}%`}
                                    </Badge>
                                  ) : (
                                    <Text as="span" variant="bodySm" tone="subdued">-</Text>
                                  )}
                                </InlineStack>
                                <InlineGrid columns={2} gap="200">
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Orders</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{row.orders}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Units Sold</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{row.unitsSold}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Net Sales</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(row.netSales)}</Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Pkg &amp; Labor + Deficit</Text>
                                    <Text as="span" variant="bodySm" tone="critical" fontWeight="medium">
                                      {fmtMoney(row.extraHidden)}
                                    </Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">Total Cost</Text>
                                    <Text as="span" variant="bodySm" fontWeight="semibold">
                                      {hasProfile ? fmtMoney(row.trueTotalCost) : "-"}
                                    </Text>
                                  </BlockStack>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">True Net Profit</Text>
                                    {hasProfile ? (
                                      <Text as="span" variant="bodySm" fontWeight="bold" tone={row.trueNetProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(row.trueNetProfit)}
                                      </Text>
                                    ) : (
                                      <Text as="span" variant="bodySm" tone="subdued">-</Text>
                                    )}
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
                            { title: periodHeading },
                            { title: "Orders" },
                            { title: "Units Sold" },
                            { title: "Net Sales" },
                            { title: "Pkg & Labor + Deficit" },
                            { title: "Total Cost" },
                            { title: "True Net Profit" },
                            { title: "True Margin" },
                          ]}
                        >
                          {rows.map((row, idx) => (
                            <IndexTable.Row id={`rth-hc-${row.key}-${idx}`} key={`rth-hc-${row.key}-${idx}`} position={idx}>
                              <IndexTable.Cell>
                                <Text as="span" fontWeight="semibold">{row.label}</Text>
                              </IndexTable.Cell>
                              <IndexTable.Cell>{row.orders}</IndexTable.Cell>
                              <IndexTable.Cell>{row.unitsSold}</IndexTable.Cell>
                              <IndexTable.Cell>{fmtMoney(row.netSales)}</IndexTable.Cell>
                              <IndexTable.Cell>
                                <Text as="span" tone="critical" fontWeight="medium">
                                  {fmtMoney(row.extraHidden)}
                                </Text>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                {hasProfile ? fmtMoney(row.trueTotalCost) : <Text as="p" alignment="center" tone="subdued">-</Text>}
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                {hasProfile ? (
                                  <Text as="span" fontWeight="semibold" tone={row.trueNetProfit >= 0 ? "success" : "critical"}>
                                    {fmtMoney(row.trueNetProfit)}
                                  </Text>
                                ) : (
                                  <Text as="p" alignment="center" tone="subdued">-</Text>
                                )}
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                {hasProfile ? (
                                  <Badge tone={row.trueMarginPercent >= 25 ? "success" : row.trueMarginPercent >= 15 ? "info" : row.trueMarginPercent >= 0 ? "warning" : "critical"}>
                                    {`${row.trueMarginPercent}%`}
                                  </Badge>
                                ) : (
                                  <Text as="p" alignment="center" tone="subdued">-</Text>
                                )}
                              </IndexTable.Cell>
                            </IndexTable.Row>
                          ))}
                        </IndexTable>
                      )}
                    </BlockStack>
                  );
                })() : null}
              </Modal.Section>
            </Modal>
          </>
        )}
      </Box>
    </Page>
  );
}
