import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate, useFetcher, useSearchParams } from "react-router";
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
  Box,
  Divider,
  Select,
  Tabs,
  IndexTable,
  Thumbnail,
  ProgressBar,
  EmptyState,
  TextField,
  Banner,
  useBreakpoints,
} from "@shopify/polaris";
import {
  ImageIcon,
  ChartVerticalIcon,
  ArrowRightIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import {
  fetchAllShopifyProducts,
  getShopifyProductImageUrl,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";

function round2(v) {
  return Number((Number(v) || 0).toFixed(2));
}

function round1(v) {
  return Number((Number(v) || 0).toFixed(1));
}

function fmtMoney(v) {
  const num = Number(v) || 0;
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatRelativeTime(isoDate) {
  if (!isoDate) return "Just now";
  const diffMs = Date.now() - new Date(isoDate).getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return "Just now";
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(isoDate).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function severityTone(severity) {
  if (severity === "critical") return "critical";
  if (severity === "warning") return "warning";
  if (severity === "success") return "success";
  return "info";
}

function tierBadge(tier) {
  if (tier === "healthy") return <Badge tone="success">Healthy</Badge>;
  if (tier === "moderate") return <Badge tone="info">Moderate</Badge>;
  if (tier === "at_risk") return <Badge tone="warning">At Risk</Badge>;
  return <Badge tone="critical">Loss</Badge>;
}

const ACTIVITY_RANGE_OPTIONS = {
  "7d": { label: "Last 7 Days", days: 7 },
  "30d": { label: "Last 30 Days", days: 30 },
  "90d": { label: "Last 90 Days", days: 90 },
  all: { label: "All Time", days: 0 },
};

const MODULE_FILTER_OPTIONS = [
  { label: "All Modules", value: "all" },
  { label: "AI Profit Calculator", value: "profit-calculator" },
  { label: "Hidden Cost Detector", value: "hidden-costs" },
  { label: "Smart Pricing Advisor", value: "pricing-advisor" },
  { label: "Competitor Intelligence", value: "competitor-intelligence" },
  { label: "Supplier Cost Tracker", value: "supplier-costs" },
  { label: "Dashboard & Sync", value: "dashboard" },
];

const APP_MODULES = [
  { title: "AI Profit Calculator", desc: "Unit & SKU cost breakdown", route: "/app", tag: "Core" },
  { title: "Store Analytics", desc: "Deep profit & trend charts", route: "/app/analytics", tag: "Analytics" },
  { title: "Hidden Cost Detector", desc: "Packaging, shipping & returns", route: "/app/hidden-cost-detector", tag: "Audit" },
  { title: "Smart Pricing Advisor", desc: "Target-margin price engine", route: "/app/smart-pricing-advisor", tag: "Pricing" },
  { title: "Competitor Intel", desc: "Track rival store prices", route: "/app/competitor-price-intelligence", tag: "Market" },
  { title: "Profit Leakage", desc: "Discounts, fees & ad CAC", route: "/app/profit-leakage-detector", tag: "Audit" },
  { title: "AI Sales Forecasting", desc: "Projected revenue & profit", route: "/app/sales-forecasting", tag: "AI" },
  { title: "Discount Analyzer", desc: "Break-even promo simulator", route: "/app/discount-impact-analyzer", tag: "Pricing" },
  { title: "Supplier Cost Tracker", desc: "Wholesale cost drift alerts", route: "/app/supplier-cost-tracker", tag: "Costs" },
  { title: "Inventory Intelligence", desc: "GMROI & trapped capital", route: "/app/inventory-profit-intelligence", tag: "Stock" },
  { title: "Profit Reports", desc: "Automated P&L statements", route: "/app/automated-profit-reports", tag: "Reports" },
];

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

  // 1. Fetch live Shopify catalog (paginated across all store products)
  let shopifyProducts = [];
  try {
    shopifyProducts = await fetchAllShopifyProducts(admin, {
      includeVendor: true,
      variantsFirst: 25,
    });
  } catch (err) {
    console.warn("[Dashboard] Shopify GraphQL fetch warning:", err.message);
  }

  // 2. Fetch saved MongoDB product cost profiles
  let mongoProfiles = [];
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const json = await res.json();
      if (json?.success && Array.isArray(json.data)) {
        mongoProfiles = json.data;
      }
    }
  } catch (err) {
    console.warn("[Dashboard] MongoDB profiles fetch warning:", err.message);
  }

  // 3. Build Shopify catalog metadata map (only for enriching saved profiles & showing catalog coverage)
  const shopifyMeta = [];
  const shopifyMap = new Map();
  for (const sp of shopifyProducts) {
    const primaryVariant = sp.variants?.nodes?.[0];
    const rawVariantTitle = primaryVariant?.title || "";
    const meta = {
      productId: sp.id,
      variantId: primaryVariant?.id || "",
      variantTitle: rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "",
      title: sp.title,
      sku: primaryVariant?.sku || "SKU",
      imageUrl: getShopifyProductImageUrl(sp, primaryVariant),
      salePrice: Number(primaryVariant?.price || 0),
      cogs: Number(primaryVariant?.inventoryItem?.unitCost?.amount || 0),
      inventoryQuantity: Number(primaryVariant?.inventoryQuantity ?? 0),
    };
    shopifyMeta.push(meta);
    shopifyMap.set(sp.id, meta);
  }
  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  // 4. Fetch backend dashboard summary (strictly from saved ProductCostProfile & real AppActivity)
  let backendConnected = false;
  let activities = [];
  let alerts = [];
  let productRows = [];
  let estimatedRecovery = 0;
  let competitorTrackersCount = 0;
  let targetMarginPercent = 25;
  let baseStats = {
    grossSales: 0,
    discounts: 0,
    netSales: 0,
    cogs: 0,
    shipping: 0,
    gateway: 0,
    ads: 0,
    returns: 0,
    netProfit: 0,
    healthyCount: 0,
    moderateCount: 0,
    atRiskCount: 0,
    lossCount: 0,
    totalSkus: 0,
  };

  try {
    const res = await backendFetch(`${BACKEND_URL}/api/dashboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shop,
        products: shopifyMeta,
        limit: 50,
      }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.success && json.data) {
        backendConnected = true;
        const d = json.data;
        const k = d.kpis || {};
        activities = d.activities || [];
        alerts = d.alerts || [];
        productRows = d.productRows || [];
        estimatedRecovery = Number(k.estimatedRecovery || 0);
        competitorTrackersCount = Number(k.competitorTrackersCount || 0);
        targetMarginPercent = Number(k.targetMarginPercent || 25);
        baseStats = {
          grossSales: round2(k.grossSales || 0),
          discounts: round2(k.discounts || 0),
          netSales: round2(k.netSales || 0),
          cogs: round2(k.cogs || 0),
          shipping: round2(k.shipping || 0),
          gateway: round2(k.gateway || 0),
          ads: round2(k.ads || 0),
          returns: round2(k.returns || 0),
          netProfit: round2(k.netProfit || 0),
          healthyCount: Number(k.healthyCount || 0),
          moderateCount: Number(k.moderateCount || 0),
          atRiskCount: Number(k.atRiskCount || 0),
          lossCount: Number(k.lossCount || 0),
          totalSkus: Number(k.totalProductsTracked || productRows.length || 0),
        };
      }
    }
  } catch (err) {
    console.warn("[Dashboard] Backend unavailable, computing from saved profiles:", err.message);
  }

  const shopifyCatalogCount = shopifyProducts.length;
  // Ensure backend productRows also have imageUrl resolved from full Shopify catalog
  if (productRows.length > 0) {
    productRows = productRows.map((row) => {
      if (row.imageUrl) return row;
      const match = findShopifyMatch(shopifyLookup, {
        productId: row.productId,
        variantId: row.variantId,
        sku: row.sku,
        title: row.title,
      });
      return match.imageUrl ? { ...row, imageUrl: match.imageUrl } : row;
    });
  }

  // Fallback if /api/dashboard POST failed: compute only from saved profiles.
  if (!backendConnected && mongoProfiles.length > 0) {
    for (const prof of mongoProfiles) {
      const salePrice = Number(prof.salePrice ?? 0);
      if (salePrice <= 0) continue;

      const { product: matchedProd, variant: matchedVar, imageUrl: shopifyImg } =
        findShopifyMatch(shopifyLookup, {
          productId: prof.productId,
          variantId: prof.variantId,
          sku: prof.sku,
          title: prof.title,
        });
      const liveMeta = shopifyMap.get(prof.productId) || matchedProd;
      const cogs = Number(prof.cogs ?? 0);
      const shipping = Number(prof.shippingCost ?? 0);
      const discount = Number(prof.discountPerUnit ?? 0);
      const ads = Number(prof.adSpendPerUnit ?? 0);
      const gateway =
        prof.gatewayFee != null
          ? Number(prof.gatewayFee)
          : round2(salePrice * Number(prof.paymentGatewayRate ?? 0.029) + Number(prof.paymentGatewayFixed ?? 0.3));
      const returns =
        prof.amortizedReturnLoss != null
          ? Number(prof.amortizedReturnLoss)
          : round2(Number(prof.returnRate ?? 0) * Number(prof.returnCostPerUnit ?? 0));

      const netSales = round2(Math.max(0, salePrice - discount));
      const netProfit =
        prof.netProfit != null
          ? round2(prof.netProfit)
          : round2(salePrice - (cogs + shipping + gateway + ads + returns + discount));
      const marginPercent =
        prof.netMarginPercent != null
          ? round1(prof.netMarginPercent)
          : salePrice > 0
            ? round1((netProfit / salePrice) * 100)
            : 0;
      const tier =
        marginPercent < 0
          ? "loss"
          : marginPercent < 10
            ? "at_risk"
            : marginPercent < 25
              ? "moderate"
              : "healthy";

      baseStats.grossSales = round2(baseStats.grossSales + salePrice);
      baseStats.discounts = round2(baseStats.discounts + discount);
      baseStats.netSales = round2(baseStats.netSales + netSales);
      baseStats.cogs = round2(baseStats.cogs + cogs);
      baseStats.shipping = round2(baseStats.shipping + shipping);
      baseStats.gateway = round2(baseStats.gateway + gateway);
      baseStats.ads = round2(baseStats.ads + ads);
      baseStats.returns = round2(baseStats.returns + returns);
      baseStats.netProfit = round2(baseStats.netProfit + netProfit);
      baseStats.totalSkus += 1;

      if (tier === "healthy") baseStats.healthyCount += 1;
      else if (tier === "moderate") baseStats.moderateCount += 1;
      else if (tier === "at_risk") baseStats.atRiskCount += 1;
      else baseStats.lossCount += 1;

      productRows.push({
        productId: prof.productId,
        variantId: prof.variantId || "",
        title: prof.title || liveMeta?.title || "Product",
        sku: prof.sku || liveMeta?.sku || matchedVar?.sku || "SKU",
        imageUrl: prof.imageUrl || liveMeta?.imageUrl || shopifyImg || "",
        salePrice: round2(salePrice),
        cogs: round2(cogs),
        netSales,
        netProfit,
        marginPercent,
        tier,
        hasSavedProfile: true,
      });
    }
  }

  if (alerts.length === 0) {
    if (baseStats.totalSkus === 0) {
      alerts.push({
        id: "no-saved-profiles",
        severity: "info",
        title: "No saved product cost profiles yet",
        description: "Save your product COGS and shipping costs in AI Profit Calculator to see real dashboard metrics.",
        actionLabel: "Open Calculator",
        route: "/app",
      });
    } else {
      if (baseStats.lossCount > 0) {
        alerts.push({
          id: "loss-skus",
          severity: "critical",
          title: `${baseStats.lossCount} saved product${baseStats.lossCount === 1 ? " is" : "s are"} losing money`,
          description: "Adjust retail pricing or lower ad CAC in Smart Pricing Advisor.",
          actionLabel: "Fix Pricing",
          route: "/app/smart-pricing-advisor",
        });
      }
      if (baseStats.atRiskCount > 0) {
        alerts.push({
          id: "risk-skus",
          severity: "warning",
          title: `${baseStats.atRiskCount} saved product${baseStats.atRiskCount === 1 ? " has" : "s have"} thin margin (<10%)`,
          description: "Discounts or shipping deficits can push these into net loss.",
          actionLabel: "Audit Leakage",
          route: "/app/profit-leakage-detector",
        });
      }
      if (alerts.length === 0) {
        alerts.push({
          id: "healthy-catalog",
          severity: "success",
          title: "Profiled catalog margins look healthy",
          description: "Explore Smart Pricing Advisor to scale top-margin winners.",
          actionLabel: "Open Pricing Advisor",
          route: "/app/smart-pricing-advisor",
        });
      }
    }
  }

  // Ensure every productRow carries its specific variantTitle (excluding "Default Title")
  const profileVariantByKey = new Map();
  for (const prof of mongoProfiles) {
    const cleanVar = prof.variantTitle && prof.variantTitle !== "Default Title" ? prof.variantTitle : "";
    if (cleanVar) {
      if (prof.variantId) profileVariantByKey.set(String(prof.variantId), cleanVar);
      if (prof.productId) profileVariantByKey.set(String(prof.productId), cleanVar);
    }
  }
  const shopifyVariantById = new Map();
  for (const sp of shopifyProducts) {
    for (const v of sp.variants?.nodes || []) {
      const cleanVar = v.title && v.title !== "Default Title" ? v.title : "";
      if (cleanVar && v.id) shopifyVariantById.set(String(v.id), cleanVar);
    }
  }
  productRows = productRows.map((row) => {
    const rawVar =
      row.variantTitle ||
      (row.variantId && (shopifyVariantById.get(String(row.variantId)) || profileVariantByKey.get(String(row.variantId)))) ||
      profileVariantByKey.get(String(row.productId)) ||
      shopifyMap.get(row.productId)?.variantTitle ||
      "";
    return {
      ...row,
      variantTitle: rawVar && rawVar !== "Default Title" ? rawVar : "",
    };
  });

  // 3b. Prefetch all standard real-time order profit periods in parallel for instant switching
  const PRESET_PERIODS = ["today", "yesterday", "7d", "30d", "90d", "year", "all"];
  const realTimeProfitByPeriod = {};
  let realTimeProfit = null;

  try {
    const fetchPeriodSummary = async (period, start, end) => {
      try {
        const rtParams = new URLSearchParams({ shop, period });
        if (start) rtParams.set("startDate", start);
        if (end) rtParams.set("endDate", end);
        const rtRes = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?${rtParams.toString()}`);
        return rtRes.ok ? await rtRes.json() : null;
      } catch {
        return null;
      }
    };

    const presetResults = await Promise.all(
      PRESET_PERIODS.map((p) => fetchPeriodSummary(p))
    );
    PRESET_PERIODS.forEach((p, idx) => {
      if (presetResults[idx]) {
        realTimeProfitByPeriod[p] = presetResults[idx];
      }
    });

    if (orderPeriod === "custom" && (orderStartDate || orderEndDate)) {
      const customRes = await fetchPeriodSummary("custom", orderStartDate, orderEndDate);
      if (customRes) {
        realTimeProfitByPeriod.custom = customRes;
      }
    }

    realTimeProfit = realTimeProfitByPeriod[orderPeriod] || realTimeProfitByPeriod["30d"] || null;
  } catch (err) {
    console.warn("[Dashboard] Real-time order profit fetch warning:", err.message);
  }

  return {
    shop,
    backendConnected,
    targetMarginPercent,
    competitorTrackersCount,
    savedProfilesCount: mongoProfiles.length,
    shopifyCatalogCount,
    estimatedRecovery,
    baseStats,
    productRows,
    activities,
    alerts,
    realTimeProfit,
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

  if (intent === "sync_orders") {
    try {
      const syncResult = await syncShopifyOrdersToBackend(admin, shop, { maxPages: 5 });
      await handlePageSyncAction({
        shop,
        module: "dashboard",
        moduleLabel: "Real-Time Order Sync",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time profit, actual selling prices, discounts, and refunds.",
        route: "/app/dashboard",
      });
      return { ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

  if (intent === "log_sync") {
    try {
      await syncShopifyOrdersToBackend(admin, shop, { maxPages: 2 });
    } catch (err) {
      console.warn("[Dashboard] Background order sync during log_sync skipped:", err?.message);
    }
    return handlePageSyncAction({
      shop,
      module: "dashboard",
      moduleLabel: "Dashboard & Sync",
      title: "Synced Shopify catalog & refreshed dashboard",
      description: "Re-evaluated catalog margins, cost breakdown, and activity feed.",
      route: "/app/dashboard",
    });
  }

  return { ok: true };
};

export default function DashboardPage() {
  const {
    shop,
    backendConnected,
    targetMarginPercent,
    competitorTrackersCount,
    savedProfilesCount,
    shopifyCatalogCount,
    estimatedRecovery,
    baseStats,
    productRows,
    activities,
    alerts,
    realTimeProfit: initialRealTimeProfit,
    realTimeProfitByPeriod = {},
    orderPeriod: initialOrderPeriod,
    activePlanKey = "free",
    orderStartDate,
    orderEndDate,
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const orderFetcher = useFetcher();
  const isSyncingOrders = orderFetcher.state !== "idle";

  const [orderPeriod, setOrderPeriod] = useState(initialOrderPeriod || "30d");
  const [customStart, setCustomStart] = useState(orderStartDate || "");
  const [customEnd, setCustomEnd] = useState(orderEndDate || "");

  useEffect(() => {
    if (initialOrderPeriod === "custom") {
      setOrderPeriod("custom");
    }
  }, [initialOrderPeriod]);

  const realTimeProfit = useMemo(() => {
    return (
      realTimeProfitByPeriod?.[orderPeriod] ||
      (orderPeriod === initialOrderPeriod ? initialRealTimeProfit : null) ||
      realTimeProfitByPeriod?.["30d"] ||
      initialRealTimeProfit ||
      null
    );
  }, [realTimeProfitByPeriod, orderPeriod, initialOrderPeriod, initialRealTimeProfit]);

  const handleOrderPeriodChange = (nextPeriod) => {
    if (!planLimits.allowedPeriods.includes(nextPeriod)) return;
    setOrderPeriod(nextPeriod);
  };

  const handleApplyCustomDates = () => {
    const next = new URLSearchParams(searchParams);
    next.set("period", "custom");
    if (customStart) next.set("startDate", customStart);
    if (customEnd) next.set("endDate", customEnd);
    setSearchParams(next, { preventScrollReset: true });
  };

  const handleSyncOrders = () => {
    orderFetcher.submit({ intent: "sync_orders" }, { method: "post" });
  };
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Store catalog synced & dashboard updated",
    refreshToast: "Dashboard data refreshed",
  });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [range, setRange] = useState("30d");
  const [selectedTab, setSelectedTab] = useState(0);
  const { mdDown } = useBreakpoints();
  const [activityFilter, setActivityFilter] = useState("all");
  const [productFilter, setProductFilter] = useState("all");

  const rangeDays = ACTIVITY_RANGE_OPTIONS[range]?.days ?? 30;
  const rangeLabel = ACTIVITY_RANGE_OPTIONS[range]?.label || "Last 30 Days";

  const metrics = useMemo(() => {
    const grossSales = round2(baseStats.grossSales);
    const discounts = round2(baseStats.discounts);
    const netSales = round2(baseStats.netSales);
    const cogs = round2(baseStats.cogs);
    const shipping = round2(baseStats.shipping);
    const gateway = round2(baseStats.gateway);
    const ads = round2(baseStats.ads);
    const returns = round2(baseStats.returns);
    const totalCosts = round2(cogs + shipping + gateway + ads + returns);
    const netProfit = round2(baseStats.netProfit);
    const marginPercent = grossSales > 0 ? round1((netProfit / grossSales) * 100) : 0;
    const recovery = round2(estimatedRecovery);

    return {
      grossSales,
      discounts,
      netSales,
      cogs,
      shipping,
      gateway,
      ads,
      returns,
      totalCosts,
      netProfit,
      marginPercent,
      recovery,
    };
  }, [baseStats, estimatedRecovery]);

  const costBreakdown = useMemo(() => {
    const denom = metrics.grossSales > 0 ? metrics.grossSales : 1;
    const items = [
      { key: "cogs", label: "Product COGS", amount: metrics.cogs, tone: "primary" },
      { key: "ads", label: "Ad Spend / CAC", amount: metrics.ads, tone: "highlight" },
      { key: "shipping", label: "Shipping & Fulfillment", amount: metrics.shipping, tone: "primary" },
      { key: "gateway", label: "Payment Gateway Fees", amount: metrics.gateway, tone: "primary" },
      { key: "returns", label: "Returns & Refunds", amount: metrics.returns, tone: "critical" },
    ];
    return items.map((it) => ({
      ...it,
      pct: metrics.grossSales > 0 ? Math.min(100, Math.max(0, round1((it.amount / denom) * 100))) : 0,
    }));
  }, [metrics]);

  const filteredActivities = useMemo(() => {
    const cutoff = rangeDays > 0 ? Date.now() - rangeDays * 24 * 60 * 60 * 1000 : 0;
    return activities.filter((a) => {
      if (activityFilter !== "all" && a.module !== activityFilter) return false;
      if (cutoff > 0 && a.createdAt) {
        const ts = new Date(a.createdAt).getTime();
        if (!Number.isNaN(ts) && ts < cutoff) return false;
      }
      return true;
    });
  }, [activities, activityFilter, rangeDays]);

  const filteredProducts = useMemo(() => {
    let list = productRows.map((p) => ({
      ...p,
      scaledProfit: round2(p.netProfit),
      scaledSales: round2(p.netSales),
    }));
    if (productFilter === "risk") {
      list = list.filter((p) => p.tier === "loss" || p.tier === "at_risk");
      list.sort((a, b) => a.scaledProfit - b.scaledProfit);
    } else if (productFilter === "winners") {
      list = list.filter((p) => p.tier === "healthy" || p.tier === "moderate");
      list.sort((a, b) => b.scaledProfit - a.scaledProfit);
    } else {
      list.sort((a, b) => b.scaledProfit - a.scaledProfit);
    }
    return list.slice(0, 12);
  }, [productRows, productFilter]);

  const tabs = [
    {
      id: "activity",
      content: `App Activity (${filteredActivities.length})`,
    },
    {
      id: "products",
      content: `Saved Margins (${baseStats.totalSkus})`,
    },
    {
      id: "alerts",
      content: `Alerts & Insights (${alerts.length})`,
    },
  ];

  const {
    page: activitiesPage,
    setPage: setActivitiesPage,
    totalPages: activitiesTotalPages,
    paginatedItems: paginatedActivities,
    totalItems: activitiesTotalItems,
  } = usePagination(filteredActivities);

  const {
    page: productsPage,
    setPage: setProductsPage,
    totalPages: productsTotalPages,
    paginatedItems: paginatedProducts,
    totalItems: productsTotalItems,
  } = usePagination(filteredProducts);

  const {
    page: alertsPage,
    setPage: setAlertsPage,
    totalPages: alertsTotalPages,
    paginatedItems: paginatedAlerts,
    totalItems: alertsTotalItems,
  } = usePagination(alerts);

  const visibleRealTimeProducts = useMemo(() => {
    return applyProductLimit(realTimeProfit?.productBreakdown || [], planLimits.productLimit);
  }, [realTimeProfit?.productBreakdown, planLimits.productLimit]);

  const {
    page: realTimeProfitPage,
    setPage: setRealTimeProfitPage,
    totalPages: realTimeProfitTotalPages,
    paginatedItems: paginatedRealTimeProfit,
    totalItems: realTimeProfitTotalItems,
  } = usePagination(visibleRealTimeProducts);

  const totalSkus = Math.max(1, baseStats.totalSkus);

  return (
    <Page
      title="Dashboard"
      subtitle={`${shop} · ${rangeLabel}`}
      titleMetadata={
        <InlineStack gap="200">
          <Badge tone={backendConnected ? "success" : "info"}>
            {backendConnected ? "Live Connected" : "Catalog Mode"}
          </Badge>
          <Badge>{`${savedProfilesCount} Cost Profiles`}</Badge>
        </InlineStack>
      }
      primaryAction={{
        content: "Profit Calculator",
        onAction: () => navigate("/app"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Full Analytics",
          icon: ChartVerticalIcon,
          onAction: () => navigate("/app/analytics"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading MarginPilot Dashboard..."
            description="Fetching store profit performance, cost waterfall, and live app activity."
          />
        ) : (
          <BlockStack gap="500">
            {/* Real-Time Store Sales & Profit (Actual Orders) */}
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap>
                  <BlockStack gap="100">
                    <InlineStack gap="200" blockAlign="center">
                      <Text as="h2" variant="headingMd">
                        Real-Time Store Profit (Actual Orders)
                      </Text>
                      <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                        {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                      </Badge>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Live profit from real Shopify sales, actual selling prices, discounts, refunds, and all configured costs.
                    </Text>
                  </BlockStack>
                  <InlineStack gap="200" blockAlign="center" wrap>
                    <Button
                      variant="primary"
                      loading={isSyncingOrders}
                      onClick={handleSyncOrders}
                    >
                      Sync Store Orders
                    </Button>
                  </InlineStack>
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
                  {mdDown ? (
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
                        value={orderPeriod}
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
                          pressed={orderPeriod === opt.id}
                          disabled={!planLimits.allowedPeriods.includes(opt.id)}
                          icon={!planLimits.allowedPeriods.includes(opt.id) ? LockIcon : undefined}
                          onClick={() => handleOrderPeriodChange(opt.id)}
                        >
                          {opt.label}
                        </Button>
                      ))}
                    </ButtonGroup>
                  )}

                  {orderPeriod === "custom" && (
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
                      isLocked={planLimits.lockDashboardSummaryBoxes}
                      title="Real-Time Profit Summary Locked"
                      description="Detailed profit metrics are not available on the Free plan. Upgrade to unlock full store analytics."
                    >
                      <BlockStack gap="400">
                        <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                          <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                            <BlockStack gap="100">
                              <InlineStack align="space-between">
                                <Text as="p" variant="bodySm" tone="subdued">Real Net Profit</Text>
                                <Badge tone={realTimeProfit.summary.marginPercent >= targetMarginPercent ? "success" : "warning"}>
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
                                COGS {fmtMoney(realTimeProfit.summary.totalCogs)} · Fees {fmtMoney(realTimeProfit.summary.totalGatewayFee)} · Ship {fmtMoney(realTimeProfit.summary.totalShippingCost)}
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
                            {realTimeProfit.summary.missingCostOrders} order(s) include products without a saved COGS profile. Save their costs in AI Profit Calculator for 100% accurate profit.
                          </Banner>
                        )}
                      </BlockStack>
                    </PlanLockOverlay>

                    {realTimeProfit.productBreakdown?.length > 0 ? (
                      <BlockStack gap="200">
                        <Text as="h3" variant="headingSm">
                          Real Product Sales & Profit Breakdown ({orderPeriod})
                        </Text>
                        {mdDown ? (
                          <BlockStack gap="300">
                            {paginatedRealTimeProfit.map((item, idx) => (
                              <Box
                                key={`${item.productId}-${idx}`}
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
                                      <Text as="span" variant="bodyXs" tone="subdued">Avg Selling Price</Text>
                                      <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.avgSellingPrice)}</Text>
                                    </BlockStack>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">Net Sales</Text>
                                      <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.netSales)}</Text>
                                    </BlockStack>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">Total Cost</Text>
                                      <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.totalCost)}</Text>
                                    </BlockStack>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                      <Text as="span" variant="bodySm" fontWeight="bold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.netProfit)}
                                      </Text>
                                    </BlockStack>
                                  </InlineGrid>
                                </BlockStack>
                              </Box>
                            ))}
                          </BlockStack>
                        ) : (
                          <IndexTable
                            resourceName={{ singular: "sold product", plural: "sold products" }}
                            itemCount={paginatedRealTimeProfit.length}
                            selectable={false}
                            headings={[
                              { title: "Product" },
                              { title: "Units Sold" },
                              { title: "Avg Selling Price" },
                              { title: "Net Sales" },
                              { title: "Total Cost" },
                              { title: "Net Profit" },
                              { title: "Margin" },
                            ]}
                          >
                            {paginatedRealTimeProfit.map((item, idx) => (
                              <IndexTable.Row id={`${item.productId}-${idx}`} key={`${item.productId}-${idx}`} position={idx}>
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
                                <IndexTable.Cell>{fmtMoney(item.avgSellingPrice)}</IndexTable.Cell>
                                <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                <IndexTable.Cell>{fmtMoney(item.totalCost)}</IndexTable.Cell>
                                <IndexTable.Cell>
                                  <Text as="span" fontWeight="semibold" tone={item.netProfit >= 0 ? "success" : "critical"}>
                                    {fmtMoney(item.netProfit)}
                                  </Text>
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
                          page={realTimeProfitPage}
                          totalPages={realTimeProfitTotalPages}
                          totalItems={realTimeProfitTotalItems}
                          onPageChange={setRealTimeProfitPage}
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

            {/* Timeframe Switcher + Hero 4-KPI Grid */}
            <PlanLockOverlay
              isLocked={planLimits.lockDashboardHeroKpis}
              title="KPI Overview Locked"
              description="Storewide KPI cards are not available on the Free plan. Upgrade to unlock."
            >
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap>
                  <Text as="p" variant="bodyMd" tone="subdued">
                    Metrics derived from your saved cost profiles and live app activity ({savedProfilesCount} of {shopifyCatalogCount} Shopify SKUs profiled).
                  </Text>
                  <ButtonGroup variant="segmented">
                    <Button pressed={range === "7d"} onClick={() => setRange("7d")}>
                      7 Days
                    </Button>
                    <Button pressed={range === "30d"} onClick={() => setRange("30d")}>
                      30 Days
                    </Button>
                    <Button pressed={range === "90d"} onClick={() => setRange("90d")}>
                      90 Days
                    </Button>
                    <Button pressed={range === "all"} onClick={() => setRange("all")}>
                      All Time
                    </Button>
                  </ButtonGroup>
                </InlineStack>

                {/* Hero 4-KPI Grid */}
                <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                  <Card>
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="p" variant="bodySm" tone="subdued">
                          True Net Profit
                        </Text>
                        <Badge tone={metrics.marginPercent >= targetMarginPercent ? "success" : "warning"}>
                          {`${metrics.marginPercent}% margin`}
                        </Badge>
                      </InlineStack>
                      <Text
                        as="p"
                        variant="headingXl"
                        tone={metrics.netProfit >= 0 ? "success" : "critical"}
                      >
                        {fmtMoney(metrics.netProfit)}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Target: {targetMarginPercent}% net margin
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="150">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Net Revenue
                      </Text>
                      <Text as="p" variant="headingXl">
                        {fmtMoney(metrics.netSales)}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Gross {fmtMoney(metrics.grossSales)} · Discounts -{fmtMoney(metrics.discounts)}
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="150">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Total Loaded Costs
                      </Text>
                      <Text as="p" variant="headingXl" tone="critical">
                        {fmtMoney(metrics.totalCosts)}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        COGS, shipping, fees, ads & returns
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="p" variant="bodySm" tone="subdued">
                          Catalog Health
                        </Text>
                        <Badge tone={baseStats.totalSkus === 0 ? "info" : baseStats.lossCount > 0 ? "critical" : "success"}>
                          {baseStats.totalSkus === 0
                            ? "No Profiles"
                            : baseStats.lossCount > 0
                              ? `${baseStats.lossCount} Loss`
                              : "Healthy"}
                        </Badge>
                      </InlineStack>
                      <Text as="p" variant="headingXl">
                        {`${baseStats.healthyCount}/${baseStats.totalSkus}`}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Healthy SKUs · {competitorTrackersCount} competitor trackers
                      </Text>
                    </BlockStack>
                  </Card>
                </InlineGrid>
              </BlockStack>
            </PlanLockOverlay>

            {/* Visual Cost Waterfall + Margin Health Split */}
            <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
              <PlanLockOverlay
                isLocked={planLimits.lockDashboardCostBreakdown}
                title="Cost Breakdown Locked"
                description="Cost breakdown analytics require Essential or Professional plan. Upgrade to unlock."
              >
                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h2" variant="headingMd">
                        Cost Breakdown (Saved Profiles)
                      </Text>
                      <Button variant="plain" onClick={() => navigate("/app/hidden-cost-detector")}>
                        Audit Costs
                      </Button>
                    </InlineStack>
                    <Divider />
                    <BlockStack gap="300">
                      {costBreakdown.map((item) => (
                        <BlockStack key={item.key} gap="100">
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodySm" fontWeight="medium">
                              {item.label}
                            </Text>
                            <Text as="span" variant="bodySm" tone="subdued">
                              {fmtMoney(item.amount)} ({item.pct}% of Gross)
                            </Text>
                          </InlineStack>
                          <ProgressBar progress={item.pct} tone={item.tone} size="small" />
                        </BlockStack>
                      ))}
                    </BlockStack>
                  </BlockStack>
                </Card>
              </PlanLockOverlay>

              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h2" variant="headingMd">
                      Margin Distribution & Recovery
                    </Text>
                    <Button variant="plain" onClick={() => navigate("/app/smart-pricing-advisor")}>
                      Optimize Prices
                    </Button>
                  </InlineStack>
                  <Divider />
                  <BlockStack gap="250">
                    <BlockStack gap="100">
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm">Healthy (≥25% margin)</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">{baseStats.healthyCount} SKUs</Text>
                      </InlineStack>
                      <ProgressBar
                        progress={baseStats.totalSkus > 0 ? Math.round((baseStats.healthyCount / totalSkus) * 100) : 0}
                        tone="success"
                        size="small"
                      />
                    </BlockStack>

                    <BlockStack gap="100">
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm">Moderate (10%–25%)</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">{baseStats.moderateCount} SKUs</Text>
                      </InlineStack>
                      <ProgressBar
                        progress={baseStats.totalSkus > 0 ? Math.round((baseStats.moderateCount / totalSkus) * 100) : 0}
                        tone="primary"
                        size="small"
                      />
                    </BlockStack>

                    <BlockStack gap="100">
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm">At Risk (0%–10%)</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">{baseStats.atRiskCount} SKUs</Text>
                      </InlineStack>
                      <ProgressBar
                        progress={baseStats.totalSkus > 0 ? Math.round((baseStats.atRiskCount / totalSkus) * 100) : 0}
                        tone="highlight"
                        size="small"
                      />
                    </BlockStack>

                    <BlockStack gap="100">
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm">Losing Money (&lt;0%)</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">{baseStats.lossCount} SKUs</Text>
                      </InlineStack>
                      <ProgressBar
                        progress={baseStats.totalSkus > 0 ? Math.round((baseStats.lossCount / totalSkus) * 100) : 0}
                        tone="critical"
                        size="small"
                      />
                    </BlockStack>
                  </BlockStack>

                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <BlockStack gap="050">
                        <Text as="p" variant="bodySm" tone="subdued">
                          Estimated Unit Profit Recovery
                        </Text>
                        <Text as="p" variant="headingMd" tone="success">
                          +{fmtMoney(metrics.recovery)}
                        </Text>
                      </BlockStack>
                    </InlineStack>
                  </Box>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Tabbed Main Workspace: App Activity | Catalog Margins | Alerts */}
            <PlanLockOverlay
              isLocked={planLimits.lockDashboardLiveActivity}
              title="Live App Activity Locked"
              description="Live app activity, catalog margins, and alerts require Essential or Professional plan. Upgrade to unlock."
            >
              <Card padding="0">
                <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab}>
                  <Box padding="400">
                    {selectedTab === 0 && (
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <BlockStack gap="050">
                            <Text as="h2" variant="headingMd">
                              Live App Activity
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              {backendConnected
                                ? "Real-time audit log of cost updates, pricing rules, competitor checks, and syncs."
                                : "Start/restart the Express backend server (port 5000) to stream live persisted App Activity."}
                            </Text>
                          </BlockStack>
                          <Box minWidth="200px">
                            <Select
                              label="Filter activity"
                              labelHidden
                              options={MODULE_FILTER_OPTIONS}
                              value={activityFilter}
                              onChange={setActivityFilter}
                            />
                          </Box>
                        </InlineStack>

                        <Divider />

                        {filteredActivities.length === 0 ? (
                          <EmptyState
                            heading="No app activity recorded yet"
                            image=""
                            action={{
                              content: "Open Profit Calculator",
                              onAction: () => navigate("/app"),
                            }}
                          >
                            <p>
                              Actions across MarginPilot AI (saving product COGS, updating hidden cost rules,
                              tracking competitors, or clicking Sync Store) appear here automatically.
                            </p>
                          </EmptyState>
                        ) : (
                          <BlockStack gap="300">
                            {paginatedActivities.map((act, idx) => (
                              <Box key={act._id || idx}>
                                <InlineStack align="space-between" blockAlign="center" wrap={false} gap="300">
                                  <BlockStack gap="050">
                                    <InlineStack gap="200" blockAlign="center" wrap>
                                      <Badge tone={severityTone(act.severity)}>
                                        {act.moduleLabel || act.module}
                                      </Badge>
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {act.title}
                                      </Text>
                                    </InlineStack>
                                    {act.description ? (
                                      <Text as="p" variant="bodySm" tone="subdued">
                                        {act.description}
                                      </Text>
                                    ) : null}
                                  </BlockStack>
                                  <InlineStack gap="200" blockAlign="center" wrap={false}>
                                    <Text as="span" variant="bodySm" tone="subdued">
                                      {formatRelativeTime(act.createdAt)}
                                    </Text>
                                    {act.route ? (
                                      <Button size="slim" variant="plain" onClick={() => navigate(act.route)}>
                                        Open
                                      </Button>
                                    ) : null}
                                  </InlineStack>
                                </InlineStack>
                                {idx < paginatedActivities.length - 1 && (
                                  <Box paddingBlockStart="300">
                                    <Divider />
                                  </Box>
                                )}
                              </Box>
                            ))}
                            <ListPagination
                              page={activitiesPage}
                              totalPages={activitiesTotalPages}
                              totalItems={activitiesTotalItems}
                              onPageChange={setActivitiesPage}
                            />
                          </BlockStack>
                        )}
                      </BlockStack>
                    )}

                    {selectedTab === 1 && (
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                          <Text as="h2" variant="headingMd">
                            Saved Product Margin Breakdown ({baseStats.totalSkus} Profiled)
                          </Text>
                          {!mdDown ? (
                            <ButtonGroup variant="segmented">
                              <Button pressed={productFilter === "all"} onClick={() => setProductFilter("all")}>
                                All
                              </Button>
                              <Button pressed={productFilter === "risk"} onClick={() => setProductFilter("risk")}>
                                At Risk / Loss
                              </Button>
                              <Button pressed={productFilter === "winners"} onClick={() => setProductFilter("winners")}>
                                Winners
                              </Button>
                            </ButtonGroup>
                          ) : (
                            <Box width="100%">
                              <InlineStack gap="200" wrap>
                                {[
                                  { key: "all", label: "All" },
                                  { key: "risk", label: "At Risk / Loss" },
                                  { key: "winners", label: "Winners" },
                                ].map((opt) => (
                                  <Button
                                    key={opt.key}
                                    size="slim"
                                    variant={productFilter === opt.key ? "primary" : "secondary"}
                                    pressed={productFilter === opt.key}
                                    onClick={() => setProductFilter(opt.key)}
                                  >
                                    {opt.label}
                                  </Button>
                                ))}
                              </InlineStack>
                            </Box>
                          )}
                        </InlineStack>

                        {filteredProducts.length === 0 ? (
                          productRows.length > 0 ? (
                            <Box padding="600">
                              <BlockStack gap="300" inlineAlign="center">
                                <Text as="h3" variant="headingMd" alignment="center">
                                  {productFilter === "risk"
                                    ? "No At Risk / Loss products"
                                    : productFilter === "winners"
                                      ? "No Winner products yet"
                                      : "No matching products"}
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" alignment="center">
                                  None of your profiled products currently fall into this margin filter.
                                </Text>
                                <Button onClick={() => setProductFilter("all")}>
                                  Show All Products
                                </Button>
                              </BlockStack>
                            </Box>
                          ) : (
                            <Box padding="600">
                              <BlockStack gap="300" inlineAlign="center">
                                <Text as="h3" variant="headingMd" alignment="center">
                                  No saved product cost profiles yet
                                </Text>
                                <Text as="p" variant="bodySm" tone="subdued" alignment="center">
                                  Save product COGS, shipping, and ad spend in AI Profit Calculator to see real
                                  unit margins here instead of default estimates.
                                </Text>
                                <Button variant="primary" onClick={() => navigate("/app")}>
                                  Open Profit Calculator
                                </Button>
                              </BlockStack>
                            </Box>
                          )
                        ) : (
                          <>
                            {!mdDown ? (
                              <IndexTable
                                resourceName={{ singular: "product", plural: "products" }}
                                itemCount={paginatedProducts.length}
                                selectable={false}
                                headings={[
                                  { title: "Product" },
                                  { title: "Sale Price" },
                                  { title: "Competitors" },
                                  { title: "Net Revenue" },
                                  { title: "Net Profit" },
                                  { title: "Margin" },
                                  { title: "Health" },
                                ]}
                              >
                                {paginatedProducts.map((item, index) => (
                                  <IndexTable.Row id={item.productId || String(index)} key={item.productId || index} position={index}>
                                    <IndexTable.Cell>
                                      <InlineStack gap="300" blockAlign="center" wrap={false}>
                                        <Thumbnail source={item.imageUrl || ImageIcon} alt={item.title} size="small" />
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
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            {item.sku} · Saved Profile
                                          </Text>
                                        </BlockStack>
                                      </InlineStack>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.salePrice)}</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      {Array.isArray(item.competitors) && item.competitors.length > 0 ? (
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodySm" fontWeight="semibold">
                                            {item.competitors.length} store{item.competitors.length === 1 ? "" : "s"} (avg {fmtMoney(item.competitorAvgPrice)})
                                          </Text>
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            {item.competitorMinPrice === item.competitorMaxPrice
                                              ? fmtMoney(item.competitorMinPrice)
                                              : `${fmtMoney(item.competitorMinPrice)}–${fmtMoney(item.competitorMaxPrice)}`}
                                          </Text>
                                        </BlockStack>
                                      ) : (
                                        "—"
                                      )}
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.scaledSales)}</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <Text
                                        as="span"
                                        variant="bodyMd"
                                        fontWeight="semibold"
                                        tone={item.scaledProfit >= 0 ? "success" : "critical"}
                                      >
                                        {fmtMoney(item.scaledProfit)}
                                      </Text>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{item.marginPercent}%</IndexTable.Cell>
                                    <IndexTable.Cell>{tierBadge(item.tier)}</IndexTable.Cell>
                                  </IndexTable.Row>
                                ))}
                              </IndexTable>
                            ) : (
                              <BlockStack gap="300">
                                {paginatedProducts.map((item, index) => (
                                  <Box
                                    key={item.productId || `mobile-${index}`}
                                    padding="300"
                                    borderWidth="025"
                                    borderColor="border"
                                    borderRadius="200"
                                    background="bg-surface"
                                  >
                                    <BlockStack gap="300">
                                      <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                        <InlineStack gap="200" blockAlign="center" wrap>
                                          <Thumbnail source={item.imageUrl || ImageIcon} alt={item.title} size="small" />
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
                                            <Text as="span" variant="bodySm" tone="subdued">
                                              {item.sku} · Saved Profile
                                            </Text>
                                          </BlockStack>
                                        </InlineStack>
                                        {tierBadge(item.tier)}
                                      </InlineStack>
                                      <Divider />
                                      <InlineGrid columns={2} gap="300">
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            Sale Price
                                          </Text>
                                          <Text as="span" variant="bodyMd">
                                            {fmtMoney(item.salePrice)}
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            Net Revenue
                                          </Text>
                                          <Text as="span" variant="bodyMd">
                                            {fmtMoney(item.scaledSales)}
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodySm" tone="subdued">Net Profit</Text>
                                          <Text
                                            as="span"
                                            variant="bodyMd"
                                            fontWeight="semibold"
                                            tone={item.scaledProfit >= 0 ? "success" : "critical"}
                                          >
                                            {fmtMoney(item.scaledProfit)}
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            Margin
                                          </Text>
                                          <Text as="span" variant="bodyMd">
                                            {item.marginPercent}%
                                          </Text>
                                        </BlockStack>
                                      </InlineGrid>
                                    </BlockStack>
                                  </Box>
                                ))}
                              </BlockStack>
                            )}
                            <ListPagination
                              page={productsPage}
                              totalPages={productsTotalPages}
                              totalItems={productsTotalItems}
                              onPageChange={setProductsPage}
                            />
                          </>
                        )}
                      </BlockStack>
                    )}

                    {selectedTab === 2 && (
                      <BlockStack gap="300">
                        <Text as="h2" variant="headingMd">
                          Priority Margin Alerts & Recommendations
                        </Text>
                        <Divider />
                        {paginatedAlerts.map((al) => (
                          <Box key={al.id} padding="300" background="bg-surface-secondary" borderRadius="200">
                            <InlineStack align="space-between" blockAlign="center" wrap>
                              <BlockStack gap="100">
                                <InlineStack gap="200" blockAlign="center">
                                  <Badge tone={severityTone(al.severity)}>{al.severity.toUpperCase()}</Badge>
                                  <Text as="span" variant="bodyMd" fontWeight="semibold">
                                    {al.title}
                                  </Text>
                                </InlineStack>
                                <Text as="p" variant="bodySm" tone="subdued">
                                  {al.description}
                                </Text>
                              </BlockStack>
                              <Button size="slim" icon={ArrowRightIcon} onClick={() => navigate(al.route)}>
                                {al.actionLabel}
                              </Button>
                            </InlineStack>
                          </Box>
                        ))}
                        <ListPagination
                          page={alertsPage}
                          totalPages={alertsTotalPages}
                          totalItems={alertsTotalItems}
                          onPageChange={setAlertsPage}
                        />
                      </BlockStack>
                    )}
                  </Box>
                </Tabs>
              </Card>
            </PlanLockOverlay>

            {/* All-Competitors Market Snapshot */}
            {productRows.some((p) => Array.isArray(p.competitors) && p.competitors.length > 0) && (
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="050">
                      <Text as="h2" variant="headingMd">
                        All-Competitors Market Snapshot
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Your store vs. all tracked competitor stores saved across AI Profit Calculator &amp; Hidden Cost Detector.
                      </Text>
                    </BlockStack>
                    <Button
                      size="slim"
                      onClick={() => navigate("/app/competitor-price-intelligence")}
                    >
                      Open Competitor Intelligence
                    </Button>
                  </InlineStack>
                  <Divider />
                  <BlockStack gap="250">
                    {productRows
                      .filter((p) => Array.isArray(p.competitors) && p.competitors.length > 0)
                      .slice(0, 5)
                      .map((p) => (
                        <Box
                          key={`dash-comp-${p.productId}`}
                          padding="300"
                          background="bg-surface-secondary"
                          borderRadius="200"
                        >
                          <BlockStack gap="150">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <InlineStack gap="150" blockAlign="center" wrap>
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  {p.title}
                                </Text>
                                <Badge tone="info">Your Price: {fmtMoney(p.salePrice)} ({p.marginPercent}%)</Badge>
                              </InlineStack>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                {p.competitors.length} competitor{p.competitors.length === 1 ? "" : "s"} · Avg {fmtMoney(p.competitorAvgPrice)} ({p.competitorAvgMargin}% avg margin)
                              </Text>
                            </InlineStack>
                            <InlineStack gap="150" wrap>
                              {p.competitors.map((comp, cIdx) => (
                                <Box
                                  key={comp.competitorId || `dc-${cIdx}`}
                                  padding="150"
                                  background="bg-surface"
                                  borderRadius="150"
                                  borderWidth="025"
                                  borderColor="border-subdued"
                                >
                                  <Text as="span" variant="bodyXs">
                                    <strong>{comp.storeName}:</strong> {fmtMoney(comp.salePrice)} · Profit {fmtMoney(comp.netProfit)} ({comp.netMarginPercent}%)
                                  </Text>
                                </Box>
                              ))}
                            </InlineStack>
                          </BlockStack>
                        </Box>
                      ))}
                  </BlockStack>
                </BlockStack>
              </Card>
            )}

            {/* Compact App Modules Grid */}
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  MarginPilot AI Modules
                </Text>
                <Divider />
                <InlineGrid columns={{ xs: 1, sm: 2, md: 3, lg: 4 }} gap="300">
                  {APP_MODULES.map((mod) => (
                    <Box
                      key={mod.route}
                      padding="300"
                      background="bg-surface-secondary"
                      borderRadius="200"
                    >
                      <BlockStack gap="200">
                        <InlineStack align="space-between" blockAlign="center">
                          <Text as="p" variant="bodyMd" fontWeight="semibold">
                            {mod.title}
                          </Text>
                          <Badge tone="info">{mod.tag}</Badge>
                        </InlineStack>
                        <Text as="p" variant="bodySm" tone="subdued">
                          {mod.desc}
                        </Text>
                        <Box>
                          <Button size="slim" variant="plain" onClick={() => navigate(mod.route)}>
                            Open module →
                          </Button>
                        </Box>
                      </BlockStack>
                    </Box>
                  ))}
                </InlineGrid>
              </BlockStack>
            </Card>
          </BlockStack>
        )}
      </Box>
    </Page>
  );
}
