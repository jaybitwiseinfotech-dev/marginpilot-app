import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate, useFetcher } from "react-router";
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
  Tabs,
  IndexTable,
  Divider,
  Box,
  Modal,
  Thumbnail,
  Icon,
  Banner,
  ProgressBar,
  Tooltip,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  ExportIcon,
  ArrowRightIcon,
  StarIcon,
  CheckCircleIcon,
  AlertCircleIcon,
  AlertTriangleIcon,
  RefreshIcon,
  EditIcon,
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
import {
  getShopifyProductImageUrl,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyProductMatch";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop;
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Query store catalog from Shopify Admin GraphQL (paginated)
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

  // 2. Fetch stored product cost profiles from backend MongoDB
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

  // 3. Fetch pre-calculated ranking data from backend
  let backendRanking = null;
  try {
    const rRes = await backendFetch(`${BACKEND_URL}/api/profitability-ranking?shop=${encodeURIComponent(shop)}`);
    if (rRes.ok) {
      const rData = await rRes.json();
      backendRanking = rData.data || null;
    }
  } catch (error) {
    console.warn("[Backend] Profitability Ranking API error:", error.message);
  }

  // 4. Fetch Hidden Cost Detector overrides so loaded cost & margin match across all pages
  let hiddenCostSummary = null;
  try {
    const hcRes = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (error) {
    console.warn("[Backend] Hidden Cost summary API error:", error.message);
  }

  // 5. Preload real-time storefront order profit summaries for instant Day/Week/Month/Year switching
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
  } catch (error) {
    console.warn("[Ranking] Real-time order profit fetch warning:", error.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    backendRanking,
    hiddenCostSummary,
    realTimeProfitByPeriod,
    activePlanKey,
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "update_competitor_units") {
    try {
      const productId = String(formData.get("productId") || "");
      const variantId = String(formData.get("variantId") || "");
      const competitorId = String(formData.get("competitorId") || "");
      const period = String(formData.get("period") || "30d");
      const units = Math.max(0, parseInt(formData.get("units"), 10) || 0);

      const listRes = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
      const listJson = listRes.ok ? await listRes.json() : { data: [] };
      const profiles = Array.isArray(listJson.data) ? listJson.data : [];
      const existing =
        profiles.find((p) => p.productId === productId && (p.variantId || "") === variantId) ||
        profiles.find((p) => p.productId === productId);

      if (!existing) {
        return { success: false, ok: false, intent, error: "Product profile not found" };
      }

      const comps = Array.isArray(existing.competitors) ? existing.competitors : [];
      const existingComp =
        (competitorId ? comps.find((c) => c.competitorId === competitorId) : null) ||
        existing.competitor ||
        {};

      const baseMonthly = Math.max(0, Number(existingComp.monthlyUnits ?? existing.monthlyUnits ?? 100) || 0);
      const updatedUnitsFields = {
        dailyUnits: Number(existingComp.dailyUnits ?? Math.round(baseMonthly / 30)),
        weeklyUnits: Number(existingComp.weeklyUnits ?? Math.round(baseMonthly / 4.33)),
        monthlyUnits: baseMonthly,
        yearlyUnits: Number(existingComp.yearlyUnits ?? baseMonthly * 12),
      };

      if (period === "today" || period === "yesterday") {
        updatedUnitsFields.dailyUnits = units;
      } else if (period === "7d") {
        updatedUnitsFields.weeklyUnits = units;
      } else if (period === "year" || period === "all") {
        updatedUnitsFields.yearlyUnits = units;
      } else {
        updatedUnitsFields.monthlyUnits = units;
      }

      const payload = {
        shop,
        productId: existing.productId,
        variantId: existing.variantId || "",
        variantTitle: existing.variantTitle || "",
        title: existing.title,
        sku: existing.sku || "",
        imageUrl: existing.imageUrl || "",
        salePrice: existing.salePrice || 0,
        cogs: existing.cogs || 0,
        shippingCost: existing.shippingCost || 0,
        paymentGatewayRate: existing.paymentGatewayRate ?? 0.029,
        paymentGatewayFixed: existing.paymentGatewayFixed ?? 0.3,
        adSpendPerUnit: existing.adSpendPerUnit || 0,
        discountPerUnit: existing.discountPerUnit || 0,
        returnRate: existing.returnRate ?? 0.06,
        returnCostPerUnit: existing.returnCostPerUnit ?? 15.0,
        notes: existing.notes || "",
        saveTarget: "competitor",
        competitor: {
          ...existingComp,
          ...(competitorId ? { competitorId } : {}),
          ...updatedUnitsFields,
        },
      };

      const saveRes = await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await saveRes.json();
      return { success: saveRes.ok, ok: saveRes.ok, intent, data };
    } catch (err) {
      return { success: false, ok: false, intent, error: err?.message || "Failed to update competitor units" };
    }
  }

  if (intent === "sync_orders") {
    try {
      const syncResult = await syncShopifyOrdersToBackend(admin, shop, { maxPages: 5 });
      await handlePageSyncAction({
        shop,
        module: "profitability-ranking",
        moduleLabel: "Product Profitability Ranking",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time merchant product profitability rankings.",
        route: "/app/product-profitability-ranking",
      });
      return { success: true, ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { success: false, ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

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

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profitability-ranking",
      moduleLabel: "Product Profitability Ranking",
      title: "Synced catalog & profitability rankings",
      description: "Refreshed net margin rankings, revenue tiers, and profit champions.",
      route: "/app/product-profitability-ranking",
    });
  }

  return { ok: true };
};

export default function ProductProfitabilityRanking() {
  const {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary = null,
    realTimeProfitByPeriod = {},
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const orderFetcher = useFetcher();
  const customOrderFetcher = useFetcher();
  const compEditFetcher = useFetcher();
  const isSyncingOrders = orderFetcher.state !== "idle";
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [rankingTab, setRankingTab] = useState(0);
  const [merchantRankPeriod, setMerchantRankPeriod] = useState(planLimits.defaultPeriod);
  const [compRankPeriod, setCompRankPeriod] = useState("30d");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [editingCompKey, setEditingCompKey] = useState(null);
  const [editingCompUnits, setEditingCompUnits] = useState("");

  const fmtMoney = (v) => {
    const num = Number(v) || 0;
    const sign = num < 0 ? "-" : "";
    return `${sign}$${Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const activeMerchantRt = useMemo(() => {
    if (merchantRankPeriod === "custom") {
      if (customOrderFetcher.data?.intent === "fetch_custom_orders" && customOrderFetcher.data?.data) {
        return customOrderFetcher.data.data;
      }
      return realTimeProfitByPeriod?.["30d"] || null;
    }
    return realTimeProfitByPeriod?.[merchantRankPeriod] || null;
  }, [merchantRankPeriod, realTimeProfitByPeriod, customOrderFetcher.data]);

  const productImageMap = useMemo(() => {
    const map = new Map();
    const stripGid = (v) => {
      const s = String(v || "").trim();
      const m = s.match(/\/(\d+)$/);
      return m ? m[1] : s;
    };
    for (const sp of shopifyProducts || []) {
      const pid = stripGid(sp.id);
      const featUrl = getShopifyProductImageUrl(sp);
      if (pid && featUrl) map.set(`${pid}::`, featUrl);
      for (const v of sp.variants?.nodes || []) {
        const vid = stripGid(v.id);
        const vUrl = v.image?.url || featUrl;
        if (pid && vid && vUrl) map.set(`${pid}::${vid}`, vUrl);
      }
    }
    for (const mp of mongoProfiles || []) {
      const pid = stripGid(mp.productId);
      const vid = stripGid(mp.variantId);
      if (mp.imageUrl) {
        if (pid && vid && !map.has(`${pid}::${vid}`)) map.set(`${pid}::${vid}`, mp.imageUrl);
        if (pid && !map.has(`${pid}::`)) map.set(`${pid}::`, mp.imageUrl);
      }
    }
    return map;
  }, [shopifyProducts, mongoProfiles]);

  // Merchant Own Store Products Ranking (Most Profitable -> Least Profitable)
  const merchantRealTimeRanked = useMemo(() => {
    const list = Array.isArray(activeMerchantRt?.productBreakdown)
      ? [...activeMerchantRt.productBreakdown]
      : [];
    const stripGid = (v) => {
      const s = String(v || "").trim();
      const m = s.match(/\/(\d+)$/);
      return m ? m[1] : s;
    };

    const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
    const ecoByKey = new Map();
    for (const sp of mongoProfiles || []) {
      if (["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(sp.sku)) continue;
      const { variant: matchedVariant } = findShopifyMatch(shopifyLookup, {
        productId: sp.productId,
        variantId: sp.variantId,
        sku: sp.sku,
        title: sp.title,
      });
      const resolvedVid = sp.variantId || matchedVariant?.id || "";
      const savedSalePrice = Number(sp.salePrice);
      const liveVariantPrice = parseFloat(matchedVariant?.price);
      const eco = calculateMerchantEconomics(
        { ...sp, variantId: resolvedVid },
        {
          hiddenCostSummary,
          liveSalePrice:
            Number.isFinite(savedSalePrice) && savedSalePrice > 0
              ? savedSalePrice
              : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
                ? liveVariantPrice
                : null,
        }
      );
      const pid = stripGid(sp.productId);
      const vid = stripGid(resolvedVid);
      if (pid && vid) ecoByKey.set(`${pid}::${vid}`, eco);
      if (pid && !ecoByKey.has(`${pid}::`)) ecoByKey.set(`${pid}::`, eco);
      if (sp.sku) ecoByKey.set(`sku::${String(sp.sku).trim().toLowerCase()}`, eco);
    }

    return list
      .map((item) => {
        const pid = stripGid(item.productId);
        const vid = stripGid(item.variantId);
        const imageUrl =
          (pid && vid ? productImageMap.get(`${pid}::${vid}`) : "") ||
          (pid ? productImageMap.get(`${pid}::`) : "") ||
          "";
        const matchedShopify = (shopifyProducts || []).find((sp) => stripGid(sp.id) === pid);
        const matchedVariant =
          matchedShopify?.variants?.nodes?.find((v) => stripGid(v.id) === vid) ||
          matchedShopify?.variants?.nodes?.find((v) => item.sku && v.sku === item.sku) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVar = item.variantTitle || matchedVariant?.title || "";
        const variantTitle = rawVar && rawVar !== "Default Title" ? rawVar : "";

        const matchedEco =
          (pid && vid ? ecoByKey.get(`${pid}::${vid}`) : null) ||
          (pid ? ecoByKey.get(`${pid}::`) : null) ||
          (item.sku ? ecoByKey.get(`sku::${String(item.sku).trim().toLowerCase()}`) : null) ||
          null;

        const units = Math.max(0, Number(item.unitsSold || 0));
        const netSalesVal = Number(item.netSales || 0);
        const totalCostVal =
          matchedEco && units > 0
            ? Number((matchedEco.totalCost * units).toFixed(2))
            : Number(item.totalCost || 0);
        const netProfitVal =
          matchedEco && units > 0
            ? Number((netSalesVal - totalCostVal).toFixed(2))
            : Number(item.netProfit || 0);
        const marginPercentVal =
          netSalesVal > 0 ? Number(((netProfitVal / netSalesVal) * 100).toFixed(1)) : 0;

        return {
          ...item,
          totalCost: totalCostVal,
          netProfit: netProfitVal,
          marginPercent: marginPercentVal,
          variantTitle,
          imageUrl,
        };
      })
      .sort((a, b) => Number(b.netProfit || 0) - Number(a.netProfit || 0))
      .map((item, idx) => ({ ...item, rank: idx + 1 }));
  }, [activeMerchantRt, productImageMap, shopifyProducts, mongoProfiles, hiddenCostSummary]);

  // Competitor Store Products Ranking (Most Profitable -> Least Profitable)
  const competitorRanked = useMemo(() => {
    const saved = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );
    const items = [];
    for (const p of saved) {
      const comps =
        Array.isArray(p.competitors) && p.competitors.length > 0
          ? p.competitors
          : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
            ? [p.competitor]
            : [];
      for (let i = 0; i < comps.length; i += 1) {
        const comp = comps[i];
        const price = Math.max(0, Number(comp.salePrice || 0));
        if (price <= 0 && !comp.storeName) continue;

        const baseMonthly = Math.max(0, Number(comp.monthlyUnits ?? p.monthlyUnits ?? 100) || 0);
        const units =
          compRankPeriod === "today" || compRankPeriod === "yesterday"
            ? Math.max(0, Number(comp.dailyUnits ?? Math.round(baseMonthly / 30)) || 0)
            : compRankPeriod === "7d"
              ? Math.max(0, Number(comp.weeklyUnits ?? Math.round(baseMonthly / 4.33)) || 0)
              : compRankPeriod === "year" || compRankPeriod === "all"
                ? Math.max(0, Number(comp.yearlyUnits ?? baseMonthly * 12) || 0)
                : baseMonthly;

        const compEco = calculateCompetitorEconomics(comp, p, {
          hiddenCostSummary,
          compIdx: i,
        });
        const unitCost = compEco.totalCost;
        const unitProfit = compEco.netProfit;
        const revenue = Number((price * units).toFixed(2));
        const totalCost = Number((unitCost * units).toFixed(2));
        const totalProfit = Number((unitProfit * units).toFixed(2));
        const marginPercent = compEco.netMarginPercent;

        const stripGid = (v) => {
          const s = String(v || "").trim();
          const m = s.match(/\/(\d+)$/);
          return m ? m[1] : s;
        };
        const pid = stripGid(p.productId);
        const vid = stripGid(p.variantId);
        const imageUrl =
          comp.imageUrl ||
          p.imageUrl ||
          (pid && vid ? productImageMap.get(`${pid}::${vid}`) : "") ||
          (pid ? productImageMap.get(`${pid}::`) : "") ||
          "";

        const matchedShopify = (shopifyProducts || []).find((sp) => stripGid(sp.id) === pid);
        const matchedVariant =
          matchedShopify?.variants?.nodes?.find((v) => stripGid(v.id) === vid) ||
          matchedShopify?.variants?.nodes?.find((v) => p.sku && v.sku === p.sku) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVariantTitle = comp.variantTitle || p.variantTitle || matchedVariant?.title || "";
        const variantTitle = rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";

        items.push({
          key: `${p.productId}-${comp.competitorId || i}`,
          productId: p.productId,
          variantId: p.variantId || "",
          variantTitle,
          competitorId: comp.competitorId || "",
          productTitle: comp.title || p.title || "Untitled Product",
          storeName: comp.storeName || "Competitor Store",
          sku: p.sku || "",
          imageUrl,
          units,
          price,
          revenue,
          totalCost,
          totalProfit,
          unitProfit,
          marginPercent,
        });
      }
    }
    return items
      .sort((a, b) => b.totalProfit - a.totalProfit)
      .map((item, idx) => ({ ...item, rank: idx + 1 }));
  }, [mongoProfiles, compRankPeriod, productImageMap, shopifyProducts, hiddenCostSummary]);

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Search & filter state
  const [searchValue, setSearchValue] = useState("");
  const [selectedCollection, setSelectedCollection] = useState("ALL");
  const [selectedTier, setSelectedTier] = useState("ALL");
  const [sortBy, setSortBy] = useState("profit_desc");
  const [starThresholdInput, setStarThresholdInput] = useState("30");
  const [healthyThresholdInput, setHealthyThresholdInput] = useState("15");
  const [bleederThresholdInput, setBleederThresholdInput] = useState("0");
  const [appliedTierThresholds, setAppliedTierThresholds] = useState({
    star: 30,
    healthy: 15,
    bleeder: 0,
  });

  const starMinThreshold = appliedTierThresholds.star;
  const healthyMinThreshold = appliedTierThresholds.healthy;
  const bleederMaxThreshold = appliedTierThresholds.bleeder;

  const tierStorageKey = `marginpilot_ranking_tier_thresholds_${shop || "default"}`;

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem(tierStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        const star = typeof parsed?.star === "number" ? parsed.star : 30;
        const healthy = typeof parsed?.healthy === "number" ? parsed.healthy : 15;
        const bleeder = typeof parsed?.bleeder === "number" ? parsed.bleeder : 0;
        setStarThresholdInput(String(star));
        setHealthyThresholdInput(String(healthy));
        setBleederThresholdInput(String(bleeder));
        setAppliedTierThresholds({ star, healthy, bleeder });
      }
    } catch (err) {
      console.warn("Could not restore saved tier thresholds:", err);
    }
  }, [tierStorageKey]);

  const handleApplyTierThresholds = () => {
    const star = isNaN(parseFloat(starThresholdInput)) ? 30 : parseFloat(starThresholdInput);
    const healthy = isNaN(parseFloat(healthyThresholdInput))
      ? 15
      : Math.min(star, parseFloat(healthyThresholdInput));
    const bleeder = isNaN(parseFloat(bleederThresholdInput))
      ? 0
      : Math.min(healthy, parseFloat(bleederThresholdInput));
    const next = { star, healthy, bleeder };
    setAppliedTierThresholds(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(tierStorageKey, JSON.stringify(next));
      } catch (err) {
        console.warn("Could not save tier thresholds:", err);
      }
    }
  };

  // Cost breakdown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Merge and calculate full ranked list
  const rankedItems = useMemo(() => {
    // 1. Determine raw product base
    let rawList = [];

    // Filter out sample dummy SKUs from mongoProfiles
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (savedProfiles.length > 0) {
      const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
      rawList = savedProfiles.map((sp) => {
        const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
          findShopifyMatch(shopifyLookup, {
            productId: sp.productId,
            variantId: sp.variantId,
            sku: sp.sku,
            title: sp.title,
          });
        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
        const imageUrl = sp.imageUrl || shopifyImg || "";

        const savedSalePrice = Number(sp.salePrice);
        const liveVariantPrice = parseFloat(matchedVariant?.price);
        const eco = calculateMerchantEconomics(
          { ...sp, variantId: sp.variantId || matchedVariant?.id || "" },
          {
            hiddenCostSummary,
            liveSalePrice:
              Number.isFinite(savedSalePrice) && savedSalePrice > 0
                ? savedSalePrice
                : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
                  ? liveVariantPrice
                  : null,
          }
        );

        return {
          productId: sp.productId,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title,
          sku: sp.sku || matchedVariant?.sku || "N/A",
          imageUrl,
          collectionIds,
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          packagingCost: eco.packagingCost,
          handlingLabor: eco.handlingLabor,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          adSpendPerUnit: eco.adSpendPerUnit,
          discountPerUnit: eco.discountPerUnit,
          returnLoss: eco.returnLoss,
          totalCost: eco.totalCost,
          netProfit: eco.netProfit,
          netMarginPercent: eco.netMarginPercent,
          monthlyVolume: Number(sp.monthlyUnits ?? 35) || 35,
        };
      });
    }

    // 2. Classify Tiers and Recommendations
    let classified = rawList.map((item) => {
      let tier = "HEALTHY";
      let tierLabel = "Healthy Margin";
      let badgeTone = "info";
      let recommendedAction = "Maintain stable price. Monitor shipping & supplier costs.";
      let strategicFocus = "Stable Cash Generator";
      let marketingSignal = "Maintain Spend";
      let marketingTone = "info";

      if (item.netMarginPercent < bleederMaxThreshold || (bleederMaxThreshold === 0 && item.netProfit <= 0)) {
        tier = "BLEEDER";
        tierLabel = "Profit Bleeder";
        badgeTone = "critical";
        recommendedAction = "Urgent: Pause ads & raise price via Smart Pricing Advisor or cut discounts.";
        strategicFocus = "Active Margin Drag";
        marketingSignal = "Pause Ads / Fix Price";
        marketingTone = "critical";
      } else if (item.netMarginPercent >= starMinThreshold) {
        tier = "STAR";
        tierLabel = "Star Product";
        badgeTone = "success";
        recommendedAction = "Scale ad spend aggressively to maximize store-wide net profit.";
        strategicFocus = "High Margin Engine";
        marketingSignal = "Scale Marketing";
        marketingTone = "success";
      } else if (item.netMarginPercent < healthyMinThreshold) {
        tier = "LOW_MARGIN";
        tierLabel = "Low Margin";
        badgeTone = "warning";
        recommendedAction = "Quietly dragging margin. Audit hidden costs or adjust price before scaling ads.";
        strategicFocus = "Quietly Dragging Margin";
        marketingSignal = "Hold / Optimize";
        marketingTone = "warning";
      }

      const totalMonthlyProfit = Number((item.netProfit * (item.monthlyVolume || 30)).toFixed(2));

      return {
        ...item,
        tier,
        tierLabel,
        badgeTone,
        recommendedAction,
        strategicFocus,
        marketingSignal,
        marketingTone,
        totalMonthlyProfit,
      };
    });

    // 3. Search Filter
    if (searchValue.trim() !== "") {
      const term = searchValue.trim().toLowerCase();
      classified = classified.filter(
        (p) =>
          p.title.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term)
      );
    }

    // 4. Collection Filter
    if (selectedCollection !== "ALL") {
      classified = classified.filter(
        (p) => p.collectionIds && p.collectionIds.includes(selectedCollection)
      );
    }

    // 5. Tier Filter
    if (selectedTier !== "ALL") {
      classified = classified.filter((p) => p.tier === selectedTier);
    }

    // 6. Sorting
    classified.sort((a, b) => {
      switch (sortBy) {
        case "profit_asc":
          return a.netProfit - b.netProfit;
        case "margin_desc":
          return b.netMarginPercent - a.netMarginPercent;
        case "margin_asc":
          return a.netMarginPercent - b.netMarginPercent;
        case "monthly_profit_desc":
          return b.totalMonthlyProfit - a.totalMonthlyProfit;
        case "price_desc":
          return b.salePrice - a.salePrice;
        case "profit_desc":
        default:
          return b.netProfit - a.netProfit;
      }
    });

    // 7. Assign Sequential Ranks (#1, #2, #3...)
    return classified.map((item, index) => ({
      rank: index + 1,
      ...item,
    }));
  }, [mongoProfiles, shopifyProducts, hiddenCostSummary, searchValue, selectedCollection, selectedTier, sortBy, starMinThreshold, healthyMinThreshold, bleederMaxThreshold]);

  // Overall catalog summary KPIs
  const summary = useMemo(() => {
    if (!rankedItems.length) {
      return {
        totalProducts: 0,
        avgMargin: 0,
        avgProfit: 0,
        totalMonthlyProfit: 0,
        starCount: 0,
        healthyCount: 0,
        lowMarginCount: 0,
        bleederCount: 0,
        topProduct: null,
        worstProduct: null,
        topDrivers: [],
        marginDraggers: [],
      };
    }

    let profitSum = 0;
    let marginSum = 0;
    let monthlyProfitSum = 0;
    let starCount = 0;
    let healthyCount = 0;
    let lowMarginCount = 0;
    let bleederCount = 0;

    rankedItems.forEach((p) => {
      profitSum += p.netProfit;
      marginSum += p.netMarginPercent;
      monthlyProfitSum += p.totalMonthlyProfit;
      if (p.tier === "STAR") starCount++;
      else if (p.tier === "HEALTHY") healthyCount++;
      else if (p.tier === "LOW_MARGIN") lowMarginCount++;
      else if (p.tier === "BLEEDER") bleederCount++;
    });

    const avgMargin = Number((marginSum / rankedItems.length).toFixed(1));
    const avgProfit = Number((profitSum / rankedItems.length).toFixed(2));

    const sortedByProfit = [...rankedItems].sort((a, b) => b.netProfit - a.netProfit);
    const topProduct = sortedByProfit[0];
    const worstProduct = sortedByProfit[sortedByProfit.length - 1];
    const topDrivers = sortedByProfit.filter((p) => p.netProfit > 0).slice(0, 3);
    const marginDraggers = [...rankedItems]
      .filter((p) => p.tier === "BLEEDER" || p.tier === "LOW_MARGIN")
      .sort((a, b) => a.netMarginPercent - b.netMarginPercent)
      .slice(0, 3);

    return {
      totalProducts: rankedItems.length,
      avgMargin,
      avgProfit,
      totalMonthlyProfit: Number(monthlyProfitSum.toFixed(2)),
      starCount,
      healthyCount,
      lowMarginCount,
      bleederCount,
      topProduct,
      worstProduct,
      topDrivers,
      marginDraggers,
    };
  }, [rankedItems]);

  // Export ranked table as CSV
  const handleExportCSV = () => {
    const headers = [
      "Rank",
      "Product Title",
      "SKU",
      "Sale Price ($)",
      "COGS ($)",
      "Shipping Cost ($)",
      "Gateway Fee ($)",
      "Ad Spend ($)",
      "Discount ($)",
      "Return Loss ($)",
      "Total Deductions ($)",
      "Net Profit ($)",
      "Net Margin (%)",
      "Profit Tier",
      "Recommended Strategy",
    ];

    const rows = rankedItems.map((p) => [
      p.rank,
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.salePrice.toFixed(2),
      p.cogs.toFixed(2),
      p.shippingCost.toFixed(2),
      p.gatewayFee.toFixed(2),
      p.adSpendPerUnit.toFixed(2),
      p.discountPerUnit.toFixed(2),
      p.returnLoss.toFixed(2),
      p.totalCost.toFixed(2),
      p.netProfit.toFixed(2),
      `${p.netMarginPercent}%`,
      p.tierLabel,
      `"${p.recommendedAction.replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Product_Profitability_Ranking_${shop || "store"}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Rank badge styling helper
  const renderRankBadge = (rank) => {
    if (rank === 1) {
      return <Badge tone="warning">#{rank}</Badge>;
    }
    if (rank === 2) {
      return <Badge tone="info">#{rank}</Badge>;
    }
    if (rank === 3) {
      return <Badge tone="attention">#{rank}</Badge>;
    }
    return <Badge>#{rank}</Badge>;
  };

  // Collection options for dropdown
  const collectionOptions = useMemo(() => {
    const list = [{ label: "All Collections", value: "ALL" }];
    shopifyCollections.forEach((c) => {
      list.push({ label: c.title, value: c.id });
    });
    return list;
  }, [shopifyCollections]);

  // Tier filter options
  const tierOptions = [
    { label: "All Profit Tiers", value: "ALL" },
    { label: `Star Products (Margin >= ${starMinThreshold}%)`, value: "STAR" },
    { label: `Healthy Margin (${healthyMinThreshold}% - ${starMinThreshold}%)`, value: "HEALTHY" },
    { label: `Low Margin (${bleederMaxThreshold}% - ${healthyMinThreshold}%)`, value: "LOW_MARGIN" },
    { label: `Profit Bleeders / Drag (< ${bleederMaxThreshold}%)`, value: "BLEEDER" },
  ];

  // Sorting options
  const sortOptions = [
    { label: "Highest Net Profit ($) (Rank #1)", value: "profit_desc" },
    { label: "Lowest Net Profit ($) (Bleeders first)", value: "profit_asc" },
    { label: "Highest Net Margin (%)", value: "margin_desc" },
    { label: "Lowest Net Margin (%)", value: "margin_asc" },
    { label: "Highest Total Monthly Profit ($)", value: "monthly_profit_desc" },
    { label: "Highest Selling Price ($)", value: "price_desc" },
  ];

  const {
    page: rankedPage,
    setPage: setRankedPage,
    totalPages: rankedTotalPages,
    paginatedItems: paginatedRankedItems,
    totalItems: rankedTotalItems,
  } = usePagination(applyProductLimit(rankedItems, planLimits.productLimit));

  const visibleMerchantRealTimeRanked = useMemo(() => {
    return applyUnitCap(merchantRealTimeRanked, planLimits.maxUnitsSold, planLimits.productLimit);
  }, [merchantRealTimeRanked, planLimits.maxUnitsSold, planLimits.productLimit]);

  const visibleCompetitorRanked = useMemo(() => {
    return applyUnitCap(competitorRanked, planLimits.maxUnitsSold, planLimits.productLimit);
  }, [competitorRanked, planLimits.maxUnitsSold, planLimits.productLimit]);

  const merchantRealTimePagination = usePagination(visibleMerchantRealTimeRanked);
  const competitorRankedPagination = usePagination(visibleCompetitorRanked);
  const topDriversPagination = usePagination(summary.topDrivers);
  const marginDraggersPagination = usePagination(summary.marginDraggers);

  const rowMarkup = paginatedRankedItems.map((product, index) => {
    const isLoss = product.netProfit <= 0;
    const isStar = product.tier === "STAR";

    return (
      <IndexTable.Row id={product.productId} key={product.productId} position={index}>
        {/* 1. Rank */}
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            {renderRankBadge(product.rank)}
          </InlineStack>
        </IndexTable.Cell>

        {/* 2. Product Info */}
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center" wrap={false}>
            {product.imageUrl ? (
              <Thumbnail source={product.imageUrl} alt={product.title} size="small" />
            ) : (
              <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                <Icon source={ProductIcon} tone="subdued" />
              </Box>
            )}
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="semibold" as="span" truncate>
                  {product.title}
                </Text>
                {product.variantTitle && (
                  <Badge tone="attention" size="small">
                    {product.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <Text variant="caption" tone="subdued" as="span">
                  SKU: {product.sku}
                </Text>
                <Badge tone={product.badgeTone} size="small">
                  {product.tierLabel}
                </Badge>
              </InlineStack>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>

        {/* 3. Selling Price */}
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="medium" as="span">
            ${product.salePrice.toFixed(2)}
          </Text>
        </IndexTable.Cell>

        {/* 4. Total Cost Deductions */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" as="span">
              ${product.totalCost.toFixed(2)}
            </Text>
            <Text variant="caption" tone="subdued" as="span">
              COGS: ${product.cogs.toFixed(2)} | Ship: ${product.shippingCost.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 5. Net Profit ($) */}
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            as="span"
            tone={isLoss ? "critical" : isStar ? "success" : undefined}
          >
            {isLoss ? `-$${Math.abs(product.netProfit).toFixed(2)}` : `$${product.netProfit.toFixed(2)}`}
          </Text>
          <Text variant="caption" tone="subdued" as="span">
            / unit
          </Text>
        </IndexTable.Cell>

        {/* 6. Net Margin (%) */}
        <IndexTable.Cell>
          <BlockStack gap="100">
            <InlineStack gap="100" blockAlign="center">
              <Text
                variant="bodyMd"
                fontWeight="bold"
                as="span"
                tone={isLoss ? "critical" : isStar ? "success" : undefined}
              >
                {product.netMarginPercent.toFixed(1)}%
              </Text>
            </InlineStack>
            <Box width="90px">
              <ProgressBar
                progress={Math.max(0, Math.min(100, product.netMarginPercent))}
                size="small"
                tone={isLoss ? "critical" : isStar ? "success" : "highlight"}
              />
            </Box>
          </BlockStack>
        </IndexTable.Cell>

        {/* 7. Strategic AI Action */}
        <IndexTable.Cell>
          <Box maxWidth="240px" minWidth="170px">
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Badge tone={product.marketingTone} size="small">
                  {product.marketingSignal}
                </Badge>
              </InlineStack>
              <Tooltip content={product.recommendedAction}>
                <Text variant="bodyXs" tone="subdued" as="p" truncate>
                  {product.recommendedAction}
                </Text>
              </Tooltip>
            </BlockStack>
          </Box>
        </IndexTable.Cell>

        {/* 8. Quick Actions */}
        <IndexTable.Cell>
          <InlineStack gap="150" wrap={false}>
            <Tooltip content="View complete cost & deduction waterfall">
              <Button
                size="slim"
                onClick={() => setActiveModalProduct(product)}
              >
                Breakdown
              </Button>
            </Tooltip>
            <Tooltip content="Adjust price in Smart Pricing Advisor">
              <Button
                variant={isLoss ? "primary" : "secondary"}
                tone={isLoss ? "critical" : undefined}
                size="slim"
                onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}`)}
              >
                {isLoss ? "Fix Price" : "Reprice"}
              </Button>
            </Tooltip>
          </InlineStack>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Product Profitability Ranking
  const mobileCardMarkup = paginatedRankedItems.map((product) => {
    const isLoss = product.netProfit <= 0;
    const isStar = product.tier === "STAR";

    return (
      <Box
        key={`ppr-mobile-${product.productId}`}
        borderWidth="025"
        borderColor="border"
        borderRadius="300"
        padding="300"
        background="bg-surface"
      >
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              {renderRankBadge(product.rank)}
              {product.imageUrl ? (
                <Thumbnail source={product.imageUrl} alt={product.title} size="small" />
              ) : (
                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                  <Icon source={ProductIcon} tone="subdued" />
                </Box>
              )}
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {product.title}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  SKU: {product.sku}
                </Text>
              </BlockStack>
            </InlineStack>
            <Badge tone={product.badgeTone} size="small">
              {product.tierLabel}
            </Badge>
          </InlineStack>

          {product.variantTitle && (
            <InlineStack gap="100" wrap>
              <Badge tone="attention" size="small">
                {product.variantTitle}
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
                  Net Profit
                </Text>
                <InlineStack gap="100" blockAlign="baseline">
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    as="span"
                    tone={isLoss ? "critical" : isStar ? "success" : undefined}
                  >
                    {isLoss ? `-$${Math.abs(product.netProfit).toFixed(2)}` : `$${product.netProfit.toFixed(2)}`}
                  </Text>
                  <Text variant="bodyXs" tone="subdued" as="span">
                    / unit
                  </Text>
                </InlineStack>
              </BlockStack>
              <BlockStack gap="100">
                <InlineStack align="space-between" blockAlign="center">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Net Margin
                  </Text>
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    as="span"
                    tone={isLoss ? "critical" : isStar ? "success" : undefined}
                  >
                    {product.netMarginPercent.toFixed(1)}%
                  </Text>
                </InlineStack>
                <ProgressBar
                  progress={Math.max(0, Math.min(100, product.netMarginPercent))}
                  size="small"
                  tone={isLoss ? "critical" : isStar ? "success" : "highlight"}
                />
              </BlockStack>
            </InlineGrid>
          </Box>

          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Price
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                ${product.salePrice.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Loaded Costs
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                ${product.totalCost.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                COGS: ${product.cogs.toFixed(2)} | Ship: ${product.shippingCost.toFixed(2)}
              </Text>
            </BlockStack>
          </InlineGrid>

          <BlockStack gap="050">
            <InlineStack gap="150" blockAlign="center" wrap>
              <Badge tone={product.marketingTone} size="small">
                {product.marketingSignal}
              </Badge>
              <Text variant="bodySm" fontWeight="medium" as="span">
                {product.strategicFocus}
              </Text>
            </InlineStack>
            <Text variant="bodyXs" tone="subdued" as="p">
              {product.recommendedAction}
            </Text>
          </BlockStack>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <Button
              size="slim"
              onClick={() => setActiveModalProduct(product)}
            >
              Breakdown
            </Button>
            <Button
              variant={isLoss ? "primary" : "secondary"}
              tone={isLoss ? "critical" : undefined}
              size="slim"
              onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}`)}
            >
              {isLoss ? "Fix Price" : "Reprice"}
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profitability rankings synced & refreshed",
    refreshToast: "Profitability rankings refreshed",
  });

  return (
    <>
      <style>{`
        @media (max-width: 767px) {
          .mp-mobile-segmented-wrap {
            width: 100%;
            max-width: 100%;
          }
          .mp-mobile-segmented-wrap .Polaris-ButtonGroup--variantSegmented {
            flex-wrap: wrap !important;
            gap: 6px !important;
          }
          .mp-mobile-segmented-wrap .Polaris-ButtonGroup__Item {
            margin-left: 0 !important;
          }
          .mp-mobile-segmented-wrap .Polaris-Button {
            border-radius: 8px !important;
            border-left-width: 1px !important;
          }
        }
      `}</style>
      <Page
        title="Product Profitability Ranking"
        subtitle="Rank products from most profitable to least profitable. Spot margin draggers and scale marketing on real profit drivers."
        compactTitle
        primaryAction={{
          content: "Smart Pricing Advisor",
          icon: ArrowRightIcon,
          onAction: () => navigate("/app/smart-pricing-advisor"),
        }}
        secondaryActions={[
          syncAction,
          refreshAction,
          {
            content: "Export CSV Report",
            icon: ExportIcon,
            onAction: handleExportCSV,
          },
          {
            content: "AI Profit Calculator",
            onAction: () => navigate("/app"),
          },
        ]}
      >
        <Box paddingInline={{ xs: "400", sm: "0" }}>
          {!pageReady ? (
            <PageLoadingState
              title="Loading Product Profitability Ranking..."
              description="Ranking catalog net margins, revenue tiers, and profit champions."
            />
          ) : (
            <>
              <BlockStack gap="500">
                {/* Profit Leakage / Margin Drag Alert Banner */}
                {summary.bleederCount > 0 && (
                  <Banner
                    title={`${summary.bleederCount} Product(s) Losing Money (Margin Drag Detected)`}
                    tone="critical"
                  >
                    <Text as="p" variant="bodyMd">
                      These products return negative profit after shipping, payment fees, marketing spend, and returns are deducted.
                      Every unit sold erodes store margins. Review their prices immediately in the <strong>Smart Pricing Advisor</strong> or reduce discounts.
                    </Text>
                  </Banner>
                )}

                {/* 1. Executive Summary KPI Grid */}
                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                  {/* Card 1: Top Profit Driver */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="subheadingMd" tone="subdued" as="span">
                          #1 Profit Driver
                        </Text>
                        <Badge tone="success" size="small">
                          Rank #1
                        </Badge>
                      </InlineStack>
                      {summary.topProduct ? (
                        <BlockStack gap="100">
                          <Text variant="headingLg" fontWeight="bold" as="h3">
                            ${summary.topProduct.netProfit.toFixed(2)}
                            <Text as="span" variant="bodyMd" fontWeight="regular" tone="subdued">
                              {" "}/ unit ({summary.topProduct.netMarginPercent.toFixed(1)}%)
                            </Text>
                          </Text>
                          <Text variant="bodySm" tone="subdued" as="span" truncate>
                            {summary.topProduct.title}
                          </Text>
                        </BlockStack>
                      ) : (
                        <Text variant="bodyMd" tone="subdued">No products audited</Text>
                      )}
                    </BlockStack>
                  </Card>

                  {/* Card 2: Catalog Average Net Margin */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="subheadingMd" tone="subdued" as="span">
                          Catalog Avg Margin
                        </Text>
                        <Badge tone={summary.avgMargin >= 20 ? "success" : summary.avgMargin >= 10 ? "info" : "warning"} size="small">
                          {summary.avgMargin >= 20 ? "Healthy" : "Moderate"}
                        </Badge>
                      </InlineStack>
                      <BlockStack gap="100">
                        <Text variant="headingLg" fontWeight="bold" as="h3">
                          {summary.avgMargin.toFixed(1)}%
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="span">
                          Avg profit: ${summary.avgProfit.toFixed(2)} per unit
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Card>

                  {/* Card 3: Margin Draggers & Vulnerable Items */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="subheadingMd" tone="subdued" as="span">
                          Margin Draggers
                        </Text>
                        <Badge tone={summary.bleederCount > 0 ? "critical" : "success"} size="small">
                          {summary.bleederCount > 0 ? "Action Required" : "All Profitable"}
                        </Badge>
                      </InlineStack>
                      <BlockStack gap="100">
                        <Text
                          variant="headingLg"
                          fontWeight="bold"
                          as="h3"
                          tone={summary.bleederCount > 0 ? "critical" : undefined}
                        >
                          {summary.bleederCount + summary.lowMarginCount} Products
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="span">
                          {summary.bleederCount} losing money, {summary.lowMarginCount} low-margin
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Card>

                  {/* Card 4: Est. Realized Monthly Profit */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="subheadingMd" tone="subdued" as="span">
                          Est. Monthly Profit
                        </Text>
                        <Badge tone="info" size="small">
                          {summary.totalProducts} Audited
                        </Badge>
                      </InlineStack>
                      <BlockStack gap="100">
                        <Text variant="headingLg" fontWeight="bold" as="h3">
                          ${summary.totalMonthlyProfit.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="span">
                          Across estimated catalog volume
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Card>
                </InlineGrid>

                {/* 1b. MERCHANT OWN STORE vs COMPETITOR STORE PROFITABILITY RANKING (TABBED PARTITION) */}
                <Card padding="0">
                  <Tabs
                    tabs={[
                      {
                        id: "merchant-ranking",
                        content: (
                          <InlineStack gap="150" blockAlign="center">
                            <span>Merchant Own Store Ranking</span>
                            <Badge size="small" tone={merchantRealTimeRanked.length > 0 ? "success" : "info"}>
                              {String(merchantRealTimeRanked.length)}
                            </Badge>
                          </InlineStack>
                        ),
                        accessibilityLabel: "Merchant Own Store Ranking",
                        panelID: "merchant-ranking-panel",
                      },
                      {
                        id: "competitor-ranking",
                        content: (
                          <InlineStack gap="150" blockAlign="center">
                            <span>Competitor Store Ranking</span>
                            <Badge size="small" tone="warning">
                              {String(competitorRanked.length)}
                            </Badge>
                          </InlineStack>
                        ),
                        accessibilityLabel: "Competitor Store Ranking",
                        panelID: "competitor-ranking-panel",
                      },
                    ]}
                    selected={rankingTab}
                    onSelect={setRankingTab}
                    fitted
                  >
                    <Box padding="400">
                      {rankingTab === 0 ? (
                        <BlockStack gap="400">
                          <InlineStack align="space-between" blockAlign="center" wrap>
                            <BlockStack gap="100">
                              <InlineStack gap="200" blockAlign="center">
                                <Text as="h2" variant="headingMd">
                                  Merchant Own Store Products Ranking (Most → Least Profitable)
                                </Text>
                                <Badge tone={activeMerchantRt?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                                  {`${activeMerchantRt?.totalSyncedOrdersInStore || 0} Real Orders Synced`}
                                </Badge>
                              </InlineStack>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Ranked from highest net profit to lowest net profit using real Shopify storefront orders.
                              </Text>
                            </BlockStack>
                            <Button
                              variant="primary"
                              icon={RefreshIcon}
                              loading={isSyncingOrders}
                              onClick={() => orderFetcher.submit({ intent: "sync_orders" }, { method: "post" })}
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
                            <Box className="mp-mobile-segmented-wrap">
                              <ButtonGroup variant="segmented">
                                {[
                                  { id: "today", label: "Daywise (Today)" },
                                  { id: "yesterday", label: "Yesterday" },
                                  { id: "7d", label: "Weekwise (7d)" },
                                  { id: "30d", label: "Monthwise (30d)" },
                                  { id: "year", label: "Yearwise (Year)" },
                                  { id: "all", label: "All Time" },
                                  { id: "custom", label: "Custom" },
                                ].map((opt) => (
                                  <Button
                                    key={opt.id}
                                    pressed={merchantRankPeriod === opt.id}
                                    disabled={!planLimits.allowedPeriods.includes(opt.id)}
                                    icon={!planLimits.allowedPeriods.includes(opt.id) ? LockIcon : undefined}
                                    onClick={() => {
                                      if (!planLimits.allowedPeriods.includes(opt.id)) return;
                                      setMerchantRankPeriod(opt.id);
                                    }}
                                  >
                                    {opt.label}
                                  </Button>
                                ))}
                              </ButtonGroup>
                            </Box>

                            {merchantRankPeriod === "custom" && (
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
                                <Button
                                  onClick={() =>
                                    customOrderFetcher.submit(
                                      { intent: "fetch_custom_orders", startDate: customStart, endDate: customEnd },
                                      { method: "post" }
                                    )
                                  }
                                >
                                  Apply Range
                                </Button>
                              </InlineStack>
                            )}
                          </InlineStack>

                          {merchantRealTimeRanked.length > 0 ? (
                            !mdUp ? (
                              <BlockStack gap="300">
                                {merchantRealTimePagination.paginatedItems.map((item, idx) => (
                                  <Box
                                    key={`mr-mobile-${item.productId}-${idx}`}
                                    borderWidth="025"
                                    borderColor="border"
                                    borderRadius="300"
                                    padding="300"
                                    background="bg-surface"
                                  >
                                    <BlockStack gap="300">
                                      <InlineStack align="space-between" blockAlign="start" gap="200">
                                        <InlineStack gap="300" blockAlign="start" wrap={false}>
                                          <Thumbnail
                                            source={item.imageUrl || ProductIcon}
                                            alt={item.title}
                                            size="small"
                                          />
                                          <Box minWidth="0">
                                            <BlockStack gap="050">
                                              <InlineStack gap="150" blockAlign="center" wrap>
                                                <Badge tone={item.rank === 1 ? "success" : item.netProfit < 0 ? "critical" : "info"}>
                                                  {`#${item.rank}`}
                                                </Badge>
                                                <Text as="span" variant="bodyMd" fontWeight="semibold">{item.title}</Text>
                                                {item.variantTitle && item.variantTitle !== "Default Title" && (
                                                  <Badge tone="attention" size="small">
                                                    {item.variantTitle}
                                                  </Badge>
                                                )}
                                              </InlineStack>
                                              {item.sku && <Text as="span" variant="bodyXs" tone="subdued">SKU: {item.sku}</Text>}
                                            </BlockStack>
                                          </Box>
                                        </InlineStack>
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
                                          <Text as="span" variant="bodyXs" tone="subdued">Avg Price</Text>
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
                                resourceName={{ singular: "merchant product", plural: "merchant products" }}
                                itemCount={merchantRealTimePagination.paginatedItems.length}
                                selectable={false}
                                headings={[
                                  { title: "Rank" },
                                  { title: "Product" },
                                  { title: "Units Sold" },
                                  { title: "Avg Price" },
                                  { title: "Net Sales" },
                                  { title: "Total Cost" },
                                  { title: "Net Profit" },
                                  { title: "Margin" },
                                ]}
                              >
                                {merchantRealTimePagination.paginatedItems.map((item, idx) => (
                                  <IndexTable.Row id={`mr-${item.productId}-${idx}`} key={`mr-${item.productId}-${idx}`} position={idx}>
                                    <IndexTable.Cell>
                                      <Badge tone={item.rank === 1 ? "success" : item.netProfit < 0 ? "critical" : "info"}>
                                        {`#${item.rank}`}
                                      </Badge>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <InlineStack gap="400" blockAlign="center" wrap={false}>
                                        <Thumbnail
                                          source={item.imageUrl || ProductIcon}
                                          alt={item.title}
                                          size="small"
                                        />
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
                                      </InlineStack>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.avgSellingPrice)}</IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.totalCost)}</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <Text as="span" fontWeight="bold" tone={item.netProfit >= 0 ? "success" : "critical"}>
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
                            )
                          ) : (
                            <Banner tone="info">
                              No real storefront orders found in this timeframe. Click &quot;Sync Store Orders&quot; above to pull orders, or switch to another period.
                            </Banner>
                          )}
                          <ListPagination
                            page={merchantRealTimePagination.page}
                            totalPages={merchantRealTimePagination.totalPages}
                            totalItems={merchantRealTimePagination.totalItems}
                            onPageChange={merchantRealTimePagination.setPage}
                          />
                        </BlockStack>
                      ) : (
                        <BlockStack gap="400">
                          <InlineStack align="space-between" blockAlign="center" wrap>
                            <BlockStack gap="100">
                              <InlineStack gap="200" blockAlign="center">
                                <Text as="h2" variant="headingMd">
                                  Competitor Store Products Ranking (Most → Least Profitable)
                                </Text>
                                <Badge tone="warning">{`${competitorRanked.length} Competitor SKUs`}</Badge>
                              </InlineStack>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Ranked from highest estimated net profit to lowest net profit using your saved Competitor Store benchmarks and timeframe volumes.
                              </Text>
                            </BlockStack>
                            <Button onClick={() => navigate("/app/competitor-price-intelligence")}>
                              Edit Competitor Volumes
                            </Button>
                          </InlineStack>

                          <Box className="mp-mobile-segmented-wrap">
                            <ButtonGroup variant="segmented">
                              {[
                                { id: "today", label: "Daywise (Today)" },
                                { id: "yesterday", label: "Yesterday" },
                                { id: "7d", label: "Weekwise (7d)" },
                                { id: "30d", label: "Monthwise (30d)" },
                                { id: "year", label: "Yearwise (Year)" },
                                { id: "all", label: "All Time" },
                              ].map((opt) => (
                                <Button
                                  key={opt.id}
                                  pressed={compRankPeriod === opt.id}
                                  onClick={() => setCompRankPeriod(opt.id)}
                                >
                                  {opt.label}
                                </Button>
                              ))}
                            </ButtonGroup>
                          </Box>

                          {competitorRanked.length > 0 ? (
                            !mdUp ? (
                              <BlockStack gap="300">
                                {competitorRankedPagination.paginatedItems.map((item, idx) => (
                                  <Box
                                    key={`cr-mobile-${item.key}-${idx}`}
                                    borderWidth="025"
                                    borderColor="border"
                                    borderRadius="300"
                                    padding="300"
                                    background="bg-surface"
                                  >
                                    <BlockStack gap="300">
                                      <InlineStack align="space-between" blockAlign="start" gap="200">
                                        <InlineStack gap="300" blockAlign="start" wrap={false}>
                                          <Thumbnail
                                            source={item.imageUrl || ProductIcon}
                                            alt={item.productTitle}
                                            size="small"
                                          />
                                          <Box minWidth="0">
                                            <BlockStack gap="050">
                                              <InlineStack gap="150" blockAlign="center" wrap>
                                                <Badge tone={item.rank === 1 ? "success" : item.totalProfit < 0 ? "critical" : "warning"}>
                                                  {`#${item.rank}`}
                                                </Badge>
                                                <Text as="span" variant="bodyMd" fontWeight="semibold">{item.productTitle}</Text>
                                                {item.variantTitle && item.variantTitle !== "Default Title" && (
                                                  <Badge tone="attention" size="small">
                                                    {item.variantTitle}
                                                  </Badge>
                                                )}
                                              </InlineStack>
                                              <Text as="span" variant="bodyXs" tone="subdued">
                                                {item.storeName}{item.sku ? ` · SKU: ${item.sku}` : ""}
                                              </Text>
                                            </BlockStack>
                                          </Box>
                                        </InlineStack>
                                        <Badge tone={item.marginPercent >= 25 ? "success" : item.marginPercent >= 10 ? "info" : item.marginPercent >= 0 ? "warning" : "critical"}>
                                          {`${item.marginPercent}%`}
                                        </Badge>
                                      </InlineStack>
                                      <InlineGrid columns={2} gap="200">
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">Est. Units</Text>
                                          {editingCompKey === item.key ? (
                                            <InlineStack gap="100" blockAlign="center" wrap>
                                              <Box minWidth="75px" maxWidth="85px">
                                                <TextField
                                                  label="Est. Units"
                                                  labelHidden
                                                  type="text"
                                                  inputMode="numeric"
                                                  size="slim"
                                                  value={editingCompUnits}
                                                  onChange={(val) => {
                                                    if (val === "") {
                                                      setEditingCompUnits("");
                                                      return;
                                                    }
                                                    const normalized = val.replace(/^0+(?=\d)/, "");
                                                    if (!/^\d*$/.test(normalized)) return;
                                                    setEditingCompUnits(normalized);
                                                  }}
                                                  autoComplete="off"
                                                />
                                              </Box>
                                              <Button
                                                size="micro"
                                                variant="primary"
                                                loading={compEditFetcher.state !== "idle"}
                                                onClick={() => {
                                                  compEditFetcher.submit(
                                                    {
                                                      intent: "update_competitor_units",
                                                      productId: item.productId,
                                                      variantId: item.variantId,
                                                      competitorId: item.competitorId,
                                                      period: compRankPeriod,
                                                      units: editingCompUnits,
                                                    },
                                                    { method: "post" }
                                                  );
                                                  setEditingCompKey(null);
                                                }}
                                              >
                                                Save
                                              </Button>
                                              <Button
                                                size="micro"
                                                onClick={() => setEditingCompKey(null)}
                                              >
                                                Cancel
                                              </Button>
                                            </InlineStack>
                                          ) : (
                                            <InlineStack gap="150" blockAlign="center" wrap={false}>
                                              <Text as="span" variant="bodySm" fontWeight="semibold">{item.units}</Text>
                                              <Button
                                                size="micro"
                                                variant="plain"
                                                icon={EditIcon}
                                                accessibilityLabel={`Edit units for ${item.productTitle}`}
                                                onClick={() => {
                                                  setEditingCompKey(item.key);
                                                  setEditingCompUnits(String(item.units));
                                                }}
                                              />
                                            </InlineStack>
                                          )}
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">Selling Price</Text>
                                          <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.price)}</Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">Est. Revenue</Text>
                                          <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.revenue)}</Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">Est. Total Cost</Text>
                                          <Text as="span" variant="bodySm" fontWeight="semibold">{fmtMoney(item.totalCost)}</Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">Est. Net Profit</Text>
                                          <Text as="span" variant="bodySm" fontWeight="bold" tone={item.totalProfit >= 0 ? "success" : "critical"}>
                                            {fmtMoney(item.totalProfit)}
                                          </Text>
                                        </BlockStack>
                                      </InlineGrid>
                                    </BlockStack>
                                  </Box>
                                ))}
                              </BlockStack>
                            ) : (
                              <IndexTable
                                resourceName={{ singular: "competitor product", plural: "competitor products" }}
                                itemCount={competitorRankedPagination.paginatedItems.length}
                                selectable={false}
                                headings={[
                                  { title: "Rank" },
                                  { title: "Competitor & Product" },
                                  { title: "Est. Units" },
                                  { title: "Selling Price" },
                                  { title: "Est. Revenue" },
                                  { title: "Est. Total Cost" },
                                  { title: "Est. Net Profit" },
                                  { title: "Margin" },
                                ]}
                              >
                                {competitorRankedPagination.paginatedItems.map((item, idx) => (
                                  <IndexTable.Row id={`cr-${item.key}-${idx}`} key={`cr-${item.key}-${idx}`} position={idx}>
                                    <IndexTable.Cell>
                                      <Badge tone={item.rank === 1 ? "success" : item.totalProfit < 0 ? "critical" : "warning"}>
                                        {`#${item.rank}`}
                                      </Badge>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <InlineStack gap="400" blockAlign="center" wrap={false}>
                                        <Thumbnail
                                          source={item.imageUrl || ProductIcon}
                                          alt={item.productTitle}
                                          size="small"
                                        />
                                        <BlockStack gap="050">
                                          <InlineStack gap="150" blockAlign="center" wrap>
                                            <Text as="span" variant="bodyMd" fontWeight="semibold">{item.productTitle}</Text>
                                            {item.variantTitle && item.variantTitle !== "Default Title" && (
                                              <Badge tone="attention" size="small">
                                                {item.variantTitle}
                                              </Badge>
                                            )}
                                          </InlineStack>
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            {item.storeName}{item.sku ? ` · SKU: ${item.sku}` : ""}
                                          </Text>
                                        </BlockStack>
                                      </InlineStack>
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>
                                      {editingCompKey === item.key ? (
                                        <InlineStack gap="150" blockAlign="center" wrap={false}>
                                          <Box minWidth="75px" maxWidth="85px">
                                            <TextField
                                              label="Est. Units"
                                              labelHidden
                                              type="text"
                                              inputMode="numeric"
                                              size="slim"
                                              value={editingCompUnits}
                                              onChange={(val) => {
                                                if (val === "") {
                                                  setEditingCompUnits("");
                                                  return;
                                                }
                                                const normalized = val.replace(/^0+(?=\d)/, "");
                                                if (!/^\d*$/.test(normalized)) return;
                                                setEditingCompUnits(normalized);
                                              }}
                                              autoComplete="off"
                                            />
                                          </Box>
                                          <Button
                                            size="micro"
                                            variant="primary"
                                            loading={compEditFetcher.state !== "idle"}
                                            onClick={() => {
                                              compEditFetcher.submit(
                                                {
                                                  intent: "update_competitor_units",
                                                  productId: item.productId,
                                                  variantId: item.variantId,
                                                  competitorId: item.competitorId,
                                                  period: compRankPeriod,
                                                  units: editingCompUnits,
                                                },
                                                { method: "post" }
                                              );
                                              setEditingCompKey(null);
                                            }}
                                          >
                                            Save
                                          </Button>
                                          <Button
                                            size="micro"
                                            onClick={() => setEditingCompKey(null)}
                                          >
                                            Cancel
                                          </Button>
                                        </InlineStack>
                                      ) : (
                                        <InlineStack gap="150" blockAlign="center" wrap={false}>
                                          <Text as="span" variant="bodyMd">{item.units}</Text>
                                          <Button
                                            size="micro"
                                            variant="plain"
                                            icon={EditIcon}
                                            accessibilityLabel={`Edit units for ${item.productTitle}`}
                                            onClick={() => {
                                              setEditingCompKey(item.key);
                                              setEditingCompUnits(String(item.units));
                                            }}
                                          />
                                        </InlineStack>
                                      )}
                                    </IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.price)}</IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.revenue)}</IndexTable.Cell>
                                    <IndexTable.Cell>{fmtMoney(item.totalCost)}</IndexTable.Cell>
                                    <IndexTable.Cell>
                                      <Text as="span" fontWeight="bold" tone={item.totalProfit >= 0 ? "success" : "critical"}>
                                        {fmtMoney(item.totalProfit)}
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
                            )
                          ) : (
                            <Banner tone="info">
                              No competitor benchmarks saved yet. Add competitor products in AI Profit Calculator or Competitor Price Intelligence to rank them here.
                            </Banner>
                          )}
                          <ListPagination
                            page={competitorRankedPagination.page}
                            totalPages={competitorRankedPagination.totalPages}
                            totalItems={competitorRankedPagination.totalItems}
                            onPageChange={competitorRankedPagination.setPage}
                          />
                        </BlockStack>
                      )}
                    </Box>
                  </Tabs>
                </Card>

                {/* 2. Strategic Tier Distribution Overview */}
                <PlanLockOverlay
                  isLocked={planLimits.lockRankingTiers}
                  title="Profitability Tiers Locked"
                  description="Profitability Tiers & Strategic Actions require Essential or Professional plan. Upgrade to unlock."
                >
                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                        <Text variant="headingMd" as="h2">
                          Profitability Tiers &amp; Strategic Actions
                        </Text>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleApplyTierThresholds();
                          }}
                        >
                          <InlineStack gap="200" blockAlign="end" wrap>
                            <Box minWidth="115px" maxWidth="115px">
                              <PercentageField
                                label="Star Min (%)"
                                max={100}
                                value={starThresholdInput}
                                onChange={setStarThresholdInput}
                                autoComplete="off"
                              />
                            </Box>
                            <Box minWidth="120px" maxWidth="120px">
                              <PercentageField
                                label="Healthy Min (%)"
                                max={100}
                                value={healthyThresholdInput}
                                onChange={setHealthyThresholdInput}
                                autoComplete="off"
                              />
                            </Box>
                            <Box minWidth="125px" maxWidth="125px">
                              <PercentageField
                                label="Bleeder Below (%)"
                                max={100}
                                value={bleederThresholdInput}
                                onChange={setBleederThresholdInput}
                                autoComplete="off"
                              />
                            </Box>
                            <InlineStack gap="200" blockAlign="center">
                              <Button variant="primary" size="slim" submit>
                                Apply
                              </Button>
                              {(starThresholdInput !== "30" ||
                                healthyThresholdInput !== "15" ||
                                bleederThresholdInput !== "0" ||
                                appliedTierThresholds.star !== 30 ||
                                appliedTierThresholds.healthy !== 15 ||
                                appliedTierThresholds.bleeder !== 0) && (
                                  <Button
                                    size="slim"
                                    onClick={() => {
                                      setStarThresholdInput("30");
                                      setHealthyThresholdInput("15");
                                      setBleederThresholdInput("0");
                                      setAppliedTierThresholds({ star: 30, healthy: 15, bleeder: 0 });
                                      if (typeof window !== "undefined") {
                                        try {
                                          window.localStorage.removeItem(tierStorageKey);
                                        } catch (err) {
                                          console.warn("Could not clear tier thresholds:", err);
                                        }
                                      }
                                    }}
                                  >
                                    Reset
                                  </Button>
                                )}
                            </InlineStack>
                          </InlineStack>
                        </form>
                      </InlineStack>

                      <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                        {/* Star Tier */}
                        <Box
                          background={selectedTier === "STAR" ? "bg-surface-selected" : "bg-surface-secondary"}
                          padding="200"
                          borderRadius="200"
                          borderWidth="025"
                          borderColor={selectedTier === "STAR" ? "border-focus" : "border"}
                        >
                          <Button
                            variant="tertiary"
                            fullWidth
                            textAlign="left"
                            pressed={selectedTier === "STAR"}
                            onClick={() => setSelectedTier(selectedTier === "STAR" ? "ALL" : "STAR")}
                          >
                            <BlockStack gap="100">
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="150" blockAlign="center">
                                  <Icon source={StarIcon} tone="success" />
                                  <Text variant="bodyMd" fontWeight="bold" as="span">
                                    Star Drivers ({summary.starCount})
                                  </Text>
                                </InlineStack>
                              </InlineStack>
                              <Box>
                                <Badge tone="success" size="small">&ge; {starMinThreshold}%</Badge>
                              </Box>
                              <Text variant="caption" tone="subdued">
                                Action: Scale marketing & ad spend. High return per order.
                              </Text>
                            </BlockStack>
                          </Button>
                        </Box>

                        {/* Healthy Tier */}
                        <Box
                          background={selectedTier === "HEALTHY" ? "bg-surface-selected" : "bg-surface-secondary"}
                          padding="200"
                          borderRadius="200"
                          borderWidth="025"
                          borderColor={selectedTier === "HEALTHY" ? "border-focus" : "border"}
                        >
                          <Button
                            variant="tertiary"
                            fullWidth
                            textAlign="left"
                            pressed={selectedTier === "HEALTHY"}
                            onClick={() => setSelectedTier(selectedTier === "HEALTHY" ? "ALL" : "HEALTHY")}
                          >
                            <BlockStack gap="100">
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="150" blockAlign="center">
                                  <Icon source={CheckCircleIcon} tone="info" />
                                  <Text variant="bodyMd" fontWeight="bold" as="span">
                                    Healthy Margin ({summary.healthyCount})
                                  </Text>
                                </InlineStack>
                                <Badge tone="info" size="small">{healthyMinThreshold}% - {starMinThreshold}%</Badge>
                              </InlineStack>
                              <Text variant="caption" tone="subdued">
                                Action: Protect margins. Keep supplier and fulfillment costs stable.
                              </Text>
                            </BlockStack>
                          </Button>
                        </Box>

                        {/* Low Margin Tier */}
                        <Box
                          background={selectedTier === "LOW_MARGIN" ? "bg-surface-selected" : "bg-surface-secondary"}
                          padding="200"
                          borderRadius="200"
                          borderWidth="025"
                          borderColor={selectedTier === "LOW_MARGIN" ? "border-focus" : "border"}
                        >
                          <Button
                            variant="tertiary"
                            fullWidth
                            textAlign="left"
                            pressed={selectedTier === "LOW_MARGIN"}
                            onClick={() => setSelectedTier(selectedTier === "LOW_MARGIN" ? "ALL" : "LOW_MARGIN")}
                          >
                            <BlockStack gap="100">
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="150" blockAlign="center">
                                  <Icon source={AlertCircleIcon} tone="warning" />
                                  <Text variant="bodyMd" fontWeight="bold" as="span">
                                    Low Margin ({summary.lowMarginCount})
                                  </Text>
                                </InlineStack>
                                <Badge tone="warning" size="small">{bleederMaxThreshold}% - {healthyMinThreshold}%</Badge>
                              </InlineStack>
                              <Text variant="caption" tone="subdued">
                                Action: Optimize packaging, shipping deficit, and small price adjustments.
                              </Text>
                            </BlockStack>
                          </Button>
                        </Box>

                        {/* Bleeder Tier */}
                        <Box
                          background={selectedTier === "BLEEDER" ? "bg-surface-selected" : "bg-surface-secondary"}
                          padding="200"
                          borderRadius="200"
                          borderWidth="025"
                          borderColor={selectedTier === "BLEEDER" ? "border-focus" : "border"}
                        >
                          <Button
                            variant="tertiary"
                            fullWidth
                            textAlign="left"
                            pressed={selectedTier === "BLEEDER"}
                            onClick={() => setSelectedTier(selectedTier === "BLEEDER" ? "ALL" : "BLEEDER")}
                          >
                            <BlockStack gap="100">
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="150" blockAlign="center">
                                  <Icon source={AlertTriangleIcon} tone="critical" />
                                  <Text variant="bodyMd" fontWeight="bold" as="span" tone="critical">
                                    Profit Bleeders ({summary.bleederCount})
                                  </Text>
                                </InlineStack>
                                <Badge tone="critical" size="small">&lt; {bleederMaxThreshold}%</Badge>
                              </InlineStack>
                              <Text variant="caption" tone="subdued">
                                Action: Urgent reprice via Smart Advisor or eliminate discounts.
                              </Text>
                            </BlockStack>
                          </Button>
                        </Box>
                      </InlineGrid>
                    </BlockStack>
                  </Card>
                </PlanLockOverlay>

                {/* 2b. At-a-Glance Priority Order: Marketing Investment vs Margin Drag */}
                {rankedItems.length > 0 && (
                  <PlanLockOverlay
                    isLocked={planLimits.lockRankingMarketingDrag}
                    title="Marketing & Margin Drag Locked"
                    description="Deserves More Marketing Investment and Quietly Dragging on Margin require Essential or Professional plan. Upgrade to unlock."
                  >
                    <InlineGrid columns={{ xs: 1, md: 2 }} gap="400" alignItems="start">
                      <Card>
                        <BlockStack gap="300">
                          <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                            <Text variant="headingSm" as="h3" tone="success">
                              Deserves More Marketing Investment
                            </Text>
                            <Badge tone="success">Top Profit Drivers</Badge>
                          </InlineStack>
                          {summary.topDrivers.length > 0 ? (
                            <BlockStack gap="200">
                              {topDriversPagination.paginatedItems.map((item, idx) => (
                                <Box key={`top-${item.productId}-${idx}`} background="bg-surface-success-subdued" padding="300" borderRadius="200">
                                  <InlineStack align="space-between" blockAlign="center" wrap={false} gap="300">
                                    <Box minWidth="0" width="100%">
                                      <InlineStack gap="300" blockAlign="center" wrap={false}>
                                        <Thumbnail
                                          source={item.imageUrl || ProductIcon}
                                          alt={item.title}
                                          size="small"
                                        />
                                        <Box minWidth="0" width="100%">
                                          <BlockStack gap="050">
                                            <Text variant="bodySm" fontWeight="bold" as="span" truncate>
                                              #{(topDriversPagination.page - 1) * 6 + idx + 1} {item.title}{item.variantTitle ? ` (${item.variantTitle})` : ""}
                                            </Text>
                                            <Text variant="bodyXs" tone="subdued" as="span">
                                              Profit: +${item.netProfit.toFixed(2)}/unit &bull; Margin: {item.netMarginPercent.toFixed(1)}%
                                            </Text>
                                          </BlockStack>
                                        </Box>
                                      </InlineStack>
                                    </Box>
                                    <Button size="slim" onClick={() => setActiveModalProduct(item)}>
                                      Breakdown
                                    </Button>
                                  </InlineStack>
                                </Box>
                              ))}
                              <ListPagination
                                page={topDriversPagination.page}
                                totalPages={topDriversPagination.totalPages}
                                totalItems={topDriversPagination.totalItems}
                                onPageChange={topDriversPagination.setPage}
                              />
                            </BlockStack>
                          ) : (
                            <Text variant="bodySm" tone="subdued" as="p">
                              No profitable products found in the current filter.
                            </Text>
                          )}
                        </BlockStack>
                      </Card>

                      <Card>
                        <BlockStack gap="300">
                          <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                            <Text variant="headingSm" as="h3" tone="critical">
                              Quietly Dragging on Margin
                            </Text>
                            <Badge tone={summary.marginDraggers.length > 0 ? "critical" : "success"}>
                              {summary.marginDraggers.length > 0 ? "Needs Attention" : "No Margin Drag"}
                            </Badge>
                          </InlineStack>
                          {summary.marginDraggers.length > 0 ? (
                            <BlockStack gap="200">
                              {marginDraggersPagination.paginatedItems.map((item, idx) => (
                                <Box
                                  key={`drag-${item.productId}-${idx}`}
                                  background={item.netProfit <= 0 ? "bg-surface-critical-subdued" : "bg-surface-warning-subdued"}
                                  padding="300"
                                  borderRadius="200"
                                >
                                  <InlineStack align="space-between" blockAlign="center" wrap={false} gap="300">
                                    <Box minWidth="0" width="100%">
                                      <InlineStack gap="300" blockAlign="center" wrap={false}>
                                        <Thumbnail
                                          source={item.imageUrl || ProductIcon}
                                          alt={item.title}
                                          size="small"
                                        />
                                        <Box minWidth="0" width="100%">
                                          <BlockStack gap="050">
                                            <Text variant="bodySm" fontWeight="bold" as="span" truncate>
                                              {item.title}{item.variantTitle ? ` (${item.variantTitle})` : ""}
                                            </Text>
                                            <Text variant="bodyXs" tone={item.netProfit <= 0 ? "critical" : "caution"} as="span">
                                              {item.netProfit <= 0
                                                ? `-$${Math.abs(item.netProfit).toFixed(2)}/unit`
                                                : `+$${item.netProfit.toFixed(2)}/unit`} &bull; Margin: {item.netMarginPercent.toFixed(1)}%
                                            </Text>
                                          </BlockStack>
                                        </Box>
                                      </InlineStack>
                                    </Box>
                                    <Button
                                      size="slim"
                                      variant={item.netProfit <= 0 ? "primary" : "secondary"}
                                      tone={item.netProfit <= 0 ? "critical" : undefined}
                                      onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(item.sku || item.productId)}`)}
                                    >
                                      {item.netProfit <= 0 ? "Fix Price" : "Optimize"}
                                    </Button>
                                  </InlineStack>
                                </Box>
                              ))}
                              <ListPagination
                                page={marginDraggersPagination.page}
                                totalPages={marginDraggersPagination.totalPages}
                                totalItems={marginDraggersPagination.totalItems}
                                onPageChange={marginDraggersPagination.setPage}
                              />
                            </BlockStack>
                          ) : (
                            <Text variant="bodySm" tone="subdued" as="p">
                              All filtered products maintain healthy margins (&ge; 15%).
                            </Text>
                          )}
                        </BlockStack>
                      </Card>
                    </InlineGrid>
                  </PlanLockOverlay>
                )}

                {/* 3. Search, Filters & Controls Card */}
                <Card>
                  <BlockStack gap="300">
                    <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                      <TextField
                        label="Search Products or SKU"
                        value={searchValue}
                        onChange={setSearchValue}
                        placeholder="e.g. Chair, SKU-101"
                        prefix={<Icon source={SearchIcon} tone="subdued" />}
                        clearButton
                        onClearButtonClick={() => setSearchValue("")}
                        autoComplete="off"
                      />

                      <Select
                        label="Filter by Collection"
                        options={collectionOptions}
                        value={selectedCollection}
                        onChange={setSelectedCollection}
                      />

                      <Select
                        label="Profitability Tier"
                        options={tierOptions}
                        value={selectedTier}
                        onChange={setSelectedTier}
                      />

                      <Select
                        label="Sort Order"
                        options={sortOptions}
                        value={sortBy}
                        onChange={setSortBy}
                      />
                    </InlineGrid>

                    {/* Active Filters Clear Button */}
                    {(searchValue || selectedCollection !== "ALL" || selectedTier !== "ALL") && (
                      <InlineStack align="end">
                        <Button
                          variant="plain"
                          onClick={() => {
                            setSearchValue("");
                            setSelectedCollection("ALL");
                            setSelectedTier("ALL");
                          }}
                        >
                          Reset all filters
                        </Button>
                      </InlineStack>
                    )}
                  </BlockStack>
                </Card>

                {/* 4. Full Product Profitability Ranking IndexTable */}
                <Card padding="0">
                  {mdUp ? (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={paginatedRankedItems.length}
                      headings={[
                        { title: "Rank" },
                        { title: "Product" },
                        { title: "Price" },
                        { title: "Loaded Costs" },
                        { title: "Net Profit" },
                        { title: "Net Margin" },
                        { title: "Strategic Action" },
                        { title: "Actions" },
                      ]}
                      selectable={false}
                    >
                      {rowMarkup}
                    </IndexTable>
                  ) : rankedItems.length > 0 ? (
                    <Box padding="400">
                      <BlockStack gap="300">
                        {mobileCardMarkup}
                      </BlockStack>
                    </Box>
                  ) : (
                    <Box padding="600">
                      <Text tone="subdued" alignment="center" as="p">
                        No products match the current filters.
                      </Text>
                    </Box>
                  )}
                  <ListPagination
                    page={rankedPage}
                    totalPages={rankedTotalPages}
                    totalItems={rankedTotalItems}
                    onPageChange={setRankedPage}
                  />
                </Card>

              </BlockStack>

              {/* 5. Detailed Waterfall Cost Breakdown Modal */}
              {activeModalProduct && (
                <Modal
                  open={Boolean(activeModalProduct)}
                  onClose={() => setActiveModalProduct(null)}
                  title={`Profit Breakdown: ${activeModalProduct.title}`}
                  primaryAction={{
                    content: "Reprice with Smart Pricing Advisor",
                    onAction: () => {
                      const pid = activeModalProduct.productId;
                      setActiveModalProduct(null);
                      navigate(`/app/smart-pricing-advisor?productId=${encodeURIComponent(pid)}`);
                    },
                  }}
                  secondaryActions={[
                    {
                      content: "Close",
                      onAction: () => setActiveModalProduct(null),
                    },
                  ]}
                >
                  <Modal.Section>
                    <Box paddingInline={{ xs: "300", sm: "0" }}>
                      <BlockStack gap="400">
                        {/* Product header in modal */}
                        <InlineStack gap="300" blockAlign="center">
                          {activeModalProduct.imageUrl ? (
                            <Thumbnail source={activeModalProduct.imageUrl} alt={activeModalProduct.title} size="medium" />
                          ) : (
                            <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                              <Icon source={ProductIcon} tone="subdued" />
                            </Box>
                          )}
                          <BlockStack gap="050">
                            <Text variant="headingMd" as="h4">
                              {activeModalProduct.title}
                            </Text>
                            <Text variant="caption" tone="subdued" as="span">
                              SKU: {activeModalProduct.sku} | Rank #{activeModalProduct.rank} in Catalog
                            </Text>
                            <Box>
                              <Badge tone={activeModalProduct.badgeTone}>
                                {activeModalProduct.tierLabel}
                              </Badge>
                            </Box>
                          </BlockStack>
                        </InlineStack>

                        <Divider />

                        {/* Worked Example Style Breakdown */}
                        <Text variant="headingSm" as="h4">
                          Unit Economics Waterfall (Per Unit)
                        </Text>

                        <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                          <BlockStack gap="200">
                            <InlineStack align="space-between">
                              <Text variant="bodyMd" fontWeight="bold">Customer Sale Price</Text>
                              <Text variant="bodyMd" fontWeight="bold">${activeModalProduct.salePrice.toFixed(2)}</Text>
                            </InlineStack>

                            <Divider />

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Product Cost (COGS / Supplier)</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.cogs.toFixed(2)}</Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Shipping</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.shippingCost.toFixed(2)}</Text>
                            </InlineStack>

                            {activeModalProduct.pkgLabor > 0 && (
                              <InlineStack align="space-between">
                                <Text variant="bodySm" tone="subdued">less: Packaging &amp; Handling Labor</Text>
                                <Text variant="bodySm" tone="critical">-${activeModalProduct.pkgLabor.toFixed(2)}</Text>
                              </InlineStack>
                            )}

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Payment & Gateway Fees</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Advertising / CAC Expense</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Discounts & Promo Reductions</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.discountPerUnit.toFixed(2)}</Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text variant="bodySm" tone="subdued">less: Amortized Returns Loss</Text>
                              <Text variant="bodySm" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                            </InlineStack>

                            <Divider />

                            <InlineStack align="space-between">
                              <Text variant="bodyMd" fontWeight="bold">Total Cost Deductions</Text>
                              <Text variant="bodyMd" fontWeight="bold">-${activeModalProduct.totalCost.toFixed(2)}</Text>
                            </InlineStack>

                            <Divider />

                            <InlineStack align="space-between">
                              <Text
                                variant="headingMd"
                                fontWeight="bold"
                                tone={activeModalProduct.netProfit <= 0 ? "critical" : "success"}
                              >
                                Actual Realized Net Profit
                              </Text>
                              <Text
                                variant="headingMd"
                                fontWeight="bold"
                                tone={activeModalProduct.netProfit <= 0 ? "critical" : "success"}
                              >
                                ${activeModalProduct.netProfit.toFixed(2)} ({activeModalProduct.netMarginPercent.toFixed(1)}%)
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        </Box>

                        {/* AI Strategic Advice Banner */}
                        <Banner
                          title={`AI Recommendation: ${activeModalProduct.strategicFocus}`}
                          tone={activeModalProduct.badgeTone}
                        >
                          <Text as="p" variant="bodyMd">
                            {activeModalProduct.recommendedAction}
                          </Text>
                        </Banner>
                      </BlockStack>
                    </Box>
                  </Modal.Section>
                </Modal>
              )}
            </>
          )}
        </Box>
      </Page>
    </>
  );
}
