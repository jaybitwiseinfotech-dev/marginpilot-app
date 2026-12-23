import { useState, useMemo, useEffect } from "react";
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
  Banner,
  Box,
  Divider,
  TextField,
  Select,
  IndexTable,
  Thumbnail,
  Icon,
  Modal,
  Checkbox,
  Tabs,
  Scrollable,
  useBreakpoints,
} from "@shopify/polaris";
import {
  ProductIcon,
  CalendarIcon,
  LightbulbIcon,
  RefreshIcon,
  DeleteIcon,
  ExportIcon,
  StarIcon,
  CashDollarIcon,
  AdjustIcon,
  ViewIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import { buildShopifyProductLookup, findShopifyMatch } from "../utils/shopifyProductMatch";
import {
  deleteShopifyAutomaticSaleDiscount,
} from "../utils/shopifyDiscount.server";
import {
  snapshotVariantsForProducts,
  applyCampaignPricesToStore,
  restoreCampaignPricesInStore,
  syncScheduledSalePrices,
  startSalePriceScheduler,
  scheduleExactTimersForShop,
  clearCampaignTimers,
} from "../utils/shopifySalePriceSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL (paginated)
  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for forecasting:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles for forecasting:", err.message);
  }

  // 3. Fetch Hidden Cost Detector overrides so projected profit matches across all pages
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

  // 4. Sync scheduled storefront sale prices & fetch Sale Campaigns
  startSalePriceScheduler();
  await syncScheduledSalePrices(admin, shop);

  let saleCampaigns = [];
  try {
    const scRes = await backendFetch(`${BACKEND_URL}/api/sales-campaigns?shop=${encodeURIComponent(shop)}`);
    if (scRes.ok) {
      const scData = await scRes.json();
      if (scData?.ok && Array.isArray(scData.data)) {
        saleCampaigns = scData.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Sale Campaigns API call error:", err.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary,
    saleCampaigns,
    activePlanKey,
  };
};

function formatCurrency(val, showSign = false) {
  const num = Number(val) || 0;
  const absFormatted = Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (num < 0) return `-$${absFormatted}`;
  if (showSign && num > 0) return `+$${absFormatted}`;
  return `$${absFormatted}`;
}

function formatWholeCurrency(val, showSign = false) {
  const num = Math.round(Number(val) || 0);
  const absFormatted = Math.abs(num).toLocaleString("en-US");
  if (num < 0) return `-$${absFormatted}`;
  if (showSign && num > 0) return `+$${absFormatted}`;
  return `$${absFormatted}`;
}

function addDaysToIsoDate(isoDate, days) {
  if (!isoDate) return "";
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  date.setUTCDate(date.getUTCDate() + Math.max(1, days));
  return date.toISOString().slice(0, 10);
}

function getLocalTodayStr(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getCurrentLocalMinutes(dateObj = new Date()) {
  return dateObj.getHours() * 60 + dateObj.getMinutes();
}

function minutesToHHMM(totalMinutes) {
  const clamped = Math.max(0, Math.min(1439, totalMinutes));
  const h = String(Math.floor(clamped / 60)).padStart(2, "0");
  const m = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function hhmmToMinutes(hhmm) {
  const [hStr, mStr] = String(hhmm || "00:00").split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function summarizeCampaignList(list = []) {
  let unitsSold = 0;
  let revenue = 0;
  let allCosts = 0;
  let netProfit = 0;
  let cogs = 0;
  let shipping = 0;
  let fee = 0;
  let activeCount = 0;
  let scheduledCount = 0;
  let endedCount = 0;
  let discountSum = 0;

  for (const c of list) {
    const m = c.metrics || {};
    unitsSold += Number(m.unitsSold || 0);
    revenue += Number(m.netSales || 0);
    allCosts += Number(m.totalAllCosts || 0);
    netProfit += Number(m.netProfit || 0);
    cogs += Number(m.totalCogs || 0);
    shipping += Number(m.totalShippingCost || 0);
    fee += Number(m.totalGatewayFee || 0);
    discountSum += Number(c.discountPercent || 0);
    if (c.status === "active") activeCount += 1;
    else if (c.status === "scheduled") scheduledCount += 1;
    else endedCount += 1;
  }

  const marginPercent = revenue > 0 ? Math.round((netProfit / revenue) * 1000) / 10 : 0;
  const avgDiscount = list.length > 0 ? Math.round((discountSum / list.length) * 10) / 10 : 0;

  return {
    totalCount: list.length,
    activeCount,
    scheduledCount,
    endedCount,
    unitsSold,
    revenue,
    allCosts,
    netProfit,
    cogs,
    shipping,
    fee,
    marginPercent,
    avgDiscount,
  };
}

function formatMinutes12h(totalMinutes) {
  const h24 = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "sync_orders") {
    try {
      const syncResult = await syncShopifyOrdersToBackend(admin, shop, { maxPages: 5 });
      return { ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

  if (intent === "create_merchant_sale") {
    try {
      const saleName = String(formData.get("saleName") || "").trim();
      const discountPercent = Number(formData.get("discountPercent") || 0);
      const startDate = String(formData.get("startDate") || "");
      const startTime = String(formData.get("startTime") || "00:00");
      const endDate = String(formData.get("endDate") || "");
      const endTime = String(formData.get("endTime") || "23:59");
      const selectedProducts = JSON.parse(String(formData.get("selectedProducts") || "[]"));

      if (!saleName || !startDate || !endDate || selectedProducts.length === 0) {
        return {
          ok: false,
          intent,
          error: "Please enter a Sale Name, Start/End Date & Time, and select at least one product.",
        };
      }

      const rawStartsAtIso = String(formData.get("startsAtIso") || "").trim();
      const rawEndsAtIso = String(formData.get("endsAtIso") || "").trim();
      const startsAtIso =
        rawStartsAtIso && !Number.isNaN(Date.parse(rawStartsAtIso))
          ? new Date(rawStartsAtIso).toISOString()
          : new Date(`${startDate}T${startTime}:00`).toISOString();
      const endsAtIso =
        rawEndsAtIso && !Number.isNaN(Date.parse(rawEndsAtIso))
          ? new Date(rawEndsAtIso).toISOString()
          : new Date(`${endDate}T${endTime}:00`).toISOString();

      // Snapshot original variant prices & compute sale prices for the selected product/variant(s)
      const variantSnapshots = await snapshotVariantsForProducts(
        admin,
        selectedProducts,
        discountPercent
      );

      // Apply immediately to storefront product variants if the sale window is already active;
      // otherwise the exact-time scheduler applies it automatically at startsAt.
      // (Skip Shopify Automatic Discount to avoid double-discounting at checkout.)
      const nowMs = Date.now();
      const startsMs = new Date(startsAtIso).getTime();
      const endsMs = new Date(endsAtIso).getTime();
      let priceApplied = false;
      if (variantSnapshots.length > 0 && nowMs >= startsMs && nowMs < endsMs) {
        priceApplied = await applyCampaignPricesToStore(admin, { variantSnapshots });
      }

      const res = await backendFetch(`${BACKEND_URL}/api/sales-campaigns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          type: "merchant",
          saleName,
          discountPercent,
          startDate,
          startTime,
          endDate,
          endTime,
          startsAt: startsAtIso,
          endsAt: endsAtIso,
          shopifyDiscountId: "",
          selectedProducts,
          variantSnapshots,
          priceApplied,
          priceRestored: false,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        return { ok: false, intent, error: json.error || "Failed to save sale campaign" };
      }

      startSalePriceScheduler();
      if (json.data) {
        scheduleExactTimersForShop(shop, [json.data]);
      }

      return { ok: true, intent, data: json.data };
    } catch (err) {
      return { ok: false, intent, error: err?.message || "Failed to create real store sale" };
    }
  }

  if (intent === "create_competitor_sale") {
    try {
      const competitorStoreName = String(formData.get("competitorStoreName") || "Competitor Store").trim();
      const saleName = String(formData.get("saleName") || "").trim();
      const discountPercent = Number(formData.get("discountPercent") || 0);
      const startDate = String(formData.get("startDate") || "");
      const startTime = String(formData.get("startTime") || "00:00");
      const endDate = String(formData.get("endDate") || "");
      const endTime = String(formData.get("endTime") || "23:59");
      const manualUnitsSold = Math.max(0, parseInt(formData.get("manualUnitsSold"), 10) || 0);
      const selectedProducts = JSON.parse(String(formData.get("selectedProducts") || "[]"));

      if (!saleName || !startDate || !endDate || selectedProducts.length === 0) {
        return {
          ok: false,
          intent,
          error: "Please enter Competitor Sale Name, Start/End Date & Time, and select at least one product.",
        };
      }

      const startsAtIso = new Date(`${startDate}T${startTime}:00`).toISOString();
      const endsAtIso = new Date(`${endDate}T${endTime}:59`).toISOString();

      const res = await backendFetch(`${BACKEND_URL}/api/sales-campaigns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          type: "competitor",
          competitorStoreName,
          saleName,
          discountPercent,
          startDate,
          startTime,
          endDate,
          endTime,
          startsAt: startsAtIso,
          endsAt: endsAtIso,
          selectedProducts,
          manualUnitsSold,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        return { ok: false, intent, error: json.error || "Failed to create competitor sale" };
      }
      return { ok: true, intent, data: json.data };
    } catch (err) {
      return { ok: false, intent, error: err?.message || "Failed to create competitor sale" };
    }
  }

  if (intent === "delete_sale_campaign") {
    try {
      const id = String(formData.get("id") || "");
      const shopifyDiscountId = String(formData.get("shopifyDiscountId") || "");
      clearCampaignTimers(id);
      // Restore original storefront prices if this campaign's sale prices are currently live
      try {
        const listRes = await backendFetch(`${BACKEND_URL}/api/sales-campaigns?shop=${encodeURIComponent(shop)}`);
        if (listRes.ok) {
          const listJson = await listRes.json();
          const camp = (listJson?.data || []).find((c) => String(c._id) === id);
          if (camp && camp.priceApplied && !camp.priceRestored && camp.variantSnapshots?.length) {
            await restoreCampaignPricesInStore(admin, camp);
          }
        }
      } catch (restoreErr) {
        console.error("Failed to restore prices on delete:", restoreErr);
      }
      if (shopifyDiscountId) {
        await deleteShopifyAutomaticSaleDiscount(admin, shopifyDiscountId);
      }
      await backendFetch(`${BACKEND_URL}/api/sales-campaigns/${encodeURIComponent(id)}?shop=${encodeURIComponent(shop)}`, {
        method: "DELETE",
      });
      return { ok: true, intent };
    } catch (err) {
      return { ok: false, intent, error: err?.message || "Failed to delete sale" };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "sales-forecasting",
      moduleLabel: "AI Sales Forecasting",
      title: "Synced catalog & sales forecasting",
      description: "Refreshed product demand baselines, costs, and profit projections.",
      route: "/app/sales-forecasting",
    });
  }

  return { ok: true };
};

export default function SalesForecastingPage() {
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });
  const {
    shopifyProducts = [],
    mongoProfiles = [],
    hiddenCostSummary = null,
    saleCampaigns = [],
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const campaignFetcher = useFetcher();
  const syncOrdersFetcher = useFetcher();
  const isSubmittingCampaign = campaignFetcher.state !== "idle";
  const isSyncingOrders = syncOrdersFetcher.state !== "idle";

  const [campaignTab, setCampaignTab] = useState(0);
  const [nowClock, setNowClock] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNowClock(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const localTodayStr = useMemo(() => getLocalTodayStr(nowClock), [nowClock]);
  const currentLocalMinutes = useMemo(() => getCurrentLocalMinutes(nowClock), [nowClock]);

  const todayStr = localTodayStr;
  const nextWeekStr = addDaysToIsoDate(todayStr, 7);

  // Merchant Real Store Sale Form State
  const [realSaleName, setRealSaleName] = useState("Weekend Flash Sale");
  const [realSaleDiscount, setRealSaleDiscount] = useState("15");
  const [realSaleDiscountError, setRealSaleDiscountError] = useState("");
  const [realSaleStartDate, setRealSaleStartDate] = useState(() => getLocalTodayStr());
  const [realSaleStartTime, setRealSaleStartTime] = useState(() =>
    minutesToHHMM(getCurrentLocalMinutes())
  );
  const [realSaleEndDate, setRealSaleEndDate] = useState(() =>
    addDaysToIsoDate(getLocalTodayStr(), 7)
  );
  const [realSaleEndTime, setRealSaleEndTime] = useState("23:59");
  const [realSaleSelectedMap, setRealSaleSelectedMap] = useState({});

  const realStartTimeOptions = useMemo(() => {
    const isToday = realSaleStartDate === localTodayStr;
    const opts = [];
    for (let mins = 0; mins < 1440; mins += 1) {
      const value = minutesToHHMM(mins);
      const label12 = formatMinutes12h(mins);
      const isPast = isToday && mins < currentLocalMinutes;
      opts.push({
        value,
        label: isPast ? `${label12} — Past Time (Disabled)` : label12,
        disabled: isPast,
      });
    }
    return opts;
  }, [realSaleStartDate, localTodayStr, currentLocalMinutes]);

  const realEndTimeOptions = useMemo(() => {
    const isToday = realSaleEndDate === localTodayStr;
    const isSameAsStart = realSaleEndDate === realSaleStartDate;
    const startMins = hhmmToMinutes(realSaleStartTime);
    const opts = [];
    for (let mins = 0; mins < 1440; mins += 1) {
      const value = minutesToHHMM(mins);
      const label12 = formatMinutes12h(mins);
      const isPastToday = isToday && mins <= currentLocalMinutes;
      const isBeforeStart = isSameAsStart && mins <= startMins;
      const disabled = isPastToday || isBeforeStart;
      opts.push({
        value,
        label: isPastToday
          ? `${label12} — Past Time (Disabled)`
          : isBeforeStart
            ? `${label12} — Before Start Time (Disabled)`
            : label12,
        disabled,
      });
    }
    return opts;
  }, [realSaleEndDate, realSaleStartDate, realSaleStartTime, localTodayStr, currentLocalMinutes]);

  useEffect(() => {
    if (realSaleStartDate && realSaleStartDate < localTodayStr) {
      setRealSaleStartDate(localTodayStr);
    }
    if (
      realSaleStartDate === localTodayStr &&
      hhmmToMinutes(realSaleStartTime) < currentLocalMinutes
    ) {
      setRealSaleStartTime(minutesToHHMM(currentLocalMinutes));
    }
  }, [realSaleStartDate, realSaleStartTime, localTodayStr, currentLocalMinutes]);

  useEffect(() => {
    const minEnd = realSaleStartDate || localTodayStr;
    if (realSaleEndDate && realSaleEndDate < minEnd) {
      setRealSaleEndDate(minEnd);
      return;
    }
    if (realSaleEndDate === realSaleStartDate) {
      const startMins = hhmmToMinutes(realSaleStartTime);
      const endMins = hhmmToMinutes(realSaleEndTime);
      const minAllowed =
        realSaleEndDate === localTodayStr
          ? Math.max(startMins, currentLocalMinutes)
          : startMins;
      if (endMins <= minAllowed) {
        if (minAllowed >= 1439) {
          setRealSaleEndDate(addDaysToIsoDate(realSaleStartDate, 1));
          setRealSaleEndTime("00:00");
        } else {
          setRealSaleEndTime(minutesToHHMM(minAllowed + 1));
        }
      }
    }
  }, [
    realSaleStartDate,
    realSaleStartTime,
    realSaleEndDate,
    realSaleEndTime,
    localTodayStr,
    currentLocalMinutes,
  ]);

  // Competitor Store Sale Form State
  const [compSaleStoreName, setCompSaleStoreName] = useState("Competitor Store");
  const [compSaleName, setCompSaleName] = useState("Rival Promo Event");
  const [compSaleDiscount, setCompSaleDiscount] = useState("20");
  const [compSaleDiscountError, setCompSaleDiscountError] = useState("");
  const [compSaleUnitsSold, setCompSaleUnitsSold] = useState("50");
  const [compSaleStartDate, setCompSaleStartDate] = useState(todayStr);
  const [compSaleStartTime, setCompSaleStartTime] = useState("00:00");
  const [compSaleEndDate, setCompSaleEndDate] = useState(nextWeekStr);
  const [compSaleEndTime, setCompSaleEndTime] = useState("23:59");
  const [compSaleSelectedMap, setCompSaleSelectedMap] = useState({});

  const merchantCampaigns = useMemo(
    () => (saleCampaigns || []).filter((c) => c.type !== "competitor"),
    [saleCampaigns]
  );
  const competitorCampaigns = useMemo(
    () => (saleCampaigns || []).filter((c) => c.type === "competitor"),
    [saleCampaigns]
  );

  const [comparisonProductId, setComparisonProductId] = useState("all");
  const [viewSaleCampaign, setViewSaleCampaign] = useState(null);

  const normalizeSaleProductKey = (sp) => {
    const raw = String(sp?.productId || "").trim();
    const numMatch = raw.match(/(\d+)$/);
    if (numMatch) return numMatch[1];
    if (raw) return raw.toLowerCase();
    return String(sp?.title || "").trim().toLowerCase();
  };

  const comparisonProductOptions = useMemo(() => {
    const variantByKey = new Map();
    for (const prof of mongoProfiles || []) {
      const k = normalizeSaleProductKey(prof);
      const cleanVar = prof.variantTitle && prof.variantTitle !== "Default Title" ? prof.variantTitle : "";
      if (k && cleanVar && !variantByKey.has(k)) {
        variantByKey.set(k, cleanVar);
      }
    }
    for (const sp of shopifyProducts || []) {
      const k = normalizeSaleProductKey({ productId: sp.id });
      const firstVar = sp.variants?.nodes?.[0]?.title || "";
      const cleanVar = firstVar && firstVar !== "Default Title" ? firstVar : "";
      if (k && cleanVar && !variantByKey.has(k)) {
        variantByKey.set(k, cleanVar);
      }
    }
    const map = new Map();
    for (const c of [...merchantCampaigns, ...competitorCampaigns]) {
      for (const sp of c.selectedProducts || []) {
        const key = normalizeSaleProductKey(sp);
        if (!key) continue;
        if (!map.has(key)) {
          const rawVar = sp.variantTitle || variantByKey.get(key) || "";
          const cleanVar = rawVar && rawVar !== "Default Title" ? rawVar : "";
          const baseTitle = sp.title || `Product ${key}`;
          map.set(key, {
            label: cleanVar ? `${baseTitle} [${cleanVar}]` : baseTitle,
            variantTitle: cleanVar,
          });
        }
      }
    }
    const opts = [{ label: "All Products", value: "all", variantTitle: "" }];
    for (const [value, info] of map.entries()) {
      opts.push({ label: info.label, value, variantTitle: info.variantTitle });
    }
    return opts;
  }, [merchantCampaigns, competitorCampaigns, mongoProfiles, shopifyProducts]);

  const filteredMerchantCompareCampaigns = useMemo(() => {
    if (comparisonProductId === "all") return merchantCampaigns;
    return merchantCampaigns.filter((c) =>
      (c.selectedProducts || []).some(
        (sp) => normalizeSaleProductKey(sp) === comparisonProductId
      )
    );
  }, [merchantCampaigns, comparisonProductId]);

  const filteredCompetitorCompareCampaigns = useMemo(() => {
    if (comparisonProductId === "all") return competitorCampaigns;
    return competitorCampaigns.filter((c) =>
      (c.selectedProducts || []).some(
        (sp) => normalizeSaleProductKey(sp) === comparisonProductId
      )
    );
  }, [competitorCampaigns, comparisonProductId]);

  const merchantSaleStats = useMemo(
    () => summarizeCampaignList(merchantCampaigns),
    [merchantCampaigns]
  );
  const competitorSaleStats = useMemo(
    () => summarizeCampaignList(competitorCampaigns),
    [competitorCampaigns]
  );

  const merchantCompareStats = useMemo(
    () => summarizeCampaignList(filteredMerchantCompareCampaigns),
    [filteredMerchantCompareCampaigns]
  );
  const competitorCompareStats = useMemo(
    () => summarizeCampaignList(filteredCompetitorCompareCampaigns),
    [filteredCompetitorCompareCampaigns]
  );

  const topCampaignKpis = useMemo(() => {
    const isComparison = campaignTab === 2;
    const isCompetitor = campaignTab === 1;
    if (isComparison) {
      return {
        isComparison: true,
        isCompetitor: false,
        totalCount: merchantCompareStats.totalCount + competitorCompareStats.totalCount,
        activeCount: merchantCompareStats.activeCount,
        scheduledCount: merchantCompareStats.scheduledCount,
        endedCount: merchantCompareStats.endedCount,
        unitsSold: merchantCompareStats.unitsSold - competitorCompareStats.unitsSold,
        revenue: merchantCompareStats.revenue - competitorCompareStats.revenue,
        allCosts: merchantCompareStats.allCosts - competitorCompareStats.allCosts,
        netProfit: merchantCompareStats.netProfit - competitorCompareStats.netProfit,
        cogs: merchantCompareStats.cogs,
        shipping: merchantCompareStats.shipping,
        fee: merchantCompareStats.fee,
        marginPercent:
          Math.round(
            (merchantCompareStats.marginPercent - competitorCompareStats.marginPercent) * 10
          ) / 10,
        avgDiscount:
          Math.round(
            (merchantCompareStats.avgDiscount - competitorCompareStats.avgDiscount) * 10
          ) / 10,
      };
    }
    const stats = isCompetitor ? competitorSaleStats : merchantSaleStats;
    return {
      isComparison: false,
      isCompetitor,
      ...stats,
    };
  }, [
    campaignTab,
    merchantSaleStats,
    competitorSaleStats,
    merchantCompareStats,
    competitorCompareStats,
  ]);
  const campaignTabs = useMemo(
    () => [
      {
        id: "merchant-real-sale",
        content: (
          <InlineStack gap="150" blockAlign="center">
            <span>Create &amp; Track Real Store Sale</span>
            <Badge size="small" tone={merchantCampaigns.length > 0 ? "success" : "info"}>
              {String(merchantCampaigns.length)}
            </Badge>
          </InlineStack>
        ),
        accessibilityLabel: "Create & Track Real Store Sale",
        panelID: "merchant-real-sale-panel",
      },
      {
        id: "competitor-store-sale",
        content: (
          <InlineStack gap="150" blockAlign="center">
            <span>Competitor Store Sale</span>
            <Badge size="small" tone="warning">
              {String(competitorCampaigns.length)}
            </Badge>
          </InlineStack>
        ),
        accessibilityLabel: "Competitor Store Sale",
        panelID: "competitor-store-sale-panel",
      },
      {
        id: "store-sales-comparison",
        content: (
          <InlineStack gap="150" blockAlign="center">
            <span>Merchant Own vs. Competitor Sales</span>
            <Badge size="small" tone="info">
              Compare
            </Badge>
          </InlineStack>
        ),
        accessibilityLabel: "Comparison of Merchant Own Store and Competitor Store Sales",
        panelID: "store-sales-comparison-panel",
      },
    ],
    [merchantCampaigns.length, competitorCampaigns.length]
  );

  // Competitor product choices from saved Competitor benchmarks in mongoProfiles
  const competitorProductChoices = useMemo(() => {
    const list = [];
    for (const p of mongoProfiles || []) {
      const comps =
        Array.isArray(p.competitors) && p.competitors.length > 0
          ? p.competitors
          : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0)
            ? [p.competitor]
            : [];
      for (let i = 0; i < comps.length; i += 1) {
        const c = comps[i];
        const price = Number(c.salePrice || 0);
        const unitCost = Number(
          c.totalDeliveredCost > 0
            ? c.totalDeliveredCost
            : (c.cogs || 0) + (c.pkgLabor || 0) + (c.shippingCost || 0) + (c.gatewayFee || 0) + (c.adSpendPerUnit || 0) + (c.returnLoss || 0)
        );
        const matchedShopify = (shopifyProducts || []).find((sp) => sp.id === p.productId);
        const matchedVariant =
          matchedShopify?.variants?.nodes?.find((v) => v.id === p.variantId) ||
          matchedShopify?.variants?.nodes?.find((v) => p.sku && v.sku === p.sku) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVar = c.variantTitle || p.variantTitle || matchedVariant?.title || "";
        const variantTitle = rawVar && rawVar !== "Default Title" ? rawVar : "";
        list.push({
          key: `${p.productId}::${c.competitorId || i}`,
          productId: p.productId,
          variantId: p.variantId || "",
          variantTitle,
          storeName: c.storeName || "Competitor Store",
          title: c.title || p.title || "Product",
          sku: p.sku || "",
          imageUrl: c.imageUrl || p.imageUrl || "",
          originalPrice: price,
          unitCost: Number(unitCost.toFixed(2)),
        });
      }
    }
    return list;
  }, [mongoProfiles, shopifyProducts]);
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Sales forecasting synced & refreshed",
    refreshToast: "AI Sales Forecasting refreshed",
  });

  const [pageReady, setPageReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 200);
    return () => clearTimeout(timer);
  }, []);

  // Merchant Manual Sale Campaign Inputs
  const [saleName] = useState("Flash Margin Sale");
  const [saleDiscountPct] = useState("15");
  const [saleDurationDays] = useState("7");

  // AI Demand Elasticity vs Manual Demand Lift
  const [useAiDemandLift] = useState(true);
  const [manualDemandLiftPct] = useState("30");

  // Scope & Product Selection
  const [saleScope] = useState("ALL"); // ALL | SELECTED
  const [selectedProductIds] = useState({});

  // Table Filters & Sort
  const [searchValue] = useState("");
  const [statusFilter] = useState("ALL");
  const [sortBy] = useState("sale_profit_desc");

  // Per-Product Predicted Sale Units Override (keyed by `${duration}:${productId}`)
  const [unitOverrides] = useState({});

  // Store-wide Expected Units Sold Override (keyed by `${duration}`)
  const [baselineUnitsOverrides] = useState({});

  // Cost Breakdown Modal State
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Saved Sale Campaigns for Comparison
  const [savedCampaigns, setSavedCampaigns] = useState([]);

  // Parsed numeric values for live forecast
  const parsedDiscountPct = Math.min(90, Math.max(0, parseFloat(saleDiscountPct) || 0));
  const parsedDurationDays = Math.min(365, Math.max(1, parseInt(saleDurationDays, 10) || 1));
  const aiPredictedLiftPct =
    parsedDiscountPct <= 0 ? 0 : Math.round(parsedDiscountPct * 2.2);
  const effectiveDemandLiftPct = useAiDemandLift
    ? aiPredictedLiftPct
    : Math.max(-90, parseFloat(manualDemandLiftPct) || 0);

  // Build normalized current store catalog matching Profit Calculator & Hidden Cost Detector
  const baseCatalog = useMemo(() => {
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (savedProfiles.length > 0) {
      return savedProfiles.map((sp, idx) => {
        const baseProductId = String(sp.productId || "").split("::")[0];
        const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
        const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
          findShopifyMatch(shopifyLookup, {
            productId: baseProductId || sp.productId,
            variantId: sp.variantId,
            sku: sp.sku,
            title: sp.title,
          });
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
        const liveShopifyPrice =
          matchedVariant?.price !== undefined && matchedVariant?.price !== null
            ? parseFloat(matchedVariant.price)
            : undefined;
        const profitCalculatorPrice = Number(sp.salePrice);
        const hasProfitCalculatorPrice =
          Number.isFinite(profitCalculatorPrice) && profitCalculatorPrice > 0;
        const eco = calculateMerchantEconomics(
          { ...sp, variantId: sp.variantId || matchedVariant?.id || "" },
          {
            hiddenCostSummary,
            liveSalePrice: hasProfitCalculatorPrice
              ? profitCalculatorPrice
              : liveShopifyPrice !== undefined && Number.isFinite(liveShopifyPrice) && liveShopifyPrice > 0
                ? liveShopifyPrice
                : null,
          }
        );

        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const runRate = Number(sp.monthlyVolume || Math.max(30, Math.round(160 - idx * 18)));
        const inventory =
          matchedVariant?.inventoryQuantity !== undefined && matchedVariant?.inventoryQuantity !== null
            ? Number(matchedVariant.inventoryQuantity)
            : sp.inventoryQuantity !== undefined && sp.inventoryQuantity !== null
              ? Number(sp.inventoryQuantity)
              : sp.inventoryCount !== undefined && sp.inventoryCount !== null
                ? Number(sp.inventoryCount)
                : 0;

        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matchedShopify?.title || "Untitled Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          imageUrl: sp.imageUrl || shopifyImg || "",
          collectionIds,
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          paymentGatewayRate: eco.gatewayRate,
          paymentGatewayFixed: eco.gatewayFixed,
          gatewayFee: eco.gatewayFee,
          discountPerUnit: eco.discountPerUnit,
          returnLoss: eco.returnLoss,
          adSpendPerUnit: eco.adSpendPerUnit,
          totalCost: eco.totalCost,
          netProfit: eco.netProfit,
          netMarginPercent: eco.netMarginPercent,
          monthlyRunRate: runRate,
          inventoryCount: inventory,
        };
      });
    }

    return [];
  }, [mongoProfiles, shopifyProducts, hiddenCostSummary]);

  // Compute Current Baseline vs Predicted Sale Campaign for every product
  const forecastProducts = useMemo(() => {
    const durationMultiplier = parsedDurationDays / 30;
    const liftFactor = Math.max(0.1, 1 + effectiveDemandLiftPct / 100);
    const baselineOverrideKey = String(parsedDurationDays);
    const hasBaselineUnitsOverride = Object.prototype.hasOwnProperty.call(
      baselineUnitsOverrides,
      baselineOverrideKey
    );

    const baseCurrentUnitsList = baseCatalog.map((p) =>
      Math.max(1, Math.round(p.monthlyRunRate * durationMultiplier))
    );
    const formulaTotalCurrentUnits = baseCurrentUnitsList.reduce((acc, u) => acc + u, 0);

    let resolvedCurrentUnitsList = baseCatalog.map(() => 0);
    if (hasBaselineUnitsOverride && baseCatalog.length > 0) {
      const targetTotal = Math.max(0, Math.round(baselineUnitsOverrides[baselineOverrideKey]));
      if (targetTotal === 0) {
        resolvedCurrentUnitsList = baseCatalog.map(() => 0);
      } else {
        const shares = baseCurrentUnitsList.map((u, idx) => {
          const raw =
            formulaTotalCurrentUnits > 0
              ? (u / formulaTotalCurrentUnits) * targetTotal
              : targetTotal / baseCatalog.length;
          const floored = Math.floor(raw);
          return { idx, floored, remainder: raw - floored };
        });
        const remaining = targetTotal - shares.reduce((acc, s) => acc + s.floored, 0);
        const byRemainder = [...shares].sort((a, b) => b.remainder - a.remainder);
        for (let i = 0; i < remaining; i++) {
          byRemainder[i % byRemainder.length].floored += 1;
        }
        resolvedCurrentUnitsList = shares.map((s) => s.floored);
      }
    }

    return baseCatalog.map((p, idx) => {
      // Check if product is included in the Sale Campaign
      let isIncludedInSale = true;
      if (saleScope === "SELECTED") {
        isIncludedInSale = Boolean(selectedProductIds[p.productId]);
      }

      // 1. PREDICTED SELLING PRICE (using selling price set on AI Profit Calculator)
      const currentUnitRevenue = Math.max(0, Number((p.salePrice - p.discountPerUnit).toFixed(2)));
      const currentUnitCost =
        p.totalCost !== undefined
          ? p.totalCost
          : Number(
            (
              p.cogs +
              p.pkgLabor +
              p.shippingCost +
              p.gatewayFee +
              p.discountPerUnit +
              p.returnLoss +
              p.adSpendPerUnit
            ).toFixed(2)
          );
      const currentUnitProfit =
        p.netProfit !== undefined
          ? p.netProfit
          : Number((p.salePrice - currentUnitCost).toFixed(2));
      const currentUnits = resolvedCurrentUnitsList[idx];
      const currentRevenue = Number((currentUnits * currentUnitRevenue).toFixed(2));
      const currentTotalCost = Number((currentUnits * currentUnitCost).toFixed(2));
      const currentNetProfit = Number((currentUnits * currentUnitProfit).toFixed(2));
      const currentMarginPct =
        p.netMarginPercent !== undefined
          ? p.netMarginPercent
          : p.salePrice > 0
            ? Number(((currentUnitProfit / p.salePrice) * 100).toFixed(1))
            : 0;

      // 2. PREDICTED SALE CAMPAIGN (for the same duration)
      const appliedDiscountPct = isIncludedInSale ? parsedDiscountPct : 0;
      const saleDiscountAmount =
        appliedDiscountPct > 0
          ? Number((p.salePrice * (appliedDiscountPct / 100)).toFixed(2))
          : p.discountPerUnit;
      const predictedUnitPrice = Math.max(
        0,
        Number((p.salePrice - saleDiscountAmount).toFixed(2))
      );

      // Recalculate payment gateway fee on the discounted sale price
      const saleGatewayFee =
        appliedDiscountPct > 0
          ? Number((predictedUnitPrice * p.paymentGatewayRate + p.paymentGatewayFixed).toFixed(2))
          : p.gatewayFee;

      // Current cost deduction per unit during sale
      const saleUnitCost = Number(
        (
          p.cogs +
          p.pkgLabor +
          p.shippingCost +
          saleGatewayFee +
          p.returnLoss +
          p.adSpendPerUnit
        ).toFixed(2)
      );
      const saleUnitProfit = Number((predictedUnitPrice - saleUnitCost).toFixed(2));
      const saleMarginPct =
        predictedUnitPrice > 0
          ? Number(((saleUnitProfit / predictedUnitPrice) * 100).toFixed(1))
          : 0;

      const overrideKey = `${parsedDurationDays}:${p.productId}`;
      const hasUnitOverride = Object.prototype.hasOwnProperty.call(unitOverrides, overrideKey);

      const formulaSaleUnits = isIncludedInSale
        ? currentUnits > 0
          ? Math.max(1, Math.round(currentUnits * liftFactor))
          : 0
        : currentUnits;
      const predictedSaleUnits = hasUnitOverride
        ? unitOverrides[overrideKey]
        : formulaSaleUnits;

      const predictedSaleRevenue = Number((predictedSaleUnits * predictedUnitPrice).toFixed(2));
      const predictedSaleCost = Number((predictedSaleUnits * saleUnitCost).toFixed(2));
      const predictedSaleProfit = Number((predictedSaleUnits * saleUnitProfit).toFixed(2));
      const totalDiscountGiven = Number((predictedSaleUnits * saleDiscountAmount).toFixed(2));

      // Stock check for the sale duration
      const willStockout = predictedSaleUnits > p.inventoryCount;
      const stockShortfall = Math.max(0, predictedSaleUnits - p.inventoryCount);

      return {
        ...p,
        isIncludedInSale,
        appliedDiscountPct,
        saleDiscountAmount,
        currentUnitRevenue,
        currentUnitCost,
        currentUnitProfit,
        currentUnits,
        currentRevenue,
        currentTotalCost,
        currentNetProfit,
        currentMarginPct,
        predictedUnitPrice,
        saleGatewayFee,
        saleUnitCost,
        saleUnitProfit,
        saleMarginPct,
        formulaSaleUnits,
        predictedSaleUnits,
        hasUnitOverride,
        predictedSaleRevenue,
        predictedSaleCost,
        predictedSaleProfit,
        totalDiscountGiven,
        profitDelta: Number((predictedSaleProfit - currentNetProfit).toFixed(2)),
        revenueDelta: Number((predictedSaleRevenue - currentRevenue).toFixed(2)),
        unitsDelta: predictedSaleUnits - currentUnits,
        willStockout,
        stockShortfall,
      };
    });
  }, [
    baseCatalog,
    parsedDurationDays,
    parsedDiscountPct,
    effectiveDemandLiftPct,
    saleScope,
    selectedProductIds,
    unitOverrides,
    baselineUnitsOverrides,
  ]);

  // Filtered & sorted table rows
  const filteredProducts = useMemo(() => {
    let list = [...forecastProducts];

    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      list = list.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.variantTitle && p.variantTitle.toLowerCase().includes(q))
      );
    }

    if (statusFilter === "IN_SALE") {
      list = list.filter((p) => p.isIncludedInSale);
    } else if (statusFilter === "PROFIT_UP") {
      list = list.filter((p) => p.profitDelta > 0);
    } else if (statusFilter === "MARGIN_LOSS") {
      list = list.filter((p) => p.saleUnitProfit <= 0 || p.profitDelta < 0);
    } else if (statusFilter === "STOCKOUT") {
      list = list.filter((p) => p.willStockout);
    }

    list.sort((a, b) => {
      if (sortBy === "sale_profit_desc") return b.predictedSaleProfit - a.predictedSaleProfit;
      if (sortBy === "profit_delta_desc") return b.profitDelta - a.profitDelta;
      if (sortBy === "sale_revenue_desc") return b.predictedSaleRevenue - a.predictedSaleRevenue;
      if (sortBy === "sale_units_desc") return b.predictedSaleUnits - a.predictedSaleUnits;
      if (sortBy === "margin_desc") return b.saleMarginPct - a.saleMarginPct;
      return 0;
    });

    return list;
  }, [forecastProducts, searchValue, statusFilter, sortBy]);

  const savedCampaignsPagination = usePagination(applyProductLimit(savedCampaigns, planLimits.productLimit));
  const competitorCampaignsPagination = usePagination(applyProductLimit(competitorCampaigns, planLimits.productLimit));
  const merchantComparePagination = usePagination(applyProductLimit(filteredMerchantCompareCampaigns, planLimits.productLimit));
  const competitorComparePagination = usePagination(applyProductLimit(filteredCompetitorCompareCampaigns, planLimits.productLimit));

  // Handlers
  const handleExportCSV = () => {
    const cleanSaleName = (saleName.trim() || "Sale_Forecast").replace(/[^a-zA-Z0-9_-]/g, "_");
    const headers = [
      "Sale Name",
      "Discount (%)",
      "Duration (Days)",
      "Product",
      "SKU",
      "Included In Sale",
      "Predicted Selling Price ($)",
      "Sale Price ($)",
      "Predicted Selling Price Units",
      "Predicted Sale Units",
      "Predicted Selling Price Revenue ($)",
      "Predicted Sale Revenue ($)",
      "Current Cost Deduction ($)",
      "Sale Cost Deduction ($)",
      "Predicted Selling Price Net Profit ($)",
      "Predicted Sale Net Profit ($)",
      "Profit Difference ($)",
      "Sale Net Margin (%)",
      "Inventory Stock",
    ];

    const rows = filteredProducts.map((p) => [
      `"${(saleName || "Sale").replace(/"/g, '""')}"`,
      `${p.appliedDiscountPct}%`,
      parsedDurationDays,
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.isIncludedInSale ? "Yes" : "No",
      p.salePrice.toFixed(2),
      p.predictedUnitPrice.toFixed(2),
      p.currentUnits,
      p.predictedSaleUnits,
      p.currentRevenue.toFixed(2),
      p.predictedSaleRevenue.toFixed(2),
      p.currentTotalCost.toFixed(2),
      p.predictedSaleCost.toFixed(2),
      p.currentNetProfit.toFixed(2),
      p.predictedSaleProfit.toFixed(2),
      p.profitDelta.toFixed(2),
      `${p.saleMarginPct}%`,
      p.inventoryCount,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");
    const link = document.createElement("a");
    link.setAttribute("href", encodeURI(csvContent));
    link.setAttribute("download", `${cleanSaleName}_${parsedDurationDays}d_Forecast.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <Page
      title="AI Sales Forecasting"
      subtitle="Predict future product sales, revenue, and net profit for custom discount campaigns with full current cost deduction."
      primaryAction={{
        content: "Export Sale Forecast CSV",
        icon: ExportIcon,
        onAction: handleExportCSV,
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Discount Impact Analyzer",
          icon: AdjustIcon,
          onAction: () => navigate("/app/discount-impact-analyzer"),
        },
        {
          content: "Smart Pricing Advisor",
          icon: LightbulbIcon,
          onAction: () => navigate("/app/smart-pricing-advisor"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading AI Sales Forecasting..."
            description="Syncing current product costs, hidden cost deductions, and demand baselines."
          />
        ) : (
          <PlanLockOverlay
            isLocked={planLimits.lockSalesForecastingPage}
            title="AI Sales Forecasting Locked"
            description="AI Sales Forecasting requires Essential or Professional plan. Upgrade to unlock."
          >
            <BlockStack gap="500">
              {/* 1. Top 4 KPI Cards for Real Store, Competitor Store & Comparison */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h3" tone="subdued" truncate>
                      {topCampaignKpis.isComparison
                        ? "Net Profit Gap"
                        : topCampaignKpis.isCompetitor
                          ? "Competitor Sale Profit"
                          : "Real Store Sale Profit"}
                    </Text>
                    <Text
                      variant="heading2xl"
                      as="p"
                      tone={topCampaignKpis.netProfit >= 0 ? "success" : "critical"}
                    >
                      {topCampaignKpis.isComparison && topCampaignKpis.netProfit > 0 ? "+" : ""}
                      {formatCurrency(topCampaignKpis.netProfit)}
                    </Text>
                    <Text
                      variant="bodyXs"
                      as="p"
                      tone={topCampaignKpis.netProfit >= 0 ? "success" : "critical"}
                      truncate
                    >
                      {topCampaignKpis.isComparison
                        ? `${topCampaignKpis.marginPercent >= 0 ? "+" : ""}${topCampaignKpis.marginPercent}% margin diff`
                        : `${topCampaignKpis.marginPercent}% net margin • ${topCampaignKpis.totalCount} sale(s)`}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h3" tone="subdued" truncate>
                      {topCampaignKpis.isComparison
                        ? "Revenue Gap"
                        : topCampaignKpis.isCompetitor
                          ? "Competitor Revenue"
                          : "Real Store Revenue"}
                    </Text>
                    <Text variant="heading2xl" as="p">
                      {topCampaignKpis.isComparison && topCampaignKpis.revenue > 0 ? "+" : ""}
                      {formatCurrency(topCampaignKpis.revenue)}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      {topCampaignKpis.isComparison
                        ? `Yours ${formatCurrency(merchantCompareStats.revenue)} vs Comp ${formatCurrency(competitorCompareStats.revenue)}`
                        : `${topCampaignKpis.activeCount} active • ${topCampaignKpis.scheduledCount} scheduled • ${topCampaignKpis.endedCount} ended`}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h3" tone="subdued" truncate>
                      {topCampaignKpis.isComparison
                        ? "Cost Difference"
                        : topCampaignKpis.isCompetitor
                          ? "Competitor Costs"
                          : "All Costs Deducted"}
                    </Text>
                    <Text variant="heading2xl" as="p" tone="critical">
                      {topCampaignKpis.isComparison
                        ? `${topCampaignKpis.allCosts >= 0 ? "+" : "-"}${formatCurrency(Math.abs(topCampaignKpis.allCosts))}`
                        : `-${formatCurrency(topCampaignKpis.allCosts)}`}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      {topCampaignKpis.isComparison
                        ? `Yours ${formatCurrency(merchantCompareStats.allCosts)} vs Comp ${formatCurrency(competitorCompareStats.allCosts)}`
                        : topCampaignKpis.isCompetitor
                          ? "Includes competitor unit & promo costs"
                          : `COGS ${formatCurrency(topCampaignKpis.cogs)} • Ship ${formatCurrency(topCampaignKpis.shipping)} • Fee ${formatCurrency(topCampaignKpis.fee)}`}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h3" tone="subdued">
                      {topCampaignKpis.isComparison
                        ? "Units Sold Gap (Yours vs Competitor)"
                        : topCampaignKpis.isCompetitor
                          ? "Competitor Units Sold"
                          : "Units Sold During Sale"}
                    </Text>
                    <Text variant="heading2xl" as="p">
                      {topCampaignKpis.isComparison && topCampaignKpis.unitsSold > 0 ? "+" : ""}
                      {topCampaignKpis.unitsSold.toLocaleString()} units
                    </Text>
                    <Text variant="bodyXs" as="p" tone="success">
                      {topCampaignKpis.isComparison
                        ? `Yours ${merchantCompareStats.unitsSold} vs Comp ${competitorCompareStats.unitsSold} units`
                        : `Avg ${topCampaignKpis.avgDiscount}% discount across ${topCampaignKpis.totalCount} sale(s)`}
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* 0. CREATE REAL STORE SALE & COMPETITOR STORE SALE TRACKER */}
              <Card padding="0">
                <Tabs
                  tabs={campaignTabs}
                  selected={campaignTab}
                  onSelect={setCampaignTab}
                  fitted
                />
                <Box padding="400">
                  {campaignFetcher.data?.intent && (
                    <Box paddingBlockEnd="300">
                      <Banner
                        tone={campaignFetcher.data.ok ? "success" : "critical"}
                        title={
                          campaignFetcher.data.ok
                            ? campaignFetcher.data.intent === "create_merchant_sale"
                              ? "Sale applied to your real Shopify store and live tracking started!"
                              : campaignFetcher.data.intent === "create_competitor_sale"
                                ? "Competitor store sale created!"
                                : "Sale campaign deleted."
                            : `Error: ${campaignFetcher.data.error}`
                        }
                      />
                    </Box>
                  )}

                  {campaignTab === 0 && (
                    <BlockStack gap="500">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <BlockStack gap="050">
                          <Text as="h2" variant="headingMd">
                            Create Sale (Applies Live on Real Shopify Store)
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Select products, set Start/End Date &amp; Time and Discount %. Clicking Apply creates an automatic discount on your real Shopify storefront and tracks live Units Sold, Revenue, All Costs, and Net Profit during the sale.
                          </Text>
                        </BlockStack>
                        <Button
                          icon={RefreshIcon}
                          loading={isSyncingOrders}
                          onClick={() => syncOrdersFetcher.submit({ intent: "sync_orders" }, { method: "post" })}
                        >
                          Sync Store Orders
                        </Button>
                      </InlineStack>

                      <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                        <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border">
                          <BlockStack gap="300">
                            <Text as="h3" variant="headingSm">Sale Schedule &amp; Discount</Text>
                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <TextField
                                label="Sale Name"
                                value={realSaleName}
                                onChange={setRealSaleName}
                                autoComplete="off"
                              />
                              <PercentageField
                                label="Discount (%)"
                                suffix="%"
                                min={0}
                                max={100}
                                value={realSaleDiscount}
                                error={realSaleDiscountError}
                                onChange={(val) => {
                                  if (val !== "") {
                                    const nextPct = parseFloat(val) || 0;
                                    const oldPct = parseFloat(realSaleDiscount) || 0;
                                    const selectedItems = baseCatalog.filter(
                                      (bp) => realSaleSelectedMap[bp.variantId || bp.productId]
                                    );
                                    const targets = selectedItems.length > 0 ? selectedItems : baseCatalog;
                                    const wouldCauseNegative = targets.some((bp) => {
                                      const price = Number(bp.salePrice || 0);
                                      const unitCost =
                                        (bp.cogs || 0) +
                                        (bp.shippingCost || 0) +
                                        (bp.gatewayFee || 0) +
                                        (bp.adSpendPerUnit || 0) +
                                        (bp.returnLoss || 0);
                                      const curProfit = price * (1 - oldPct / 100) - unitCost;
                                      const nextProfit = price * (1 - nextPct / 100) - unitCost;
                                      return nextProfit < 0 && (curProfit >= 0 || nextPct > oldPct);
                                    });
                                    if (wouldCauseNegative) {
                                      setRealSaleDiscountError(
                                        "Not a valid value: total costs exceed selling price and would cause negative profit."
                                      );
                                      return;
                                    }
                                  }
                                  setRealSaleDiscountError("");
                                  setRealSaleDiscount(val);
                                }}
                              />
                              <TextField
                                label="Start Date"
                                type="date"
                                min={localTodayStr}
                                value={realSaleStartDate}
                                onChange={(val) => {
                                  const next = val && val < localTodayStr ? localTodayStr : val;
                                  setRealSaleStartDate(next);
                                  if (next && realSaleEndDate && realSaleEndDate < next) {
                                    setRealSaleEndDate(next);
                                  }
                                }}
                                autoComplete="off"
                              />
                              <Select
                                label="Start Time"
                                options={realStartTimeOptions}
                                value={realSaleStartTime}
                                onChange={setRealSaleStartTime}
                              />
                              <TextField
                                label="End Date"
                                type="date"
                                min={realSaleStartDate || localTodayStr}
                                value={realSaleEndDate}
                                onChange={(val) => {
                                  const minDate = realSaleStartDate || localTodayStr;
                                  setRealSaleEndDate(val && val < minDate ? minDate : val);
                                }}
                                autoComplete="off"
                              />
                              <Select
                                label="End Time"
                                options={realEndTimeOptions}
                                value={realSaleEndTime}
                                onChange={setRealSaleEndTime}
                              />
                            </InlineGrid>

                            <BlockStack gap="200">
                              <InlineStack gap="150" blockAlign="center" wrap>
                                <Text variant="bodyXs" fontWeight="semibold" tone="subdued">
                                  Quick Discount:
                                </Text>
                                <InlineStack gap="150" blockAlign="center" wrap>
                                  {["0", "10", "15", "20", "25", "30"].map((pct) => (
                                    <Button
                                      key={`real-disc-${pct}`}
                                      size="micro"
                                      pressed={realSaleDiscount === pct}
                                      variant={realSaleDiscount === pct ? "primary" : "secondary"}
                                      onClick={() => setRealSaleDiscount(pct)}
                                    >
                                      {pct === "0" ? "0% (Current)" : `${pct}% OFF`}
                                    </Button>
                                  ))}
                                </InlineStack>
                              </InlineStack>

                              <InlineStack gap="150" blockAlign="center" wrap>
                                <Text variant="bodyXs" fontWeight="semibold" tone="subdued">
                                  Quick Duration:
                                </Text>
                                <InlineStack gap="150" blockAlign="center" wrap>
                                  {["3", "7", "14", "30", "60", "90"].map((d) => {
                                    const targetEnd = addDaysToIsoDate(realSaleStartDate, Number(d));
                                    const isActive = Boolean(targetEnd && realSaleEndDate === targetEnd);
                                    return (
                                      <Button
                                        key={`real-dur-${d}`}
                                        size="micro"
                                        icon={CalendarIcon}
                                        pressed={isActive}
                                        variant={isActive ? "primary" : "secondary"}
                                        onClick={() => {
                                          if (targetEnd) setRealSaleEndDate(targetEnd);
                                        }}
                                      >
                                        {`${d}d`}
                                      </Button>
                                    );
                                  })}
                                </InlineStack>
                              </InlineStack>
                            </BlockStack>

                            <InlineStack align="space-between" blockAlign="center">
                              <Text as="span" variant="bodySm" tone="subdued">
                                {Object.values(realSaleSelectedMap).filter(Boolean).length} product(s) selected
                              </Text>
                              <Button
                                variant="primary"
                                loading={isSubmittingCampaign}
                                onClick={() => {
                                  const selected = baseCatalog
                                    .filter((bp) => realSaleSelectedMap[bp.variantId || bp.productId])
                                    .map((bp) => ({
                                      productId: String(bp.productId || "").split("::")[0],
                                      variantId: bp.variantId || "",
                                      variantTitle: bp.variantTitle || "",
                                      title: bp.title,
                                      sku: bp.sku || "",
                                      imageUrl: bp.imageUrl || "",
                                      originalPrice: bp.salePrice || 0,
                                      unitCost: Number(
                                        (
                                          (bp.cogs || 0) +
                                          (bp.shippingCost || 0) +
                                          (bp.gatewayFee || 0) +
                                          (bp.adSpendPerUnit || 0) +
                                          (bp.returnLoss || 0)
                                        ).toFixed(2)
                                      ),
                                    }));
                                  campaignFetcher.submit(
                                    {
                                      intent: "create_merchant_sale",
                                      saleName: realSaleName,
                                      discountPercent: realSaleDiscount,
                                      startDate: realSaleStartDate,
                                      startTime: realSaleStartTime,
                                      endDate: realSaleEndDate,
                                      endTime: realSaleEndTime,
                                      startsAtIso: new Date(
                                        `${realSaleStartDate}T${realSaleStartTime}:00`
                                      ).toISOString(),
                                      endsAtIso: new Date(
                                        `${realSaleEndDate}T${realSaleEndTime}:00`
                                      ).toISOString(),
                                      selectedProducts: JSON.stringify(selected),
                                    },
                                    { method: "post" }
                                  );
                                }}
                              >
                                Apply Sale to Real Store
                              </Button>
                            </InlineStack>
                          </BlockStack>
                        </Box>

                        <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" height="100%">
                          <BlockStack gap="200">
                            <InlineStack align="space-between" blockAlign="center">
                              <Text as="h3" variant="headingSm">Select Products for Sale</Text>
                              <Button
                                size="micro"
                                onClick={() => {
                                  const allChecked = baseCatalog.length > 0 && baseCatalog.every((bp) => realSaleSelectedMap[bp.variantId || bp.productId]);
                                  const next = {};
                                  if (!allChecked) {
                                    for (const bp of baseCatalog) next[bp.variantId || bp.productId] = true;
                                  }
                                  setRealSaleSelectedMap(next);
                                }}
                              >
                                {baseCatalog.length > 0 && baseCatalog.every((bp) => realSaleSelectedMap[bp.variantId || bp.productId]) ? "Clear All" : "Select All"}
                              </Button>
                            </InlineStack>
                            <Scrollable shadow style={{ flex: "1 1 0", minHeight: "240px" }}>
                              <BlockStack gap="150">
                                {baseCatalog.map((bp) => {
                                  const unitCost =
                                    (bp.cogs || 0) +
                                    (bp.shippingCost || 0) +
                                    (bp.gatewayFee || 0) +
                                    (bp.adSpendPerUnit || 0) +
                                    (bp.returnLoss || 0);
                                  const itemKey = bp.variantId || bp.productId;
                                  return (
                                    <Box key={itemKey} padding="200" background="bg-surface" borderRadius="200">
                                      <InlineStack align="space-between" blockAlign="center" wrap={false}>
                                        <Checkbox
                                          label={
                                            <InlineStack gap="200" blockAlign="center" wrap={false}>
                                              <Thumbnail source={bp.imageUrl || ProductIcon} alt={bp.title} size="extraSmall" />
                                              <BlockStack gap="0">
                                                <InlineStack gap="100" blockAlign="center" wrap>
                                                  <Text as="span" variant="bodySm" fontWeight="semibold">{bp.title}</Text>
                                                  {bp.variantTitle && bp.variantTitle !== "Default Title" && (
                                                    <Badge tone="attention" size="small">
                                                      {bp.variantTitle}
                                                    </Badge>
                                                  )}
                                                </InlineStack>
                                                <Text as="span" variant="bodyXs" tone="subdued">
                                                  Price: {formatCurrency(bp.salePrice)} · Cost: {formatCurrency(unitCost)}
                                                </Text>
                                              </BlockStack>
                                            </InlineStack>
                                          }
                                          checked={Boolean(realSaleSelectedMap[itemKey])}
                                          onChange={(checked) =>
                                            setRealSaleSelectedMap((prev) => ({ ...prev, [itemKey]: checked }))
                                          }
                                        />
                                      </InlineStack>
                                    </Box>
                                  );
                                })}
                              </BlockStack>
                            </Scrollable>
                          </BlockStack>
                        </Box>
                      </InlineGrid>

                      <Divider />

                      <BlockStack gap="200">
                        <Text as="h3" variant="headingSm">
                          Active &amp; Scheduled Real Store Sales ({merchantCampaigns.length})
                        </Text>
                        {merchantCampaigns.length > 0 ? (
                          mdUp ? (
                            <IndexTable
                              resourceName={{ singular: "sale campaign", plural: "sale campaigns" }}
                              itemCount={merchantCampaigns.length}
                              selectable={false}
                              headings={[
                                { title: "Sale Name" },
                                { title: "Schedule" },
                                { title: "Discount & Products" },
                                { title: "Units Sold" },
                                { title: "Revenue" },
                                { title: "All Costs" },
                                { title: "Net Profit" },
                                { title: "Action" },
                              ]}
                            >
                              {merchantCampaigns.map((camp, idx) => (
                                <IndexTable.Row id={`mc-${camp._id}-${idx}`} key={`mc-${camp._id}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">{camp.saleName}</Text>
                                      <Box>
                                        <Badge tone={camp.status === "active" ? "success" : camp.status === "scheduled" ? "info" : "subdued"}>
                                          {camp.status === "active" ? "Active Live" : camp.status === "scheduled" ? "Scheduled" : "Ended"}
                                        </Badge>
                                      </Box>
                                      {(camp.variantSnapshots || []).length > 0 && (
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {camp.priceRestored
                                            ? "Original price restored"
                                            : camp.priceApplied
                                              ? "Storefront price live"
                                              : "Storefront price scheduled"}
                                        </Text>
                                      )}
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs">{camp.startDate} {camp.startTime}</Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">to {camp.endDate} {camp.endTime}</Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Badge tone="warning">{`${camp.discountPercent}% OFF`}</Badge>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        {(camp.selectedProducts || []).length} product(s)
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" fontWeight="bold">{camp.metrics?.unitsSold || 0} units</Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{formatCurrency(camp.metrics?.netSales || 0)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" tone="critical">-{formatCurrency(camp.metrics?.totalAllCosts || 0)}</Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        COGS {formatCurrency(camp.metrics?.totalCogs || 0)} · Ship {formatCurrency(camp.metrics?.totalShippingCost || 0)} · Fee {formatCurrency(camp.metrics?.totalGatewayFee || 0)}
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" fontWeight="bold" tone={(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}>
                                        {formatCurrency(camp.metrics?.netProfit || 0)}
                                      </Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        {camp.metrics?.marginPercent || 0}% margin
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150" wrap={false}>
                                      <Button
                                        size="micro"
                                        icon={ViewIcon}
                                        onClick={() => setViewSaleCampaign(camp)}
                                      >
                                        View
                                      </Button>
                                      <Button
                                        size="micro"
                                        tone="critical"
                                        icon={DeleteIcon}
                                        onClick={() =>
                                          campaignFetcher.submit(
                                            {
                                              intent: "delete_sale_campaign",
                                              id: camp._id,
                                              shopifyDiscountId: camp.shopifyDiscountId || "",
                                            },
                                            { method: "post" }
                                          )
                                        }
                                      >
                                        Delete
                                      </Button>
                                    </InlineStack>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                          ) : (
                            <BlockStack gap="300">
                              {merchantCampaigns.map((camp, idx) => (
                                <Box
                                  key={`mc-mobile-${camp._id}-${idx}`}
                                  padding="300"
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="200"
                                  background="bg-surface-secondary"
                                >
                                  <BlockStack gap="250">
                                    <InlineStack align="space-between" blockAlign="start" gap="200" wrap>
                                      <BlockStack gap="100">
                                        <Text as="h4" variant="headingSm" fontWeight="semibold">
                                          {camp.saleName}
                                        </Text>
                                        <InlineStack gap="100" wrap>
                                          <Badge
                                            size="small"
                                            tone={camp.status === "active" ? "success" : camp.status === "scheduled" ? "info" : "subdued"}
                                          >
                                            {camp.status === "active" ? "Active Live" : camp.status === "scheduled" ? "Scheduled" : "Ended"}
                                          </Badge>
                                          <Badge size="small" tone="warning">{`${camp.discountPercent}% OFF`}</Badge>
                                        </InlineStack>
                                        {(camp.variantSnapshots || []).length > 0 && (
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            {camp.priceRestored
                                              ? "Original price restored"
                                              : camp.priceApplied
                                                ? "Storefront price live"
                                                : "Storefront price scheduled"}
                                          </Text>
                                        )}
                                      </BlockStack>
                                    </InlineStack>

                                    <InlineGrid columns={2} gap="200">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Schedule
                                        </Text>
                                        <Text as="span" variant="bodyXs">
                                          {camp.startDate} {camp.startTime}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          to {camp.endDate} {camp.endTime}
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Products
                                        </Text>
                                        <Text as="span" variant="bodySm" fontWeight="medium">
                                          {(camp.selectedProducts || []).length} product(s)
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Units Sold
                                        </Text>
                                        <Text as="span" variant="bodySm" fontWeight="bold">
                                          {camp.metrics?.unitsSold || 0} units
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Revenue
                                        </Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          {formatCurrency(camp.metrics?.netSales || 0)}
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          All Costs
                                        </Text>
                                        <Text as="span" variant="bodySm" tone="critical">
                                          -{formatCurrency(camp.metrics?.totalAllCosts || 0)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          COGS {formatCurrency(camp.metrics?.totalCogs || 0)} · Ship {formatCurrency(camp.metrics?.totalShippingCost || 0)} · Fee {formatCurrency(camp.metrics?.totalGatewayFee || 0)}
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Net Profit
                                        </Text>
                                        <Text
                                          as="span"
                                          variant="bodySm"
                                          fontWeight="bold"
                                          tone={(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}
                                        >
                                          {formatCurrency(camp.metrics?.netProfit || 0)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {camp.metrics?.marginPercent || 0}% margin
                                        </Text>
                                      </BlockStack>
                                    </InlineGrid>

                                    <InlineStack gap="200" align="end">
                                      <Button
                                        size="micro"
                                        icon={ViewIcon}
                                        onClick={() => setViewSaleCampaign(camp)}
                                      >
                                        View
                                      </Button>
                                      <Button
                                        size="micro"
                                        tone="critical"
                                        icon={DeleteIcon}
                                        onClick={() =>
                                          campaignFetcher.submit(
                                            {
                                              intent: "delete_sale_campaign",
                                              id: camp._id,
                                              shopifyDiscountId: camp.shopifyDiscountId || "",
                                            },
                                            { method: "post" }
                                          )
                                        }
                                      >
                                        Delete
                                      </Button>
                                    </InlineStack>
                                  </BlockStack>
                                </Box>
                              ))}
                            </BlockStack>
                          )
                        ) : (
                          <Banner tone="info">
                            No real store sales created yet. Fill in the schedule above, select products, and click &quot;Apply Sale to Real Store&quot;.
                          </Banner>
                        )}
                      </BlockStack>
                    </BlockStack>
                  )}

                  {campaignTab === 1 && (
                    <BlockStack gap="500">
                      <BlockStack gap="050">
                        <Text as="h2" variant="headingMd">
                          Competitor Store Sale Simulator &amp; Tracker
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Enter a competitor&apos;s sale name, discount %, time duration, and units sold. Click Create to calculate their estimated Revenue, Competitor Costs, and Net Profit.
                        </Text>
                      </BlockStack>

                      <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                        <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border">
                          <BlockStack gap="300">
                            <Text as="h3" variant="headingSm">Competitor Sale Details</Text>
                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <TextField
                                label="Competitor Store Name"
                                value={compSaleStoreName}
                                onChange={setCompSaleStoreName}
                                autoComplete="off"
                              />
                              <TextField
                                label="Sale Name"
                                value={compSaleName}
                                onChange={setCompSaleName}
                                autoComplete="off"
                              />
                              <PercentageField
                                label="Discount (%)"
                                suffix="%"
                                min={0}
                                max={100}
                                value={compSaleDiscount}
                                error={compSaleDiscountError}
                                onChange={(val) => {
                                  if (val !== "") {
                                    const nextPct = parseFloat(val) || 0;
                                    const oldPct = parseFloat(compSaleDiscount) || 0;
                                    const selectedItems = competitorProductChoices.filter(
                                      (cp) => compSaleSelectedMap[cp.key]
                                    );
                                    const targets =
                                      selectedItems.length > 0 ? selectedItems : competitorProductChoices;
                                    const wouldCauseNegative = targets.some((cp) => {
                                      const price = Number(cp.originalPrice || 0);
                                      const unitCost = Number(cp.unitCost || 0);
                                      const curProfit = price * (1 - oldPct / 100) - unitCost;
                                      const nextProfit = price * (1 - nextPct / 100) - unitCost;
                                      return nextProfit < 0 && (curProfit >= 0 || nextPct > oldPct);
                                    });
                                    if (wouldCauseNegative) {
                                      setCompSaleDiscountError(
                                        "Not a valid value: total costs exceed selling price and would cause negative profit."
                                      );
                                      return;
                                    }
                                  }
                                  setCompSaleDiscountError("");
                                  setCompSaleDiscount(val);
                                }}
                              />
                              <Box
                                onKeyDown={(e) => {
                                  if (e.ctrlKey || e.metaKey || e.altKey) return;
                                  if (e.key.length === 1 && !/\d/.test(e.key)) {
                                    e.preventDefault();
                                  }
                                }}
                              >
                                <TextField
                                  label="Units Sold"
                                  type="text"
                                  inputMode="numeric"
                                  value={compSaleUnitsSold}
                                  onChange={(val) => {
                                    if (val === "") {
                                      setCompSaleUnitsSold("");
                                      return;
                                    }
                                    const normalized = val.replace(/^0+(?=\d)/, "");
                                    if (!/^\d*$/.test(normalized)) return;
                                    const num = Number(normalized);
                                    if (Number.isNaN(num) || num > 10000) return;
                                    setCompSaleUnitsSold(normalized);
                                  }}
                                  autoComplete="off"
                                />
                              </Box>
                              <TextField
                                label="Start Date"
                                type="date"
                                value={compSaleStartDate}
                                onChange={setCompSaleStartDate}
                                autoComplete="off"
                              />
                              <TextField
                                label="Start Time"
                                type="time"
                                value={compSaleStartTime}
                                onChange={setCompSaleStartTime}
                                autoComplete="off"
                              />
                              <TextField
                                label="End Date"
                                type="date"
                                value={compSaleEndDate}
                                onChange={setCompSaleEndDate}
                                autoComplete="off"
                              />
                              <TextField
                                label="End Time"
                                type="time"
                                value={compSaleEndTime}
                                onChange={setCompSaleEndTime}
                                autoComplete="off"
                              />
                            </InlineGrid>

                            <InlineStack align="space-between" blockAlign="center">
                              <Text as="span" variant="bodySm" tone="subdued">
                                {Object.values(compSaleSelectedMap).filter(Boolean).length} competitor product(s) selected
                              </Text>
                              <Button
                                variant="primary"
                                loading={isSubmittingCampaign}
                                onClick={() => {
                                  const selected = competitorProductChoices
                                    .filter((cp) => compSaleSelectedMap[cp.key])
                                    .map((cp) => ({
                                      productId: cp.productId,
                                      variantId: cp.variantId,
                                      title: cp.title,
                                      sku: cp.sku,
                                      imageUrl: cp.imageUrl,
                                      originalPrice: cp.originalPrice,
                                      unitCost: cp.unitCost,
                                    }));
                                  campaignFetcher.submit(
                                    {
                                      intent: "create_competitor_sale",
                                      competitorStoreName: compSaleStoreName,
                                      saleName: compSaleName,
                                      discountPercent: compSaleDiscount,
                                      manualUnitsSold: compSaleUnitsSold,
                                      startDate: compSaleStartDate,
                                      startTime: compSaleStartTime,
                                      endDate: compSaleEndDate,
                                      endTime: compSaleEndTime,
                                      selectedProducts: JSON.stringify(selected),
                                    },
                                    { method: "post" }
                                  );
                                }}
                              >
                                Create Competitor Sale
                              </Button>
                            </InlineStack>
                          </BlockStack>
                        </Box>

                        <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border">
                          <BlockStack gap="200">
                            <Text as="h3" variant="headingSm">Select Competitor Products</Text>
                            {competitorProductChoices.length > 0 ? (
                              <Scrollable shadow style={{ height: "240px" }}>
                                <BlockStack gap="150">
                                  {competitorProductChoices.map((cp) => (
                                    <Box key={cp.key} padding="200" background="bg-surface" borderRadius="200">
                                      <Checkbox
                                        label={
                                          <InlineStack gap="200" blockAlign="center" wrap={false}>
                                            <Thumbnail source={cp.imageUrl || ProductIcon} alt={cp.title} size="extraSmall" />
                                            <BlockStack gap="0">
                                              <InlineStack gap="100" blockAlign="center" wrap>
                                                <Text as="span" variant="bodySm" fontWeight="semibold">
                                                  {cp.title} ({cp.storeName})
                                                </Text>
                                                {cp.variantTitle && cp.variantTitle !== "Default Title" && (
                                                  <Badge tone="attention" size="small">
                                                    {cp.variantTitle}
                                                  </Badge>
                                                )}
                                              </InlineStack>
                                              <Text as="span" variant="bodyXs" tone="subdued">
                                                Price: {formatCurrency(cp.originalPrice)} · Est. Cost: {formatCurrency(cp.unitCost)}
                                              </Text>
                                            </BlockStack>
                                          </InlineStack>
                                        }
                                        checked={Boolean(compSaleSelectedMap[cp.key])}
                                        onChange={(checked) =>
                                          setCompSaleSelectedMap((prev) => ({ ...prev, [cp.key]: checked }))
                                        }
                                      />
                                    </Box>
                                  ))}
                                </BlockStack>
                              </Scrollable>
                            ) : (
                              <Banner tone="info">
                                No competitor benchmarks saved yet. Add competitor products in AI Profit Calculator or Competitor Price Intelligence first.
                              </Banner>
                            )}
                          </BlockStack>
                        </Box>
                      </InlineGrid>

                      <Divider />

                      <BlockStack gap="200">
                        <Text as="h3" variant="headingSm">
                          Created Competitor Store Sales ({competitorCampaigns.length})
                        </Text>
                        {competitorCampaigns.length > 0 ? (
                          <BlockStack gap="200">
                            <IndexTable
                              resourceName={{ singular: "competitor sale", plural: "competitor sales" }}
                              itemCount={competitorCampaignsPagination.paginatedItems.length}
                              selectable={false}
                              headings={[
                                { title: "Store & Sale Name" },
                                { title: "Duration" },
                                { title: "Discount" },
                                { title: "Units Sold" },
                                { title: "Revenue" },
                                { title: "Competitor Cost" },
                                { title: "Net Profit" },
                                { title: "Action" },
                              ]}
                            >
                              {competitorCampaignsPagination.paginatedItems.map((camp, idx) => (
                                <IndexTable.Row id={`cc-${camp._id}-${idx}`} key={`cc-${camp._id}-${idx}`} position={idx}>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">{camp.saleName}</Text>
                                      <Text as="span" variant="bodySm" tone="subdued">{camp.competitorStoreName}</Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs">{camp.startDate} {camp.startTime}</Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">to {camp.endDate} {camp.endTime}</Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone="warning">{`${camp.discountPercent}% OFF`}</Badge>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>{camp.metrics?.unitsSold || 0} units</IndexTable.Cell>
                                  <IndexTable.Cell>{formatCurrency(camp.metrics?.netSales || 0)}</IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" tone="critical">-{formatCurrency(camp.metrics?.totalAllCosts || 0)}</Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" fontWeight="bold" tone={(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}>
                                        {formatCurrency(camp.metrics?.netProfit || 0)}
                                      </Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        {camp.metrics?.marginPercent || 0}% margin
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150" wrap={false}>
                                      <Button
                                        size="micro"
                                        icon={ViewIcon}
                                        onClick={() => setViewSaleCampaign(camp)}
                                      >
                                        View
                                      </Button>
                                      <Button
                                        size="micro"
                                        tone="critical"
                                        icon={DeleteIcon}
                                        onClick={() =>
                                          campaignFetcher.submit(
                                            {
                                              intent: "delete_sale_campaign",
                                              id: camp._id,
                                            },
                                            { method: "post" }
                                          )
                                        }
                                      >
                                        Delete
                                      </Button>
                                    </InlineStack>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              ))}
                            </IndexTable>
                            <ListPagination
                              page={competitorCampaignsPagination.page}
                              totalPages={competitorCampaignsPagination.totalPages}
                              totalItems={competitorCampaignsPagination.totalItems}
                              onPageChange={competitorCampaignsPagination.setPage}
                            />
                          </BlockStack>
                        ) : (
                          <Banner tone="info">
                            No competitor store sales created yet. Fill in the details above and click &quot;Create Competitor Sale&quot;.
                          </Banner>
                        )}
                      </BlockStack>
                    </BlockStack>
                  )}

                  {campaignTab === 2 && (
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                        <BlockStack gap="050">
                          <Text variant="headingMd" as="h2">
                            Comparison of Merchant Own (Your) Store &amp; Competitor Store Sales
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="p">
                            Head-to-head comparison of units sold, revenue, deducted costs, and net profit between your real store sales and competitor store sales.
                          </Text>
                        </BlockStack>
                        <InlineStack gap="300" blockAlign="center" wrap>
                          {(() => {
                            const diff =
                              merchantCompareStats.netProfit - competitorCompareStats.netProfit;
                            if (
                              merchantCompareStats.totalCount === 0 &&
                              competitorCompareStats.totalCount === 0
                            ) {
                              return <Badge tone="info">No Sales for Selected Product</Badge>;
                            }
                            if (diff > 0) {
                              return (
                                <Badge tone="success">
                                  {`Your Store Ahead by +${formatCurrency(diff)} Net Profit`}
                                </Badge>
                              );
                            }
                            if (diff < 0) {
                              return (
                                <Badge tone="warning">
                                  {`Competitor Ahead by +${formatCurrency(Math.abs(diff))} Net Profit`}
                                </Badge>
                              );
                            }
                            return <Badge tone="info">Equal Net Profit</Badge>;
                          })()}
                          <InlineStack gap="200" blockAlign="center" wrap>
                            <Box minWidth="220px">
                              <Select
                                label="Select Product"
                                labelHidden
                                options={comparisonProductOptions.map(({ label, value }) => ({ label, value }))}
                                value={comparisonProductId}
                                onChange={setComparisonProductId}
                              />
                            </Box>
                            {(() => {
                              const selectedOpt = comparisonProductOptions.find((o) => o.value === comparisonProductId);
                              return selectedOpt?.variantTitle ? (
                                <Badge tone="attention" size="small">
                                  {selectedOpt.variantTitle}
                                </Badge>
                              ) : null;
                            })()}
                          </InlineStack>
                        </InlineStack>
                      </InlineStack>

                      <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                        {[
                          {
                            key: "merchant-compare-box",
                            title: "Merchant Own (Your) Store Sales",
                            listTitle: "Merchant Own Store Sales List",
                            emptyText: "No merchant store sales found for this selection.",
                            badgeTone: "success",
                            costLabel: "All Costs Deducted",
                            stats: merchantCompareStats,
                            campaigns: filteredMerchantCompareCampaigns,
                            pagination: merchantComparePagination,
                            isCompetitor: false,
                          },
                          {
                            key: "competitor-compare-box",
                            title: "Competitor Store Sales",
                            listTitle: "Competitor Store Sales List",
                            emptyText: "No competitor store sales found for this selection.",
                            badgeTone: "warning",
                            costLabel: "Competitor Costs Deducted",
                            stats: competitorCompareStats,
                            campaigns: filteredCompetitorCompareCampaigns,
                            pagination: competitorComparePagination,
                            isCompetitor: true,
                          },
                        ].map((panel) => (
                          <Box
                            key={panel.key}
                            padding="400"
                            borderWidth="025"
                            borderColor="border"
                            borderRadius="200"
                            background="bg-surface-secondary"
                            height="100%"
                          >
                            <BlockStack gap="300">
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text variant="headingSm" as="h3">
                                  {panel.title}
                                </Text>
                                <Badge tone={panel.badgeTone}>
                                  {`${panel.stats.marginPercent}% Net Margin`}
                                </Badge>
                              </InlineStack>
                              <Divider />
                              <BlockStack gap="200">
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text variant="bodySm" tone="subdued">Total Sales</Text>
                                  <Text variant="bodySm" fontWeight="semibold">
                                    {panel.stats.totalCount} sale(s)
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text variant="bodySm" tone="subdued">Avg Discount Offered</Text>
                                  <Text variant="bodySm" fontWeight="semibold">
                                    {panel.stats.avgDiscount}% OFF
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text variant="bodySm" tone="subdued">Total Units Sold</Text>
                                  <Text variant="bodySm" fontWeight="semibold">
                                    {panel.stats.unitsSold.toLocaleString()} units
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text variant="bodySm" tone="subdued">Total Sale Revenue</Text>
                                  <Text variant="bodySm" fontWeight="semibold">
                                    {formatCurrency(panel.stats.revenue)}
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between" blockAlign="center" gap="200">
                                  <Text variant="bodySm" tone="subdued">{panel.costLabel}</Text>
                                  <Text variant="bodySm" tone="critical">
                                    -{formatCurrency(panel.stats.allCosts)}
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                              <Divider />
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text variant="bodyMd" fontWeight="bold">Net Profit</Text>
                                <Text
                                  variant="headingMd"
                                  fontWeight="bold"
                                  tone={panel.stats.netProfit >= 0 ? "success" : "critical"}
                                >
                                  {formatCurrency(panel.stats.netProfit)}
                                </Text>
                              </InlineStack>
                              <Divider />
                              <InlineStack align="space-between" blockAlign="center">
                                <Text variant="headingXs" as="h4" tone="subdued">
                                  {panel.listTitle}
                                </Text>
                                <Badge size="small" tone="info">
                                  {String(panel.campaigns.length)}
                                </Badge>
                              </InlineStack>
                              {panel.campaigns.length > 0 ? (
                                <BlockStack gap="200">
                                  <Scrollable shadow style={{ maxHeight: "220px" }}>
                                    <BlockStack gap="200">
                                      {panel.pagination.paginatedItems.map((camp, idx) => (
                                        <Box
                                          key={`${panel.key}-${camp._id}-${idx}`}
                                          padding="300"
                                          borderWidth="025"
                                          borderColor="border"
                                          borderRadius="150"
                                          background="bg-surface"
                                        >
                                          <BlockStack gap="100">
                                            <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                              <Text variant="bodySm" fontWeight="semibold">
                                                {panel.isCompetitor
                                                  ? `${camp.saleName} (${camp.competitorStoreName || "Competitor"})`
                                                  : camp.saleName}
                                              </Text>
                                              <Badge tone="warning" size="small">
                                                {`${camp.discountPercent}% OFF`}
                                              </Badge>
                                            </InlineStack>
                                            <InlineStack align="space-between" blockAlign="center" gap="100" wrap>
                                              <Text variant="bodyXs" tone="subdued">
                                                {camp.startDate} {camp.startTime} → {camp.endDate} {camp.endTime}
                                              </Text>
                                              {!panel.isCompetitor && (
                                                <Badge
                                                  size="small"
                                                  tone={
                                                    camp.status === "active"
                                                      ? "success"
                                                      : camp.status === "scheduled"
                                                        ? "info"
                                                        : "subdued"
                                                  }
                                                >
                                                  {camp.status === "active"
                                                    ? "Active"
                                                    : camp.status === "scheduled"
                                                      ? "Scheduled"
                                                      : "Ended"}
                                                </Badge>
                                              )}
                                            </InlineStack>
                                            <InlineStack align="space-between" blockAlign="center" gap="100" wrap>
                                              <Text variant="bodyXs" tone="subdued">
                                                {camp.metrics?.unitsSold || 0} units • Rev {formatCurrency(camp.metrics?.netSales || 0)} • Cost -{formatCurrency(camp.metrics?.totalAllCosts || 0)}
                                              </Text>
                                              <Text
                                                variant="bodyXs"
                                                fontWeight="bold"
                                                tone={(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}
                                              >
                                                Profit {formatCurrency(camp.metrics?.netProfit || 0)}
                                              </Text>
                                            </InlineStack>
                                          </BlockStack>
                                        </Box>
                                      ))}
                                    </BlockStack>
                                  </Scrollable>
                                  <ListPagination
                                    page={panel.pagination.page}
                                    totalPages={panel.pagination.totalPages}
                                    totalItems={panel.pagination.totalItems}
                                    onPageChange={panel.pagination.setPage}
                                  />
                                </BlockStack>
                              ) : (
                                <Box
                                  padding="400"
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="150"
                                  background="bg-surface"
                                >
                                  <Text variant="bodySm" tone="subdued" alignment="center">
                                    {panel.emptyText}
                                  </Text>
                                </Box>
                              )}
                            </BlockStack>
                          </Box>
                        ))}
                      </InlineGrid>

                      <IndexTable
                        resourceName={{ singular: "comparison metric", plural: "comparison metrics" }}
                        itemCount={6}
                        selectable={false}
                        headings={[
                          { title: "Comparison Metric" },
                          { title: "Your Store (Merchant)" },
                          { title: "Competitor Store" },
                          { title: "Difference (Your Store vs Competitor)" },
                        ]}
                      >
                        {[
                          {
                            id: "campaigns",
                            label: "Sale Campaigns",
                            yours: `${merchantCompareStats.totalCount}`,
                            comp: `${competitorCompareStats.totalCount}`,
                            diffVal:
                              merchantCompareStats.totalCount - competitorCompareStats.totalCount,
                            diffText: `${merchantCompareStats.totalCount - competitorCompareStats.totalCount >= 0 ? "+" : ""}${merchantCompareStats.totalCount - competitorCompareStats.totalCount}`,
                          },
                          {
                            id: "discount",
                            label: "Average Discount (%)",
                            yours: `${merchantCompareStats.avgDiscount}%`,
                            comp: `${competitorCompareStats.avgDiscount}%`,
                            diffVal:
                              merchantCompareStats.avgDiscount - competitorCompareStats.avgDiscount,
                            diffText: `${(merchantCompareStats.avgDiscount - competitorCompareStats.avgDiscount) >= 0 ? "+" : ""}${(merchantCompareStats.avgDiscount - competitorCompareStats.avgDiscount).toFixed(1)}%`,
                            neutral: true,
                          },
                          {
                            id: "units",
                            label: "Units Sold During Sale",
                            yours: `${merchantCompareStats.unitsSold.toLocaleString()} units`,
                            comp: `${competitorCompareStats.unitsSold.toLocaleString()} units`,
                            diffVal:
                              merchantCompareStats.unitsSold - competitorCompareStats.unitsSold,
                            diffText: `${merchantCompareStats.unitsSold - competitorCompareStats.unitsSold >= 0 ? "+" : ""}${(merchantCompareStats.unitsSold - competitorCompareStats.unitsSold).toLocaleString()} units`,
                          },
                          {
                            id: "revenue",
                            label: "Sale Revenue",
                            yours: formatCurrency(merchantCompareStats.revenue),
                            comp: formatCurrency(competitorCompareStats.revenue),
                            diffVal: merchantCompareStats.revenue - competitorCompareStats.revenue,
                            diffText: `${merchantCompareStats.revenue - competitorCompareStats.revenue >= 0 ? "+" : "-"}${formatCurrency(Math.abs(merchantCompareStats.revenue - competitorCompareStats.revenue))}`,
                          },
                          {
                            id: "costs",
                            label: "Total Costs Deducted",
                            yours: `-${formatCurrency(merchantCompareStats.allCosts)}`,
                            comp: `-${formatCurrency(competitorCompareStats.allCosts)}`,
                            diffVal:
                              competitorCompareStats.allCosts - merchantCompareStats.allCosts,
                            diffText: `${merchantCompareStats.allCosts - competitorCompareStats.allCosts >= 0 ? "+" : "-"}${formatCurrency(Math.abs(merchantCompareStats.allCosts - competitorCompareStats.allCosts))}`,
                          },
                          {
                            id: "profit",
                            label: "Net Profit & Margin",
                            yours: `${formatCurrency(merchantCompareStats.netProfit)} (${merchantCompareStats.marginPercent}%)`,
                            comp: `${formatCurrency(competitorCompareStats.netProfit)} (${competitorCompareStats.marginPercent}%)`,
                            diffVal:
                              merchantCompareStats.netProfit - competitorCompareStats.netProfit,
                            diffText: `${merchantCompareStats.netProfit - competitorCompareStats.netProfit >= 0 ? "+" : "-"}${formatCurrency(Math.abs(merchantCompareStats.netProfit - competitorCompareStats.netProfit))}`,
                          },
                        ].map((row, idx) => (
                          <IndexTable.Row id={`cmp-${row.id}`} key={row.id} position={idx}>
                            <IndexTable.Cell>
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                {row.label}
                              </Text>
                            </IndexTable.Cell>
                            <IndexTable.Cell>{row.yours}</IndexTable.Cell>
                            <IndexTable.Cell>{row.comp}</IndexTable.Cell>
                            <IndexTable.Cell>
                              <Text
                                as="span"
                                fontWeight="bold"
                                tone={
                                  row.neutral || row.diffVal === 0
                                    ? "subdued"
                                    : row.diffVal > 0
                                      ? "success"
                                      : "critical"
                                }
                              >
                                {row.diffText}
                              </Text>
                            </IndexTable.Cell>
                          </IndexTable.Row>
                        ))}
                      </IndexTable>
                    </BlockStack>
                  )}
                </Box>
              </Card>

              {/* 6. Saved Sale Campaigns Comparison */}
              {savedCampaigns.length > 0 && (
                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <InlineStack gap="200" blockAlign="center">
                        <Icon source={StarIcon} tone="warning" />
                        <Text variant="headingMd" as="h2">
                          Saved Sale Campaigns Comparison
                        </Text>
                      </InlineStack>
                      <Button
                        size="slim"
                        tone="critical"
                        onClick={() => setSavedCampaigns([])}
                      >
                        Clear Saved
                      </Button>
                    </InlineStack>

                    <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                      {savedCampaignsPagination.paginatedItems.map((c) => (
                        <Box
                          key={c.id}
                          borderWidth="025"
                          borderColor="border"
                          borderRadius="200"
                          padding="300"
                          background="bg-surface-secondary"
                        >
                          <BlockStack gap="150">
                            <InlineStack align="space-between" blockAlign="center">
                              <Text variant="bodyMd" fontWeight="bold">
                                {c.saleName}
                              </Text>
                              <Badge tone="info">{`${c.discountPct}% OFF • ${c.durationDays}d`}</Badge>
                            </InlineStack>
                            <Divider />
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">Predicted Units</Text>
                              <Text variant="bodyXs" fontWeight="semibold">{c.saleUnits.toLocaleString()}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">Predicted Revenue</Text>
                              <Text variant="bodyXs" fontWeight="semibold">{formatWholeCurrency(c.saleRevenue)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">Cost Deduction</Text>
                              <Text variant="bodyXs" tone="critical">-{formatWholeCurrency(c.saleCost)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm" fontWeight="bold">Predicted Profit</Text>
                              <Text
                                variant="bodySm"
                                fontWeight="bold"
                                tone={c.saleProfit >= 0 ? "success" : "critical"}
                              >
                                {formatWholeCurrency(c.saleProfit)} ({c.saleMarginPct}%)
                              </Text>
                            </InlineStack>
                            <Text
                              variant="bodyXs"
                              tone={c.profitDelta >= 0 ? "success" : "critical"}
                            >
                              {formatWholeCurrency(c.profitDelta, true)} vs predicted selling price
                            </Text>
                          </BlockStack>
                        </Box>
                      ))}
                    </InlineGrid>
                    <ListPagination
                      page={savedCampaignsPagination.page}
                      totalPages={savedCampaignsPagination.totalPages}
                      totalItems={savedCampaignsPagination.totalItems}
                      onPageChange={savedCampaignsPagination.setPage}
                    />
                  </BlockStack>
                </Card>
              )}

              {/* Product Cost Deduction & Sale Profit Modal */}
              {activeModalProduct && (
                <Modal
                  open={Boolean(activeModalProduct)}
                  onClose={() => setActiveModalProduct(null)}
                  title={`${activeModalProduct.title} - ${saleName.trim() || "Sale"} Cost & Profit Breakdown`}
                  primaryAction={{
                    content: "Close",
                    onAction: () => setActiveModalProduct(null),
                  }}
                >
                  <Modal.Section>
                    <Box paddingInline={{ xs: "300", sm: "0" }}>
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                          <InlineStack gap="200" blockAlign="center">
                            <Icon source={CashDollarIcon} tone="success" />
                            <Text variant="bodyMd" fontWeight="bold">
                              {parsedDurationDays}-Day Forecast ({activeModalProduct.appliedDiscountPct}% Sale Discount)
                            </Text>
                          </InlineStack>
                          <Badge tone={activeModalProduct.willStockout ? "critical" : "success"}>
                            {activeModalProduct.willStockout
                              ? `Stockout Risk: ${activeModalProduct.inventoryCount} in stock vs ${activeModalProduct.predictedSaleUnits} needed`
                              : `Stock OK: ${activeModalProduct.inventoryCount} available`}
                          </Badge>
                        </InlineStack>

                        <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="150">
                              <Text variant="headingSm" as="h4">Predicted Selling Price (Per Unit)</Text>
                              <Divider />
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Predicted Selling Price</Text>
                                <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalProduct.salePrice)}</Text>
                              </InlineStack>
                              {activeModalProduct.discountPerUnit > 0 && (
                                <InlineStack align="space-between">
                                  <Text variant="bodyXs">Discount / Promo</Text>
                                  <Text variant="bodyXs">-{formatCurrency(activeModalProduct.discountPerUnit)}</Text>
                                </InlineStack>
                              )}
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">COGS</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.cogs)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Pkg, Labor &amp; Carrier</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.pkgLabor)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Shipping Cost</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.shippingCost)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Payment Gateway Fee</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.gatewayFee)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Ad Spend (CAC)</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.adSpendPerUnit)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Return Loss</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.returnLoss)}</Text>
                              </InlineStack>
                              <Divider />
                              <InlineStack align="space-between" gap="200" wrap>
                                <Text variant="bodySm" fontWeight="bold">Predicted Unit Profit</Text>
                                <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.currentUnitProfit >= 0 ? "success" : "critical"}>
                                  {formatCurrency(activeModalProduct.currentUnitProfit)} ({activeModalProduct.currentMarginPct}%)
                                </Text>
                              </InlineStack>
                            </BlockStack>
                          </Box>

                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="150">
                              <Text variant="headingSm" as="h4">During Sale (Per Unit)</Text>
                              <Divider />
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Discounted Sale Price</Text>
                                <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalProduct.predictedUnitPrice)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">COGS</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.cogs)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Pkg, Labor &amp; Carrier</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.pkgLabor)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Shipping Cost</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.shippingCost)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Recalculated Gateway Fee</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.saleGatewayFee)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Ad Spend (CAC)</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.adSpendPerUnit)}</Text>
                              </InlineStack>
                              <InlineStack align="space-between">
                                <Text variant="bodyXs">Return Loss</Text>
                                <Text variant="bodyXs">-{formatCurrency(activeModalProduct.returnLoss)}</Text>
                              </InlineStack>
                              <Divider />
                              <InlineStack align="space-between" gap="200" wrap>
                                <Text variant="bodySm" fontWeight="bold">Sale Unit Profit</Text>
                                <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.saleUnitProfit >= 0 ? "success" : "critical"}>
                                  {formatCurrency(activeModalProduct.saleUnitProfit)}
                                </Text>
                              </InlineStack>
                            </BlockStack>
                          </Box>
                        </InlineGrid>

                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="150">
                            <Text variant="headingSm" as="h4">
                              Total {parsedDurationDays}-Day Campaign Impact ({activeModalProduct.predictedSaleUnits} Predicted Units)
                            </Text>
                            <InlineStack align="space-between">
                              <Text variant="bodySm">Predicted Sale Revenue</Text>
                              <Text variant="bodySm" fontWeight="bold">{formatCurrency(activeModalProduct.predictedSaleRevenue)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodySm">Total Current Cost Deduction</Text>
                              <Text variant="bodySm" fontWeight="semibold" tone="critical">-{formatCurrency(activeModalProduct.predictedSaleCost)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between" gap="200" wrap>
                              <Text variant="bodyMd" fontWeight="bold">Predicted Sale Net Profit</Text>
                              <Text variant="bodyMd" fontWeight="bold" tone={activeModalProduct.predictedSaleProfit >= 0 ? "success" : "critical"}>
                                {formatCurrency(activeModalProduct.predictedSaleProfit)} ({formatCurrency(activeModalProduct.profitDelta, true)} vs predicted selling price)
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        </Box>
                      </BlockStack>
                    </Box>
                  </Modal.Section>
                </Modal>
              )}
              {viewSaleCampaign && (
                <Modal
                  open={Boolean(viewSaleCampaign)}
                  onClose={() => setViewSaleCampaign(null)}
                  title={`Sale Details: ${viewSaleCampaign.saleName}`}
                  secondaryActions={[
                    {
                      content: "Close",
                      onAction: () => setViewSaleCampaign(null),
                    },
                  ]}
                >
                  <Modal.Section>
                    <BlockStack gap="400">
                      <InlineStack gap="200" blockAlign="center" wrap>
                        {viewSaleCampaign.type === "competitor" ? (
                          <Badge tone="warning">
                            {`Competitor: ${viewSaleCampaign.competitorStoreName || "Competitor Store"}`}
                          </Badge>
                        ) : (
                          <Badge
                            tone={
                              viewSaleCampaign.status === "active"
                                ? "success"
                                : viewSaleCampaign.status === "scheduled"
                                  ? "info"
                                  : "subdued"
                            }
                          >
                            {viewSaleCampaign.status === "active"
                              ? "Active Live"
                              : viewSaleCampaign.status === "scheduled"
                                ? "Scheduled"
                                : "Ended"}
                          </Badge>
                        )}
                        <Badge tone="warning">{`${viewSaleCampaign.discountPercent || 0}% OFF`}</Badge>
                        {viewSaleCampaign.type !== "competitor" &&
                          (viewSaleCampaign.variantSnapshots || []).length > 0 && (
                            <Badge tone={viewSaleCampaign.priceRestored ? "subdued" : viewSaleCampaign.priceApplied ? "success" : "info"}>
                              {viewSaleCampaign.priceRestored
                                ? "Original price restored"
                                : viewSaleCampaign.priceApplied
                                  ? "Storefront price live"
                                  : "Storefront price scheduled"}
                            </Badge>
                          )}
                      </InlineStack>

                      <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <Text variant="headingSm" as="h4">
                            Schedule &amp; Performance Summary
                          </Text>
                          <InlineStack align="space-between" wrap>
                            <Text variant="bodySm" tone="subdued">Duration</Text>
                            <Text variant="bodySm" fontWeight="semibold">
                              {viewSaleCampaign.startDate} {viewSaleCampaign.startTime} to {viewSaleCampaign.endDate} {viewSaleCampaign.endTime}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between" wrap>
                            <Text variant="bodySm" tone="subdued">Units Sold</Text>
                            <Text variant="bodySm" fontWeight="bold">
                              {Number(viewSaleCampaign.metrics?.unitsSold || 0).toLocaleString()} units
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between" wrap>
                            <Text variant="bodySm" tone="subdued">Net Sales / Revenue</Text>
                            <Text variant="bodySm" fontWeight="bold">
                              {formatCurrency(viewSaleCampaign.metrics?.netSales || 0)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between" wrap>
                            <Text variant="bodySm" tone="subdued">Total Deducted Costs</Text>
                            <Text variant="bodySm" fontWeight="semibold" tone="critical">
                              -{formatCurrency(viewSaleCampaign.metrics?.totalAllCosts || 0)}
                            </Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between" wrap>
                            <Text variant="bodyMd" fontWeight="bold">Net Profit</Text>
                            <Text
                              variant="bodyMd"
                              fontWeight="bold"
                              tone={(viewSaleCampaign.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}
                            >
                              {formatCurrency(viewSaleCampaign.metrics?.netProfit || 0)} ({viewSaleCampaign.metrics?.marginPercent || 0}% margin)
                            </Text>
                          </InlineStack>
                        </BlockStack>
                      </Box>

                      <BlockStack gap="200">
                        <Text variant="headingSm" as="h4">
                          Products Included ({(viewSaleCampaign.selectedProducts || []).length})
                        </Text>
                        {(viewSaleCampaign.selectedProducts || []).length > 0 ? (
                          <BlockStack gap="200">
                            {(viewSaleCampaign.selectedProducts || []).map((sp, spIdx) => {
                              const matchedProf = (mongoProfiles || []).find(
                                (mp) => mp.productId === sp.productId && (!sp.variantId || mp.variantId === sp.variantId)
                              ) || (mongoProfiles || []).find((mp) => mp.productId === sp.productId);
                              const matchedShop = (shopifyProducts || []).find((p) => p.id === sp.productId);
                              const matchedVar =
                                matchedShop?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
                                matchedShop?.variants?.nodes?.find((v) => sp.sku && v.sku === sp.sku) ||
                                matchedShop?.variants?.nodes?.[0];
                              const rawVar = sp.variantTitle || matchedProf?.variantTitle || matchedVar?.title || "";
                              const cleanVar = rawVar && rawVar !== "Default Title" ? rawVar : "";
                              const origPrice = Number(sp.originalPrice || sp.salePrice || matchedProf?.salePrice || 0);
                              const discPct = Number(viewSaleCampaign.discountPercent || 0);
                              const salePrice = Number((origPrice * (1 - discPct / 100)).toFixed(2));
                              return (
                                <Box
                                  key={`${sp.productId || sp.title || spIdx}-${spIdx}`}
                                  padding="250"
                                  background="bg-surface-secondary"
                                  borderRadius="200"
                                >
                                  <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                    <BlockStack gap="050">
                                      <InlineStack gap="100" blockAlign="center" wrap>
                                        <Text as="span" variant="bodySm" fontWeight="bold">
                                          {sp.title || "Product"}
                                        </Text>
                                        {cleanVar && (
                                          <Badge tone="attention" size="small">
                                            {cleanVar}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      {(sp.sku || matchedProf?.sku) && (
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          SKU: {sp.sku || matchedProf?.sku}
                                        </Text>
                                      )}
                                    </BlockStack>
                                    <BlockStack gap="050" inlineAlign="end">
                                      <Text as="span" variant="bodySm" fontWeight="semibold">
                                        Sale: {formatCurrency(salePrice)}
                                      </Text>
                                      {origPrice > 0 && (
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Original: {formatCurrency(origPrice)}
                                        </Text>
                                      )}
                                    </BlockStack>
                                  </InlineStack>
                                </Box>
                              );
                            })}
                          </BlockStack>
                        ) : (
                          <Text as="p" variant="bodySm" tone="subdued">
                            No individual products recorded for this sale.
                          </Text>
                        )}
                      </BlockStack>
                    </BlockStack>
                  </Modal.Section>
                </Modal>
              )}
            </BlockStack>
          </PlanLockOverlay>
        )}
      </Box>
    </Page>
  );
}
