import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useLoaderData, useNavigate, useFetcher } from "react-router";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  InlineGrid,
  Text,
  Badge,
  Button,
  ButtonGroup,
  Banner,
  Box,
  Divider,
  TextField,
  Select,
  IndexTable,
  Thumbnail,
  Icon,
  Modal,
  Tabs,
  ProgressBar,
  Popover,
  Scrollable,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  ChartDonutIcon,
  DiscountIcon,
  ReturnIcon,
  CreditCardIcon,
  ExportIcon,
  LightbulbIcon,
  AdjustIcon,
  CheckIcon,
  RefreshIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit, applyUnitCap } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import { buildShopifyProductLookup, findShopifyMatch } from "../utils/shopifyProductMatch";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import ListPagination, { usePagination } from "../components/ListPagination";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";

const LEAKAGE_STORAGE_PREFIX = "mp_profit_leakage_overrides_v1_";

function readLocalLeakageOverrides(shop) {
  if (typeof window === "undefined") return { merchant: {}, competitor: {} };
  try {
    const raw = window.localStorage.getItem(`${LEAKAGE_STORAGE_PREFIX}${shop || "default"}`);
    if (!raw) return { merchant: {}, competitor: {} };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && ("merchant" in parsed || "competitor" in parsed)) {
      return {
        merchant: parsed.merchant && typeof parsed.merchant === "object" ? parsed.merchant : {},
        competitor: parsed.competitor && typeof parsed.competitor === "object" ? parsed.competitor : {},
      };
    }
    // Migrate legacy flat map into per-section structure
    const merchant = {};
    const competitor = {};
    Object.keys(parsed || {}).forEach((k) => {
      if (k.startsWith("comp-")) {
        competitor[k] = parsed[k];
      } else {
        merchant[k] = parsed[k];
      }
    });
    return { merchant, competitor };
  } catch {
    return { merchant: {}, competitor: {} };
  }
}

