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
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageRateField from "../components/PercentageRateField";
import DollarField from "../components/DollarField";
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
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  let shopifyCollections = [];
  let shopifyProducts = [];

  try {
    const response = await admin.graphql(
      `#graphql
      query getStoreCatalogForHiddenCosts {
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
                inventoryQuantity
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

  // Fetch stored cost profiles from MongoDB backend (products saved in AI Profit Calculator)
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

  // Fetch summary and stored settings from backend
  let backendSummary = null;
  try {
    const res = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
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
  const merchantSaved = savedProductsInitial.filter((p) => !p.isCompetitorOnly);

  const merchantCatalog = merchantSaved.map((sp) => {
    const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
    const matchedVariant =
      matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
      matchedShopify?.variants?.nodes?.[0];
    const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
    const imageUrl = sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "";
    const rawVariantTitle = matchedVariant?.title || "";
    const variantTitle =
      sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

    const salePrice = Number(sp.salePrice || 50.0);
    const cogs = Number(sp.cogs || 18.0);
    const rawStockOnHand = matchedVariant?.inventoryQuantity ?? sp.inventoryQuantity;
    const parsedStockOnHand = Number(rawStockOnHand);
    const stockOnHand =
      rawStockOnHand !== undefined &&
        rawStockOnHand !== null &&
        rawStockOnHand !== "" &&
        Number.isFinite(parsedStockOnHand)
        ? parsedStockOnHand
        : null;

    // Start from the exact ending Net Profit in AI Profit Calculator, then deduct Hidden Cost Drain
    const override = backendSummary?.settings?.skuOverrides?.find((o) => o.productId === sp.productId);

    const baseShipping = Number(sp.shippingCost ?? 0);
    const paymentGatewayRate = Number(sp.paymentGatewayRate ?? 0.029);
    const paymentGatewayFixed = Number(sp.paymentGatewayFixed ?? 0.30);
    const gatewayFee =
      sp.gatewayFee !== undefined && !isNaN(Number(sp.gatewayFee))
        ? Number(sp.gatewayFee)
        : Number(((salePrice * paymentGatewayRate) + paymentGatewayFixed).toFixed(2));
    const adSpend = Number(sp.adSpendPerUnit ?? 0);
    const discount = Number(sp.discountPerUnit ?? 0);
    const returnRate = Number(sp.returnRate ?? 0.05);
    const returnCostPerUnit = Number(sp.returnCostPerUnit ?? 15);
    const returnLoss =
      sp.amortizedReturnLoss !== undefined && !isNaN(Number(sp.amortizedReturnLoss))
        ? Number(sp.amortizedReturnLoss)
        : Number((returnRate * returnCostPerUnit).toFixed(2));

    // AI Profit Calculator Ending Net Profit (Starting Point for Hidden Cost Detector)
    const aiCalcDeductions = Number((cogs + baseShipping + gatewayFee + adSpend + discount + returnLoss).toFixed(2));
    const apparentProfit = Number((salePrice - aiCalcDeductions).toFixed(2));
    const apparentMarginPercent = salePrice > 0 ? Number(((apparentProfit / salePrice) * 100).toFixed(1)) : 0;

    // Hidden Cost Drain (Packaging, Handling Labor, and any Extra Carrier Deficit)
    const packagingCost = Number(override?.packagingCost ?? backendSummary?.settings?.defaultPackagingCost ?? 1.80);
    const handlingLabor = Number(override?.handlingLabor ?? backendSummary?.settings?.defaultHandlingLabor ?? 1.20);
    const carrierDeficit = Number(override?.carrierDeficit ?? 0);

    const totalHiddenCost = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
    const trueNetProfit = Number((apparentProfit - totalHiddenCost).toFixed(2));
    const trueMarginPercent = salePrice > 0 ? Number(((trueNetProfit / salePrice) * 100).toFixed(1)) : 0;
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
      const compId = comp.competitorId || `comp-${idx + 1}`;
      const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
      const collectionIds = sp.collectionIds || matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
      const imageUrl = comp.imageUrl || sp.imageUrl || matchedShopify?.featuredImage?.url || "";

      const salePrice = Number(comp.salePrice ?? 0);
      const cogs = Number(comp.cogs ?? 0);

      // Check for competitor override in hidden cost settings (specific to this competitorId first, then product fallback)
      const override =
        backendSummary?.settings?.skuOverrides?.find(
          (o) => o.productId === `comp-${sp.productId}-${compId}`
        ) ||
        backendSummary?.settings?.skuOverrides?.find(
          (o) => o.productId === `comp-${sp.productId}` || o.productId === sp.productId
        );

      const baseShipping = Number(comp.shippingCost ?? 0);
      const paymentGatewayRate = Number(
        comp.paymentGatewayRate ?? backendSummary?.settings?.defaultGatewayRate ?? 0.029
      );
      const paymentGatewayFixed = Number(
        comp.paymentGatewayFixed ?? backendSummary?.settings?.defaultGatewayFixed ?? 0.30
      );
      const gatewayFee =
        comp.gatewayFee !== undefined && !isNaN(Number(comp.gatewayFee))
          ? Number(comp.gatewayFee)
          : Number(((salePrice * paymentGatewayRate) + paymentGatewayFixed).toFixed(2));
      const adSpend = Number(comp.adSpendPerUnit ?? 0);
      const discount = Number(comp.discountPerUnit ?? 0);
      const returnRate = Number(
        comp.returnRate ?? backendSummary?.settings?.defaultReturnRate ?? 0.05
      );
      const returnCostPerUnit = Number(
        comp.returnCostPerUnit ?? backendSummary?.settings?.defaultReturnProcessingCost ?? 15
      );
      const returnLoss =
        comp.returnLoss !== undefined && !isNaN(Number(comp.returnLoss))
          ? Number(comp.returnLoss)
          : Number((returnRate * returnCostPerUnit).toFixed(2));

      // AI Profit Calculator Ending Net Profit (Starting Point for Hidden Cost Detector)
      const aiCalcDeductions = Number((cogs + baseShipping + gatewayFee + adSpend + discount + returnLoss).toFixed(2));
      const apparentProfit = Number((salePrice - aiCalcDeductions).toFixed(2));
      const apparentMarginPercent = salePrice > 0 ? Number(((apparentProfit / salePrice) * 100).toFixed(1)) : 0;

      // Hidden Cost Drain (Packaging, Handling Labor, and any Extra Carrier Deficit)
      const packagingCost = Number(override?.packagingCost ?? backendSummary?.settings?.defaultPackagingCost ?? 1.80);
      const handlingLabor = Number(override?.handlingLabor ?? backendSummary?.settings?.defaultHandlingLabor ?? 1.20);
      const carrierDeficit = Number(override?.carrierDeficit ?? 0);

      const totalHiddenCost = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
      const trueNetProfit = Number((apparentProfit - totalHiddenCost).toFixed(2));
      const trueMarginPercent = salePrice > 0 ? Number(((trueNetProfit / salePrice) * 100).toFixed(1)) : 0;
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

  return {
    shop,
    collections: shopifyCollections,
    shopifyProducts,
    catalog: merchantCatalog,
    merchantCatalog,
    competitorCatalog,
    backendSummary,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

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
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/settings`, {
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
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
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
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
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
      await fetch(
        `${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&target=all`,
        { method: "DELETE" }
      );
      await fetch(
        `${BACKEND_URL}/api/hidden-costs/sku-override?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}`,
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
      await fetch(
        `${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}&variantId=${encodeURIComponent(variantId)}&target=competitor&competitorId=${encodeURIComponent(competitorId)}`,
        { method: "DELETE" }
      );
      await fetch(
        `${BACKEND_URL}/api/hidden-costs/sku-override?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(overrideKey)}`,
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
      await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOverride),
      });
      await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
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
      await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOverride),
      });
      await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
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
      await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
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
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/settings`, {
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
  const { collections, merchantCatalog = [], competitorCatalog = [], backendSummary } = useLoaderData();
  const fetcher = useFetcher();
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
  // 0 = Section 1: Merchant Own Store Products (Merchant Calculation)
  // 1 = Section 2: Competitor Store Products (Competitor Calculation)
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
  const [deleteMerchantModalOpen, setDeleteMerchantModalOpen] = useState(false);
  const [deleteMerchantItem, setDeleteMerchantItem] = useState(null);

  // Section 2: Competitor Edit & Delete State
  const [editCompetitorModalOpen, setEditCompetitorModalOpen] = useState(false);
  const [editCompetitorData, setEditCompetitorData] = useState(null);
  const [deleteCompetitorModalOpen, setDeleteCompetitorModalOpen] = useState(false);
  const [deleteCompetitorItem, setDeleteCompetitorItem] = useState(null);

  // Live calculation inside Merchant Edit Modal
  const editMerchantCalc = useMemo(() => {
    if (!editMerchantData) return null;
    const price = Math.max(0, parseFloat(editMerchantData.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(editMerchantData.cogs) || 0);
    const baseShipping = Math.max(0, parseFloat(editMerchantData.shippingCost) || 0);
    const pkg = Math.max(0, parseFloat(editMerchantData.packagingCost) || 0);
    const labor = Math.max(0, parseFloat(editMerchantData.handlingLabor) || 0);
    const deficit = Math.max(0, parseFloat(editMerchantData.carrierDeficit) || 0);
    const gwRate = parseFloat(editMerchantData.gatewayRate) || 0.029;
    const gwFixed = parseFloat(editMerchantData.gatewayFixed) || 0.30;
    const ads = Math.max(0, parseFloat(editMerchantData.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(editMerchantData.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(editMerchantData.returnRate) || 0.06);
    const retCost = Math.max(0, parseFloat(editMerchantData.returnCost) || 15);

    const gatewayFee = Number((price > 0 ? price * gwRate + gwFixed : 0).toFixed(2));
    const returnLoss = Number((retRate * retCost).toFixed(2));
    const apparentProfit = Number((price - cogs - baseShipping - gatewayFee - ads - discount - returnLoss).toFixed(2));
    const apparentMarginPercent = price > 0 ? Number(((apparentProfit / price) * 100).toFixed(1)) : 0;
    const totalHidden = Number((pkg + labor + deficit).toFixed(2));
    const trueNetProfit = Number((apparentProfit - totalHidden).toFixed(2));
    const trueMarginPercent = price > 0 ? Number(((trueNetProfit / price) * 100).toFixed(1)) : 0;
    const hiddenRatio = price > 0 ? Number(((totalHidden / price) * 100).toFixed(1)) : 0;

    let riskLevel = "low";
    if (trueNetProfit <= 0 || hiddenRatio > 25) {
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
      trueNetProfit,
      trueMarginPercent,
      hiddenRatio,
      riskLevel,
    };
  }, [editMerchantData]);

  // Live calculation inside Competitor Edit Modal
  const editCompetitorCalc = useMemo(() => {
    if (!editCompetitorData) return null;
    const price = Math.max(0, parseFloat(editCompetitorData.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(editCompetitorData.cogs) || 0);
    const baseShipping = Math.max(0, parseFloat(editCompetitorData.shippingCost) || 0);
    const pkg = Math.max(0, parseFloat(editCompetitorData.packagingCost) || 0);
    const labor = Math.max(0, parseFloat(editCompetitorData.handlingLabor) || 0);
    const deficit = Math.max(0, parseFloat(editCompetitorData.carrierDeficit) || 0);
    const gwRate = parseFloat(editCompetitorData.gatewayRate) || 0.029;
    const gwFixed = parseFloat(editCompetitorData.gatewayFixed) || 0.30;
    const ads = Math.max(0, parseFloat(editCompetitorData.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(editCompetitorData.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(editCompetitorData.returnRate) || 0.06);
    const retCost = Math.max(0, parseFloat(editCompetitorData.returnCost) || 15);

    const gatewayFee = Number((price > 0 ? price * gwRate + gwFixed : 0).toFixed(2));
    const returnLoss = Number((retRate * retCost).toFixed(2));
    const apparentProfit = Number((price - cogs - baseShipping - gatewayFee - ads - discount - returnLoss).toFixed(2));
    const apparentMarginPercent = price > 0 ? Number(((apparentProfit / price) * 100).toFixed(1)) : 0;
    const totalHidden = Number((pkg + labor + deficit).toFixed(2));
    const trueNetProfit = Number((apparentProfit - totalHidden).toFixed(2));
    const trueMarginPercent = price > 0 ? Number(((trueNetProfit / price) * 100).toFixed(1)) : 0;
    const hiddenRatio = price > 0 ? Number(((totalHidden / price) * 100).toFixed(1)) : 0;

    let riskLevel = "low";
    if (trueNetProfit <= 0 || hiddenRatio > 25) {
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
      trueNetProfit,
      trueMarginPercent,
      hiddenRatio,
      riskLevel,
    };
  }, [editCompetitorData]);

  // Handlers for Merchant Edit & Delete
  const handleOpenEditMerchant = (p) => {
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

        const baseShipping = Number(baseShippingVal ?? 0);
        const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
        const returnLoss = retRate * retFee;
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

      const merchantPagination = usePagination(filteredCatalog);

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

        const baseShipping = Number(baseShippingVal ?? 0);
        const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
        const returnLoss = retRate * retFee;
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

      const competitorPagination = usePagination(filteredCompetitorCatalog);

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
                    ? "—"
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
              <div role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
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
              </div>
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
                      <InlineStack gap="150" blockAlign="center">
                        <Badge tone="attention">{c.competitorStore}</Badge>
                        <Text variant="bodyMd" fontWeight="bold" as="span">
                          {c.title}
                        </Text>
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
                <div role="presentation" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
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
                    </InlineStack>
                  </BlockStack>
                </div>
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
                          <Text variant="bodyMd" fontWeight="bold" as="span">
                            {c.title}
                          </Text>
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

            return (
            <Page
              title="MarginPilot AI — Hidden Cost Detector"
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
                  onAction: () => navigate("/app"),
                },
                {
                  content: "Competitor Intelligence",
                  icon: StoreIcon,
                  onAction: () => navigate("/app/competitor-price-intelligence"),
                },
              ]}
            >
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

                    {/* 1. TOP AUDIT 4-BOX KPI SUMMARY BAR (Dynamically reflective of active section) */}
                    <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                      <Card>
                        <BlockStack gap="100">
                          <Text variant="headingXs" as="h6" tone="subdued">
                            {selectedSectionTab === 0 ? "TOTAL HIDDEN DRAIN (OWN STORE)" : "TOTAL COMPETITOR HIDDEN DRAIN"}
                          </Text>
                          <Text variant="heading2xl" as="p" tone="critical">
                            ${selectedSectionTab === 0
                              ? summaryMetrics.totalHiddenDrain.toFixed(2)
                              : competitorSummaryMetrics.totalHiddenDrain.toFixed(2)}
                          </Text>
                          <Text variant="bodyXs" as="p" tone="subdued">
                            {selectedSectionTab === 0
                              ? `Eats ${summaryMetrics.profitErosion}% of apparent profit across ${summaryMetrics.totalCatalog} saved SKUs`
                              : `Eats ${competitorSummaryMetrics.profitErosion}% of apparent profit across ${competitorSummaryMetrics.totalCatalog} competitor SKUs`}
                          </Text>
                        </BlockStack>
                      </Card>

                      <Card>
                        <BlockStack gap="100">
                          <Text variant="headingXs" as="h6" tone="subdued">
                            {selectedSectionTab === 0 ? "REPORTED VS TRUE MARGIN" : "COMPETITOR APPARENT VS TRUE MARGIN"}
                          </Text>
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
                        </BlockStack>
                      </Card>

                      <Card>
                        <BlockStack gap="100">
                          <Text variant="headingXs" as="h6" tone="subdued">
                            {selectedSectionTab === 0 ? "CRITICAL LEAKAGE SKUS" : "CRITICAL LEAKAGE COMPETITORS"}
                          </Text>
                          <Text variant="heading2xl" as="p" tone="critical">
                            {selectedSectionTab === 0 ? summaryMetrics.criticalCount : competitorSummaryMetrics.criticalCount}
                          </Text>
                          <Text variant="bodyXs" as="p" tone="subdued">
                            {selectedSectionTab === 0
                              ? ">25% hidden drain or negative true profit"
                              : ">25% hidden drain or losing money on rival stores"}
                          </Text>
                        </BlockStack>
                      </Card>

                      <Card>
                        <BlockStack gap="100">
                          <Text variant="headingXs" as="h6" tone="subdued">
                            {selectedSectionTab === 0 ? "LARGEST DRAIN CULPRIT" : "LARGEST COMPETITOR DRAIN"}
                          </Text>
                          <Text variant="headingLg" as="p" tone="highlight">
                            {selectedSectionTab === 0 ? summaryMetrics.largestCulprit : competitorSummaryMetrics.largestCulprit}
                          </Text>
                          <Text variant="bodyXs" as="p" tone="subdued">
                            {selectedSectionTab === 0
                              ? "Dominant hidden cost category in store"
                              : "Dominant operational cost category in competitor models"}
                          </Text>
                        </BlockStack>
                      </Card>
                    </InlineGrid>

                    {/* 2. SECTION SWITCHER (Set directly in between the 4 boxes and the Competitor Market Reality / Margin Illusion section) */}
                    <Card padding="0">
                      <Tabs
                        tabs={[
                          {
                            id: "merchant-section",
                            content: "Section 1: Merchant Own Store Products",
                            accessibilityLabel: "Merchant Own Store Products (Merchant Calculation)",
                            badge: merchantList.length ? String(merchantList.length) : undefined,
                            panelID: "merchant-section-panel",
                          },
                          {
                            id: "competitor-section",
                            content: "Section 2: Competitor Store Products",
                            accessibilityLabel: "Competitor Store Products (Competitor Calculation)",
                            badge: competitorList.length ? String(competitorList.length) : undefined,
                            panelID: "competitor-section-panel",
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
                        {/* CORE VALUE CARD: THE WORKED EXAMPLE FROM SPECIFICATION SECTION 3 */}
                        <Card>
                          <BlockStack gap="300">
                            <InlineStack align="space-between" blockAlign="center" wrap>
                              <Text variant="headingSm" as="h4">
                                The Margin Illusion: Where Does the Profit Actually Go?
                              </Text>
                              <Badge tone="magic">Spec Worked Example ($50 Sale Price)</Badge>
                            </InlineStack>

                            <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                              <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    1. SHOPIFY REPORT (WHAT YOU SEE)
                                  </Text>
                                  <Text variant="bodySm" as="p">Sale Price: <strong>$50.00</strong></Text>
                                  <Text variant="bodySm" as="p">Less Product Cost (COGS): <strong>-$18.00</strong></Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingSm" as="span">Apparent Profit:</Text>
                                    <Text variant="headingSm" tone="info" as="span">$32.00 (64% Gross)</Text>
                                  </InlineStack>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Standard sales reports make this product look highly profitable.
                                  </Text>
                                </BlockStack>

                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    2. HIDDEN COSTS (WHAT IS HIDDEN)
                                  </Text>
                                  <Text variant="bodyXs" as="p">• Shipping deficit (carrier vs charged): <strong>-$9.50</strong></Text>
                                  <Text variant="bodyXs" as="p">• Payment transaction fees: <strong>-$1.75</strong></Text>
                                  <Text variant="bodyXs" as="p">• Packaging & handling labor: <strong>-$3.00</strong></Text>
                                  <Text variant="bodyXs" as="p">• Advertising CAC expense: <strong>-$12.00</strong></Text>
                                  <Text variant="bodyXs" as="p">• Promo discounts & returns: <strong>-$2.75</strong></Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingSm" as="span">Total Hidden Leak:</Text>
                                    <Text variant="headingSm" tone="critical" as="span">-$29.00</Text>
                                  </InlineStack>
                                </BlockStack>

                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    3. TRUE NET PROFIT (WHAT YOU KEEP)
                                  </Text>
                                  <Text variant="bodySm" tone="subdued" as="p">Apparent Profit: $32.00</Text>
                                  <Text variant="bodySm" tone="critical" as="p">Less Hidden Costs: -$29.00</Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingLg" as="span" fontWeight="bold">True Net Profit:</Text>
                                    <Text variant="headingLg" tone="critical" as="span" fontWeight="bold">$3.00 (6% Net)</Text>
                                  </InlineStack>
                                  <Box background="bg-surface-critical" padding="200" borderRadius="100">
                                    <Text variant="bodyXs" tone="critical" as="p" fontWeight="semibold">
                                      $29.00 Hidden Profit Gap (90.6% of apparent profit evaporated!)
                                    </Text>
                                  </Box>
                                </BlockStack>
                              </InlineGrid>
                            </Box>
                          </BlockStack>
                        </Card>

                        {/* INTERACTIVE SKU HIDDEN COST INSPECTOR & SIMULATOR (Merchant) */}
                        <div id="merchant-inspector-card">
                          <Card>
                            <BlockStack gap="400">
                              <InlineStack align="space-between" blockAlign="center" wrap>
                                <BlockStack gap="100">
                                  <Text variant="headingMd" as="h2">
                                    Merchant SKU Hidden Cost Inspector & Fee Breakdown
                                  </Text>
                                  <Text variant="bodySm" tone="subdued" as="p">
                                    Inspect the invisible cost footprint for any saved product in your store based on Merchant Own Store Calculation.
                                  </Text>
                                </BlockStack>
                              </InlineStack>

                              {merchantList.length === 0 || !selectedProduct?.productId ? (
                                <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                                  <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                    <Text variant="bodyMd" tone="subdued" as="p">
                                      No saved products available to audit. Please save a product profile in the AI Profit Calculator first.
                                    </Text>
                                    <Button variant="primary" size="slim" url="/app">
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
                        </div>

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
                        {/* COMPETITOR ARBITRAGE & HIDDEN DRAIN REALITY CARD */}
                        <Card>
                          <BlockStack gap="300">
                            <InlineStack align="space-between" blockAlign="center" wrap>
                              <Text variant="headingSm" as="h4">
                                Competitor Market Reality: Are Rivals Truly Profitable at Lower Prices?
                              </Text>
                              <Badge tone="magic">Competitor Hidden Drain Analysis</Badge>
                            </InlineStack>

                            <Box background="bg-surface-secondary" padding="400" borderRadius="200" borderColor="border-secondary" borderWidth="025">
                              <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    1. COMPETITOR LISTING (WHAT THEY ADVERTISE)
                                  </Text>
                                  <Text variant="bodySm" as="p">Competitor Retail Price: <strong>${(competitorCalc.price || 48).toFixed(2)}</strong></Text>
                                  <Text variant="bodySm" as="p">Estimated COGS: <strong>-${(competitorCalc.cogs || 17).toFixed(2)}</strong></Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingSm" as="span">Apparent Rival Profit:</Text>
                                    <Text variant="headingSm" tone="info" as="span">${(competitorCalc.apparentProfit || 31).toFixed(2)} ({competitorCalc.apparentMarginPercent}%)</Text>
                                  </InlineStack>
                                  <Text variant="bodyXs" tone="subdued" as="p">
                                    Competitors might price undercut you, giving the false illusion of high profitability.
                                  </Text>
                                </BlockStack>

                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    2. COMPETITOR INVISIBLE DRAIN
                                  </Text>
                                  <Text variant="bodyXs" as="p">• Carrier fulfillment deficit: <strong>-${competitorCalc.shipDeficit.toFixed(2)}</strong></Text>
                                  <Text variant="bodyXs" as="p">• Platform & gateway processing: <strong>-${competitorCalc.gatewayFee.toFixed(2)}</strong></Text>
                                  <Text variant="bodyXs" as="p">• Packaging & handling: <strong>-${competitorCalc.packagingAndHandling.toFixed(2)}</strong></Text>
                                  <Text variant="bodyXs" as="p">• Customer acquisition (CAC): <strong>-${competitorCalc.adSpend.toFixed(2)}</strong></Text>
                                  <Text variant="bodyXs" as="p">• Restocking & return attrition: <strong>-${competitorCalc.returnLoss.toFixed(2)}</strong></Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingSm" as="span">Total Hidden Leak:</Text>
                                    <Text variant="headingSm" tone="critical" as="span">-${competitorCalc.totalHidden.toFixed(2)}</Text>
                                  </InlineStack>
                                </BlockStack>

                                <BlockStack gap="100">
                                  <Text variant="headingXs" tone="subdued" as="h6">
                                    3. TRUE COMPETITOR NET PROFIT
                                  </Text>
                                  <Text variant="bodySm" tone="subdued" as="p">Apparent Profit: ${(competitorCalc.apparentProfit || 31).toFixed(2)}</Text>
                                  <Text variant="bodySm" tone="critical" as="p">Less Loaded Hidden Costs: -${competitorCalc.totalHidden.toFixed(2)}</Text>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="headingLg" as="span" fontWeight="bold">Rival Real Net:</Text>
                                    <Text variant="headingLg" tone={competitorCalc.trueProfit > 0 ? "success" : "critical"} as="span" fontWeight="bold">
                                      ${competitorCalc.trueProfit.toFixed(2)} ({competitorCalc.trueMargin}% Net)
                                    </Text>
                                  </InlineStack>
                                  <Box background="bg-surface-caution" padding="200" borderRadius="100">
                                    <Text variant="bodyXs" tone="caution" as="p" fontWeight="semibold">
                                      Strategic Insight: Do not blindly price-match rivals who are losing money to hidden operational leakage!
                                    </Text>
                                  </Box>
                                </BlockStack>
                              </InlineGrid>
                            </Box>
                          </BlockStack>
                        </Card>

                        {/* INTERACTIVE COMPETITOR HIDDEN COST INSPECTOR & SIMULATOR */}
                        <div id="competitor-inspector-card">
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
                                  <Button variant="secondary" icon={ArrowRightIcon} onClick={() => navigate("/app")}>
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
                                    <Button variant="primary" size="slim" url="/app">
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
                        </div>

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
                                <Button variant="primary" url="/app">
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
                    </Modal.Section>
                  </Modal>

                  {/* MODAL 4: EDIT MERCHANT HIDDEN COST PROFILE */}
                  <Modal
                    open={editMerchantModalOpen}
                    onClose={() => setEditMerchantModalOpen(false)}
                    title={`Edit Hidden Cost Profile — ${editMerchantData?.title || ""}`}
                    primaryAction={{
                      content: "Save Profile Changes",
                      icon: SaveIcon,
                      onAction: handleSaveEditMerchant,
                    }}
                    secondaryActions={[
                      {
                        content: "Cancel",
                        onAction: () => setEditMerchantModalOpen(false),
                      },
                    ]}
                  >
                    <Modal.Section>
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
                            title={`Status: ${editMerchantCalc.riskLevel.toUpperCase()} — True Net Profit: $${editMerchantCalc.trueNetProfit.toFixed(2)} (${editMerchantCalc.trueMarginPercent}%)`}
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
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, salePrice: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="COGS / Supplier Cost ($)"
                              value={editMerchantData.cogs}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, cogs: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Packaging Material Cost ($)"
                              value={editMerchantData.packagingCost}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, packagingCost: val })}
                              helpText="Box, poly mailer, tape, flyers"
                              autoComplete="off"
                            />
                            <DollarField
                              label="Handling & Fulfillment Labor ($)"
                              value={editMerchantData.handlingLabor}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, handlingLabor: val })}
                              helpText="Staff pick, pack, label labor per unit"
                              autoComplete="off"
                            />
                            <DollarField
                              label="Shipping Gap / Carrier Deficit ($)"
                              value={editMerchantData.carrierDeficit}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, carrierDeficit: val })}
                              helpText="Carrier rate minus shipping collected"
                              autoComplete="off"
                            />
                            <PercentageRateField
                              label="Payment Gateway Rate (%)"
                              value={editMerchantData.gatewayRate}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, gatewayRate: val })}
                              helpText="e.g. 2.9 for 2.9%"
                            />
                            <DollarField
                              label="Payment Gateway Fixed ($)"
                              value={editMerchantData.gatewayFixed}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, gatewayFixed: val })}
                              helpText="Per transaction fee (typically $0.30)"
                              autoComplete="off"
                            />
                            <DollarField
                              label="Ad Spend / CAC Per Unit ($)"
                              value={editMerchantData.adSpendPerUnit}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, adSpendPerUnit: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Discount / Promo Per Unit ($)"
                              value={editMerchantData.discountPerUnit}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, discountPerUnit: val })}
                              autoComplete="off"
                            />
                            <PercentageRateField
                              label="Return Rate (%)"
                              value={editMerchantData.returnRate}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, returnRate: val })}
                              helpText="e.g. 6 for 6%"
                            />
                            <DollarField
                              label="Return Processing Cost ($)"
                              value={editMerchantData.returnCost}
                              onChange={(val) => setEditMerchantData({ ...editMerchantData, returnCost: val })}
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
                    </Modal.Section>
                  </Modal>

                  {/* MODAL 6: EDIT COMPETITOR HIDDEN COST PROFILE */}
                  <Modal
                    open={editCompetitorModalOpen}
                    onClose={() => setEditCompetitorModalOpen(false)}
                    title={`Edit Competitor Profile — ${editCompetitorData?.title || ""}`}
                    primaryAction={{
                      content: "Save Competitor Changes",
                      icon: SaveIcon,
                      onAction: handleSaveEditCompetitor,
                    }}
                    secondaryActions={[
                      {
                        content: "Cancel",
                        onAction: () => setEditCompetitorModalOpen(false),
                      },
                    ]}
                  >
                    <Modal.Section>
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
                            title={`Status: ${editCompetitorCalc.riskLevel.toUpperCase()} — Competitor True Profit: $${editCompetitorCalc.trueNetProfit.toFixed(2)} (${editCompetitorCalc.trueMarginPercent}%)`}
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
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, salePrice: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Estimated COGS ($)"
                              value={editCompetitorData.cogs}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, cogs: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Packaging Material Cost ($)"
                              value={editCompetitorData.packagingCost}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, packagingCost: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Handling Labor ($)"
                              value={editCompetitorData.handlingLabor}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, handlingLabor: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Shipping Gap / Deficit ($)"
                              value={editCompetitorData.carrierDeficit}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, carrierDeficit: val })}
                              autoComplete="off"
                            />
                            <PercentageRateField
                              label="Payment Gateway Rate (%)"
                              value={editCompetitorData.gatewayRate}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, gatewayRate: val })}
                              helpText="e.g. 2.9 for 2.9%"
                            />
                            <DollarField
                              label="Payment Gateway Fixed ($)"
                              value={editCompetitorData.gatewayFixed}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, gatewayFixed: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Ad Spend / CAC Per Unit ($)"
                              value={editCompetitorData.adSpendPerUnit}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, adSpendPerUnit: val })}
                              autoComplete="off"
                            />
                            <DollarField
                              label="Discount / Promo Per Unit ($)"
                              value={editCompetitorData.discountPerUnit}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, discountPerUnit: val })}
                              autoComplete="off"
                            />
                            <PercentageRateField
                              label="Return Rate (%)"
                              value={editCompetitorData.returnRate}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, returnRate: val })}
                              helpText="e.g. 6 for 6%"
                            />
                            <DollarField
                              label="Return Processing Cost ($)"
                              value={editCompetitorData.returnCost}
                              onChange={(val) => setEditCompetitorData({ ...editCompetitorData, returnCost: val })}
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
                    </Modal.Section>
                  </Modal>
                </>
              )}
            </Page>
            );
}
