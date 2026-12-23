import { useState, useMemo, useEffect, useCallback } from "react";
import { useLoaderData, useFetcher, useNavigate } from "react-router";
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
  DataTable,
  IndexTable,
  Divider,
  Box,
  Modal,
  Thumbnail,
  Icon,
  Banner,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ArrowRightIcon,
  ProductIcon,
  StoreIcon,
  EditIcon,
  TargetIcon,
  AlertTriangleIcon,
  CashDollarIcon,
  CheckCircleIcon,
  InfoIcon,
  RefreshIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { syncShopifyOrdersToBackend } from "../utils/orderSync.server";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import PercentageField from "../components/PercentageField";
import {
  fetchAllShopifyProducts,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";

const fmtMoney = (val) => {
  const num = Number(val) || 0;
  const abs = Math.abs(num).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return num < 0 ? `-$${abs}` : `$${abs}`;
};

const fmtSignedMoney = (val) => {
  const num = Number(val) || 0;
  const abs = Math.abs(num).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (num > 0) return `+$${abs}`;
  if (num < 0) return `-$${abs}`;
  return "$0.00";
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

  let shopifyProducts = [];
  try {
    shopifyProducts = await fetchAllShopifyProducts(admin, {
      includeInventory: false,
    });
  } catch (err) {
    console.warn("[CompetitorPriceIntel] Shopify GraphQL fetch warning:", err.message);
  }
  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  // Load all saved ProductCostProfiles from AI Profit Calculator
  let savedProfiles = [];
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        savedProfiles = data.data.map((p) => {
          const { variant: matchedVariant, imageUrl: shopifyImg } = findShopifyMatch(shopifyLookup, {
            productId: p.productId,
            variantId: p.variantId,
            sku: p.sku,
            title: p.title,
          });
          const rawVariantTitle = p.variantTitle || matchedVariant?.title || "";
          const cleanVariantTitle =
            rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
          return {
            ...p,
            sku: p.sku || matchedVariant?.sku || "",
            imageUrl: p.imageUrl || shopifyImg || "",
            variantTitle: cleanVariantTitle,
          };
        });
      }
    }
  } catch (err) {
    console.error("Error loading saved profiles from AI Profit Calculator:", err);
  }

  // Load Hidden Cost Detector settings so merchant economics match Smart Pricing Advisor
  let hiddenCostSummary = null;
  try {
    const hcRes = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (err) {
    console.warn("Error loading hidden cost summary:", err.message);
  }

  // Preload real-time storefront order profit summaries for all standard periods in parallel
  // so switching Daywise / Weekwise / Monthwise / Yearwise / All Time is instant with zero loading.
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
    console.warn("Error loading real-time order profit summary:", err.message);
  }

  return {
    shop,
    savedProfiles,
    hiddenCostSummary,
    realTimeProfitByPeriod,
    orderPeriod,
    orderStartDate,
    orderEndDate,
    activePlanKey,
    backendUrl: BACKEND_URL,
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
        module: "competitor-intelligence",
        moduleLabel: "Competitor Intelligence",
        title: `Synced ${syncResult.syncedCount} real store orders`,
        description: "Updated real-time merchant storefront units sold, revenue, costs, and profit.",
        route: "/app/competitor-price-intelligence",
      });
      return { success: true, ok: true, intent: "sync_orders", ...syncResult };
    } catch (err) {
      return { success: false, ok: false, intent: "sync_orders", error: err?.message || "Order sync failed" };
    }
  }

  if (intent === "quick_update_competitor" || intent === "update_both_economics") {
    const productId = formData.get("productId");
    const competitorId = formData.get("competitorId") || "";
    const storeName = formData.get("storeName") || "";
    const compSalePrice = parseFloat(formData.get("salePrice")) || 0;
    const compUnits = Math.max(0, parseInt(formData.get("compUnits"), 10) || 100);
    const compDailyUnits = Math.max(0, parseInt(formData.get("compDailyUnits"), 10) || Math.round(compUnits / 30));
    const compWeeklyUnits = Math.max(0, parseInt(formData.get("compWeeklyUnits"), 10) || Math.round(compUnits / 4.33));
    const compYearlyUnits = Math.max(0, parseInt(formData.get("compYearlyUnits"), 10) || compUnits * 12);
    const compCogs = parseFloat(formData.get("cogs")) || 0;
    const compPkgLabor = parseFloat(formData.get("pkgLabor")) || 0;
    const compShipping = parseFloat(formData.get("shippingCost")) || 0;
    const compGatewayFee = parseFloat(formData.get("gatewayFee")) || 0;
    const compAdSpend = parseFloat(formData.get("adSpendPerUnit")) || 0;
    const compDiscount = parseFloat(formData.get("compDiscountPerUnit")) || 0;
    const compReturnLoss = parseFloat(formData.get("returnLoss")) || 0;

    // Optional merchant own-store fields (when editing both stores)
    const hasMyFields = formData.has("mySalePrice");
    const mySalePrice = hasMyFields ? Math.max(0, parseFloat(formData.get("mySalePrice")) || 0) : null;
    const myUnits = hasMyFields ? Math.max(0, parseInt(formData.get("myUnits"), 10) || 100) : null;
    const myCogs = hasMyFields ? Math.max(0, parseFloat(formData.get("myCogs")) || 0) : null;
    const myPackagingCost = hasMyFields ? Math.max(0, parseFloat(formData.get("myPackagingCost")) || 0) : null;
    const myHandlingLabor = hasMyFields ? Math.max(0, parseFloat(formData.get("myHandlingLabor")) || 0) : null;
    const myShipping = hasMyFields ? Math.max(0, parseFloat(formData.get("myShippingCost")) || 0) : null;
    const myGwRate = hasMyFields ? Math.max(0, parseFloat(formData.get("myGatewayRate")) || 0) : null;
    const myGwFixed = hasMyFields ? Math.max(0, parseFloat(formData.get("myGatewayFixed")) || 0) : null;
    const myAdSpend = hasMyFields ? Math.max(0, parseFloat(formData.get("myAdSpendPerUnit")) || 0) : null;
    const myDiscount = hasMyFields ? Math.max(0, parseFloat(formData.get("myDiscountPerUnit")) || 0) : null;
    const myReturnRate = hasMyFields ? Math.max(0, parseFloat(formData.get("myReturnRate")) || 0) : null;
    const myReturnCost = hasMyFields ? Math.max(0, parseFloat(formData.get("myReturnCostPerUnit")) || 0) : null;

    // Load existing profile to preserve unchanged fields
    try {
      const existingRes = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
      const existingJson = await existingRes.json();
      const existing = (existingJson.data || []).find((p) => p.productId === productId);

      if (!existing) {
        return { success: false, error: "Product profile not found" };
      }

      // Calculate competitor profit matching loaded economics structure
      const totalCompDeductions =
        compCogs + compPkgLabor + compShipping + compGatewayFee + compAdSpend + compDiscount + compReturnLoss;
      const compNetProfit = compSalePrice - totalCompDeductions;
      const compMarginPercent = compSalePrice > 0 ? (compNetProfit / compSalePrice) * 100 : 0;
      const compStatus = compNetProfit <= 0 ? "losing" : compMarginPercent < 15 ? "warning" : "healthy";

      const existingComp =
        (competitorId && Array.isArray(existing.competitors)
          ? existing.competitors.find((c) => c.competitorId === competitorId)
          : null) ||
        existing.competitor ||
        {};
      const prevCompPrice = Number(existingComp.salePrice || 0);
      const today = new Date().toISOString().split("T")[0];
      const existingHistory = Array.isArray(existingComp.priceHistory)
        ? existingComp.priceHistory
        : [];
      const priceChanged = prevCompPrice > 0 && Math.abs(compSalePrice - prevCompPrice) > 0.005;
      const nextHistory = [...existingHistory];
      if (nextHistory.length === 0 && prevCompPrice > 0 && priceChanged) {
        nextHistory.push({ date: today, price: prevCompPrice, note: "Previous tracked price" });
      }
      if (priceChanged || nextHistory.length === 0) {
        nextHistory.push({
          date: today,
          price: compSalePrice,
          note: priceChanged
            ? `Price ${compSalePrice > prevCompPrice ? "increased" : "decreased"} from $${prevCompPrice.toFixed(2)}`
            : "Initial competitor price tracked",
        });
      }

      const payload = {
        shop,
        productId: existing.productId,
        variantId: existing.variantId || "",
        variantTitle: existing.variantTitle || "",
        title: existing.title,
        sku: existing.sku || "",
        imageUrl: existing.imageUrl || "",
        salePrice: mySalePrice !== null ? mySalePrice : existing.salePrice,
        monthlyUnits: myUnits !== null ? myUnits : (existing.monthlyUnits ?? 100),
        cogs: myCogs !== null ? myCogs : existing.cogs,
        shippingCost: myShipping !== null ? myShipping : existing.shippingCost,
        paymentGatewayRate: myGwRate !== null ? myGwRate : (existing.paymentGatewayRate ?? 0.029),
        paymentGatewayFixed: myGwFixed !== null ? myGwFixed : (existing.paymentGatewayFixed ?? 0.30),
        adSpendPerUnit: myAdSpend !== null ? myAdSpend : (existing.adSpendPerUnit || 0),
        discountPerUnit: myDiscount !== null ? myDiscount : (existing.discountPerUnit || 0),
        returnRate: myReturnRate !== null ? myReturnRate : (existing.returnRate ?? 0.06),
        returnCostPerUnit: myReturnCost !== null ? myReturnCost : (existing.returnCostPerUnit ?? 15.0),
        notes: existing.notes || "",
        competitor: {
          ...(competitorId ? { competitorId } : {}),
          storeName,
          title: existingComp.title || existing.title,
          imageUrl: existingComp.imageUrl || existing.imageUrl,
          salePrice: compSalePrice,
          dailyUnits: compDailyUnits,
          weeklyUnits: compWeeklyUnits,
          monthlyUnits: compUnits,
          yearlyUnits: compYearlyUnits,
          previousSalePrice: priceChanged ? prevCompPrice : Number(existingComp.previousSalePrice || 0),
          lastPriceChangeAt: priceChanged ? today : (existingComp.lastPriceChangeAt || today),
          priceHistory: nextHistory.slice(-10),
          cogs: compCogs,
          pkgLabor: compPkgLabor,
          shippingCost: compShipping,
          gatewayFee: compGatewayFee,
          adSpendPerUnit: compAdSpend,
          returnLoss: compReturnLoss,
          discountPerUnit: compDiscount,
          totalDeductions: totalCompDeductions,
          totalDeliveredCost: totalCompDeductions,
          netProfit: compNetProfit,
          netMarginPercent: compMarginPercent,
          status: compStatus,
        },
      };

      const res = await backendFetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      // Also persist merchant packaging & handling labor override if edited
      if (hasMyFields && (myPackagingCost !== null || myHandlingLabor !== null)) {
        try {
          await backendFetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              shop,
              productId: existing.productId,
              packagingCost: myPackagingCost ?? 1.80,
              handlingLabor: myHandlingLabor ?? 1.20,
            }),
          });
        } catch (hcErr) {
          console.warn("Could not save hidden cost SKU override:", hcErr.message);
        }
      }

      return { success: true, data };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "competitor-intelligence",
      moduleLabel: "Competitor Intelligence",
      title: "Synced competitor prices & margin benchmarks",
      description: "Refreshed competitor price tracking and market positioning.",
      route: "/app/competitor-price-intelligence",
    });
  }

  return { success: false, message: "Unknown action" };
};