function writeLocalLeakageOverrides(shop, map) {
  if (typeof window === "undefined") return;
  try {
    const payload = {
      merchant: map?.merchant || {},
      competitor: map?.competitor || {},
    };
    window.localStorage.setItem(`${LEAKAGE_STORAGE_PREFIX}${shop || "default"}`, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Sequential Profit Leakage Waterfall:
 * 1. Base & Hidden Costs (AI Profit Calculator + Hidden Cost Detector) are deducted from Sale Price -> Profit After Base Costs
 * 2. Discounting (% of Selling Price) is deducted -> After Discount
 * 3. Transaction Fee ($) is deducted -> After Transaction Fee
 * 4. Customer Return Cost ($) is deducted -> Final Net Profit & Margin
 */
function computeLeakageWaterfall({
  salePrice,
  baseCosts,
  discountPercent,
  transactionFee,
  customerReturnCost,
}) {
  const safePrice = Math.max(0, Number(salePrice || 0));
  const safeBaseCosts = Math.max(0, Number(baseCosts || 0));
  const profitAfterBaseCosts = Number((safePrice - safeBaseCosts).toFixed(2));

  const safeDiscountPct = Math.max(0, Math.min(100, Number(discountPercent || 0)));
  const discountAmount = Number(((safePrice * safeDiscountPct) / 100).toFixed(2));
  const profitAfterDiscount = Number((profitAfterBaseCosts - discountAmount).toFixed(2));

  const safeTransactionFee = Math.max(0, Number(transactionFee || 0));
  const profitAfterTransactionFee = Number((profitAfterDiscount - safeTransactionFee).toFixed(2));

  const safeReturnCost = Math.max(0, Number(customerReturnCost || 0));
  const rawFinalNetProfit = Number((profitAfterTransactionFee - safeReturnCost).toFixed(2));
  const finalNetProfit = Math.max(0, rawFinalNetProfit);

  const totalLeakageDeductions = Number(
    (discountAmount + safeTransactionFee + safeReturnCost).toFixed(2)
  );
  const totalAllCosts = Number((safeBaseCosts + totalLeakageDeductions).toFixed(2));
  const rawNetMarginPercent =
    safePrice > 0 ? Number(((rawFinalNetProfit / safePrice) * 100).toFixed(1)) : 0;
  const netMarginPercent = Math.max(0, rawNetMarginPercent);

  return {
    salePrice: Number(safePrice.toFixed(2)),
    baseCosts: Number(safeBaseCosts.toFixed(2)),
    profitAfterBaseCosts,
    discountPercent: Number(safeDiscountPct.toFixed(1)),
    discountAmount,
    profitAfterDiscount,
    transactionFee: Number(safeTransactionFee.toFixed(2)),
    profitAfterTransactionFee,
    customerReturnCost: Number(safeReturnCost.toFixed(2)),
    rawFinalNetProfit,
    finalNetProfit,
    totalLeakageDeductions,
    totalAllCosts,
    netMarginPercent,
  };
}

function computeAnalyzedProductsList(rawList, sectionSavedLeakage = {}, sectionManualOverrides = {}) {
  const allSaved = sectionSavedLeakage["ALL"] || {};
  const allOverride = sectionManualOverrides["ALL"] || {};

  return (rawList || []).map((raw) => {
    const itemKey = raw.itemKey || raw.variantId || raw.productId;
    const itemSaved = sectionSavedLeakage[itemKey] || {};
    const itemOverride = sectionManualOverrides[itemKey] || {};

    const pickValue = (field) => {
      if (itemOverride[field] !== undefined && String(itemOverride[field]).trim() !== "") return itemOverride[field];
      if (allOverride[field] !== undefined && String(allOverride[field]).trim() !== "") return allOverride[field];
      if (itemSaved[field] !== undefined && String(itemSaved[field]).trim() !== "") return itemSaved[field];
      if (allSaved[field] !== undefined && String(allSaved[field]).trim() !== "") return allSaved[field];
      return undefined;
    };

    const pkgLabor = Number(raw.pkgLabor ?? 0);
    // Combined Total Cost from AI Profit Calculator + Hidden Cost Detector
    const baseCosts = Number(
      (
        Number(raw.cogs || 0) +
        pkgLabor +
        Number(raw.shippingCost || 0) +
        Number(raw.adSpendPerUnit || 0) +
        Number(raw.gatewayFee || 0) +
        Number(raw.discountPerUnit || 0) +
        Number(raw.returnLoss || 0)
      ).toFixed(2)
    );
    const defaultDiscountPct = 0;

    const discPctStr = pickValue("discountPercent");
    const gwStr = pickValue("gatewayFee");
    const retStr = pickValue("returnLoss");

    const discountPercent =
      discPctStr !== undefined && !isNaN(parseFloat(discPctStr))
        ? Math.max(0, Math.min(100, Number(parseFloat(discPctStr).toFixed(1))))
        : defaultDiscountPct;
    const gatewayFee =
      gwStr !== undefined && !isNaN(parseFloat(gwStr))
        ? Math.max(0, Number(parseFloat(gwStr).toFixed(2)))
        : 0;
    const returnLoss =
      retStr !== undefined && !isNaN(parseFloat(retStr))
        ? Math.max(0, Number(parseFloat(retStr).toFixed(2)))
        : 0;

    const waterfall = computeLeakageWaterfall({
      salePrice: raw.salePrice,
      baseCosts,
      discountPercent,
      transactionFee: gatewayFee,
      customerReturnCost: returnLoss,
    });

    const p = {
      ...raw,
      itemKey,
      pkgLabor,
      baseCosts: waterfall.baseCosts,
      profitAfterBaseCosts: waterfall.profitAfterBaseCosts,
      discountPercent: waterfall.discountPercent,
      discountPerUnit: waterfall.discountAmount,
      profitAfterDiscount: waterfall.profitAfterDiscount,
      gatewayFee: waterfall.transactionFee,
      profitAfterTransactionFee: waterfall.profitAfterTransactionFee,
      returnLoss: waterfall.customerReturnCost,
    };
    const grossRevenue = Number((p.salePrice * p.monthlyVolume).toFixed(2));
    const totalDeductions = waterfall.totalAllCosts;
    const netProfit = waterfall.finalNetProfit;
    const netMarginPercent = waterfall.netMarginPercent;

    // Leak amounts (pattern-level combination: discounts + transaction fees + returns)
    const combinedPatternLeak = waterfall.totalLeakageDeductions;
    const monthlyCombinedPatternLeak = Number((combinedPatternLeak * p.monthlyVolume).toFixed(2));
    const isFlaggedNegativeOrMarginal =
      combinedPatternLeak > 0 && (netProfit <= 0 || netMarginPercent < 15);
    const unitTotalLeak = combinedPatternLeak;
    const monthlyDiscountLoss = Number((p.discountPerUnit * p.monthlyVolume).toFixed(2));
    const monthlyFeeLoss = Number((p.gatewayFee * p.monthlyVolume).toFixed(2));
    const monthlyReturnLoss = Number((p.returnLoss * p.monthlyVolume).toFixed(2));
    const monthlyAdLoss = Number((p.adSpendPerUnit * p.monthlyVolume).toFixed(2));
    const monthlyTotalLeak = monthlyCombinedPatternLeak;
    const leakPercentOfPrice = p.salePrice > 0 ? Number(((combinedPatternLeak / p.salePrice) * 100).toFixed(1)) : 0;
    const profitHistory = (raw.merchantSavedHistory || [])
      .filter((snapshot) => Number.isFinite(Number(snapshot.netProfit)))
      .slice(-6)
      .reverse();
    const olderSnapshot = profitHistory[1];
    const latestSnapshot = profitHistory[0];
    const profitTrend =
      olderSnapshot && latestSnapshot
        ? {
          profitChange: Number((Number(latestSnapshot.netProfit) - Number(olderSnapshot.netProfit)).toFixed(2)),
          marginChange: Number(
            (Number(latestSnapshot.netMarginPercent) - Number(olderSnapshot.netMarginPercent)).toFixed(1)
          ),
          snapshots: profitHistory,
        }
        : { profitChange: null, marginChange: null, snapshots: profitHistory };

    // Classify Severity
    let severity = "PROTECTED";
    let severityLabel = "Protected / Healthy";
    let severityTone = "success";
    let primaryLeak = "Well Controlled";
    let recommendedFix = "Maintain healthy profit controls.";

    if (netProfit <= 0 || netMarginPercent < 5 || leakPercentOfPrice > 45) {
      severity = "CRITICAL";
      severityLabel = "Critical Bleed";
      severityTone = "critical";

      if (p.discountPerUnit >= p.returnLoss && p.discountPerUnit >= p.gatewayFee) {
        primaryLeak = `Compounding Discounts (-$${p.discountPerUnit.toFixed(2)}/unit)`;
        recommendedFix = "Cap promotional discount to 5% or raise baseline price.";
      } else if (p.returnLoss >= p.discountPerUnit && p.returnLoss >= p.gatewayFee) {
        primaryLeak = `High Returns (${(p.returnRate * 100).toFixed(1)}% rate, -$${p.returnLoss.toFixed(2)})`;
        recommendedFix = "Audit return causes, update size guide, or add restocking fee.";
      } else {
        primaryLeak = `Transaction Fees (-$${p.gatewayFee.toFixed(2)}/unit)`;
        recommendedFix = "Review processor rates and fixed fees, and consider increasing average order value.";
      }
    } else if (netMarginPercent < 18 || leakPercentOfPrice > 25) {
      severity = "MODERATE";
      severityLabel = "Moderate Leak";
      severityTone = "warning";
      primaryLeak = `Fee & Promo Erosion (${leakPercentOfPrice}% of price)`;
      recommendedFix = "Bundle with higher-margin items or tighten promo rules.";
    }

    return {
      ...p,
      grossRevenue,
      totalDeductions,
      netProfit,
      netMarginPercent,
      unitTotalLeak,
      monthlyDiscountLoss,
      monthlyFeeLoss,
      monthlyReturnLoss,
      monthlyAdLoss,
      monthlyTotalLeak,
      combinedPatternLeak,
      monthlyCombinedPatternLeak,
      isFlaggedNegativeOrMarginal,
      profitTrend,
      leakPercentOfPrice,
      severity,
      severityLabel,
      severityTone,
      primaryLeak,
      recommendedFix,
    };
  });
}

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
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

  // 1. Fetch live catalog via Shopify Admin GraphQL (paginated)
  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
      includeInventory: false,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    let res = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (!res.ok) {
      res = await backendFetch(`${BACKEND_URL}/api/profit-leakage/products?shop=${encodeURIComponent(shop)}`);
    }
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles:", err.message);
  }

  // 3. Fetch Hidden Cost Detector overrides so loaded cost & margin match across all pages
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
    console.warn("[ProfitLeakage] Real-time order profit fetch warning:", err.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary,
    realTimeProfitByPeriod,
    orderPeriod,
    activePlanKey,
    orderStartDate,
    orderEndDate,
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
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
        module: "profit-leakage",
        moduleLabel: "Profit Leakage Detector",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time discount leakage, refunds, gateway fees, and net profit.",
        route: "/app/profit-leakage-detector",
      });
      return { success: true, ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { success: false, ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

  if (intent === "apply-leakage-updates") {
    try {
      const updatesRaw = formData.get("updates");
      const updates = updatesRaw ? JSON.parse(String(updatesRaw)) : [];
      if (!Array.isArray(updates) || updates.length === 0) {
        return { success: false, error: "No products selected to update." };
      }

      let existingProfiles = [];
      try {
        const listRes = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
        if (listRes.ok) {
          const listData = await listRes.json();
          if (listData?.success && Array.isArray(listData.data)) {
            existingProfiles = listData.data;
          }
        }
      } catch (err) {
        console.warn("[ProfitLeakage] Could not fetch existing profiles:", err.message);
      }

      let updatedCount = 0;
      for (const item of updates) {
        const existing =
          existingProfiles.find(
            (p) => p.productId === item.productId && (p.variantId || "") === (item.variantId || "")
          ) || existingProfiles.find((p) => p.productId === item.productId);

        const effectiveReturnRate =
          existing?.returnRate !== undefined && Number(existing.returnRate) > 0
            ? Number(existing.returnRate)
            : Number(item.returnRate) > 0
              ? Number(item.returnRate)
              : 0.05;

        const payload = {
          shop,
          productId: item.productId,
          variantId: item.variantId || existing?.variantId || "",
          variantTitle: item.variantTitle || existing?.variantTitle || "",
          title: existing?.title || item.title || "Product",
          sku: existing?.sku || item.sku || "",
          imageUrl: existing?.imageUrl || item.imageUrl || "",
          salePrice: existing?.salePrice ?? item.salePrice ?? 50,
          cogs: existing?.cogs ?? item.cogs ?? 15,
          shippingCost: existing?.shippingCost ?? item.shippingCost ?? 0,
          adSpendPerUnit: existing?.adSpendPerUnit ?? item.adSpendPerUnit ?? 0,
          discountPerUnit: Number(parseFloat(item.discountPerUnit ?? existing?.discountPerUnit ?? 0).toFixed(2)),
          paymentGatewayRate: item.hasGatewayOverride
            ? 0
            : (existing?.paymentGatewayRate ?? 0.029),
          paymentGatewayFixed: item.hasGatewayOverride
            ? Number(parseFloat(item.gatewayFee ?? 0).toFixed(2))
            : (existing?.paymentGatewayFixed ?? 0.30),
          returnRate: effectiveReturnRate,
          returnCostPerUnit: item.hasReturnOverride
            ? Number((Number(parseFloat(item.returnLoss ?? 0)) / effectiveReturnRate).toFixed(4))
            : (existing?.returnCostPerUnit ?? 15),
          notes: existing?.notes || "",
        };

        const saveRes = await backendFetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (saveRes.ok) {
          updatedCount += 1;
        }
      }

      if (updatedCount === 0) {
        return {
          success: false,
          error: "Failed to save profit leakage updates to backend.",
        };
      }

      return {
        success: true,
        updatedCount,
        message: `Updated discount, gateway fee, and return loss for ${updatedCount} product(s) across the entire app.`,
      };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Error saving profit leakage updates.",
      };
    }
  }

  if (intent === "save-leakage-settings") {
    try {
      const section = String(formData.get("section") || "merchant");
      const overridesRaw = formData.get("overrides");
      const overrides = overridesRaw ? JSON.parse(String(overridesRaw)) : {};
      const saveRes = await backendFetch(`${BACKEND_URL}/api/profit-leakage/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop, section, overrides }),
      });
      const saveData = saveRes.ok ? await saveRes.json() : null;
      return {
        success: Boolean(saveRes.ok && saveData?.success),
        intent: "save-leakage-settings",
        section,
        data: saveData?.data || null,
        error: saveRes.ok ? null : (saveData?.message || "Failed to save profit leakage settings."),
      };
    } catch (err) {
      return { success: false, intent: "save-leakage-settings", error: err.message || "Error saving settings." };
    }
  }

  if (intent === "clear-leakage-settings") {
    try {
      const section = String(formData.get("section") || "merchant");
      const clearRes = await backendFetch(
        `${BACKEND_URL}/api/profit-leakage/settings?shop=${encodeURIComponent(shop)}&section=${encodeURIComponent(section)}`,
        { method: "DELETE" }
      );
      const clearData = clearRes.ok ? await clearRes.json() : null;
      return {
        success: Boolean(clearRes.ok && clearData?.success),
        intent: "clear-leakage-settings",
        section,
        data: clearData?.data || null,
      };
    } catch (err) {
      return { success: false, intent: "clear-leakage-settings", error: err.message || "Error clearing settings." };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profit-leakage",
      moduleLabel: "Profit Leakage Detector",
      title: "Synced catalog & profit leakage audit",
      description: "Refreshed compounding discounts, carrier deficits, and fee leakage.",
      route: "/app/profit-leakage-detector",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function ProfitLeakageDetectorPage() {
  const {
    shop,
    shopifyProducts = [],
    mongoProfiles = [],
    hiddenCostSummary = null,
    realTimeProfitByPeriod = {},
    orderPeriod,
    activePlanKey,
    orderStartDate,
    orderEndDate,
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const applyFetcher = useFetcher();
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

  const fmtMoney = (v) => {
    const num = Number(v) || 0;
    const sign = num < 0 ? "-" : "";
    return `${sign}$${Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profit leakage audit synced & refreshed",
    refreshToast: "Profit Leakage Detector refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [applyBanner, setApplyBanner] = useState(null);
  const activeSectionKeyRef = useRef("merchant");

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (applyFetcher.state === "idle" && applyFetcher.data) {
      if (applyFetcher.data.success) {
        setApplyBanner({
          tone: "success",
          title: applyFetcher.data.message || "Leakage values updated across all pages.",
        });
        setManualOverridesBySection((prev) => ({
          ...prev,
          [activeSectionKeyRef.current]: {},
        }));
      } else if (applyFetcher.data.error) {
        setApplyBanner({
          tone: "critical",
          title: applyFetcher.data.error,
        });
      }
    }
  }, [applyFetcher.state, applyFetcher.data]);

  // Tab State: 0 = Merchant Own Store Leakage, 1 = Competitor Store Leakage, 2 = Comparison Store Leakage
  const [selectedTab, setSelectedTab] = useState(0);
  const { merchantTabCount, competitorTabCount } = useMemo(() => {
    const saved = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );
    const mProfiles = saved.filter((p) => !p.isCompetitorOnly);
    const mCount = mProfiles.length;
    const cCount = saved.reduce((sum, p) => {
      if (Array.isArray(p.competitors) && p.competitors.length > 0) {
        return sum + p.competitors.length;
      }
      if (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)) {
        return sum + 1;
      }
      return sum;
    }, 0);
    return { merchantTabCount: mCount, competitorTabCount: cCount };
  }, [mongoProfiles]);

  const tabs = [
    {
      id: "merchant-leak-tab",
      content: "Merchant Own Store Leakage",
      accessibilityLabel: "Merchant Own Store Leakage",
      badge: merchantTabCount ? String(merchantTabCount) : undefined,
      panelID: "merchant-leak-panel",
    },
    {
      id: "competitor-leak-tab",
      content: "Competitor Store Leakage",
      accessibilityLabel: "Competitor Store Leakage",
      badge: competitorTabCount ? String(competitorTabCount) : undefined,
      panelID: "competitor-leak-panel",
    },
    {
      id: "comparison-leak-tab",
      content: "Comparison Store Leakage",
      accessibilityLabel: "Comparison Store Leakage",
      badge: competitorTabCount ? String(competitorTabCount) : undefined,
      panelID: "comparison-leak-panel",
    },
  ];
  const handleTabChange = useCallback((tabIndex) => {
    setSelectedTab(tabIndex);
  }, []);

  // Search & Filter State
  const [searchValue, setSearchValue] = useState("");
  const [selectedSeverity, setSelectedSeverity] = useState("ALL");
  const [sortBy, setSortBy] = useState("total_leak_desc");

  // Manual Leakage Override State (isolated per section: merchant vs competitor, and isolated from Hidden Cost / AI Profit Calculator)
  const activeSectionKey = selectedTab === 1 ? "competitor" : "merchant";
  activeSectionKeyRef.current = activeSectionKey;
  const [selectedManualProductKeyBySection, setSelectedManualProductKeyBySection] = useState({
    merchant: "ALL",
    competitor: "ALL",
  });
  const selectedManualProductKey = selectedManualProductKeyBySection[activeSectionKey] || "ALL";
  const setSelectedManualProductKey = useCallback(
    (key) => {
      setSelectedManualProductKeyBySection((prev) => ({
        ...prev,
        [activeSectionKey]: key,
      }));
    },
    [activeSectionKey]
  );
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [savedLeakageBySection, setSavedLeakageBySection] = useState(() => {
    const serverSettings = hiddenCostSummary?.profitLeakageSettings;
    if (
      serverSettings &&
      (Object.keys(serverSettings.merchant || {}).length > 0 ||
        Object.keys(serverSettings.competitor || {}).length > 0)
    ) {
      return {
        merchant: serverSettings.merchant || {},
        competitor: serverSettings.competitor || {},
      };
    }
    return { merchant: {}, competitor: {} };
  });
  const [manualOverridesBySection, setManualOverridesBySection] = useState({ merchant: {}, competitor: {} });
  const [manualInputErrors, setManualInputErrors] = useState({});

  useEffect(() => {
    setManualInputErrors({});
  }, [activeSectionKey, selectedManualProductKey]);

  useEffect(() => {
    const serverSettings = hiddenCostSummary?.profitLeakageSettings;
    const hasServer =
      serverSettings &&
      (Object.keys(serverSettings.merchant || {}).length > 0 ||
        Object.keys(serverSettings.competitor || {}).length > 0);
    if (hasServer) {
      const next = {
        merchant: serverSettings.merchant || {},
        competitor: serverSettings.competitor || {},
      };
      setSavedLeakageBySection(next);
      writeLocalLeakageOverrides(shop, next);
    } else {
      const local = readLocalLeakageOverrides(shop);
      if (
        Object.keys(local.merchant || {}).length > 0 ||
        Object.keys(local.competitor || {}).length > 0
      ) {
        setSavedLeakageBySection(local);
      }
    }
  }, [shop, hiddenCostSummary]);

  // Selected product drilldown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);
  const [plugSimulationDiscount, setPlugSimulationDiscount] = useState("0");
  const [plugSimulationGatewayFee, setPlugSimulationGatewayFee] = useState("0");
  const [plugSimulationReturnCost, setPlugSimulationReturnCost] = useState("0");
  const [plugSimulationErrors, setPlugSimulationErrors] = useState({});

  // Build raw lists for Merchant Own Store & Competitor Store
  const savedProfilesClean = useMemo(
    () =>
      (mongoProfiles || []).filter(
        (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
      ),
    [mongoProfiles]
  );

  const competitorAnalyzedAll = useMemo(() => {
    const competitorProfiles = savedProfilesClean.filter(
      (p) =>
        p.hasCompetitorProfile ||
        (Array.isArray(p.competitors) && p.competitors.length > 0) ||
        (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
    );

    const rawList = competitorProfiles.flatMap((sp, pIdx) => {
      const compsList =
        Array.isArray(sp.competitors) && sp.competitors.length > 0
          ? sp.competitors
          : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
            ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
            : [];

      const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
      const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];

      return compsList.map((comp, cIdx) => {
        const compEco = calculateCompetitorEconomics(comp, sp, {
          hiddenCostSummary,
          compIdx: cIdx,
          includeLeakage: false,
        });
        const compId = compEco.competitorId;
        const volume = Number(comp.monthlyUnits || sp.monthlyVolume || Math.max(20, Math.round(150 - pIdx * 15)));

        return {
          itemKey: compEco.itemKey,
          productId: sp.productId || `comp-prod-${pIdx}`,
          variantId: sp.variantId || "",
          variantTitle: "",
          competitorId: compId,
          storeName: comp.storeName || "Competitor Store",
          title: comp.title || `${sp.title || "Product"} (Competitor)`,
          sku: sp.sku ? `${sp.sku}-COMP` : "COMP-SKU",
          imageUrl: comp.imageUrl || sp.imageUrl || matchedShopify?.featuredImage?.url || "",
          collectionIds,
          merchantSavedHistory: Array.isArray(sp.competitorSavedHistory) ? sp.competitorSavedHistory : [],
          salePrice: compEco.salePrice,
          cogs: compEco.cogs,
          pkgLabor: compEco.pkgLabor,
          shippingCost: compEco.shippingCost,
          gatewayFee: compEco.gatewayFee,
          discountPerUnit: compEco.discountPerUnit,
          returnRate: compEco.returnRate,
          returnCostPerUnit: compEco.returnCost,
          returnLoss: compEco.returnLoss,
          adSpendPerUnit: compEco.adSpendPerUnit,
          monthlyVolume: volume,
        };
      });
    });

    return computeAnalyzedProductsList(
      rawList,
      savedLeakageBySection.competitor,
      manualOverridesBySection.competitor
    );
  }, [savedProfilesClean, shopifyProducts, hiddenCostSummary, savedLeakageBySection.competitor, manualOverridesBySection.competitor]);

  const merchantAnalyzedAll = useMemo(() => {
    let rawList = [];
    const merchantProfiles = savedProfilesClean.filter((p) => !p.isCompetitorOnly);
    if (merchantProfiles.length > 0) {
      const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
      rawList = merchantProfiles.map((sp, idx) => {
        const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
          findShopifyMatch(shopifyLookup, {
            productId: sp.productId,
            variantId: sp.variantId,
            sku: sp.sku,
            title: sp.title,
          });
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
        const rawVariantTitle = matchedVariant?.title || "";
        const cleanSavedVariant =
          sp.variantTitle && sp.variantTitle !== "Default Title" ? sp.variantTitle : "";
        const variantTitle =
          cleanSavedVariant || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const volume = Number(sp.monthlyVolume || Math.max(20, Math.round(150 - idx * 15)));

        const savedSalePrice = Number(sp.salePrice);
        const liveVariantPrice = parseFloat(matchedVariant?.price);
        const eco = calculateMerchantEconomics(sp, {
          hiddenCostSummary,
          includeLeakage: false,
          liveSalePrice:
            Number.isFinite(savedSalePrice) && savedSalePrice > 0
              ? savedSalePrice
              : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
                ? liveVariantPrice
                : null,
        });

        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matchedShopify?.title || "Untitled Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          imageUrl: sp.imageUrl || shopifyImg || "",
          collectionIds,
          merchantSavedHistory: sp.merchantSavedHistory || [],
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          discountPerUnit: eco.discountPerUnit,
          returnRate: eco.returnRate,
          returnCostPerUnit: eco.returnCost,
          returnLoss: eco.returnLoss,
          adSpendPerUnit: eco.adSpendPerUnit,
          monthlyVolume: volume,
        };
      });
    }

    return computeAnalyzedProductsList(
      rawList,
      savedLeakageBySection.merchant,
      manualOverridesBySection.merchant
    );
  }, [savedProfilesClean, shopifyProducts, hiddenCostSummary, savedLeakageBySection.merchant, manualOverridesBySection.merchant]);

  // Filtered & sorted list for active tab (Tab 0 = Merchant, Tab 1 = Competitor)
  const analyzedProducts = useMemo(() => {
    const processed = selectedTab === 1 ? competitorAnalyzedAll : merchantAnalyzedAll;

    // Filter by Search Query
    let filtered = processed;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.storeName && p.storeName.toLowerCase().includes(q))
      );
    }

    // Filter by Severity
    if (selectedSeverity !== "ALL") {
      filtered = filtered.filter((p) => p.severity === selectedSeverity);
    }

    // Sort list
    filtered.sort((a, b) => {
      if (sortBy === "total_leak_desc") return b.monthlyCombinedPatternLeak - a.monthlyCombinedPatternLeak;
      if (sortBy === "discount_desc") return b.monthlyDiscountLoss - a.monthlyDiscountLoss;
      if (sortBy === "return_desc") return b.monthlyReturnLoss - a.monthlyReturnLoss;
      if (sortBy === "margin_asc") return a.netMarginPercent - b.netMarginPercent;
      if (sortBy === "margin_desc") return b.netMarginPercent - a.netMarginPercent;
      if (sortBy === "profit_asc") return a.netProfit - b.netProfit;
      return 0;
    });

    return [...filtered];
  }, [selectedTab, merchantAnalyzedAll, competitorAnalyzedAll, searchValue, selectedSeverity, sortBy]);

  // Comparison Store Leakage (Tab 2): Head-to-Head + Matrix
  const [comparisonMerchantKey, setComparisonMerchantKey] = useState("");
  const [comparisonCompetitorKey, setComparisonCompetitorKey] = useState("");

  const merchantComparisonOptions = useMemo(
    () =>
      merchantAnalyzedAll.map((p) => ({
        label: `${p.title}${p.variantTitle ? ` [${p.variantTitle}]` : ""} (${p.sku || "No SKU"} • $${Number(p.salePrice || 0).toFixed(2)})`,
        value: p.itemKey,
      })),
    [merchantAnalyzedAll]
  );

  const competitorComparisonOptions = useMemo(
    () =>
      competitorAnalyzedAll.map((p) => ({
        label: `${p.storeName || "Competitor"} - ${p.title} ($${Number(p.salePrice || 0).toFixed(2)})`,
        value: p.itemKey,
      })),
    [competitorAnalyzedAll]
  );

  const effectiveComparisonMerchantKey = useMemo(() => {
    if (comparisonMerchantKey && merchantAnalyzedAll.some((p) => p.itemKey === comparisonMerchantKey)) {
      return comparisonMerchantKey;
    }
    return merchantComparisonOptions[0]?.value || "";
  }, [comparisonMerchantKey, merchantAnalyzedAll, merchantComparisonOptions]);

  const effectiveComparisonCompetitorKey = useMemo(() => {
    if (comparisonCompetitorKey && competitorAnalyzedAll.some((p) => p.itemKey === comparisonCompetitorKey)) {
      return comparisonCompetitorKey;
    }
    return competitorComparisonOptions[0]?.value || "";
  }, [comparisonCompetitorKey, competitorAnalyzedAll, competitorComparisonOptions]);

  const selectedComparisonMerchant = useMemo(
    () => merchantAnalyzedAll.find((p) => p.itemKey === effectiveComparisonMerchantKey) || null,
    [merchantAnalyzedAll, effectiveComparisonMerchantKey]
  );

  const selectedComparisonCompetitor = useMemo(
    () => competitorAnalyzedAll.find((p) => p.itemKey === effectiveComparisonCompetitorKey) || null,
    [competitorAnalyzedAll, effectiveComparisonCompetitorKey]
  );

  const calcComparisonLeakage = useMemo(() => {
    const m = selectedComparisonMerchant;
    const c = selectedComparisonCompetitor;

    const merchantUnitLeak = Number(m?.combinedPatternLeak || 0);
    const compUnitLeak = Number(c?.combinedPatternLeak || 0);
    const unitLeakDiff = Number((merchantUnitLeak - compUnitLeak).toFixed(2));

    const merchantMonthlyLeak = Number(m?.monthlyTotalLeak || 0);
    const compMonthlyLeak = Number(c?.monthlyTotalLeak || 0);
    const monthlyLeakDiff = Number((merchantMonthlyLeak - compMonthlyLeak).toFixed(2));

    const merchantNetProfit = Number(m?.netProfit || 0);
    const compNetProfit = Number(c?.netProfit || 0);
    const profitDiff = Number((merchantNetProfit - compNetProfit).toFixed(2));

    const merchantMargin = Number(m?.netMarginPercent || 0);
    const compMargin = Number(c?.netMarginPercent || 0);
    const marginDiff = Number((merchantMargin - compMargin).toFixed(1));

    const discountDiff = Number((Number(m?.discountPerUnit || 0) - Number(c?.discountPerUnit || 0)).toFixed(2));
    const feeDiff = Number((Number(m?.gatewayFee || 0) - Number(c?.gatewayFee || 0)).toFixed(2));
    const returnDiff = Number((Number(m?.returnLoss || 0) - Number(c?.returnLoss || 0)).toFixed(2));

    let verdict = "Select both a Merchant Own Store product and a Competitor Store product to compare leakage.";
    if (m && c) {
      if (unitLeakDiff < 0 && profitDiff >= 0) {
        verdict = `Leakage Advantage: Your store leaks $${Math.abs(unitLeakDiff).toFixed(2)} LESS per unit than ${c.storeName || "the competitor"} and retains +$${profitDiff.toFixed(2)} higher net profit per sale.`;
      } else if (unitLeakDiff > 0 && profitDiff < 0) {
        verdict = `Leakage Alert: Your store leaks $${unitLeakDiff.toFixed(2)} MORE per unit than ${c.storeName || "the competitor"}, reducing net profit by $${Math.abs(profitDiff).toFixed(2)}/unit. Tighten discounts, gateway fees, or return losses.`;
      } else if (unitLeakDiff < 0) {
        verdict = `Lower Leakage: Your store leaks $${Math.abs(unitLeakDiff).toFixed(2)} less per unit than ${c.storeName || "the competitor"}, though base/hidden costs affect final unit profit ($${profitDiff >= 0 ? "+" : ""}$${profitDiff.toFixed(2)}).`;
      } else if (unitLeakDiff > 0) {
        verdict = `Higher Leakage: Your store leaks $${unitLeakDiff.toFixed(2)} more per unit than ${c.storeName || "the competitor"}. Focus on ${Math.abs(discountDiff) >= Math.abs(returnDiff) && Math.abs(discountDiff) >= Math.abs(feeDiff) ? "discounting" : Math.abs(returnDiff) >= Math.abs(feeDiff) ? "customer returns" : "transaction fees"}.`;
      } else {
        verdict = `Equal Leakage: Both products currently leak $${merchantUnitLeak.toFixed(2)} per unit. Your net profit difference is ${profitDiff >= 0 ? "+" : "-"}$${Math.abs(profitDiff).toFixed(2)}/unit.`;
      }
    }

    return {
      merchantUnitLeak,
      compUnitLeak,
      unitLeakDiff,
      merchantMonthlyLeak,
      compMonthlyLeak,
      monthlyLeakDiff,
      merchantNetProfit,
      compNetProfit,
      profitDiff,
      merchantMargin,
      compMargin,
      marginDiff,
      discountDiff,
      feeDiff,
      returnDiff,
      verdict,
    };
  }, [selectedComparisonMerchant, selectedComparisonCompetitor]);

  const comparisonLeakageRows = useMemo(() => {
    const pairs = competitorAnalyzedAll.map((comp) => {
      const matchedMerchant =
        merchantAnalyzedAll.find(
          (m) => m.productId === comp.productId && (m.variantId || "") === (comp.variantId || "")
        ) ||
        merchantAnalyzedAll.find((m) => m.productId === comp.productId) ||
        merchantAnalyzedAll[0] ||
        null;

      const mUnitLeak = Number(matchedMerchant?.combinedPatternLeak || 0);
      const cUnitLeak = Number(comp.combinedPatternLeak || 0);
      const unitLeakDiff = Number((mUnitLeak - cUnitLeak).toFixed(2));

      const mMonthlyLeak = Number(matchedMerchant?.monthlyTotalLeak || 0);
      const cMonthlyLeak = Number(comp.monthlyTotalLeak || 0);
      const monthlyLeakDiff = Number((mMonthlyLeak - cMonthlyLeak).toFixed(2));

      const mProfit = Number(matchedMerchant?.netProfit || 0);
      const cProfit = Number(comp.netProfit || 0);
      const profitDiff = Number((mProfit - cProfit).toFixed(2));

      const mMargin = Number(matchedMerchant?.netMarginPercent || 0);
      const cMargin = Number(comp.netMarginPercent || 0);
      const marginDiff = Number((mMargin - cMargin).toFixed(1));

      return {
        rowKey: comp.itemKey,
        merchant: matchedMerchant,
        competitor: comp,
        unitLeakDiff,
        monthlyLeakDiff,
        profitDiff,
        marginDiff,
      };
    });

    let filtered = pairs;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (r) =>
          (r.merchant?.title || "").toLowerCase().includes(q) ||
          (r.merchant?.sku || "").toLowerCase().includes(q) ||
          (r.competitor?.title || "").toLowerCase().includes(q) ||
          (r.competitor?.storeName || "").toLowerCase().includes(q)
      );
    }
    if (selectedSeverity !== "ALL") {
      filtered = filtered.filter(
        (r) => r.merchant?.severity === selectedSeverity || r.competitor?.severity === selectedSeverity
      );
    }
    return filtered;
  }, [competitorAnalyzedAll, merchantAnalyzedAll, searchValue, selectedSeverity]);

  const {
    page: comparisonPage,
    setPage: setComparisonPage,
    totalPages: comparisonTotalPages,
    totalItems: comparisonTotalItems,
    paginatedItems: paginatedComparisonRows,
  } = usePagination(comparisonLeakageRows);

  // Overall catalog summary stats
  const stats = useMemo(() => {
    if (!analyzedProducts.length) {
      return {
        totalProducts: 0,
        totalMonthlyLeak: 0,
        totalDiscountLeak: 0,
        totalFeeLeak: 0,
        totalReturnLeak: 0,
        totalAdLeak: 0,
        criticalCount: 0,
        moderateCount: 0,
        protectedCount: 0,
        flaggedCount: 0,
        leakBreakdown: {
          discountPct: 0,
          feePct: 0,
          returnPct: 0,
        },
      };
    }

    let totalMonthlyLeak = 0;
    let totalDiscountLeak = 0;
    let totalFeeLeak = 0;
    let totalReturnLeak = 0;
    let totalAdLeak = 0;
    let flaggedCount = 0;
    let criticalCount = 0;
    let moderateCount = 0;
    let protectedCount = 0;

    analyzedProducts.forEach((p) => {
      totalMonthlyLeak += p.monthlyCombinedPatternLeak;
      totalDiscountLeak += p.monthlyDiscountLoss;
      totalFeeLeak += p.monthlyFeeLoss;
      totalReturnLeak += p.monthlyReturnLoss;
      totalAdLeak += p.monthlyAdLoss;
      if (p.isFlaggedNegativeOrMarginal) flaggedCount++;

      if (p.severity === "CRITICAL") criticalCount++;
      else if (p.severity === "MODERATE") moderateCount++;
      else protectedCount++;
    });

    const grandLeak = totalDiscountLeak + totalFeeLeak + totalReturnLeak || 1;
    const leakBreakdown = {
      discountPct: Math.round((totalDiscountLeak / grandLeak) * 100),
      feePct: Math.round((totalFeeLeak / grandLeak) * 100),
      returnPct: Math.round((totalReturnLeak / grandLeak) * 100),
    };

    return {
      totalProducts: analyzedProducts.length,
      totalMonthlyLeak: Math.round(totalMonthlyLeak),
      totalDiscountLeak: Math.round(totalDiscountLeak),
      totalFeeLeak: Math.round(totalFeeLeak),
      totalReturnLeak: Math.round(totalReturnLeak),
      totalAdLeak: Math.round(totalAdLeak),
      criticalCount,
      moderateCount,
      protectedCount,
      flaggedCount,
      leakBreakdown,
    };
  }, [analyzedProducts]);

  // Open drilldown modal for product
  const handleOpenModal = (product) => {
    setActiveModalProduct(product);
    setPlugSimulationDiscount(String(product.discountPercent ?? 0));
    setPlugSimulationGatewayFee(String(product.gatewayFee ?? 0));
    setPlugSimulationReturnCost(String(product.returnLoss ?? 0));
    setPlugSimulationErrors({});
  };

  // Close drilldown modal
  const handleCloseModal = () => {
    setActiveModalProduct(null);
  };

  // Severity filter options
  const severityOptions = [
    { label: "All Leakage Statuses", value: "ALL" },
    { label: "Critical Bleed (< 5% Margin or negative)", value: "CRITICAL" },
    { label: "Moderate Leak (5% - 18% Margin)", value: "MODERATE" },
    { label: "Protected / Healthy (18%+ Margin)", value: "PROTECTED" },
  ];

  // Sort options
  const sortOptions = [
    { label: "Biggest Monthly Leak ($)", value: "total_leak_desc" },
    { label: "Highest Discount Loss ($)", value: "discount_desc" },
    { label: "Highest Return Loss ($)", value: "return_desc" },
    { label: "Lowest Net Margin (%)", value: "margin_asc" },
    { label: "Highest Net Margin (%)", value: "margin_desc" },
    { label: "Lowest Net Profit ($)", value: "profit_asc" },
  ];

  // Export ranked table as CSV
  const handleExportCSV = () => {
    const headers = [
      "Product Title",
      "SKU",
      "Sale Price ($)",
      "Monthly Volume",
      "Discount Leak ($/unit)",
      "Payment Fee ($/unit)",
      "Return Loss ($/unit)",
      "Ad CAC ($/unit)",
      "Monthly Discount, Fee & Return Leak ($)",
      "Net Profit ($)",
      "Net Margin (%)",
      "Leak Status",
      "Primary Leak Cause",
      "Recommended Action",
    ];

    const rows = analyzedProducts.map((p) => [
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.salePrice.toFixed(2),
      p.monthlyVolume,
      p.discountPerUnit.toFixed(2),
      p.gatewayFee.toFixed(2),
      p.returnLoss.toFixed(2),
      p.adSpendPerUnit.toFixed(2),
      p.monthlyCombinedPatternLeak.toFixed(2),
      p.netProfit.toFixed(2),
      `${p.netMarginPercent}%`,
      p.severityLabel,
      `"${p.primaryLeak.replace(/"/g, '""')}"`,
      `"${p.recommendedFix.replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Profit_Leakage_Analysis_${shop || "store"}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const {
    page: analyzedPage,
    setPage: setAnalyzedPage,
    totalPages: analyzedTotalPages,
    paginatedItems: paginatedAnalyzedProducts,
    totalItems: analyzedTotalItems,
  } = usePagination(applyProductLimit(analyzedProducts, planLimits.productLimit));

  const visibleRealTimeBreakdown = useMemo(() => {
    return applyUnitCap(realTimeProfit?.productBreakdown || [], planLimits.maxUnitsSold, planLimits.productLimit);
  }, [realTimeProfit?.productBreakdown, planLimits.maxUnitsSold, planLimits.productLimit]);
  const realTimeProfitPagination = usePagination(visibleRealTimeBreakdown);

  // Build row markup for Polaris IndexTable
  const rowMarkup = paginatedAnalyzedProducts.map((p, index) => {
    const rowKey = p.itemKey || p.variantId || `${p.productId}-${p.sku}-${index}`;
    return (
      <IndexTable.Row id={rowKey} key={rowKey} position={index}>
        {/* 1. Product Info */}
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center" wrap={false}>
            {p.imageUrl ? (
              <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
            ) : (
              <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                <Icon source={ProductIcon} tone="subdued" />
              </Box>
            )}
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="semibold" as="span" truncate>
                  {p.title}
                </Text>
                {p.variantTitle && (
                  <Badge tone="attention" size="small">
                    {p.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  &bull; ${p.salePrice.toFixed(2)}
                </Text>
              </InlineStack>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>

        {/* 2. Base Profit (After AI Calc & Hidden Costs) */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span">
              ${p.profitAfterBaseCosts.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              Base cost: -${p.baseCosts.toFixed(2)} ({p.monthlyVolume.toLocaleString()} u)
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 3. Discount Leak */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span" tone="caution">
              -${p.discountPerUnit.toFixed(2)} ({p.discountPercent}%)
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              After disc: ${p.profitAfterDiscount.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 4. Transaction Fee */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" as="span">
              -${p.gatewayFee.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              After fee: ${p.profitAfterTransactionFee.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 5. Customer Return Cost */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span" tone="critical">
              -${p.returnLoss.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              -${Math.round(p.monthlyReturnLoss).toLocaleString()}/mo
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 6. Monthly pattern leakage */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="bold" as="span" tone="critical">
              ${Math.round(p.monthlyTotalLeak).toLocaleString()}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              {p.leakPercentOfPrice}% of price
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 7. Real Net Margin & Profit */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <InlineStack gap="150" blockAlign="center">
              <Badge tone={p.netMarginPercent >= 20 ? "success" : p.netMarginPercent >= 5 ? "warning" : "critical"}>
                {`${p.netMarginPercent}%`}
              </Badge>
            </InlineStack>
            <Text variant="bodyXs" tone={p.netProfit > 0 ? "success" : "critical"} as="span">
              ${p.netProfit.toFixed(2)} / unit
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 8. Leak Severity Status */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Badge tone={p.severityTone}>{p.severityLabel}</Badge>
            {p.profitTrend.marginChange !== null && (
              <Text
                variant="bodyXs"
                tone={p.profitTrend.marginChange < 0 ? "critical" : p.profitTrend.marginChange > 0 ? "success" : "subdued"}
                as="span"
              >
                Saved margin {p.profitTrend.marginChange > 0 ? "+" : ""}
                {p.profitTrend.marginChange} pts
              </Text>
            )}
          </BlockStack>
        </IndexTable.Cell>

        {/* 9. Action Button */}
        <IndexTable.Cell>
          <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
            Inspect &amp; Plug
          </Button>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Profit Leakage Detector
  const mobileCardMarkup = paginatedAnalyzedProducts.map((p) => {
    return (
      <Box
        key={`pld-mobile-${p.itemKey || p.productId}`}
        borderWidth="025"
        borderColor="border"
        borderRadius="300"
        padding="300"
        background="bg-surface"
      >
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              {p.imageUrl ? (
                <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
              ) : (
                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                  <Icon source={ProductIcon} tone="subdued" />
                </Box>
              )}
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku} &bull; ${p.salePrice.toFixed(2)}
                </Text>
              </BlockStack>
            </InlineStack>
            <BlockStack gap="050">
              <Badge tone={p.severityTone}>{p.severityLabel}</Badge>
              {p.profitTrend.marginChange !== null && (
                <Text
                  variant="bodyXs"
                  tone={p.profitTrend.marginChange < 0 ? "critical" : p.profitTrend.marginChange > 0 ? "success" : "subdued"}
                  as="span"
                >
                  Saved margin {p.profitTrend.marginChange > 0 ? "+" : ""}
                  {p.profitTrend.marginChange} pts
                </Text>
              )}
            </BlockStack>
          </InlineStack>

          {p.variantTitle && (
            <InlineStack gap="100" wrap>
              <Badge tone="attention" size="small">
                {p.variantTitle}
              </Badge>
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
                  Discount, Fee &amp; Return Leak
                </Text>
                <Text variant="bodyMd" fontWeight="bold" tone="critical" as="span">
                  ${Math.round(p.monthlyTotalLeak).toLocaleString()}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.leakPercentOfPrice}% of price
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Net Margin
                </Text>
                <Box>
                  <Badge tone={p.netMarginPercent >= 20 ? "success" : p.netMarginPercent >= 5 ? "warning" : "critical"}>
                    {`${p.netMarginPercent}%`}
                  </Badge>
                </Box>
                <Text variant="bodyXs" tone={p.netProfit > 0 ? "success" : "critical"} as="span">
                  ${p.netProfit.toFixed(2)} / unit
                </Text>
              </BlockStack>
            </InlineGrid>
          </Box>

          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Profit After Base Costs
              </Text>
              <Text variant="bodySm" fontWeight="semibold" as="span">
                ${p.profitAfterBaseCosts.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Base cost: -${p.baseCosts.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Discount ({p.discountPercent}%)
              </Text>
              <Text variant="bodySm" fontWeight="semibold" tone="caution" as="span">
                -${p.discountPerUnit.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                After disc: ${p.profitAfterDiscount.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Transaction Fee
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                -${p.gatewayFee.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                After fee: ${p.profitAfterTransactionFee.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Customer Return Cost
              </Text>
              <Text variant="bodySm" fontWeight="semibold" tone="critical" as="span">
                -${p.returnLoss.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                -${Math.round(p.monthlyReturnLoss).toLocaleString()}/mo
              </Text>
            </BlockStack>
          </InlineGrid>

          <Divider />

          <InlineStack align="end">
            <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
              Inspect &amp; Plug
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  return (
    <Page
      title="Profit Leakage Detector"
      subtitle="Catalog-level counterpart to per-discount analysis: combines recurring discount, transaction-fee, and return losses to flag products with negative or marginal net profit. Review saved margin snapshots to track changes over time."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Leakage CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Hidden Cost Detector",
          icon: AdjustIcon,
          onAction: () => navigate("/app/hidden-cost-detector"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Profit Leakage Detector..."
            description="Combining product discounts, transaction fees, return losses, and net margins."
          />
        ) : (
          <>
            <BlockStack gap="500">
              {/* Core pattern-level leakage KPIs */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      MONTHLY LEAKAGE IMPACT
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      ${stats.totalMonthlyLeak.toLocaleString()}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Estimated monthly impact
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="critical" truncate>
                      AT-RISK MARGIN SKUS
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {stats.flaggedCount}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="critical" truncate>
                      Net margin below 15%
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      DISCOUNT MARGIN EROSION
                    </Text>
                    <Text variant="heading2xl" as="p" tone="caution">
                      ${stats.totalDiscountLeak.toLocaleString()}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      {stats.leakBreakdown.discountPct}% of total catalog leakage
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      CUSTOMER RETURN LOSSES
                    </Text>
                    <Text variant="heading2xl" as="p" tone="caution">
                      ${stats.totalReturnLeak.toLocaleString()}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      Two-way shipping &amp; damaged stock
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* Visual Leakage Distribution Bar */}
              <PlanLockOverlay
                isLocked={planLimits.lockLeakageDistribution}
                title="Where Is Your Profit Leaking? Locked"
                description="Leakage distribution analytics are not available on the Free plan. Upgrade to unlock."
              >
                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                      <InlineStack gap="300" blockAlign="center" wrap={false}>
                        <Box padding="200" borderRadius="200" background="bg-surface-secondary">
                          <Icon source={ChartDonutIcon} tone="base" />
                        </Box>
                        <Box minWidth="0">
                          <BlockStack gap="050">
                            <InlineStack gap="150" blockAlign="center" wrap>
                              <Text variant="headingMd" as="h3">
                                Where Is Your Profit Leaking?
                              </Text>
                              <Badge tone="info">Discounts · Fees · Returns</Badge>
                            </InlineStack>
                            <Text variant="bodyXs" as="span" tone="subdued">
                              Share of the three combined monthly leakage drivers
                            </Text>
                          </BlockStack>
                        </Box>
                      </InlineStack>
                    </InlineStack>

                    <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                      <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between" blockAlign="center">
                            <Box padding="200" borderRadius="200" background="bg-surface-warning">
                              <Icon source={DiscountIcon} tone="caution" />
                            </Box>
                            <Text variant="headingLg" tone="caution">
                              {stats.leakBreakdown.discountPct}%
                            </Text>
                          </InlineStack>
                          <ProgressBar progress={stats.leakBreakdown.discountPct} size="small" tone="highlight" />
                          <BlockStack gap="050">
                            <Text variant="bodySm" tone="caution" fontWeight="semibold">
                              Discounts &amp; Promotions
                            </Text>
                            <Text variant="bodyXs" tone="subdued">
                              ${stats.totalDiscountLeak.toLocaleString()} / mo
                            </Text>
                          </BlockStack>
                        </BlockStack>
                      </Box>

                      <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between" blockAlign="center">
                            <Box padding="200" borderRadius="200" background="bg-surface-critical">
                              <Icon source={ReturnIcon} tone="critical" />
                            </Box>
                            <Text variant="headingLg" tone="critical">
                              {stats.leakBreakdown.returnPct}%
                            </Text>
                          </InlineStack>
                          <ProgressBar progress={stats.leakBreakdown.returnPct} size="small" tone="critical" />
                          <BlockStack gap="050">
                            <Text variant="bodySm" tone="critical" fontWeight="semibold">
                              Customer Returns
                            </Text>
                            <Text variant="bodyXs" tone="subdued">
                              ${stats.totalReturnLeak.toLocaleString()} / mo
                            </Text>
                          </BlockStack>
                        </BlockStack>
                      </Box>

                      <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between" blockAlign="center">
                            <Box padding="200" borderRadius="200" background="bg-surface-magic">
                              <Icon source={CreditCardIcon} tone="magic" />
                            </Box>
                            <Text variant="headingLg" tone="magic">
                              {stats.leakBreakdown.feePct}%
                            </Text>
                          </InlineStack>
                          <ProgressBar progress={stats.leakBreakdown.feePct} size="small" tone="primary" />
                          <BlockStack gap="050">
                            <Text variant="bodySm" tone="magic" fontWeight="semibold">
                              Payment Gateway Fees
                            </Text>
                            <Text variant="bodyXs" tone="subdued">
                              ${stats.totalFeeLeak.toLocaleString()} / mo
                            </Text>
                          </BlockStack>
                        </BlockStack>
                      </Box>

                    </InlineGrid>
                  </BlockStack>
                </Card>
              </PlanLockOverlay>

              {/* Real-Time Store Profit Leakage (Actual Orders) */}
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          Real-Time Store Profit Leakage (Actual Orders)
                        </Text>
                        <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                          {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                        </Badge>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Actual revenue &amp; margin leakage from real Shopify discounts, refunds, gateway fees, shipping, ad CAC, and return costs.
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
                      <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="100">
                            <Text as="p" variant="bodySm" tone="subdued">Discount &amp; Refund Leakage</Text>
                            <Text as="p" variant="headingLg" tone="critical">
                              {fmtMoney(
                                (realTimeProfit.summary.totalDiscounts || 0) +
                                (realTimeProfit.summary.refundedAmount || 0)
                              )}
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued" truncate>
                              Discounts {fmtMoney(realTimeProfit.summary.totalDiscounts)} · Refunds {fmtMoney(realTimeProfit.summary.refundedAmount)}
                            </Text>
                          </BlockStack>
                        </Box>

                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="100">
                            <Text as="p" variant="bodySm" tone="subdued">Fee, Ad &amp; Return Leakage</Text>
                            <Text as="p" variant="headingLg" tone="critical">
                              {fmtMoney(
                                (realTimeProfit.summary.totalGatewayFee || 0) +
                                (realTimeProfit.summary.totalAdSpendAllocated || 0) +
                                (realTimeProfit.summary.totalReturnCost || 0)
                              )}
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued" truncate>
                              Fees {fmtMoney(realTimeProfit.summary.totalGatewayFee)} · Ads {fmtMoney(realTimeProfit.summary.totalAdSpendAllocated)} · Ret {fmtMoney(realTimeProfit.summary.totalReturnCost)}
                            </Text>
                          </BlockStack>
                        </Box>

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
                            <Text as="p" variant="bodySm" tone="subdued" truncate>
                              Net Sales {fmtMoney(realTimeProfit.summary.netSales)} · Total Costs {fmtMoney(realTimeProfit.summary.totalAllCosts)}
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

                      {realTimeProfit.productBreakdown?.length > 0 ? (
                        <BlockStack gap="200">
                          <Text as="h3" variant="headingSm">
                            Actual Product Profit Leakage ({activeOrderPeriod})
                          </Text>
                          {!mdUp ? (
                            <BlockStack gap="300">
                              {realTimeProfitPagination.paginatedItems.map((item, idx) => (
                                <Box
                                  key={`pl-rt-mobile-${item.productId}-${idx}`}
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
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {item.title}
                                          </Text>
                                          {item.variantTitle && item.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {item.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                        {item.sku && (
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            SKU: {item.sku}
                                          </Text>
                                        )}
                                      </BlockStack>
                                      <Badge tone={item.marginPercent >= 25 ? "success" : item.marginPercent >= 10 ? "info" : item.marginPercent >= 0 ? "warning" : "critical"}>
                                        {`${item.marginPercent}%`}
                                      </Badge>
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
                                        <Text as="span" variant="bodyXs" tone="subdued">Discounts &amp; Refunds</Text>
                                        <Text as="span" variant="bodySm" tone={(item.discounts + item.refundedAmount) > 0 ? "critical" : "subdued"}>
                                          {fmtMoney((item.discounts || 0) + (item.refundedAmount || 0))}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Fees, Ads &amp; Returns</Text>
                                        <Text as="span" variant="bodySm" tone="critical" fontWeight="medium">
                                          {fmtMoney((item.gatewayFee || 0) + (item.adSpend || 0) + (item.returnLoss || 0))}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Fee {fmtMoney(item.gatewayFee)} · Ads {fmtMoney(item.adSpend)} · Ret {fmtMoney(item.returnLoss)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                        <Text as="span" variant="bodySm" fontWeight="bold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                          {fmtMoney(item.netProfit)}
                                        </Text>
                                        {item.unitsSold > 1 && (
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            {fmtMoney(item.unitNetProfit)}/unit
                                          </Text>
                                        )}
                                      </BlockStack>
                                    </InlineGrid>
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
                                { title: "Net Sales" },
                                { title: "Discounts & Refunds" },
                                { title: "Fees, Ads & Returns" },
                                { title: "Net Profit" },
                                { title: "Margin" },
                              ]}
                            >
                              {realTimeProfitPagination.paginatedItems.map((item, idx) => (
                                <IndexTable.Row id={`pl-rt-${item.productId}-${idx}`} key={`pl-rt-${item.productId}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        <Text as="span" variant="bodyMd" fontWeight="semibold">{item.title}</Text>
                                        {item.variantTitle && item.variantTitle !== "Default Title" && (
                                          <Badge tone="attention" size="small">
                                            {item.variantTitle}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      {item.sku && <Text as="span" variant="bodySm" tone="subdued">SKU: {item.sku}</Text>}
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                                  <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" tone={(item.discounts + item.refundedAmount) > 0 ? "critical" : "subdued"}>
                                      {fmtMoney((item.discounts || 0) + (item.refundedAmount || 0))}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" tone="critical">
                                        {fmtMoney((item.gatewayFee || 0) + (item.adSpend || 0) + (item.returnLoss || 0))}
                                      </Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        Fee {fmtMoney(item.gatewayFee)} · Ads {fmtMoney(item.adSpend)} · Ret {fmtMoney(item.returnLoss)}
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" fontWeight="semibold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.netProfit)}
                                      </Text>
                                      {item.unitsSold > 1 && (
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {fmtMoney(item.unitNetProfit)}/unit
                                        </Text>
                                      )}
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone={item.marginPercent >= 25 ? "success" : item.marginPercent >= 10 ? "info" : item.marginPercent >= 0 ? "warning" : "critical"}>
                                      {`${item.marginPercent}%`}
                                    </Badge>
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
                          No orders found in this time range. Click &qutos;Sync Store Orders&qutos; above to pull your store&apos;s real orders, or place a test order!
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

              {/* Manual Leakage Override Controls (Per Selected Product or All Products, independent per section) */}
              <Card>
                {(() => {
                  const sectionManualOverrides = manualOverridesBySection[activeSectionKey] || {};
                  const sectionSavedLeakage = savedLeakageBySection[activeSectionKey] || {};
                  const pendingForProduct = sectionManualOverrides[selectedManualProductKey] || {};
                  const savedForProduct = sectionSavedLeakage[selectedManualProductKey] || {};
                  const activeManualOverride = {
                    discountPercent:
                      pendingForProduct.discountPercent !== undefined
                        ? pendingForProduct.discountPercent
                        : (savedForProduct.discountPercent ?? ""),
                    gatewayFee:
                      pendingForProduct.gatewayFee !== undefined
                        ? pendingForProduct.gatewayFee
                        : (savedForProduct.gatewayFee ?? ""),
                    returnLoss:
                      pendingForProduct.returnLoss !== undefined
                        ? pendingForProduct.returnLoss
                        : (savedForProduct.returnLoss ?? ""),
                  };
                  const hasAnyOverride = Object.keys(sectionManualOverrides).some((k) => {
                    const o = sectionManualOverrides[k] || {};
                    const s = sectionSavedLeakage[k] || {};
                    return (
                      String(o.discountPercent ?? "").trim() !== String(s.discountPercent ?? "").trim() ||
                      String(o.gatewayFee ?? "").trim() !== String(s.gatewayFee ?? "").trim() ||
                      String(o.returnLoss ?? "").trim() !== String(s.returnLoss ?? "").trim()
                    );
                  });
                  const hasSavedOverrides = Object.keys(sectionSavedLeakage).some((k) => {
                    const o = sectionSavedLeakage[k] || {};
                    return (
                      String(o.discountPercent ?? "").trim() !== "" ||
                      String(o.gatewayFee ?? "").trim() !== "" ||
                      String(o.returnLoss ?? "").trim() !== ""
                    );
                  });
                  const selectedManualProduct =
                    selectedManualProductKey === "ALL"
                      ? null
                      : analyzedProducts.find(
                        (item) => (item.itemKey || item.variantId || item.productId) === selectedManualProductKey
                      ) || null;
                  const previewProduct = selectedManualProduct || analyzedProducts[0] || null;
                  const updateManualField = (field, val) => {
                    if (val !== "" && previewProduct) {
                      const toNum = (v) => {
                        const n = parseFloat(v);
                        return Number.isFinite(n) && n > 0 ? n : 0;
                      };
                      const currentWaterfall = computeLeakageWaterfall({
                        salePrice: previewProduct.salePrice,
                        baseCosts: previewProduct.baseCosts,
                        discountPercent: Math.min(100, toNum(activeManualOverride.discountPercent)),
                        transactionFee: toNum(activeManualOverride.gatewayFee),
                        customerReturnCost: toNum(activeManualOverride.returnLoss),
                      });
                      const candidateOverride = { ...activeManualOverride, [field]: val };
                      const nextWaterfall = computeLeakageWaterfall({
                        salePrice: previewProduct.salePrice,
                        baseCosts: previewProduct.baseCosts,
                        discountPercent: Math.min(100, toNum(candidateOverride.discountPercent)),
                        transactionFee: toNum(candidateOverride.gatewayFee),
                        customerReturnCost: toNum(candidateOverride.returnLoss),
                      });
                      const oldNum = toNum(activeManualOverride[field]);
                      const newNum = toNum(val);

                      if (
                        nextWaterfall.rawFinalNetProfit < 0 &&
                        (currentWaterfall.rawFinalNetProfit >= 0 || newNum > oldNum)
                      ) {
                        setManualInputErrors((prev) => ({
                          ...prev,
                          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
                        }));
                        return;
                      }

                      if (nextWaterfall.rawFinalNetProfit >= 0) {
                        setManualInputErrors({});
                      } else {
                        setManualInputErrors((prev) => {
                          const next = { ...prev };
                          delete next[field];
                          return next;
                        });
                      }
                    } else {
                      setManualInputErrors((prev) => {
                        const next = { ...prev };
                        delete next[field];
                        return next;
                      });
                    }

                    setManualOverridesBySection((prev) => {
                      const prevSection = prev[activeSectionKey] || {};
                      const existing = prevSection[selectedManualProductKey] || {};
                      return {
                        ...prev,
                        [activeSectionKey]: {
                          ...prevSection,
                          [selectedManualProductKey]: {
                            discountPercent: existing.discountPercent ?? savedForProduct.discountPercent ?? "",
                            gatewayFee: existing.gatewayFee ?? savedForProduct.gatewayFee ?? "",
                            returnLoss: existing.returnLoss ?? savedForProduct.returnLoss ?? "",
                            [field]: val,
                          },
                        },
                      };
                    });
                  };

                  const handleApplyManualLeakage = () => {
                    const nextSectionSaved = { ...sectionSavedLeakage };
                    Object.keys(sectionManualOverrides).forEach((key) => {
                      const ov = sectionManualOverrides[key] || {};
                      const prev = nextSectionSaved[key] || {};
                      const merged = {
                        discountPercent:
                          ov.discountPercent !== undefined
                            ? String(ov.discountPercent).trim()
                            : (prev.discountPercent || ""),
                        gatewayFee:
                          ov.gatewayFee !== undefined
                            ? String(ov.gatewayFee).trim()
                            : (prev.gatewayFee || ""),
                        returnLoss:
                          ov.returnLoss !== undefined
                            ? String(ov.returnLoss).trim()
                            : (prev.returnLoss || ""),
                      };
                      if (merged.discountPercent || merged.gatewayFee || merged.returnLoss) {
                        nextSectionSaved[key] = merged;
                      } else {
                        delete nextSectionSaved[key];
                      }
                    });

                    const nextSavedBySection = {
                      ...savedLeakageBySection,
                      [activeSectionKey]: nextSectionSaved,
                    };
                    setSavedLeakageBySection(nextSavedBySection);
                    writeLocalLeakageOverrides(shop, nextSavedBySection);
                    setManualOverridesBySection((prev) => ({
                      ...prev,
                      [activeSectionKey]: {},
                    }));
                    applyFetcher.submit(
                      {
                        intent: "save-leakage-settings",
                        section: activeSectionKey,
                        overrides: JSON.stringify(nextSectionSaved),
                      },
                      { method: "post" }
                    );
                    setApplyBanner({
                      tone: "success",
                      title: `Saved ${activeSectionKey === "competitor" ? "Competitor Store" : "Your Store"} Profit Leakage Detector Final Profit & Margin across all pages.`,
                    });
                  };

                  const handleResetSavedLeakage = () => {
                    const nextSavedBySection = {
                      ...savedLeakageBySection,
                      [activeSectionKey]: {},
                    };
                    setSavedLeakageBySection(nextSavedBySection);
                    setManualOverridesBySection((prev) => ({
                      ...prev,
                      [activeSectionKey]: {},
                    }));
                    setManualInputErrors({});
                    writeLocalLeakageOverrides(shop, nextSavedBySection);
                    applyFetcher.submit(
                      {
                        intent: "clear-leakage-settings",
                        section: activeSectionKey,
                      },
                      { method: "post" }
                    );
                    setApplyBanner({
                      tone: "info",
                      title: `Cleared saved ${activeSectionKey === "competitor" ? "Competitor Store" : "Your Store"} Profit Leakage Detector overrides across all pages.`,
                    });
                  };

                  return (
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <InlineStack gap="200" blockAlign="center">
                          <Text variant="headingSm" as="h3">
                            Manual Leakage Input Simulator (Selected Product)
                          </Text>
                          <Badge tone={hasAnyOverride ? "attention" : hasSavedOverrides ? "success" : "info"}>
                            {hasAnyOverride
                              ? "Manual Values Active"
                              : hasSavedOverrides
                                ? "Saved Leakage Active"
                                : "Using Catalog Defaults"}
                          </Badge>
                        </InlineStack>
                        <InlineStack gap="200" blockAlign="center">
                          {hasSavedOverrides && (
                            <Button size="slim" onClick={handleResetSavedLeakage}>
                              Clear Saved
                            </Button>
                          )}
                          {hasAnyOverride && (
                            <Button
                              size="slim"
                              onClick={() => {
                                setManualOverridesBySection((prev) => ({
                                  ...prev,
                                  [activeSectionKey]: {},
                                }));
                                setManualInputErrors({});
                              }}
                            >
                              Reset All to Saved Values
                            </Button>
                          )}
                          <Button
                            variant="primary"
                            size="slim"
                            onClick={handleApplyManualLeakage}
                            loading={applyFetcher.state !== "idle"}
                            disabled={!hasAnyOverride || analyzedProducts.length === 0}
                          >
                            Apply
                          </Button>
                        </InlineStack>
                      </InlineStack>

                      {applyBanner && (
                        <Banner
                          title={applyBanner.title}
                          tone={applyBanner.tone}
                          onDismiss={() => setApplyBanner(null)}
                        />
                      )}

                      <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                        <BlockStack gap="100">
                          <Text as="label" variant="bodyMd">
                            Select Product
                          </Text>
                          <Popover
                            active={productPickerOpen}
                            autofocusTarget="first-node"
                            preferredPosition="below"
                            preferredAlignment="left"
                            onClose={() => setProductPickerOpen(false)}
                            activator={
                              <Button
                                fullWidth
                                disclosure
                                textAlign="left"
                                onClick={() => setProductPickerOpen((open) => !open)}
                              >
                                {selectedManualProduct
                                  ? `${selectedManualProduct.title}${selectedManualProduct.variantTitle ? ` (${selectedManualProduct.variantTitle})` : ""}${selectedManualProduct.storeName ? ` (${selectedManualProduct.storeName})` : ""}`
                                  : "All Products (Store-Wide)"}
                              </Button>
                            }
                          >
                            <Box width="360px" maxWidth="90vw" padding="200">
                              <Scrollable shadow>
                                <BlockStack gap="100">
                                  <Button
                                    fullWidth
                                    textAlign="left"
                                    variant={selectedManualProductKey === "ALL" ? "secondary" : "tertiary"}
                                    onClick={() => {
                                      setSelectedManualProductKey("ALL");
                                      setProductPickerOpen(false);
                                    }}
                                  >
                                    <InlineStack align="space-between" blockAlign="center" gap="200">
                                      <InlineStack gap="200" blockAlign="center">
                                        <Icon source={ProductIcon} tone="base" />
                                        <Text as="span" variant="bodyMd" fontWeight="semibold">
                                          All Products (Store-Wide)
                                        </Text>
                                      </InlineStack>
                                      {selectedManualProductKey === "ALL" && (
                                        <Icon source={CheckIcon} tone="success" />
                                      )}
                                    </InlineStack>
                                  </Button>

                                  {analyzedProducts.map((item) => {
                                    const key = item.itemKey || item.variantId || item.productId;
                                    const isSelected = key === selectedManualProductKey;
                                    return (
                                      <Button
                                        key={key}
                                        fullWidth
                                        textAlign="left"
                                        variant={isSelected ? "secondary" : "tertiary"}
                                        onClick={() => {
                                          setSelectedManualProductKey(key);
                                          setProductPickerOpen(false);
                                        }}
                                      >
                                        <InlineStack align="space-between" blockAlign="center" gap="300" wrap={false}>
                                          <InlineStack gap="300" blockAlign="center" wrap={false}>
                                            <Thumbnail
                                              source={item.imageUrl || ProductIcon}
                                              alt={item.title}
                                              size="small"
                                            />
                                            <BlockStack gap="050">
                                              <Text as="span" variant="bodyMd" fontWeight="medium">
                                                {item.title}
                                                {item.variantTitle ? ` (${item.variantTitle})` : ""}
                                              </Text>
                                              <Text as="span" variant="bodySm" tone="subdued">
                                                {item.storeName ? `${item.storeName} · ` : ""}SKU: {item.sku || "N/A"} · ${Number(item.salePrice || 0).toFixed(2)}
                                              </Text>
                                            </BlockStack>
                                          </InlineStack>
                                          {isSelected && <Icon source={CheckIcon} tone="success" />}
                                        </InlineStack>
                                      </Button>
                                    );
                                  })}
                                </BlockStack>
                              </Scrollable>
                            </Box>
                          </Popover>
                        </BlockStack>
                        <PercentageField
                          label="Compounding Discount (%)"
                          min={0}
                          max={100}
                          value={activeManualOverride.discountPercent || ""}
                          onChange={(val) => updateManualField("discountPercent", val)}
                          error={manualInputErrors.discountPercent}
                          placeholder="Leave blank for default"
                          helpText="Deducted % of selling price"
                          autoComplete="off"
                        />
                        <DollarField
                          label="Transaction Fee ($/unit)"
                          step="0.1"
                          value={activeManualOverride.gatewayFee || ""}
                          onChange={(val) => updateManualField("gatewayFee", val)}
                          error={manualInputErrors.gatewayFee}
                          placeholder="Leave blank for default"
                          helpText="Deducted after discount"
                          autoComplete="off"
                        />
                        <DollarField
                          label="Customer Return Cost ($/unit)"
                          step="0.25"
                          value={activeManualOverride.returnLoss || ""}
                          onChange={(val) => updateManualField("returnLoss", val)}
                          error={manualInputErrors.returnLoss}
                          placeholder="Leave blank for default"
                          helpText="Deducted after transaction fee"
                          autoComplete="off"
                        />
                      </InlineGrid>

                      {previewProduct && (
                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="150">
                            <InlineStack align="space-between" blockAlign="center" wrap>
                              <Text variant="bodySm" fontWeight="bold" as="span">
                                Sequential Profit Leakage Waterfall - {previewProduct.title}
                                {previewProduct.variantTitle ? ` (${previewProduct.variantTitle})` : ""}
                              </Text>
                              <Badge tone="info">Synced Across All Pages</Badge>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">Selling Price</Text>
                              <Text variant="bodyXs" fontWeight="semibold">${previewProduct.salePrice.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">
                                Less: Base &amp; Hidden Costs (AI Profit Calculator + Hidden Cost Detector)
                              </Text>
                              <Text variant="bodyXs" tone="critical">-${previewProduct.baseCosts.toFixed(2)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" fontWeight="semibold">Profit After Base &amp; Hidden Costs</Text>
                              <Text variant="bodyXs" fontWeight="semibold">${previewProduct.profitAfterBaseCosts.toFixed(2)}</Text>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="caution">
                                Less: Discounting ({previewProduct.discountPercent}% of ${previewProduct.salePrice.toFixed(2)})
                              </Text>
                              <Text variant="bodyXs" tone="caution">
                                -${previewProduct.discountPerUnit.toFixed(2)} → ${previewProduct.profitAfterDiscount.toFixed(2)}
                              </Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">
                                Less: Transaction Fee
                              </Text>
                              <Text variant="bodyXs" tone="critical">
                                -${previewProduct.gatewayFee.toFixed(2)} → ${previewProduct.profitAfterTransactionFee.toFixed(2)}
                              </Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="critical">
                                Less: Customer Return Cost
                              </Text>
                              <Text variant="bodyXs" tone="critical">
                                -${previewProduct.returnLoss.toFixed(2)} → ${previewProduct.netProfit.toFixed(2)}
                              </Text>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">
                                Total Leakage Deductions (${previewProduct.discountPerUnit.toFixed(2)} + ${previewProduct.gatewayFee.toFixed(2)} + ${previewProduct.returnLoss.toFixed(2)})
                              </Text>
                              <Text variant="bodyXs" fontWeight="semibold" tone="critical">
                                -${previewProduct.combinedPatternLeak.toFixed(2)}
                              </Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">
                                Total All Costs (Base/Hidden ${previewProduct.baseCosts.toFixed(2)} + Leakage ${previewProduct.combinedPatternLeak.toFixed(2)})
                              </Text>
                              <Text variant="bodyXs" fontWeight="semibold">
                                ${previewProduct.totalDeductions.toFixed(2)}
                              </Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" fontWeight="bold" tone={previewProduct.netProfit > 0 ? "success" : "critical"}>
                                Final Profit &amp; Margin Result
                              </Text>
                              <Text variant="bodySm" fontWeight="bold" tone={previewProduct.netProfit > 0 ? "success" : "critical"}>
                                ${previewProduct.netProfit.toFixed(2)} ({previewProduct.netMarginPercent}%)
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        </Box>
                      )}
                    </BlockStack>
                  );
                })()}
              </Card>

              {/* Critical Bleed Warning Banner */}
              {stats.flaggedCount > 0 && (
                <Banner
                  title={`Flagged Profit Leakage: ${stats.flaggedCount} Product${stats.flaggedCount === 1 ? " is" : "s are"} in Negative or Marginal Territory`}
                  tone="critical"
                >
                  <p>
                    Discounts, transaction fees, and amortized return losses are compared with each product&apos;s fully
                    loaded net margin. Saved profit snapshots show margin changes between updates; they are not
                    transaction-level order history.
                  </p>
                </Banner>
              )}

              {/* Navigation Tabs between Merchant Store & Competitor Benchmark */}
              <Card padding="0">
                <Tabs tabs={tabs} selected={selectedTab} onSelect={handleTabChange} fitted />
              </Card>

              {/* Search & Filters Card */}
              <Card>
                <BlockStack gap="400">
                  <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                    <TextField
                      label="Search product or SKU"
                      value={searchValue}
                      onChange={setSearchValue}
                      placeholder="e.g. GaN Charger, CHG-100W"
                      prefix={<Icon source={SearchIcon} />}
                      autoComplete="off"
                      clearButton
                      onClearButtonClick={() => setSearchValue("")}
                    />

                    <Select
                      label="Leakage Severity"
                      options={severityOptions}
                      value={selectedSeverity}
                      onChange={setSelectedSeverity}
                    />

                    <Select
                      label="Sort Order"
                      options={sortOptions}
                      value={sortBy}
                      onChange={setSortBy}
                    />
                  </InlineGrid>
                </BlockStack>
              </Card>

              {selectedTab === 2 ? (
                /* SECTION: COMPARISON STORE LEAKAGE */
                <PlanLockOverlay
                  isLocked={planLimits.lockComparisonSection}
                  title="Comparison Store Leakage Locked"
                  description="Comparison Store Leakage requires Essential or Professional plan. Upgrade to unlock."
                >
                  <BlockStack gap="400">
                    <Card>
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <BlockStack gap="100">
                            <Text variant="headingMd" as="h2">
                              Comparison Store Leakage
                            </Text>
                            <Text variant="bodySm" tone="subdued" as="p">
                              Compare a Merchant Own Store product against a Competitor Store product across discounts, transaction fees, customer returns, and net margin.
                            </Text>
                          </BlockStack>
                          <Badge tone="info">Leakage Arbitrage</Badge>
                        </InlineStack>

                        <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                          <BlockStack gap="100">
                            <Select
                              label="Select Merchant Own Store Product"
                              options={
                                merchantComparisonOptions.length > 0
                                  ? merchantComparisonOptions
                                  : [{ label: "No merchant products available", value: "" }]
                              }
                              value={effectiveComparisonMerchantKey}
                              onChange={(val) => setComparisonMerchantKey(val)}
                            />
                            <Text variant="bodyXs" tone="subdued" as="p">
                              Source: Merchant Own Store Leakage
                            </Text>
                          </BlockStack>

                          <BlockStack gap="100">
                            <Select
                              label="Select Competitor Store Product"
                              options={
                                competitorComparisonOptions.length > 0
                                  ? competitorComparisonOptions
                                  : [{ label: "No competitor profiles available", value: "" }]
                              }
                              value={effectiveComparisonCompetitorKey}
                              onChange={(val) => setComparisonCompetitorKey(val)}
                            />
                            <Text variant="bodyXs" tone="subdued" as="p">
                              Source: Competitor Store Leakage
                            </Text>
                          </BlockStack>
                        </InlineGrid>

                        <InlineGrid columns={{ xs: 1, md: "1fr 1fr" }} gap="400">
                          {/* Left: Merchant & Competitor Product Leakage Cards */}
                          <BlockStack gap="300">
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
                                    <Text variant="bodyMd" fontWeight="bold" as="p">
                                      {selectedComparisonMerchant
                                        ? `${selectedComparisonMerchant.title}${selectedComparisonMerchant.variantTitle ? ` (${selectedComparisonMerchant.variantTitle})` : ""}`
                                        : "No Merchant Product Selected"}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      SKU: {selectedComparisonMerchant?.sku || "N/A"} · Price: ${Number(selectedComparisonMerchant?.salePrice || 0).toFixed(2)}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Discount: -${Number(selectedComparisonMerchant?.discountPerUnit || 0).toFixed(2)} · Fee: -${Number(selectedComparisonMerchant?.gatewayFee || 0).toFixed(2)} · Return: -${Number(selectedComparisonMerchant?.returnLoss || 0).toFixed(2)}
                                    </Text>
                                    <Text variant="bodySm" as="p">
                                      Total Leak:{" "}
                                      <Text as="span" fontWeight="bold" tone="critical">
                                        -${Number(selectedComparisonMerchant?.combinedPatternLeak || 0).toFixed(2)}/unit
                                      </Text>{" "}
                                      | Net Profit:{" "}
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
                                      source={selectedComparisonCompetitor?.imageUrl || ProductIcon}
                                      alt={selectedComparisonCompetitor?.title || "Competitor Product"}
                                    />
                                  </Box>
                                  <BlockStack gap="050">
                                    <Text variant="bodyMd" fontWeight="bold" as="p">
                                      {selectedComparisonCompetitor?.title || "No Competitor Product Selected"}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Store: {selectedComparisonCompetitor?.storeName || "N/A"} · Price: ${Number(selectedComparisonCompetitor?.salePrice || 0).toFixed(2)}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Discount: -${Number(selectedComparisonCompetitor?.discountPerUnit || 0).toFixed(2)} · Fee: -${Number(selectedComparisonCompetitor?.gatewayFee || 0).toFixed(2)} · Return: -${Number(selectedComparisonCompetitor?.returnLoss || 0).toFixed(2)}
                                    </Text>
                                    <Text variant="bodySm" as="p">
                                      Total Leak:{" "}
                                      <Text as="span" fontWeight="bold" tone="critical">
                                        -${Number(selectedComparisonCompetitor?.combinedPatternLeak || 0).toFixed(2)}/unit
                                      </Text>{" "}
                                      | Net Profit:{" "}
                                      <Text
                                        as="span"
                                        fontWeight="bold"
                                        tone={Number(selectedComparisonCompetitor?.netProfit || 0) >= 0 ? "success" : "critical"}
                                      >
                                        ${Number(selectedComparisonCompetitor?.netProfit || 0).toFixed(2)}
                                      </Text>{" "}
                                      ({Number(selectedComparisonCompetitor?.netMarginPercent || 0).toFixed(1)}%)
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              </BlockStack>
                            </Card>
                          </BlockStack>

                          {/* Right: Head-to-Head Leakage Arbitrage Breakdown */}
                          <Card>
                            <BlockStack gap="300">
                              <InlineStack align="space-between" blockAlign="center" wrap>
                                <Text variant="headingSm" as="h4">
                                  Head-to-Head Leakage Arbitrage
                                </Text>
                                <Badge tone="magic">Store vs Competitor</Badge>
                              </InlineStack>

                              <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                  <BlockStack gap="050">
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Unit Leakage Diff
                                    </Text>
                                    <Text
                                      variant="bodyMd"
                                      fontWeight="bold"
                                      tone={calcComparisonLeakage.unitLeakDiff <= 0 ? "success" : "critical"}
                                      as="p"
                                    >
                                      {calcComparisonLeakage.unitLeakDiff < 0
                                        ? `-$${Math.abs(calcComparisonLeakage.unitLeakDiff).toFixed(2)} (Less Leak)`
                                        : calcComparisonLeakage.unitLeakDiff > 0
                                          ? `+$${calcComparisonLeakage.unitLeakDiff.toFixed(2)} (More Leak)`
                                          : "$0.00 (Same)"}
                                    </Text>
                                  </BlockStack>
                                </Box>

                                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                  <BlockStack gap="050">
                                    <Text variant="bodyXs" tone="subdued" as="p">
                                      Net Profit Edge / Unit
                                    </Text>
                                    <Text
                                      variant="bodyMd"
                                      fontWeight="bold"
                                      tone={calcComparisonLeakage.profitDiff >= 0 ? "success" : "critical"}
                                      as="p"
                                    >
                                      {calcComparisonLeakage.profitDiff >= 0
                                        ? `+$${calcComparisonLeakage.profitDiff.toFixed(2)}`
                                        : `-$${Math.abs(calcComparisonLeakage.profitDiff).toFixed(2)}`}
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
                                      tone={calcComparisonLeakage.marginDiff >= 0 ? "success" : "critical"}
                                      as="p"
                                    >
                                      {calcComparisonLeakage.marginDiff >= 0
                                        ? `+${calcComparisonLeakage.marginDiff.toFixed(1)}%`
                                        : `${calcComparisonLeakage.marginDiff.toFixed(1)}%`}
                                    </Text>
                                  </BlockStack>
                                </Box>
                              </InlineGrid>

                              <Box background="bg-surface-secondary" padding="250" borderRadius="200">
                                <BlockStack gap="100">
                                  <InlineStack align="space-between">
                                    <Text variant="bodyXs" tone="subdued">Discount Leakage Diff / unit</Text>
                                    <Text variant="bodyXs" fontWeight="semibold" tone={calcComparisonLeakage.discountDiff <= 0 ? "success" : "critical"}>
                                      {calcComparisonLeakage.discountDiff <= 0
                                        ? `-$${Math.abs(calcComparisonLeakage.discountDiff).toFixed(2)}`
                                        : `+$${calcComparisonLeakage.discountDiff.toFixed(2)}`}
                                    </Text>
                                  </InlineStack>
                                  <InlineStack align="space-between">
                                    <Text variant="bodyXs" tone="subdued">Transaction Fee Diff / unit</Text>
                                    <Text variant="bodyXs" fontWeight="semibold" tone={calcComparisonLeakage.feeDiff <= 0 ? "success" : "critical"}>
                                      {calcComparisonLeakage.feeDiff <= 0
                                        ? `-$${Math.abs(calcComparisonLeakage.feeDiff).toFixed(2)}`
                                        : `+$${calcComparisonLeakage.feeDiff.toFixed(2)}`}
                                    </Text>
                                  </InlineStack>
                                  <InlineStack align="space-between">
                                    <Text variant="bodyXs" tone="subdued">Customer Return Cost Diff / unit</Text>
                                    <Text variant="bodyXs" fontWeight="semibold" tone={calcComparisonLeakage.returnDiff <= 0 ? "success" : "critical"}>
                                      {calcComparisonLeakage.returnDiff <= 0
                                        ? `-$${Math.abs(calcComparisonLeakage.returnDiff).toFixed(2)}`
                                        : `+$${calcComparisonLeakage.returnDiff.toFixed(2)}`}
                                    </Text>
                                  </InlineStack>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text variant="bodyXs" fontWeight="semibold">Monthly Leakage Difference</Text>
                                    <Text variant="bodyXs" fontWeight="bold" tone={calcComparisonLeakage.monthlyLeakDiff <= 0 ? "success" : "critical"}>
                                      {calcComparisonLeakage.monthlyLeakDiff <= 0
                                        ? `-$${Math.abs(calcComparisonLeakage.monthlyLeakDiff).toLocaleString()} / mo`
                                        : `+$${calcComparisonLeakage.monthlyLeakDiff.toLocaleString()} / mo`}
                                    </Text>
                                  </InlineStack>
                                </BlockStack>
                              </Box>

                              <Box background="bg-surface-magic-subdued" padding="250" borderRadius="200">
                                <BlockStack gap="050">
                                  <Text variant="bodyXs" fontWeight="bold" tone="magic" as="p">
                                    AI Leakage Verdict
                                  </Text>
                                  <Text variant="bodyXs" as="p">
                                    {calcComparisonLeakage.verdict}
                                  </Text>
                                </BlockStack>
                              </Box>
                            </BlockStack>
                          </Card>
                        </InlineGrid>
                      </BlockStack>
                    </Card>

                    {/* Comparison Store Leakage Matrix */}
                    <Card padding="0">
                      <Box padding="400">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <BlockStack gap="050">
                            <Text variant="headingSm" as="h3">
                              Comparison Store Leakage Matrix
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="p">
                              Side-by-side leakage comparison across all paired Merchant &amp; Competitor products ({comparisonLeakageRows.length} pairs).
                            </Text>
                          </BlockStack>
                        </InlineStack>
                      </Box>
                      {comparisonLeakageRows.length === 0 ? (
                        <Box padding="600">
                          <Text tone="subdued" alignment="center" as="p">
                            {!searchValue.trim() && selectedSeverity === "ALL"
                              ? "No competitor profiles found. Add competitor products in AI Profit Calculator or Hidden Cost Detector to compare store leakage."
                              : "No comparison pairs match the current filters."}
                          </Text>
                        </Box>
                      ) : mdUp ? (
                        <IndexTable
                          resourceName={{ singular: "comparison pair", plural: "comparison pairs" }}
                          itemCount={paginatedComparisonRows.length}
                          headings={[
                            { title: "Your Store Product" },
                            { title: "Competitor Target" },
                            { title: "Your Leakage / Unit" },
                            { title: "Competitor Leakage / Unit" },
                            { title: "Leakage Diff" },
                            { title: "Net Margin Comparison" },
                            { title: "Actions" },
                          ]}
                          selectable={false}
                        >
                          {paginatedComparisonRows.map((row, idx) => (
                            <IndexTable.Row id={`cmp-leak-${row.rowKey}-${idx}`} key={`cmp-leak-${row.rowKey}-${idx}`} position={idx}>
                              <IndexTable.Cell>
                                <InlineStack gap="200" blockAlign="center" wrap={false}>
                                  <Thumbnail
                                    size="small"
                                    source={row.merchant?.imageUrl || ProductIcon}
                                    alt={row.merchant?.title || "Merchant Product"}
                                  />
                                  <BlockStack gap="050">
                                    <InlineStack gap="150" blockAlign="center" wrap>
                                      <Text variant="bodySm" fontWeight="semibold" as="span">
                                        {row.merchant?.title || "N/A"}
                                      </Text>
                                      {row.merchant?.variantTitle && row.merchant.variantTitle !== "Default Title" && (
                                        <Badge tone="attention" size="small">
                                          {row.merchant.variantTitle}
                                        </Badge>
                                      )}
                                    </InlineStack>
                                    <Text variant="bodyXs" tone="subdued" as="span">
                                      SKU: {row.merchant?.sku || "N/A"} · ${Number(row.merchant?.salePrice || 0).toFixed(2)}
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <InlineStack gap="200" blockAlign="center" wrap={false}>
                                  <Thumbnail
                                    size="small"
                                    source={row.competitor?.imageUrl || ProductIcon}
                                    alt={row.competitor?.title || "Competitor Product"}
                                  />
                                  <BlockStack gap="050">
                                    <Badge tone="magic">{row.competitor?.storeName || "Competitor"}</Badge>
                                    <Text variant="bodySm" fontWeight="medium" as="span">
                                      {row.competitor?.title || "N/A"}
                                    </Text>
                                    <Text variant="bodyXs" tone="subdued" as="span">
                                      Price: ${Number(row.competitor?.salePrice || 0).toFixed(2)}
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text variant="bodySm" fontWeight="semibold" tone="critical" as="span">
                                    -${Number(row.merchant?.combinedPatternLeak || 0).toFixed(2)}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="span">
                                    ${Number(row.merchant?.monthlyTotalLeak || 0).toLocaleString()}/mo
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text variant="bodySm" fontWeight="semibold" tone="critical" as="span">
                                    -${Number(row.competitor?.combinedPatternLeak || 0).toFixed(2)}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="span">
                                    ${Number(row.competitor?.monthlyTotalLeak || 0).toLocaleString()}/mo
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text
                                    variant="bodySm"
                                    fontWeight="bold"
                                    tone={row.unitLeakDiff <= 0 ? "success" : "critical"}
                                    as="span"
                                  >
                                    {row.unitLeakDiff <= 0
                                      ? `-$${Math.abs(row.unitLeakDiff).toFixed(2)}/unit`
                                      : `+$${row.unitLeakDiff.toFixed(2)}/unit`}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="span">
                                    {row.monthlyLeakDiff <= 0
                                      ? `-$${Math.abs(row.monthlyLeakDiff).toLocaleString()}/mo`
                                      : `+$${row.monthlyLeakDiff.toLocaleString()}/mo`}
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text variant="bodySm" fontWeight="semibold" as="span">
                                    {Number(row.merchant?.netMarginPercent || 0).toFixed(1)}% vs {Number(row.competitor?.netMarginPercent || 0).toFixed(1)}%
                                  </Text>
                                  <Text
                                    variant="bodyXs"
                                    tone={row.profitDiff >= 0 ? "success" : "critical"}
                                    as="span"
                                  >
                                    Edge: {row.profitDiff >= 0 ? `+$${row.profitDiff.toFixed(2)}` : `-$${Math.abs(row.profitDiff).toFixed(2)}`}
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>
                              <IndexTable.Cell>
                                <Button
                                  size="slim"
                                  variant="secondary"
                                  onClick={() => {
                                    if (row.merchant?.itemKey) setComparisonMerchantKey(row.merchant.itemKey);
                                    if (row.competitor?.itemKey) setComparisonCompetitorKey(row.competitor.itemKey);
                                    if (typeof window !== "undefined") {
                                      window.scrollTo({ top: 350, behavior: "smooth" });
                                    }
                                  }}
                                >
                                  Compare
                                </Button>
                              </IndexTable.Cell>
                            </IndexTable.Row>
                          ))}
                        </IndexTable>
                      ) : (
                        <Box padding="400">
                          <BlockStack gap="300">
                            {paginatedComparisonRows.map((row, idx) => (
                              <Box
                                key={`cmp-mob-${row.rowKey}-${idx}`}
                                padding="300"
                                background="bg-surface-secondary"
                                borderRadius="200"
                              >
                                <BlockStack gap="200">
                                  <InlineStack align="space-between" blockAlign="center" wrap>
                                    <Text variant="bodySm" fontWeight="bold">
                                      {row.merchant?.title || "N/A"} vs {row.competitor?.title || "N/A"}
                                    </Text>
                                    <Badge tone={row.unitLeakDiff <= 0 ? "success" : "critical"}>
                                      {row.unitLeakDiff <= 0
                                        ? `-$${Math.abs(row.unitLeakDiff).toFixed(2)}/unit`
                                        : `+$${row.unitLeakDiff.toFixed(2)}/unit`}
                                    </Badge>
                                  </InlineStack>
                                  <Text variant="bodyXs" tone="subdued">
                                    Your Leak: -${Number(row.merchant?.combinedPatternLeak || 0).toFixed(2)}/unit · Competitor Leak: -${Number(row.competitor?.combinedPatternLeak || 0).toFixed(2)}/unit
                                  </Text>
                                  <InlineStack align="space-between" blockAlign="center">
                                    <Text variant="bodyXs">
                                      Margin: {Number(row.merchant?.netMarginPercent || 0).toFixed(1)}% vs {Number(row.competitor?.netMarginPercent || 0).toFixed(1)}%
                                    </Text>
                                    <Button
                                      size="slim"
                                      onClick={() => {
                                        if (row.merchant?.itemKey) setComparisonMerchantKey(row.merchant.itemKey);
                                        if (row.competitor?.itemKey) setComparisonCompetitorKey(row.competitor.itemKey);
                                      }}
                                    >
                                      Compare
                                    </Button>
                                  </InlineStack>
                                </BlockStack>
                              </Box>
                            ))}
                          </BlockStack>
                        </Box>
                      )}
                      <ListPagination
                        page={comparisonPage}
                        totalPages={comparisonTotalPages}
                        totalItems={comparisonTotalItems}
                        onPageChange={setComparisonPage}
                      />
                    </Card>
                  </BlockStack>
                </PlanLockOverlay>
              ) : (
                /* Polaris IndexTable for Leakage Analysis (Tab 0 & Tab 1) */
                <Card padding="0">
                  {analyzedProducts.length === 0 ? (
                    <Box padding="600">
                      <Text tone="subdued" alignment="center" as="p">
                        {selectedTab === 1 && !searchValue.trim() && selectedSeverity === "ALL"
                          ? "No competitor profiles found. Add competitor products in AI Profit Calculator or Hidden Cost Detector to analyze competitor store leakage."
                          : "No products match the current filters."}
                      </Text>
                    </Box>
                  ) : mdUp ? (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={paginatedAnalyzedProducts.length}
                      headings={[
                        { title: "Product" },
                        { title: "Base Profit" },
                        { title: "Discount (%)" },
                        { title: "Transaction Fee" },
                        { title: "Customer Return Cost" },
                        { title: "Monthly Leakage" },
                        { title: "Final Margin" },
                        { title: "Status" },
                        { title: "Actions" },
                      ]}
                      selectable={false}
                    >
                      {rowMarkup}
                    </IndexTable>
                  ) : (
                    <Box padding="400">
                      <BlockStack gap="300">
                        {mobileCardMarkup}
                      </BlockStack>
                    </Box>
                  )}
                  <ListPagination
                    page={analyzedPage}
                    totalPages={analyzedTotalPages}
                    totalItems={analyzedTotalItems}
                    onPageChange={setAnalyzedPage}
                  />
                </Card>
              )}

            </BlockStack>

            {/* Drilldown "Inspect & Plug Leak" Polaris Modal */}
            {activeModalProduct && (
              <Modal
                open={Boolean(activeModalProduct)}
                onClose={handleCloseModal}
                title={`Inspect & Plug Leak: ${activeModalProduct.title}`}
                primaryAction={{
                  content: "Open Smart Pricing Advisor",
                  onAction: () => {
                    handleCloseModal();
                    navigate("/app/smart-pricing-advisor");
                  },
                }}
                secondaryActions={[
                  {
                    content: "Close",
                    onAction: handleCloseModal,
                  },
                ]}
              >
                <Modal.Section>
                  <Box paddingInline={{ xs: "300", sm: "0" }}>
                    <BlockStack gap="400">
                      <Banner
                        title={`Primary Profit Culprit: ${activeModalProduct.primaryLeak}`}
                        tone={activeModalProduct.severityTone}
                      >
                        <p>{activeModalProduct.recommendedFix}</p>
                      </Banner>

                      <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                        <BlockStack gap="200">
                          <InlineStack align="space-between" blockAlign="center">
                            <Text variant="headingSm" as="h4">Saved Profit History</Text>
                            <Badge tone={activeModalProduct.profitTrend.snapshots.length > 1 ? "info" : "attention"}>
                              {activeModalProduct.profitTrend.snapshots.length > 1
                                ? `${activeModalProduct.profitTrend.snapshots.length} snapshots`
                                : "History building"}
                            </Badge>
                          </InlineStack>
                          <Text variant="bodyXs" tone="subdued" as="p">
                            Margin snapshots are recorded when product costs are saved. They show saved estimate changes,
                            not actual order-by-order performance.
                          </Text>
                          {activeModalProduct.profitTrend.snapshots.length > 0 ? (
                            activeModalProduct.profitTrend.snapshots.map((snapshot, index) => (
                              <InlineStack key={`${snapshot.savedAt || "snapshot"}-${index}`} align="space-between" blockAlign="center">
                                <Text variant="bodySm" as="span">
                                  {snapshot.savedAt && !Number.isNaN(Date.parse(snapshot.savedAt))
                                    ? new Date(snapshot.savedAt).toLocaleDateString()
                                    : "Saved snapshot"}
                                </Text>
                                <BlockStack gap="050" align="end">
                                  <Text variant="bodySm" as="span">
                                    {Number(snapshot.netMarginPercent || 0).toFixed(1)}% margin · ${Number(snapshot.netProfit || 0).toFixed(2)} / unit
                                  </Text>
                                  {snapshot.discountPerUnit !== undefined &&
                                    snapshot.gatewayFee !== undefined &&
                                    snapshot.amortizedReturnLoss !== undefined && (
                                      <Text variant="bodyXs" tone="subdued" as="span">
                                        Discounts ${Number(snapshot.discountPerUnit).toFixed(2)} · Fees ${Number(snapshot.gatewayFee).toFixed(2)} · Returns ${Number(snapshot.amortizedReturnLoss).toFixed(2)} / unit
                                      </Text>
                                    )}
                                </BlockStack>
                              </InlineStack>
                            ))
                          ) : (
                            <Text variant="bodySm" tone="subdued" as="p">
                              No saved profit history yet. Save this product&apos;s cost profile to start tracking changes.
                            </Text>
                          )}
                        </BlockStack>
                      </Box>

                      <InlineGrid columns={2} gap="300">
                        <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="subdued">Retail Selling Price</Text>
                          <Text variant="headingMd">${activeModalProduct.salePrice.toFixed(2)}</Text>
                        </Box>
                        <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="subdued">COGS + Freight</Text>
                          <Text variant="headingMd">${(activeModalProduct.cogs + activeModalProduct.shippingCost).toFixed(2)}</Text>
                        </Box>
                        <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="caution">Discount Per Unit</Text>
                          <Text variant="headingMd" tone="caution">-${activeModalProduct.discountPerUnit.toFixed(2)}</Text>
                        </Box>
                        <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="critical">Return Loss Per Unit</Text>
                          <Text variant="headingMd" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                        </Box>
                      </InlineGrid>

                      {/* Sequential Profit Leakage Waterfall Breakdown */}
                      <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between">
                            <Text variant="bodySm" fontWeight="bold">Sequential Profit Leakage Waterfall:</Text>
                            <Badge tone="info">Per Unit Breakdown</Badge>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">Selling Price</Text>
                            <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.salePrice.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">
                              &nbsp;&nbsp;less: Base &amp; Hidden Costs (AI Profit Calculator + Hidden Cost Detector)
                            </Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.baseCosts.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" fontWeight="semibold">Profit After Base &amp; Hidden Costs</Text>
                            <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.profitAfterBaseCosts.toFixed(2)}</Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="caution">
                              &nbsp;&nbsp;less: Discounting ({activeModalProduct.discountPercent}% of ${activeModalProduct.salePrice.toFixed(2)})
                            </Text>
                            <Text variant="bodyXs" tone="caution">
                              -${activeModalProduct.discountPerUnit.toFixed(2)} → ${activeModalProduct.profitAfterDiscount.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: Transaction Fee</Text>
                            <Text variant="bodyXs" tone="critical">
                              -${activeModalProduct.gatewayFee.toFixed(2)} → ${activeModalProduct.profitAfterTransactionFee.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="critical">&nbsp;&nbsp;less: Customer Return Cost</Text>
                            <Text variant="bodyXs" tone="critical">
                              -${activeModalProduct.returnLoss.toFixed(2)} → ${activeModalProduct.netProfit.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}>
                              Final Profit &amp; Margin
                            </Text>
                            <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}>
                              ${activeModalProduct.netProfit.toFixed(2)} ({activeModalProduct.netMarginPercent}%)
                            </Text>
                          </InlineStack>
                        </BlockStack>
                      </Box>

                      <Divider />

                      <Text variant="headingSm" as="h4">
                        Simulate Margin Recovery
                      </Text>
                      <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                        {(() => {
                          const handlePlugSimChange = (field, val, setter) => {
                            if (val !== "" && activeModalProduct) {
                              const currentVals = {
                                discountPercent: plugSimulationDiscount,
                                gatewayFee: plugSimulationGatewayFee,
                                returnLoss: plugSimulationReturnCost,
                              };
                              const currentWaterfall = computeLeakageWaterfall({
                                salePrice: activeModalProduct.salePrice,
                                baseCosts: activeModalProduct.baseCosts,
                                discountPercent: Math.min(100, parseFloat(currentVals.discountPercent) || 0),
                                transactionFee: parseFloat(currentVals.gatewayFee) || 0,
                                customerReturnCost: parseFloat(currentVals.returnLoss) || 0,
                              });
                              const nextVals = { ...currentVals, [field]: val };
                              const nextWaterfall = computeLeakageWaterfall({
                                salePrice: activeModalProduct.salePrice,
                                baseCosts: activeModalProduct.baseCosts,
                                discountPercent: Math.min(100, parseFloat(nextVals.discountPercent) || 0),
                                transactionFee: parseFloat(nextVals.gatewayFee) || 0,
                                customerReturnCost: parseFloat(nextVals.returnLoss) || 0,
                              });
                              const oldNum = parseFloat(currentVals[field]) || 0;
                              const newNum = parseFloat(val) || 0;
                              if (
                                nextWaterfall.rawFinalNetProfit < 0 &&
                                (currentWaterfall.rawFinalNetProfit >= 0 || newNum > oldNum)
                              ) {
                                setPlugSimulationErrors((prev) => ({
                                  ...prev,
                                  [field]:
                                    "Not a valid value: total costs exceed selling price and would cause negative profit.",
                                }));
                                return;
                              }
                              if (nextWaterfall.rawFinalNetProfit >= 0) {
                                setPlugSimulationErrors({});
                              } else {
                                setPlugSimulationErrors((prev) => {
                                  const next = { ...prev };
                                  delete next[field];
                                  return next;
                                });
                              }
                            } else {
                              setPlugSimulationErrors((prev) => {
                                const next = { ...prev };
                                delete next[field];
                                return next;
                              });
                            }
                            setter(val);
                          };
                          return (
                            <>
                              <PercentageField
                                label="Simulated Discount (%)"
                                min={0}
                                max={100}
                                value={plugSimulationDiscount}
                                onChange={(val) =>
                                  handlePlugSimChange("discountPercent", val, setPlugSimulationDiscount)
                                }
                                error={plugSimulationErrors.discountPercent}
                                helpText="Discount % deducted from profit after base & hidden costs."
                              />
                              <DollarField
                                label="Simulated Transaction Fee ($)"
                                step="0.1"
                                value={plugSimulationGatewayFee}
                                onChange={(val) =>
                                  handlePlugSimChange("gatewayFee", val, setPlugSimulationGatewayFee)
                                }
                                error={plugSimulationErrors.gatewayFee}
                                helpText="Transaction fee deducted after discount."
                              />
                              <DollarField
                                label="Simulated Customer Return Cost ($)"
                                step="0.25"
                                value={plugSimulationReturnCost}
                                onChange={(val) =>
                                  handlePlugSimChange("returnLoss", val, setPlugSimulationReturnCost)
                                }
                                error={plugSimulationErrors.returnLoss}
                                helpText="Customer return cost deducted after transaction fee."
                              />
                            </>
                          );
                        })()}
                      </InlineGrid>

                      {(() => {
                        const simWaterfall = computeLeakageWaterfall({
                          salePrice: activeModalProduct.salePrice,
                          baseCosts: activeModalProduct.baseCosts,
                          discountPercent: parseFloat(plugSimulationDiscount) || 0,
                          transactionFee: parseFloat(plugSimulationGatewayFee) || 0,
                          customerReturnCost: parseFloat(plugSimulationReturnCost) || 0,
                        });
                        const simNetProfit = simWaterfall.finalNetProfit;
                        const simMargin = simWaterfall.netMarginPercent;
                        const recoveredPerMonth = (simNetProfit - activeModalProduct.netProfit) * activeModalProduct.monthlyVolume;

                        return (
                          <Box background="bg-surface-success-subdued" padding="400" borderRadius="200">
                            <InlineStack align="space-between" blockAlign="center">
                              <BlockStack gap="050">
                                <Text variant="bodyMd" fontWeight="semibold" tone="success">
                                  Simulated Margin: {simMargin.toFixed(1)}% (${simNetProfit.toFixed(2)}/unit)
                                </Text>
                                <Text variant="bodyXs" tone="subdued">
                                  Original: {activeModalProduct.netMarginPercent}% (${activeModalProduct.netProfit.toFixed(2)}/unit)
                                </Text>
                              </BlockStack>
                              <BlockStack gap="050" align="end">
                                <Text variant="headingSm" tone="success">
                                  +${Math.max(0, Math.round(recoveredPerMonth)).toLocaleString()}/mo
                                </Text>
                                <Text variant="bodyXs" tone="subdued">
                                  Recovered Profit
                                </Text>
                              </BlockStack>
                            </InlineStack>
                          </Box>
                        );
                      })()}
                    </BlockStack>
                  </Box>
                </Modal.Section>
              </Modal>
            )}
          </>
        )}
      </Box>
    </Page>
  );
}

