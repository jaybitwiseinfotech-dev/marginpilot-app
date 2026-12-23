import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useLoaderData, useFetcher } from "react-router";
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
  Banner,
  Badge,
  IndexTable,
  Divider,
  Box,
  Modal,
  Icon,
  Tabs,
  Thumbnail,
  RadioButton,
  Pagination,
  ResourceList,
  ResourceItem,
  EmptySearchResult,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  FolderIcon,
  SaveIcon,
  RefreshIcon,
  CheckIcon,
  ArrowRightIcon,
  ProductIcon,
  UploadIcon,
  StoreIcon,
  EditIcon,
  DeleteIcon,
  ViewIcon,
  ImageIcon,
  PlusIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit, applyUnitCap } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import {
  fetchAllShopifyProducts,
  getShopifyProductImageUrl,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import ListPagination, { usePagination } from "../components/ListPagination";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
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

function computeCompetitorHiddenCosts(comp, profile, settings, fallbackId = "comp-primary") {
  if (!comp || !(comp.storeName || Number(comp.salePrice || 0) > 0 || comp.title)) {
    return null;
  }
  const compEco = calculateCompetitorEconomics(
    { ...comp, competitorId: comp.competitorId || fallbackId },
    profile,
    {
      hiddenCostSummary: {
        settings,
        profitLeakageSettings: settings?.profitLeakageSettings || null,
      },
    }
  );

  return {
    ...comp,
    competitorId: compEco.competitorId,
    calculatorNetProfit: comp.netProfit,
    calculatorNetMarginPercent: comp.netMarginPercent,
    packagingCost: compEco.packagingCost,
    handlingLabor: compEco.handlingLabor,
    carrierDeficit: compEco.carrierDeficit,
    totalDeductions: compEco.totalCost,
    netProfit: compEco.netProfit,
    netMarginPercent: compEco.netMarginPercent,
    status:
      compEco.netProfit <= 0
        ? "losing"
        : compEco.netMarginPercent < 15
          ? "warning"
          : "healthy",
  };
}

function applyHiddenCostMetrics(profile, settings) {
  const eco = calculateMerchantEconomics(profile, {
    hiddenCostSummary: {
      settings,
      profitLeakageSettings: settings?.profitLeakageSettings || null,
    },
  });
  const packagingCost = eco.packagingCost;
  const handlingLabor = eco.handlingLabor;
  const carrierDeficit = eco.carrierDeficit;
  const totalDeductions = eco.totalCost;
  const netProfit = eco.netProfit;
  const netMarginPercent = eco.netMarginPercent;
  const status = netProfit <= 0 ? "losing" : netMarginPercent < 15 ? "warning" : "healthy";

  const rawCompetitors =
    Array.isArray(profile.competitors) && profile.competitors.length > 0
      ? profile.competitors
      : profile.competitor && (profile.competitor.storeName || profile.competitor.salePrice > 0 || profile.competitor.title)
        ? [profile.competitor]
        : [];

  const competitors = rawCompetitors
    .map((c, idx) => computeCompetitorHiddenCosts(c, profile, settings, `comp-${idx + 1}`))
    .filter(Boolean);

  const competitor =
    computeCompetitorHiddenCosts(profile.competitor, profile, settings) ||
    competitors[0] ||
    profile.competitor;

  return {
    ...profile,
    calculatorNetProfit: profile.netProfit,
    calculatorNetMarginPercent: profile.netMarginPercent,
    packagingCost,
    handlingLabor,
    carrierDeficit,
    totalDeductions: Number(totalDeductions.toFixed(2)),
    netProfit,
    netMarginPercent,
    status,
    competitor,
    competitors,
  };
}

export const shouldRevalidate = ({ formData, defaultShouldRevalidate }) => {
  const intent = formData?.get("intent");
  if (intent === "over-timing" || intent === "product_order_history") {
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

  // 1. Fetch real collections and all paginated products from Shopify Admin GraphQL API
  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
      includeInventory: false,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.error("[GraphQL] Failed to query store products/collections:", err.message);
  }

  // 2. Fetch stored cost profiles from MongoDB backend (saved products only)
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

  let hiddenCostSettings = null;
  try {
    const response = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`
    );
    if (response.ok) {
      const data = await response.json();
      const baseSettings = data.data?.settings || {};
      hiddenCostSettings = {
        ...baseSettings,
        profitLeakageSettings: data.data?.profitLeakageSettings || null,
      };
    } else {
      console.warn("[Backend] Hidden costs API returned status:", response.status);
    }
  } catch (error) {
    console.warn("[Backend] Hidden costs API call error:", error.message);
  }

  // 3. Map all Shopify products & their variants into catalog objects for selection
  let allCatalogProducts = [];

  if (shopifyProducts.length > 0) {
    allCatalogProducts = shopifyProducts.flatMap((sp) => {
      const variants = sp.variants?.nodes?.length > 0 ? sp.variants.nodes : [null];
      const collectionIds = sp.collections?.nodes?.map((c) => c.id) || [];

      return variants.map((variant, idx) => {
        const variantId = variant?.id || "";
        const rawVariantTitle = variant?.title || "";
        const variantTitle = rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";

        const existing = mongoProfiles.find(
          (m) =>
            m.productId === sp.id &&
            ((m.variantId || "") === variantId || (!m.variantId && idx === 0))
        );

        const salePrice = existing ? existing.salePrice : parseFloat(variant?.price) || 0;
        const cogs = existing
          ? existing.cogs
          : parseFloat(variant?.inventoryItem?.unitCost?.amount) || 0;
        const shippingCost = existing ? existing.shippingCost : 0;
        const paymentGatewayRate = existing ? existing.paymentGatewayRate : 0;
        const paymentGatewayFixed = existing ? existing.paymentGatewayFixed : 0;
        const adSpendPerUnit = existing ? existing.adSpendPerUnit : 0;
        const discountPerUnit = existing ? existing.discountPerUnit : 0;
        const returnRate = existing ? existing.returnRate : 0;
        const returnCostPerUnit = existing ? existing.returnCostPerUnit : 0;

        const gwFee = salePrice > 0 ? (salePrice * paymentGatewayRate + paymentGatewayFixed) : 0;
        const returnLoss = returnRate * returnCostPerUnit;
        const totalDeductions =
          cogs + shippingCost + gwFee + adSpendPerUnit + discountPerUnit + returnLoss;
        const netProfit = salePrice - totalDeductions;
        const netMarginPercent = salePrice > 0 ? (netProfit / salePrice) * 100 : 0;

        let status = "healthy";
        if (netProfit <= 0) status = "losing";
        else if (netMarginPercent < 15) status = "warning";

        return {
          productId: sp.id,
          variantId,
          variantTitle: existing?.variantTitle || variantTitle,
          title: sp.title,
          sku: variant?.sku || "SKU-PROD",
          imageUrl: getShopifyProductImageUrl(sp, variant),
          collectionIds,
          salePrice: Number(salePrice.toFixed(2)),
          cogs: Number(cogs.toFixed(2)),
          shippingCost: Number(shippingCost.toFixed(2)),
          paymentGatewayRate,
          paymentGatewayFixed,
          gatewayFee: Number(gwFee.toFixed(2)),
          adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
          discountPerUnit: Number(discountPerUnit.toFixed(2)),
          returnRate,
          returnCostPerUnit: Number(returnCostPerUnit.toFixed(2)),
          amortizedReturnLoss: Number(returnLoss.toFixed(2)),
          totalDeductions: Number(totalDeductions.toFixed(2)),
          netProfit: Number(netProfit.toFixed(2)),
          netMarginPercent: Number(netMarginPercent.toFixed(1)),
          status: existing?.status || status,
          isSaved: !!existing,
        };
      });
    });
  }

  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  // Initial saved products are strictly those real products saved in MongoDB
  const savedProductsInitial = (mongoProfiles || [])
    .filter((p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku))
    .map((p) => {
      const { variant: matchedVariant, imageUrl: shopifyImg } =
        findShopifyMatch(shopifyLookup, {
          productId: p.productId,
          variantId: p.variantId,
          sku: p.sku,
          title: p.title,
        });
      const rawMatchedVariantTitle = matchedVariant?.title || "";
      const cleanMatchedVariantTitle =
        rawMatchedVariantTitle && rawMatchedVariantTitle !== "Default Title"
          ? rawMatchedVariantTitle
          : "";
      const profile = {
        ...p,
        variantId: p.variantId || matchedVariant?.id || "",
        variantTitle: p.variantTitle || cleanMatchedVariantTitle || "",
        sku: p.sku || matchedVariant?.sku || "",
        imageUrl: p.imageUrl || shopifyImg || "",
      };
      return applyHiddenCostMetrics(profile, hiddenCostSettings);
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
    console.warn("[ProfitCalculator] Real-time order profit fetch warning:", err.message);
  }

  return {
    shop,
    collections: shopifyCollections,
    allCatalogProducts,
    savedProductsInitial,
    hiddenCostSettings,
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
        module: "profit-calculator",
        moduleLabel: "AI Profit Calculator",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time store profit, actual selling prices, discounts, and refunds.",
        route: "/app",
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

  if (intent === "save-cost" || intent === "save-competitor" || intent === "over-timing") {
    let competitor = undefined;
    const compRaw = formData.get("competitor");
    if (compRaw) {
      try {
        competitor = JSON.parse(compRaw);
      } catch (err) {
        //this is it
      }
    }

    let timingSession = undefined;
    const timingRaw = formData.get("timingSession");
    if (timingRaw) {
      try {
        timingSession = JSON.parse(timingRaw);
      } catch (err) {
        // ignore invalid json
      }
    }

    const payload = {
      shop,
      productId: formData.get("productId"),
      variantId: formData.get("variantId") || "",
      variantTitle: formData.get("variantTitle") || "",
      title: formData.get("title"),
      sku: formData.get("sku") || "",
      imageUrl: formData.get("imageUrl") || "",
      salePrice: parseFloat(formData.get("salePrice")) || 0,
      cogs: parseFloat(formData.get("cogs")) || 0,
      shippingCost: parseFloat(formData.get("shippingCost")) || 0,
      paymentGatewayRate: parseFloat(formData.get("paymentGatewayRate")) || 0,
      paymentGatewayFixed: parseFloat(formData.get("paymentGatewayFixed")) || 0,
      adSpendPerUnit: parseFloat(formData.get("adSpendPerUnit")) || 0,
      discountPerUnit: parseFloat(formData.get("discountPerUnit")) || 0,
      returnRate: parseFloat(formData.get("returnRate")) || 0,
      returnCostPerUnit: parseFloat(formData.get("returnCostPerUnit")) || 0,
      notes: formData.get("notes") || "",
      competitor,
      timingSession,
      saveTarget:
        formData.get("saveTarget") ||
        (intent === "save-competitor" ? "competitor" : "merchant"),
    };

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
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

  if (intent === "delete-cost" || intent === "delete-merchant") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId") ?? "";
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&variantId=${encodeURIComponent(variantId)}&target=all`,
        {
          method: "DELETE",
        }
      );
      const data = await res.json();
      return { success: true, intent, data };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "delete-competitor") {
    const productId = formData.get("productId");
    const variantId = formData.get("variantId") ?? "";
    const competitorId = formData.get("competitorId") || "";
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&variantId=${encodeURIComponent(variantId)}&target=competitor&competitorId=${encodeURIComponent(competitorId)}`,
        {
          method: "DELETE",
        }
      );
      const data = await res.json();
      return { success: true, intent, data };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profit-calculator",
      moduleLabel: "AI Profit Calculator",
      title: "Synced Shopify catalog & profit calculator",
      description: "Refreshed store products, collections, and saved cost profiles.",
      route: "/app",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function Index() {
  const {
    shop,
    collections,
    allCatalogProducts,
    savedProductsInitial,
    hiddenCostSettings,
    realTimeProfitByPeriod = {},
    orderPeriod,
    activePlanKey,
    orderStartDate,
    orderEndDate,
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const simulatorSelectionStorageKey = `marginpilot_profit_calculator_selected_product_v1_${shop || "default"}`;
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

  const handleSelectRealTimeProduct = (item) => {
    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };
    const targetPid = normId(item.productId);
    const targetVid = normId(item.variantId);

    const findExactVariantMatch = (list) =>
      targetVid
        ? list.find(
          (p) =>
            normId(p.productId) === targetPid &&
            normId(p.variantId) === targetVid
        )
        : null;

    const findProductFallback = (list) =>
      list.find((p) => normId(p.productId) === targetPid) ||
      (item.title ? list.find((p) => p.title === item.title) : null);

    const exactSaved = findExactVariantMatch(savedProducts);
    const exactCatalog = findExactVariantMatch(allCatalogProducts);
    const productMeta =
      findProductFallback(allCatalogProducts) ||
      findProductFallback(savedProducts);

    const matched =
      exactSaved ||
      exactCatalog ||
      (!targetVid ? productMeta : null) || {
        productId: productMeta?.productId || (targetPid ? `gid://shopify/Product/${targetPid}` : item.title || ""),
        variantId: targetVid ? `gid://shopify/ProductVariant/${targetVid}` : "",
        variantTitle: item.variantTitle || "",
        title: item.title || productMeta?.title || "Untitled Product",
        sku: item.sku || "",
        imageUrl: productMeta?.imageUrl || "",
        salePrice: Number(item.avgSellingPrice || productMeta?.salePrice || 0),
        cogs: Number(item.unitCogs ?? 0),
        shippingCost: Number(item.unitShippingCost ?? 0),
        paymentGatewayRate: 0.029,
        paymentGatewayFixed: 0.30,
        adSpendPerUnit: Number(item.unitAdSpend ?? 0),
        discountPerUnit: 0,
        returnRate: 0.05,
        returnCostPerUnit: 10,
      };

    handleLoadMerchantIntoSimulator(matched);
  };

  const fmtMoney = (v) => {
    const num = Number(v) || 0;
    const sign = num < 0 ? "-" : "";
    return `${sign}$${Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };
  const shopify = useAppBridge();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Catalog & cost profiles synced",
    refreshToast: "Profit Calculator refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // ONLY products that have been saved with a cost profile appear in the matrix list
  const [savedProducts, setSavedProducts] = useState(savedProductsInitial);

  // Sync if loader data updates
  useEffect(() => {
    setSavedProducts(savedProductsInitial);
  }, [savedProductsInitial]);

  // Active product selected for the Interactive Simulator (no product selected by default)
  const [selectedProduct, setSelectedProduct] = useState({
    productId: "",
    title: "No Product Selected",
    sku: "N/A",
    imageUrl: "",
    salePrice: 0,
    cogs: 0,
    shippingCost: 0,
    paymentGatewayRate: 0,
    paymentGatewayFixed: 0,
    adSpendPerUnit: 0,
    discountPerUnit: 0,
    returnRate: 0,
    returnCostPerUnit: 0,
  });
  const restoredSimulatorSelectionKeyRef = useRef("");

  // Tab State: 0 = Merchant Own Store Calculation, 1 = Competitor Store Calculation
  const [selectedCalculationTab, setSelectedCalculationTab] = useState(0);

  // Form input state for merchant store simulator (only Selling Price is prefilled, other cost textboxes default to 0)
  const [inputs, setInputs] = useState({
    salePrice: String(selectedProduct.salePrice || 0),
    cogs: String(selectedProduct.cogs || 0),
    shippingCost: String(selectedProduct.shippingCost || 0),
    paymentGatewayRate: String(selectedProduct.paymentGatewayRate || 0),
    paymentGatewayFixed: String(selectedProduct.paymentGatewayFixed || 0),
    adSpendPerUnit: String(selectedProduct.adSpendPerUnit || 0),
    discountPerUnit: String(selectedProduct.discountPerUnit || 0),
    returnRate: String(selectedProduct.returnRate || 0),
    returnCostPerUnit: String(selectedProduct.returnCostPerUnit || 0),
  });
  const [costInputErrors, setCostInputErrors] = useState({});

  const getItemKey = useCallback(
    (p) => (p ? `${p.productId || ""}::${p.variantId || ""}` : ""),
    []
  );

  // Selected Own Store Product for Benchmark Comparison (empty by default)
  const [selectedBenchmarkProductId, setSelectedBenchmarkProductId] = useState("");

  const handleSelectBenchmarkProduct = (prodOrId) => {
    const prod = typeof prodOrId === "string"
      ? allCatalogProducts.find((p) => getItemKey(p) === prodOrId || p.productId === prodOrId)
      : prodOrId;
    if (!prod) return;
    setSelectedBenchmarkProductId(getItemKey(prod));
  };

  // Competitor Product Input State (Only Selling Price is set, other textboxes default to 0)
  const fileInputRef = useRef(null);
  const [competitorInputs, setCompetitorInputs] = useState({
    storeName: selectedProduct.competitor?.storeName || "",
    title: selectedProduct.competitor?.title || "",
    imageUrl: selectedProduct.competitor?.imageUrl || "",
    salePrice: String(selectedProduct.competitor?.salePrice || selectedProduct.salePrice || 0),
    cogs: String(selectedProduct.competitor?.cogs || 0),
    shippingCost: String(selectedProduct.competitor?.shippingCost || 0),
    paymentGatewayRate: String(selectedProduct.competitor?.paymentGatewayRate || 0),
    paymentGatewayFixed: String(selectedProduct.competitor?.paymentGatewayFixed || 0),
    adSpendPerUnit: String(selectedProduct.competitor?.adSpendPerUnit || 0),
    discountPerUnit: String(selectedProduct.competitor?.discountPerUnit || 0),
    returnRate: String(selectedProduct.competitor?.returnRate || 0),
    returnCostPerUnit: String(selectedProduct.competitor?.returnCostPerUnit || 0),
  });
  const [competitorCostErrors, setCompetitorCostErrors] = useState({});
  const [merchantTimingRange, setMerchantTimingRange] = useState("30d");
  const [competitorTimingRange, setCompetitorTimingRange] = useState("30d");
  const [timingOverviewModal, setTimingOverviewModal] = useState({ open: false, section: "merchant", session: null });
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Competitor Product Selection Mode: "own_store" vs "manual"
  const [competitorSelectionMode, setCompetitorSelectionMode] = useState("manual");
  const [selectedCompetitorOwnStoreProductId, setSelectedCompetitorOwnStoreProductId] = useState("");

  const selectedCompetitorOwnStoreProduct = useMemo(() => {
    return allCatalogProducts.find((p) => getItemKey(p) === selectedCompetitorOwnStoreProductId) || null;
  }, [allCatalogProducts, getItemKey, selectedCompetitorOwnStoreProductId]);

  const activeCompetitorTargetProduct =
    competitorSelectionMode === "own_store" && selectedCompetitorOwnStoreProduct
      ? selectedCompetitorOwnStoreProduct
      : selectedProduct;

  const [editingCompetitorId, setEditingCompetitorId] = useState("");

  const activeSavedCompetitorRecord = useMemo(() => {
    if (!activeCompetitorTargetProduct?.productId) return null;
    return (
      savedProducts.find(
        (p) => getItemKey(p) === getItemKey(activeCompetitorTargetProduct)
      ) || null
    );
  }, [savedProducts, activeCompetitorTargetProduct, getItemKey]);

  const activeSavedCompetitors = useMemo(() => {
    if (!activeSavedCompetitorRecord) return [];
    if (Array.isArray(activeSavedCompetitorRecord.competitors) && activeSavedCompetitorRecord.competitors.length > 0) {
      return activeSavedCompetitorRecord.competitors;
    }
    const comp = activeSavedCompetitorRecord.competitor;
    if (comp && (comp.storeName || Number(comp.salePrice || 0) > 0 || comp.title)) {
      return [{ ...comp, competitorId: comp.competitorId || "comp-primary" }];
    }
    return [];
  }, [activeSavedCompetitorRecord]);

  const activeSavedCompetitor = useMemo(() => {
    if (!activeSavedCompetitors.length) return null;
    if (editingCompetitorId === "__new__") return null;
    if (editingCompetitorId) {
      const match = activeSavedCompetitors.find((c) => c.competitorId === editingCompetitorId);
      if (match) return match;
    }
    return activeSavedCompetitors[0] || null;
  }, [activeSavedCompetitors, editingCompetitorId]);

  const loadCompetitorIntoForm = useCallback((comp, fallbackImage = "") => {
    if (!comp) return;
    setCompetitorCostErrors({});
    setEditingCompetitorId(comp.competitorId || "comp-primary");
    setCompetitorInputs({
      storeName: comp.storeName || "",
      title: comp.title || "",
      imageUrl: comp.imageUrl || fallbackImage || "",
      salePrice: String(comp.salePrice ?? 0),
      cogs: String(comp.cogs ?? 0),
      shippingCost: String(comp.shippingCost ?? 0),
      paymentGatewayRate: String(comp.paymentGatewayRate ?? 0),
      paymentGatewayFixed: String(comp.paymentGatewayFixed ?? 0),
      adSpendPerUnit: String(comp.adSpendPerUnit ?? 0),
      discountPerUnit: String(comp.discountPerUnit ?? 0),
      returnRate: String(comp.returnRate ?? 0),
      returnCostPerUnit: String(comp.returnCostPerUnit ?? comp.returnLoss ?? 0),
    });
  }, []);

  const handleStartNewCompetitor = () => {
    const baseProd = activeCompetitorTargetProduct || selectedProduct;
    setCompetitorCostErrors({});
    setEditingCompetitorId("__new__");
    setCompetitorInputs({
      storeName: "",
      title: baseProd?.title || "",
      imageUrl: baseProd?.imageUrl || "",
      salePrice: String(baseProd?.salePrice || 0),
      cogs: String(baseProd?.cogs || 0),
      shippingCost: "0",
      paymentGatewayRate: "0.029",
      paymentGatewayFixed: "0.30",
      adSpendPerUnit: "0",
      discountPerUnit: "0",
      returnRate: "0.05",
      returnCostPerUnit: "10",
    });
  };

  // When a product is selected, update simulator inputs and competitor profile
  const handleSelectProduct = useCallback((prod) => {
    setSelectedProduct(prod);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(simulatorSelectionStorageKey, getItemKey(prod));
      } catch (error) {
        console.warn("[ProfitCalculator] Could not persist selected product:", error);
      }
    }
    setCostInputErrors({});
    setCompetitorCostErrors({});
    setInputs({
      salePrice: String(prod.salePrice || 0),
      cogs: String(prod.cogs || 0),
      shippingCost: String(prod.shippingCost || 0),
      paymentGatewayRate: String(prod.paymentGatewayRate || 0),
      paymentGatewayFixed: String(prod.paymentGatewayFixed || 0),
      adSpendPerUnit: String(prod.adSpendPerUnit || 0),
      discountPerUnit: String(prod.discountPerUnit || 0),
      returnRate: String(prod.returnRate || 0),
      returnCostPerUnit: String(prod.returnCostPerUnit || 0),
    });

    const prodCompetitors =
      Array.isArray(prod.competitors) && prod.competitors.length > 0
        ? prod.competitors
        : prod.competitor && (prod.competitor.storeName || prod.competitor.salePrice > 0 || prod.competitor.title)
          ? [{ ...prod.competitor, competitorId: prod.competitor.competitorId || "comp-primary" }]
          : [];

    if (prodCompetitors.length > 0) {
      loadCompetitorIntoForm(prodCompetitors[0], prod.imageUrl || "");
    } else {
      setEditingCompetitorId("");
      setCompetitorInputs((prev) => ({
        ...prev,
        storeName: "",
        title: prod.title || "",
        imageUrl: prod.imageUrl || "",
        salePrice: String(prod.salePrice || 0),
        cogs: "0",
        shippingCost: "0",
        paymentGatewayRate: "0",
        paymentGatewayFixed: "0",
        adSpendPerUnit: "0",
        discountPerUnit: "0",
        returnRate: "0",
        returnCostPerUnit: "0",
      }));
    }
  }, [getItemKey, loadCompetitorIntoForm, simulatorSelectionStorageKey]);

  useEffect(() => {
    if (restoredSimulatorSelectionKeyRef.current === simulatorSelectionStorageKey) return;
    restoredSimulatorSelectionKeyRef.current = simulatorSelectionStorageKey;
    if (typeof window === "undefined") return;

    try {
      const savedItemKey = window.localStorage.getItem(simulatorSelectionStorageKey);
      if (!savedItemKey) return;

      const product =
        savedProducts.find((item) => getItemKey(item) === savedItemKey) ||
        allCatalogProducts.find((item) => getItemKey(item) === savedItemKey);
      if (product) {
        handleSelectProduct(product);
      } else {
        window.localStorage.removeItem(simulatorSelectionStorageKey);
      }
    } catch (error) {
      console.warn("[ProfitCalculator] Could not restore selected product:", error);
    }
  }, [
    allCatalogProducts,
    getItemKey,
    handleSelectProduct,
    savedProducts,
    simulatorSelectionStorageKey,
  ]);

  // Load clicked merchant product into simulator and scroll smoothly
  const handleLoadMerchantIntoSimulator = (prod) => {
    handleSelectProduct(prod);
    setSelectedCalculationTab(0);
    if (typeof window !== "undefined") {
      const el = document.getElementById("merchant-profit-simulator");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 350, behavior: "smooth" });
      }
    }
    if (shopify?.toast) {
      shopify.toast.show(`Loaded "${prod.title}" into Interactive Profit Simulator`);
    }
  };

  // Image file upload handler (creates data URL for live preview)
  const handleImageFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (uploadEvent) => {
        setCompetitorInputs((prev) => ({
          ...prev,
          imageUrl: uploadEvent.target.result,
        }));
      };
      reader.readAsDataURL(file);
    }
  };

  // State for the 2-Step Pop-Up Modal (Step 1: Choose Collection -> Step 2: Choose Product)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [viewCalcModalData, setViewCalcModalData] = useState(null);
  const [modalStep, setModalStep] = useState("collections");
  const [modalTarget, setModalTarget] = useState("primary"); // "primary" = active simulator product, "benchmark" = own store benchmark product
  const [chosenCollection, setChosenCollection] = useState(null);
  const [collectionSearchQuery, setCollectionSearchQuery] = useState("");
  const [productSearchQuery, setProductSearchQuery] = useState("");
  const [modalProductPage, setModalProductPage] = useState(1);
  const MODAL_PRODUCTS_PER_PAGE = 8;

  // Collections filtered by search in modal
  const filteredModalCollections = useMemo(() => {
    if (!collectionSearchQuery.trim()) return collections;
    return collections.filter((c) =>
      c.title.toLowerCase().includes(collectionSearchQuery.toLowerCase())
    );
  }, [collections, collectionSearchQuery]);

  const collectionPagination = usePagination(filteredModalCollections);

  // Products belonging to the chosen collection in modal
  const productsInChosenCollection = useMemo(() => {
    if (!chosenCollection) return allCatalogProducts;
    if (chosenCollection.id === "all") return allCatalogProducts;
    return allCatalogProducts.filter(
      (p) => p.collectionIds && p.collectionIds.includes(chosenCollection.id)
    );
  }, [allCatalogProducts, chosenCollection]);

  // Products in modal filtered by search query
  const filteredModalProducts = useMemo(() => {
    if (!productSearchQuery.trim()) return productsInChosenCollection;
    const q = productSearchQuery.toLowerCase();
    return productsInChosenCollection.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.variantTitle && p.variantTitle.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q))
    );
  }, [productsInChosenCollection, productSearchQuery]);

  useEffect(() => {
    setModalProductPage(1);
  }, [productSearchQuery, chosenCollection, isModalOpen, modalStep]);

  const totalModalProductPages = Math.max(
    1,
    Math.ceil(filteredModalProducts.length / MODAL_PRODUCTS_PER_PAGE)
  );

  const paginatedModalProducts = useMemo(() => {
    const start = (modalProductPage - 1) * MODAL_PRODUCTS_PER_PAGE;
    return filteredModalProducts.slice(start, start + MODAL_PRODUCTS_PER_PAGE);
  }, [filteredModalProducts, modalProductPage]);

  // Open modal handler for primary active product (resets to step 1)
  const handleOpenCollectionModal = () => {
    setModalTarget("primary");
    setModalStep("collections");
    setCollectionSearchQuery("");
    setProductSearchQuery("");
    setIsModalOpen(true);
  };

  // Open modal handler for competitor product (resets to step 1)
  const handleOpenCollectionModalForCompetitor = () => {
    setModalTarget("competitor");
    setModalStep("collections");
    setCollectionSearchQuery("");
    setProductSearchQuery("");
    setIsModalOpen(true);
  };

  // Step 1: User selects collection -> continue to Step 2
  const handleChooseCollection = (col) => {
    setChosenCollection(col);
    setModalStep("products");
    setProductSearchQuery("");
  };

  // Step 2: User selects product from that collection -> loads into simulator/benchmark & closes modal
  const handleChooseProductFromModal = (prod) => {
    if (modalTarget === "benchmark") {
      handleSelectBenchmarkProduct(prod);
    } else if (modalTarget === "competitor") {
      setSelectedCompetitorOwnStoreProductId(getItemKey(prod));
      setCompetitorInputs((prev) => ({
        ...prev,
        storeName: prev.storeName || "Merchant Store Benchmark",
        title: prod.title,
        imageUrl: prod.imageUrl || "",
        salePrice: String(prod.salePrice || 0),
        cogs: String(prod.cogs || 0),
        shippingCost: String(prod.shippingCost || 0),
        paymentGatewayRate: String(prod.paymentGatewayRate || 0),
        paymentGatewayFixed: String(prod.paymentGatewayFixed || 0),
        adSpendPerUnit: String(prod.adSpendPerUnit || 0),
        discountPerUnit: String(prod.discountPerUnit || 0),
        returnRate: String(prod.returnRate || 0),
        returnCostPerUnit: String(prod.returnCostPerUnit || 0),
      }));
    } else {
      handleSelectProduct(prod);
    }
    setIsModalOpen(false);
  };

  const [isStorePickerOpen, setIsStorePickerOpen] = useState(false);
  const [storePickerSearch, setStorePickerSearch] = useState("");
  const [storePickerPage, setStorePickerPage] = useState(1);
  const [selectedStorePickerProduct, setSelectedStorePickerProduct] = useState(null);
  const STORE_PICKER_PAGE_SIZE = 8;

  // Paginated Select from Store modal launcher for primary active product
  const handleOpenResourcePicker = () => {
    setStorePickerSearch("");
    setStorePickerPage(1);
    setSelectedStorePickerProduct(null);
    setIsStorePickerOpen(true);
  };

  const filteredStorePickerProducts = useMemo(() => {
    const q = storePickerSearch.trim().toLowerCase();
    if (!q) return allCatalogProducts;
    return allCatalogProducts.filter(
      (p) =>
        (p.title && p.title.toLowerCase().includes(q)) ||
        (p.variantTitle && p.variantTitle.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q))
    );
  }, [allCatalogProducts, storePickerSearch]);

  const totalStorePickerPages = Math.max(
    1,
    Math.ceil(filteredStorePickerProducts.length / STORE_PICKER_PAGE_SIZE)
  );

  const paginatedStorePickerProducts = useMemo(() => {
    const start = (storePickerPage - 1) * STORE_PICKER_PAGE_SIZE;
    return filteredStorePickerProducts.slice(start, start + STORE_PICKER_PAGE_SIZE);
  }, [filteredStorePickerProducts, storePickerPage]);

  // Pure helper for simulator cost/profit metrics
  const computeSimulatorMetrics = useCallback((rawInputs) => {
    const price = Math.max(0, parseFloat(rawInputs.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(rawInputs.cogs) || 0);
    const shipping = Math.max(0, parseFloat(rawInputs.shippingCost) || 0);
    const gwRate = Math.max(0, parseFloat(rawInputs.paymentGatewayRate) || 0);
    const gwFixed = Math.max(0, parseFloat(rawInputs.paymentGatewayFixed) || 0);
    const ads = Math.max(0, parseFloat(rawInputs.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(rawInputs.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(rawInputs.returnRate) || 0);
    const retCost = Math.max(0, parseFloat(rawInputs.returnCostPerUnit) || 0);

    const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const totalDeductions = cogs + shipping + gatewayFee + ads + discount + returnLoss;
    const netProfit = price - totalDeductions;
    const netMarginPercent = price > 0 ? (netProfit / price) * 100 : 0;

    return {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    };
  }, []);

  const NEGATIVE_PROFIT_ERROR =
    "Not a valid value: total costs exceed selling price and would cause negative profit.";

  const applyValidatedProfitInput = (field, value, currentData, computeFn, setData, setErrors) => {
    if (value !== "") {
      const candidate = { ...currentData, [field]: value };
      const currentMetrics = computeFn(currentData);
      const nextMetrics = computeFn(candidate);
      const oldNum = parseFloat(currentData[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (
        field !== "salePrice" &&
        nextMetrics.netProfit < 0 &&
        (currentMetrics.netProfit >= 0 || worsensProfit)
      ) {
        setErrors((prev) => ({
          ...prev,
          [field]: NEGATIVE_PROFIT_ERROR,
        }));
        return;
      }

      if (nextMetrics.netProfit >= 0) {
        setErrors({});
      } else if (field === "salePrice") {
        setErrors((prev) => ({
          ...prev,
          salePrice: NEGATIVE_PROFIT_ERROR,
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

  const handleSimulatorInputChange = (field, value) => {
    applyValidatedProfitInput(field, value, inputs, computeSimulatorMetrics, setInputs, setCostInputErrors);
  };

  // Live simulator calculation
  const calc = useMemo(() => {
    const {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    } = computeSimulatorMetrics(inputs);

    let status = "healthy";
    if (netProfit <= 0) status = "losing";
    else if (netMarginPercent < 15) status = "warning";

    const pct = (amt) => (price > 0 ? ((amt / price) * 100).toFixed(1) : "0");

    const insights = [];
    if (netProfit <= 0) {
      insights.push("Total costs exceed selling price. Reduce costs or increase selling price to maintain positive profit.");
    } else if (netMarginPercent < 12) {
      insights.push(`Low margin (${netMarginPercent.toFixed(1)}%). Any cost increase will cause negative profit.`);
    }
    if (ads > 0 && Number(pct(ads)) >= 20) {
      insights.push(`Ad CAC absorbs ${pct(ads)}% ($${ads.toFixed(2)}) of the sale price.`);
    }
    if (cogs > 0 && Number(pct(cogs)) >= 40) {
      insights.push(`Supplier COGS represents ${pct(cogs)}% of price.`);
    }
    if (shipping > 0 && Number(pct(shipping)) >= 15) {
      insights.push(`Shipping cost consumes ${pct(shipping)}% of price.`);
    }

    return {
      price,
      cogs,
      shipping,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      ads,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalDeductions: Number(totalDeductions.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMarginPercent: Number(netMarginPercent.toFixed(1)),
      status,
      pct,
      insights,
    };
  }, [inputs, computeSimulatorMetrics]);

  // Saved merchant record matching the active simulator product (includes Hidden Cost Detector)
  const activeSavedMerchantRecord = useMemo(() => {
    if (!selectedProduct?.productId) return null;
    return (
      savedProducts.find(
        (p) => getItemKey(p) === getItemKey(selectedProduct)
      ) || null
    );
  }, [savedProducts, selectedProduct, getItemKey]);

  // Pure helper for competitor simulator cost/profit metrics
  const computeCompetitorMetrics = useCallback((rawInputs) => {
    const price = Math.max(0, parseFloat(rawInputs.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(rawInputs.cogs) || 0);
    const shipping = Math.max(0, parseFloat(rawInputs.shippingCost) || 0);
    const gwRate = Math.max(0, parseFloat(rawInputs.paymentGatewayRate) || 0);
    const gwFixed = Math.max(0, parseFloat(rawInputs.paymentGatewayFixed) || 0);
    const ads = Math.max(0, parseFloat(rawInputs.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(rawInputs.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(rawInputs.returnRate) || 0);
    const retCost = Math.max(0, parseFloat(rawInputs.returnCostPerUnit) || 0);

    const gwFee = price > 0 ? (price * gwRate) + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const totalDeductions = cogs + shipping + gwFee + ads + discount + returnLoss;
    const netProfit = price - totalDeductions;
    const netMarginPercent = price > 0 ? (netProfit / price) * 100 : 0;

    return {
      price,
      cogs,
      shipping,
      ads,
      discount,
      gwFee,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    };
  }, []);

  const handleCompetitorInputChange = (field, value) => {
    applyValidatedProfitInput(
      field,
      value,
      competitorInputs,
      computeCompetitorMetrics,
      setCompetitorInputs,
      setCompetitorCostErrors
    );
  };

  // Live calculation for Competitor Product and Head-to-Head Margin Arbitrage
  const calcCompetitor = useMemo(() => {
    const isOwnStore = competitorSelectionMode === "own_store";
    const activeInputs = competitorInputs;

    const {
      price,
      cogs,
      shipping,
      ads,
      discount,
      gwFee,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    } = computeCompetitorMetrics(activeInputs);

    let status = "healthy";
    if (netProfit <= 0) status = "losing";
    else if (netMarginPercent < 15) status = "warning";

    const pct = (amt) => (price > 0 ? ((amt / price) * 100).toFixed(1) : "0");

    // Head-to-head metrics against active merchant store product
    const priceDiff = calc.price - price; // (+) merchant charges more, (-) competitor/benchmark charges more
    const profitDiff = calc.netProfit - netProfit; // (+) merchant keeps more profit
    const marginDiff = calc.netMarginPercent - netMarginPercent; // (+) merchant has higher margin %

    let verdict = "";
    if (isOwnStore) {
      const benchmarkTitle = activeInputs.title || selectedCompetitorOwnStoreProduct?.title || "Own Store Product";
      if (profitDiff > 0 && marginDiff > 0) {
        verdict = `Superior Margin Profile: Your primary product (${selectedProduct.title}) generates $${profitDiff.toFixed(2)} higher profit and +${marginDiff.toFixed(1)}% higher net margin than ${benchmarkTitle}. Focus promotional push and hero placement on ${selectedProduct.title}.`;
      } else if (profitDiff < 0 && marginDiff < 0) {
        verdict = `Optimization Opportunity: ${benchmarkTitle} generates $${Math.abs(profitDiff).toFixed(2)} higher profit per order (+${Math.abs(marginDiff).toFixed(1)}% margin) than ${selectedProduct.title}. Consider revising pricing or supplier COGS on ${selectedProduct.title} to match ${benchmarkTitle}'s efficiency.`;
      } else if (profitDiff > 0) {
        verdict = `Higher Cash Contribution: ${selectedProduct.title} retains +$${profitDiff.toFixed(2)} more profit dollars per unit sold than ${benchmarkTitle}.`;
      } else if (profitDiff < 0) {
        verdict = `Volume vs Margin Dynamics: ${benchmarkTitle} delivers $${Math.abs(profitDiff).toFixed(2)} higher dollar profit. You can bundle or cross-sell ${selectedProduct.title} with ${benchmarkTitle} to lift average order value.`;
      } else {
        verdict = `Balanced Performance: Both store products achieve nearly identical net profit ($${calc.netProfit.toFixed(2)} vs $${netProfit.toFixed(2)}).`;
      }
    } else {
      if (priceDiff < 0 && profitDiff >= 0) {
        verdict = `High-Margin Arbitrage: Competitor is charging $${Math.abs(priceDiff).toFixed(2)} MORE than you, yet your store retains $${profitDiff.toFixed(2)} HIGHER net profit per sale! You have headroom to raise your price by up to $${(Math.abs(priceDiff) * 0.5).toFixed(2)} while remaining cheaper and capturing +$${(Math.abs(priceDiff) * 0.5).toFixed(2)} pure profit.`;
      } else if (priceDiff > 0 && profitDiff < 0) {
        verdict = `Price Undercut Alert: Competitor is undercutting your price by $${priceDiff.toFixed(2)} and keeping a healthier margin. Audit your supplier COGS and shipping rates to protect your profit baseline.`;
      } else if (priceDiff < 0) {
        verdict = `Value Positioning: Competitor charges $${price.toFixed(2)} ($${Math.abs(priceDiff).toFixed(2)} higher than your $${calc.price.toFixed(2)}). You are currently winning on price.`;
      } else if (priceDiff > 0) {
        verdict = `Premium Positioning: Your price ($${calc.price.toFixed(2)}) is $${priceDiff.toFixed(2)} higher than competitor ($${price.toFixed(2)}). Ensure high-tier branding and social proof to sustain conversion rates.`;
      } else {
        verdict = `Neutral Pricing: Both priced identically at $${price.toFixed(2)}. Your profit advantage is ${profitDiff >= 0 ? "+" : ""}$${profitDiff.toFixed(2)} per order.`;
      }
    }

    return {
      price,
      cogs,
      shipping,
      gatewayFee: Number(gwFee.toFixed(2)),
      ads,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalDeductions: Number(totalDeductions.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMarginPercent: Number(netMarginPercent.toFixed(1)),
      status,
      pct,
      priceDiff: Number(priceDiff.toFixed(2)),
      profitDiff: Number(profitDiff.toFixed(2)),
      marginDiff: Number(marginDiff.toFixed(1)),
      verdict,
    };
  }, [competitorSelectionMode, competitorInputs, calc, selectedCompetitorOwnStoreProduct, selectedProduct, computeCompetitorMetrics]);

  // Recalculate summary metrics dynamically strictly from savedProducts
  const summary = useMemo(() => {
    if (!savedProducts.length) {
      return {
        totalProducts: 0,
        avgNetMargin: 0,
        totalNetProfitPerBatch: 0,
        healthyCount: 0,
        warningCount: 0,
        losingCount: 0,
      };
    }
    let marginSum = 0;
    let profitSum = 0;
    let healthyCount = 0;
    let warningCount = 0;
    let losingCount = 0;

    savedProducts.forEach((p) => {
      marginSum += p.netMarginPercent;
      profitSum += p.netProfit;
      if (p.status === "healthy") healthyCount++;
      if (p.status === "warning") warningCount++;
      if (p.status === "losing") losingCount++;
    });

    return {
      totalProducts: savedProducts.length,
      avgNetMargin: Number((marginSum / savedProducts.length).toFixed(1)),
      totalNetProfitPerBatch: Number(profitSum.toFixed(2)),
      healthyCount,
      warningCount,
      losingCount,
    };
  }, [savedProducts]);

  // Table filters for the Merchant Own Store saved products matrix
  const [tableStatusFilter, setTableStatusFilter] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");

  const savedMerchantProducts = useMemo(() => {
    return savedProducts.filter((p) => !p.isCompetitorOnly);
  }, [savedProducts]);

  const filteredSavedProducts = useMemo(() => {
    return savedMerchantProducts.filter((p) => {
      const matchStatus = tableStatusFilter === "all" || p.status === tableStatusFilter;
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (p.sku && p.sku.toLowerCase().includes(searchTerm.toLowerCase()));
      return matchStatus && matchSearch;
    });
  }, [savedMerchantProducts, tableStatusFilter, searchTerm]);

  // Table filters for the Competitor Store saved profiles matrix (Tab 1)
  const [competitorProfileStatusFilter, setCompetitorProfileStatusFilter] = useState("all");
  const [competitorProfileSearchTerm, setCompetitorProfileSearchTerm] = useState("");

  const getProductCompetitorsList = (p) => {
    if (!p) return [];
    if (Array.isArray(p.competitors) && p.competitors.length > 0) {
      return p.competitors;
    }
    if (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)) {
      return [{ ...p.competitor, competitorId: p.competitor.competitorId || "comp-primary" }];
    }
    return [];
  };

  const savedCompetitorProducts = useMemo(() => {
    return savedProducts.filter(
      (p) =>
        p.hasCompetitorProfile ||
        (Array.isArray(p.competitors) && p.competitors.length > 0) ||
        (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
    );
  }, [savedProducts]);

  // Flattened list of (product, competitor) entries so multiple competitors per product each appear
  const savedCompetitorEntries = useMemo(() => {
    return savedCompetitorProducts.flatMap((p) => {
      const comps = getProductCompetitorsList(p);
      return comps.map((comp, idx) => {
        const compId = comp.competitorId || `comp-${idx + 1}`;
        return {
          ...p,
          competitor: { ...comp, competitorId: compId },
          competitorId: compId,
          entryKey: `${getItemKey(p)}__${compId}`,
        };
      });
    });
  }, [savedCompetitorProducts, getItemKey]);

  const filteredCompetitorProfiles = useMemo(() => {
    return savedCompetitorEntries.filter((p) => {
      const comp = p.competitor || {};
      const compStatus = comp.status || "healthy";
      const matchStatus = competitorProfileStatusFilter === "all" || compStatus === competitorProfileStatusFilter;
      const term = competitorProfileSearchTerm.toLowerCase();
      const matchSearch =
        !term ||
        (comp.storeName && comp.storeName.toLowerCase().includes(term)) ||
        (comp.title && comp.title.toLowerCase().includes(term)) ||
        (p.title && p.title.toLowerCase().includes(term)) ||
        (p.sku && p.sku.toLowerCase().includes(term));
      return matchStatus && matchSearch;
    });
  }, [savedCompetitorEntries, competitorProfileStatusFilter, competitorProfileSearchTerm]);

  // Table filters for Comparison & Benchmark matrix (Tab 2)
  const [comparisonStatusFilter, setComparisonStatusFilter] = useState("all");
  const [comparisonSearchTerm, setComparisonSearchTerm] = useState("");

  const filteredComparisonProducts = useMemo(() => {
    return savedCompetitorEntries.filter((p) => {
      const compStatus = p.competitor?.status || "healthy";
      const matchStatus = comparisonStatusFilter === "all" || compStatus === comparisonStatusFilter;
      const term = comparisonSearchTerm.toLowerCase();
      const matchSearch =
        !term ||
        p.title.toLowerCase().includes(term) ||
        (p.sku && p.sku.toLowerCase().includes(term)) ||
        (p.competitor?.storeName && p.competitor.storeName.toLowerCase().includes(term)) ||
        (p.competitor?.title && p.competitor.title.toLowerCase().includes(term));
      return matchStatus && matchSearch;
    });
  }, [savedCompetitorEntries, comparisonStatusFilter, comparisonSearchTerm]);

  const merchantProductsPagination = usePagination(applyProductLimit(filteredSavedProducts, planLimits.productLimit));
  const competitorProfilesPagination = usePagination(applyProductLimit(filteredCompetitorProfiles, planLimits.productLimit));
  const comparisonProductsPagination = usePagination(applyProductLimit(filteredComparisonProducts, planLimits.productLimit));
  const visibleRealTimeBreakdown = useMemo(() => {
    return applyUnitCap(realTimeProfit?.productBreakdown || [], planLimits.maxUnitsSold, planLimits.productLimit);
  }, [realTimeProfit?.productBreakdown, planLimits.maxUnitsSold, planLimits.productLimit]);
  const realTimeProfitPagination = usePagination(visibleRealTimeBreakdown);

  // Selected product IDs for Comparison Product Calculation (Tab 2)
  const [comparisonMerchantProductId, setComparisonMerchantProductId] = useState("");
  const [comparisonCompetitorProductId, setComparisonCompetitorProductId] = useState("");

  const merchantComparisonOptions = useMemo(() => {
    return savedMerchantProducts.map((p) => ({
      label: `${p.title}${p.variantTitle ? ` [${p.variantTitle}]` : ""} (${p.sku || "No SKU"} • $${Number(p.salePrice || 0).toFixed(2)})`,
      value: getItemKey(p),
    }));
  }, [savedMerchantProducts, getItemKey]);

  const competitorComparisonOptions = useMemo(() => {
    if (savedCompetitorEntries.length > 0) {
      return savedCompetitorEntries.map((p) => {
        const comp = p.competitor || {};
        return {
          label: `${comp.storeName || "Competitor"} - ${comp.title || p.title}${p.variantTitle ? ` [${p.variantTitle}]` : ""} ($${Number(comp.salePrice || 0).toFixed(2)})`,
          value: p.entryKey,
        };
      });
    }
    return [
      {
        label: competitorInputs.title
          ? `${competitorInputs.title} (${competitorInputs.storeName || "Competitor"} • $${Number(competitorInputs.salePrice || 0).toFixed(2)})`
          : "Active Competitor Form Inputs",
        value: selectedProduct.productId || "active_competitor",
      },
    ];
  }, [savedCompetitorEntries, competitorInputs.title, competitorInputs.storeName, competitorInputs.salePrice, selectedProduct.productId]);

  const effectiveComparisonMerchantId = useMemo(() => {
    if (
      comparisonMerchantProductId &&
      savedMerchantProducts.some((p) => getItemKey(p) === comparisonMerchantProductId)
    ) {
      return comparisonMerchantProductId;
    }
    return merchantComparisonOptions[0]?.value || "";
  }, [comparisonMerchantProductId, savedMerchantProducts, merchantComparisonOptions, getItemKey]);

  const effectiveComparisonCompetitorId = useMemo(() => {
    if (
      comparisonCompetitorProductId &&
      (savedCompetitorEntries.some((p) => p.entryKey === comparisonCompetitorProductId) ||
        competitorComparisonOptions.some((o) => o.value === comparisonCompetitorProductId))
    ) {
      return comparisonCompetitorProductId;
    }
    return competitorComparisonOptions[0]?.value || "";
  }, [comparisonCompetitorProductId, savedCompetitorEntries, competitorComparisonOptions]);

  const selectedComparisonMerchant = useMemo(() => {
    if (!effectiveComparisonMerchantId) return null;
    return (
      savedMerchantProducts.find((p) => getItemKey(p) === effectiveComparisonMerchantId) ||
      null
    );
  }, [savedMerchantProducts, effectiveComparisonMerchantId, getItemKey]);

  const selectedComparisonCompetitor = useMemo(() => {
    if (!effectiveComparisonCompetitorId) return null;
    return (
      savedCompetitorEntries.find((p) => p.entryKey === effectiveComparisonCompetitorId) ||
      null
    );
  }, [savedCompetitorEntries, effectiveComparisonCompetitorId]);

  // Dedicated Head-to-Head Arbitrage Analysis for Tab 2
  const calcComparisonArbitrage = useMemo(() => {
    const merchantPrice = Number(selectedComparisonMerchant?.salePrice || 0);
    const merchantDeductions = Number(
      selectedComparisonMerchant?.totalDeductions ||
      (selectedComparisonMerchant?.cogs || 0) + (selectedComparisonMerchant?.shippingCost || 0)
    );
    const merchantProfit = Number(selectedComparisonMerchant?.netProfit || 0);
    const merchantMargin = Number(selectedComparisonMerchant?.netMarginPercent || 0);

    const comp = selectedComparisonCompetitor?.competitor || null;
    const compPrice = Number(comp ? (comp.salePrice || 0) : (competitorInputs.salePrice || 0));
    const compDeductions = Number(
      comp
        ? (comp.totalDeductions || (comp.cogs || 0) + (comp.shippingCost || 0))
        : (calcCompetitor?.totalDeductions || 0)
    );
    const compProfit = Number(comp ? (comp.netProfit || 0) : (calcCompetitor?.netProfit || 0));
    const compMargin = Number(comp ? (comp.netMarginPercent || 0) : (calcCompetitor?.netMarginPercent || 0));

    const priceDiff = merchantPrice - compPrice;
    const deductionsDiff = merchantDeductions - compDeductions;
    const profitDiff = merchantProfit - compProfit;
    const marginDiff = merchantMargin - compMargin;

    let verdict = "";
    if (priceDiff < 0 && profitDiff >= 0) {
      verdict = `High-Margin Arbitrage: Competitor charges $${Math.abs(priceDiff).toFixed(2)} MORE than you, yet your store retains $${profitDiff.toFixed(2)} HIGHER net profit per sale! You have headroom to raise your price by up to $${(Math.abs(priceDiff) * 0.5).toFixed(2)} while remaining cheaper and capturing +$${(Math.abs(priceDiff) * 0.5).toFixed(2)} pure profit.`;
    } else if (priceDiff > 0 && profitDiff < 0) {
      verdict = `Price Undercut Alert: Competitor is undercutting your price by $${priceDiff.toFixed(2)} and keeping a healthier margin. Audit your supplier COGS and shipping rates to protect your profit baseline.`;
    } else if (priceDiff < 0) {
      verdict = `Value Positioning: Competitor charges $${compPrice.toFixed(2)} ($${Math.abs(priceDiff).toFixed(2)} higher than your $${merchantPrice.toFixed(2)}). You are currently winning on price.`;
    } else if (priceDiff > 0) {
      verdict = `Premium Positioning: Your price ($${merchantPrice.toFixed(2)}) is $${priceDiff.toFixed(2)} higher than competitor ($${compPrice.toFixed(2)}). Ensure high-tier branding and social proof to sustain conversion rates.`;
    } else {
      verdict = `Neutral Pricing: Both priced identically at $${merchantPrice.toFixed(2)}. Your profit advantage is ${profitDiff >= 0 ? "+" : ""}$${profitDiff.toFixed(2)} per order.`;
    }

    return {
      merchantPrice,
      merchantDeductions,
      merchantProfit,
      merchantMargin,
      compPrice,
      compDeductions,
      compProfit,
      compMargin,
      priceDiff: Number(priceDiff.toFixed(2)),
      deductionsDiff: Number(deductionsDiff.toFixed(2)),
      profitDiff: Number(profitDiff.toFixed(2)),
      marginDiff: Number(marginDiff.toFixed(1)),
      verdict,
    };
  }, [selectedComparisonMerchant, selectedComparisonCompetitor, competitorInputs.salePrice, calcCompetitor]);

  const handleSaveComparisonBenchmark = () => {
    if (!selectedComparisonMerchant || !selectedComparisonCompetitor?.competitor) {
      if (shopify?.toast) {
        shopify.toast.show("Please select both a merchant product and a competitor product.");
      }
      return;
    }

    const compData = selectedComparisonCompetitor.competitor;

    setSavedProducts((prev) => {
      const idx = prev.findIndex((p) => getItemKey(p) === getItemKey(selectedComparisonMerchant));
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          competitor: { ...compData },
          hasCompetitorProfile: true,
        };
        return copy;
      }
      return prev;
    });

    const form = new FormData();
    form.append("intent", "save-competitor");
    form.append("productId", selectedComparisonMerchant.productId);
    form.append("variantId", selectedComparisonMerchant.variantId || "");
    form.append("variantTitle", selectedComparisonMerchant.variantTitle || "");
    form.append("title", selectedComparisonMerchant.title);
    form.append("sku", selectedComparisonMerchant.sku || "");
    form.append("imageUrl", selectedComparisonMerchant.imageUrl || "");
    form.append("salePrice", String(selectedComparisonMerchant.salePrice || 0));
    form.append("cogs", String(selectedComparisonMerchant.cogs || 0));
    form.append("shippingCost", String(selectedComparisonMerchant.shippingCost || 0));
    form.append("paymentGatewayRate", String(selectedComparisonMerchant.paymentGatewayRate || 0));
    form.append("paymentGatewayFixed", String(selectedComparisonMerchant.paymentGatewayFixed || 0));
    form.append("adSpendPerUnit", String(selectedComparisonMerchant.adSpendPerUnit || 0));
    form.append("discountPerUnit", String(selectedComparisonMerchant.discountPerUnit || 0));
    form.append("returnRate", String(selectedComparisonMerchant.returnRate || 0));
    form.append("returnCostPerUnit", String(selectedComparisonMerchant.returnCostPerUnit || 0));
    form.append("competitor", JSON.stringify(compData));

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(
        `Saved comparison benchmark between ${selectedComparisonMerchant.title} and ${compData.title || compData.storeName}!`
      );
    }
  };

  // Handler to load a saved competitor benchmark back into simulator
  const handleLoadCompetitorBenchmark = (p) => {
    handleSelectProduct(p);
    setCompetitorSelectionMode("manual");
    if (p.competitor) {
      loadCompetitorIntoForm(p.competitor, p.imageUrl || "");
    }
    setSelectedCalculationTab(1);
    if (typeof window !== "undefined") {
      const el = document.getElementById("competitor-profit-simulator");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 350, behavior: "smooth" });
      }
    }
    if (shopify?.toast) {
      shopify.toast.show(
        `Loaded "${p.competitor?.storeName || "Competitor"} - ${p.competitor?.title || p.title || "Competitor Product"}" into Competitor Simulator`
      );
    }
  };

  // Save cost profile: updates MongoDB and adds to All-Products Profit Matrix
  const handleSaveCost = () => {
    if (!selectedProduct.productId) {
      if (shopify?.toast) {
        shopify.toast.show("Please select a product first.");
      }
      return;
    }

    const savedAt = new Date().toISOString();
    const snapshot = {
      savedAt,
      salePrice: calc.price,
      totalDeductions: calc.totalDeductions,
      netProfit: calc.netProfit,
      netMarginPercent: calc.netMarginPercent,
      status: calc.status,
    };

    const savedItem = {
      productId: selectedProduct.productId,
      variantId: selectedProduct.variantId || "",
      variantTitle: selectedProduct.variantTitle || "",
      title: selectedProduct.title,
      sku: selectedProduct.sku || "",
      imageUrl: selectedProduct.imageUrl || "",
      collectionIds: selectedProduct.collectionIds || [],
      salePrice: calc.price,
      cogs: calc.cogs,
      shippingCost: calc.shipping,
      paymentGatewayRate: parseFloat(inputs.paymentGatewayRate) || 0,
      paymentGatewayFixed: parseFloat(inputs.paymentGatewayFixed) || 0,
      gatewayFee: calc.gatewayFee,
      adSpendPerUnit: calc.ads,
      discountPerUnit: calc.discount,
      returnRate: parseFloat(inputs.returnRate) || 0,
      returnCostPerUnit: parseFloat(inputs.returnCostPerUnit) || 0,
      amortizedReturnLoss: calc.returnLoss,
      totalDeductions: calc.totalDeductions,
      netProfit: calc.netProfit,
      netMarginPercent: calc.netMarginPercent,
      status: calc.status,
      merchantLastSavedAt: savedAt,
      isSaved: true,
      hasMerchantProfile: true,
      isCompetitorOnly: false,
    };

    setSavedProducts((prev) => {
      const existingIdx = prev.findIndex((p) => getItemKey(p) === getItemKey(savedItem));
      if (existingIdx >= 0) {
        const copy = [...prev];
        const prevHist = Array.isArray(copy[existingIdx].merchantSavedHistory)
          ? copy[existingIdx].merchantSavedHistory
          : [];
        copy[existingIdx] = applyHiddenCostMetrics(
          {
            ...copy[existingIdx],
            ...savedItem,
            merchantSavedHistory: [...prevHist, snapshot].slice(-100),
          },
          hiddenCostSettings
        );
        return copy;
      } else {
        return [
          applyHiddenCostMetrics(
            { ...savedItem, merchantSavedHistory: [snapshot] },
            hiddenCostSettings
          ),
          ...prev,
        ];
      }
    });
    setNowMs(Date.now());

    const form = new FormData();
    form.append("intent", "save-cost");
    form.append("productId", selectedProduct.productId);
    form.append("variantId", selectedProduct.variantId || "");
    form.append("variantTitle", selectedProduct.variantTitle || "");
    form.append("title", selectedProduct.title);
    form.append("sku", selectedProduct.sku || "");
    form.append("imageUrl", selectedProduct.imageUrl || "");
    form.append("salePrice", inputs.salePrice);
    form.append("cogs", inputs.cogs);
    form.append("shippingCost", inputs.shippingCost);
    form.append("paymentGatewayRate", inputs.paymentGatewayRate);
    form.append("paymentGatewayFixed", inputs.paymentGatewayFixed);
    form.append("adSpendPerUnit", inputs.adSpendPerUnit);
    form.append("discountPerUnit", inputs.discountPerUnit);
    form.append("returnRate", inputs.returnRate);
    form.append("returnCostPerUnit", inputs.returnCostPerUnit);

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(`Saved ${selectedProduct.title} & added to Profit Matrix!`);
    }
  };

  // Mark Merchant Timing "Over": save Start Time & End Time and open duration summary
  const handleMerchantOverTiming = () => {
    if (!selectedProduct?.productId) return;
    const endTime = new Date().toISOString();
    const existing = savedProducts.find((p) => getItemKey(p) === getItemKey(selectedProduct));
    const sessions = Array.isArray(existing?.merchantTimingSessions) ? existing.merchantTimingSessions : [];
    const lastSession = sessions[sessions.length - 1];
    const startTime =
      existing?.merchantLastSavedAt ||
      lastSession?.endTime ||
      existing?.updatedAt ||
      existing?.createdAt ||
      endTime;

    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const durationMs = !Number.isNaN(startMs) ? Math.max(0, endMs - startMs) : 0;

    const history = Array.isArray(existing?.merchantSavedHistory) ? existing.merchantSavedHistory : [];
    const startSnap = history.find((h) => h.savedAt === startTime) || history[0];
    const startProfit = Math.max(0, Number(startSnap?.netProfit ?? existing?.netProfit ?? calc.netProfit));
    const startMargin = Math.max(0, Number(startSnap?.netMarginPercent ?? existing?.netMarginPercent ?? calc.netMarginPercent));
    const endProfit = Math.max(0, calc.netProfit);
    const endMargin = Math.max(0, calc.netMarginPercent);

    const sessionPayload = {
      startTime,
      endTime,
      durationMs,
      startProfit,
      startMargin,
      endProfit,
      endMargin,
      salePrice: calc.price,
      totalDeductions: calc.totalDeductions,
      status: calc.status,
    };

    setSavedProducts((prev) => {
      const idx = prev.findIndex((p) => getItemKey(p) === getItemKey(selectedProduct));
      if (idx >= 0) {
        const copy = [...prev];
        const prevSessions = Array.isArray(copy[idx].merchantTimingSessions) ? copy[idx].merchantTimingSessions : [];
        copy[idx] = {
          ...copy[idx],
          merchantTimingSessions: [...prevSessions, sessionPayload].slice(-50),
        };
        return copy;
      }
      return prev;
    });

    const form = new FormData();
    form.append("intent", "over-timing");
    form.append("saveTarget", "merchant");
    form.append("productId", selectedProduct.productId);
    form.append("variantId", selectedProduct.variantId || "");
    form.append("variantTitle", selectedProduct.variantTitle || "");
    form.append("title", selectedProduct.title);
    form.append("sku", selectedProduct.sku || "");
    form.append("imageUrl", selectedProduct.imageUrl || "");
    form.append("salePrice", inputs.salePrice);
    form.append("cogs", inputs.cogs);
    form.append("shippingCost", inputs.shippingCost);
    form.append("paymentGatewayRate", inputs.paymentGatewayRate);
    form.append("paymentGatewayFixed", inputs.paymentGatewayFixed);
    form.append("adSpendPerUnit", inputs.adSpendPerUnit);
    form.append("discountPerUnit", inputs.discountPerUnit);
    form.append("returnRate", inputs.returnRate);
    form.append("returnCostPerUnit", inputs.returnCostPerUnit);
    form.append("timingSession", JSON.stringify(sessionPayload));
    fetcher.submit(form, { method: "POST" });

    setNowMs(Date.now());
    setTimingOverviewModal({ open: true, section: "merchant", session: sessionPayload });
    if (shopify?.toast) {
      shopify.toast.show(`Saved timing session (${formatDuration(durationMs)}) for ${selectedProduct.title}`);
    }
  };

  // Save Competitor / Benchmark Data to MongoDB
  const handleSaveCompetitor = (forceNew = false) => {
    const isForceNew = forceNew === true;
    const isOwnStore = competitorSelectionMode === "own_store";
    const targetProduct =
      isOwnStore && selectedCompetitorOwnStoreProduct
        ? selectedCompetitorOwnStoreProduct
        : selectedProduct;

    if (!targetProduct?.productId) {
      if (shopify?.toast) {
        shopify.toast.show(
          isOwnStore
            ? "Please select an own-store product first."
            : "Please select a merchant product first."
        );
      }
      return;
    }

    const compSavedAt = new Date().toISOString();
    const resolvedCompetitorId =
      !isForceNew && editingCompetitorId && editingCompetitorId !== "__new__"
        ? editingCompetitorId
        : `comp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const competitorData = {
      competitorId: resolvedCompetitorId,
      savedAt: compSavedAt,
      storeName:
        competitorInputs.storeName ||
        (isOwnStore
          ? `Own Store: ${targetProduct.sku || targetProduct.title || "Own Store Benchmark"}`
          : "Competitor Store"),
      title:
        competitorInputs.title ||
        (isOwnStore ? targetProduct.title || "Own Store Benchmark" : "Competitor Product"),
      imageUrl:
        competitorInputs.imageUrl ||
        (isOwnStore ? targetProduct.imageUrl || "" : ""),
      salePrice: calcCompetitor.price,
      cogs: calcCompetitor.cogs,
      shippingCost: calcCompetitor.shipping,
      paymentGatewayRate: parseFloat(competitorInputs.paymentGatewayRate) || 0,
      paymentGatewayFixed: parseFloat(competitorInputs.paymentGatewayFixed) || 0,
      gatewayFee: calcCompetitor.gatewayFee,
      adSpendPerUnit: calcCompetitor.ads,
      discountPerUnit: calcCompetitor.discount,
      returnRate: parseFloat(competitorInputs.returnRate) || 0,
      returnCostPerUnit: parseFloat(competitorInputs.returnCostPerUnit) || 0,
      returnLoss: calcCompetitor.returnLoss,
      totalDeductions: calcCompetitor.totalDeductions,
      netProfit: calcCompetitor.netProfit,
      netMarginPercent: calcCompetitor.netMarginPercent,
      status: calcCompetitor.status,
    };

    const isUsingPrimarySimulator = getItemKey(targetProduct) === getItemKey(selectedProduct);
    const existingSaved = savedProducts.find((p) => getItemKey(p) === getItemKey(targetProduct));
    const merchantBase = isUsingPrimarySimulator
      ? {
        salePrice: calc.price,
        cogs: calc.cogs,
        shippingCost: calc.shipping,
        paymentGatewayRate: parseFloat(inputs.paymentGatewayRate) || 0,
        paymentGatewayFixed: parseFloat(inputs.paymentGatewayFixed) || 0,
        gatewayFee: calc.gatewayFee,
        adSpendPerUnit: calc.ads,
        discountPerUnit: calc.discount,
        returnRate: parseFloat(inputs.returnRate) || 0,
        returnCostPerUnit: parseFloat(inputs.returnCostPerUnit) || 0,
        amortizedReturnLoss: calc.returnLoss,
        totalDeductions: calc.totalDeductions,
        netProfit: calc.netProfit,
        netMarginPercent: calc.netMarginPercent,
        status: calc.status,
      }
      : {
        salePrice: Number(existingSaved?.salePrice ?? targetProduct.salePrice ?? 0),
        cogs: Number(existingSaved?.cogs ?? targetProduct.cogs ?? 0),
        shippingCost: Number(existingSaved?.shippingCost ?? targetProduct.shippingCost ?? 0),
        paymentGatewayRate: Number(existingSaved?.paymentGatewayRate ?? targetProduct.paymentGatewayRate ?? 0),
        paymentGatewayFixed: Number(existingSaved?.paymentGatewayFixed ?? targetProduct.paymentGatewayFixed ?? 0),
        gatewayFee: Number(existingSaved?.gatewayFee ?? targetProduct.gatewayFee ?? 0),
        adSpendPerUnit: Number(existingSaved?.adSpendPerUnit ?? targetProduct.adSpendPerUnit ?? 0),
        discountPerUnit: Number(existingSaved?.discountPerUnit ?? targetProduct.discountPerUnit ?? 0),
        returnRate: Number(existingSaved?.returnRate ?? targetProduct.returnRate ?? 0),
        returnCostPerUnit: Number(existingSaved?.returnCostPerUnit ?? targetProduct.returnCostPerUnit ?? 0),
        amortizedReturnLoss: Number(existingSaved?.amortizedReturnLoss ?? targetProduct.amortizedReturnLoss ?? 0),
        totalDeductions: Number(existingSaved?.totalDeductions ?? targetProduct.totalDeductions ?? 0),
        netProfit: Number(existingSaved?.netProfit ?? targetProduct.netProfit ?? 0),
        netMarginPercent: Number(existingSaved?.netMarginPercent ?? targetProduct.netMarginPercent ?? 0),
        status: existingSaved?.status || targetProduct.status || "healthy",
      };

    const compSnapshot = {
      savedAt: compSavedAt,
      storeName: competitorData.storeName,
      title: competitorData.title,
      salePrice: competitorData.salePrice,
      totalDeductions: competitorData.totalDeductions,
      netProfit: competitorData.netProfit,
      netMarginPercent: competitorData.netMarginPercent,
      status: competitorData.status,
    };

    setEditingCompetitorId(resolvedCompetitorId);

    setSavedProducts((prev) => {
      const existingIdx = prev.findIndex((p) => getItemKey(p) === getItemKey(targetProduct));
      if (existingIdx >= 0) {
        const copy = [...prev];
        const prevCompHist = Array.isArray(copy[existingIdx].competitorSavedHistory)
          ? copy[existingIdx].competitorSavedHistory
          : [];
        const prevComps = getProductCompetitorsList(copy[existingIdx]);
        const matchCompIdx = prevComps.findIndex((c) => c.competitorId === resolvedCompetitorId);
        const nextComps =
          matchCompIdx >= 0
            ? prevComps.map((c, idx) => (idx === matchCompIdx ? competitorData : c))
            : [...prevComps, competitorData];
        copy[existingIdx] = applyHiddenCostMetrics(
          {
            ...copy[existingIdx],
            competitor: competitorData,
            competitors: nextComps,
            competitorLastSavedAt: compSavedAt,
            competitorSavedHistory: [...prevCompHist, compSnapshot].slice(-100),
            hasCompetitorProfile: true,
          },
          hiddenCostSettings
        );
        return copy;
      } else {
        const newSaved = applyHiddenCostMetrics(
          {
            productId: targetProduct.productId,
            variantId: targetProduct.variantId || "",
            variantTitle: targetProduct.variantTitle || "",
            title: targetProduct.title,
            sku: targetProduct.sku || "",
            imageUrl: targetProduct.imageUrl || "",
            collectionIds: targetProduct.collectionIds || [],
            ...merchantBase,
            competitor: competitorData,
            competitors: [competitorData],
            competitorLastSavedAt: compSavedAt,
            competitorSavedHistory: [compSnapshot],
            isSaved: true,
            hasCompetitorProfile: true,
            isCompetitorOnly: true,
          },
          hiddenCostSettings
        );
        return [newSaved, ...prev];
      }
    });
    setNowMs(Date.now());

    const form = new FormData();
    form.append("intent", "save-competitor");
    form.append("productId", targetProduct.productId);
    form.append("variantId", targetProduct.variantId || "");
    form.append("title", targetProduct.title);
    form.append("sku", targetProduct.sku || "");
    form.append("imageUrl", targetProduct.imageUrl || "");
    form.append("salePrice", String(merchantBase.salePrice));
    form.append("cogs", String(merchantBase.cogs));
    form.append("shippingCost", String(merchantBase.shippingCost));
    form.append("paymentGatewayRate", String(merchantBase.paymentGatewayRate));
    form.append("paymentGatewayFixed", String(merchantBase.paymentGatewayFixed));
    form.append("adSpendPerUnit", String(merchantBase.adSpendPerUnit));
    form.append("discountPerUnit", String(merchantBase.discountPerUnit));
    form.append("returnRate", String(merchantBase.returnRate));
    form.append("returnCostPerUnit", String(merchantBase.returnCostPerUnit));
    form.append("competitor", JSON.stringify(competitorData));

    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(
        isOwnStore
          ? `Saved own-store competitor profile for ${competitorData.title}!`
          : `Saved competitor profile for ${competitorData.title}!`
      );
    }
  };

  // Mark Competitor Timing "Over": save Start Time & End Time and open duration summary
  const handleCompetitorOverTiming = () => {
    const isOwnStore = competitorSelectionMode === "own_store";
    const targetProduct =
      isOwnStore && selectedCompetitorOwnStoreProduct
        ? selectedCompetitorOwnStoreProduct
        : selectedProduct;

    if (!targetProduct?.productId) return;

    const endTime = new Date().toISOString();
    const existing = savedProducts.find((p) => getItemKey(p) === getItemKey(targetProduct));
    const sessions = Array.isArray(existing?.competitorTimingSessions) ? existing.competitorTimingSessions : [];
    const lastSession = sessions[sessions.length - 1];
    const startTime =
      existing?.competitorLastSavedAt ||
      lastSession?.endTime ||
      (existing?.competitor ? existing?.updatedAt || existing?.createdAt : "") ||
      endTime;

    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const durationMs = !Number.isNaN(startMs) ? Math.max(0, endMs - startMs) : 0;

    const history = Array.isArray(existing?.competitorSavedHistory) ? existing.competitorSavedHistory : [];
    const startSnap = history.find((h) => h.savedAt === startTime) || history[0];
    const startProfit = Math.max(
      0,
      Number(startSnap?.netProfit ?? existing?.competitor?.netProfit ?? calcCompetitor.netProfit)
    );
    const startMargin = Math.max(
      0,
      Number(startSnap?.netMarginPercent ?? existing?.competitor?.netMarginPercent ?? calcCompetitor.netMarginPercent)
    );
    const endProfit = Math.max(0, calcCompetitor.netProfit);
    const endMargin = Math.max(0, calcCompetitor.netMarginPercent);

    const sessionPayload = {
      startTime,
      endTime,
      durationMs,
      startProfit,
      startMargin,
      endProfit,
      endMargin,
      salePrice: calcCompetitor.price,
      totalDeductions: calcCompetitor.totalDeductions,
      status: calcCompetitor.status,
    };

    setSavedProducts((prev) => {
      const idx = prev.findIndex((p) => getItemKey(p) === getItemKey(targetProduct));
      if (idx >= 0) {
        const copy = [...prev];
        const prevSessions = Array.isArray(copy[idx].competitorTimingSessions)
          ? copy[idx].competitorTimingSessions
          : [];
        copy[idx] = {
          ...copy[idx],
          competitorTimingSessions: [...prevSessions, sessionPayload].slice(-50),
        };
        return copy;
      }
      return prev;
    });

    const form = new FormData();
    form.append("intent", "over-timing");
    form.append("saveTarget", "competitor");
    form.append("productId", targetProduct.productId);
    form.append("variantId", targetProduct.variantId || "");
    form.append("variantTitle", targetProduct.variantTitle || "");
    form.append("title", targetProduct.title);
    form.append("sku", targetProduct.sku || "");
    form.append("imageUrl", targetProduct.imageUrl || "");
    form.append("salePrice", String(existing?.salePrice ?? targetProduct.salePrice ?? calc.price));
    form.append("cogs", String(existing?.cogs ?? targetProduct.cogs ?? calc.cogs));
    form.append("shippingCost", String(existing?.shippingCost ?? targetProduct.shippingCost ?? calc.shipping));
    form.append("timingSession", JSON.stringify(sessionPayload));
    fetcher.submit(form, { method: "POST" });

    setNowMs(Date.now());
    setTimingOverviewModal({ open: true, section: "competitor", session: sessionPayload });
    if (shopify?.toast) {
      shopify.toast.show(`Saved competitor timing session (${formatDuration(durationMs)})`);
    }
  };

  // State & Handlers for Edit/Delete Merchant Cost Profiles
  const [editMerchantModalOpen, setEditMerchantModalOpen] = useState(false);
  const [editMerchantData, setEditMerchantData] = useState(null);
  const [editMerchantErrors, setEditMerchantErrors] = useState({});
  const [deleteMerchantModalOpen, setDeleteMerchantModalOpen] = useState(false);
  const [deleteMerchantItem, setDeleteMerchantItem] = useState(null);

  const computeEditMerchantMetrics = useCallback((data) => {
    const price = Math.max(0, parseFloat(data?.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(data?.cogs) || 0);
    const shipping = Math.max(0, parseFloat(data?.shippingCost) || 0);
    const gwRate = Math.max(0, parseFloat(data?.paymentGatewayRate) || 0);
    const gwFixed = Math.max(0, parseFloat(data?.paymentGatewayFixed) || 0);
    const ads = Math.max(0, parseFloat(data?.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(data?.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(data?.returnRate) || 0);
    const retCost = Math.max(0, parseFloat(data?.returnCostPerUnit) || 0);

    const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const totalDeductions = cogs + shipping + gatewayFee + ads + discount + returnLoss;
    const rawNetProfit = price - totalDeductions;
    const rawNetMarginPercent = price > 0 ? (rawNetProfit / price) * 100 : 0;

    return {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      rawNetProfit,
      rawNetMarginPercent,
      netProfit: rawNetProfit,
      netMarginPercent: rawNetMarginPercent,
    };
  }, []);

  // Live calculation inside Merchant Edit Modal
  const editMerchantCalc = useMemo(() => {
    if (!editMerchantData) return null;
    const {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      rawNetProfit,
      netProfit,
      netMarginPercent,
    } = computeEditMerchantMetrics(editMerchantData);

    let status = "healthy";
    if (rawNetProfit <= 0) status = "losing";
    else if (netMarginPercent < 15) status = "warning";

    return {
      price,
      cogs,
      shipping,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      ads,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalDeductions: Number(totalDeductions.toFixed(2)),
      rawNetProfit: Number(rawNetProfit.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMarginPercent: Number(netMarginPercent.toFixed(1)),
      status,
    };
  }, [editMerchantData, computeEditMerchantMetrics]);

  const handleEditMerchantInputChange = (field, value) => {
    if (!editMerchantData) return;
    applyValidatedProfitInput(
      field,
      value,
      editMerchantData,
      computeEditMerchantMetrics,
      setEditMerchantData,
      setEditMerchantErrors
    );
  };

  const handleOpenEditMerchant = (p) => {
    setEditMerchantErrors({});
    setEditMerchantData({
      productId: p.productId,
      variantId: p.variantId || "",
      title: p.title,
      sku: p.sku || "",
      imageUrl: p.imageUrl || "",
      collectionIds: p.collectionIds || [],
      salePrice: String(p.salePrice ?? 0),
      cogs: String(p.cogs ?? 0),
      shippingCost: String(p.shippingCost ?? 0),
      paymentGatewayRate: String(p.paymentGatewayRate ?? 0.029),
      paymentGatewayFixed: String(p.paymentGatewayFixed ?? 0.30),
      adSpendPerUnit: String(p.adSpendPerUnit ?? 0),
      discountPerUnit: String(p.discountPerUnit ?? 0),
      returnRate: String(p.returnRate ?? 0.05),
      returnCostPerUnit: String(p.returnCostPerUnit ?? 0),
    });
    setEditMerchantModalOpen(true);
  };

  const handleSaveEditMerchant = () => {
    if (!editMerchantData || !editMerchantCalc) return;

    const updatedItem = {
      productId: editMerchantData.productId,
      variantId: editMerchantData.variantId,
      title: editMerchantData.title,
      sku: editMerchantData.sku,
      imageUrl: editMerchantData.imageUrl,
      collectionIds: editMerchantData.collectionIds || [],
      salePrice: editMerchantCalc.price,
      cogs: editMerchantCalc.cogs,
      shippingCost: editMerchantCalc.shipping,
      paymentGatewayRate: parseFloat(editMerchantData.paymentGatewayRate) || 0,
      paymentGatewayFixed: parseFloat(editMerchantData.paymentGatewayFixed) || 0,
      gatewayFee: editMerchantCalc.gatewayFee,
      adSpendPerUnit: editMerchantCalc.ads,
      discountPerUnit: editMerchantCalc.discount,
      returnRate: parseFloat(editMerchantData.returnRate) || 0,
      returnCostPerUnit: parseFloat(editMerchantData.returnCostPerUnit) || 0,
      amortizedReturnLoss: editMerchantCalc.returnLoss,
      totalDeductions: editMerchantCalc.totalDeductions,
      netProfit: editMerchantCalc.netProfit,
      netMarginPercent: editMerchantCalc.netMarginPercent,
      status: editMerchantCalc.status,
      isSaved: true,
      hasMerchantProfile: true,
      isCompetitorOnly: false,
    };

    setSavedProducts((prev) => {
      const idx = prev.findIndex((p) => getItemKey(p) === getItemKey(updatedItem));
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = applyHiddenCostMetrics({ ...copy[idx], ...updatedItem }, hiddenCostSettings);
        return copy;
      }
      return [applyHiddenCostMetrics(updatedItem, hiddenCostSettings), ...prev];
    });

    if (getItemKey(selectedProduct) === getItemKey(updatedItem)) {
      setSelectedProduct((prev) => ({ ...prev, ...updatedItem }));
      setInputs({
        salePrice: editMerchantData.salePrice,
        cogs: editMerchantData.cogs,
        shippingCost: editMerchantData.shippingCost,
        paymentGatewayRate: editMerchantData.paymentGatewayRate,
        paymentGatewayFixed: editMerchantData.paymentGatewayFixed,
        adSpendPerUnit: editMerchantData.adSpendPerUnit,
        discountPerUnit: editMerchantData.discountPerUnit,
        returnRate: editMerchantData.returnRate,
        returnCostPerUnit: editMerchantData.returnCostPerUnit,
      });
    }

    const form = new FormData();
    form.append("intent", "save-cost");
    form.append("productId", editMerchantData.productId);
    form.append("variantId", editMerchantData.variantId || "");
    form.append("title", editMerchantData.title);
    form.append("sku", editMerchantData.sku || "");
    form.append("imageUrl", editMerchantData.imageUrl || "");
    form.append("salePrice", editMerchantData.salePrice);
    form.append("cogs", editMerchantData.cogs);
    form.append("shippingCost", editMerchantData.shippingCost);
    form.append("paymentGatewayRate", editMerchantData.paymentGatewayRate);
    form.append("paymentGatewayFixed", editMerchantData.paymentGatewayFixed);
    form.append("adSpendPerUnit", editMerchantData.adSpendPerUnit);
    form.append("discountPerUnit", editMerchantData.discountPerUnit);
    form.append("returnRate", editMerchantData.returnRate);
    form.append("returnCostPerUnit", editMerchantData.returnCostPerUnit);

    fetcher.submit(form, { method: "POST" });
    setEditMerchantModalOpen(false);

    if (shopify?.toast) {
      shopify.toast.show(`Updated cost profile for ${editMerchantData.title}`);
    }
  };

  const handleOpenDeleteMerchant = (p) => {
    setDeleteMerchantItem(p);
    setDeleteMerchantModalOpen(true);
  };

  const handleConfirmDeleteMerchant = () => {
    if (!deleteMerchantItem) return;

    setSavedProducts((prev) => prev.filter((p) => getItemKey(p) !== getItemKey(deleteMerchantItem)));

    const form = new FormData();
    form.append("intent", "delete-merchant");
    form.append("productId", deleteMerchantItem.productId);
    form.append("variantId", deleteMerchantItem.variantId || "");
    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(`Deleted cost profile for ${deleteMerchantItem.title}`);
    }

    setDeleteMerchantModalOpen(false);
    setDeleteMerchantItem(null);
  };

  // State & Handlers for Edit/Delete Competitor Benchmarks
  const [editCompetitorModalOpen, setEditCompetitorModalOpen] = useState(false);
  const [editCompetitorData, setEditCompetitorData] = useState(null);
  const [editCompetitorErrors, setEditCompetitorErrors] = useState({});
  const [deleteCompetitorModalOpen, setDeleteCompetitorModalOpen] = useState(false);
  const [deleteCompetitorItem, setDeleteCompetitorItem] = useState(null);

  // Live calculation inside Competitor Edit Modal
  const editCompCalc = useMemo(() => {
    if (!editCompetitorData) return null;
    const {
      price,
      cogs,
      shipping,
      gatewayFee: gwFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      rawNetProfit,
      netProfit,
      netMarginPercent,
    } = computeEditMerchantMetrics(editCompetitorData);

    let status = "healthy";
    if (rawNetProfit <= 0) status = "losing";
    else if (netMarginPercent < 15) status = "warning";

    const ownPrice = Math.max(0, Number(editCompetitorData.ownPrice || 0));
    const ownProfit = Number(editCompetitorData.ownProfit || 0);
    const ownMargin = Number(editCompetitorData.ownMargin || 0);

    const priceDiff = ownPrice - price;
    const profitEdge = ownProfit - netProfit;
    const marginDiff = ownMargin - netMarginPercent;

    return {
      price,
      cogs,
      shipping,
      gatewayFee: Number(gwFee.toFixed(2)),
      ads,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalDeductions: Number(totalDeductions.toFixed(2)),
      rawNetProfit: Number(rawNetProfit.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMarginPercent: Number(netMarginPercent.toFixed(1)),
      status,
      priceDiff: Number(priceDiff.toFixed(2)),
      profitEdge: Number(profitEdge.toFixed(2)),
      marginDiff: Number(marginDiff.toFixed(1)),
    };
  }, [editCompetitorData, computeEditMerchantMetrics]);

  const handleEditCompetitorInputChange = (field, value) => {
    if (!editCompetitorData) return;
    applyValidatedProfitInput(
      field,
      value,
      editCompetitorData,
      computeEditMerchantMetrics,
      setEditCompetitorData,
      setEditCompetitorErrors
    );
  };

  const handleOpenEditCompetitor = (p) => {
    const comp = p.competitor || {};
    setEditCompetitorErrors({});
    setEditCompetitorData({
      productId: p.productId,
      variantId: p.variantId || "",
      competitorId: comp.competitorId || p.competitorId || "comp-primary",
      title: p.title,
      sku: p.sku || "",
      imageUrl: p.imageUrl || "",
      ownPrice: p.salePrice || 0,
      ownProfit: p.netProfit || 0,
      ownMargin: p.netMarginPercent || 0,
      storeName: comp.storeName || "Competitor Store",
      compTitle: comp.title || "Competitor Product",
      compImageUrl: comp.imageUrl || "",
      salePrice: String(comp.salePrice ?? p.salePrice ?? 0),
      cogs: String(comp.cogs ?? 0),
      shippingCost: String(comp.shippingCost ?? 0),
      paymentGatewayRate: String(comp.paymentGatewayRate ?? 0),
      paymentGatewayFixed: String(comp.paymentGatewayFixed ?? 0),
      adSpendPerUnit: String(comp.adSpendPerUnit ?? 0),
      discountPerUnit: String(comp.discountPerUnit ?? 0),
      returnRate: String(comp.returnRate ?? 0),
      returnCostPerUnit: String(comp.returnCostPerUnit ?? 0),
    });
    setEditCompetitorModalOpen(true);
  };

  const handleSaveEditCompetitor = () => {
    if (!editCompetitorData || !editCompCalc) return;

    const compId = editCompetitorData.competitorId || "comp-primary";
    const competitorData = {
      competitorId: compId,
      savedAt: new Date().toISOString(),
      storeName: editCompetitorData.storeName || "Competitor Store",
      title: editCompetitorData.compTitle || "Competitor Product",
      imageUrl: editCompetitorData.compImageUrl || "",
      salePrice: editCompCalc.price,
      cogs: editCompCalc.cogs,
      shippingCost: editCompCalc.shipping,
      paymentGatewayRate: parseFloat(editCompetitorData.paymentGatewayRate) || 0,
      paymentGatewayFixed: parseFloat(editCompetitorData.paymentGatewayFixed) || 0,
      gatewayFee: editCompCalc.gatewayFee,
      adSpendPerUnit: editCompCalc.ads,
      discountPerUnit: editCompCalc.discount,
      returnRate: parseFloat(editCompetitorData.returnRate) || 0,
      returnCostPerUnit: parseFloat(editCompetitorData.returnCostPerUnit) || 0,
      returnLoss: editCompCalc.returnLoss,
      totalDeductions: editCompCalc.totalDeductions,
      netProfit: editCompCalc.netProfit,
      netMarginPercent: editCompCalc.netMarginPercent,
      status: editCompCalc.status,
    };

    setSavedProducts((prev) => {
      const idx = prev.findIndex((p) => p.productId === editCompetitorData.productId && (p.variantId || "") === (editCompetitorData.variantId || ""));
      if (idx >= 0) {
        const copy = [...prev];
        const prevComps = getProductCompetitorsList(copy[idx]);
        const matchIdx = prevComps.findIndex((c) => c.competitorId === compId);
        const nextComps =
          matchIdx >= 0
            ? prevComps.map((c, i) => (i === matchIdx ? competitorData : c))
            : [...prevComps, competitorData];
        copy[idx] = applyHiddenCostMetrics(
          {
            ...copy[idx],
            competitor: competitorData,
            competitors: nextComps,
            hasCompetitorProfile: true,
          },
          hiddenCostSettings
        );
        return copy;
      }
      return prev;
    });

    if (selectedProduct.productId === editCompetitorData.productId && editingCompetitorId === compId) {
      setCompetitorInputs({
        storeName: competitorData.storeName,
        title: competitorData.title,
        imageUrl: competitorData.imageUrl,
        salePrice: String(competitorData.salePrice),
        cogs: String(competitorData.cogs),
        shippingCost: String(competitorData.shippingCost),
        paymentGatewayRate: String(editCompetitorData.paymentGatewayRate),
        paymentGatewayFixed: String(editCompetitorData.paymentGatewayFixed),
        adSpendPerUnit: String(competitorData.adSpendPerUnit),
        discountPerUnit: String(competitorData.discountPerUnit),
        returnRate: String(editCompetitorData.returnRate),
        returnCostPerUnit: String(editCompetitorData.returnCostPerUnit),
      });
    }

    const targetProduct = savedProducts.find((p) => p.productId === editCompetitorData.productId && (p.variantId || "") === (editCompetitorData.variantId || "")) || selectedProduct;
    const form = new FormData();
    form.append("intent", "save-competitor");
    form.append("productId", editCompetitorData.productId);
    form.append("variantId", editCompetitorData.variantId || "");
    form.append("title", editCompetitorData.title);
    form.append("sku", editCompetitorData.sku || "");
    form.append("imageUrl", editCompetitorData.imageUrl || "");
    form.append("salePrice", String(targetProduct.salePrice || 0));
    form.append("cogs", String(targetProduct.cogs || 0));
    form.append("shippingCost", String(targetProduct.shippingCost || 0));
    form.append("paymentGatewayRate", String(targetProduct.paymentGatewayRate || 0));
    form.append("paymentGatewayFixed", String(targetProduct.paymentGatewayFixed || 0));
    form.append("adSpendPerUnit", String(targetProduct.adSpendPerUnit || 0));
    form.append("discountPerUnit", String(targetProduct.discountPerUnit || 0));
    form.append("returnRate", String(targetProduct.returnRate || 0));
    form.append("returnCostPerUnit", String(targetProduct.returnCostPerUnit || 0));
    form.append("competitor", JSON.stringify(competitorData));

    fetcher.submit(form, { method: "POST" });
    setEditCompetitorModalOpen(false);

    if (shopify?.toast) {
      shopify.toast.show(`Updated ${competitorData.storeName} benchmark for ${editCompetitorData.title}`);
    }
  };

  const handleOpenDeleteCompetitor = (p) => {
    setDeleteCompetitorItem(p);
    setDeleteCompetitorModalOpen(true);
  };

  const handleConfirmDeleteCompetitor = () => {
    if (!deleteCompetitorItem) return;

    const compIdToDelete =
      deleteCompetitorItem.competitorId ||
      deleteCompetitorItem.competitor?.competitorId ||
      "";

    setSavedProducts((prev) =>
      prev
        .map((p) => {
          if (getItemKey(p) === getItemKey(deleteCompetitorItem)) {
            const copy = { ...p };
            const currentComps = getProductCompetitorsList(copy);
            const remaining = compIdToDelete
              ? currentComps.filter((c) => c.competitorId !== compIdToDelete)
              : [];
            copy.competitors = remaining;
            if (remaining.length > 0) {
              copy.competitor = remaining[0];
              copy.hasCompetitorProfile = true;
            } else {
              delete copy.competitor;
              copy.hasCompetitorProfile = false;
            }
            return copy;
          }
          return p;
        })
        .filter((p) => !p.isCompetitorOnly || p.hasCompetitorProfile || getItemKey(p) !== getItemKey(deleteCompetitorItem))
    );

    if (editingCompetitorId && editingCompetitorId === compIdToDelete) {
      setEditingCompetitorId("");
    }

    const form = new FormData();
    form.append("intent", "delete-competitor");
    form.append("productId", deleteCompetitorItem.productId);
    form.append("variantId", deleteCompetitorItem.variantId || "");
    if (compIdToDelete) {
      form.append("competitorId", compIdToDelete);
    }
    fetcher.submit(form, { method: "POST" });

    if (shopify?.toast) {
      shopify.toast.show(
        `Deleted ${deleteCompetitorItem.competitor?.storeName || "competitor"} benchmark for ${deleteCompetitorItem.title}`
      );
    }

    setDeleteCompetitorModalOpen(false);
    setDeleteCompetitorItem(null);
  };

  // Row markup for Merchant Own Store Saved Profiles
  const rowMarkup = merchantProductsPagination.paginatedItems.map((p, index) => {
    const rowKey = getItemKey(p);
    const isSelected = getItemKey(selectedProduct) === rowKey;
    return (
      <IndexTable.Row
        id={rowKey}
        key={rowKey}
        position={index}
        selected={isSelected}
        onClick={() => handleLoadMerchantIntoSimulator(p)}
      >
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            <Thumbnail
              size="small"
              source={p.imageUrl || ProductIcon}
              alt={p.title}
            />
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                {p.variantTitle && (
                  <Badge tone="attention" size="small">
                    {p.variantTitle}
                  </Badge>
                )}
                {isSelected && (
                  <Badge tone="success" size="small">
                    Active in Simulator
                  </Badge>
                )}
              </InlineStack>
              <Text variant="bodyXs" tone="subdued" as="span">
                SKU: {p.sku || "N/A"} • Click to calculate
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>${p.salePrice.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.cogs.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.shippingCost.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${p.adSpendPerUnit.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${(p.amortizedReturnLoss || 0).toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            tone={p.netProfit > 0 ? "success" : "critical"}
            as="span"
          >
            ${p.netProfit.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="semibold"
            tone={p.status === "healthy" ? "success" : p.status === "warning" ? "caution" : "critical"}
            as="span"
          >
            {p.netMarginPercent}%
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={p.status === "healthy" ? "success" : p.status === "warning" ? "warning" : "critical"}>
            {p.status.toUpperCase()}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <BlockStack gap="100">
              <InlineStack gap="150" wrap={false} blockAlign="center">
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
              </InlineStack>
              <InlineStack gap="150" wrap={false} blockAlign="center">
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
                <Button
                  size="slim"
                  variant={isSelected ? "primary" : "secondary"}
                  icon={RefreshIcon}
                  onClick={() => handleLoadMerchantIntoSimulator(p)}
                >
                  {isSelected ? "Active" : "Simulate"}
                </Button>
              </InlineStack>
            </BlockStack>
          </Box>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Merchant Own Store Saved Profiles
  const merchantSavedMobileCardMarkup = merchantProductsPagination.paginatedItems.map((p) => {
    const rowKey = getItemKey(p);
    const isSelected = getItemKey(selectedProduct) === rowKey;
    const handleCardSelect = () => handleLoadMerchantIntoSimulator(p);
    const handleCardKeyDown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleCardSelect();
      }
    };

    return (
      <Box
        key={rowKey}
        borderWidth="025"
        borderColor={isSelected ? "border-brand" : "border"}
        borderRadius="300"
        padding="300"
        background={isSelected ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <Box
            role="button"
            tabIndex={0}
            onClick={handleCardSelect}
            onKeyDown={handleCardKeyDown}
            title="Tap to view & calculate in Interactive Simulator"
          >
            <BlockStack gap="250">
              <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                <InlineStack gap="200" blockAlign="center" wrap={false}>
                  <Thumbnail
                    size="small"
                    source={p.imageUrl || ProductIcon}
                    alt={p.title}
                  />
                  <BlockStack gap="050">
                    <Text variant="bodyMd" fontWeight="bold" as="span">
                      {p.title}
                    </Text>
                    <Text variant="bodyXs" tone="subdued" as="span">
                      SKU: {p.sku || "N/A"}
                    </Text>
                  </BlockStack>
                </InlineStack>
                <Badge
                  tone={
                    p.status === "healthy"
                      ? "success"
                      : p.status === "warning"
                        ? "warning"
                        : "critical"
                  }
                >
                  {p.status.toUpperCase()}
                </Badge>
              </InlineStack>

              {(p.variantTitle || isSelected) && (
                <InlineStack gap="100" wrap>
                  {p.variantTitle && (
                    <Badge tone="attention" size="small">
                      {p.variantTitle}
                    </Badge>
                  )}
                  {isSelected && (
                    <Badge tone="success" size="small">
                      Active in Simulator
                    </Badge>
                  )}
                </InlineStack>
              )}

              <Box
                background="bg-surface-secondary"
                borderRadius="200"
                padding="250"
              >
                <InlineGrid columns={2} gap="200">
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Final Net Profit
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={p.netProfit > 0 ? "success" : "critical"}
                      as="span"
                    >
                      ${p.netProfit.toFixed(2)}
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Final Margin %
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="semibold"
                      tone={
                        p.status === "healthy"
                          ? "success"
                          : p.status === "warning"
                            ? "caution"
                            : "critical"
                      }
                      as="span"
                    >
                      {p.netMarginPercent}%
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
                    Shipping
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.shippingCost.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Ad Spend
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${p.adSpendPerUnit.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Returns
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${(p.amortizedReturnLoss || 0).toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Box>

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
              variant={isSelected ? "primary" : "secondary"}
              icon={RefreshIcon}
              onClick={handleCardSelect}
            >
              {isSelected ? "Active" : "Simulate"}
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  // Row markup for Competitor Store Saved Profiles (Tab 1)
  const competitorProfileRowMarkup = competitorProfilesPagination.paginatedItems.map((p, index) => {
    const comp = p.competitor || {};
    const compPrice = Number(comp.salePrice || 0);
    const compCogs = Number(comp.cogs || 0);
    const compShipping = Number(comp.shippingCost || 0);
    const compAds = Number(comp.adSpendPerUnit || 0);
    const compDeductions = Number(comp.totalDeductions || compCogs + compShipping + compAds);
    const compProfit = Number(comp.netProfit || 0);
    const compMargin = Number(comp.netMarginPercent || 0);
    const compStatus = comp.status || (compProfit > 0 ? (compMargin >= 15 ? "healthy" : "warning") : "losing");
    const isSelected =
      selectedProduct.productId === p.productId &&
      selectedCalculationTab === 1 &&
      editingCompetitorId !== "__new__" &&
      (!editingCompetitorId || editingCompetitorId === p.competitorId);

    return (
      <IndexTable.Row
        id={p.entryKey || `comp-profile-${p.productId}-${index}`}
        key={p.entryKey || `comp-profile-${p.productId}-${index}`}
        position={index}
        selected={isSelected}
        onClick={() => handleLoadCompetitorBenchmark(p)}
      >
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            <Thumbnail
              size="small"
              source={comp.imageUrl || p.imageUrl || ProductIcon}
              alt={comp.title || "Competitor"}
            />
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center">
                <Badge tone="magic" size="small">
                  {comp.storeName || "Competitor Store"}
                </Badge>
                {isSelected && (
                  <Badge tone="success" size="small">
                    Active in Simulator
                  </Badge>
                )}
              </InlineStack>
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {comp.title || p.title || "Competitor Product"}
                </Text>
                {(comp.variantTitle || p.variantTitle) && (comp.variantTitle || p.variantTitle) !== "Default Title" && (
                  <Badge tone="attention" size="small">
                    {comp.variantTitle || p.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <Text variant="bodyXs" tone="subdued" as="span">
                Linked SKU: {p.sku || "N/A"} • Click to view details
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>${compPrice.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${compCogs.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${compShipping.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${compAds.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>${compDeductions.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            tone={compProfit > 0 ? "success" : "critical"}
            as="span"
          >
            ${compProfit.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="semibold"
            tone={compStatus === "healthy" ? "success" : compStatus === "warning" ? "caution" : "critical"}
            as="span"
          >
            {compMargin.toFixed(1)}%
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={compStatus === "healthy" ? "success" : compStatus === "warning" ? "warning" : "critical"}>
            {compStatus.toUpperCase()}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <BlockStack gap="100">
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={ViewIcon}
                  onClick={(e) => {
                    e.stopPropagation();
                    setViewCalcModalData({ type: "competitor", item: p });
                  }}
                >
                  View
                </Button>
                <Button
                  size="slim"
                  icon={EditIcon}
                  onClick={() => handleOpenEditCompetitor(p)}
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
                  onClick={() => handleOpenDeleteCompetitor(p)}
                >
                  Delete
                </Button>
                <Button
                  size="slim"
                  icon={RefreshIcon}
                  onClick={() => handleLoadCompetitorBenchmark(p)}
                >
                  Simulate
                </Button>
              </InlineStack>
            </BlockStack>
          </Box>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Competitor Store Saved Profiles (Tab 1)
  const competitorProfileMobileCardMarkup = competitorProfilesPagination.paginatedItems.map((p, index) => {
    const comp = p.competitor || {};
    const compPrice = Number(comp.salePrice || 0);
    const compCogs = Number(comp.cogs || 0);
    const compShipping = Number(comp.shippingCost || 0);
    const compAds = Number(comp.adSpendPerUnit || 0);
    const compDeductions = Number(comp.totalDeductions || compCogs + compShipping + compAds);
    const compProfit = Number(comp.netProfit || 0);
    const compMargin = Number(comp.netMarginPercent || 0);
    const compStatus = comp.status || (compProfit > 0 ? (compMargin >= 15 ? "healthy" : "warning") : "losing");
    const isSelected =
      selectedProduct.productId === p.productId &&
      selectedCalculationTab === 1 &&
      editingCompetitorId !== "__new__" &&
      (!editingCompetitorId || editingCompetitorId === p.competitorId);
    const handleCardSelect = () => handleLoadCompetitorBenchmark(p);
    const handleCardKeyDown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleCardSelect();
      }
    };

    return (
      <Box
        key={p.entryKey ? `mobile-${p.entryKey}` : `comp-profile-mobile-${p.productId}-${index}`}
        borderWidth="025"
        borderColor={isSelected ? "border-brand" : "border"}
        borderRadius="300"
        padding="300"
        background={isSelected ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <Box
            role="button"
            tabIndex={0}
            onClick={handleCardSelect}
            onKeyDown={handleCardKeyDown}
            title="Tap to view in Competitor Product Details & Image"
          >
            <BlockStack gap="250">
              <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                <InlineStack gap="200" blockAlign="center" wrap={false}>
                  <Thumbnail
                    size="small"
                    source={comp.imageUrl || p.imageUrl || ProductIcon}
                    alt={comp.title || "Competitor"}
                  />
                  <BlockStack gap="050">
                    <Text variant="bodyMd" fontWeight="bold" as="span">
                      {comp.title || p.title || "Competitor Product"}
                    </Text>
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Linked SKU: {p.sku || "N/A"}
                    </Text>
                  </BlockStack>
                </InlineStack>
                <Badge
                  tone={
                    compStatus === "healthy"
                      ? "success"
                      : compStatus === "warning"
                        ? "warning"
                        : "critical"
                  }
                >
                  {compStatus.toUpperCase()}
                </Badge>
              </InlineStack>

              <InlineStack gap="100" wrap>
                <Badge tone="magic" size="small">
                  {comp.storeName || "Competitor Store"}
                </Badge>
                {isSelected && (
                  <Badge tone="success" size="small">
                    Active in Simulator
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
                      Final Net Profit
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="bold"
                      tone={compProfit > 0 ? "success" : "critical"}
                      as="span"
                    >
                      ${compProfit.toFixed(2)}
                    </Text>
                  </BlockStack>
                  <BlockStack gap="050">
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Final Margin %
                    </Text>
                    <Text
                      variant="bodyMd"
                      fontWeight="semibold"
                      tone={
                        compStatus === "healthy"
                          ? "success"
                          : compStatus === "warning"
                            ? "caution"
                            : "critical"
                      }
                      as="span"
                    >
                      {compMargin.toFixed(1)}%
                    </Text>
                  </BlockStack>
                </InlineGrid>
              </Box>

              <InlineGrid columns={2} gap="200">
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Selling Price
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${compPrice.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    COGS
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${compCogs.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Shipping
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${compShipping.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Ad Spend
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${compAds.toFixed(2)}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Deductions
                  </Text>
                  <Text variant="bodySm" fontWeight="medium" as="span">
                    ${compDeductions.toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Box>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <InlineStack gap="150" blockAlign="center">
              <Button
                size="slim"
                icon={ViewIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  setViewCalcModalData({ type: "competitor", item: p });
                }}
              >
                View
              </Button>
              <Button
                size="slim"
                icon={EditIcon}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenEditCompetitor(p);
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
                  handleOpenDeleteCompetitor(p);
                }}
              >
                Delete
              </Button>
            </InlineStack>
            <Button
              size="slim"
              variant={isSelected ? "primary" : "secondary"}
              icon={RefreshIcon}
              onClick={handleCardSelect}
            >
              {isSelected ? "Active" : "Simulate"}
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  // Load a saved comparison row into the Comparison Product Calculation section above
  const handleSelectBenchmarkForComparison = useCallback(
    (p) => {
      if (!p) return;
      const candidateMerchantKey = getItemKey(p);
      const matchedMerchantOpt =
        merchantComparisonOptions.find((o) => o.value === candidateMerchantKey) ||
        merchantComparisonOptions.find((o) => o.value === p.productId) ||
        merchantComparisonOptions.find((o) => String(o.value).startsWith(`${p.productId}::`));
      const matchedCompKey =
        (p.entryKey && competitorComparisonOptions.some((o) => o.value === p.entryKey)
          ? p.entryKey
          : null) ||
        competitorComparisonOptions.find((o) => o.value === p.productId)?.value ||
        competitorComparisonOptions[0]?.value ||
        "";

      if (matchedMerchantOpt?.value) {
        setComparisonMerchantProductId(matchedMerchantOpt.value);
      }
      if (matchedCompKey) {
        setComparisonCompetitorProductId(matchedCompKey);
      }
      setSelectedCalculationTab(2);

      if (typeof document !== "undefined") {
        const target = document.getElementById("comparison-product-calc-section");
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (typeof window !== "undefined") {
          window.scrollTo({ top: 350, behavior: "smooth" });
        }
      }
    },
    [getItemKey, merchantComparisonOptions, competitorComparisonOptions]
  );

  // Row markup for Comparison Product Calculation Matrix (Tab 2)
  const comparisonBenchmarkRowMarkup = comparisonProductsPagination.paginatedItems.map((p, index) => {
    const comp = p.competitor || {};
    const compPrice = Number(comp.salePrice || 0);
    const compProfit = Number(comp.netProfit || 0);
    const compMargin = Number(comp.netMarginPercent || 0);
    const compDeductions = Number(comp.totalDeductions || (comp.cogs || 0) + (comp.shippingCost || 0) + (comp.adSpendPerUnit || 0));
    const compStatus = comp.status || (compProfit > 0 ? (compMargin >= 15 ? "healthy" : "warning") : "losing");

    const priceDiff = p.salePrice - compPrice;
    const profitEdge = p.netProfit - compProfit;
    const marginDiff = p.netMarginPercent - compMargin;
    const isActiveComparison = Boolean(p.entryKey && effectiveComparisonCompetitorId === p.entryKey);

    return (
      <IndexTable.Row
        id={p.entryKey ? `bench-${p.entryKey}` : `comp-bench-${p.productId}-${index}`}
        key={p.entryKey ? `bench-${p.entryKey}` : `comp-bench-${p.productId}-${index}`}
        position={index}
        selected={isActiveComparison}
        onClick={() => handleSelectBenchmarkForComparison(p)}
      >
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            <Thumbnail
              size="small"
              source={p.imageUrl || ProductIcon}
              alt={p.title}
            />
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                {p.variantTitle && p.variantTitle !== "Default Title" && (
                  <Badge tone="attention" size="small">
                    {p.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <Text variant="bodyXs" tone="subdued" as="span">
                SKU: {p.sku || "N/A"} • ${p.salePrice.toFixed(2)}
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            {comp.imageUrl ? (
              <Thumbnail
                size="small"
                source={comp.imageUrl}
                alt={comp.title || "Competitor"}
              />
            ) : null}
            <BlockStack gap="050">
              <InlineStack gap="100" blockAlign="center">
                <Badge tone="magic" size="small">
                  {comp.storeName || "Competitor"}
                </Badge>
              </InlineStack>
              <InlineStack gap="100" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="medium" as="span">
                  {comp.title || "Competitor Product"}
                </Text>
                {(comp.variantTitle || p.variantTitle) && (comp.variantTitle || p.variantTitle) !== "Default Title" && (
                  <Badge tone="attention" size="small">
                    {comp.variantTitle || p.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <Text variant="bodyXs" tone="subdued" as="span">
                Price: ${compPrice.toFixed(2)}
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span">
              ${p.salePrice.toFixed(2)} vs ${compPrice.toFixed(2)}
            </Text>
            <Text
              variant="bodyXs"
              tone={priceDiff <= 0 ? "success" : "critical"}
              as="span"
            >
              {priceDiff > 0 ? `+$${priceDiff.toFixed(2)} higher` : `${priceDiff < 0 ? `-$${Math.abs(priceDiff).toFixed(2)} cheaper` : "Equal price"}`}
            </Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell>${compDeductions.toFixed(2)}</IndexTable.Cell>
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text
              variant="bodyMd"
              fontWeight="bold"
              tone={compProfit > 0 ? "success" : "critical"}
              as="span"
            >
              ${compProfit.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              {compMargin.toFixed(1)}% margin
            </Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            tone={profitEdge >= 0 ? "success" : "critical"}
            as="span"
          >
            {profitEdge >= 0 ? `+$${profitEdge.toFixed(2)}` : `-$${Math.abs(profitEdge).toFixed(2)}`}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            tone={marginDiff >= 0 ? "success" : "critical"}
            as="span"
          >
            {marginDiff >= 0 ? `+${marginDiff.toFixed(1)}%` : `${marginDiff.toFixed(1)}%`}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={compStatus === "healthy" ? "success" : compStatus === "warning" ? "warning" : "critical"}>
            {compStatus.toUpperCase()}
          </Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <BlockStack gap="100">
              <InlineStack gap="150" wrap={false} blockAlign="center">
                <Button
                  size="slim"
                  icon={ViewIcon}
                  onClick={() => setViewCalcModalData({ type: "comparison", item: p })}
                >
                  View
                </Button>
                <Button
                  size="slim"
                  icon={EditIcon}
                  onClick={() => handleOpenEditCompetitor(p)}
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
                  onClick={() => handleOpenDeleteCompetitor(p)}
                >
                  Delete
                </Button>
                <Button
                  size="slim"
                  icon={StoreIcon}
                  variant="secondary"
                  onClick={() => handleSelectBenchmarkForComparison(p)}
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

  // Mobile-only card markup for Comparison Product Calculation Matrix (Tab 2)
  const comparisonBenchmarkMobileCardMarkup = comparisonProductsPagination.paginatedItems.map((p, index) => {
    const comp = p.competitor || {};
    const compPrice = Number(comp.salePrice || 0);
    const compProfit = Number(comp.netProfit || 0);
    const compMargin = Number(comp.netMarginPercent || 0);
    const compDeductions = Number(comp.totalDeductions || (comp.cogs || 0) + (comp.shippingCost || 0) + (comp.adSpendPerUnit || 0));
    const compStatus = comp.status || (compProfit > 0 ? (compMargin >= 15 ? "healthy" : "warning") : "losing");

    const priceDiff = p.salePrice - compPrice;
    const profitEdge = p.netProfit - compProfit;
    const marginDiff = p.netMarginPercent - compMargin;

    return (
      <Box
        key={`comp-bench-mobile-${p.productId}-${index}`}
        role="button"
        tabIndex={0}
        onClick={() => handleSelectBenchmarkForComparison(p)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleSelectBenchmarkForComparison(p);
          }
        }}
        style={{ cursor: "pointer" }}
      >
        <Box
          borderWidth="025"
          borderColor="border"
          borderRadius="300"
          padding="300"
          background="bg-surface"
        >
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
              <InlineStack gap="200" blockAlign="center" wrap={false}>
                <Thumbnail
                  size="small"
                  source={p.imageUrl || ProductIcon}
                  alt={p.title}
                />
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Your Product
                  </Text>
                  <InlineStack gap="100" blockAlign="center" wrap>
                    <Text variant="bodyMd" fontWeight="bold" as="span">
                      {p.title}
                    </Text>
                    {p.variantTitle && p.variantTitle !== "Default Title" && (
                      <Badge tone="attention" size="small">
                        {p.variantTitle}
                      </Badge>
                    )}
                  </InlineStack>
                  <Text variant="bodyXs" tone="subdued" as="span">
                    SKU: {p.sku || "N/A"} • ${p.salePrice.toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineStack>
              <Badge
                tone={
                  compStatus === "healthy"
                    ? "success"
                    : compStatus === "warning"
                      ? "warning"
                      : "critical"
                }
              >
                {compStatus.toUpperCase()}
              </Badge>
            </InlineStack>

            <Box
              borderWidth="025"
              borderColor="border-secondary"
              borderRadius="200"
              padding="250"
              background="bg-surface-secondary"
            >
              <InlineStack gap="200" blockAlign="center" wrap={false}>
                {comp.imageUrl ? (
                  <Thumbnail
                    size="small"
                    source={comp.imageUrl}
                    alt={comp.title || "Competitor"}
                  />
                ) : null}
                <BlockStack gap="050">
                  <InlineStack gap="100" blockAlign="center" wrap>
                    <Text variant="bodyXs" tone="subdued" as="span">
                      Competitor Target:
                    </Text>
                    <Badge tone="magic" size="small">
                      {comp.storeName || "Competitor"}
                    </Badge>
                  </InlineStack>
                  <InlineStack gap="100" blockAlign="center" wrap>
                    <Text variant="bodySm" fontWeight="semibold" as="span">
                      {comp.title || "Competitor Product"}
                    </Text>
                    {(comp.variantTitle || p.variantTitle) && (comp.variantTitle || p.variantTitle) !== "Default Title" && (
                      <Badge tone="attention" size="small">
                        {comp.variantTitle || p.variantTitle}
                      </Badge>
                    )}
                  </InlineStack>
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Price: ${compPrice.toFixed(2)}
                  </Text>
                </BlockStack>
              </InlineStack>
            </Box>

            <Box
              background="bg-surface-secondary"
              borderRadius="200"
              padding="250"
            >
              <InlineGrid columns={2} gap="200">
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Profit Edge
                  </Text>
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    tone={profitEdge >= 0 ? "success" : "critical"}
                    as="span"
                  >
                    {profitEdge >= 0 ? `+$${profitEdge.toFixed(2)}` : `-$${Math.abs(profitEdge).toFixed(2)}`}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Margin Diff
                  </Text>
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    tone={marginDiff >= 0 ? "success" : "critical"}
                    as="span"
                  >
                    {marginDiff >= 0 ? `+${marginDiff.toFixed(1)}%` : `${marginDiff.toFixed(1)}%`}
                  </Text>
                </BlockStack>
              </InlineGrid>
            </Box>

            <InlineGrid columns={2} gap="200">
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Price Comparison
                </Text>
                <Text variant="bodySm" fontWeight="semibold" as="span">
                  ${p.salePrice.toFixed(2)} vs ${compPrice.toFixed(2)}
                </Text>
                <Text
                  variant="bodyXs"
                  tone={priceDiff <= 0 ? "success" : "critical"}
                  as="span"
                >
                  {priceDiff > 0
                    ? `+$${priceDiff.toFixed(2)} higher`
                    : priceDiff < 0
                      ? `-$${Math.abs(priceDiff).toFixed(2)} cheaper`
                      : "Equal price"}
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Competitor Profit
                </Text>
                <Text
                  variant="bodySm"
                  fontWeight="bold"
                  tone={compProfit > 0 ? "success" : "critical"}
                  as="span"
                >
                  ${compProfit.toFixed(2)}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {compMargin.toFixed(1)}% margin
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Est. Deductions
                </Text>
                <Text variant="bodySm" fontWeight="medium" as="span">
                  ${compDeductions.toFixed(2)}
                </Text>
              </BlockStack>
            </InlineGrid>

            <Divider />

            <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                <InlineStack gap="150" blockAlign="center">
                  <Button
                    size="slim"
                    icon={ViewIcon}
                    onClick={() => setViewCalcModalData({ type: "comparison", item: p })}
                  >
                    View
                  </Button>
                  <Button
                    size="slim"
                    icon={EditIcon}
                    onClick={() => handleOpenEditCompetitor(p)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="slim"
                    icon={DeleteIcon}
                    tone="critical"
                    variant="tertiary"
                    onClick={() => handleOpenDeleteCompetitor(p)}
                  >
                    Delete
                  </Button>
                </InlineStack>
                <Button
                  size="slim"
                  icon={StoreIcon}
                  variant="secondary"
                  onClick={() => handleSelectBenchmarkForComparison(p)}
                >
                  Compare
                </Button>
              </InlineStack>
            </Box>
          </BlockStack>
        </Box>
      </Box>
    );
  });

  return (
    <Page
      title="MarginPilot AI - Profit Calculator"
      subtitle="Select any Shopify store product to calculate real, fully-loaded profit."
      primaryAction={{
        content: "Browse Shopify Catalog",
        icon: SearchIcon,
        onAction: handleOpenResourcePicker,
      }}
      secondaryActions={[syncAction, refreshAction]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading AI Profit Calculator..."
            description="Fetching store catalog, pricing matrix, and inventory data."
          />
        ) : (
          <>
            <BlockStack gap="500">
              {/* 1. TOP KPI SUMMARY CARDS */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      STORE AVG NET MARGIN
                    </Text>
                    <Text
                      variant="heading2xl"
                      as="p"
                      tone={summary.avgNetMargin > 15 ? "success" : "caution"}
                    >
                      {summary.avgNetMargin}%
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Across {summary.totalProducts} saved products
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      HEALTHY MARGIN SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="success">
                      {summary.healthyCount}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      &gt;15% clean net profit
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      AT RISK / LOW MARGIN
                    </Text>
                    <Text variant="heading2xl" as="p" tone="caution">
                      {summary.warningCount}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      &lt;15% margin threshold
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      LOSING MONEY (NEGATIVE)
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {summary.losingCount}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Costs exceed selling price
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* 1b. REAL-TIME STORE SALES & PROFIT (ACTUAL ORDERS) */}
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          Real-Time Store Sales &amp; Profit (Actual Orders)
                        </Text>
                        <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                          {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                        </Badge>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Actual units sold, real selling prices, discounts, refunds, and fully-loaded costs across your selected time period.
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
                        isLocked={planLimits.lockProfitCalcSummaryBoxes}
                        title="Real-Time Profit Summary Locked"
                        description="Summary profit metrics require Essential or Professional plan. Upgrade to unlock."
                      >
                        <BlockStack gap="400">
                          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <InlineStack align="space-between">
                                  <Text as="p" variant="bodySm" tone="subdued">Real Net Profit</Text>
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
                                <Text as="p" variant="bodySm" tone="subdued">
                                  Avg {fmtMoney(realTimeProfit.summary.avgProfitPerOrder)} / order
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <Text as="p" variant="bodySm" tone="subdued">Real Net Sales</Text>
                                <Text as="p" variant="headingLg">
                                  {fmtMoney(realTimeProfit.summary.netSales)}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued">
                                  Discounts: {fmtMoney(realTimeProfit.summary.totalDiscounts)} · Refunds: {fmtMoney(realTimeProfit.summary.refundedAmount)}
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <Text as="p" variant="bodySm" tone="subdued">Total All Costs</Text>
                                <Text as="p" variant="headingLg" tone="critical">
                                  {fmtMoney(realTimeProfit.summary.totalAllCosts)}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued">
                                  COGS {fmtMoney(realTimeProfit.summary.totalCogs)} · Ship {fmtMoney(realTimeProfit.summary.totalShippingCost)} · Fees {fmtMoney(realTimeProfit.summary.totalGatewayFee)} · Ads {fmtMoney(realTimeProfit.summary.totalAdSpendAllocated)} · Disc {fmtMoney(realTimeProfit.summary.totalSimDiscount)} · Ret {fmtMoney(realTimeProfit.summary.totalReturnCost)}
                                </Text>
                              </BlockStack>
                            </Box>

                            <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                              <BlockStack gap="100">
                                <Text as="p" variant="bodySm" tone="subdued">Products Sold</Text>
                                <Text as="p" variant="headingLg">
                                  {realTimeProfit.summary.unitsSold} units
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued">
                                  Across {realTimeProfit.summary.orderCount} orders (AOV {fmtMoney(realTimeProfit.summary.avgOrderValue)})
                                </Text>
                              </BlockStack>
                            </Box>
                          </InlineGrid>

                          {realTimeProfit.summary.missingCostOrders > 0 && (
                            <Banner tone="warning">
                              {realTimeProfit.summary.missingCostOrders} order(s) include products without a saved COGS profile. Select and save those products below for 100% accurate real-time profit.
                            </Banner>
                          )}
                        </BlockStack>
                      </PlanLockOverlay>

                      {realTimeProfit.productBreakdown?.length > 0 ? (
                        <BlockStack gap="200">
                          <Text as="h3" variant="headingSm">
                            Actual Product Sales &amp; Profit ({activeOrderPeriod})
                          </Text>
                          {!mdUp ? (
                            <BlockStack gap="300">
                              {realTimeProfitPagination.paginatedItems.map((item, idx) => (
                                <Box
                                  key={`rt-mobile-${item.productId}-${idx}`}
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
                                          {!item.hasCostProfile && <Badge tone="warning">Missing COGS &amp; Costs</Badge>}
                                        </InlineStack>
                                      </BlockStack>
                                      {item.hasCostProfile ? (
                                        <Badge tone={item.marginPercent >= 25 ? "success" : item.marginPercent >= 10 ? "info" : item.marginPercent >= 0 ? "warning" : "critical"}>
                                          {`${item.marginPercent}%`}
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
                                        <Text as="span" variant="bodyXs" tone="subdued">Avg Selling Price</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.avgSellingPrice)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Sales</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.netSales)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Total Cost</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          {item.hasCostProfile ? fmtMoney(item.totalCost) : "-"}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                        {item.hasCostProfile ? (
                                          <Text as="span" variant="bodySm" fontWeight="bold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                            {fmtMoney(item.netProfit)}
                                          </Text>
                                        ) : (
                                          <Text as="span" variant="bodySm" tone="subdued">-</Text>
                                        )}
                                      </BlockStack>
                                    </InlineGrid>
                                    <Button
                                      size="slim"
                                      icon={ViewIcon}
                                      fullWidth
                                      onClick={() => handleOpenRtProductModal(item)}
                                    >
                                      View
                                    </Button>
                                  </BlockStack>
                                </Box>
                              ))}
                            </BlockStack>
                          ) : (
                            <IndexTable
                              resourceName={{ singular: "sold product", plural: "sold products" }}
                              itemCount={realTimeProfitPagination.paginatedItems.length}
                              selectable={false}
                              headings={[
                                { title: "Product" },
                                { title: "Units Sold" },
                                { title: "Avg Selling Price" },
                                { title: "Net Sales" },
                                { title: "Total Cost" },
                                { title: "Net Profit" },
                                { title: "Margin" },
                                { title: "Details" },
                              ]}
                            >
                              {realTimeProfitPagination.paginatedItems.map((item, idx) => (
                                <IndexTable.Row id={`rt-${item.productId}-${idx}`} key={`rt-${item.productId}-${idx}`} position={idx}>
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
                                        {!item.hasCostProfile && <Badge tone="warning">Missing COGS & Costs</Badge>}
                                      </InlineStack>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.avgSellingPrice)}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? (
                                      fmtMoney(item.totalCost)
                                    ) : (
                                      <Text as="p" alignment="center" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? (
                                      <Text as="span" fontWeight="semibold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.netProfit)}
                                      </Text>
                                    ) : (
                                      <Text as="p" alignment="center" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {item.hasCostProfile ? (
                                      <Badge tone={item.marginPercent >= 25 ? "success" : item.marginPercent >= 10 ? "info" : item.marginPercent >= 0 ? "warning" : "critical"}>
                                        {`${item.marginPercent}%`}
                                      </Badge>
                                    ) : (
                                      <Text as="p" alignment="center" tone="subdued">-</Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Button
                                      size="slim"
                                      icon={ViewIcon}
                                      onClick={() => handleOpenRtProductModal(item)}
                                    >
                                      View
                                    </Button>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                          )}
                          <ListPagination
                            page={realTimeProfitPagination.page}
                            totalPages={realTimeProfitPagination.totalPages}
                            totalItems={realTimeProfitPagination.totalItems}
                            onPageChange={realTimeProfitPagination.setPage}
                          />
                        </BlockStack>
                      ) : (
                        <Banner tone="info">
                          No orders found in this time range. Click &quot;Sync Store Orders&quot; above to pull your store&apos;s real orders, or place a test order!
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

              <Modal
                open={Boolean(rtDetailProduct)}
                onClose={() => setRtDetailProduct(null)}
                title={rtDetailProduct ? `${rtDetailProduct.title} — Profit & Margin Breakdown` : "Product Profit Breakdown"}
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
                        Loading day-to-day, month-wise, and year-wise profit breakdown...
                      </Text>
                    </Box>
                  ) : productHistoryFetcher.data?.intent === "product_order_history" && !productHistoryFetcher.data?.ok ? (
                    <Banner tone="critical">
                      {productHistoryFetcher.data?.error || "Unable to load product profit history."}
                    </Banner>
                  ) : rtHistoryData ? (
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
                            <Text as="p" variant="headingMd">{fmtMoney(rtHistoryData.summary.netSales)}</Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Avg {fmtMoney(rtHistoryData.summary.avgSellingPrice)} / unit
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Total Cost</Text>
                            <Text as="p" variant="headingMd" tone={rtDetailProduct?.hasCostProfile ? "critical" : "subdued"}>
                              {rtDetailProduct?.hasCostProfile ? fmtMoney(rtHistoryData.summary.totalCost) : "-"}
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              {rtDetailProduct?.hasCostProfile
                                ? `COGS ${fmtMoney(rtHistoryData.summary.cogs)} · Ship ${fmtMoney(rtHistoryData.summary.shipping)} · Fees ${fmtMoney(rtHistoryData.summary.gatewayFee)}`
                                : "Missing COGS / Costs"}
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Net Profit</Text>
                            {rtDetailProduct?.hasCostProfile ? (
                              <>
                                <Text
                                  as="p"
                                  variant="headingMd"
                                  tone={rtHistoryData.summary.netProfit >= 0 ? "success" : "critical"}
                                >
                                  {fmtMoney(rtHistoryData.summary.netProfit)}
                                </Text>
                                <Badge tone={rtHistoryData.summary.marginPercent >= 25 ? "success" : rtHistoryData.summary.marginPercent >= 10 ? "info" : rtHistoryData.summary.marginPercent >= 0 ? "warning" : "critical"}>
                                  {`${rtHistoryData.summary.marginPercent}% margin`}
                                </Badge>
                              </>
                            ) : (
                              <>
                                <Text as="p" variant="headingMd" tone="subdued">-</Text>
                                <Badge tone="warning">Missing COGS & Costs</Badge>
                              </>
                            )}
                          </BlockStack>
                        </Box>
                      </InlineGrid>

                      <Text as="p" variant="bodySm" tone="subdued">
                        {rtDetailProduct?.hasCostProfile
                          ? `Cost Breakdown — COGS: ${fmtMoney(rtHistoryData.summary.cogs)} · Shipping: ${fmtMoney(rtHistoryData.summary.shipping)} · Gateway Fees: ${fmtMoney(rtHistoryData.summary.gatewayFee)} · Ads: ${fmtMoney(rtHistoryData.summary.ads)} · Discount: ${fmtMoney(rtHistoryData.summary.simDiscount)} · Returns: ${fmtMoney(rtHistoryData.summary.returnLoss)}`
                          : "No COGS or unit cost profile saved for this product yet. Save it in the Interactive Unit Profit Simulator below to calculate Total Cost, Net Profit, and Margin."}
                      </Text>

                      <Divider />

                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <Text as="h3" variant="headingSm">
                          Profit &amp; Margin Timeline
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

                      {(() => {
                        const rows =
                          rtHistoryGranularity === "monthly"
                            ? rtHistoryData.monthly
                            : rtHistoryGranularity === "yearly"
                              ? rtHistoryData.yearly
                              : rtHistoryData.daily;

                        if (!rows || rows.length === 0) {
                          return (
                            <Banner tone="info">
                              No synced order history found for this product.
                            </Banner>
                          );
                        }

                        const periodHeading =
                          rtHistoryGranularity === "monthly"
                            ? "Month"
                            : rtHistoryGranularity === "yearly"
                              ? "Year"
                              : "Date";

                        return !mdUp ? (
                          <BlockStack gap="250">
                            {rows.map((row, idx) => (
                              <Box
                                key={`rth-mobile-${row.key}-${idx}`}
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
                                    {rtDetailProduct?.hasCostProfile ? (
                                      <Badge tone={row.marginPercent >= 25 ? "success" : row.marginPercent >= 10 ? "info" : row.marginPercent >= 0 ? "warning" : "critical"}>
                                        {`${row.marginPercent}%`}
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
                                      <Text as="span" variant="bodyXs" tone="subdued">Total Cost</Text>
                                      <Text as="span" variant="bodySm" fontWeight="semibold">
                                        {rtDetailProduct?.hasCostProfile ? fmtMoney(row.totalCost) : "-"}
                                      </Text>
                                    </BlockStack>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                      {rtDetailProduct?.hasCostProfile ? (
                                        <Text as="span" variant="bodySm" fontWeight="bold" tone={row.netProfit >= 0 ? "success" : "critical"}>
                                          {fmtMoney(row.netProfit)}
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
                              { title: "Total Cost" },
                              { title: "Net Profit" },
                              { title: "Margin" },
                            ]}
                          >
                            {rows.map((row, idx) => (
                              <IndexTable.Row id={`rth-${row.key}-${idx}`} key={`rth-${row.key}-${idx}`} position={idx}>
                                <IndexTable.Cell>
                                  <Text as="span" fontWeight="semibold">{row.label}</Text>
                                </IndexTable.Cell>
                                <IndexTable.Cell>{row.orders}</IndexTable.Cell>
                                <IndexTable.Cell>{row.unitsSold}</IndexTable.Cell>
                                <IndexTable.Cell>{fmtMoney(row.netSales)}</IndexTable.Cell>
                                <IndexTable.Cell>
                                  {rtDetailProduct?.hasCostProfile ? (
                                    fmtMoney(row.totalCost)
                                  ) : (
                                    <Text as="p" alignment="center" tone="subdued">-</Text>
                                  )}
                                </IndexTable.Cell>
                                <IndexTable.Cell>
                                  {rtDetailProduct?.hasCostProfile ? (
                                    <Text as="span" fontWeight="semibold" tone={row.netProfit >= 0 ? "success" : "critical"}>
                                      {fmtMoney(row.netProfit)}
                                    </Text>
                                  ) : (
                                    <Text as="p" alignment="center" tone="subdued">-</Text>
                                  )}
                                </IndexTable.Cell>
                                <IndexTable.Cell>
                                  {rtDetailProduct?.hasCostProfile ? (
                                    <Badge tone={row.marginPercent >= 25 ? "success" : row.marginPercent >= 10 ? "info" : row.marginPercent >= 0 ? "warning" : "critical"}>
                                      {`${row.marginPercent}%`}
                                    </Badge>
                                  ) : (
                                    <Text as="p" alignment="center" tone="subdued">-</Text>
                                  )}
                                </IndexTable.Cell>
                              </IndexTable.Row>
                            ))}
                          </IndexTable>
                        );
                      })()}
                    </BlockStack>
                  ) : null}
                </Modal.Section>
              </Modal>

              {/* 2. THREE-SECTION CALCULATION SUITE: MERCHANT OWN STORE vs COMPETITOR STORE vs COMPARISON */}
              <Card padding="0">
                <Tabs
                  tabs={[
                    {
                      id: "merchant-store-calc",
                      content: "Merchant Own Store Calculation",
                      accessibilityLabel: "Merchant Own Store Calculation",
                      panelID: "merchant-store-calc-panel",
                    },
                    {
                      id: "competitor-store-calc",
                      content: "Competitor Store Calculation",
                      accessibilityLabel: "Competitor Store Calculation",
                      panelID: "competitor-store-calc-panel",
                      badge: savedCompetitorProducts.length ? String(savedCompetitorProducts.length) : undefined,
                    },
                    {
                      id: "comparison-product-calc",
                      content: "Comparison Product Calculation",
                      accessibilityLabel: "Comparison Product Calculation",
                      panelID: "comparison-product-calc-panel",
                    },
                  ]}
                  selected={selectedCalculationTab}
                  onSelect={setSelectedCalculationTab}
                  fitted
                />

                <Box padding="500" id="merchant-profit-simulator">
                  {selectedCalculationTab === 0 && (
                    /* SECTION 1: MERCHANT OWN STORE CALCULATION (INTERACTIVE SIMULATOR) */
                    <BlockStack gap="400">
                      {/* Simulator Header: Clean Outline Icon Buttons */}
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <BlockStack gap="100">
                          <Text variant="headingMd" as="h2">
                            Interactive Unit Profit Simulator
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Choose any collection & product from the pop-up to calculate its real margins.
                          </Text>
                        </BlockStack>

                        <InlineStack gap="300" wrap blockAlign="center">
                          <Button variant="primary" icon={FolderIcon} onClick={handleOpenCollectionModal}>
                            Choose Collection & Product
                          </Button>

                          <Button variant="secondary" icon={SearchIcon} onClick={handleOpenResourcePicker}>
                            Select from Store
                          </Button>
                        </InlineStack>
                      </InlineStack>

                      {/* Waterfall Drain Bar using Official Polaris Color Tokens */}
                      <BlockStack gap="200">
                        <InlineStack align="space-between">
                          <Text variant="bodySm" fontWeight="semibold" as="span">
                            Revenue Drain Waterfall
                          </Text>
                          <Text variant="bodySm" fontWeight="semibold" as="span">
                            Selling Price: ${calc.price.toFixed(2)}
                          </Text>
                        </InlineStack>

                        <Box
                          borderWidth="025"
                          borderColor="border-secondary"
                          borderRadius="200"
                          overflowX="hidden"
                          overflowY="hidden"
                          background="bg-surface-secondary"
                        >
                          {(() => {
                            const segments = [
                              { label: `COGS: $${calc.cogs} (${calc.pct(calc.cogs)}%)`, w: Math.min(100, Number(calc.pct(calc.cogs)) || 0), fill: "var(--p-color-bg-fill-emphasis, #005bd3)" },
                              { label: `Shipping: $${calc.shipping} (${calc.pct(calc.shipping)}%)`, w: Math.min(100, Number(calc.pct(calc.shipping)) || 0), fill: "var(--p-color-bg-fill-magic, #8051ff)" },
                              { label: `Fees: $${calc.gatewayFee} (${calc.pct(calc.gatewayFee)}%)`, w: Math.min(100, Number(calc.pct(calc.gatewayFee)) || 0), fill: "var(--p-color-border-hover, #8c9196)" },
                              { label: `Ads: $${calc.ads} (${calc.pct(calc.ads)}%)`, w: Math.min(100, Number(calc.pct(calc.ads)) || 0), fill: "var(--p-color-bg-fill-warning, #ffb800)" },
                              { label: `Discounts: $${calc.discount} (${calc.pct(calc.discount)}%)`, w: Math.min(100, Number(calc.pct(calc.discount)) || 0), fill: "var(--p-color-bg-fill-caution, #ffe600)" },
                              { label: `Returns: $${calc.returnLoss} (${calc.pct(calc.returnLoss)}%)`, w: Math.min(100, Number(calc.pct(calc.returnLoss)) || 0), fill: "var(--p-color-bg-fill-critical, #c70a24)" },
                              {
                                label: `Net Profit: $${calc.netProfit} (${calc.netMarginPercent}%)`,
                                w: Math.max(0, Math.min(100, Number(calc.netMarginPercent) || 0)),
                                fill: calc.netProfit > 0 ? "var(--p-color-bg-fill-success, #047b5d)" : "var(--p-color-bg-fill-critical, #c70a24)",
                              },
                            ];
                            let offset = 0;
                            return (
                              <svg
                                viewBox="0 0 100 10"
                                width="100%"
                                height="28"
                                preserveAspectRatio="none"
                                role="img"
                                aria-label="Revenue Drain Waterfall"
                              >
                                {segments.map((seg) => {
                                  const x = offset;
                                  offset += seg.w;
                                  if (seg.w <= 0) return null;
                                  return (
                                    <rect key={seg.label} x={x} y={0} width={seg.w} height={10} fill={seg.fill}>
                                      <title>{seg.label}</title>
                                    </rect>
                                  );
                                })}
                              </svg>
                            );
                          })()}
                        </Box>

                        {/* Legend Badges with Polaris Tones */}
                        <InlineStack gap="200" wrap>
                          <Badge tone="info">COGS {calc.pct(calc.cogs)}%</Badge>
                          <Badge tone="magic">Shipping {calc.pct(calc.shipping)}%</Badge>
                          <Badge tone="read-only">Gateway Fee {calc.pct(calc.gatewayFee)}%</Badge>
                          <Badge tone="warning">Ad CAC {calc.pct(calc.ads)}%</Badge>
                          <Badge tone="attention">Discounts {calc.pct(calc.discount)}%</Badge>
                          <Badge tone="critical">Returns {calc.pct(calc.returnLoss)}%</Badge>
                          <Badge tone={calc.netProfit > 0 ? "success" : "critical"}>
                            Net Margin {calc.netMarginPercent}%
                          </Badge>
                        </InlineStack>
                      </BlockStack>

                      <Divider />

                      {/* Inputs & Outcome Grid */}
                      <InlineGrid columns={{ xs: 1, md: "2fr 1fr" }} gap="400">
                        {/* Left: Interactive Input Fields with Selected Product Details & Image */}
                        <BlockStack gap="300">
                          {/* Selected Active Product Details & Image */}
                          <Box
                            background="bg-surface-secondary"
                            padding="300"
                            borderRadius="200"
                            borderColor="border-secondary"
                            borderWidth="025"
                          >
                            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                              {selectedProduct?.productId ? (
                                <InlineStack gap="300" blockAlign="center">
                                  <Thumbnail
                                    size="medium"
                                    source={selectedProduct.imageUrl || ProductIcon}
                                    alt={selectedProduct.title}
                                  />
                                  <BlockStack gap="050">
                                    <InlineStack gap="200" blockAlign="center" wrap>
                                      <Text variant="bodyMd" fontWeight="bold" as="span">
                                        {selectedProduct.title}
                                      </Text>
                                      {selectedProduct.variantTitle && (
                                        <Badge tone="attention">Variant: {selectedProduct.variantTitle}</Badge>
                                      )}
                                      <Badge tone="info">SKU: {selectedProduct.sku || "N/A"}</Badge>
                                      {chosenCollection && chosenCollection.id !== "all" && (
                                        <Badge tone="subdued">{chosenCollection.title}</Badge>
                                      )}
                                    </InlineStack>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Store Base Price: <strong>${Number(selectedProduct.salePrice || 0).toFixed(2)}</strong> | Saved Final Profit:{" "}
                                      <Text
                                        as="span"
                                        fontWeight="bold"
                                        tone={selectedProduct.netProfit > 0 ? "success" : "critical"}
                                      >
                                        ${Number(selectedProduct.netProfit || 0).toFixed(2)} ({selectedProduct.netMarginPercent}%)
                                      </Text>
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              ) : (
                                <BlockStack gap="050">
                                  <Text variant="bodyMd" fontWeight="bold" as="span">
                                    No product selected
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Choose a collection &amp; product or select a product from your store to calculate its unit profit.
                                  </Text>
                                </BlockStack>
                              )}

                              <InlineStack gap="200">
                                <Button variant="secondary" size="slim" icon={FolderIcon} onClick={handleOpenCollectionModal}>
                                  {selectedProduct?.productId ? "Change Product" : "Choose Product"}
                                </Button>
                                <Button variant="tertiary" size="slim" icon={SearchIcon} onClick={handleOpenResourcePicker}>
                                  Select from Store
                                </Button>
                              </InlineStack>
                            </InlineStack>
                          </Box>

                          {/* Cost & Pricing Textboxes */}
                          <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                            <DollarField
                              label="Selling Price ($)"
                              value={inputs.salePrice}
                              onChange={(val) => handleSimulatorInputChange("salePrice", val)}
                              error={costInputErrors.salePrice}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Supplier COGS ($)"
                              value={inputs.cogs}
                              onChange={(val) => handleSimulatorInputChange("cogs", val)}
                              error={costInputErrors.cogs}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Shipping & Packaging ($)"
                              value={inputs.shippingCost}
                              onChange={(val) => handleSimulatorInputChange("shippingCost", val)}
                              error={costInputErrors.shippingCost}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Ad Spend / CAC ($)"
                              value={inputs.adSpendPerUnit}
                              onChange={(val) => handleSimulatorInputChange("adSpendPerUnit", val)}
                              error={costInputErrors.adSpendPerUnit}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Avg Discount Applied ($)"
                              value={inputs.discountPerUnit}
                              onChange={(val) => handleSimulatorInputChange("discountPerUnit", val)}
                              error={costInputErrors.discountPerUnit}
                              autoComplete="off"
                            />
                            <PercentageRateField
                              label="Return Rate (%)"
                              step={0.1}
                              value={inputs.returnRate}
                              onChange={(val) => handleSimulatorInputChange("returnRate", val)}
                              error={costInputErrors.returnRate}
                              helpText="e.g. 5 for 5%"
                            />
                            <DollarField
                              label="Return Cost ($)"
                              value={inputs.returnCostPerUnit}
                              onChange={(val) => handleSimulatorInputChange("returnCostPerUnit", val)}
                              error={costInputErrors.returnCostPerUnit}
                              autoComplete="off"
                              prefix="$"
                              helpText="Cost to process each return"
                            />
                            <PercentageRateField
                              label="Payment Gateway Rate (%)"
                              step={0.1}
                              value={inputs.paymentGatewayRate}
                              onChange={(val) => handleSimulatorInputChange("paymentGatewayRate", val)}
                              error={costInputErrors.paymentGatewayRate}
                              helpText="e.g. 2.9 for 2.9%"
                            />
                            <DollarField
                              label="Payment Gateway Fixed ($)"
                              step="0.01"
                              value={inputs.paymentGatewayFixed}
                              onChange={(val) => handleSimulatorInputChange("paymentGatewayFixed", val)}
                              error={costInputErrors.paymentGatewayFixed}
                              autoComplete="off"
                              prefix="$"
                              helpText="e.g. $0.30 standard gateway fee"
                            />
                          </InlineGrid>
                        </BlockStack>

                        {/* Right Column: Calculated Net Profit Outcome Card */}
                        <BlockStack gap="400">
                          <Box
                            background={
                              calc.status === "healthy"
                                ? "bg-surface-success"
                                : calc.status === "warning"
                                  ? "bg-surface-caution"
                                  : "bg-surface-critical"
                            }
                            padding="400"
                            borderRadius="300"
                            borderWidth="025"
                            borderColor={
                              calc.status === "healthy"
                                ? "border-success"
                                : calc.status === "warning"
                                  ? "border-caution"
                                  : "border-critical"
                            }
                          >
                            <BlockStack gap="300">
                              <InlineStack align="space-between">
                                <Text variant="headingSm" as="h4">
                                  Actual Profit Outcome
                                </Text>
                                <Badge tone={calc.status === "healthy" ? "success" : calc.status === "warning" ? "warning" : "critical"}>
                                  {calc.status.toUpperCase()}
                                </Badge>
                              </InlineStack>

                              <InlineStack align="start" blockAlign="baseline" gap="200">
                                <Text variant="heading2xl" as="span" fontWeight="bold">
                                  {fmtMoney(calc.netProfit)}
                                </Text>
                                <Text
                                  variant="headingMd"
                                  as="span"
                                  tone={calc.netProfit > 0 ? "success" : "critical"}
                                >
                                  ({calc.netMarginPercent}%)
                                </Text>
                              </InlineStack>

                              <Text variant="bodySm" tone="subdued" as="p">
                                Total Cost Deductions: <strong>${calc.totalDeductions.toFixed(2)}</strong>
                              </Text>

                              {activeSavedMerchantRecord && (
                                <Text variant="bodyXs" tone="subdued" as="p">
                                  Saved Final Profit (after Hidden Cost Detector):{" "}
                                  <Text
                                    as="span"
                                    fontWeight="bold"
                                    tone={Number(activeSavedMerchantRecord.netProfit || 0) > 0 ? "success" : "critical"}
                                  >
                                    ${Number(activeSavedMerchantRecord.netProfit || 0).toFixed(2)} (
                                    {activeSavedMerchantRecord.netMarginPercent}%)
                                  </Text>
                                </Text>
                              )}

                              {/* Diagnostic warnings */}
                              <BlockStack gap="100">
                                <Text variant="bodyXs" fontWeight="bold" as="p">
                                  AI Profit Diagnostic:
                                </Text>
                                {calc.insights.map((ins, i) => (
                                  <Text
                                    key={i}
                                    variant="bodyXs"
                                    tone={
                                      ins.startsWith("Critical")
                                        ? "critical"
                                        : ins.startsWith("Low margin")
                                          ? "caution"
                                          : "subdued"
                                    }
                                    as="p"
                                  >
                                    {ins}
                                  </Text>
                                ))}
                              </BlockStack>

                              <Button variant="primary" icon={SaveIcon} onClick={handleSaveCost} fullWidth>
                                Save Profile
                              </Button>

                              <Divider />

                              {/* Merchant Save Timing & Over Button */}
                              <BlockStack gap="200">
                                {(() => {
                                  const rec = savedProducts.find((p) => getItemKey(p) === getItemKey(selectedProduct));
                                  const sessions = Array.isArray(rec?.merchantTimingSessions) ? rec.merchantTimingSessions : [];
                                  const latestSession = sessions[sessions.length - 1];
                                  const startStr = rec?.merchantLastSavedAt || rec?.updatedAt || "";
                                  return (
                                    <BlockStack gap="100">
                                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                        <Text variant="bodyXs" fontWeight="semibold" as="span">
                                          Saved Timing &amp; Over
                                        </Text>
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Start: {formatSavedDateTime(startStr)}
                                        </Text>
                                      </InlineStack>
                                      {latestSession?.endTime && (
                                        <Text variant="bodyXs" tone="subdued" as="span">
                                          Last End: {formatSavedDateTime(latestSession.endTime)} ({formatDuration(latestSession.durationMs)})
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
                                      onChange={setMerchantTimingRange}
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
                        </BlockStack>
                      </InlineGrid>
                    </BlockStack>
                  )}

                  {selectedCalculationTab === 1 && (
                    /* SECTION 2: COMPETITOR STORE CALCULATION */
                    <Box id="competitor-profit-simulator">
                      <BlockStack gap="400">
                        {/* Header */}
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <BlockStack gap="100">
                            <Text variant="headingMd" as="h2">
                              Competitor Store Profit Calculation
                            </Text>
                            <Text variant="bodySm" tone="subdued" as="p">
                              Calculate and save unit economics, cost deductions, and estimated net margins for competitor products.
                            </Text>
                          </BlockStack>
                          <Badge tone="magic">Competitor Intelligence</Badge>
                        </InlineStack>

                        {/* Competitor Sourcing Options (Outside Product Details & Image, laid out horizontally) */}
                        <Card>
                          <BlockStack gap="200">
                            <Text variant="bodySm" fontWeight="semibold" as="span">
                              Select Competitor Sourcing Option:
                            </Text>
                            <InlineStack gap="400" wrap>
                              <RadioButton
                                label="Own store product selection"
                                checked={competitorSelectionMode === "own_store"}
                                id="comp-mode-own-store"
                                name="competitorSelectionMode"
                                onChange={() => {
                                  setCompetitorSelectionMode("own_store");
                                  if (!selectedCompetitorOwnStoreProductId && allCatalogProducts.length > 0) {
                                    const defaultProd = allCatalogProducts.find((p) => p.productId !== selectedProduct.productId) || allCatalogProducts[0];
                                    if (defaultProd) {
                                      setSelectedCompetitorOwnStoreProductId(defaultProd.productId);
                                      setCompetitorInputs((prev) => ({
                                        ...prev,
                                        storeName: prev.storeName || "Own Store Benchmark",
                                        title: defaultProd.title,
                                        imageUrl: defaultProd.imageUrl || "",
                                        salePrice: String(defaultProd.salePrice || 0),
                                        cogs: String(defaultProd.cogs || 0),
                                        shippingCost: String(defaultProd.shippingCost || 0),
                                        paymentGatewayRate: String(defaultProd.paymentGatewayRate || 0),
                                        paymentGatewayFixed: String(defaultProd.paymentGatewayFixed || 0),
                                        adSpendPerUnit: String(defaultProd.adSpendPerUnit || 0),
                                        discountPerUnit: String(defaultProd.discountPerUnit || 0),
                                        returnRate: String(defaultProd.returnRate || 0),
                                        returnCostPerUnit: String(defaultProd.returnCostPerUnit || 0),
                                      }));
                                    }
                                  }
                                }}
                              />
                              <RadioButton
                                label="Manual product details selection"
                                checked={competitorSelectionMode === "manual"}
                                id="comp-mode-manual"
                                name="competitorSelectionMode"
                                onChange={() => setCompetitorSelectionMode("manual")}
                              />
                            </InlineStack>
                          </BlockStack>
                        </Card>

                        {/* Multi-Competitor Selector for the Active Product */}
                        <Card>
                          <BlockStack gap="300">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <BlockStack gap="050">
                                <Text variant="headingSm" as="h3">
                                  {activeCompetitorTargetProduct?.productId
                                    ? `Competitors Selling "${activeCompetitorTargetProduct.title}" (${activeSavedCompetitors.length} saved)`
                                    : "Competitors (No product selected)"}
                                </Text>
                                <Text variant="bodyXs" tone="subdued" as="p">
                                  Add multiple competitor stores for the same product, each with its own selling price and cost structure.
                                </Text>
                              </BlockStack>
                              <Button
                                icon={PlusIcon}
                                variant={editingCompetitorId === "__new__" || activeSavedCompetitors.length === 0 ? "primary" : "secondary"}
                                onClick={handleStartNewCompetitor}
                                size="slim"
                              >
                                Add New Competitor
                              </Button>
                            </InlineStack>

                            {activeSavedCompetitors.length > 0 ? (
                              <InlineStack gap="200" wrap>
                                {activeSavedCompetitors.map((comp, idx) => {
                                  const isActiveComp =
                                    editingCompetitorId !== "__new__" &&
                                    activeSavedCompetitor?.competitorId === comp.competitorId;
                                  const compProfit = Number(comp.netProfit || 0);
                                  const compMargin = Number(comp.netMarginPercent || 0);
                                  return (
                                    <Box
                                      key={comp.competitorId || `comp-${idx}`}
                                      padding="300"
                                      borderRadius="200"
                                      borderWidth={isActiveComp ? "050" : "025"}
                                      borderColor={isActiveComp ? "border-success" : "border"}
                                      background={isActiveComp ? "bg-surface-success" : "bg-surface"}
                                      minWidth="240px"
                                    >
                                      <BlockStack gap="150">
                                        <InlineStack align="space-between" blockAlign="center" gap="300">
                                          <Button
                                            variant="plain"
                                            textAlign="left"
                                            onClick={() => loadCompetitorIntoForm(comp, activeCompetitorTargetProduct?.imageUrl || "")}
                                          >
                                            <Text variant="bodySm" fontWeight="bold" as="span">
                                              {comp.storeName || `Competitor ${idx + 1}`}
                                            </Text>
                                          </Button>
                                          {isActiveComp ? (
                                            <Badge tone="success" size="small">
                                              Editing
                                            </Badge>
                                          ) : (
                                            <Button
                                              size="micro"
                                              variant="secondary"
                                              onClick={() => loadCompetitorIntoForm(comp, activeCompetitorTargetProduct?.imageUrl || "")}
                                            >
                                              Edit
                                            </Button>
                                          )}
                                        </InlineStack>
                                        <InlineStack gap="150" blockAlign="center" wrap={false}>
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            Price:{" "}
                                            <Text as="span" fontWeight="semibold">
                                              ${Number(comp.salePrice || 0).toFixed(2)}
                                            </Text>
                                          </Text>
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            •
                                          </Text>
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            Profit:{" "}
                                            <Text
                                              as="span"
                                              fontWeight="semibold"
                                              tone={compProfit > 0 ? "success" : "critical"}
                                            >
                                              ${compProfit.toFixed(2)} ({compMargin.toFixed(1)}%)
                                            </Text>
                                          </Text>
                                        </InlineStack>
                                      </BlockStack>
                                    </Box>
                                  );
                                })}
                              </InlineStack>
                            ) : (
                              <Text variant="bodyXs" tone="subdued" as="p">
                                No competitors saved for this product yet. Fill in the competitor details below and click &ldquo;Save New Competitor Profile&rdquo;.
                              </Text>
                            )}
                          </BlockStack>
                        </Card>

                        {/* Grid: Left = Competitor Product Details & Costs Form / Right = Competitor Unit Profit Outcome */}
                        <InlineGrid columns={{ xs: 1, md: "1fr 1fr" }} gap="400">
                          {/* Left Column: Competitor Product Details & Inputs */}
                          <Card>
                            <BlockStack gap="300">
                              <Text variant="headingSm" as="h3">
                                Competitor Product Details & Image
                              </Text>

                              {/* OPTION 1: OWN STORE PRODUCT SELECTION */}
                              {competitorSelectionMode === "own_store" && (
                                <BlockStack gap="300">
                                  <Text variant="bodySm" fontWeight="medium" as="span" tone="subdued">
                                    Choose product on merchant own store to benchmark against:
                                  </Text>

                                  <InlineStack gap="300" blockAlign="center" wrap>
                                    <Button
                                      icon={FolderIcon}
                                      onClick={handleOpenCollectionModalForCompetitor}
                                      variant="primary"
                                    >
                                      Choose Product on Merchant Own Store
                                    </Button>

                                    <Box minWidth="220px">
                                      <Select
                                        label="Or Quick Select From Catalog"
                                        labelHidden
                                        options={[
                                          { label: "-- Quick Select Own Store Product --", value: "" },
                                          ...allCatalogProducts.map((p) => ({
                                            label: `${p.title} (${p.sku || "No SKU"} - $${Number(p.salePrice || 0).toFixed(2)})`,
                                            value: p.productId,
                                          })),
                                        ]}
                                        value={selectedCompetitorOwnStoreProductId}
                                        onChange={(val) => {
                                          setSelectedCompetitorOwnStoreProductId(val);
                                          const prod = allCatalogProducts.find((p) => p.productId === val);
                                          if (prod) {
                                            setCompetitorInputs((prev) => ({
                                              ...prev,
                                              storeName: prev.storeName || "Own Store Benchmark",
                                              title: prod.title,
                                              imageUrl: prod.imageUrl || "",
                                              salePrice: String(prod.salePrice || 0),
                                              cogs: String(prod.cogs || 0),
                                              shippingCost: String(prod.shippingCost || 0),
                                              paymentGatewayRate: String(prod.paymentGatewayRate || 0),
                                              paymentGatewayFixed: String(prod.paymentGatewayFixed || 0),
                                              adSpendPerUnit: String(prod.adSpendPerUnit || 0),
                                              discountPerUnit: String(prod.discountPerUnit || 0),
                                              returnRate: String(prod.returnRate || 0),
                                              returnCostPerUnit: String(prod.returnCostPerUnit || 0),
                                            }));
                                          }
                                        }}
                                      />
                                    </Box>
                                  </InlineStack>

                                  {/* Chosen Own Store Product Card */}
                                  {selectedCompetitorOwnStoreProduct ? (
                                    <Box
                                      padding="300"
                                      background="bg-surface"
                                      borderWidth="025"
                                      borderColor="border"
                                      borderRadius="200"
                                    >
                                      <InlineStack align="space-between" blockAlign="center" wrap>
                                        <InlineStack gap="300" blockAlign="center">
                                          <Thumbnail
                                            size="medium"
                                            source={selectedCompetitorOwnStoreProduct.imageUrl || ProductIcon}
                                            alt={selectedCompetitorOwnStoreProduct.title}
                                          />
                                          <BlockStack gap="050">
                                            <Text variant="bodyMd" fontWeight="bold" as="span">
                                              {selectedCompetitorOwnStoreProduct.title}
                                            </Text>
                                            <Text variant="bodyXs" tone="subdued" as="p">
                                              SKU: {selectedCompetitorOwnStoreProduct.sku || "N/A"} | Store Base Price:{" "}
                                              <strong>
                                                $
                                                {Number(
                                                  (activeSavedCompetitor
                                                    ? activeSavedCompetitor.salePrice
                                                    : selectedCompetitorOwnStoreProduct.salePrice) || 0
                                                ).toFixed(2)}
                                              </strong>{" "}
                                              | Saved Final Profit:{" "}
                                              {activeSavedCompetitor ? (
                                                <Text
                                                  as="span"
                                                  fontWeight="bold"
                                                  tone={Number(activeSavedCompetitor.netProfit || 0) > 0 ? "success" : "critical"}
                                                >
                                                  ${Number(activeSavedCompetitor.netProfit || 0).toFixed(2)} (
                                                  {activeSavedCompetitor.netMarginPercent}%)
                                                </Text>
                                              ) : (
                                                <Text as="span" fontWeight="semibold" tone="subdued">
                                                  Not saved yet
                                                </Text>
                                              )}
                                            </Text>
                                            <Badge tone="success">Selected from Merchant Own Store</Badge>
                                          </BlockStack>
                                        </InlineStack>

                                        <Button
                                          size="slim"
                                          icon={RefreshIcon}
                                          onClick={handleOpenCollectionModalForCompetitor}
                                        >
                                          Change Product
                                        </Button>
                                      </InlineStack>
                                    </Box>
                                  ) : (
                                    <Box
                                      padding="300"
                                      background="bg-surface-secondary"
                                      borderWidth="025"
                                      borderColor="border"
                                      borderRadius="200"
                                    >
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        No product selected. Choose a product from your store above to benchmark against.
                                      </Text>
                                    </Box>
                                  )}

                                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                    <TextField
                                      label="Competitor Store / Platform"
                                      value={competitorInputs.storeName}
                                      onChange={(val) => setCompetitorInputs({ ...competitorInputs, storeName: val })}
                                      placeholder="e.g. Amazon, Rival Store (or Own Store Benchmark)"
                                      autoComplete="off"
                                    />
                                    <TextField
                                      label="Competitor Product Title"
                                      value={competitorInputs.title}
                                      onChange={(val) => setCompetitorInputs({ ...competitorInputs, title: val })}
                                      placeholder="Product title"
                                      autoComplete="off"
                                    />
                                  </InlineGrid>
                                </BlockStack>
                              )}

                              {/* OPTION 2: MANUAL PRODUCT DETAILS SELECTION */}
                              {competitorSelectionMode === "manual" && (
                                <BlockStack gap="300">
                                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                    <TextField
                                      label="Competitor Store / Platform"
                                      value={competitorInputs.storeName}
                                      onChange={(val) => setCompetitorInputs({ ...competitorInputs, storeName: val })}
                                      placeholder="e.g. Amazon, Zara, Competitor Brand"
                                      autoComplete="off"
                                    />
                                    <TextField
                                      label="Competitor Product Title"
                                      value={competitorInputs.title}
                                      onChange={(val) => setCompetitorInputs({ ...competitorInputs, title: val })}
                                      placeholder="e.g. Competitor Floral Summer Dress"
                                      autoComplete="off"
                                    />
                                  </InlineGrid>

                                  {/* Image URL & File Upload */}
                                  <BlockStack gap="200">
                                    <Text variant="bodySm" fontWeight="medium" as="span">
                                      Competitor Product Image
                                    </Text>
                                    <InlineStack gap="300" blockAlign="center" wrap>
                                      <Box borderWidth="025" borderColor="border-secondary" borderRadius="200" overflowX="hidden" overflowY="hidden">
                                        <Thumbnail
                                          size="large"
                                          source={competitorInputs.imageUrl || ProductIcon}
                                          alt="Competitor Preview"
                                        />
                                      </Box>
                                      <BlockStack gap="200">
                                        <Box visuallyHidden>
                                          <input
                                            type="file"
                                            ref={fileInputRef}
                                            accept="image/*"
                                            onChange={handleImageFileUpload}
                                          />
                                        </Box>
                                        <Button icon={UploadIcon} onClick={() => fileInputRef.current?.click()} size="slim">
                                          Upload Image File
                                        </Button>
                                        {competitorInputs.imageUrl && (
                                          <Button
                                            variant="plain"
                                            tone="critical"
                                            size="slim"
                                            onClick={() => setCompetitorInputs({ ...competitorInputs, imageUrl: "" })}
                                          >
                                            Remove Image
                                          </Button>
                                        )}
                                      </BlockStack>
                                    </InlineStack>
                                    <TextField
                                      label="Or Paste Image URL"
                                      value={competitorInputs.imageUrl.startsWith("data:") ? "(Uploaded Image File)" : competitorInputs.imageUrl}
                                      disabled={competitorInputs.imageUrl.startsWith("data:")}
                                      onChange={(val) => setCompetitorInputs({ ...competitorInputs, imageUrl: val })}
                                      placeholder="https://example.com/competitor-image.jpg"
                                      autoComplete="off"
                                    />
                                  </BlockStack>
                                </BlockStack>
                              )}

                              <Divider />

                              <Text variant="headingXs" as="h5">
                                Competitor Cost & Pricing Estimates
                              </Text>

                              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                <DollarField
                                  label="Competitor Selling Price ($)"
                                  value={competitorInputs.salePrice}
                                  onChange={(val) => handleCompetitorInputChange("salePrice", val)}
                                  error={competitorCostErrors.salePrice}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Supplier COGS ($)"
                                  value={competitorInputs.cogs}
                                  onChange={(val) => handleCompetitorInputChange("cogs", val)}
                                  error={competitorCostErrors.cogs}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Shipping & Handling ($)"
                                  value={competitorInputs.shippingCost}
                                  onChange={(val) => handleCompetitorInputChange("shippingCost", val)}
                                  error={competitorCostErrors.shippingCost}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Ad CAC / Unit ($)"
                                  value={competitorInputs.adSpendPerUnit}
                                  onChange={(val) => handleCompetitorInputChange("adSpendPerUnit", val)}
                                  error={competitorCostErrors.adSpendPerUnit}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Discounts Applied ($)"
                                  value={competitorInputs.discountPerUnit}
                                  onChange={(val) => handleCompetitorInputChange("discountPerUnit", val)}
                                  error={competitorCostErrors.discountPerUnit}
                                  autoComplete="off"
                                />
                                <PercentageRateField
                                  label="Return Rate (%)"
                                  step={0.1}
                                  value={competitorInputs.returnRate}
                                  onChange={(val) => handleCompetitorInputChange("returnRate", val)}
                                  error={competitorCostErrors.returnRate}
                                  helpText="e.g. 5 for 5%"
                                />
                                <DollarField
                                  label="Return Cost ($)"
                                  value={competitorInputs.returnCostPerUnit}
                                  onChange={(val) => handleCompetitorInputChange("returnCostPerUnit", val)}
                                  error={competitorCostErrors.returnCostPerUnit}
                                  autoComplete="off"
                                  prefix="$"
                                  helpText="Cost to process each return"
                                />
                                <PercentageRateField
                                  label="Payment Gateway Rate (%)"
                                  step={0.1}
                                  value={competitorInputs.paymentGatewayRate}
                                  onChange={(val) => handleCompetitorInputChange("paymentGatewayRate", val)}
                                  error={competitorCostErrors.paymentGatewayRate}
                                  helpText="e.g. 2.9 for 2.9%"
                                />
                                <DollarField
                                  label="Payment Gateway Fixed ($)"
                                  step="0.01"
                                  value={competitorInputs.paymentGatewayFixed}
                                  onChange={(val) => handleCompetitorInputChange("paymentGatewayFixed", val)}
                                  error={competitorCostErrors.paymentGatewayFixed}
                                  autoComplete="off"
                                  prefix="$"
                                  helpText="e.g. $0.30 standard gateway fee"
                                />
                              </InlineGrid>
                            </BlockStack>
                          </Card>

                          {/* Right Column: Competitor Product Summary + Profit Outcome Card */}
                          <BlockStack gap="400">
                            {competitorSelectionMode === "manual" && (
                              <Card>
                                <InlineStack gap="300" blockAlign="center">
                                  <Thumbnail
                                    size="medium"
                                    source={
                                      activeSavedCompetitor?.imageUrl ||
                                      competitorInputs.imageUrl ||
                                      selectedProduct.imageUrl ||
                                      ProductIcon
                                    }
                                    alt={
                                      activeSavedCompetitor?.title ||
                                      competitorInputs.title ||
                                      selectedProduct.title
                                    }
                                  />
                                  <BlockStack gap="050">
                                    <InlineStack gap="200" blockAlign="center" wrap>
                                      <Text variant="bodyMd" fontWeight="bold" as="span">
                                        {activeSavedCompetitor?.title ||
                                          competitorInputs.title ||
                                          selectedProduct.title}
                                      </Text>
                                      <Badge tone="magic">
                                        {activeSavedCompetitor?.storeName ||
                                          competitorInputs.storeName ||
                                          "Competitor Store"}
                                      </Badge>
                                      <Badge tone="info">SKU: {selectedProduct.sku || "N/A"}</Badge>
                                    </InlineStack>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Competitor Base Price:{" "}
                                      <strong>
                                        $
                                        {Number(
                                          (activeSavedCompetitor
                                            ? activeSavedCompetitor.salePrice
                                            : calcCompetitor.price) || 0
                                        ).toFixed(2)}
                                      </strong>{" "}
                                      | Saved Final Profit:{" "}
                                      {activeSavedCompetitor ? (
                                        <Text
                                          as="span"
                                          fontWeight="bold"
                                          tone={Number(activeSavedCompetitor.netProfit || 0) > 0 ? "success" : "critical"}
                                        >
                                          ${Number(activeSavedCompetitor.netProfit || 0).toFixed(2)} (
                                          {activeSavedCompetitor.netMarginPercent}%)
                                        </Text>
                                      ) : (
                                        <Text as="span" fontWeight="semibold" tone="subdued">
                                          Not saved yet
                                        </Text>
                                      )}
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              </Card>
                            )}

                            {/* Profit Outcome Card */}
                            <Box
                              background={
                                calcCompetitor.status === "healthy"
                                  ? "bg-surface-success"
                                  : calcCompetitor.status === "warning"
                                    ? "bg-surface-caution"
                                    : "bg-surface-critical"
                              }
                              padding="400"
                              borderRadius="300"
                              borderWidth="025"
                              borderColor={
                                calcCompetitor.status === "healthy"
                                  ? "border-success"
                                  : calcCompetitor.status === "warning"
                                    ? "border-caution"
                                    : "border-critical"
                              }
                            >
                              <BlockStack gap="300">
                                <InlineStack align="space-between">
                                  <Text variant="headingSm" as="h4">
                                    Competitor Estimated Unit Economics
                                  </Text>
                                  <Badge
                                    tone={
                                      calcCompetitor.status === "healthy"
                                        ? "success"
                                        : calcCompetitor.status === "warning"
                                          ? "warning"
                                          : "critical"
                                    }
                                  >
                                    {calcCompetitor.status.toUpperCase()}
                                  </Badge>
                                </InlineStack>

                                <InlineStack align="start" blockAlign="baseline" gap="200">
                                  <Text variant="heading2xl" as="span" fontWeight="bold">
                                    {fmtMoney(calcCompetitor.netProfit)}
                                  </Text>
                                  <Text
                                    variant="headingMd"
                                    as="span"
                                    tone={calcCompetitor.netProfit > 0 ? "success" : "critical"}
                                  >
                                    ({calcCompetitor.netMarginPercent}%)
                                  </Text>
                                </InlineStack>

                                <Text variant="bodySm" tone="subdued" as="p">
                                  Competitor Estimated Deductions: <strong>${calcCompetitor.totalDeductions.toFixed(2)}</strong>
                                </Text>

                                {activeSavedCompetitor && (
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Saved Final Profit (after Hidden Cost Detector):{" "}
                                    <Text
                                      as="span"
                                      fontWeight="bold"
                                      tone={Number(activeSavedCompetitor.netProfit || 0) > 0 ? "success" : "critical"}
                                    >
                                      ${Number(activeSavedCompetitor.netProfit || 0).toFixed(2)} (
                                      {activeSavedCompetitor.netMarginPercent}%)
                                    </Text>
                                  </Text>
                                )}

                                {/* Waterfall Breakdown Bar */}
                                <BlockStack gap="100">
                                  <Text variant="bodyXs" fontWeight="semibold" as="span">
                                    Competitor Cost Drain Breakdown:
                                  </Text>
                                  <Box
                                    borderWidth="025"
                                    borderColor="border-secondary"
                                    borderRadius="200"
                                    overflowX="hidden"
                                    overflowY="hidden"
                                    background="bg-surface-secondary"
                                  >
                                    {(() => {
                                      const segments = [
                                        { label: `COGS: $${calcCompetitor.cogs} (${calcCompetitor.pct(calcCompetitor.cogs)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.cogs)) || 0), fill: "var(--p-color-bg-fill-emphasis, #005bd3)" },
                                        { label: `Shipping: $${calcCompetitor.shipping} (${calcCompetitor.pct(calcCompetitor.shipping)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.shipping)) || 0), fill: "var(--p-color-bg-fill-magic, #8051ff)" },
                                        { label: `Fees: $${calcCompetitor.gatewayFee} (${calcCompetitor.pct(calcCompetitor.gatewayFee)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.gatewayFee)) || 0), fill: "var(--p-color-border-hover, #8c9196)" },
                                        { label: `Ads: $${calcCompetitor.ads} (${calcCompetitor.pct(calcCompetitor.ads)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.ads)) || 0), fill: "var(--p-color-bg-fill-warning, #ffb800)" },
                                        { label: `Discounts: $${calcCompetitor.discount} (${calcCompetitor.pct(calcCompetitor.discount)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.discount)) || 0), fill: "var(--p-color-bg-fill-caution, #ffe600)" },
                                        { label: `Returns: $${calcCompetitor.returnLoss} (${calcCompetitor.pct(calcCompetitor.returnLoss)}%)`, w: Math.min(100, Number(calcCompetitor.pct(calcCompetitor.returnLoss)) || 0), fill: "var(--p-color-bg-fill-critical, #c70a24)" },
                                        {
                                          label: `Net Profit: $${calcCompetitor.netProfit} (${calcCompetitor.netMarginPercent}%)`,
                                          w: Math.max(0, Math.min(100, Number(calcCompetitor.netMarginPercent) || 0)),
                                          fill: calcCompetitor.netProfit > 0 ? "var(--p-color-bg-fill-success, #047b5d)" : "var(--p-color-bg-fill-critical, #c70a24)",
                                        },
                                      ];
                                      let offset = 0;
                                      return (
                                        <svg
                                          viewBox="0 0 100 10"
                                          width="100%"
                                          height="22"
                                          preserveAspectRatio="none"
                                          role="img"
                                          aria-label="Competitor Cost Drain Breakdown"
                                        >
                                          {segments.map((seg) => {
                                            const x = offset;
                                            offset += seg.w;
                                            if (seg.w <= 0) return null;
                                            return (
                                              <rect key={seg.label} x={x} y={0} width={seg.w} height={10} fill={seg.fill}>
                                                <title>{seg.label}</title>
                                              </rect>
                                            );
                                          })}
                                        </svg>
                                      );
                                    })()}
                                  </Box>
                                </BlockStack>
                              </BlockStack>
                            </Box>

                            {/* Competitor Profile Summary / Quick Insights */}
                            <Card>
                              <BlockStack gap="300">
                                <Text variant="headingSm" as="h4">
                                  Profile Summary & Cost Ratios
                                </Text>
                                <InlineGrid columns={{ xs: 1, sm: 2 }} gap="200">
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        COGS Ratio
                                      </Text>
                                      <Text variant="bodyMd" fontWeight="bold" as="p">
                                        {calcCompetitor.pct(calcCompetitor.cogs)}%
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Shipping Ratio
                                      </Text>
                                      <Text variant="bodyMd" fontWeight="bold" as="p">
                                        {calcCompetitor.pct(calcCompetitor.shipping)}%
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Ad CAC Drain
                                      </Text>
                                      <Text variant="bodyMd" fontWeight="bold" as="p">
                                        {calcCompetitor.pct(calcCompetitor.ads)}%
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Total Deductions Ratio
                                      </Text>
                                      <Text variant="bodyMd" fontWeight="bold" as="p">
                                        {calcCompetitor.pct(calcCompetitor.totalDeductions)}%
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                </InlineGrid>

                                <BlockStack gap="200">
                                  <Button
                                    variant="primary"
                                    icon={SaveIcon}
                                    onClick={() => handleSaveCompetitor(false)}
                                    fullWidth
                                  >
                                    {editingCompetitorId && editingCompetitorId !== "__new__" && activeSavedCompetitor
                                      ? `Update Competitor (${activeSavedCompetitor.storeName || "Competitor"})`
                                      : "Save New Competitor Profile"}
                                  </Button>
                                  {editingCompetitorId && editingCompetitorId !== "__new__" && activeSavedCompetitor && (
                                    <Button
                                      variant="secondary"
                                      icon={PlusIcon}
                                      onClick={() => handleSaveCompetitor(true)}
                                      fullWidth
                                    >
                                      Save as New Competitor Store
                                    </Button>
                                  )}
                                </BlockStack>

                                <Divider />

                                {/* Competitor Save Timing & Over Button */}
                                <BlockStack gap="200">
                                  {(() => {
                                    const targetProd =
                                      competitorSelectionMode === "own_store" && selectedCompetitorOwnStoreProduct
                                        ? selectedCompetitorOwnStoreProduct
                                        : selectedProduct;
                                    const rec = savedProducts.find((p) => getItemKey(p) === getItemKey(targetProd));
                                    const sessions = Array.isArray(rec?.competitorTimingSessions)
                                      ? rec.competitorTimingSessions
                                      : [];
                                    const latestSession = sessions[sessions.length - 1];
                                    const startStr = rec?.competitorLastSavedAt || (rec?.competitor ? rec?.updatedAt : "");
                                    return (
                                      <BlockStack gap="100">
                                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                          <Text variant="bodyXs" fontWeight="semibold" as="span">
                                            Saved Timing &amp; Over
                                          </Text>
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            Start: {formatSavedDateTime(startStr)}
                                          </Text>
                                        </InlineStack>
                                        {latestSession?.endTime && (
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            Last End: {formatSavedDateTime(latestSession.endTime)} ({formatDuration(latestSession.durationMs)})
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
                                        onChange={setCompetitorTimingRange}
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
                            </Card>
                          </BlockStack>
                        </InlineGrid>

                        {/* All-Competitors Price & Cost Comparison Overview for Active Product */}
                        {activeSavedCompetitors.length > 0 && (() => {
                          const ownProd = activeSavedCompetitorRecord || activeCompetitorTargetProduct || selectedProduct;
                          const ownPrice = Number(ownProd?.salePrice || 0);
                          const ownCogs = Number(ownProd?.cogs || 0);
                          const ownShipping = Number(ownProd?.shippingCost || 0);
                          const ownAds = Number(ownProd?.adSpendPerUnit || 0);
                          const ownDeductions = Number(ownProd?.totalDeductions || 0);
                          const ownOther = Math.max(0, Number((ownDeductions - ownCogs - ownShipping - ownAds).toFixed(2)));
                          const ownProfit = Number(ownProd?.netProfit || 0);
                          const ownMargin = Number(ownProd?.netMarginPercent || 0);
                          const ownStatus = ownProd?.status || (ownProfit <= 0 ? "losing" : ownMargin < 15 ? "warning" : "healthy");

                          const sortedByPrice = [...activeSavedCompetitors].sort((a, b) => Number(a.salePrice || 0) - Number(b.salePrice || 0));
                          const lowestComp = sortedByPrice[0];
                          const highestComp = sortedByPrice[sortedByPrice.length - 1];
                          const avgCompPrice =
                            activeSavedCompetitors.reduce((sum, c) => sum + Number(c.salePrice || 0), 0) /
                            activeSavedCompetitors.length;
                          const bestProfitComp = [...activeSavedCompetitors].sort((a, b) => Number(b.netProfit || 0) - Number(a.netProfit || 0))[0];

                          return (
                            <Card>
                              <BlockStack gap="400">
                                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                  <BlockStack gap="050">
                                    <Text variant="headingMd" as="h3">
                                      All Competitors Comparison - {ownProd?.title || "Product"}
                                    </Text>
                                    <Text variant="bodySm" tone="subdued" as="p">
                                      Side-by-side price, cost breakdown, and net profit across your store and {activeSavedCompetitors.length} competitor store{activeSavedCompetitors.length === 1 ? "" : "s"}.
                                    </Text>
                                  </BlockStack>
                                  <Badge tone="info">Market Overview</Badge>
                                </InlineStack>

                                <InlineGrid columns={{ xs: 2, md: 4 }} gap="300">
                                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="span">Your Store Price</Text>
                                      <Text variant="headingSm" fontWeight="bold" as="span">${ownPrice.toFixed(2)}</Text>
                                      <Text variant="bodyXs" tone={ownProfit >= 0 ? "success" : "critical"} as="span">
                                        Profit: ${ownProfit.toFixed(2)} ({ownMargin.toFixed(1)}%)
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="span">Lowest Competitor</Text>
                                      <Text variant="headingSm" fontWeight="bold" as="span">${Number(lowestComp?.salePrice || 0).toFixed(2)}</Text>
                                      <Text variant="bodyXs" tone="subdued" as="span">{lowestComp?.storeName || "Competitor"}</Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="span">Avg Market Price</Text>
                                      <Text variant="headingSm" fontWeight="bold" as="span">${avgCompPrice.toFixed(2)}</Text>
                                      <Text variant="bodyXs" tone="subdued" as="span">
                                        High: ${Number(highestComp?.salePrice || 0).toFixed(2)} ({highestComp?.storeName || "Competitor"})
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="span">Most Profitable Competitor</Text>
                                      <Text variant="headingSm" fontWeight="bold" tone="success" as="span">
                                        ${Number(bestProfitComp?.netProfit || 0).toFixed(2)}
                                      </Text>
                                      <Text variant="bodyXs" tone="subdued" as="span">
                                        {bestProfitComp?.storeName || "Competitor"} ({Number(bestProfitComp?.netMarginPercent || 0).toFixed(1)}%)
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                </InlineGrid>

                                {mdUp ? (
                                  <IndexTable
                                    resourceName={{ singular: "store", plural: "stores" }}
                                    itemCount={1 + activeSavedCompetitors.length}
                                    headings={[
                                      { title: "Store / Competitor" },
                                      { title: "Price" },
                                      { title: "Price Diff" },
                                      { title: "COGS" },
                                      { title: "Shipping" },
                                      { title: "Ad Spend" },
                                      { title: "Other Costs" },
                                      { title: "Total Cost" },
                                      { title: "Net Profit" },
                                      { title: "Margin %" },
                                      { title: "Status" },
                                      { title: "Actions" },
                                    ]}
                                    selectable={false}
                                  >
                                    <IndexTable.Row id="own-store-compare-row" position={0}>
                                      <IndexTable.Cell>
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Badge tone="info" size="small">Your Store</Badge>
                                          <Text variant="bodySm" fontWeight="bold" as="span">
                                            {ownProd?.title || "Merchant Product"}
                                          </Text>
                                          {ownProd?.variantTitle && ownProd.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {ownProd.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                      </IndexTable.Cell>
                                      <IndexTable.Cell><strong>${ownPrice.toFixed(2)}</strong></IndexTable.Cell>
                                      <IndexTable.Cell>-</IndexTable.Cell>
                                      <IndexTable.Cell>${ownCogs.toFixed(2)}</IndexTable.Cell>
                                      <IndexTable.Cell>${ownShipping.toFixed(2)}</IndexTable.Cell>
                                      <IndexTable.Cell>${ownAds.toFixed(2)}</IndexTable.Cell>
                                      <IndexTable.Cell>${ownOther.toFixed(2)}</IndexTable.Cell>
                                      <IndexTable.Cell>${ownDeductions.toFixed(2)}</IndexTable.Cell>
                                      <IndexTable.Cell>
                                        <Text variant="bodySm" fontWeight="bold" tone={ownProfit > 0 ? "success" : "critical"} as="span">
                                          ${ownProfit.toFixed(2)}
                                        </Text>
                                      </IndexTable.Cell>
                                      <IndexTable.Cell>{ownMargin.toFixed(1)}%</IndexTable.Cell>
                                      <IndexTable.Cell>
                                        <Badge tone={ownStatus === "healthy" ? "success" : ownStatus === "warning" ? "warning" : "critical"}>
                                          {ownStatus.toUpperCase()}
                                        </Badge>
                                      </IndexTable.Cell>
                                      <IndexTable.Cell>
                                        <Text variant="bodyXs" tone="subdued" as="span">Baseline</Text>
                                      </IndexTable.Cell>
                                    </IndexTable.Row>

                                    {activeSavedCompetitors.map((comp, idx) => {
                                      const cPrice = Number(comp.salePrice || 0);
                                      const cCogs = Number(comp.cogs || 0);
                                      const cShipping = Number(comp.shippingCost || 0);
                                      const cAds = Number(comp.adSpendPerUnit || 0);
                                      const cDeductions = Number(comp.totalDeductions || 0);
                                      const cOther = Math.max(0, Number((cDeductions - cCogs - cShipping - cAds).toFixed(2)));
                                      const cProfit = Number(comp.netProfit || 0);
                                      const cMargin = Number(comp.netMarginPercent || 0);
                                      const cStatus = comp.status || (cProfit <= 0 ? "losing" : cMargin < 15 ? "warning" : "healthy");
                                      const pDiff = cPrice - ownPrice;
                                      const isEditingThis =
                                        editingCompetitorId !== "__new__" &&
                                        activeSavedCompetitor?.competitorId === comp.competitorId;

                                      return (
                                        <IndexTable.Row
                                          id={`comp-compare-row-${comp.competitorId || idx}`}
                                          key={`comp-compare-row-${comp.competitorId || idx}`}
                                          position={idx + 1}
                                          selected={isEditingThis}
                                          onClick={() => loadCompetitorIntoForm(comp, ownProd?.imageUrl || "")}
                                        >
                                          <IndexTable.Cell>
                                            <InlineStack gap="150" blockAlign="center">
                                              <Badge tone="magic" size="small">{comp.storeName || "Competitor"}</Badge>
                                              {isEditingThis && <Badge tone="success" size="small">Editing</Badge>}
                                            </InlineStack>
                                          </IndexTable.Cell>
                                          <IndexTable.Cell><strong>${cPrice.toFixed(2)}</strong></IndexTable.Cell>
                                          <IndexTable.Cell>
                                            <Text
                                              variant="bodyXs"
                                              fontWeight="semibold"
                                              tone={pDiff > 0 ? "success" : pDiff < 0 ? "critical" : "subdued"}
                                              as="span"
                                            >
                                              {pDiff === 0 ? "Same" : `${pDiff > 0 ? "+" : "-"}$${Math.abs(pDiff).toFixed(2)}`}
                                            </Text>
                                          </IndexTable.Cell>
                                          <IndexTable.Cell>${cCogs.toFixed(2)}</IndexTable.Cell>
                                          <IndexTable.Cell>${cShipping.toFixed(2)}</IndexTable.Cell>
                                          <IndexTable.Cell>${cAds.toFixed(2)}</IndexTable.Cell>
                                          <IndexTable.Cell>${cOther.toFixed(2)}</IndexTable.Cell>
                                          <IndexTable.Cell>${cDeductions.toFixed(2)}</IndexTable.Cell>
                                          <IndexTable.Cell>
                                            <Text variant="bodySm" fontWeight="bold" tone={cProfit > 0 ? "success" : "critical"} as="span">
                                              ${cProfit.toFixed(2)}
                                            </Text>
                                          </IndexTable.Cell>
                                          <IndexTable.Cell>{cMargin.toFixed(1)}%</IndexTable.Cell>
                                          <IndexTable.Cell>
                                            <Badge tone={cStatus === "healthy" ? "success" : cStatus === "warning" ? "warning" : "critical"}>
                                              {cStatus.toUpperCase()}
                                            </Badge>
                                          </IndexTable.Cell>
                                          <IndexTable.Cell>
                                            <Box role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                                              <InlineStack gap="100" wrap={false}>
                                                <Button
                                                  size="slim"
                                                  icon={EditIcon}
                                                  onClick={() => loadCompetitorIntoForm(comp, ownProd?.imageUrl || "")}
                                                >
                                                  Edit
                                                </Button>
                                                <Button
                                                  size="slim"
                                                  icon={DeleteIcon}
                                                  tone="critical"
                                                  variant="tertiary"
                                                  onClick={() =>
                                                    handleOpenDeleteCompetitor({
                                                      ...ownProd,
                                                      competitor: comp,
                                                      competitorId: comp.competitorId,
                                                    })
                                                  }
                                                >
                                                  Delete
                                                </Button>
                                              </InlineStack>
                                            </Box>
                                          </IndexTable.Cell>
                                        </IndexTable.Row>
                                      );
                                    })}
                                  </IndexTable>
                                ) : (
                                  <BlockStack gap="300">
                                    {/* Own Store Baseline Card */}
                                    <Box
                                      padding="300"
                                      borderWidth="025"
                                      borderColor="border"
                                      borderRadius="200"
                                      background="bg-surface"
                                    >
                                      <BlockStack gap="300">
                                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                          <InlineStack gap="150" blockAlign="center" wrap>
                                            <Badge tone="info" size="small">Your Store</Badge>
                                            <Text variant="bodyMd" fontWeight="bold" as="span">
                                              {ownProd?.title || "Merchant Product"}
                                            </Text>
                                          </InlineStack>
                                          <InlineStack gap="150" blockAlign="center">
                                            <Badge tone={ownStatus === "healthy" ? "success" : ownStatus === "warning" ? "warning" : "critical"}>
                                              {ownStatus.toUpperCase()}
                                            </Badge>
                                            <Text variant="bodyXs" tone="subdued" as="span">Baseline</Text>
                                          </InlineStack>
                                        </InlineStack>
                                        <Divider />
                                        <InlineGrid columns={2} gap="300">
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Price</Text>
                                            <Text variant="bodyMd" fontWeight="bold" as="span">${ownPrice.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Price Diff</Text>
                                            <Text variant="bodyMd" tone="subdued" as="span">-</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">COGS</Text>
                                            <Text variant="bodyMd" as="span">${ownCogs.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Shipping</Text>
                                            <Text variant="bodyMd" as="span">${ownShipping.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Ad Spend</Text>
                                            <Text variant="bodyMd" as="span">${ownAds.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Other Costs</Text>
                                            <Text variant="bodyMd" as="span">${ownOther.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Total Cost</Text>
                                            <Text variant="bodyMd" as="span">${ownDeductions.toFixed(2)}</Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Net Profit</Text>
                                            <Text variant="bodyMd" fontWeight="bold" tone={ownProfit > 0 ? "success" : "critical"} as="span">
                                              ${ownProfit.toFixed(2)}
                                            </Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">Margin %</Text>
                                            <Text variant="bodyMd" fontWeight="semibold" as="span">{ownMargin.toFixed(1)}%</Text>
                                          </BlockStack>
                                        </InlineGrid>
                                      </BlockStack>
                                    </Box>

                                    {/* Competitor Cards */}
                                    {activeSavedCompetitors.map((comp, idx) => {
                                      const cPrice = Number(comp.salePrice || 0);
                                      const cCogs = Number(comp.cogs || 0);
                                      const cShipping = Number(comp.shippingCost || 0);
                                      const cAds = Number(comp.adSpendPerUnit || 0);
                                      const cDeductions = Number(comp.totalDeductions || 0);
                                      const cOther = Math.max(0, Number((cDeductions - cCogs - cShipping - cAds).toFixed(2)));
                                      const cProfit = Number(comp.netProfit || 0);
                                      const cMargin = Number(comp.netMarginPercent || 0);
                                      const cStatus = comp.status || (cProfit <= 0 ? "losing" : cMargin < 15 ? "warning" : "healthy");
                                      const pDiff = cPrice - ownPrice;
                                      const isEditingThis =
                                        editingCompetitorId !== "__new__" &&
                                        activeSavedCompetitor?.competitorId === comp.competitorId;

                                      return (
                                        <Box
                                          key={`comp-compare-mobile-${comp.competitorId || idx}`}
                                          padding="300"
                                          borderWidth="025"
                                          borderColor={isEditingThis ? "border-emphasis" : "border"}
                                          borderRadius="200"
                                          background={isEditingThis ? "bg-surface-selected" : "bg-surface"}
                                        >
                                          <BlockStack gap="300">
                                            <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                              <InlineStack gap="150" blockAlign="center" wrap>
                                                <Badge tone="magic" size="small">{comp.storeName || "Competitor"}</Badge>
                                                {isEditingThis && <Badge tone="success" size="small">Editing</Badge>}
                                              </InlineStack>
                                              <Badge tone={cStatus === "healthy" ? "success" : cStatus === "warning" ? "warning" : "critical"}>
                                                {cStatus.toUpperCase()}
                                              </Badge>
                                            </InlineStack>
                                            <Divider />
                                            <InlineGrid columns={2} gap="300">
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Price</Text>
                                                <Text variant="bodyMd" fontWeight="bold" as="span">${cPrice.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Price Diff</Text>
                                                <Text
                                                  variant="bodyMd"
                                                  fontWeight="semibold"
                                                  tone={pDiff > 0 ? "success" : pDiff < 0 ? "critical" : "subdued"}
                                                  as="span"
                                                >
                                                  {pDiff === 0 ? "Same" : `${pDiff > 0 ? "+" : "-"}$${Math.abs(pDiff).toFixed(2)}`}
                                                </Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">COGS</Text>
                                                <Text variant="bodyMd" as="span">${cCogs.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Shipping</Text>
                                                <Text variant="bodyMd" as="span">${cShipping.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Ad Spend</Text>
                                                <Text variant="bodyMd" as="span">${cAds.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Other Costs</Text>
                                                <Text variant="bodyMd" as="span">${cOther.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Total Cost</Text>
                                                <Text variant="bodyMd" as="span">${cDeductions.toFixed(2)}</Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Net Profit</Text>
                                                <Text variant="bodyMd" fontWeight="bold" tone={cProfit > 0 ? "success" : "critical"} as="span">
                                                  ${cProfit.toFixed(2)}
                                                </Text>
                                              </BlockStack>
                                              <BlockStack gap="050">
                                                <Text variant="bodyXs" tone="subdued" as="span">Margin %</Text>
                                                <Text variant="bodyMd" fontWeight="semibold" as="span">{cMargin.toFixed(1)}%</Text>
                                              </BlockStack>
                                            </InlineGrid>
                                            <Divider />
                                            <InlineStack gap="200" wrap>
                                              <Button
                                                size="slim"
                                                icon={EditIcon}
                                                onClick={() => loadCompetitorIntoForm(comp, ownProd?.imageUrl || "")}
                                              >
                                                Edit
                                              </Button>
                                              <Button
                                                size="slim"
                                                icon={DeleteIcon}
                                                tone="critical"
                                                variant="tertiary"
                                                onClick={() =>
                                                  handleOpenDeleteCompetitor({
                                                    ...ownProd,
                                                    competitor: comp,
                                                    competitorId: comp.competitorId,
                                                  })
                                                }
                                              >
                                                Delete
                                              </Button>
                                            </InlineStack>
                                          </BlockStack>
                                        </Box>
                                      );
                                    })}
                                  </BlockStack>
                                )}
                              </BlockStack>
                            </Card>
                          );
                        })()}
                      </BlockStack>
                    </Box>
                  )}

                  {selectedCalculationTab === 2 && (
                    /* SECTION 3: COMPARISON PRODUCT CALCULATION */
                    <PlanLockOverlay
                      isLocked={planLimits.lockComparisonSection}
                      title="Comparison Product Calculation Locked"
                      description="Comparison Product Calculation requires Essential or Professional plan. Upgrade to unlock."
                    >
                      <Box id="comparison-product-calc-section">
                        <BlockStack gap="400">
                          {/* Header */}
                          <InlineStack align="space-between" blockAlign="center" wrap>
                            <BlockStack gap="100">
                              <Text variant="headingMd" as="h2">
                                Comparison Product Calculation
                              </Text>
                              <Text variant="bodySm" tone="subdued" as="p">
                                Select a Merchant Own Store product and a Competitor Store product to perform head-to-head margin arbitrage analysis.
                              </Text>
                            </BlockStack>
                            <Badge tone="info">Arbitrage Engine</Badge>
                          </InlineStack>

                          {/* Two Product Selection Dropdowns */}
                          <Card padding="400">
                            <BlockStack gap="300">
                              <Text variant="headingSm" as="h3">
                                Select Products for Comparison
                              </Text>
                              <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                                {/* Dropdown 1: Merchant Own Store Product */}
                                <BlockStack gap="150">
                                  <Select
                                    label="Select Merchant Own Store Calculation Product"
                                    options={
                                      merchantComparisonOptions.length > 0
                                        ? merchantComparisonOptions
                                        : [{ label: "No saved merchant products yet", value: "" }]
                                    }
                                    disabled={merchantComparisonOptions.length === 0}
                                    value={effectiveComparisonMerchantId}
                                    onChange={(val) => setComparisonMerchantProductId(val)}
                                  />
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Source: Merchant Store Profit profiles
                                  </Text>
                                </BlockStack>

                                {/* Dropdown 2: Competitor Store Product */}
                                <BlockStack gap="150">
                                  <Select
                                    label="Select Competitor Store Calculation Product"
                                    options={competitorComparisonOptions}
                                    value={effectiveComparisonCompetitorId}
                                    onChange={(val) => setComparisonCompetitorProductId(val)}
                                  />
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Source: Saved Competitor profiles
                                  </Text>
                                </BlockStack>
                              </InlineGrid>
                            </BlockStack>
                          </Card>

                          {/* Side-by-Side Product Cards & Head-to-Head Comparison */}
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
                                        SKU: {selectedComparisonMerchant?.sku || "N/A"}
                                      </Text>
                                      <Text variant="bodySm" as="p">
                                        Price: <strong>${Number(selectedComparisonMerchant?.salePrice || 0).toFixed(2)}</strong> | Profit:{" "}
                                        <Text
                                          as="span"
                                          fontWeight="bold"
                                          tone={Number(selectedComparisonMerchant?.netProfit || 0) >= 0 ? "success" : "critical"}
                                        >
                                          ${Number(selectedComparisonMerchant?.netProfit || 0).toFixed(2)}
                                        </Text>{" "}
                                        ({Number(selectedComparisonMerchant?.netMarginPercent || 0).toFixed(1)}%)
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
                                    <Badge tone="magic">Competitor Store</Badge>
                                  </InlineStack>
                                  <InlineStack gap="300" blockAlign="center">
                                    <Box borderWidth="025" borderColor="border-secondary" borderRadius="200" overflowX="hidden" overflowY="hidden">
                                      <Thumbnail
                                        size="medium"
                                        source={
                                          selectedComparisonCompetitor?.competitor?.imageUrl ||
                                          competitorInputs.imageUrl ||
                                          ProductIcon
                                        }
                                        alt={selectedComparisonCompetitor?.competitor?.title || "Competitor Product"}
                                      />
                                    </Box>
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        <Text variant="bodyMd" fontWeight="bold" as="p">
                                          {selectedComparisonCompetitor?.competitor?.title || competitorInputs.title || "No Competitor Profile Selected"}
                                        </Text>
                                        {(selectedComparisonCompetitor?.competitor?.variantTitle || selectedComparisonCompetitor?.variantTitle) &&
                                          (selectedComparisonCompetitor?.competitor?.variantTitle || selectedComparisonCompetitor?.variantTitle) !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {selectedComparisonCompetitor?.competitor?.variantTitle || selectedComparisonCompetitor?.variantTitle}
                                            </Badge>
                                          )}
                                      </InlineStack>
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Store: {selectedComparisonCompetitor?.competitor?.storeName || competitorInputs.storeName || "Competitor Store"}
                                      </Text>
                                      <Text variant="bodySm" as="p">
                                        Price:{" "}
                                        <strong>
                                          $
                                          {Number(
                                            selectedComparisonCompetitor?.competitor?.salePrice ?? competitorInputs.salePrice ?? 0
                                          ).toFixed(2)}
                                        </strong>{" "}
                                        | Profit:{" "}
                                        <Text
                                          as="span"
                                          fontWeight="bold"
                                          tone={
                                            Number(
                                              selectedComparisonCompetitor?.competitor?.netProfit ?? calcCompetitor.netProfit
                                            ) >= 0
                                              ? "success"
                                              : "critical"
                                          }
                                        >
                                          $
                                          {Number(
                                            selectedComparisonCompetitor?.competitor?.netProfit ?? calcCompetitor.netProfit
                                          ).toFixed(2)}
                                        </Text>{" "}
                                        (
                                        {Number(
                                          selectedComparisonCompetitor?.competitor?.netMarginPercent ?? calcCompetitor.netMarginPercent
                                        ).toFixed(1)}
                                        %)
                                      </Text>
                                    </BlockStack>
                                  </InlineStack>
                                </BlockStack>
                              </Card>
                            </BlockStack>

                            {/* Right Column: Head-to-Head Margin Arbitrage Breakdown */}
                            <Card>
                              <BlockStack gap="300">
                                <InlineStack align="space-between" blockAlign="center" wrap>
                                  <Text variant="headingSm" as="h4">
                                    Head-to-Head Margin Arbitrage
                                  </Text>
                                  <Badge tone="magic">Store vs Competitor</Badge>
                                </InlineStack>

                                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Price Difference
                                      </Text>
                                      <Text
                                        variant="bodyMd"
                                        fontWeight="bold"
                                        tone={calcComparisonArbitrage.priceDiff <= 0 ? "success" : "caution"}
                                        as="p"
                                      >
                                        {calcComparisonArbitrage.priceDiff < 0
                                          ? `-$${Math.abs(calcComparisonArbitrage.priceDiff).toFixed(2)} (Cheaper)`
                                          : calcComparisonArbitrage.priceDiff > 0
                                            ? `+$${calcComparisonArbitrage.priceDiff.toFixed(2)} (Higher)`
                                            : "$0.00 (Same)"}
                                      </Text>
                                    </BlockStack>
                                  </Box>

                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Profit Edge / Unit
                                      </Text>
                                      <Text
                                        variant="bodyMd"
                                        fontWeight="bold"
                                        tone={calcComparisonArbitrage.profitDiff >= 0 ? "success" : "critical"}
                                        as="p"
                                      >
                                        {calcComparisonArbitrage.profitDiff >= 0
                                          ? `+$${calcComparisonArbitrage.profitDiff.toFixed(2)}`
                                          : `-$${Math.abs(calcComparisonArbitrage.profitDiff).toFixed(2)}`}
                                      </Text>
                                    </BlockStack>
                                  </Box>

                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <BlockStack gap="050">
                                      <Text variant="bodyXs" tone="subdued" as="p">
                                        Margin Difference
                                      </Text>
                                      <Text
                                        variant="bodyMd"
                                        fontWeight="bold"
                                        tone={calcComparisonArbitrage.marginDiff >= 0 ? "success" : "critical"}
                                        as="p"
                                      >
                                        {calcComparisonArbitrage.marginDiff >= 0
                                          ? `+${calcComparisonArbitrage.marginDiff.toFixed(1)}%`
                                          : `${calcComparisonArbitrage.marginDiff.toFixed(1)}%`}
                                      </Text>
                                    </BlockStack>
                                  </Box>
                                </InlineGrid>

                                {/* AI Verdict */}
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
                                      {calcComparisonArbitrage.verdict}
                                    </Text>
                                  </BlockStack>
                                </Box>

                                <Button variant="primary" icon={SaveIcon} onClick={handleSaveComparisonBenchmark} fullWidth>
                                  Save Comparison Benchmark
                                </Button>
                              </BlockStack>
                            </Card>
                          </InlineGrid>
                        </BlockStack>
                      </Box>
                    </PlanLockOverlay>
                  )}
                </Box>
              </Card>

              {/* 3. SAVED PROFILES MATRIX - CONDITIONAL PER CALCULATION OPTION */}
              {selectedCalculationTab === 0 && (
                /* TAB 0: MERCHANT OWN STORE SAVED COST PROFILES MATRIX */
                <Card padding="0">
                  <Box padding="400">
                    <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                      <BlockStack gap="100">
                        <Text variant="headingMd" as="h3">
                          Merchant Store Profit Matrix - Saved Cost Profiles
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p">
                          Final profit and margin include Hidden Cost Detector packaging, handling, and carrier deficits ({savedMerchantProducts.length} saved).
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
                                { label: "All Statuses", value: "all" },
                                { label: "Healthy (>15%)", value: "healthy" },
                                { label: "Low Margin (<15%)", value: "warning" },
                                { label: "Losing Money", value: "losing" },
                              ]}
                              value={tableStatusFilter}
                              onChange={(val) => setTableStatusFilter(val)}
                            />
                          </Box>
                        </InlineStack>
                      </Box>
                    </InlineStack>
                  </Box>

                  {filteredSavedProducts.length > 0 ? (
                    mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "saved product", plural: "saved products" }}
                        itemCount={merchantProductsPagination.totalItems}
                        headings={[
                          { title: "Product / SKU" },
                          { title: "Price" },
                          { title: "COGS" },
                          { title: "Shipping" },
                          { title: "Ad Spend" },
                          { title: "Returns" },
                          { title: "Final Net Profit" },
                          { title: "Final Margin %" },
                          { title: "Status" },
                          { title: "Actions" },
                        ]}
                        selectable={false}
                      >
                        {rowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {merchantSavedMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )
                  ) : (
                    <Box padding="800">
                      <BlockStack align="center" gap="200">
                        <Text variant="headingSm" as="p" alignment="center">
                          No saved store profit profiles yet
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p" alignment="center">
                          Select a product in the simulator above, adjust your cost layers, and click &quot;Save Profile&quot; to track it here.
                        </Text>
                      </BlockStack>
                    </Box>
                  )}
                  <ListPagination
                    page={merchantProductsPagination.page}
                    totalPages={merchantProductsPagination.totalPages}
                    totalItems={merchantProductsPagination.totalItems}
                    onPageChange={merchantProductsPagination.setPage}
                  />
                </Card>
              )}

              {selectedCalculationTab === 1 && (
                /* TAB 1: COMPETITOR STORE SAVED PROFILES MATRIX */
                <Card padding="0">
                  <Box padding="400">
                    <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                      <BlockStack gap="100">
                        <Text variant="headingMd" as="h3">
                          Competitor Store Profit Matrix - Saved Competitor Profiles
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p">
                          Final competitor profit and margin include Hidden Cost Detector costs ({savedCompetitorEntries.length} competitor profiles across {savedCompetitorProducts.length} products).
                        </Text>
                      </BlockStack>

                      <Box width={mdUp ? "auto" : "100%"}>
                        <InlineStack gap="300" wrap>
                          <Box minWidth={mdUp ? "240px" : "100%"} maxWidth={mdUp ? "240px" : "100%"}>
                            <TextField
                              label="Search Competitor or Title"
                              labelHidden
                              placeholder="Search competitor store or title..."
                              value={competitorProfileSearchTerm}
                              onChange={(val) => setCompetitorProfileSearchTerm(val)}
                              autoComplete="off"
                            />
                          </Box>
                          <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                            <Select
                              label="Status Filter"
                              labelHidden
                              options={[
                                { label: "All Statuses", value: "all" },
                                { label: "Healthy (>15%)", value: "healthy" },
                                { label: "Low Margin (<15%)", value: "warning" },
                                { label: "Losing Money", value: "losing" },
                              ]}
                              value={competitorProfileStatusFilter}
                              onChange={(val) => setCompetitorProfileStatusFilter(val)}
                            />
                          </Box>
                        </InlineStack>
                      </Box>
                    </InlineStack>
                  </Box>

                  {filteredCompetitorProfiles.length > 0 ? (
                    mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "competitor profile", plural: "competitor profiles" }}
                        itemCount={competitorProfilesPagination.totalItems}
                        headings={[
                          { title: "Competitor Product / Store" },
                          { title: "Selling Price" },
                          { title: "COGS" },
                          { title: "Shipping" },
                          { title: "Ad Spend" },
                          { title: "Deductions" },
                          { title: "Final Net Profit" },
                          { title: "Final Margin %" },
                          { title: "Status" },
                          { title: "Actions" },
                        ]}
                        selectable={false}
                      >
                        {competitorProfileRowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {competitorProfileMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )
                  ) : (
                    <Box padding="800">
                      <BlockStack align="center" gap="200">
                        <Text variant="headingSm" as="p" alignment="center">
                          No saved competitor product profiles yet
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p" alignment="center">
                          Enter competitor product details in the form above and click &quot;Save Competitor Product Profile&quot; to track it here.
                        </Text>
                      </BlockStack>
                    </Box>
                  )}
                  <ListPagination
                    page={competitorProfilesPagination.page}
                    totalPages={competitorProfilesPagination.totalPages}
                    totalItems={competitorProfilesPagination.totalItems}
                    onPageChange={competitorProfilesPagination.setPage}
                  />
                </Card>
              )}

              {selectedCalculationTab === 2 && (
                /* TAB 2: COMPARISON & BENCHMARK MATRIX - SAVED HEAD-TO-HEAD BENCHMARKS */
                <Card padding="0">
                  <Box padding="400">
                    <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                      <BlockStack gap="100">
                        <Text variant="headingMd" as="h3">
                          Comparison & Benchmark Matrix - Saved Head-to-Head Benchmarks
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p">
                          Displays saved head-to-head competitor comparisons & catalog benchmarks ({filteredComparisonProducts.length} saved).
                        </Text>
                      </BlockStack>

                      <Box width={mdUp ? "auto" : "100%"}>
                        <InlineStack gap="300" wrap>
                          <Box minWidth={mdUp ? "240px" : "100%"} maxWidth={mdUp ? "240px" : "100%"}>
                            <TextField
                              label="Search Comparison or SKU"
                              labelHidden
                              placeholder="Search comparison, store, or SKU..."
                              value={comparisonSearchTerm}
                              onChange={(val) => setComparisonSearchTerm(val)}
                              autoComplete="off"
                            />
                          </Box>
                          <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                            <Select
                              label="Status Filter"
                              labelHidden
                              options={[
                                { label: "All Statuses", value: "all" },
                                { label: "Healthy (>15%)", value: "healthy" },
                                { label: "Low Margin (<15%)", value: "warning" },
                                { label: "Losing Money", value: "losing" },
                              ]}
                              value={comparisonStatusFilter}
                              onChange={(val) => setComparisonStatusFilter(val)}
                            />
                          </Box>
                        </InlineStack>
                      </Box>
                    </InlineStack>
                  </Box>

                  {filteredComparisonProducts.length > 0 ? (
                    mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "saved benchmark", plural: "saved benchmarks" }}
                        itemCount={comparisonProductsPagination.totalItems}
                        headings={[
                          { title: "Your Product" },
                          { title: "Competitor Target" },
                          { title: "Price Comparison" },
                          { title: "Est. Deductions" },
                          { title: "Competitor Profit" },
                          { title: "Profit Edge" },
                          { title: "Margin Diff" },
                          { title: "Status" },
                          { title: "Actions" },
                        ]}
                        selectable={false}
                      >
                        {comparisonBenchmarkRowMarkup}
                      </IndexTable>
                    ) : (
                      <Box padding="400" paddingBlockStart="0">
                        <BlockStack gap="300">
                          {comparisonBenchmarkMobileCardMarkup}
                        </BlockStack>
                      </Box>
                    )
                  ) : (
                    <Box padding="800">
                      <BlockStack align="center" gap="200">
                        <Text variant="headingSm" as="p" alignment="center">
                          No saved comparison benchmarks yet
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p" alignment="center">
                          Select a merchant product and competitor product above, and click &quot;Save Comparison Benchmark&quot; to track it here.
                        </Text>
                      </BlockStack>
                    </Box>
                  )}
                  <ListPagination
                    page={comparisonProductsPagination.page}
                    totalPages={comparisonProductsPagination.totalPages}
                    totalItems={comparisonProductsPagination.totalItems}
                    onPageChange={comparisonProductsPagination.setPage}
                  />
                </Card>
              )}
            </BlockStack>

            {/* 2-STEP POP-UP MODAL: STEP 1 (COLLECTION) -> STEP 2 (PRODUCTS IN COLLECTION) */}
            <Modal
              open={isModalOpen}
              onClose={() => setIsModalOpen(false)}
              title={
                modalStep === "collections"
                  ? (modalTarget === "benchmark"
                    ? "Choose Collection for Benchmark"
                    : modalTarget === "competitor"
                      ? "Choose Collection for Competitor Selection"
                      : "Step 1: Choose a Collection")
                  : (modalTarget === "benchmark"
                    ? `Choose Benchmark Product from "${chosenCollection?.title}"`
                    : modalTarget === "competitor"
                      ? `Choose Competitor Reference Product from "${chosenCollection?.title}"`
                      : `Step 2: Choose Product from "${chosenCollection?.title}"`)
              }
              primaryAction={{
                content: "Cancel",
                onAction: () => setIsModalOpen(false),
              }}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  {modalStep === "collections" ? (
                    /* STEP 1: SELECT COLLECTION */
                    <BlockStack gap="400">
                      <TextField
                        label="Search Collections"
                        labelHidden
                        placeholder="Search store collections..."
                        value={collectionSearchQuery}
                        onChange={(val) => setCollectionSearchQuery(val)}
                        autoComplete="off"
                        clearButton
                        onClearButtonClick={() => setCollectionSearchQuery("")}
                      />

                      <BlockStack gap="200">
                        {/* Option to browse all products */}
                        <Box
                          padding="300"
                          borderRadius="200"
                          background="bg-surface"
                          borderWidth="025"
                          borderColor="border"
                        >
                          <InlineStack align="space-between" blockAlign="center">
                            <InlineStack gap="200" blockAlign="center">
                              <Icon source={ProductIcon} tone="base" />
                              <BlockStack gap="050">
                                <Text variant="bodyMd" fontWeight="bold" as="span">
                                  All Store Products
                                </Text>
                                <Text variant="bodyXs" tone="subdued" as="span">
                                  Browse all products across the entire store ({allCatalogProducts.length} items)
                                </Text>
                              </BlockStack>
                            </InlineStack>
                            <Button
                              variant="primary"
                              icon={ArrowRightIcon}
                              onClick={() => handleChooseCollection({ id: "all", title: "All Store Products" })}
                            >
                              Continue
                            </Button>
                          </InlineStack>
                        </Box>

                        {/* List of Store Collections */}
                        {collectionPagination.paginatedItems.map((col) => {
                          const count = col.productsCount?.count ?? col.productsCount ?? "-";
                          return (
                            <Box
                              key={col.id}
                              padding="300"
                              borderRadius="200"
                              background="bg-surface"
                              borderWidth="025"
                              borderColor="border"
                            >
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="200" blockAlign="center">
                                  <Icon source={FolderIcon} tone="base" />
                                  <BlockStack gap="050">
                                    <InlineStack gap="150" blockAlign="center">
                                      <Text variant="bodyMd" fontWeight="semibold" as="span">
                                        {col.title}
                                      </Text>
                                      <Badge tone="subdued">{`${count} products`}</Badge>
                                    </InlineStack>
                                    <Text variant="bodyXs" tone="subdued" as="span">
                                      ID: {col.id}
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                                <Button
                                  variant="primary"
                                  icon={ArrowRightIcon}
                                  onClick={() => handleChooseCollection(col)}
                                >
                                  Select Collection
                                </Button>
                              </InlineStack>
                            </Box>
                          );
                        })}

                        {filteredModalCollections.length === 0 && (
                          <Box padding="400">
                            <Text variant="bodyMd" tone="subdued" alignment="center" as="p">
                              No collections match &quot;{collectionSearchQuery}&quot;
                            </Text>
                          </Box>
                        )}
                        <ListPagination
                          page={collectionPagination.page}
                          totalPages={collectionPagination.totalPages}
                          totalItems={collectionPagination.totalItems}
                          onPageChange={collectionPagination.setPage}
                        />
                      </BlockStack>
                    </BlockStack>
                  ) : (
                    /* STEP 2: SELECT PRODUCT FROM CHOSEN COLLECTION */
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center">
                        <Button variant="plain" onClick={() => setModalStep("collections")}>
                          ← Back to Collections
                        </Button>
                        <Badge tone="info">{`${filteredModalProducts.length} products found`}</Badge>
                      </InlineStack>

                      <TextField
                        label="Search Products"
                        labelHidden
                        placeholder={`Search products in ${chosenCollection?.title}...`}
                        value={productSearchQuery}
                        onChange={(val) => setProductSearchQuery(val)}
                        autoComplete="off"
                        clearButton
                        onClearButtonClick={() => setProductSearchQuery("")}
                      />

                      <BlockStack gap="200">
                        {paginatedModalProducts.map((p) => {
                          const itemKey = getItemKey(p);
                          const isCurrentActive =
                            modalTarget === "benchmark"
                              ? selectedBenchmarkProductId === itemKey
                              : modalTarget === "competitor"
                                ? selectedCompetitorOwnStoreProductId === itemKey
                                : getItemKey(selectedProduct) === itemKey;

                          return (
                            <Box
                              key={itemKey}
                              padding="300"
                              borderRadius="200"
                              background={isCurrentActive ? "bg-surface-selected" : "bg-surface"}
                              borderWidth="025"
                              borderColor="border"
                            >
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="200" blockAlign="center">
                                  <Thumbnail
                                    size="small"
                                    source={p.imageUrl || ProductIcon}
                                    alt={p.title}
                                  />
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
                                    <InlineStack gap="200">
                                      <Text variant="bodyXs" tone="subdued" as="span">
                                        SKU: {p.sku || "N/A"}
                                      </Text>
                                      <Text variant="bodyXs" fontWeight="semibold" as="span">
                                        Price: ${p.salePrice.toFixed(2)}
                                      </Text>
                                    </InlineStack>
                                  </BlockStack>
                                </InlineStack>
                                <Button
                                  variant={isCurrentActive ? "secondary" : "primary"}
                                  icon={isCurrentActive ? CheckIcon : undefined}
                                  onClick={() => handleChooseProductFromModal(p)}
                                >
                                  {isCurrentActive
                                    ? "Active"
                                    : modalTarget === "benchmark"
                                      ? "Select for Benchmark"
                                      : modalTarget === "competitor"
                                        ? "Select as Competitor Reference"
                                        : "Select for Simulator"}
                                </Button>
                              </InlineStack>
                            </Box>
                          );
                        })}

                        {filteredModalProducts.length === 0 && (
                          <Box padding="400">
                            <Text variant="bodyMd" tone="subdued" alignment="center" as="p">
                              No products found in this collection.
                            </Text>
                          </Box>
                        )}
                      </BlockStack>

                      {totalModalProductPages > 1 && (
                        <InlineStack align="space-between" blockAlign="center">
                          <Text variant="bodyXs" tone="subdued" as="span">
                            Page {modalProductPage} of {totalModalProductPages}
                          </Text>
                          <Pagination
                            hasPrevious={modalProductPage > 1}
                            onPrevious={() => setModalProductPage((p) => Math.max(1, p - 1))}
                            hasNext={modalProductPage < totalModalProductPages}
                            onNext={() =>
                              setModalProductPage((p) => Math.min(totalModalProductPages, p + 1))
                            }
                          />
                        </InlineStack>
                      )}
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>

            {/* Select from Store Modal (8 products per page with pagination) */}
            <Modal
              open={isStorePickerOpen}
              onClose={() => setIsStorePickerOpen(false)}
              title="Select from Store"
              primaryAction={{
                content: "Add",
                disabled: !selectedStorePickerProduct,
                onAction: () => {
                  if (selectedStorePickerProduct) {
                    handleSelectProduct(selectedStorePickerProduct);
                    setIsStorePickerOpen(false);
                  }
                },
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setIsStorePickerOpen(false),
                },
              ]}
            >
              <Modal.Section>
                <BlockStack gap="400">
                  <TextField
                    label="Search products"
                    labelHidden
                    placeholder="Search products by title, variant, or SKU"
                    value={storePickerSearch}
                    onChange={(val) => {
                      setStorePickerSearch(val);
                      setStorePickerPage(1);
                    }}
                    prefix={<Icon source={SearchIcon} />}
                    clearButton
                    onClearButtonClick={() => {
                      setStorePickerSearch("");
                      setStorePickerPage(1);
                    }}
                    autoComplete="off"
                  />

                  <Card padding="0">
                    <ResourceList
                      resourceName={{ singular: "product", plural: "products" }}
                      items={paginatedStorePickerProducts}
                      emptyState={
                        <EmptySearchResult
                          title="No products found"
                          description="Try adjusting your search query."
                          withIllustration
                        />
                      }
                      renderItem={(prod) => {
                        const prodKey = getItemKey(prod);
                        const isSelected =
                          Boolean(selectedStorePickerProduct) &&
                          getItemKey(selectedStorePickerProduct) === prodKey;
                        const subtitle = [
                          prod.variantTitle || null,
                          prod.sku ? `SKU: ${prod.sku}` : null,
                        ]
                          .filter(Boolean)
                          .join(" • ");

                        return (
                          <ResourceItem
                            id={prodKey}
                            accessibilityLabel={`Select ${prod.title}`}
                            onClick={() =>
                              setSelectedStorePickerProduct(isSelected ? null : prod)
                            }
                          >
                            <InlineStack
                              align="space-between"
                              blockAlign="center"
                              gap="300"
                              wrap={false}
                            >
                              <InlineStack gap="300" blockAlign="center" wrap={false}>
                                <RadioButton
                                  label={prod.title}
                                  labelHidden
                                  name="store-picker-product"
                                  checked={isSelected}
                                  onChange={() =>
                                    setSelectedStorePickerProduct(isSelected ? null : prod)
                                  }
                                />
                                <Thumbnail
                                  source={prod.imageUrl || ImageIcon}
                                  alt={prod.title}
                                  size="small"
                                />
                                <BlockStack gap="050">
                                  <Text variant="bodyMd" fontWeight="semibold" as="span">
                                    {prod.title}
                                  </Text>
                                  {subtitle && (
                                    <Text variant="bodyXs" tone="subdued" as="span">
                                      {subtitle}
                                    </Text>
                                  )}
                                </BlockStack>
                              </InlineStack>
                              <InlineStack gap="200" blockAlign="center" wrap={false}>
                                {isSelected && <Badge tone="info">Selected</Badge>}
                                <Text variant="bodyMd" fontWeight="semibold" as="span" numeric>
                                  ${Number(prod.salePrice || 0).toFixed(2)}
                                </Text>
                              </InlineStack>
                            </InlineStack>
                          </ResourceItem>
                        );
                      }}
                    />
                  </Card>

                  <InlineStack align="space-between" blockAlign="center">
                    <InlineStack gap="200" blockAlign="center">
                      <Badge tone={selectedStorePickerProduct ? "info" : undefined}>
                        {selectedStorePickerProduct ? "1/1 selected" : "0/1 selected"}
                      </Badge>
                      <Text variant="bodyXs" tone="subdued" as="span">
                        Page {storePickerPage} of {totalStorePickerPages} (
                        {filteredStorePickerProducts.length} total)
                      </Text>
                    </InlineStack>
                    {totalStorePickerPages > 1 && (
                      <Pagination
                        hasPrevious={storePickerPage > 1}
                        onPrevious={() => setStorePickerPage((p) => Math.max(1, p - 1))}
                        hasNext={storePickerPage < totalStorePickerPages}
                        onNext={() =>
                          setStorePickerPage((p) => Math.min(totalStorePickerPages, p + 1))
                        }
                      />
                    )}
                  </InlineStack>
                </BlockStack>
              </Modal.Section>
            </Modal>

            {/* 3. EDIT MERCHANT COST PROFILE MODAL */}
            <Modal
              open={editMerchantModalOpen}
              onClose={() => {
                setEditMerchantModalOpen(false);
                setEditMerchantErrors({});
              }}
              title={editMerchantData ? `Edit Cost Profile - ${editMerchantData.title}` : "Edit Cost Profile"}
              primaryAction={{
                content: "Save Changes",
                onAction: handleSaveEditMerchant,
                disabled: Boolean(editMerchantCalc && editMerchantCalc.rawNetProfit < 0),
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
                      {/* Product Identity Header */}
                      <Box
                        padding="300"
                        borderRadius="200"
                        background="bg-surface-secondary"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="200" blockAlign="center">
                            <Thumbnail
                              size="small"
                              source={editMerchantData.imageUrl || ProductIcon}
                              alt={editMerchantData.title}
                            />
                            <BlockStack gap="050">
                              <Text variant="bodyMd" fontWeight="bold" as="span">
                                {editMerchantData.title}
                              </Text>
                              <Text variant="bodyXs" tone="subdued" as="span">
                                SKU: {editMerchantData.sku || "N/A"}
                              </Text>
                            </BlockStack>
                          </InlineStack>
                          <Badge tone={editMerchantCalc.status === "healthy" ? "success" : editMerchantCalc.status === "warning" ? "warning" : "critical"}>
                            {editMerchantCalc.status.toUpperCase()}
                          </Badge>
                        </InlineStack>
                      </Box>

                      {/* Real-time Profit Preview Banner */}
                      <Box
                        padding="300"
                        borderRadius="200"
                        background={editMerchantCalc.netProfit > 0 ? "bg-surface-success" : "bg-surface-critical"}
                        borderWidth="025"
                      >
                        <InlineGrid columns={{ xs: 2, sm: 4 }} gap="200">
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Net Profit</Text>
                            <Text variant="headingSm" fontWeight="bold" tone={editMerchantCalc.netProfit > 0 ? "success" : "critical"} as="span">
                              ${editMerchantCalc.netProfit.toFixed(2)}
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Net Margin</Text>
                            <Text variant="headingSm" fontWeight="bold" tone={editMerchantCalc.status === "healthy" ? "success" : editMerchantCalc.status === "warning" ? "caution" : "critical"} as="span">
                              {editMerchantCalc.netMarginPercent}%
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Selling Price</Text>
                            <Text variant="bodyMd" fontWeight="semibold" as="span">
                              ${editMerchantCalc.price.toFixed(2)}
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Total Costs</Text>
                            <Text variant="bodyMd" fontWeight="semibold" as="span">
                              ${editMerchantCalc.totalDeductions.toFixed(2)}
                            </Text>
                          </BlockStack>
                        </InlineGrid>
                      </Box>

                      {/* Form Input Fields */}
                      <Text variant="headingSm" as="h4">Cost & Pricing Parameters</Text>
                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <DollarField
                          label="Selling Price ($)"
                          value={editMerchantData.salePrice}
                          onChange={(val) => handleEditMerchantInputChange("salePrice", val)}
                          error={editMerchantErrors.salePrice}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Supplier / COGS ($)"
                          value={editMerchantData.cogs}
                          onChange={(val) => handleEditMerchantInputChange("cogs", val)}
                          error={editMerchantErrors.cogs}
                          autoComplete="off"
                          prefix="$"
                          helpText="Base product cost from supplier"
                        />
                        <DollarField
                          label="Shipping & Packaging ($)"
                          value={editMerchantData.shippingCost}
                          onChange={(val) => handleEditMerchantInputChange("shippingCost", val)}
                          error={editMerchantErrors.shippingCost}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Marketing Ad Spend / Unit ($)"
                          value={editMerchantData.adSpendPerUnit}
                          onChange={(val) => handleEditMerchantInputChange("adSpendPerUnit", val)}
                          error={editMerchantErrors.adSpendPerUnit}
                          autoComplete="off"
                          prefix="$"
                          helpText="Average CAC per unit"
                        />
                        <PercentageRateField
                          label="Payment Gateway Rate (%)"
                          step={0.1}
                          value={editMerchantData.paymentGatewayRate}
                          onChange={(val) => handleEditMerchantInputChange("paymentGatewayRate", val)}
                          error={editMerchantErrors.paymentGatewayRate}
                          helpText="e.g. 2.9 for 2.9%"
                        />
                        <DollarField
                          label="Payment Gateway Fixed ($)"
                          step="0.01"
                          value={editMerchantData.paymentGatewayFixed}
                          onChange={(val) => handleEditMerchantInputChange("paymentGatewayFixed", val)}
                          error={editMerchantErrors.paymentGatewayFixed}
                          autoComplete="off"
                          prefix="$"
                          helpText="e.g. $0.30 standard gateway fee"
                        />
                        <DollarField
                          label="Discount Per Unit ($)"
                          value={editMerchantData.discountPerUnit}
                          onChange={(val) => handleEditMerchantInputChange("discountPerUnit", val)}
                          error={editMerchantErrors.discountPerUnit}
                          autoComplete="off"
                          prefix="$"
                        />
                        <InlineGrid columns={2} gap="200">
                          <PercentageRateField
                            label="Return Rate (%)"
                            step={0.1}
                            value={editMerchantData.returnRate}
                            onChange={(val) => handleEditMerchantInputChange("returnRate", val)}
                            error={editMerchantErrors.returnRate}
                            helpText="e.g. 5 for 5%"
                          />
                          <DollarField
                            label="Return Cost ($)"
                            value={editMerchantData.returnCostPerUnit}
                            onChange={(val) => handleEditMerchantInputChange("returnCostPerUnit", val)}
                            error={editMerchantErrors.returnCostPerUnit}
                            autoComplete="off"
                            prefix="$"
                          />
                        </InlineGrid>
                      </InlineGrid>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>


            {/* 4. DELETE MERCHANT PROFILE CONFIRMATION MODAL */}
            <Modal
              open={deleteMerchantModalOpen}
              onClose={() => setDeleteMerchantModalOpen(false)}
              title="Delete Cost Profile"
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
                  {deleteMerchantItem && (
                    <BlockStack gap="300">
                      <Text variant="bodyMd" as="p">
                        Are you sure you want to delete the saved cost profile for:
                      </Text>
                      <Box
                        padding="300"
                        borderRadius="200"
                        background="bg-surface-secondary"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack gap="200" blockAlign="center">
                          <Thumbnail
                            size="small"
                            source={deleteMerchantItem.imageUrl || ProductIcon}
                            alt={deleteMerchantItem.title}
                          />
                          <BlockStack gap="050">
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              {deleteMerchantItem.title}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="span">
                              SKU: {deleteMerchantItem.sku || "N/A"} • Price: ${deleteMerchantItem.salePrice.toFixed(2)}
                            </Text>
                          </BlockStack>
                        </InlineStack>
                      </Box>
                      <Text variant="bodySm" tone="subdued" as="p">
                        This will permanently delete this product&apos;s saved unit economics from the database and remove it from your Merchant Store Profit Matrix.
                      </Text>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>


            {/* 5. EDIT COMPETITOR BENCHMARK MODAL */}
            <Modal
              open={editCompetitorModalOpen}
              onClose={() => {
                setEditCompetitorModalOpen(false);
                setEditCompetitorErrors({});
              }}
              title={editCompetitorData ? `Edit Competitor Benchmark - ${editCompetitorData.title}` : "Edit Competitor Benchmark"}
              primaryAction={{
                content: "Save Changes",
                onAction: handleSaveEditCompetitor,
                disabled: Boolean(editCompCalc && editCompCalc.rawNetProfit < 0),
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
                  {editCompetitorData && editCompCalc && (
                    <BlockStack gap="400">
                      {/* Reference Store Product */}
                      <Box
                        padding="300"
                        borderRadius="200"
                        background="bg-surface-secondary"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="200" blockAlign="center">
                            <Thumbnail
                              size="small"
                              source={editCompetitorData.imageUrl || ProductIcon}
                              alt={editCompetitorData.title}
                            />
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued" as="span">Your Store Product</Text>
                              <Text variant="bodyMd" fontWeight="bold" as="span">
                                {editCompetitorData.title}
                              </Text>
                              <Text variant="bodyXs" tone="subdued" as="span">
                                Price: ${editCompetitorData.ownPrice.toFixed(2)} • SKU: {editCompetitorData.sku || "N/A"}
                              </Text>
                            </BlockStack>
                          </InlineStack>
                          <Badge tone={editCompCalc.status === "healthy" ? "success" : editCompCalc.status === "warning" ? "warning" : "critical"}>
                            {editCompCalc.status.toUpperCase()}
                          </Badge>
                        </InlineStack>
                      </Box>

                      {/* Head-to-head Live Comparison Metric Box */}
                      <Box
                        padding="300"
                        borderRadius="200"
                        background={editCompCalc.profitEdge >= 0 ? "bg-surface-success" : "bg-surface-warning"}
                        borderWidth="025"
                      >
                        <InlineGrid columns={{ xs: 2, sm: 4 }} gap="200">
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Competitor Profit</Text>
                            <Text variant="headingSm" fontWeight="bold" tone={editCompCalc.netProfit > 0 ? "success" : "critical"} as="span">
                              ${editCompCalc.netProfit.toFixed(2)}
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Competitor Margin</Text>
                            <Text variant="headingSm" fontWeight="bold" as="span">
                              {editCompCalc.netMarginPercent}%
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Profit Edge (You vs Them)</Text>
                            <Text variant="headingSm" fontWeight="bold" tone={editCompCalc.profitEdge >= 0 ? "success" : "critical"} as="span">
                              {editCompCalc.profitEdge >= 0 ? `+$${editCompCalc.profitEdge.toFixed(2)}` : `-$${Math.abs(editCompCalc.profitEdge).toFixed(2)}`}
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text variant="bodyXs" tone="subdued" as="span">Margin Advantage</Text>
                            <Text variant="headingSm" fontWeight="bold" tone={editCompCalc.marginDiff >= 0 ? "success" : "critical"} as="span">
                              {editCompCalc.marginDiff >= 0 ? `+${editCompCalc.marginDiff.toFixed(1)}%` : `${editCompCalc.marginDiff.toFixed(1)}%`}
                            </Text>
                          </BlockStack>
                        </InlineGrid>
                      </Box>

                      {/* Competitor Product Identity */}
                      <Text variant="headingSm" as="h4">Competitor Target Information</Text>
                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <TextField
                          label="Competitor Store Name"
                          value={editCompetitorData.storeName}
                          onChange={(val) => setEditCompetitorData((prev) => ({ ...prev, storeName: val }))}
                          autoComplete="off"
                          placeholder="e.g. Brand X, Amazon, Own Store"
                        />
                        <TextField
                          label="Competitor Product Title"
                          value={editCompetitorData.compTitle}
                          onChange={(val) => setEditCompetitorData((prev) => ({ ...prev, compTitle: val }))}
                          autoComplete="off"
                          placeholder="e.g. Comparable Silk Dress"
                        />
                      </InlineGrid>

                      {/* Competitor Cost & Economics inputs */}
                      <Text variant="headingSm" as="h4">Competitor Unit Economics</Text>
                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <DollarField
                          label="Competitor Selling Price ($)"
                          value={editCompetitorData.salePrice}
                          onChange={(val) => handleEditCompetitorInputChange("salePrice", val)}
                          error={editCompetitorErrors.salePrice}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Est. Supplier COGS ($)"
                          value={editCompetitorData.cogs}
                          onChange={(val) => handleEditCompetitorInputChange("cogs", val)}
                          error={editCompetitorErrors.cogs}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Est. Shipping Cost ($)"
                          value={editCompetitorData.shippingCost}
                          onChange={(val) => handleEditCompetitorInputChange("shippingCost", val)}
                          error={editCompetitorErrors.shippingCost}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Est. Ad Spend CAC ($)"
                          value={editCompetitorData.adSpendPerUnit}
                          onChange={(val) => handleEditCompetitorInputChange("adSpendPerUnit", val)}
                          error={editCompetitorErrors.adSpendPerUnit}
                          autoComplete="off"
                          prefix="$"
                        />
                        <DollarField
                          label="Est. Discount Deduction ($)"
                          value={editCompetitorData.discountPerUnit}
                          onChange={(val) => handleEditCompetitorInputChange("discountPerUnit", val)}
                          error={editCompetitorErrors.discountPerUnit}
                          autoComplete="off"
                          prefix="$"
                        />
                        <InlineGrid columns={2} gap="200">
                          <PercentageRateField
                            label="Return Rate (%)"
                            step={0.1}
                            value={editCompetitorData.returnRate}
                            onChange={(val) => handleEditCompetitorInputChange("returnRate", val)}
                            error={editCompetitorErrors.returnRate}
                            helpText="e.g. 5 for 5%"
                          />
                          <DollarField
                            label="Return Cost ($)"
                            value={editCompetitorData.returnCostPerUnit}
                            onChange={(val) => handleEditCompetitorInputChange("returnCostPerUnit", val)}
                            error={editCompetitorErrors.returnCostPerUnit}
                            autoComplete="off"
                            prefix="$"
                          />
                        </InlineGrid>
                        <InlineGrid columns={2} gap="200">
                          <PercentageRateField
                            label="Payment Gateway Rate (%)"
                            step={0.1}
                            value={editCompetitorData.paymentGatewayRate}
                            onChange={(val) => handleEditCompetitorInputChange("paymentGatewayRate", val)}
                            error={editCompetitorErrors.paymentGatewayRate}
                            helpText="e.g. 2.9 for 2.9%"
                          />
                          <DollarField
                            label="Payment Gateway Fixed ($)"
                            step="0.01"
                            value={editCompetitorData.paymentGatewayFixed}
                            onChange={(val) => handleEditCompetitorInputChange("paymentGatewayFixed", val)}
                            error={editCompetitorErrors.paymentGatewayFixed}
                            autoComplete="off"
                            prefix="$"
                          />
                        </InlineGrid>
                      </InlineGrid>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>


            {/* 6. DELETE COMPETITOR BENCHMARK CONFIRMATION MODAL */}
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
                  {deleteCompetitorItem && (
                    <BlockStack gap="300">
                      <Text variant="bodyMd" as="p">
                        Are you sure you want to remove the competitor benchmark comparison for:
                      </Text>
                      <Box
                        padding="300"
                        borderRadius="200"
                        background="bg-surface-secondary"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack gap="200" blockAlign="center">
                          <Thumbnail
                            size="small"
                            source={deleteCompetitorItem.imageUrl || ProductIcon}
                            alt={deleteCompetitorItem.title}
                          />
                          <BlockStack gap="050">
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              {deleteCompetitorItem.title}
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="span">
                              Benchmark: {deleteCompetitorItem.competitor?.storeName || "Competitor Store"} • {deleteCompetitorItem.competitor?.title || "Competitor Product"} (${(deleteCompetitorItem.competitor?.salePrice || 0).toFixed(2)})
                            </Text>
                          </BlockStack>
                        </InlineStack>
                      </Box>
                      <Text variant="bodySm" tone="subdued" as="p">
                        This will remove the competitor benchmark from your list while preserving your primary product&apos;s cost profile.
                      </Text>
                    </BlockStack>
                  )}
                </Box>
              </Modal.Section>
            </Modal>


            {/* 7. VIEW CALCULATION BREAKDOWN MODAL */}
            <Modal
              open={Boolean(viewCalcModalData)}
              onClose={() => setViewCalcModalData(null)}
              title={
                viewCalcModalData?.type === "merchant"
                  ? `Profit Calculation: ${viewCalcModalData?.item?.title || "Product"}`
                  : `Competitor Calculation: ${viewCalcModalData?.item?.competitor?.title || viewCalcModalData?.item?.title || "Product"}`
              }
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
                    if (type === "merchant") {
                      const price = Number(item.salePrice || 0);
                      const cogs = Number(item.cogs || 0);
                      const shipping = Number(item.shippingCost || 0);
                      const gwRate = Number(item.paymentGatewayRate ?? 0.029);
                      const gwFixed = Number(item.paymentGatewayFixed ?? 0.30);
                      const gatewayFee = Number(
                        (item.gatewayFee !== undefined ? item.gatewayFee : price * gwRate + gwFixed).toFixed(2)
                      );
                      const ads = Number(item.adSpendPerUnit || 0);
                      const discount = Number(item.discountPerUnit || 0);
                      const returnLoss = Number(item.amortizedReturnLoss || 0);
                      const totalDeductions = Number(
                        (item.totalDeductions !== undefined
                          ? item.totalDeductions
                          : cogs + shipping + gatewayFee + ads + discount + returnLoss
                        ).toFixed(2)
                      );
                      const netProfit = Number(
                        (item.netProfit !== undefined ? item.netProfit : price - totalDeductions).toFixed(2)
                      );
                      const margin = Number(
                        (item.netMarginPercent !== undefined
                          ? item.netMarginPercent
                          : price > 0
                            ? (netProfit / price) * 100
                            : 0
                        ).toFixed(1)
                      );

                      return (
                        <BlockStack gap="400">
                          <InlineStack gap="300" blockAlign="center">
                            <Thumbnail size="small" source={item.imageUrl || ProductIcon} alt={item.title} />
                            <BlockStack gap="050">
                              <Text variant="bodyMd" fontWeight="bold">{item.title}</Text>
                              <Text variant="bodyXs" tone="subdued">SKU: {item.sku || "N/A"} • Merchant Own Store</Text>
                            </BlockStack>
                          </InlineStack>

                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="200">
                              <Text variant="bodySm" fontWeight="bold">Step-by-Step Unit Calculation</Text>
                              <Divider />
                              <InlineStack align="space-between">
                                <Text variant="bodySm">1. Selling Price</Text>
                                <Text variant="bodySm" fontWeight="semibold">${price.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">2. Product Cost (COGS)</Text>
                                <Text variant="bodySm" tone="critical">-${cogs.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">3. Shipping Cost</Text>
                                <Text variant="bodySm" tone="critical">-${shipping.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">4. Payment Gateway Fee ({(gwRate * 100).toFixed(1)}% + ${gwFixed.toFixed(2)})</Text>
                                <Text variant="bodySm" tone="critical">-${gatewayFee.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">5. Ad Spend (CAC)</Text>
                                <Text variant="bodySm" tone="critical">-${ads.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">6. Discount Applied</Text>
                                <Text variant="bodySm" tone="critical">-${discount.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">7. Amortized Return Loss</Text>
                                <Text variant="bodySm" tone="critical">-${returnLoss.toFixed(2)}</Text>
                              </InlineStack>
                              <Divider />
                              <InlineStack align="space-between">
                                <Text variant="bodySm" fontWeight="semibold">Total Deductions</Text>
                                <Text variant="bodySm" fontWeight="semibold" tone="critical">-${totalDeductions.toFixed(2)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyMd" fontWeight="bold" tone={netProfit > 0 ? "success" : "critical"}>
                                  Net Profit (${price.toFixed(2)} − ${totalDeductions.toFixed(2)})
                                </Text>
                                <Text variant="bodyMd" fontWeight="bold" tone={netProfit > 0 ? "success" : "critical"}>
                                  ${netProfit.toFixed(2)} ({margin}%)
                                </Text>
                              </InlineStack>
                            </BlockStack>
                          </Box>
                        </BlockStack>
                      );
                    }

                    // Competitor or Comparison Breakdown
                    const comp = item.competitor || {};
                    const compPrice = Number(comp.salePrice || 0);
                    const compCogs = Number(comp.cogs || 0);
                    const compShipping = Number(comp.shippingCost || 0);
                    const compAds = Number(comp.adSpendPerUnit || 0);
                    const compGwRate = Number(comp.paymentGatewayRate ?? 0.029);
                    const compGwFixed = Number(comp.paymentGatewayFixed ?? 0.30);
                    const compGateway = Number(
                      (comp.gatewayFee !== undefined ? comp.gatewayFee : compPrice > 0 ? compPrice * compGwRate + compGwFixed : 0).toFixed(2)
                    );
                    const compDeductions = Number(
                      (comp.totalDeductions !== undefined
                        ? comp.totalDeductions
                        : compCogs + compShipping + compAds + compGateway
                      ).toFixed(2)
                    );
                    const compProfit = Number(
                      (comp.netProfit !== undefined ? comp.netProfit : compPrice - compDeductions).toFixed(2)
                    );
                    const compMargin = Number(
                      (comp.netMarginPercent !== undefined
                        ? comp.netMarginPercent
                        : compPrice > 0
                          ? (compProfit / compPrice) * 100
                          : 0
                      ).toFixed(1)
                    );

                    const yourPrice = Number(item.salePrice || 0);
                    const yourProfit = Number(item.netProfit || 0);
                    const yourMargin = Number(item.netMarginPercent || 0);
                    const priceGap = Number((yourPrice - compPrice).toFixed(2));

                    return (
                      <BlockStack gap="400">
                        <BlockStack gap="050">
                          <Text variant="bodyMd" fontWeight="bold">
                            {comp.storeName || "Competitor Store"} - {comp.title || item.title}
                          </Text>
                          <Text variant="bodyXs" tone="subdued">
                            Benchmark for: {item.title} (SKU: {item.sku || "N/A"})
                          </Text>
                        </BlockStack>

                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="200">
                            <Text variant="bodySm" fontWeight="bold">Competitor Unit Calculation</Text>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodySm">1. Competitor Selling Price</Text>
                              <Text variant="bodySm" fontWeight="semibold">${compPrice.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">2. Est. Competitor COGS</Text>
                              <Text variant="bodySm" tone="critical">-${compCogs.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">3. Est. Shipping Cost</Text>
                              <Text variant="bodySm" tone="critical">-${compShipping.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">4. Est. Ad Spend (CAC)</Text>
                              <Text variant="bodySm" tone="critical">-${compAds.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">5. Est. Gateway / Other Deductions</Text>
                              <Text variant="bodySm" tone="critical">-${Math.max(0, compDeductions - compCogs - compShipping - compAds).toFixed(2)}</Text>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodySm" fontWeight="semibold">Total Competitor Deductions</Text>
                              <Text variant="bodySm" fontWeight="semibold" tone="critical">-${compDeductions.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyMd" fontWeight="bold" tone={compProfit > 0 ? "success" : "critical"}>
                                Competitor Net Profit (${compPrice.toFixed(2)} − ${compDeductions.toFixed(2)})
                              </Text>
                              <Text variant="bodyMd" fontWeight="bold" tone={compProfit > 0 ? "success" : "critical"}>
                                ${compProfit.toFixed(2)} ({compMargin}%)
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        </Box>

                        {type === "comparison" && (
                          <Box background="bg-surface-success-subdued" padding="300" borderRadius="200">
                            <BlockStack gap="150">
                              <Text variant="bodySm" fontWeight="bold">Your Store vs. Competitor Comparison</Text>
                              <InlineStack align="space-between">
                                <Text variant="bodySm">Your Store Price / Profit:</Text>
                                <Text variant="bodySm" fontWeight="bold">
                                  ${yourPrice.toFixed(2)} (${yourProfit.toFixed(2)} • {yourMargin}%)
                                </Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodySm">Price Gap (Your Price − Competitor):</Text>
                                <Text variant="bodySm" fontWeight="bold" tone={priceGap <= 0 ? "success" : "caution"}>
                                  {priceGap >= 0 ? `+$${priceGap.toFixed(2)}` : `-$${Math.abs(priceGap).toFixed(2)}`}
                                </Text>
                              </InlineStack>
                            </BlockStack>
                          </Box>
                        )}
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
                    const setActiveRange = isComp ? setCompetitorTimingRange : setMerchantTimingRange;
                    const rangeOpt = TIMING_DURATION_OPTIONS.find((o) => o.value === activeRange) || TIMING_DURATION_OPTIONS[2];
                    const targetProd =
                      isComp && competitorSelectionMode === "own_store" && selectedCompetitorOwnStoreProduct
                        ? selectedCompetitorOwnStoreProduct
                        : selectedProduct;
                    const savedRec = savedProducts.find((p) => getItemKey(p) === getItemKey(targetProd));

                    let rawHistory = isComp
                      ? savedRec?.competitorSavedHistory || []
                      : savedRec?.merchantSavedHistory || [];

                    if (rawHistory.length === 0 && savedRec) {
                      if (isComp && savedRec.competitor && Number(savedRec.competitor.salePrice) > 0) {
                        rawHistory = [
                          {
                            savedAt: savedRec.competitorLastSavedAt || savedRec.updatedAt || savedRec.createdAt || new Date(nowMs).toISOString(),
                            storeName: savedRec.competitor.storeName || "",
                            title: savedRec.competitor.title || "",
                            salePrice: Number(savedRec.competitor.salePrice || 0),
                            totalDeductions: Number(savedRec.competitor.totalDeductions || 0),
                            netProfit: Math.max(0, Number(savedRec.competitor.netProfit || 0)),
                            netMarginPercent: Math.max(0, Number(savedRec.competitor.netMarginPercent || 0)),
                            status: savedRec.competitor.status || "healthy",
                          },
                        ];
                      } else if (!isComp && Number(savedRec.salePrice) > 0) {
                        rawHistory = [
                          {
                            savedAt: savedRec.merchantLastSavedAt || savedRec.updatedAt || savedRec.createdAt || new Date(nowMs).toISOString(),
                            salePrice: Number(savedRec.salePrice || 0),
                            totalDeductions: Number(savedRec.totalDeductions || 0),
                            netProfit: Math.max(0, Number(savedRec.netProfit || 0)),
                            netMarginPercent: Math.max(0, Number(savedRec.netMarginPercent || 0)),
                            status: savedRec.status || "healthy",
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
                        ? savedRec?.competitorTimingSessions || []
                        : savedRec?.merchantTimingSessions || []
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
                                </BlockStack>
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" tone="subdued" as="p">End Time (Marked Over)</Text>
                                  <Text variant="bodySm" fontWeight="semibold" as="p">
                                    {formatSavedDateTime(latestSession.endTime)}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Profit: ${Number(latestSession.endProfit || 0).toFixed(2)} ({Number(latestSession.endMargin || 0).toFixed(1)}%)
                                  </Text>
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
                              Showing saved {isComp ? "competitor" : "merchant"} profit & margin snapshots for:{" "}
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
                              No saved snapshots recorded in this time duration yet. Click &quot;
                              {isComp ? "Save Competitor Product Profile" : "Save Profile"}&quot; to start tracking profit and margin over time.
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

          </>
        )}
      </Box>
    </Page>
  );
}