export default function CompetitorPriceIntelligence() {
  const {
    savedProfiles = [],
    hiddenCostSummary = null,
    realTimeProfitByPeriod = {},
    orderPeriod: initialOrderPeriod = "30d",
    orderStartDate = "",
    orderEndDate = "",
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const fetcher = useFetcher();
  const orderFetcher = useFetcher();
  const customOrderFetcher = useFetcher();
  const navigate = useNavigate();
  const isSyncingOrders = orderFetcher.state !== "idle";
  const [orderPeriod, setOrderPeriod] = useState(initialOrderPeriod || "30d");
  const [customStart, setCustomStart] = useState(orderStartDate || "");
  const [customEnd, setCustomEnd] = useState(orderEndDate || "");

  const realTimeProfit = useMemo(() => {
    if (orderPeriod === "custom") {
      if (customOrderFetcher.data?.intent === "fetch_custom_orders" && customOrderFetcher.data?.data) {
        return customOrderFetcher.data.data;
      }
      return realTimeProfitByPeriod?.custom || realTimeProfitByPeriod?.["30d"] || null;
    }
    return realTimeProfitByPeriod?.[orderPeriod] || null;
  }, [orderPeriod, realTimeProfitByPeriod, customOrderFetcher.data]);

  const handleOrderPeriodChange = (nextPeriod) => {
    if (!planLimits.allowedPeriods.includes(nextPeriod)) return;
    setOrderPeriod(nextPeriod);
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

  const periodLabel = useMemo(() => {
    const labels = {
      today: "Daywise (Today)",
      yesterday: "Yesterday",
      "7d": "Weekwise (7 Days)",
      "30d": "Monthwise (30 Days)",
      "90d": "Quarterly (90 Days)",
      year: "Yearwise (This Year)",
      all: "All Time",
      custom: "Custom Range",
    };
    return labels[orderPeriod] || "Monthwise (30 Days)";
  }, [orderPeriod]);

  // Index real storefront order product breakdown by normalized productId and variantId
  const realOrderProductMap = useMemo(() => {
    const map = new Map();
    const list = Array.isArray(realTimeProfit?.productBreakdown)
      ? realTimeProfit.productBreakdown
      : [];
    const stripGid = (v) => {
      const s = String(v || "").trim();
      const m = s.match(/\/(\d+)$/);
      return m ? m[1] : s;
    };
    for (const item of list) {
      const pid = stripGid(item.productId);
      const vid = stripGid(item.variantId);
      if (pid && vid) map.set(`${pid}::${vid}`, item);
      if (pid && !map.has(`${pid}::`)) map.set(`${pid}::`, item);
    }
    return map;
  }, [realTimeProfit]);
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Competitor intelligence synced & refreshed",
    refreshToast: "Competitor intelligence refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [searchQuery, setSearchQuery] = useState("");
  const [positionFilter, setPositionFilter] = useState("all");
  const [profitFilter, setProfitFilter] = useState("all");

  // Flatten all saved competitors per product so every competitor store appears with its own economics
  const competitorProducts = useMemo(() => {
    return savedProfiles.flatMap((p) => {
      const compsList =
        Array.isArray(p.competitors) && p.competitors.length > 0
          ? p.competitors
          : p.competitor &&
            (p.competitor.storeName ||
              p.competitor.salePrice > 0 ||
              p.competitor.title)
            ? [{ ...p.competitor, competitorId: p.competitor.competitorId || "comp-primary" }]
            : [];

      return compsList.map((comp, idx) => {
        const compId = comp.competitorId || `comp-${idx + 1}`;
        return {
          ...p,
          competitor: { ...comp, competitorId: compId },
          competitorId: compId,
          entryKey: `${p.productId}::${p.variantId || ""}::${compId}`,
        };
      });
    });
  }, [savedProfiles]);

  // Selected product entry for the Interactive Head-to-Head Comparison Deep Dive
  const [selectedProductId, setSelectedProductId] = useState(() => {
    return competitorProducts[0]?.entryKey || competitorProducts[0]?.productId || savedProfiles[0]?.productId || "";
  });

  const selectedProduct = useMemo(() => {
    return (
      competitorProducts.find((p) => (p.entryKey || p.productId) === selectedProductId) ||
      competitorProducts.find((p) => p.productId === selectedProductId) ||
      savedProfiles.find((p) => p.productId === selectedProductId) ||
      competitorProducts[0] ||
      savedProfiles[0] ||
      null
    );
  }, [competitorProducts, savedProfiles, selectedProductId]);

  // Edit Both Your Store & Competitor Modal state
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [modalPeriod, setModalPeriod] = useState("30d");
  // Merchant Own Store fields
  const [modalMyPrice, setModalMyPrice] = useState("");
  const [modalMyUnits, setModalMyUnits] = useState("100");
  const [modalMyCogs, setModalMyCogs] = useState("");
  const [modalMyPkg, setModalMyPkg] = useState("");
  const [modalMyLabor, setModalMyLabor] = useState("");
  const [modalMyShipping, setModalMyShipping] = useState("");
  const [modalMyGwRate, setModalMyGwRate] = useState("2.9");
  const [modalMyGwFixed, setModalMyGwFixed] = useState("0.30");
  const [modalMyAdSpend, setModalMyAdSpend] = useState("");
  const [modalMyDiscount, setModalMyDiscount] = useState("");
  const [modalMyReturnRate, setModalMyReturnRate] = useState("6");
  const [modalMyReturnCost, setModalMyReturnCost] = useState("15.00");
  const [modalMyErrors, setModalMyErrors] = useState({});

  // Competitor Store fields
  const [modalCompStoreName, setModalCompStoreName] = useState("");
  const [modalCompPrice, setModalCompPrice] = useState("");
  const [modalCompDailyUnits, setModalCompDailyUnits] = useState("3");
  const [modalCompWeeklyUnits, setModalCompWeeklyUnits] = useState("25");
  const [modalCompUnits, setModalCompUnits] = useState("100");
  const [modalCompYearlyUnits, setModalCompYearlyUnits] = useState("1200");
  const [modalCompCogs, setModalCompCogs] = useState("");
  const [modalCompPkgLabor, setModalCompPkgLabor] = useState("");
  const [modalCompShipping, setModalCompShipping] = useState("");
  const [modalCompGatewayFee, setModalCompGatewayFee] = useState("");
  const [modalCompAdSpend, setModalCompAdSpend] = useState("");
  const [modalCompDiscount, setModalCompDiscount] = useState("");
  const [modalCompReturnLoss, setModalCompReturnLoss] = useState("");
  const [modalCompErrors, setModalCompErrors] = useState({});

  const getRealStorefrontForPeriod = useCallback((prod, periodKey) => {
    const summaryObj = realTimeProfitByPeriod?.[periodKey] || null;
    const hasSync = Boolean(summaryObj?.totalSyncedOrdersInStore > 0);
    if (!prod || !hasSync) {
      return { hasRealOrders: false, unitsSold: null, avgSellingPrice: null };
    }
    const stripGid = (v) => {
      const s = String(v || "").trim();
      const m = s.match(/\/(\d+)$/);
      return m ? m[1] : s;
    };
    const pid = stripGid(prod.productId);
    const vid = stripGid(prod.variantId);
    const list = Array.isArray(summaryObj?.productBreakdown) ? summaryObj.productBreakdown : [];
    const match =
      list.find((item) => stripGid(item.productId) === pid && vid && stripGid(item.variantId) === vid) ||
      list.find((item) => stripGid(item.productId) === pid) ||
      null;
    return {
      hasRealOrders: true,
      unitsSold: Math.max(0, Number(match?.unitsSold || 0)),
      avgSellingPrice: match?.unitsSold > 0 ? Number(match.avgSellingPrice || 0) : null,
    };
  }, [realTimeProfitByPeriod]);

  const computeMyModalMetrics = useCallback((vals) => {
    const parseNonNeg = (v) => Math.max(0, parseFloat(v) || 0);
    const myPrice = parseNonNeg(vals.price);
    const myCogs = parseNonNeg(vals.cogs);
    const myPkg = parseNonNeg(vals.pkg);
    const myLabor = parseNonNeg(vals.labor);
    const myShip = parseNonNeg(vals.shipping);
    const myGwRate = parseNonNeg(vals.gwRate) / 100;
    const myGwFixed = parseNonNeg(vals.gwFixed);
    const myGwFee = myPrice > 0 ? myPrice * myGwRate + myGwFixed : 0;
    const myAds = parseNonNeg(vals.adSpend);
    const myDiscount = parseNonNeg(vals.discount);
    const myRetRate = parseNonNeg(vals.returnRate) / 100;
    const myRetCost = parseNonNeg(vals.returnCost);
    const myReturns = myRetRate * myRetCost;
    const myCost = myCogs + myPkg + myLabor + myShip + myGwFee + myAds + myDiscount + myReturns;
    const rawMyProfit = myPrice - myCost;
    const rawMyMargin = myPrice > 0 ? (rawMyProfit / myPrice) * 100 : 0;
    return {
      myGwRate,
      myGwFixed,
      myGwFee,
      myCogs,
      myPkg,
      myLabor,
      myShip,
      myAds,
      myDiscount,
      myReturns,
      myCost,
      rawMyProfit,
      myProfit: Math.max(0, rawMyProfit),
      myMargin: Math.max(0, rawMyMargin),
    };
  }, []);

  const computeCompModalMetrics = useCallback((vals) => {
    const parseNonNeg = (v) => Math.max(0, parseFloat(v) || 0);
    const compPrice = parseNonNeg(vals.price);
    const compCogs = parseNonNeg(vals.cogs);
    const compPkgLabor = parseNonNeg(vals.pkgLabor);
    const compShip = parseNonNeg(vals.shipping);
    const compGwFee = parseNonNeg(vals.gatewayFee);
    const compAds = parseNonNeg(vals.adSpend);
    const compDiscount = parseNonNeg(vals.discount);
    const compReturns = parseNonNeg(vals.returnLoss);
    const compCost = compCogs + compPkgLabor + compShip + compGwFee + compAds + compDiscount + compReturns;
    const rawCompProfit = compPrice - compCost;
    const rawCompMargin = compPrice > 0 ? (rawCompProfit / compPrice) * 100 : 0;
    return {
      compPrice,
      compCost,
      rawCompProfit,
      compProfit: Math.max(0, rawCompProfit),
      compMargin: Math.max(0, rawCompMargin),
    };
  }, []);

  // Live preview calculations inside the Edit Modal
  const modalLivePreview = useMemo(() => {
    const realData = getRealStorefrontForPeriod(selectedProduct, modalPeriod);
    const fallbackPrice = Math.max(0, parseFloat(modalMyPrice) || 0);
    const myPrice =
      realData.hasRealOrders && realData.avgSellingPrice !== null
        ? realData.avgSellingPrice
        : fallbackPrice;
    const myUnits = realData.hasRealOrders
      ? realData.unitsSold
      : Math.max(0, parseInt(modalMyUnits, 10) || 0);
    const myMetrics = computeMyModalMetrics({
      price: myPrice,
      cogs: modalMyCogs,
      pkg: modalMyPkg,
      labor: modalMyLabor,
      shipping: modalMyShipping,
      gwRate: modalMyGwRate,
      gwFixed: modalMyGwFixed,
      adSpend: modalMyAdSpend,
      discount: modalMyDiscount,
      returnRate: modalMyReturnRate,
      returnCost: modalMyReturnCost,
    });
    const {
      myGwRate,
      myGwFixed,
      myGwFee,
      myCogs,
      myPkg,
      myLabor,
      myShip,
      myAds,
      myDiscount,
      myReturns,
      myCost,
      rawMyProfit,
      myProfit,
      myMargin,
    } = myMetrics;
    const myRevenue = myPrice * myUnits;
    const myTotalCost = myCost * myUnits;
    const myTotalProfit = myProfit * myUnits;

    const compMonthly = Math.max(0, parseInt(modalCompUnits, 10) || 0);
    const compDaily = Math.max(0, parseInt(modalCompDailyUnits, 10) || 0);
    const compWeekly = Math.max(0, parseInt(modalCompWeeklyUnits, 10) || 0);
    const compYearly = Math.max(0, parseInt(modalCompYearlyUnits, 10) || 0);
    const compUnits =
      modalPeriod === "today" || modalPeriod === "yesterday"
        ? compDaily
        : modalPeriod === "7d"
          ? compWeekly
          : modalPeriod === "year" || modalPeriod === "all"
            ? compYearly
            : compMonthly;
    const compMetrics = computeCompModalMetrics({
      price: modalCompPrice,
      cogs: modalCompCogs,
      pkgLabor: modalCompPkgLabor,
      shipping: modalCompShipping,
      gatewayFee: modalCompGatewayFee,
      adSpend: modalCompAdSpend,
      discount: modalCompDiscount,
      returnLoss: modalCompReturnLoss,
    });
    const { compPrice, compCost, rawCompProfit, compProfit, compMargin } = compMetrics;
    const compRevenue = compPrice * compUnits;
    const compTotalCost = compCost * compUnits;
    const compTotalProfit = compProfit * compUnits;

    const revenueDiff = myRevenue - compRevenue;
    const costDiff = myTotalCost - compTotalCost;
    const profitDiff = myTotalProfit - compTotalProfit;
    const unitProfitDiff = myProfit - compProfit;
    const matchRevImpact = (compPrice - myPrice) * myUnits;
    const matchGwFee = compPrice > 0 ? compPrice * myGwRate + myGwFixed : 0;
    const matchNewUnitProfit = Math.max(0, compPrice - (myCogs + myPkg + myLabor + myShip + matchGwFee + myAds + myDiscount + myReturns));
    const matchProfitImpact = (matchNewUnitProfit - myProfit) * myUnits;

    return {
      hasRealOrders: realData.hasRealOrders,
      myPrice,
      myUnits,
      myGwFee,
      myReturns,
      myCost,
      myTotalCost,
      rawMyProfit,
      myProfit,
      myMargin,
      myRevenue,
      myTotalProfit,
      compUnits,
      compCost,
      compTotalCost,
      rawCompProfit,
      compProfit,
      compMargin,
      compRevenue,
      compTotalProfit,
      revenueDiff,
      costDiff,
      profitDiff,
      unitProfitDiff,
      matchRevImpact,
      matchProfitImpact,
    };
  }, [
    selectedProduct, modalPeriod, getRealStorefrontForPeriod, computeMyModalMetrics, computeCompModalMetrics,
    modalMyPrice, modalMyUnits, modalMyCogs, modalMyPkg, modalMyLabor, modalMyShipping,
    modalMyGwRate, modalMyGwFixed, modalMyAdSpend, modalMyDiscount, modalMyReturnRate, modalMyReturnCost,
    modalCompPrice, modalCompUnits, modalCompDailyUnits, modalCompWeeklyUnits, modalCompYearlyUnits,
    modalCompCogs, modalCompPkgLabor, modalCompShipping,
    modalCompGatewayFee, modalCompAdSpend, modalCompDiscount, modalCompReturnLoss,
  ]);

  const handleMyModalInputChange = (field, value, setter) => {
    if (value !== "") {
      const currentVals = {
        price: modalLivePreview.myPrice,
        cogs: modalMyCogs,
        pkg: modalMyPkg,
        labor: modalMyLabor,
        shipping: modalMyShipping,
        gwRate: modalMyGwRate,
        gwFixed: modalMyGwFixed,
        adSpend: modalMyAdSpend,
        discount: modalMyDiscount,
        returnRate: modalMyReturnRate,
        returnCost: modalMyReturnCost,
      };
      const currentMetrics = computeMyModalMetrics(currentVals);
      const nextMetrics = computeMyModalMetrics({ ...currentVals, [field]: value });
      const oldNum = parseFloat(currentVals[field]) || 0;
      const newNum = parseFloat(value) || 0;

      if (nextMetrics.rawMyProfit < 0 && (currentMetrics.rawMyProfit >= 0 || newNum > oldNum)) {
        setModalMyErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.rawMyProfit >= 0) {
        setModalMyErrors({});
      } else {
        setModalMyErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setModalMyErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    setter(value);
  };

  const handleCompModalInputChange = (field, value, setter) => {
    if (value !== "") {
      const currentVals = {
        price: modalCompPrice,
        cogs: modalCompCogs,
        pkgLabor: modalCompPkgLabor,
        shipping: modalCompShipping,
        gatewayFee: modalCompGatewayFee,
        adSpend: modalCompAdSpend,
        discount: modalCompDiscount,
        returnLoss: modalCompReturnLoss,
      };
      const currentMetrics = computeCompModalMetrics(currentVals);
      const nextMetrics = computeCompModalMetrics({ ...currentVals, [field]: value });
      const oldNum = parseFloat(currentVals[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "price" ? newNum < oldNum : newNum > oldNum;

      if (
        field !== "price" &&
        nextMetrics.rawCompProfit < 0 &&
        (currentMetrics.rawCompProfit >= 0 || worsensProfit)
      ) {
        setModalCompErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.rawCompProfit >= 0) {
        setModalCompErrors({});
      } else if (field === "price") {
        setModalCompErrors((prev) => ({
          ...prev,
          price: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
      } else {
        setModalCompErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setModalCompErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    setter(value);
  };

  const handleCompUnitsInputChange = (value, setter) => {
    const raw = String(value ?? "");
    if (raw === "") {
      setter("");
      return;
    }
    if (!/^\d+$/.test(raw)) return;
    const num = parseInt(raw, 10);
    if (num > 5000) return;
    setter(String(num));
  };

  const handleOpenEditModal = (prod) => {
    const comp = prod.competitor || {};
    const myEco = getMerchantEconomics(prod);
    const compEco = getCompetitorEconomics(prod);

    setModalPeriod(["today", "yesterday", "7d", "30d", "year"].includes(orderPeriod) ? orderPeriod : "30d");

    // Populate Merchant Own Store fields
    setModalMyPrice(String(myEco.price.toFixed(2)));
    setModalMyUnits(String(myEco.units));
    setModalMyCogs(String(myEco.cogs.toFixed(2)));
    setModalMyPkg(String(myEco.pkg.toFixed(2)));
    setModalMyLabor(String(myEco.labor.toFixed(2)));
    setModalMyShipping(String(myEco.ship.toFixed(2)));
    setModalMyGwRate(String((myEco.gwRate * 100).toFixed(2)));
    setModalMyGwFixed(String(myEco.gwFixed.toFixed(2)));
    setModalMyAdSpend(String(myEco.ads.toFixed(2)));
    setModalMyDiscount(String(myEco.discount.toFixed(2)));
    setModalMyReturnRate(String((myEco.retRate * 100).toFixed(1)));
    setModalMyReturnCost(String(myEco.retCost.toFixed(2)));

    // Populate Competitor Store fields
    setModalCompStoreName(comp.storeName || "Competitor Store");
    setModalCompPrice(String((compEco.price || prod.salePrice || 0).toFixed(2)));
    const baseMonthly = Math.min(5000, Math.max(0, Math.trunc(Number(comp.monthlyUnits ?? prod.monthlyUnits ?? 100) || 0)));
    const clampUnits = (v) => String(Math.min(5000, Math.max(0, Math.trunc(Number(v) || 0))));
    setModalCompDailyUnits(clampUnits(comp.dailyUnits ?? Math.round(baseMonthly / 30)));
    setModalCompWeeklyUnits(clampUnits(comp.weeklyUnits ?? Math.round(baseMonthly / 4.33)));
    setModalCompUnits(clampUnits(baseMonthly));
    setModalCompYearlyUnits(clampUnits(comp.yearlyUnits ?? baseMonthly * 12));
    setModalCompCogs(String(compEco.cogs.toFixed(2)));
    setModalCompPkgLabor(String(compEco.pkgLabor.toFixed(2)));
    setModalCompShipping(String(compEco.ship.toFixed(2)));
    setModalCompGatewayFee(String(compEco.gwFee.toFixed(2)));
    setModalCompAdSpend(String(compEco.ads.toFixed(2)));
    setModalCompDiscount(String(compEco.discount.toFixed(2)));
    setModalCompReturnLoss(String(compEco.returns.toFixed(2)));

    setModalMyErrors({});
    setModalCompErrors({});
    setSelectedProductId(prod.entryKey || prod.productId);
    setIsEditModalOpen(true);
  };

  const handleSaveCompetitorQuick = () => {
    if (!selectedProduct) return;
    if (modalLivePreview.rawMyProfit < 0) {
      setModalMyErrors((prev) => ({
        ...prev,
        cogs: "Not a valid value: total costs exceed selling price and would cause negative profit.",
      }));
      return;
    }
    if (modalLivePreview.rawCompProfit < 0) {
      setModalCompErrors((prev) => ({
        ...prev,
        price: "Not a valid value: total costs exceed selling price and would cause negative profit.",
      }));
      return;
    }
    fetcher.submit(
      {
        intent: "update_both_economics",
        productId: selectedProduct.productId,
        competitorId: selectedProduct.competitorId || selectedProduct.competitor?.competitorId || "",
        // Merchant own store
        mySalePrice: modalMyPrice,
        myUnits: modalMyUnits,
        myCogs: modalMyCogs,
        myPackagingCost: modalMyPkg,
        myHandlingLabor: modalMyLabor,
        myShippingCost: modalMyShipping,
        myGatewayRate: String((parseFloat(modalMyGwRate) || 0) / 100),
        myGatewayFixed: modalMyGwFixed,
        myAdSpendPerUnit: modalMyAdSpend,
        myDiscountPerUnit: modalMyDiscount,
        myReturnRate: String((parseFloat(modalMyReturnRate) || 0) / 100),
        myReturnCostPerUnit: modalMyReturnCost,
        // Competitor store
        storeName: modalCompStoreName,
        salePrice: modalCompPrice,
        compDailyUnits: modalCompDailyUnits,
        compWeeklyUnits: modalCompWeeklyUnits,
        compUnits: modalCompUnits,
        compYearlyUnits: modalCompYearlyUnits,
        cogs: modalCompCogs,
        pkgLabor: modalCompPkgLabor,
        shippingCost: modalCompShipping,
        gatewayFee: modalCompGatewayFee,
        adSpendPerUnit: modalCompAdSpend,
        compDiscountPerUnit: modalCompDiscount,
        returnLoss: modalCompReturnLoss,
      },
      { method: "POST" }
    );
    if (typeof window !== "undefined" && window.shopify?.toast?.show) {
      window.shopify.toast.show("Your store & competitor economics updated");
    }
    if (modalPeriod && modalPeriod !== orderPeriod) {
      handleOrderPeriodChange(modalPeriod);
    }
    setIsEditModalOpen(false);
  };

  // Helper to calculate exact merchant loaded economics using REAL storefront orders for the active period
  const getMerchantEconomics = useCallback((p) => {
    const eco = calculateMerchantEconomics(p, { hiddenCostSummary });
    const stripGid = (v) => {
      const s = String(v || "").trim();
      const m = s.match(/\/(\d+)$/);
      return m ? m[1] : s;
    };
    const pid = stripGid(p?.productId);
    const vid = stripGid(p?.variantId);
    const realProd =
      (pid && vid ? realOrderProductMap.get(`${pid}::${vid}`) : null) ||
      (pid ? realOrderProductMap.get(`${pid}::`) : null) ||
      null;

    const hasRealOrderSync = Boolean(realTimeProfit?.totalSyncedOrdersInStore > 0);
    const units = hasRealOrderSync
      ? Math.max(0, Number(realProd?.unitsSold || 0))
      : Math.max(0, Number(p?.monthlyUnits ?? p?.unitsSold ?? 100) || 0);

    const revenue =
      hasRealOrderSync && realProd?.unitsSold > 0
        ? Number(realProd?.netSales || 0)
        : eco.salePrice * units;

    const totalCostTotal = eco.totalCost * units;

    const totalProfit =
      hasRealOrderSync && realProd?.unitsSold > 0
        ? Number((revenue - totalCostTotal).toFixed(2))
        : eco.netProfit * units;

    const effectivePrice =
      hasRealOrderSync && realProd?.unitsSold > 0
        ? Number(realProd.avgSellingPrice || eco.salePrice)
        : eco.salePrice;

    const unitNetProfit =
      units > 0 ? Number((totalProfit / units).toFixed(2)) : eco.netProfit;
    const effectiveNetMargin =
      revenue > 0 ? Number(((totalProfit / revenue) * 100).toFixed(1)) : eco.netMarginPercent;

    return {
      isRealOrderData: hasRealOrderSync,
      price: effectivePrice,
      units,
      revenue: Number(revenue.toFixed(2)),
      totalCostTotal: Number(totalCostTotal.toFixed(2)),
      totalProfit: Number(totalProfit.toFixed(2)),
      cogs: eco.cogs,
      pkg: eco.packagingCost,
      labor: eco.handlingLabor,
      pkgLabor: eco.pkgLabor,
      ship: eco.shippingCost,
      gwRate: eco.gatewayRate,
      gwFixed: eco.gatewayFixed,
      gwFee: eco.gatewayFee,
      ads: eco.adSpendPerUnit,
      discount: eco.discountPerUnit,
      retRate: eco.returnRate,
      retCost: eco.returnCost,
      returns: eco.returnLoss,
      totalDeliveredCost: eco.totalCost,
      netProfit: unitNetProfit,
      netMargin: effectiveNetMargin,
    };
  }, [hiddenCostSummary, realOrderProductMap, realTimeProfit]);

  // Helper to calculate exact competitor economics matching Smart Pricing Advisor & AI Profit Calculator
  const getCompetitorEconomics = useCallback((p) => {
    const comp = p?.competitor || {};
    const merchantSalePrice = Math.max(0, parseFloat(p?.salePrice) || 0);
    const merchantCogs = Math.max(0, parseFloat(p?.cogs) || 0);

    // 1. Competitor Price (matching Smart Pricing Advisor fallback)
    const price =
      (comp.salePrice !== undefined && comp.salePrice !== null && parseFloat(comp.salePrice) > 0
        ? parseFloat(comp.salePrice)
        : null) ??
      (p?.competitorPrice > 0 ? parseFloat(p.competitorPrice) : null) ??
      (merchantSalePrice > 0 ? Number((merchantSalePrice * 1.05).toFixed(2)) : 0);

    // 2. Base itemized deductions
    const cogs = Math.max(0, parseFloat(comp.cogs) || 0);
    const ship = Math.max(0, parseFloat(comp.shippingCost) || 0);
    const ads = Math.max(0, parseFloat(comp.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(comp.discountPerUnit) || 0);
    const returns = Math.max(0, parseFloat(comp.returnLoss ?? comp.returnCostPerUnit) || 0);
    const explicitPkgLabor = Math.max(0, parseFloat(comp.pkgLabor || ((comp.packagingCost || 0) + (comp.handlingLabor || 0))) || 0);
    const explicitGwFee = Math.max(0, parseFloat(comp.gatewayFee) || 0);

    // 3. Total Deductions / Delivered Cost (exactly matching Smart Pricing Advisor)
    const itemizedSum = cogs + explicitPkgLabor + ship + explicitGwFee + ads + discount + returns;
    const savedTotalDeductions =
      comp.totalDeductions !== undefined && comp.totalDeductions !== null && parseFloat(comp.totalDeductions) > 0
        ? parseFloat(comp.totalDeductions)
        : comp.totalDeliveredCost !== undefined && comp.totalDeliveredCost !== null && parseFloat(comp.totalDeliveredCost) > 0
          ? parseFloat(comp.totalDeliveredCost)
          : null;

    const totalDeliveredCost =
      savedTotalDeductions !== null
        ? savedTotalDeductions
        : itemizedSum > 0
          ? itemizedSum
          : Number((merchantCogs + 8.50).toFixed(2));

    // 4. Net Profit & Margin (synced with Profit Leakage Detector Competitor Store)
    const compEco = calculateCompetitorEconomics(
      { ...comp, competitorId: p?.competitorId || comp?.competitorId || "comp-primary", salePrice: price },
      p,
      { hiddenCostSummary }
    );
    const hasLeakageOverride = compEco.leakageDeductionTotal > 0;
    let netProfit;
    if (!hasLeakageOverride && comp.netProfit !== undefined && comp.netProfit !== null && !isNaN(parseFloat(comp.netProfit))) {
      netProfit = parseFloat(comp.netProfit);
    } else {
      netProfit = compEco.netProfit;
    }

    // 5. Net Margin Percent
    let netMargin;
    if (!hasLeakageOverride && comp.netMarginPercent !== undefined && comp.netMarginPercent !== null && !isNaN(parseFloat(comp.netMarginPercent))) {
      netMargin = parseFloat(comp.netMarginPercent);
    } else {
      netMargin = compEco.netMarginPercent;
    }

    const effectiveTotalDeliveredCost = hasLeakageOverride ? compEco.totalCost : totalDeliveredCost;

    // 6. Harmonize itemized overhead breakdown to match totalDeliveredCost
    let pkgLabor = explicitPkgLabor;
    let gwFee = explicitGwFee;
    let resolvedReturns = returns;
    let resolvedShip = ship;

    const remainder = totalDeliveredCost - (cogs + ads + discount);
    if (remainder > 0 && pkgLabor === 0 && gwFee === 0 && resolvedShip === 0 && resolvedReturns === 0) {
      // When competitor deductions were estimated via loaded cost fallback (e.g. cogs + 8.50)
      pkgLabor = 3.00;
      resolvedShip = 2.50;
      gwFee = price > 0 ? Number(((price * 0.029) + 0.30).toFixed(2)) : 2.00;
      resolvedReturns = Math.max(0, Number((remainder - (pkgLabor + resolvedShip + gwFee)).toFixed(2)));
    } else if (savedTotalDeductions !== null && Math.abs(savedTotalDeductions - itemizedSum) > 0.01) {
      const unallocated = savedTotalDeductions - (cogs + ship + ads + discount + returns);
      if (unallocated > 0) {
        if (pkgLabor === 0) pkgLabor = Math.min(unallocated, 3.00);
        const remainingUnallocated = unallocated - pkgLabor;
        if (gwFee === 0 && remainingUnallocated > 0) gwFee = Number(remainingUnallocated.toFixed(2));
      }
    }

    const previousPrice = Number(comp.previousSalePrice || 0);
    const priceChangeDollar = previousPrice > 0 ? Number((price - previousPrice).toFixed(2)) : 0;
    const priceChangePercent = previousPrice > 0 ? Number((((price - previousPrice) / previousPrice) * 100).toFixed(1)) : 0;

    const baseMonthly = Math.max(0, Number(comp.monthlyUnits ?? p?.monthlyUnits ?? 100) || 0);
    const compUnits =
      orderPeriod === "today" || orderPeriod === "yesterday"
        ? Math.max(0, Number(comp.dailyUnits ?? Math.round(baseMonthly / 30)) || 0)
        : orderPeriod === "7d"
          ? Math.max(0, Number(comp.weeklyUnits ?? Math.round(baseMonthly / 4.33)) || 0)
          : orderPeriod === "90d"
            ? Math.round(baseMonthly * 3)
            : orderPeriod === "year" || orderPeriod === "all"
              ? Math.max(0, Number(comp.yearlyUnits ?? baseMonthly * 12) || 0)
              : baseMonthly;
    const compRevenue = price * compUnits;
    const compTotalCostTotal = effectiveTotalDeliveredCost * compUnits;
    const compTotalProfit = netProfit * compUnits;

    return {
      storeName: comp.storeName || "Competitor Store",
      title: comp.title || p?.title || "Matched item",
      price: Number(price.toFixed(2)),
      units: compUnits,
      revenue: Number(compRevenue.toFixed(2)),
      totalCostTotal: Number(compTotalCostTotal.toFixed(2)),
      totalProfit: Number(compTotalProfit.toFixed(2)),
      previousPrice: Number(previousPrice.toFixed(2)),
      priceChangeDollar,
      priceChangePercent,
      lastPriceChangeAt: comp.lastPriceChangeAt || "",
      priceHistory: Array.isArray(comp.priceHistory) ? comp.priceHistory : [],
      cogs: Number(cogs.toFixed(2)),
      pkg: comp.packagingCost ? Number(parseFloat(comp.packagingCost).toFixed(2)) : 0,
      labor: comp.handlingLabor ? Number(parseFloat(comp.handlingLabor).toFixed(2)) : 0,
      pkgLabor: Number(pkgLabor.toFixed(2)),
      ship: Number(resolvedShip.toFixed(2)),
      gwFee: Number(gwFee.toFixed(2)),
      ads: Number(ads.toFixed(2)),
      discount: Number(discount.toFixed(2)),
      returns: Number(resolvedReturns.toFixed(2)),
      totalDeliveredCost: Number(effectiveTotalDeliveredCost.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMargin: Number(netMargin.toFixed(1)),
    };
  }, [orderPeriod, hiddenCostSummary]);

  // Executive KPI Metrics computed from Competitor Store Calculations
  const metrics = useMemo(() => {
    let underMarket = 0; // Your price < Competitor price (Opportunity)
    let atMarket = 0; // Within 1.5%
    let aboveMarket = 0; // Your price > Competitor price (Volume risk)
    let profitEdgeCount = 0; // Your profit > Competitor profit
    let marginDeficitCount = 0; // Competitor margin > Your margin
    let totalMyRevenue = 0;
    let totalCompRevenue = 0;
    let totalMyProfit = 0;
    let totalCompProfit = 0;
    let totalPricingOpportunity = 0;

    competitorProducts.forEach((p) => {
      const myEco = getMerchantEconomics(p);
      const compEco = getCompetitorEconomics(p);
      const myPrice = myEco.price;
      const compPrice = compEco.price;
      const myProfit = myEco.netProfit;
      const compProfit = compEco.netProfit;
      const myMargin = myEco.netMargin;
      const compMargin = compEco.netMargin;

      totalMyRevenue += myEco.revenue;
      totalCompRevenue += compEco.revenue;
      totalMyProfit += myEco.totalProfit;
      totalCompProfit += compEco.totalProfit;

      const priceDiff = myPrice - compPrice;
      const priceDiffPct = compPrice > 0 ? (priceDiff / compPrice) * 100 : 0;

      if (priceDiffPct < -1.5) {
        underMarket++;
        const safeRaise = Math.max(0, (compPrice - myPrice) * 0.75);
        totalPricingOpportunity += safeRaise * (1 - myEco.gwRate) * myEco.units;
      } else if (priceDiffPct > 1.5) {
        aboveMarket++;
      } else {
        atMarket++;
      }

      if (myProfit > compProfit) {
        profitEdgeCount++;
      }
      if (compMargin > myMargin) {
        marginDeficitCount++;
      }
    });

    return {
      totalCompetitorProducts: competitorProducts.length,
      totalSavedProducts: savedProfiles.length,
      underMarket,
      atMarket,
      aboveMarket,
      profitEdgeCount,
      marginDeficitCount,
      totalMyRevenue: Number(totalMyRevenue.toFixed(2)),
      totalCompRevenue: Number(totalCompRevenue.toFixed(2)),
      totalRevenueGap: Number((totalMyRevenue - totalCompRevenue).toFixed(2)),
      totalMyProfit: Number(totalMyProfit.toFixed(2)),
      totalCompProfit: Number(totalCompProfit.toFixed(2)),
      totalProfitGap: Number((totalMyProfit - totalCompProfit).toFixed(2)),
      totalPricingOpportunity: Number(totalPricingOpportunity.toFixed(2)),
    };
  }, [competitorProducts, savedProfiles, getMerchantEconomics, getCompetitorEconomics]);

  // Filtered rows for the Competitor Comparison Table
  const filteredRows = useMemo(() => {
    return competitorProducts.filter((p) => {
      const myEco = getMerchantEconomics(p);
      const compEco = getCompetitorEconomics(p);
      const myPrice = myEco.price;
      const compPrice = compEco.price;
      const myProfit = myEco.netProfit;
      const compProfit = compEco.netProfit;
      const compStore = compEco.storeName;

      // Search match
      const term = searchQuery.toLowerCase();
      const matchesSearch =
        !term ||
        (p.title && p.title.toLowerCase().includes(term)) ||
        (p.sku && p.sku.toLowerCase().includes(term)) ||
        compStore.toLowerCase().includes(term);

      if (!matchesSearch) return false;

      // Position filter
      const priceDiffPct = compPrice > 0 ? ((myPrice - compPrice) / compPrice) * 100 : 0;
      if (positionFilter === "under_market" && priceDiffPct >= -1.5) return false;
      if (positionFilter === "at_market" && (priceDiffPct < -1.5 || priceDiffPct > 1.5)) return false;
      if (positionFilter === "above_market" && priceDiffPct <= 1.5) return false;

      // Profit edge filter
      if (profitFilter === "profit_edge" && myProfit <= compProfit) return false;
      if (profitFilter === "competitor_edge" && compProfit <= myProfit) return false;

      return true;
    });
  }, [competitorProducts, searchQuery, positionFilter, profitFilter, getMerchantEconomics, getCompetitorEconomics]);

  const {
    page: rowsPage,
    setPage: setRowsPage,
    totalPages: rowsTotalPages,
    paginatedItems: paginatedRows,
    totalItems: rowsTotalItems,
  } = usePagination(filteredRows);

  // Calculations for currently selected product deep-dive (Loaded Economics)
  const selectedDeepDive = useMemo(() => {
    if (!selectedProduct) return null;

    const myEco = getMerchantEconomics(selectedProduct);
    const compEco = getCompetitorEconomics(selectedProduct);

    const priceGapDollar = myEco.price - compEco.price;
    const priceGapPercent = compEco.price > 0 ? (priceGapDollar / compEco.price) * 100 : 0;
    const unitsDiff = myEco.units - compEco.units;
    const revenueDiff = myEco.revenue - compEco.revenue;
    const revenueDiffPercent = compEco.revenue > 0 ? (revenueDiff / compEco.revenue) * 100 : 0;
    const totalProfitDiff = myEco.totalProfit - compEco.totalProfit;
    const totalProfitDiffPercent = compEco.totalProfit !== 0 ? (totalProfitDiff / Math.abs(compEco.totalProfit)) * 100 : 0;
    const cogsDiff = myEco.cogs - compEco.cogs;
    const pkgLaborDiff = myEco.pkgLabor - compEco.pkgLabor;
    const shippingDiff = myEco.ship - compEco.ship;
    const gatewayDiff = myEco.gwFee - compEco.gwFee;
    const adSpendDiff = myEco.ads - compEco.ads;
    const discountDiff = myEco.discount - compEco.discount;
    const returnsDiff = myEco.returns - compEco.returns;
    const totalCostDiff = myEco.totalDeliveredCost - compEco.totalDeliveredCost;
    const totalCostTotalDiff = myEco.totalCostTotal - compEco.totalCostTotal;
    const profitEdgeDollar = myEco.netProfit - compEco.netProfit;
    const marginGapPercent = myEco.netMargin - compEco.netMargin;

    // What-If Impact for Us: If we match Competitor's price at our current volume
    const matchGwFee = compEco.price > 0 ? (compEco.price * myEco.gwRate) + myEco.gwFixed : 0;
    const matchNonGwCosts = myEco.cogs + myEco.pkgLabor + myEco.ship + myEco.ads + myEco.discount + myEco.returns;
    const priceMatchUnitProfit = compEco.price - (matchNonGwCosts + matchGwFee);
    const priceMatchMargin = compEco.price > 0 ? (priceMatchUnitProfit / compEco.price) * 100 : 0;
    const priceMatchRevenue = compEco.price * myEco.units;
    const priceMatchTotalProfit = priceMatchUnitProfit * myEco.units;
    const priceMatchRevenueImpact = priceMatchRevenue - myEco.revenue;
    const priceMatchProfitImpact = priceMatchTotalProfit - myEco.totalProfit;

    // Safe 75% gap capture (if under-market)
    const safeCapturePrice = priceGapDollar < 0
      ? Number((myEco.price + Math.abs(priceGapDollar) * 0.75).toFixed(2))
      : myEco.price;
    const safeGwFee = safeCapturePrice > 0 ? (safeCapturePrice * myEco.gwRate) + myEco.gwFixed : 0;
    const safeUnitProfit = safeCapturePrice - (matchNonGwCosts + safeGwFee);
    const safeRevenueImpact = (safeCapturePrice - myEco.price) * myEco.units;
    const safeProfitImpact = (safeUnitProfit - myEco.netProfit) * myEco.units;

    return {
      myEco,
      compEco,
      myPrice: myEco.price,
      myUnits: myEco.units,
      myRevenue: myEco.revenue,
      myTotalCostTotal: myEco.totalCostTotal,
      myTotalProfit: myEco.totalProfit,
      myCogs: myEco.cogs,
      myPkgLabor: myEco.pkgLabor,
      myShipping: myEco.ship,
      myGateway: myEco.gwFee,
      myAdSpend: myEco.ads,
      myDiscount: myEco.discount,
      myReturns: myEco.returns,
      myTotalCost: myEco.totalDeliveredCost,
      myProfit: myEco.netProfit,
      myMargin: myEco.netMargin,
      compStore: compEco.storeName,
      compPrice: compEco.price,
      compUnits: compEco.units,
      compRevenue: compEco.revenue,
      compTotalCostTotal: compEco.totalCostTotal,
      compTotalProfit: compEco.totalProfit,
      compCogs: compEco.cogs,
      compPkgLabor: compEco.pkgLabor,
      compShipping: compEco.ship,
      compGateway: compEco.gwFee,
      compAdSpend: compEco.ads,
      compDiscount: compEco.discount,
      compReturns: compEco.returns,
      compTotalCost: compEco.totalDeliveredCost,
      compProfit: compEco.netProfit,
      compMargin: compEco.netMargin,
      priceGapDollar,
      priceGapPercent,
      unitsDiff,
      revenueDiff,
      revenueDiffPercent,
      totalProfitDiff,
      totalProfitDiffPercent,
      cogsDiff,
      pkgLaborDiff,
      shippingDiff,
      gatewayDiff,
      adSpendDiff,
      discountDiff,
      returnsDiff,
      totalCostDiff,
      totalCostTotalDiff,
      profitEdgeDollar,
      marginGapPercent,
      priceMatchUnitProfit,
      priceMatchMargin,
      priceMatchRevenue,
      priceMatchTotalProfit,
      priceMatchRevenueImpact,
      priceMatchProfitImpact,
      safeCapturePrice,
      safeRevenueImpact,
      safeProfitImpact,
    };
  }, [selectedProduct, getMerchantEconomics, getCompetitorEconomics]);

  return (
    <Page
      title="Competitor Price Intelligence"
      subtitle="Tracks competitor product prices and price changes - so pricing decisions account for the market, not only internal cost."
      primaryAction={{
        content: "Open AI Profit Calculator",
        icon: ArrowRightIcon,
        onAction: () => navigate("/app"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Open Smart Pricing Advisor",
          onAction: () => navigate("/app/smart-pricing-advisor"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Competitor Price Intelligence..."
            description="Fetching competitor product prices, margin advantages, and market positioning."
          />
        ) : (
          <PlanLockOverlay
            isLocked={planLimits.lockCompetitorIntelPage}
            title="Competitor Price Intelligence Locked"
            description="Competitor Price Intelligence requires Essential or Professional plan. Upgrade to unlock."
          >
            <>
              <BlockStack gap="500">
                {/* Doc Workflow Callout Banner */}
                <Banner
                  title="Market Price Intelligence & Cost Flooring (Doc Module Reference B.4)"
                  tone="info"
                >
                  <Text as="p" variant="bodyMd">
                    Competitor Price Intelligence uses your saved <strong>Competitor Store Calculations</strong> from the AI Profit Calculator
                    to evaluate what rival stores are charging and compare your real net profits head-to-head.
                    This gives the <strong>Smart Pricing Advisor</strong> the market context needed to recommend pricing that satisfies
                    both internal margins and market competitiveness.
                  </Text>
                </Banner>

                {/* Revenue, Profit & Impact Summary Strip (Store vs Competitor) */}
                {competitorProducts.length > 0 && (
                  <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                    <Card padding="400">
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center" gap="100" wrap={false}>
                          <Box minWidth="0">
                            <Text as="h3" variant="headingSm" tone="subdued" truncate>
                              Your Store Revenue
                            </Text>
                          </Box>
                          <Badge tone="info">Your Store</Badge>
                        </InlineStack>
                        <Text as="p" variant="headingLg">
                          {fmtMoney(metrics.totalMyRevenue)}
                        </Text>
                        <Text as="p" variant="bodyXs" tone="subdued" truncate>
                          Net Profit: <strong>{fmtMoney(metrics.totalMyProfit)}</strong> ({metrics.totalCompetitorProducts} SKUs)
                        </Text>
                      </BlockStack>
                    </Card>

                    <Card padding="400">
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center" gap="100" wrap={false}>
                          <Box minWidth="0">
                            <Text as="h3" variant="headingSm" tone="subdued" truncate>
                              Competitor Revenue
                            </Text>
                          </Box>
                          <Badge tone="warning">Competitor</Badge>
                        </InlineStack>
                        <Text as="p" variant="headingLg">
                          {fmtMoney(metrics.totalCompRevenue)}
                        </Text>
                        <Text as="p" variant="bodyXs" tone="subdued" truncate>
                          Est. Profit: <strong>{fmtMoney(metrics.totalCompProfit)}</strong> at tracked volume
                        </Text>
                      </BlockStack>
                    </Card>

                    <Card padding="400">
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center" gap="100" wrap={false}>
                          <Box minWidth="0">
                            <Text as="h3" variant="headingSm" tone="subdued" truncate>
                              Revenue &amp; Profit Gap
                            </Text>
                          </Box>
                          <Badge tone={metrics.totalProfitGap >= 0 ? "success" : "critical"}>
                            {metrics.totalProfitGap >= 0 ? "Ahead" : "Behind"}
                          </Badge>
                        </InlineStack>
                        <Text
                          as="p"
                          variant="headingLg"
                          tone={metrics.totalRevenueGap >= 0 ? "success" : "critical"}
                        >
                          {fmtSignedMoney(metrics.totalRevenueGap)}
                        </Text>
                        <Text as="p" variant="bodyXs" tone="subdued" truncate>
                          Profit Gap: <strong>{fmtSignedMoney(metrics.totalProfitGap)}</strong> vs rival
                        </Text>
                      </BlockStack>
                    </Card>

                    <Card padding="400">
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center" gap="100" wrap={false}>
                          <Box minWidth="0">
                            <Text as="h3" variant="headingSm" tone="subdued" truncate>
                              Profit Opportunity
                            </Text>
                          </Box>
                          <Badge tone="success">Actionable</Badge>
                        </InlineStack>
                        <Text as="p" variant="headingLg" tone="success">
                          +{fmtMoney(metrics.totalPricingOpportunity)}
                        </Text>
                        <Text as="p" variant="bodyXs" tone="subdued" truncate>
                          Est. gain from under-market SKUs
                        </Text>
                      </BlockStack>
                    </Card>
                  </InlineGrid>
                )}

                {/* SECTION 1: HEAD-TO-HEAD COMPETITOR COMPARISON MATRIX (Based on Competitor Store Calculation) */}
                {competitorProducts.length > 0 && (
                  <Card padding="0">
                    <Box padding="400" borderBlockEndWidth="025" borderColor="border">
                      <InlineStack align="space-between" blockAlign="center" gap="400" wrap>
                        <BlockStack gap="050">
                          <Text as="h2" variant="headingMd">
                            Competitor Comparison Intelligence Matrix
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Showing {filteredRows.length} products saved in Competitor Store Calculation. Click any row to view the side-by-side deep dive.
                          </Text>
                        </BlockStack>

                        <Box width={mdUp ? "auto" : "100%"}>
                          <InlineStack gap="300" blockAlign="center" wrap>
                            <Box minWidth={mdUp ? "240px" : "100%"} maxWidth={mdUp ? "240px" : "100%"}>
                              <TextField
                                placeholder="Search title, SKU, or store..."
                                value={searchQuery}
                                onChange={setSearchQuery}
                                prefix={<Icon source={SearchIcon} />}
                                clearButton
                                onClearButtonClick={() => setSearchQuery("")}
                                autoComplete="off"
                              />
                            </Box>

                            <Box minWidth={mdUp ? "190px" : "100%"} maxWidth={mdUp ? "190px" : "100%"}>
                              <Select
                                label="Market Position"
                                labelHidden
                                options={[
                                  { label: "All Market Positions", value: "all" },
                                  { label: "Under Market (Cheaper)", value: "under_market" },
                                  { label: "Market Match (Within ±1.5%)", value: "at_market" },
                                  { label: "Above Market (Expensive)", value: "above_market" },
                                ]}
                                value={positionFilter}
                                onChange={setPositionFilter}
                              />
                            </Box>

                            <Box minWidth={mdUp ? "180px" : "100%"} maxWidth={mdUp ? "180px" : "100%"}>
                              <Select
                                label="Profit Edge"
                                labelHidden
                                options={[
                                  { label: "All Profit Edges", value: "all" },
                                  { label: "Your Profit Edge", value: "profit_edge" },
                                  { label: "Competitor Profit Edge", value: "competitor_edge" },
                                ]}
                                value={profitFilter}
                                onChange={setProfitFilter}
                              />
                            </Box>
                          </InlineStack>
                        </Box>
                      </InlineStack>
                    </Box>

                    {mdUp ? (
                      <IndexTable
                        resourceName={{ singular: "competitor product", plural: "competitor products" }}
                        itemCount={rowsTotalItems}
                        headings={[
                          { title: "Your Product" },
                          { title: "Competitor Store & Target" },
                          { title: "Your Price & Rev" },
                          { title: "Competitor Price & Rev" },
                          { title: "Price & Rev Gap" },
                          { title: "Market Position" },
                          { title: "Profit & Total Impact" },
                          { title: "Actions" },
                        ]}
                        selectable={false}
                      >
                        {paginatedRows.map((product, index) => {
                          const rowKey = product.entryKey || product.productId;
                          const isSelected = (selectedProduct?.entryKey || selectedProduct?.productId) === rowKey;
                          const myEco = getMerchantEconomics(product);
                          const compEco = getCompetitorEconomics(product);
                          const comp = product.competitor || {};
                          const myPrice = myEco.price;
                          const compPrice = compEco.price;
                          const myProfit = myEco.netProfit;
                          const compProfit = compEco.netProfit;

                          const priceGapDollar = myPrice - compPrice;
                          const priceGapPercent = compPrice > 0 ? (priceGapDollar / compPrice) * 100 : 0;
                          const profitEdge = myProfit - compProfit;

                          return (
                            <IndexTable.Row
                              id={rowKey}
                              key={rowKey || index}
                              position={index}
                              selected={isSelected}
                            >
                              <IndexTable.Cell>
                                <Button
                                  variant="plain"
                                  textAlign="left"
                                  onClick={() => setSelectedProductId(rowKey)}
                                >
                                  <InlineStack gap="300" blockAlign="center" wrap={false}>
                                    <Thumbnail
                                      source={product.imageUrl || ProductIcon}
                                      alt={product.title}
                                      size="small"
                                    />
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        <Text as="span" variant="bodySm" fontWeight="bold">
                                          {product.title}
                                        </Text>
                                        {product.variantTitle && (
                                          <Badge tone="attention" size="small">
                                            {product.variantTitle}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        SKU: {product.sku || "N/A"}
                                      </Text>
                                    </BlockStack>
                                  </InlineStack>
                                </Button>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodySm" fontWeight="semibold">
                                    {compEco.storeName || comp.storeName || "Competitor"}
                                  </Text>
                                  <InlineStack gap="100" blockAlign="center" wrap>
                                    <Text as="span" variant="bodyXs" tone="subdued">
                                      {compEco.title || comp.title || "Matched Item"}
                                    </Text>
                                    {(compEco.variantTitle || comp.variantTitle || product.variantTitle) &&
                                      (compEco.variantTitle || comp.variantTitle || product.variantTitle) !== "Default Title" && (
                                        <Badge tone="attention" size="small">
                                          {compEco.variantTitle || comp.variantTitle || product.variantTitle}
                                        </Badge>
                                      )}
                                  </InlineStack>
                                </BlockStack>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodyMd" fontWeight="bold">
                                    ${myPrice.toFixed(2)}
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Rev: {fmtMoney(myEco.revenue)} ({myEco.units}u)
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                                    ${compPrice.toFixed(2)}
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Rev: {fmtMoney(compEco.revenue)} ({compEco.units}u)
                                  </Text>
                                  {compEco.previousPrice > 0 && compEco.priceChangeDollar !== 0 ? (
                                    <Text
                                      as="span"
                                      variant="bodyXs"
                                      tone={compEco.priceChangeDollar > 0 ? "success" : "critical"}
                                    >
                                      {compEco.priceChangeDollar > 0
                                        ? `↑ +$${compEco.priceChangeDollar.toFixed(2)} (+${compEco.priceChangePercent}%)`
                                        : `↓ -$${Math.abs(compEco.priceChangeDollar).toFixed(2)} (${compEco.priceChangePercent}%)`}
                                    </Text>
                                  ) : null}
                                </BlockStack>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Text
                                    as="span"
                                    variant="bodySm"
                                    fontWeight="bold"
                                    tone={priceGapDollar > 0 ? "critical" : priceGapDollar < 0 ? "success" : "subdued"}
                                  >
                                    {priceGapDollar > 0 ? `+$${priceGapDollar.toFixed(2)}` : priceGapDollar < 0 ? `-$${Math.abs(priceGapDollar).toFixed(2)}` : "$0.00"}{" "}
                                    ({priceGapPercent > 0 ? `+${priceGapPercent.toFixed(1)}%` : `${priceGapPercent.toFixed(1)}%`})
                                  </Text>
                                  <Text
                                    as="span"
                                    variant="bodyXs"
                                    tone={myEco.revenue - compEco.revenue >= 0 ? "success" : "critical"}
                                  >
                                    Rev Gap: {fmtSignedMoney(myEco.revenue - compEco.revenue)}
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                {priceGapPercent < -1.5 && (
                                  <Badge tone="success">Under Market (Opportunity)</Badge>
                                )}
                                {priceGapPercent >= -1.5 && priceGapPercent <= 1.5 && (
                                  <Badge tone="info">Market Match</Badge>
                                )}
                                {priceGapPercent > 1.5 && (
                                  <Badge tone="critical">Above Market (Risk)</Badge>
                                )}
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <BlockStack gap="050">
                                  <Badge tone={profitEdge >= 0 ? "success" : "warning"}>
                                    {profitEdge >= 0 ? `+Your Edge: +$${profitEdge.toFixed(2)}/u` : `-Rival Edge: -$${Math.abs(profitEdge).toFixed(2)}/u`}
                                  </Badge>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Total: {fmtMoney(myEco.totalProfit)} vs {fmtMoney(compEco.totalProfit)}
                                  </Text>
                                  <Text
                                    as="span"
                                    variant="bodyXs"
                                    fontWeight="semibold"
                                    tone={myEco.totalProfit - compEco.totalProfit >= 0 ? "success" : "critical"}
                                  >
                                    Impact: {fmtSignedMoney(myEco.totalProfit - compEco.totalProfit)}
                                  </Text>
                                </BlockStack>
                              </IndexTable.Cell>

                              <IndexTable.Cell>
                                <InlineStack gap="150" wrap={false}>
                                  <Button
                                    size="slim"
                                    variant={isSelected ? "primary" : "secondary"}
                                    onClick={() => setSelectedProductId(product.productId)}
                                  >
                                    {isSelected ? "Inspecting" : "Select"}
                                  </Button>
                                  <Button
                                    size="slim"
                                    icon={EditIcon}
                                    onClick={() => handleOpenEditModal(product)}
                                  />
                                  <Button
                                    size="slim"
                                    variant="plain"
                                    onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}&competitorPrice=${encodeURIComponent(compPrice.toFixed(2))}`)}
                                  >
                                    Optimize
                                  </Button>
                                </InlineStack>
                              </IndexTable.Cell>
                            </IndexTable.Row>
                          );
                        })}
                      </IndexTable>
                    ) : filteredRows.length > 0 ? (
                      <Box padding="400">
                        <BlockStack gap="300">
                          {paginatedRows.map((product, index) => {
                            const rowKey = product.entryKey || product.productId;
                            const isSelected = (selectedProduct?.entryKey || selectedProduct?.productId) === rowKey;
                            const myEco = getMerchantEconomics(product);
                            const compEco = getCompetitorEconomics(product);
                            const comp = product.competitor || {};
                            const myPrice = myEco.price;
                            const compPrice = compEco.price;
                            const myProfit = myEco.netProfit;
                            const compProfit = compEco.netProfit;

                            const priceGapDollar = myPrice - compPrice;
                            const priceGapPercent = compPrice > 0 ? (priceGapDollar / compPrice) * 100 : 0;
                            const profitEdge = myProfit - compProfit;

                            const handleCardSelect = () => setSelectedProductId(rowKey);
                            const handleCardKeyDown = (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handleCardSelect();
                              }
                            };

                            return (
                              <Box
                                key={`cpi-matrix-mobile-${rowKey || index}`}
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
                                    title="Tap to view the side-by-side deep dive"
                                  >
                                    <BlockStack gap="200">
                                      <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
                                        <InlineStack gap="200" blockAlign="center" wrap={false}>
                                          <Thumbnail
                                            source={product.imageUrl || ProductIcon}
                                            alt={product.title}
                                            size="small"
                                          />
                                          <BlockStack gap="050">
                                            <Text as="span" variant="bodyMd" fontWeight="bold">
                                              {product.title}
                                            </Text>
                                            <Text as="span" variant="bodyXs" tone="subdued">
                                              SKU: {product.sku || "N/A"}
                                            </Text>
                                          </BlockStack>
                                        </InlineStack>
                                        {isSelected && (
                                          <Badge tone="success" size="small">
                                            Inspecting
                                          </Badge>
                                        )}
                                      </InlineStack>

                                      <InlineStack gap="100" wrap>
                                        {product.variantTitle && (
                                          <Badge tone="attention" size="small">
                                            {product.variantTitle}
                                          </Badge>
                                        )}
                                        {priceGapPercent < -1.5 && (
                                          <Badge tone="success" size="small">
                                            Under Market (Opportunity)
                                          </Badge>
                                        )}
                                        {priceGapPercent >= -1.5 && priceGapPercent <= 1.5 && (
                                          <Badge tone="info" size="small">
                                            Market Match
                                          </Badge>
                                        )}
                                        {priceGapPercent > 1.5 && (
                                          <Badge tone="critical" size="small">
                                            Above Market (Risk)
                                          </Badge>
                                        )}
                                      </InlineStack>

                                      <Box
                                        background="bg-surface-secondary"
                                        borderRadius="200"
                                        padding="250"
                                      >
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Competitor Store &amp; Target
                                          </Text>
                                          <Text as="span" variant="bodySm" fontWeight="semibold">
                                            {compEco.storeName || comp.storeName || "Competitor"}
                                          </Text>
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            {compEco.title || comp.title || "Matched Item"}
                                          </Text>
                                        </BlockStack>
                                      </Box>

                                      <InlineGrid columns={2} gap="200">
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Your Price
                                          </Text>
                                          <Text as="span" variant="bodyMd" fontWeight="bold">
                                            ${myPrice.toFixed(2)}
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Competitor Price
                                          </Text>
                                          <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                                            ${compPrice.toFixed(2)}
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Price Gap ($ / %)
                                          </Text>
                                          <Text
                                            as="span"
                                            variant="bodySm"
                                            fontWeight="bold"
                                            tone={priceGapDollar > 0 ? "critical" : priceGapDollar < 0 ? "success" : "subdued"}
                                          >
                                            {priceGapDollar > 0 ? `+$${priceGapDollar.toFixed(2)}` : priceGapDollar < 0 ? `-$${Math.abs(priceGapDollar).toFixed(2)}` : "$0.00"}{" "}
                                            <Text as="span" variant="bodyXs" tone="subdued">
                                              ({priceGapPercent > 0 ? `+${priceGapPercent.toFixed(1)}%` : `${priceGapPercent.toFixed(1)}%`})
                                            </Text>
                                          </Text>
                                        </BlockStack>
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            Profit Edge Advantage
                                          </Text>
                                          <Box>
                                            <Badge tone={profitEdge >= 0 ? "success" : "warning"} size="small">
                                              {profitEdge >= 0 ? `+Your Edge: +$${profitEdge.toFixed(2)}` : `-Rival Edge: -$${Math.abs(profitEdge).toFixed(2)}`}
                                            </Badge>
                                          </Box>
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            You: ${myProfit.toFixed(2)} vs Rival: ${compProfit.toFixed(2)}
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
                                        variant={isSelected ? "primary" : "secondary"}
                                        onClick={handleCardSelect}
                                      >
                                        {isSelected ? "Inspecting" : "Select"}
                                      </Button>
                                      <Button
                                        size="slim"
                                        icon={EditIcon}
                                        onClick={() => handleOpenEditModal(product)}
                                      >
                                        Edit
                                      </Button>
                                    </InlineStack>
                                    <Button
                                      size="slim"
                                      variant="plain"
                                      onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}`)}
                                    >
                                      Optimize
                                    </Button>
                                  </InlineStack>
                                </BlockStack>
                              </Box>
                            );
                          })}
                        </BlockStack>
                      </Box>
                    ) : (
                      <Box padding="600">
                        <Text tone="subdued" alignment="center" as="p">
                          No competitor products match the current filters.
                        </Text>
                      </Box>
                    )}
                    <ListPagination
                      page={rowsPage}
                      totalPages={rowsTotalPages}
                      totalItems={rowsTotalItems}
                      onPageChange={setRowsPage}
                    />
                  </Card>
                )}

                {/* SECTION 2: INTERACTIVE SIDE-BY-SIDE DEEP DIVE PANEL (Selected Product) */}
                {selectedProduct && selectedDeepDive && (
                  <Card padding="500">
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <InlineStack gap="300" blockAlign="center">
                          <Thumbnail
                            source={selectedProduct.imageUrl || ProductIcon}
                            alt={selectedProduct.title}
                            size="medium"
                          />
                          <BlockStack gap="050">
                            <InlineStack gap="200" blockAlign="center" wrap>
                              <Text as="h2" variant="headingMd">
                                Head-to-Head Deep Dive: {selectedProduct.title}
                              </Text>
                              {selectedProduct.variantTitle && selectedProduct.variantTitle !== "Default Title" && (
                                <Badge tone="attention" size="small">
                                  {selectedProduct.variantTitle}
                                </Badge>
                              )}
                              <Badge tone="info">SKU: {selectedProduct.sku || "N/A"}</Badge>
                            </InlineStack>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Direct unit economics comparison between Your Store and {selectedDeepDive.compStore}
                            </Text>
                          </BlockStack>
                        </InlineStack>

                        <InlineStack gap="200" blockAlign="center" wrap>
                          {(() => {
                            const sameProdComps = competitorProducts.filter(
                              (cp) => cp.productId === selectedProduct.productId
                            );
                            if (sameProdComps.length <= 1) return null;
                            return (
                              <Box minWidth="220px">
                                <Select
                                  label="Switch Competitor Store"
                                  labelHidden
                                  options={sameProdComps.map((cp) => ({
                                    label: `${cp.competitor?.storeName || "Competitor"} ($${Number(cp.competitor?.salePrice || 0).toFixed(2)})`,
                                    value: cp.entryKey || cp.productId,
                                  }))}
                                  value={selectedProduct.entryKey || selectedProduct.productId}
                                  onChange={(val) => setSelectedProductId(val)}
                                />
                              </Box>
                            );
                          })()}
                          <Button
                            icon={EditIcon}
                            onClick={() => handleOpenEditModal(selectedProduct)}
                          >
                            Edit Your Store &amp; Competitor
                          </Button>
                          <Button
                            variant="primary"
                            icon={ArrowRightIcon}
                            onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(selectedProduct.sku || selectedProduct.productId)}&competitorPrice=${encodeURIComponent(selectedDeepDive.compPrice.toFixed(2))}`)}
                          >
                            Adjust Price in Smart Pricing Advisor
                          </Button>
                        </InlineStack>
                      </InlineStack>

                      {/* Smart Pricing Advisor Second Input: Cost + Margin Target vs Market Reality */}
                      {(() => {
                        const m = selectedDeepDive.myEco;
                        const c = selectedDeepDive.compEco;
                        const gwRate = Number(selectedProduct.paymentGatewayRate ?? 0.029);
                        const gwFixed = Number(selectedProduct.paymentGatewayFixed ?? 0.30);
                        const nonPriceCosts = m.cogs + m.pkgLabor + m.ship + m.ads + m.discount + m.returns;
                        const costTargetPrice = Number(((nonPriceCosts + gwFixed) / Math.max(0.05, 1 - gwRate - 0.25)).toFixed(2));
                        const marketSupportedPrice = c.price > 0
                          ? Number(Math.min(Math.max(costTargetPrice, m.price), c.price).toFixed(2))
                          : costTargetPrice;

                        return (
                          <Box background="bg-surface-info-subdued" padding="300" borderRadius="200" borderWidth="025" borderColor="border-info">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                              <BlockStack gap="050">
                                <Text as="span" variant="bodySm" fontWeight="bold" tone="info">
                                  Smart Pricing Advisor Market Input (Cost + Margin vs Market Ceiling)
                                </Text>
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  Internal 25% Margin Target Price: <strong>${costTargetPrice.toFixed(2)}</strong> &bull; Competitor Market Benchmark: <strong>${c.price.toFixed(2)}</strong>
                                  {c.previousPrice > 0 && c.priceChangeDollar !== 0 && (
                                    <> ({c.priceChangeDollar > 0 ? `+$${c.priceChangeDollar.toFixed(2)}` : `-$${Math.abs(c.priceChangeDollar).toFixed(2)}`} vs prev ${c.previousPrice.toFixed(2)})</>
                                  )}
                                </Text>
                              </BlockStack>
                              <Badge tone={costTargetPrice <= c.price ? "success" : "warning"}>
                                {costTargetPrice <= c.price
                                  ? `Market Supports $${costTargetPrice.toFixed(2)}`
                                  : `Market Ceiling: $${marketSupportedPrice.toFixed(2)}`}
                              </Badge>
                            </InlineStack>
                          </Box>
                        );
                      })()}

                      <Divider />

                      {/* Revenue, Profit & Impact Comparison Strip for Selected Product */}
                      <PlanLockOverlay
                        isLocked={planLimits.lockCompetitorDeepDiveSummary}
                        title="Deep Dive Summary Locked"
                        description="Head-to-Head Deep Dive summary metrics require Essential or Professional plan. Upgrade to unlock."
                      >
                        <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                          <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" minHeight="100%">
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="bold">
                                  YOUR STORE REVENUE &amp; PROFIT
                                </Text>
                                <Badge tone="info" size="small">{selectedDeepDive.myUnits} units</Badge>
                              </InlineStack>
                              <Text as="p" variant="headingLg">
                                {fmtMoney(selectedDeepDive.myRevenue)}
                              </Text>
                              <Divider />
                              <BlockStack gap="100">
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Total Costs</Text>
                                  <Text as="span" variant="bodyXs">{fmtMoney(selectedDeepDive.myTotalCostTotal)}</Text>
                                </InlineStack>
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Net Profit</Text>
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.myTotalProfit >= 0 ? "success" : "critical"}>
                                    {fmtMoney(selectedDeepDive.myTotalProfit)} ({selectedDeepDive.myMargin.toFixed(1)}%)
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>

                          <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" minHeight="100%">
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="bold">
                                  COMPETITOR REVENUE &amp; PROFIT
                                </Text>
                                <Badge tone="warning" size="small">{selectedDeepDive.compUnits} units</Badge>
                              </InlineStack>
                              <Text as="p" variant="headingLg">
                                {fmtMoney(selectedDeepDive.compRevenue)}
                              </Text>
                              <Divider />
                              <BlockStack gap="100">
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Est. Costs</Text>
                                  <Text as="span" variant="bodyXs">{fmtMoney(selectedDeepDive.compTotalCostTotal)}</Text>
                                </InlineStack>
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Est. Net Profit</Text>
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.compTotalProfit >= 0 ? "success" : "critical"}>
                                    {fmtMoney(selectedDeepDive.compTotalProfit)} ({selectedDeepDive.compMargin.toFixed(1)}%)
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>

                          <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" minHeight="100%">
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="bold">
                                  REVENUE &amp; PROFIT DIFFERENCE
                                </Text>
                                <Badge tone={selectedDeepDive.totalProfitDiff >= 0 ? "success" : "critical"} size="small">
                                  {selectedDeepDive.totalProfitDiff >= 0 ? "You Lead" : "Rival Leads"}
                                </Badge>
                              </InlineStack>
                              <Text as="p" variant="headingLg" tone={selectedDeepDive.revenueDiff >= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(selectedDeepDive.revenueDiff)}
                              </Text>
                              <Divider />
                              <BlockStack gap="100">
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Revenue Gap</Text>
                                  <Text as="span" variant="bodyXs" tone={selectedDeepDive.revenueDiff >= 0 ? "success" : "critical"}>
                                    {selectedDeepDive.revenueDiffPercent >= 0 ? "+" : ""}{selectedDeepDive.revenueDiffPercent.toFixed(1)}%
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Total Profit Diff</Text>
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.totalProfitDiff >= 0 ? "success" : "critical"}>
                                    {fmtSignedMoney(selectedDeepDive.totalProfitDiff)}
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>

                          <Box
                            padding="400"
                            background={selectedDeepDive.priceMatchProfitImpact >= 0 ? "bg-surface-success" : "bg-surface-warning"}
                            borderRadius="300"
                            borderWidth="025"
                            borderColor={selectedDeepDive.priceMatchProfitImpact >= 0 ? "border-success" : "border-warning"}
                            minHeight="100%"
                          >
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="bold">
                                  IMPACT IF MATCHING PRICE
                                </Text>
                                <Badge tone={selectedDeepDive.priceMatchProfitImpact >= 0 ? "success" : "critical"} size="small">
                                  @${selectedDeepDive.compPrice.toFixed(2)}
                                </Badge>
                              </InlineStack>
                              <Text as="p" variant="headingLg" tone={selectedDeepDive.priceMatchRevenueImpact >= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(selectedDeepDive.priceMatchRevenueImpact)}
                              </Text>
                              <Divider />
                              <BlockStack gap="100">
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Revenue Impact</Text>
                                  <Text as="span" variant="bodyXs" tone={selectedDeepDive.priceMatchRevenueImpact >= 0 ? "success" : "critical"}>
                                    {fmtSignedMoney(selectedDeepDive.priceMatchRevenueImpact)}
                                  </Text>
                                </InlineStack>
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Profit Impact</Text>
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.priceMatchProfitImpact >= 0 ? "success" : "critical"}>
                                    {fmtSignedMoney(selectedDeepDive.priceMatchProfitImpact)} ({selectedDeepDive.priceMatchMargin.toFixed(1)}%)
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                            </BlockStack>
                          </Box>
                        </InlineGrid>
                      </PlanLockOverlay>

                      {/* Storefront vs. Competitor Timeframe */}
                      <Card padding="400">
                        <BlockStack gap="300">
                          <InlineStack align="space-between" blockAlign="center" wrap>
                            <BlockStack gap="050">
                              <InlineStack gap="200" blockAlign="center">
                                <Text as="h2" variant="headingMd">
                                  Storefront vs. Competitor Timeframe: {periodLabel}
                                </Text>
                                <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                                  {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Real Orders Synced`}
                                </Badge>
                              </InlineStack>
                              <Text as="p" variant="bodySm" tone="subdued">
                                Your Store revenue, costs, and profit use real Shopify storefront units sold; Competitor numbers use the timeframe units you set via the Edit button.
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
                                  label="Timeframe"
                                  labelHidden
                                  options={[
                                    { label: "Daywise (Today)", value: "today", disabled: !planLimits.allowedPeriods.includes("today") },
                                    { label: "Yesterday", value: "yesterday", disabled: !planLimits.allowedPeriods.includes("yesterday") },
                                    { label: "Weekwise (7d)", value: "7d", disabled: !planLimits.allowedPeriods.includes("7d") },
                                    { label: "Monthwise (30d)", value: "30d", disabled: !planLimits.allowedPeriods.includes("30d") },
                                    { label: "Yearwise (Year)", value: "year", disabled: !planLimits.allowedPeriods.includes("year") },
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
                        </BlockStack>
                      </Card>

                      {/* Side-by-Side Economics Grid */}
                      <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                        {/* YOUR STORE ECONOMICS CARD */}
                        <Box
                          padding="400"
                          background="bg-surface-secondary"
                          borderRadius="300"
                          borderWidth="025"
                          borderColor="border"
                        >
                          <BlockStack gap="300">
                            <InlineStack align="space-between" blockAlign="center">
                              <InlineStack gap="150" blockAlign="center">
                                <Icon source={StoreIcon} tone="base" />
                                <Text as="h3" variant="headingSm">
                                  Your Store Economics
                                </Text>
                              </InlineStack>
                              <InlineStack gap="150" blockAlign="center">
                                <Badge tone="info">Live Profile</Badge>
                                <Button
                                  size="micro"
                                  icon={planLimits.lockCompetitorEditButton ? LockIcon : EditIcon}
                                  disabled={planLimits.lockCompetitorEditButton}
                                  onClick={() => handleOpenEditModal(selectedProduct)}
                                >
                                  Edit
                                </Button>
                              </InlineStack>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm">Selling Price</Text>
                              <Text as="span" variant="bodyMd" fontWeight="bold">
                                ${selectedDeepDive.myPrice.toFixed(2)}
                              </Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">{periodLabel} Volume / Units</Text>
                              <Text as="span" variant="bodySm" fontWeight="semibold">{selectedDeepDive.myUnits} units</Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" fontWeight="semibold">Gross Revenue Generated</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" tone="info">
                                {fmtMoney(selectedDeepDive.myRevenue)}
                              </Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Product Cost (COGS)</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myCogs * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myCogs.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Packaging &amp; Handling Labor</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myPkgLabor * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myPkgLabor.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Carrier Shipping Gap</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myShipping * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myShipping.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Payment Gateway Fee</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myGateway * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myGateway.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Ad Spend CAC</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myAdSpend * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myAdSpend.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Discount ({selectedDeepDive.myUnits}u)</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myDiscount * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myDiscount.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" tone="subdued">Amortized Return Loss</Text>
                              <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.myReturns * selectedDeepDive.myUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myReturns.toFixed(2)}/u)</Text></Text>
                            </InlineStack>

                            <Divider />

                            <InlineStack align="space-between">
                              <Text as="span" variant="bodySm" fontWeight="bold">Total Delivered Cost ({selectedDeepDive.myUnits}u)</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold">
                                {fmtMoney(selectedDeepDive.myTotalCostTotal)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.myTotalCost.toFixed(2)}/u)</Text>
                              </Text>
                            </InlineStack>

                            <Box padding="300" background="bg-surface" borderRadius="200">
                              <BlockStack gap="150">
                                <InlineStack align="space-between" blockAlign="center">
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodyXs" tone="subdued">YOUR NET PROFIT / UNIT</Text>
                                    <Text as="span" variant="headingMd" tone={selectedDeepDive.myProfit >= 0 ? "success" : "critical"}>
                                      ${selectedDeepDive.myProfit.toFixed(2)}
                                    </Text>
                                  </BlockStack>
                                  <BlockStack gap="050" align="end">
                                    <Text as="span" variant="bodyXs" tone="subdued">YOUR MARGIN</Text>
                                    <Badge tone={selectedDeepDive.myMargin >= 20 ? "success" : "warning"}>
                                      {selectedDeepDive.myMargin.toFixed(1)}%
                                    </Badge>
                                  </BlockStack>
                                </InlineStack>
                                <Divider />
                                <InlineStack align="space-between">
                                  <Text as="span" variant="bodyXs" tone="subdued">Total Store Profit ({selectedDeepDive.myUnits}u)</Text>
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.myTotalProfit >= 0 ? "success" : "critical"}>
                                    {fmtMoney(selectedDeepDive.myTotalProfit)}
                                  </Text>
                                </InlineStack>
                              </BlockStack>
                            </Box>
                          </BlockStack>
                        </Box>

                        {/* COMPETITOR STORE ECONOMICS CARD */}
                        <PlanLockOverlay
                          isLocked={planLimits.lockCompetitorRivalCard}
                          title="Competitor Store Economics Locked"
                          description="Competitor Store Economics requires Essential or Professional plan. Upgrade to unlock."
                        >
                          <Box
                            padding="400"
                            background="bg-surface-secondary"
                            borderRadius="300"
                            borderWidth="025"
                            borderColor="border"
                          >
                            <BlockStack gap="300">
                              <InlineStack align="space-between" blockAlign="center">
                                <InlineStack gap="150" blockAlign="center">
                                  <Icon source={TargetIcon} tone="warning" />
                                  <Text as="h3" variant="headingSm">
                                    {selectedDeepDive.compStore} Economics
                                  </Text>
                                </InlineStack>
                                <InlineStack gap="150" blockAlign="center">
                                  <Badge tone="warning">Competitor Target</Badge>
                                  <Button
                                    size="micro"
                                    icon={planLimits.lockCompetitorEditButton ? LockIcon : EditIcon}
                                    disabled={planLimits.lockCompetitorEditButton}
                                    onClick={() => handleOpenEditModal(selectedProduct)}
                                  >
                                    Edit
                                  </Button>
                                </InlineStack>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm">Competitor Selling Price</Text>
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  ${selectedDeepDive.compPrice.toFixed(2)}
                                </Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Est. {periodLabel} Volume / Units</Text>
                                <Text as="span" variant="bodySm" fontWeight="semibold">{selectedDeepDive.compUnits} units</Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" fontWeight="semibold">Est. Gross Revenue Generated</Text>
                                <Text as="span" variant="bodySm" fontWeight="bold" tone="warning">
                                  {fmtMoney(selectedDeepDive.compRevenue)}
                                </Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Product Cost (COGS)</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compCogs * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compCogs.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Packaging &amp; Handling Labor</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compPkgLabor * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compPkgLabor.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Carrier Shipping Gap</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compShipping * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compShipping.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Payment Gateway Fee</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compGateway * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compGateway.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Ad Spend CAC</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compAdSpend * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compAdSpend.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Discount ({selectedDeepDive.compUnits}u)</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compDiscount * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compDiscount.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" tone="subdued">Amortized Return Loss</Text>
                                <Text as="span" variant="bodySm">-{fmtMoney(selectedDeepDive.compReturns * selectedDeepDive.compUnits)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compReturns.toFixed(2)}/u)</Text></Text>
                              </InlineStack>

                              <Divider />

                              <InlineStack align="space-between">
                                <Text as="span" variant="bodySm" fontWeight="bold">Total Delivered Cost ({selectedDeepDive.compUnits}u)</Text>
                                <Text as="span" variant="bodySm" fontWeight="bold">
                                  {fmtMoney(selectedDeepDive.compTotalCostTotal)} <Text as="span" variant="bodyXs" tone="subdued">(${selectedDeepDive.compTotalCost.toFixed(2)}/u)</Text>
                                </Text>
                              </InlineStack>

                              <Box padding="300" background="bg-surface" borderRadius="200">
                                <BlockStack gap="150">
                                  <InlineStack align="space-between" blockAlign="center">
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">COMPETITOR NET PROFIT / UNIT</Text>
                                      <Text as="span" variant="headingMd" tone={selectedDeepDive.compProfit > 0 ? "success" : "critical"}>
                                        ${selectedDeepDive.compProfit.toFixed(2)}
                                      </Text>
                                    </BlockStack>
                                    <BlockStack gap="050" align="end">
                                      <Text as="span" variant="bodyXs" tone="subdued">COMPETITOR MARGIN</Text>
                                      <Badge tone={selectedDeepDive.compMargin >= 20 ? "success" : "warning"}>
                                        {selectedDeepDive.compMargin.toFixed(1)}%
                                      </Badge>
                                    </BlockStack>
                                  </InlineStack>
                                  <Divider />
                                  <InlineStack align="space-between">
                                    <Text as="span" variant="bodyXs" tone="subdued">Est. Competitor Profit ({selectedDeepDive.compUnits}u)</Text>
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone={selectedDeepDive.compTotalProfit >= 0 ? "success" : "critical"}>
                                      {fmtMoney(selectedDeepDive.compTotalProfit)}
                                    </Text>
                                  </InlineStack>
                                </BlockStack>
                              </Box>
                            </BlockStack>
                          </Box>
                        </PlanLockOverlay>
                      </InlineGrid>

                      {/* HEAD-TO-HEAD ECONOMICS VARIANCE & DIFFERENCE MATRIX */}
                      <PlanLockOverlay
                        isLocked={planLimits.lockCompetitorVarianceAndTakeaway}
                        title="Head-to-Head Economics Variance Locked"
                        description="Head-to-Head Economics Variance requires Essential or Professional plan. Upgrade to unlock."
                      >
                        <Box
                          padding="400"
                          background="bg-surface"
                          borderRadius="300"
                          borderWidth="025"
                          borderColor="border"
                        >
                          <BlockStack gap="300">
                            <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                              <Box>
                                <Text as="h3" variant="headingSm">
                                  Head-to-Head Economics Variance (Direct Difference)
                                </Text>
                                <Text as="p" variant="bodyXs" tone="subdued">
                                  Itemized cost and margin delta comparing Your Store side-by-side with {selectedDeepDive.compStore}
                                </Text>
                              </Box>
                              <Badge tone={selectedDeepDive.profitEdgeDollar >= 0 ? "success" : "critical"}>
                                {selectedDeepDive.profitEdgeDollar >= 0 ? `+Your Profit Edge: +$${selectedDeepDive.profitEdgeDollar.toFixed(2)}` : `-Competitor Edge: -$${Math.abs(selectedDeepDive.profitEdgeDollar).toFixed(2)}`}
                              </Badge>
                            </InlineStack>

                            {(() => {
                              const varianceRows = [
                                {
                                  field: "Selling Price (Per Unit)",
                                  myVal: `$${selectedDeepDive.myPrice.toFixed(2)}`,
                                  compVal: `$${selectedDeepDive.compPrice.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.priceGapDollar > 0
                                      ? `+$${selectedDeepDive.priceGapDollar.toFixed(2)} (+${selectedDeepDive.priceGapPercent.toFixed(1)}%)`
                                      : selectedDeepDive.priceGapDollar < 0
                                        ? `-$${Math.abs(selectedDeepDive.priceGapDollar).toFixed(2)} (${selectedDeepDive.priceGapPercent.toFixed(1)}%)`
                                        : "$0.00 (Parity)",
                                  diffTone:
                                    selectedDeepDive.priceGapDollar > 0
                                      ? "critical"
                                      : selectedDeepDive.priceGapDollar < 0
                                        ? "success"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.priceGapDollar < -0.5
                                      ? "success"
                                      : selectedDeepDive.priceGapDollar > 0.5
                                        ? "critical"
                                        : "info",
                                  badgeText:
                                    selectedDeepDive.priceGapDollar < -0.5
                                      ? "Under Market (Pricing Room)"
                                      : selectedDeepDive.priceGapDollar > 0.5
                                        ? "Above Market (Volume Risk)"
                                        : "Market Parity",
                                  highlight: "price",
                                },
                                {
                                  field: "Monthly Volume (Units Sold)",
                                  myVal: `${selectedDeepDive.myUnits} units`,
                                  compVal: `${selectedDeepDive.compUnits} units`,
                                  diffText:
                                    selectedDeepDive.unitsDiff > 0
                                      ? `+${selectedDeepDive.unitsDiff} units`
                                      : selectedDeepDive.unitsDiff < 0
                                        ? `${selectedDeepDive.unitsDiff} units`
                                        : "0 units (Parity)",
                                  diffTone:
                                    selectedDeepDive.unitsDiff > 0
                                      ? "success"
                                      : selectedDeepDive.unitsDiff < 0
                                        ? "warning"
                                        : undefined,
                                  badgeTone: "info",
                                  badgeText: "Sales Volume",
                                },
                                {
                                  field: "Gross Revenue Generated (Price × Units)",
                                  myVal: fmtMoney(selectedDeepDive.myRevenue),
                                  compVal: fmtMoney(selectedDeepDive.compRevenue),
                                  myTone: "info",
                                  compTone: "warning",
                                  diffText: `${fmtSignedMoney(selectedDeepDive.revenueDiff)} (${selectedDeepDive.revenueDiffPercent >= 0 ? "+" : ""}${selectedDeepDive.revenueDiffPercent.toFixed(1)}%)`,
                                  diffTone: selectedDeepDive.revenueDiff >= 0 ? "success" : "critical",
                                  badgeTone: selectedDeepDive.revenueDiff >= 0 ? "success" : "warning",
                                  badgeText: selectedDeepDive.revenueDiff >= 0 ? "Higher Store Revenue" : "Lower Store Revenue",
                                  highlight: "summary",
                                },
                                {
                                  field: "Product Cost (COGS)",
                                  myVal: `-$${selectedDeepDive.myCogs.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compCogs.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.cogsDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.cogsDiff).toFixed(2)} (Leaner)`
                                      : selectedDeepDive.cogsDiff > 0
                                        ? `+$${selectedDeepDive.cogsDiff.toFixed(2)} (Higher)`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.cogsDiff < 0
                                      ? "success"
                                      : selectedDeepDive.cogsDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.cogsDiff < 0
                                      ? "success"
                                      : selectedDeepDive.cogsDiff > 0
                                        ? "warning"
                                        : "subdued",
                                  badgeText:
                                    selectedDeepDive.cogsDiff < 0
                                      ? "COGS Advantage"
                                      : selectedDeepDive.cogsDiff > 0
                                        ? "Procurement Deficit"
                                        : "Equal COGS",
                                },
                                {
                                  field: "Packaging & Handling Labor",
                                  myVal: `-$${selectedDeepDive.myPkgLabor.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compPkgLabor.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.pkgLaborDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.pkgLaborDiff).toFixed(2)}`
                                      : selectedDeepDive.pkgLaborDiff > 0
                                        ? `+$${selectedDeepDive.pkgLaborDiff.toFixed(2)}`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.pkgLaborDiff < 0
                                      ? "success"
                                      : selectedDeepDive.pkgLaborDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.pkgLaborDiff < 0
                                      ? "success"
                                      : selectedDeepDive.pkgLaborDiff > 0
                                        ? "warning"
                                        : "subdued",
                                  badgeText:
                                    selectedDeepDive.pkgLaborDiff < 0
                                      ? "Fulfillment Edge"
                                      : selectedDeepDive.pkgLaborDiff > 0
                                        ? "Higher Labor"
                                        : "Fulfillment Parity",
                                },
                                {
                                  field: "Carrier Shipping Gap",
                                  myVal: `-$${selectedDeepDive.myShipping.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compShipping.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.shippingDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.shippingDiff).toFixed(2)}`
                                      : selectedDeepDive.shippingDiff > 0
                                        ? `+$${selectedDeepDive.shippingDiff.toFixed(2)}`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.shippingDiff < 0
                                      ? "success"
                                      : selectedDeepDive.shippingDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.shippingDiff < 0
                                      ? "success"
                                      : selectedDeepDive.shippingDiff > 0
                                        ? "warning"
                                        : "subdued",
                                  badgeText:
                                    selectedDeepDive.shippingDiff < 0
                                      ? "Shipping Edge"
                                      : selectedDeepDive.shippingDiff > 0
                                        ? "Carrier Deficit"
                                        : "Equal Shipping",
                                },
                                {
                                  field: "Payment Gateway Fee",
                                  myVal: `-$${selectedDeepDive.myGateway.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compGateway.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.gatewayDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.gatewayDiff).toFixed(2)}`
                                      : selectedDeepDive.gatewayDiff > 0
                                        ? `+$${selectedDeepDive.gatewayDiff.toFixed(2)}`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.gatewayDiff < 0
                                      ? "success"
                                      : selectedDeepDive.gatewayDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone: "info",
                                  badgeText: "2.9% + $0.30 Model",
                                },
                                {
                                  field: "Ad Spend CAC",
                                  myVal: `-$${selectedDeepDive.myAdSpend.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compAdSpend.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.adSpendDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.adSpendDiff).toFixed(2)} (Leaner)`
                                      : selectedDeepDive.adSpendDiff > 0
                                        ? `+$${selectedDeepDive.adSpendDiff.toFixed(2)} (Higher)`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.adSpendDiff < 0
                                      ? "success"
                                      : selectedDeepDive.adSpendDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.adSpendDiff < 0
                                      ? "success"
                                      : selectedDeepDive.adSpendDiff > 0
                                        ? "warning"
                                        : "subdued",
                                  badgeText:
                                    selectedDeepDive.adSpendDiff < 0
                                      ? "CAC Efficiency Lead"
                                      : selectedDeepDive.adSpendDiff > 0
                                        ? "Higher CAC Burn"
                                        : "Equal Ad CAC",
                                },
                                {
                                  field: "Amortized Return Loss",
                                  myVal: `-$${selectedDeepDive.myReturns.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compReturns.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.returnsDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.returnsDiff).toFixed(2)}`
                                      : selectedDeepDive.returnsDiff > 0
                                        ? `+$${selectedDeepDive.returnsDiff.toFixed(2)}`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.returnsDiff < 0
                                      ? "success"
                                      : selectedDeepDive.returnsDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone:
                                    selectedDeepDive.returnsDiff < 0
                                      ? "success"
                                      : selectedDeepDive.returnsDiff > 0
                                        ? "warning"
                                        : "subdued",
                                  badgeText:
                                    selectedDeepDive.returnsDiff < 0
                                      ? "Lower Return Rate"
                                      : selectedDeepDive.returnsDiff > 0
                                        ? "Higher Return Loss"
                                        : "Standard 6% Model",
                                },
                                {
                                  field: "Discount per Unit",
                                  myVal: `-$${selectedDeepDive.myDiscount.toFixed(2)}`,
                                  compVal: `-$${selectedDeepDive.compDiscount.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.discountDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.discountDiff).toFixed(2)}`
                                      : selectedDeepDive.discountDiff > 0
                                        ? `+$${selectedDeepDive.discountDiff.toFixed(2)}`
                                        : "$0.00",
                                  diffTone:
                                    selectedDeepDive.discountDiff < 0
                                      ? "success"
                                      : selectedDeepDive.discountDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone: selectedDeepDive.discountDiff <= 0 ? "success" : "warning",
                                  badgeText: selectedDeepDive.discountDiff <= 0 ? "Leaner Discounts" : "Higher Discounts",
                                },
                                {
                                  field: "Total Delivered Cost (Per Unit)",
                                  myVal: `$${selectedDeepDive.myTotalCost.toFixed(2)}`,
                                  compVal: `$${selectedDeepDive.compTotalCost.toFixed(2)}`,
                                  diffText:
                                    selectedDeepDive.totalCostDiff < 0
                                      ? `-$${Math.abs(selectedDeepDive.totalCostDiff).toFixed(2)} (Leaner Cost)`
                                      : selectedDeepDive.totalCostDiff > 0
                                        ? `+$${selectedDeepDive.totalCostDiff.toFixed(2)} (Cost Deficit)`
                                        : "$0.00 (Parity)",
                                  diffTone:
                                    selectedDeepDive.totalCostDiff < 0
                                      ? "success"
                                      : selectedDeepDive.totalCostDiff > 0
                                        ? "critical"
                                        : undefined,
                                  badgeTone: selectedDeepDive.totalCostDiff <= 0 ? "success" : "critical",
                                  badgeText:
                                    selectedDeepDive.totalCostDiff <= 0
                                      ? "Leaner Total Cost Structure"
                                      : "Higher Cost Structure",
                                  highlight: "summary",
                                },
                                {
                                  field: "Net Profit Per Unit",
                                  myVal: `$${selectedDeepDive.myProfit.toFixed(2)}`,
                                  compVal: `$${selectedDeepDive.compProfit.toFixed(2)}`,
                                  myTone: "success",
                                  compTone: selectedDeepDive.compProfit >= 0 ? "success" : "critical",
                                  diffText:
                                    selectedDeepDive.profitEdgeDollar >= 0
                                      ? `+$${selectedDeepDive.profitEdgeDollar.toFixed(2)} Net Edge`
                                      : `-$${Math.abs(selectedDeepDive.profitEdgeDollar).toFixed(2)} Net Deficit`,
                                  diffTone: selectedDeepDive.profitEdgeDollar >= 0 ? "success" : "critical",
                                  badgeTone: selectedDeepDive.profitEdgeDollar >= 0 ? "success" : "critical",
                                  badgeText:
                                    selectedDeepDive.profitEdgeDollar >= 0
                                      ? "+Your Profit Advantage"
                                      : "-Rival Profit Advantage",
                                  highlight: "profit",
                                },
                                {
                                  field: "Total Net Profit Generated (Profit × Units)",
                                  myVal: fmtMoney(selectedDeepDive.myTotalProfit),
                                  compVal: fmtMoney(selectedDeepDive.compTotalProfit),
                                  myTone: selectedDeepDive.myTotalProfit >= 0 ? "success" : "critical",
                                  compTone: selectedDeepDive.compTotalProfit >= 0 ? "success" : "critical",
                                  diffText: `${fmtSignedMoney(selectedDeepDive.totalProfitDiff)} (${selectedDeepDive.totalProfitDiffPercent >= 0 ? "+" : ""}${selectedDeepDive.totalProfitDiffPercent.toFixed(1)}%)`,
                                  diffTone: selectedDeepDive.totalProfitDiff >= 0 ? "success" : "critical",
                                  badgeTone: selectedDeepDive.totalProfitDiff >= 0 ? "success" : "critical",
                                  badgeText:
                                    selectedDeepDive.totalProfitDiff >= 0
                                      ? "Total Store Profit Lead"
                                      : "Total Store Profit Deficit",
                                  highlight: "profit",
                                },
                                {
                                  field: "Net Profit Margin (%)",
                                  myVal: `${selectedDeepDive.myMargin.toFixed(1)}%`,
                                  compVal: `${selectedDeepDive.compMargin.toFixed(1)}%`,
                                  myTone: "success",
                                  compTone: selectedDeepDive.compMargin >= 0 ? "success" : "critical",
                                  diffText:
                                    selectedDeepDive.marginGapPercent >= 0
                                      ? `+${selectedDeepDive.marginGapPercent.toFixed(1)}% Lead`
                                      : `${selectedDeepDive.marginGapPercent.toFixed(1)}% Deficit`,
                                  diffTone: selectedDeepDive.marginGapPercent >= 0 ? "success" : "critical",
                                  badgeTone: selectedDeepDive.marginGapPercent >= 0 ? "success" : "critical",
                                  badgeText:
                                    selectedDeepDive.marginGapPercent >= 0
                                      ? "Superior Margin Retention"
                                      : "Lower Margin Cushion",
                                  highlight: "profit",
                                },
                              ];

                              return mdUp ? (
                                <Box overflowX="auto">
                                  <DataTable
                                    columnContentTypes={["text", "text", "text", "text", "text"]}
                                    headings={[
                                      "Economics Field",
                                      "Your Store",
                                      selectedDeepDive.compStore,
                                      "Difference (Variance)",
                                      "Economic Insight",
                                    ]}
                                    rows={varianceRows.map((row) => [
                                      <Text
                                        key={`${row.field}-label`}
                                        as="span"
                                        variant="bodySm"
                                        fontWeight={row.highlight === "profit" || row.highlight === "summary" ? "bold" : "semibold"}
                                        tone={row.highlight === "profit" ? "success" : undefined}
                                      >
                                        {row.field}
                                      </Text>,
                                      <Text
                                        key={`${row.field}-my`}
                                        as="span"
                                        variant="bodySm"
                                        fontWeight={row.highlight ? "bold" : "regular"}
                                        tone={row.myTone}
                                      >
                                        {row.myVal}
                                      </Text>,
                                      <Text
                                        key={`${row.field}-comp`}
                                        as="span"
                                        variant="bodySm"
                                        fontWeight={row.highlight ? "bold" : "regular"}
                                        tone={row.compTone}
                                      >
                                        {row.compVal}
                                      </Text>,
                                      <Text
                                        key={`${row.field}-diff`}
                                        as="span"
                                        variant="bodySm"
                                        fontWeight={row.highlight === "profit" || row.highlight === "summary" ? "bold" : "semibold"}
                                        tone={row.diffTone}
                                      >
                                        {row.diffText}
                                      </Text>,
                                      <Badge key={`${row.field}-badge`} tone={row.badgeTone}>
                                        {row.badgeText}
                                      </Badge>,
                                    ])}
                                  />
                                </Box>
                              ) : (
                                <BlockStack gap="200">
                                  {varianceRows.map((row) => (
                                    <Box
                                      key={row.field}
                                      borderWidth="025"
                                      borderColor={row.highlight === "profit" ? "border-success" : "border"}
                                      borderRadius="200"
                                      padding="300"
                                      background={
                                        row.highlight === "profit"
                                          ? "bg-surface-success"
                                          : row.highlight === "summary"
                                            ? "bg-surface-secondary"
                                            : "bg-surface"
                                      }
                                    >
                                      <BlockStack gap="200">
                                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                          <Text variant="bodyMd" fontWeight="bold" as="span">
                                            {row.field}
                                          </Text>
                                          <Badge tone={row.badgeTone} size="small">
                                            {row.badgeText}
                                          </Badge>
                                        </InlineStack>

                                        <InlineGrid columns={2} gap="200">
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">
                                              Your Store
                                            </Text>
                                            <Text
                                              as="span"
                                              variant="bodySm"
                                              fontWeight={row.highlight ? "bold" : "semibold"}
                                              tone={row.myTone}
                                            >
                                              {row.myVal}
                                            </Text>
                                          </BlockStack>
                                          <BlockStack gap="050">
                                            <Text variant="bodyXs" tone="subdued" as="span">
                                              {selectedDeepDive.compStore}
                                            </Text>
                                            <Text
                                              as="span"
                                              variant="bodySm"
                                              fontWeight={row.highlight ? "bold" : "semibold"}
                                              tone={row.compTone}
                                            >
                                              {row.compVal}
                                            </Text>
                                          </BlockStack>
                                        </InlineGrid>

                                        <Divider />

                                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                                          <Text variant="bodyXs" tone="subdued" as="span">
                                            Difference (Variance)
                                          </Text>
                                          <Text
                                            as="span"
                                            variant="bodySm"
                                            fontWeight="bold"
                                            tone={row.diffTone}
                                          >
                                            {row.diffText}
                                          </Text>
                                        </InlineStack>
                                      </BlockStack>
                                    </Box>
                                  ))}
                                </BlockStack>
                              );
                            })()}
                          </BlockStack>
                        </Box>
                      </PlanLockOverlay>

                      {/* STRATEGIC TAKEAWAY & ACTION ADVICE CARD */}
                      <PlanLockOverlay
                        isLocked={planLimits.lockCompetitorVarianceAndTakeaway}
                        title="Strategic Takeaway Locked"
                        description="Competitor Intelligence Strategic Takeaway requires Essential or Professional plan. Upgrade to unlock."
                      >
                        {(() => {
                          const isUnderMarket = selectedDeepDive.priceGapDollar < -0.5;
                          const isAboveMarket = selectedDeepDive.priceGapDollar > 0.5;

                          const containerBg = isUnderMarket
                            ? "bg-surface-success"
                            : isAboveMarket
                              ? "bg-surface-critical"
                              : "bg-surface-info";

                          const tone = isUnderMarket
                            ? "success"
                            : isAboveMarket
                              ? "critical"
                              : "info";

                          const iconSource = isUnderMarket
                            ? CashDollarIcon
                            : isAboveMarket
                              ? AlertTriangleIcon
                              : TargetIcon;

                          const badgeLabel = isUnderMarket
                            ? "Margin Opportunity • Strong Pricing Power"
                            : isAboveMarket
                              ? "Volume Risk • Priced Above Rival"
                              : `Market Price Parity • ${selectedDeepDive.profitEdgeDollar >= 0 ? "Profit Leader" : "Cost Deficit"}`;

                          const subtitle = isUnderMarket
                            ? "Priced below rival benchmark - Safe room to expand unit profit margins"
                            : isAboveMarket
                              ? "Priced above rival benchmark - Monitor conversion and protect against margin erosion"
                              : "Priced within $0.50 of competitor - Focus on operational cost advantages and unit profit edge";

                          return (
                            <Box
                              padding="400"
                              background={containerBg}
                              borderRadius="300"
                            >
                              <BlockStack gap="300">
                                <InlineStack align="space-between" blockAlign="center" wrap>
                                  <InlineStack gap="200" blockAlign="center">
                                    <Box
                                      padding="200"
                                      borderRadius="200"
                                      background={
                                        isUnderMarket
                                          ? "bg-fill-success-secondary"
                                          : isAboveMarket
                                            ? "bg-fill-critical-secondary"
                                            : "bg-fill-info-secondary"
                                      }
                                    >
                                      <Icon source={iconSource} tone={tone} />
                                    </Box>
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center">
                                        <Text as="h3" variant="headingSm" fontWeight="bold">
                                          Competitor Intelligence Strategic Takeaway
                                        </Text>
                                        <Badge tone={tone}>{badgeLabel}</Badge>
                                      </InlineStack>
                                      <Text as="p" variant="bodyXs" tone="subdued">
                                        {subtitle}
                                      </Text>
                                    </BlockStack>
                                  </InlineStack>

                                  <Button
                                    size="slim"
                                    variant="plain"
                                    icon={ArrowRightIcon}
                                    onClick={() => navigate("/app/smart-pricing-advisor")}
                                  >
                                    Open Smart Pricing Advisor
                                  </Button>
                                </InlineStack>

                                <Divider />

                                {/* Direct Revenue & Profit Impact Summary Box */}
                                <Box padding="300" borderRadius="200" background="bg-surface" borderWidth="025" borderColor="border">
                                  <BlockStack gap="150">
                                    <Text as="h4" variant="headingXs" fontWeight="bold">
                                      Revenue &amp; Profit Impact Summary for Your Store
                                    </Text>
                                    <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">What Revenue Happened</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          You: {fmtMoney(selectedDeepDive.myRevenue)} vs Rival: {fmtMoney(selectedDeepDive.compRevenue)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone={selectedDeepDive.revenueDiff >= 0 ? "success" : "critical"}>
                                          Difference: {fmtSignedMoney(selectedDeepDive.revenueDiff)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Total Net Profit Generated</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold">
                                          You: {fmtMoney(selectedDeepDive.myTotalProfit)} vs Rival: {fmtMoney(selectedDeepDive.compTotalProfit)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone={selectedDeepDive.totalProfitDiff >= 0 ? "success" : "critical"}>
                                          Difference: {fmtSignedMoney(selectedDeepDive.totalProfitDiff)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">Impact If You Match Competitor Price</Text>
                                        <Text as="span" variant="bodySm" fontWeight="semibold" tone={selectedDeepDive.priceMatchProfitImpact >= 0 ? "success" : "critical"}>
                                          {fmtSignedMoney(selectedDeepDive.priceMatchRevenueImpact)} Rev / {fmtSignedMoney(selectedDeepDive.priceMatchProfitImpact)} Profit
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          At {selectedDeepDive.myUnits} units/mo &bull; New Margin: {selectedDeepDive.priceMatchMargin.toFixed(1)}%
                                        </Text>
                                      </BlockStack>
                                    </InlineGrid>
                                  </BlockStack>
                                </Box>

                                {isUnderMarket ? (
                                  <BlockStack gap="200">
                                    <Text as="p" variant="bodyMd">
                                      You are currently priced <strong>${Math.abs(selectedDeepDive.priceGapDollar).toFixed(2)} lower</strong> than {selectedDeepDive.compStore} ({Math.abs(selectedDeepDive.priceGapPercent).toFixed(1)}% cheaper).
                                    </Text>
                                    <Box padding="300" borderRadius="200" background="bg-surface" borderWidth="025" borderColor="border-success">
                                      <InlineStack gap="250" blockAlign="start" wrap={false}>
                                        <Box paddingBlockStart="050">
                                          <Icon source={CheckCircleIcon} tone="success" />
                                        </Box>
                                        <Text as="span" variant="bodySm">
                                          <strong>Strategic Pricing Power Action:</strong> Because your price is comfortably below the competitor benchmark, you have significant <strong>pricing power</strong>. You can safely increase your selling price by up to <strong>+${(Math.abs(selectedDeepDive.priceGapDollar) * 0.75).toFixed(2)}</strong> in the <strong>Smart Pricing Advisor</strong> to capture higher net profit per unit while preserving your price competitiveness against {selectedDeepDive.compStore}.
                                        </Text>
                                      </InlineStack>
                                    </Box>
                                  </BlockStack>
                                ) : isAboveMarket ? (
                                  <BlockStack gap="200">
                                    <Text as="p" variant="bodyMd">
                                      You are priced <strong>${selectedDeepDive.priceGapDollar.toFixed(2)} higher</strong> than {selectedDeepDive.compStore} (+{selectedDeepDive.priceGapPercent.toFixed(1)}% more expensive).
                                    </Text>
                                    <Box padding="300" borderRadius="200" background="bg-surface" borderWidth="025" borderColor="border-critical">
                                      <InlineStack gap="250" blockAlign="start" wrap={false}>
                                        <Box paddingBlockStart="050">
                                          <Icon source={AlertTriangleIcon} tone="critical" />
                                        </Box>
                                        <Text as="span" variant="bodySm">
                                          {selectedDeepDive.compProfit <= 0 ? (
                                            <span>
                                              <strong>Price War Defense:</strong> <strong>{selectedDeepDive.compStore} is selling at a net loss or razor-thin margin (${selectedDeepDive.compProfit.toFixed(2)})</strong>. Do NOT start a destructive price war by slashing your prices to match them. Maintain your margin-healthy price and differentiate via premium bundle offers, warranties, or faster shipping.
                                            </span>
                                          ) : (
                                            <span>
                                              <strong>Competitive Optimization:</strong> If sales velocity or conversion drops, navigate to the <strong>Smart Pricing Advisor</strong> to model safe price adjustments, or audit your supplier COGS and carrier shipping in the <strong>Hidden Cost Detector</strong> to close the gap without sacrificing profit margins.
                                            </span>
                                          )}
                                        </Text>
                                      </InlineStack>
                                    </Box>
                                  </BlockStack>
                                ) : (
                                  <BlockStack gap="200">
                                    <Text as="p" variant="bodyMd">
                                      Your selling price is <strong>matched evenly</strong> with {selectedDeepDive.compStore} (within $0.50 price parity).
                                    </Text>
                                    <Box padding="300" borderRadius="200" background="bg-surface" borderWidth="025" borderColor="border-info">
                                      <InlineStack gap="250" blockAlign="start" wrap={false}>
                                        <Box paddingBlockStart="050">
                                          <Icon source={selectedDeepDive.profitEdgeDollar >= 0 ? CheckCircleIcon : InfoIcon} tone={selectedDeepDive.profitEdgeDollar >= 0 ? "success" : "info"} />
                                        </Box>
                                        <Text as="span" variant="bodySm">
                                          {selectedDeepDive.profitEdgeDollar >= 0 ? (
                                            <span>
                                              <strong>Strategic Profit Edge:</strong> You hold a <strong>+${selectedDeepDive.profitEdgeDollar.toFixed(2)} net profit edge</strong> per unit over {selectedDeepDive.compStore} due to superior cost controls and leaner overhead.
                                            </span>
                                          ) : (
                                            <span>
                                              <strong>Cost Reduction Opportunity:</strong> {selectedDeepDive.compStore} captures <strong>${Math.abs(selectedDeepDive.profitEdgeDollar).toFixed(2)} more profit per unit</strong> despite identical pricing. Review the <strong>Hidden Cost Detector</strong> to identify potential savings across procurement COGS, gateway fees, and shipping.
                                            </span>
                                          )}
                                        </Text>
                                      </InlineStack>
                                    </Box>
                                  </BlockStack>
                                )}
                              </BlockStack>
                            </Box>
                          );
                        })()}
                      </PlanLockOverlay>
                    </BlockStack>
                  </Card>
                )}
              </BlockStack>

              {/* QUICK EDIT COMPETITOR CALCULATION MODAL */}
              {selectedProduct && (
                <Modal
                  open={isEditModalOpen}
                  onClose={() => {
                    setIsEditModalOpen(false);
                    setModalMyErrors({});
                    setModalCompErrors({});
                  }}
                  title={`Edit Your Store & Competitor Economics: ${selectedProduct.title}`}
                  size="large"
                  primaryAction={{
                    content: "Save Both Calculations",
                    onAction: handleSaveCompetitorQuick,
                    loading: fetcher.state === "submitting",
                    disabled: modalLivePreview.rawMyProfit < 0 || modalLivePreview.rawCompProfit < 0,
                  }}
                  secondaryActions={[
                    {
                      content: "Cancel",
                      onAction: () => {
                        setIsEditModalOpen(false);
                        setModalMyErrors({});
                        setModalCompErrors({});
                      },
                    },
                  ]}
                >
                  <Modal.Section>
                    <Box paddingInline={{ xs: "300", sm: "0" }}>
                      <BlockStack gap="400">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                          <Text as="p" variant="bodySm" tone="subdued">
                            <strong>Your Store</strong> Selling Price &amp; Units Sold are locked to real storefront orders. Switch timeframe to inspect &amp; edit competitor volumes.
                          </Text>
                          {!mdUp ? (
                            <Box width="100%">
                              <Select
                                label="Timeframe"
                                labelHidden
                                options={[
                                  { label: "Daywise", value: "today" },
                                  { label: "Yesterday", value: "yesterday" },
                                  { label: "Weekwise", value: "7d" },
                                  { label: "Monthwise", value: "30d" },
                                  { label: "Yearwise", value: "year" },
                                ]}
                                value={modalPeriod}
                                onChange={(val) => setModalPeriod(val)}
                              />
                            </Box>
                          ) : (
                            <ButtonGroup variant="segmented">
                              {[
                                { id: "today", label: "Daywise" },
                                { id: "yesterday", label: "Yesterday" },
                                { id: "7d", label: "Weekwise" },
                                { id: "30d", label: "Monthwise" },
                                { id: "year", label: "Yearwise" },
                              ].map((opt) => (
                                <Button
                                  key={opt.id}
                                  pressed={modalPeriod === opt.id}
                                  onClick={() => setModalPeriod(opt.id)}
                                >
                                  {opt.label}
                                </Button>
                              ))}
                            </ButtonGroup>
                          )}
                        </InlineStack>

                        <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                          {/* LEFT COLUMN: YOUR STORE (MERCHANT) */}
                          <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" minHeight="100%">
                            <BlockStack gap="300">
                              <InlineStack align="space-between" blockAlign="center">
                                <Text as="h3" variant="headingSm">Your Store (Merchant)</Text>
                                <Badge tone="info">Own Store</Badge>
                              </InlineStack>

                              <TextField
                                label="Your Store"
                                value={selectedProduct.sku ? `Your Shopify Store (SKU: ${selectedProduct.sku})` : "Your Shopify Store"}
                                disabled
                                autoComplete="off"
                              />

                              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                <DollarField
                                  label="Selling Price ($)"
                                  value={modalLivePreview.myPrice.toFixed(2)}
                                  disabled
                                  helpText="Fixed from Shopify store"
                                  autoComplete="off"
                                />
                                <TextField
                                  label={
                                    modalPeriod === "today"
                                      ? "Daywise Units Sold"
                                      : modalPeriod === "yesterday"
                                        ? "Yesterday Units Sold"
                                        : modalPeriod === "7d"
                                          ? "Weekwise Units Sold"
                                          : modalPeriod === "year"
                                            ? "Yearwise Units Sold"
                                            : "Monthwise Units Sold"
                                  }
                                  type="number"
                                  value={String(modalLivePreview.myUnits)}
                                  disabled
                                  helpText={modalLivePreview.hasRealOrders ? "Fixed from real store orders" : "Fixed from store profile"}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Product Cost / COGS ($)"
                                  value={modalMyCogs}
                                  onChange={(val) => handleMyModalInputChange("cogs", val, setModalMyCogs)}
                                  error={modalMyErrors.cogs}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Carrier Shipping ($)"
                                  value={modalMyShipping}
                                  onChange={(val) => handleMyModalInputChange("shipping", val, setModalMyShipping)}
                                  error={modalMyErrors.shipping}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Packaging Cost ($)"
                                  value={modalMyPkg}
                                  onChange={(val) => handleMyModalInputChange("pkg", val, setModalMyPkg)}
                                  error={modalMyErrors.pkg}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Handling Labor ($)"
                                  value={modalMyLabor}
                                  onChange={(val) => handleMyModalInputChange("labor", val, setModalMyLabor)}
                                  error={modalMyErrors.labor}
                                  autoComplete="off"
                                />
                                <PercentageField
                                  label="Gateway Rate (%)"
                                  value={modalMyGwRate}
                                  onChange={(val) => handleMyModalInputChange("gwRate", val, setModalMyGwRate)}
                                  error={modalMyErrors.gwRate}
                                  suffix="%"
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Gateway Fixed ($)"
                                  value={modalMyGwFixed}
                                  onChange={(val) => handleMyModalInputChange("gwFixed", val, setModalMyGwFixed)}
                                  error={modalMyErrors.gwFixed}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Ad Spend CAC ($)"
                                  value={modalMyAdSpend}
                                  onChange={(val) => handleMyModalInputChange("adSpend", val, setModalMyAdSpend)}
                                  error={modalMyErrors.adSpend}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Discount / Unit ($)"
                                  value={modalMyDiscount}
                                  onChange={(val) => handleMyModalInputChange("discount", val, setModalMyDiscount)}
                                  error={modalMyErrors.discount}
                                  autoComplete="off"
                                />
                                <PercentageField
                                  label="Return Rate (%)"
                                  value={modalMyReturnRate}
                                  onChange={(val) => handleMyModalInputChange("returnRate", val, setModalMyReturnRate)}
                                  error={modalMyErrors.returnRate}
                                  suffix="%"
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Return Cost / Unit ($)"
                                  value={modalMyReturnCost}
                                  onChange={(val) => handleMyModalInputChange("returnCost", val, setModalMyReturnCost)}
                                  error={modalMyErrors.returnCost}
                                  autoComplete="off"
                                />
                              </InlineGrid>

                              <Box padding="300" background="bg-surface" borderRadius="200">
                                <InlineStack align="space-between" wrap gap="200">
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Rev ({modalLivePreview.myUnits}u): <strong>{fmtMoney(modalLivePreview.myRevenue)}</strong>
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Costs: <strong>{fmtMoney(modalLivePreview.myTotalCost)}</strong>
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Profit/u: <strong>${modalLivePreview.myProfit.toFixed(2)}</strong> ({modalLivePreview.myMargin.toFixed(1)}%)
                                  </Text>
                                  <Text as="span" variant="bodyXs" fontWeight="bold" tone={modalLivePreview.myTotalProfit >= 0 ? "success" : "critical"}>
                                    Total: {fmtMoney(modalLivePreview.myTotalProfit)}
                                  </Text>
                                </InlineStack>
                              </Box>
                            </BlockStack>
                          </Box>

                          {/* RIGHT COLUMN: COMPETITOR STORE */}
                          <Box padding="400" background="bg-surface-secondary" borderRadius="300" borderWidth="025" borderColor="border" minHeight="100%">
                            <BlockStack gap="300">
                              <InlineStack align="space-between" blockAlign="center">
                                <Text as="h3" variant="headingSm">Competitor Store</Text>
                                <Badge tone="warning">Rival</Badge>
                              </InlineStack>

                              <TextField
                                label="Competitor Store Name"
                                placeholder="e.g. Amazon, Rival Boutique, Walmart"
                                value={modalCompStoreName}
                                onChange={setModalCompStoreName}
                                autoComplete="off"
                              />

                              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                                <DollarField
                                  label="Selling Price ($)"
                                  value={modalCompPrice}
                                  onChange={(val) => handleCompModalInputChange("price", val, setModalCompPrice)}
                                  error={modalCompErrors.price}
                                  autoComplete="off"
                                />
                                <TextField
                                  label="Daywise Units (Today)"
                                  type="text"
                                  inputMode="numeric"
                                  value={modalCompDailyUnits}
                                  onChange={(val) => handleCompUnitsInputChange(val, setModalCompDailyUnits)}
                                  autoComplete="off"
                                />
                                <TextField
                                  label="Weekwise Units (7d)"
                                  type="text"
                                  inputMode="numeric"
                                  value={modalCompWeeklyUnits}
                                  onChange={(val) => handleCompUnitsInputChange(val, setModalCompWeeklyUnits)}
                                  autoComplete="off"
                                />
                                <TextField
                                  label="Monthwise Units (30d)"
                                  type="text"
                                  inputMode="numeric"
                                  value={modalCompUnits}
                                  onChange={(val) => handleCompUnitsInputChange(val, setModalCompUnits)}
                                  autoComplete="off"
                                />
                                <TextField
                                  label="Yearwise Units (Year)"
                                  type="text"
                                  inputMode="numeric"
                                  value={modalCompYearlyUnits}
                                  onChange={(val) => handleCompUnitsInputChange(val, setModalCompYearlyUnits)}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. COGS ($)"
                                  value={modalCompCogs}
                                  onChange={(val) => handleCompModalInputChange("cogs", val, setModalCompCogs)}
                                  error={modalCompErrors.cogs}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Shipping ($)"
                                  value={modalCompShipping}
                                  onChange={(val) => handleCompModalInputChange("shipping", val, setModalCompShipping)}
                                  error={modalCompErrors.shipping}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Pkg &amp; Labor ($)"
                                  value={modalCompPkgLabor}
                                  onChange={(val) => handleCompModalInputChange("pkgLabor", val, setModalCompPkgLabor)}
                                  error={modalCompErrors.pkgLabor}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Gateway Fee ($)"
                                  value={modalCompGatewayFee}
                                  onChange={(val) => handleCompModalInputChange("gatewayFee", val, setModalCompGatewayFee)}
                                  error={modalCompErrors.gatewayFee}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Ad Spend CAC ($)"
                                  value={modalCompAdSpend}
                                  onChange={(val) => handleCompModalInputChange("adSpend", val, setModalCompAdSpend)}
                                  error={modalCompErrors.adSpend}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Discount / Unit ($)"
                                  value={modalCompDiscount}
                                  onChange={(val) => handleCompModalInputChange("discount", val, setModalCompDiscount)}
                                  error={modalCompErrors.discount}
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Est. Return Loss ($)"
                                  value={modalCompReturnLoss}
                                  onChange={(val) => handleCompModalInputChange("returnLoss", val, setModalCompReturnLoss)}
                                  error={modalCompErrors.returnLoss}
                                  autoComplete="off"
                                />
                              </InlineGrid>

                              <Box padding="300" background="bg-surface" borderRadius="200">
                                <InlineStack align="space-between" wrap gap="200">
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Rev ({modalLivePreview.compUnits}u): <strong>{fmtMoney(modalLivePreview.compRevenue)}</strong>
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Costs: <strong>{fmtMoney(modalLivePreview.compTotalCost)}</strong>
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Profit/u: <strong>${modalLivePreview.compProfit.toFixed(2)}</strong> ({modalLivePreview.compMargin.toFixed(1)}%)
                                  </Text>
                                  <Text as="span" variant="bodyXs" fontWeight="bold" tone={modalLivePreview.compTotalProfit >= 0 ? "success" : "critical"}>
                                    Total: {fmtMoney(modalLivePreview.compTotalProfit)}
                                  </Text>
                                </InlineStack>
                              </Box>
                            </BlockStack>
                          </Box>
                        </InlineGrid>

                        {/* LIVE DIFFERENCE & IMPACT PREVIEW */}
                        <Box padding="300" background="bg-surface-info-subdued" borderRadius="200" borderWidth="025" borderColor="border-info">
                          <InlineGrid columns={{ xs: 1, sm: 4 }} gap="200">
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">Revenue Difference</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" tone={modalLivePreview.revenueDiff >= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(modalLivePreview.revenueDiff)}
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">Total Costs Difference</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" tone={modalLivePreview.costDiff <= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(modalLivePreview.costDiff)}
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">Total Net Profit Difference</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" tone={modalLivePreview.profitDiff >= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(modalLivePreview.profitDiff)} ({fmtSignedMoney(modalLivePreview.unitProfitDiff)}/u)
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">Impact If Matching Rival Price</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" tone={modalLivePreview.matchProfitImpact >= 0 ? "success" : "critical"}>
                                {fmtSignedMoney(modalLivePreview.matchRevImpact)} Rev / {fmtSignedMoney(modalLivePreview.matchProfitImpact)} Profit
                              </Text>
                            </BlockStack>
                          </InlineGrid>
                        </Box>
                      </BlockStack>
                    </Box>
                  </Modal.Section>
                </Modal>
              )}
            </>
          </PlanLockOverlay>
        )}
      </Box>
    </Page>
  );
}
