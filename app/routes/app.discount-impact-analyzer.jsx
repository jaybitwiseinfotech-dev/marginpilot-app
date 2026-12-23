import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate } from "react-router";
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
  ProgressBar,
  TextField,
  Select,
  IndexTable,
  Modal,
  Tabs,
  Scrollable,
  useBreakpoints,
} from "@shopify/polaris";
import {
  LightbulbIcon,
  ExportIcon,
  CashDollarIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import { buildShopifyProductLookup, findShopifyMatch } from "../utils/shopifyProductMatch";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics, calculateCompetitorEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL (paginated across all store products)
  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for discount impact:", err.message);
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
    console.warn("[Backend] Could not query MongoDB profiles for discount impact:", err.message);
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

  // 4. Fetch Created Sale Campaigns from AI Sales Forecasting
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
    console.warn("[Backend] Sale campaigns fetch error:", err.message);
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

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "discount-analyzer",
      moduleLabel: "Discount Impact Analyzer",
      title: "Synced catalog & discount impact simulator",
      description: "Refreshed product margins and break-even discount thresholds.",
      route: "/app/discount-impact-analyzer",
    });
  }

  return { ok: true };
};

export default function DiscountImpactAnalyzerPage() {
  const {
    shopifyProducts = [],
    mongoProfiles = [],
    hiddenCostSummary = null,
    saleCampaigns = [],
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Discount analyzer synced & refreshed",
    refreshToast: "Discount Impact Analyzer refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const getSaleProductVariantTitle = (sp) => {
    if (!sp) return "";
    if (sp.variantTitle && sp.variantTitle !== "Default Title") return sp.variantTitle;
    const matchedSaved =
      (mongoProfiles || []).find(
        (p) => p.productId === sp.productId && (!sp.variantId || p.variantId === sp.variantId)
      ) || (mongoProfiles || []).find((p) => p.productId === sp.productId);
    if (matchedSaved?.variantTitle && matchedSaved.variantTitle !== "Default Title") {
      return matchedSaved.variantTitle;
    }
    const matchedShopify = (shopifyProducts || []).find((p) => p.id === sp.productId);
    const matchedVariant =
      matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
      matchedShopify?.variants?.nodes?.find((v) => sp.sku && v.sku === sp.sku) ||
      matchedShopify?.variants?.nodes?.[0];
    const rawVar = matchedVariant?.title || "";
    return rawVar && rawVar !== "Default Title" ? rawVar : "";
  };

  // Tab State: 0 = Merchant Own Store, 1 = Competitor Benchmark
  const [selectedTab, setSelectedTab] = useState(0);
  const tabs = [
    {
      id: "merchant-discount-tab",
      content: "Merchant Own Store Discounts",
      panelID: "merchant-discount-panel",
    },
    {
      id: "competitor-discount-tab",
      content: "Competitor Store Benchmark Discounts",
      panelID: "competitor-discount-panel",
    },
  ];

  // Simulation State
  const [discountPercent, setDiscountPercent] = useState("15");
  const [customDiscountType, setCustomDiscountType] = useState("percent"); // "percent" | "dollar"
  const [customValue, setCustomValue] = useState("");
  const [selectedDiscountKeys, setSelectedDiscountKeys] = useState([]);
  const [tableCheckedKeys, setTableCheckedKeys] = useState([]);
  const [productDiscountOverrides, setProductDiscountOverrides] = useState({});
  const [preSaleUnitsSold, setPreSaleUnitsSold] = useState("0");
  const [unitsSoldOverrides] = useState({});

  // Pre-Sale Date Range State (before creating sale in AI Sales Forecasting)
  const localToday = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const localNextWeek = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const [preSaleStartDate, setPreSaleStartDate] = useState(localToday);
  const [preSaleEndDate, setPreSaleEndDate] = useState(localNextWeek);

  const preSaleDays = useMemo(() => {
    if (!preSaleStartDate || !preSaleEndDate) return 7;
    const s = new Date(`${preSaleStartDate}T00:00:00`);
    const e = new Date(`${preSaleEndDate}T00:00:00`);
    const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24));
    return Math.max(1, Number.isFinite(diff) ? diff + 1 : 7);
  }, [preSaleStartDate, preSaleEndDate]);

  // Search & Filter State
  const [searchValue] = useState("");
  const [selectedCollection] = useState("ALL");
  const [selectedTier] = useState("ALL");
  const [sortBy] = useState("loss_desc");

  // Selected product drilldown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);
  const [modalCustomDiscount, setModalCustomDiscount] = useState("15");
  const [customDiscountError, setCustomDiscountError] = useState("");
  const [modalDiscountError, setModalDiscountError] = useState("");

  // Active simulated discount rate
  const activeDiscountRate = useMemo(() => {
    if (customValue.trim() && !isNaN(parseFloat(customValue))) {
      return parseFloat(customValue);
    }
    return parseFloat(discountPercent) || 15.0;
  }, [discountPercent, customValue]);

  // Compute Analyzed Products under active simulation
  const analyzedCatalog = useMemo(() => {
    let rawList = [];
    const isCompetitorView = selectedTab === 1;

    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (isCompetitorView) {
      const compSaved = savedProfiles.filter(
        (p) =>
          p.hasCompetitorProfile ||
          (Array.isArray(p.competitors) && p.competitors.length > 0) ||
          (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
      );

      if (compSaved.length > 0) {
        rawList = compSaved.flatMap((sp, idx) => {
          const compsList =
            Array.isArray(sp.competitors) && sp.competitors.length > 0
              ? sp.competitors
              : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
                ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
                : [];

          return compsList.map((comp, cIdx) => {
            const compEco = calculateCompetitorEconomics(comp, sp, {
              hiddenCostSummary,
              compIdx: cIdx,
            });
            const compId = compEco.competitorId;
            const price = compEco.salePrice;
            const cogs = compEco.cogs;
            const ship = compEco.shippingCost;
            const gwRate = compEco.gatewayRate;
            const gwFixed = compEco.gatewayFixed;
            const gw = compEco.gatewayFee;
            const rLoss = compEco.returnLoss;
            const adSpend = compEco.adSpendPerUnit;
            const volume = Number(comp.monthlyVolume || comp.monthlyUnits || Math.max(30, Math.round(140 - idx * 15)));

            const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
            const matchedVariant =
              matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
              matchedShopify?.variants?.nodes?.[0];
            const rawVar = comp.variantTitle || sp.variantTitle || matchedVariant?.title || "";
            const variantTitle = rawVar && rawVar !== "Default Title" ? rawVar : "";

            return {
              productId: `comp-${sp.productId}-${compId}`,
              baseProductId: sp.productId,
              variantId: sp.variantId || "",
              variantTitle,
              title: comp.title || `${sp.title} (Competitor)`,
              storeName: comp.storeName || "Market Competitor",
              sku: `COMP-${sp.sku || idx + 1}`,
              imageUrl: comp.imageUrl || sp.imageUrl || "",
              collectionIds: sp.collectionIds || [],
              salePrice: price,
              cogs,
              packagingCost: compEco.packagingCost,
              handlingLabor: compEco.handlingLabor,
              carrierDeficit: compEco.carrierDeficit,
              shippingCost: ship,
              gatewayRate: gwRate,
              gatewayFixed: gwFixed,
              gatewayFee: gw,
              adSpendPerUnit: adSpend,
              discountPerUnit: compEco.discountPerUnit,
              returnRate: compEco.returnRate,
              returnCostPerUnit: compEco.returnCost,
              returnLoss: rLoss,
              monthlyVolume: volume,
            };
          });
        });
      }
    } else {
      // Merchant Store
      if (savedProfiles.length > 0) {
        const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
        rawList = savedProfiles.map((sp, idx) => {
          const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
            findShopifyMatch(shopifyLookup, {
              productId: sp.productId,
              variantId: sp.variantId,
              sku: sp.sku,
              title: sp.title,
            });
          const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];

          const volume = Number(sp.monthlyVolume || Math.max(20, Math.round(150 - idx * 15)));
          const rawVariantTitle = matchedVariant?.title || "";
          const variantTitle =
            sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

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
            adSpendPerUnit: eco.adSpendPerUnit,
            discountPerUnit: eco.discountPerUnit,
            returnRate: eco.returnRate,
            returnCostPerUnit: eco.returnCost,
            returnLoss: eco.returnLoss,
            totalCost: eco.totalCost,
            netProfit: eco.netProfit,
            netMarginPercent: eco.netMarginPercent,
            monthlyVolume: volume,
            inventoryCount:
              matchedVariant?.inventoryQuantity !== undefined &&
                matchedVariant?.inventoryQuantity !== null
                ? Math.max(0, Number(matchedVariant.inventoryQuantity))
                : Math.max(0, Number(sp.inventoryQuantity ?? sp.inventoryCount ?? 0)),
          };
        });
      }
    }

    // Process each product through discount math
    const processed = rawList.map((p) => {
      const regularPrice = Math.max(0.01, p.salePrice);
      const cogs = Number(p.cogs ?? 0);
      const pkgLabor = Number(p.pkgLabor ?? 0);
      const shippingCost = Number(p.shippingCost ?? 0);
      const gatewayRate = Number(p.paymentGatewayRate ?? 0.029);
      const gatewayFixed = Number(p.paymentGatewayFixed ?? 0.30);
      const regularGatewayFee = p.gatewayFee !== undefined ? Number(p.gatewayFee) : Number(((regularPrice * gatewayRate) + gatewayFixed).toFixed(2));
      const adSpendPerUnit = Number(p.adSpendPerUnit ?? 0);
      const existingDiscountPerUnit = Number(p.discountPerUnit ?? 0);
      const returnLoss = Number(p.returnLoss ?? 0);
      const monthlyVolume = Number.isFinite(p.monthlyVolume) ? p.monthlyVolume : 100;
      const rowKey = p.variantId || p.productId;
      const globalUnitsSold = Math.min(
        10000,
        Math.max(0, Math.round(Number(preSaleUnitsSold || 0)))
      );
      const predictedUnits =
        unitsSoldOverrides[rowKey] !== undefined
          ? Math.min(10000, Math.max(0, Math.round(Number(unitsSoldOverrides[rowKey]))))
          : globalUnitsSold;
      const isUnitsEdited = unitsSoldOverrides[rowKey] !== undefined;

      // Regular Baseline Loaded Cost & Net Profit
      const regularLoadedCost =
        p.totalCost !== undefined
          ? p.totalCost
          : Number((cogs + pkgLabor + shippingCost + regularGatewayFee + adSpendPerUnit + existingDiscountPerUnit + returnLoss).toFixed(2));
      const regularNetProfit =
        p.netProfit !== undefined
          ? p.netProfit
          : Number((regularPrice - regularLoadedCost).toFixed(2));
      const regularNetMargin =
        p.netMarginPercent !== undefined
          ? p.netMarginPercent
          : regularPrice > 0
            ? Number(((regularNetProfit / regularPrice) * 100).toFixed(1))
            : 0;

      // Discount Calculation (supports per-product override or store-wide, scoped per tab)
      const discountKey = isCompetitorView
        ? `competitor:${p.productId}`
        : `merchant:${p.variantId || p.productId}`;
      const itemOverride = productDiscountOverrides[discountKey];
      const effType = itemOverride ? itemOverride.type : customDiscountType;
      const effCustom = itemOverride ? itemOverride.customValue : customValue;
      const effRate = itemOverride
        ? (effCustom.trim() && !isNaN(parseFloat(effCustom)) ? parseFloat(effCustom) : parseFloat(itemOverride.percent) || 0)
        : activeDiscountRate;

      let discPercent = effRate;
      let discAmount = 0;

      if (effType === "dollar" && effCustom.trim() && !isNaN(parseFloat(effCustom))) {
        discAmount = Math.min(regularPrice, Math.max(0, parseFloat(effCustom)));
        discPercent = regularPrice > 0 ? Number(((discAmount / regularPrice) * 100).toFixed(1)) : 0;
      } else {
        discAmount = Number(((regularPrice * discPercent) / 100).toFixed(2));
      }

      const discountedPrice = Math.max(0, Number((regularPrice - discAmount).toFixed(2)));
      const discountedGatewayFee = discountedPrice > 0 ? Number(((discountedPrice * gatewayRate) + gatewayFixed).toFixed(2)) : 0;
      const discountedLoadedCost = Number((cogs + pkgLabor + shippingCost + discountedGatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const discountedNetProfit = Number((discountedPrice - discountedLoadedCost).toFixed(2));
      const discountedNetMargin = discountedPrice > 0 ? Number(((discountedNetProfit / discountedPrice) * 100).toFixed(1)) : 0;

      // Erosion & Dollar Sacrifice
      const profitSacrificedPerUnit = Number((regularNetProfit - discountedNetProfit).toFixed(2));
      const profitErosionPercent = regularNetProfit > 0 ? Math.min(999, Number(((profitSacrificedPerUnit / regularNetProfit) * 100).toFixed(1))) : 100;
      const monthlyBaselineProfit = Number((regularNetProfit * monthlyVolume).toFixed(2));
      const monthlyDiscountedProfit = Number((discountedNetProfit * monthlyVolume).toFixed(2));
      const monthlyProfitLoss = Number((monthlyBaselineProfit - monthlyDiscountedProfit).toFixed(2));

      // Break-Even Volume Surge
      let breakEvenVolumeSurgePercent = null;
      let breakEvenUnitsNeeded = null;
      if (discountedNetProfit > 0) {
        breakEvenVolumeSurgePercent = Number((((regularNetProfit / discountedNetProfit) - 1) * 100).toFixed(1));
        breakEvenUnitsNeeded = Math.ceil(monthlyBaselineProfit / discountedNetProfit);
      } else {
        breakEvenVolumeSurgePercent = -1; // Negative / impossible
        breakEvenUnitsNeeded = null;
      }

      // Max Safe Discount Floor (where unit profit hits $0.00)
      const fixedOverheadWithoutRate = cogs + pkgLabor + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
      const breakEvenPrice = Number((fixedOverheadWithoutRate / (1 - gatewayRate)).toFixed(2));
      const maxSafeDiscountAmount = Math.max(0, Number((regularPrice - breakEvenPrice).toFixed(2)));
      const maxSafeDiscountPercent = regularPrice > 0 ? Math.max(0, Number(((maxSafeDiscountAmount / regularPrice) * 100).toFixed(1))) : 0;

      // Tier Classification
      let safetyTier = "SAFE";
      let safetyLabel = "Profitable (>15%)";
      let safetyTone = "success";
      let recommendation = `Safe promotion. Preserves healthy ${discountedNetMargin}% net margin.`;

      if (discountedNetProfit <= 0 || discountedNetMargin < 5) {
        safetyTier = "DANGER_BLEED";
        safetyLabel = discountedNetProfit <= 0 ? "Outright Cash Loss" : "Critical (<5%)";
        safetyTone = "critical";
        recommendation = `Profit Killer! Erases ${profitErosionPercent}% of net profit. Cap discount to max ${maxSafeDiscountPercent}%.`;
      } else if (discountedNetMargin < 15) {
        safetyTier = "MARGIN_SQUEEZE";
        safetyLabel = "Margin Squeeze (5%-15%)";
        safetyTone = "warning";
        recommendation = `Tight squeeze. Requires +${breakEvenVolumeSurgePercent}% unit sales surge just to break even on profit dollars.`;
      }

      const stockProjectedRevenue = Number((discountedPrice * predictedUnits).toFixed(2));
      const stockProjectedCost = Number((discountedLoadedCost * predictedUnits).toFixed(2));
      const stockProjectedProfit = Number((discountedNetProfit * predictedUnits).toFixed(2));

      return {
        ...p,
        regularPrice,
        cogs,
        pkgLabor,
        shippingCost,
        gatewayFee: regularGatewayFee,
        discountedGatewayFee,
        adSpendPerUnit,
        returnLoss,
        monthlyVolume,
        regularLoadedCost,
        regularNetProfit,
        regularNetMargin,
        discPercent,
        discAmount,
        discountedPrice,
        discountedLoadedCost,
        discountedNetProfit,
        discountedNetMargin,
        profitSacrificedPerUnit,
        profitErosionPercent,
        monthlyBaselineProfit,
        monthlyDiscountedProfit,
        monthlyProfitLoss,
        breakEvenVolumeSurgePercent,
        breakEvenUnitsNeeded,
        maxSafeDiscountAmount,
        maxSafeDiscountPercent,
        safetyTier,
        safetyLabel,
        safetyTone,
        recommendation,
        predictedUnits,
        isUnitsEdited,
        stockProjectedRevenue,
        stockProjectedCost,
        stockProjectedProfit,
        discountKey,
      };
    });

    // Search query filter
    let filtered = processed;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      );
    }

    // Collection filter
    if (selectedCollection !== "ALL") {
      filtered = filtered.filter((p) => p.collectionIds && p.collectionIds.includes(selectedCollection));
    }

    // Severity Tier filter
    if (selectedTier !== "ALL") {
      filtered = filtered.filter((p) => p.safetyTier === selectedTier);
    }

    // Sorting
    filtered.sort((a, b) => {
      if (sortBy === "loss_desc") return b.monthlyProfitLoss - a.monthlyProfitLoss;
      if (sortBy === "erosion_desc") return b.profitErosionPercent - a.profitErosionPercent;
      if (sortBy === "margin_asc") return a.discountedNetMargin - b.discountedNetMargin;
      if (sortBy === "surge_desc") return (b.breakEvenVolumeSurgePercent || 9999) - (a.breakEvenVolumeSurgePercent || 9999);
      if (sortBy === "safe_floor_asc") return a.maxSafeDiscountPercent - b.maxSafeDiscountPercent;
      return 0;
    });

    return filtered;
  }, [selectedTab, mongoProfiles, shopifyProducts, hiddenCostSummary, activeDiscountRate, customDiscountType, customValue, productDiscountOverrides, preSaleUnitsSold, unitsSoldOverrides, searchValue, selectedCollection, selectedTier, sortBy]);

  const displayedCatalog = useMemo(() => {
    if (selectedDiscountKeys.length === 0) return analyzedCatalog;
    return analyzedCatalog.filter((item) =>
      selectedDiscountKeys.includes(item.discountKey)
    );
  }, [analyzedCatalog, selectedDiscountKeys]);

  const {
    setPage: setAnalyzedPage,
  } = usePagination(displayedCatalog);

  const effectiveDisplayRate = useMemo(() => {
    if (displayedCatalog.length === 0) return activeDiscountRate;
    const uniqueRates = Array.from(new Set(displayedCatalog.map((i) => i.discPercent)));
    return uniqueRates.length === 1 ? uniqueRates[0] : activeDiscountRate;
  }, [displayedCatalog, activeDiscountRate]);

  // Overall catalog summary KPIs (reflects targeted products when filtered via Apply Discount To)
  const stats = useMemo(() => {
    let totalBaselineMonthlyProfit = 0;
    let totalDiscountedMonthlyProfit = 0;
    let totalMonthlyLoss = 0;
    let dangerBleedCount = 0;
    let marginSqueezeCount = 0;
    let safeCount = 0;
    let sumMaxSafeDiscount = 0;
    let totalPredictedUnits = 0;
    let totalStockProjectedRevenue = 0;
    let totalStockProjectedCost = 0;
    let totalStockProjectedProfit = 0;

    displayedCatalog.forEach((item) => {
      totalBaselineMonthlyProfit += item.monthlyBaselineProfit;
      totalDiscountedMonthlyProfit += item.monthlyDiscountedProfit;
      totalMonthlyLoss += item.monthlyProfitLoss;
      sumMaxSafeDiscount += item.maxSafeDiscountPercent;
      totalPredictedUnits += item.predictedUnits || 0;
      totalStockProjectedRevenue += item.stockProjectedRevenue || 0;
      totalStockProjectedCost += item.stockProjectedCost || 0;
      totalStockProjectedProfit += item.stockProjectedProfit || 0;

      if (item.safetyTier === "DANGER_BLEED") dangerBleedCount++;
      else if (item.safetyTier === "MARGIN_SQUEEZE") marginSqueezeCount++;
      else safeCount++;
    });

    const count = displayedCatalog.length || 1;
    const avgMaxSafeDiscount = Number((sumMaxSafeDiscount / count).toFixed(1));
    const overallProfitErosionPercent = totalBaselineMonthlyProfit > 0 ? Number(((totalMonthlyLoss / totalBaselineMonthlyProfit) * 100).toFixed(1)) : 0;
    const avgVolumeSurgeNeeded = totalDiscountedMonthlyProfit > 0 ? Number((((totalBaselineMonthlyProfit / totalDiscountedMonthlyProfit) - 1) * 100).toFixed(1)) : -1;
    const stockProjectedMarginPct =
      totalStockProjectedRevenue > 0
        ? Number(((totalStockProjectedProfit / totalStockProjectedRevenue) * 100).toFixed(1))
        : 0;

    return {
      totalProducts: displayedCatalog.length,
      totalBaselineMonthlyProfit: Math.round(totalBaselineMonthlyProfit),
      totalDiscountedMonthlyProfit: Math.round(totalDiscountedMonthlyProfit),
      totalMonthlyLoss: Math.round(totalMonthlyLoss),
      overallProfitErosionPercent,
      avgMaxSafeDiscount,
      avgVolumeSurgeNeeded,
      dangerBleedCount,
      marginSqueezeCount,
      safeCount,
      totalPredictedUnits,
      totalStockProjectedRevenue: Number(totalStockProjectedRevenue.toFixed(2)),
      totalStockProjectedCost: Number(totalStockProjectedCost.toFixed(2)),
      totalStockProjectedProfit: Number(totalStockProjectedProfit.toFixed(2)),
      stockProjectedMarginPct,
    };
  }, [displayedCatalog]);

  // Productwise Created Sales Analysis (from AI Sales Forecasting)
  const [selectedCampaignProductKey, setSelectedCampaignProductKey] = useState("all");

  const normalizeCampaignProductKey = (sp) => {
    const raw = String(sp?.productId || "").trim();
    const numMatch = raw.match(/(\d+)$/);
    if (numMatch) return numMatch[1];
    if (raw) return raw.toLowerCase();
    return String(sp?.title || "").trim().toLowerCase();
  };

  const tabCreatedSales = useMemo(
    () =>
      (saleCampaigns || []).filter((c) =>
        selectedTab === 1 ? c.type === "competitor" : c.type !== "competitor"
      ),
    [saleCampaigns, selectedTab]
  );

  const campaignProductOptions = useMemo(() => {
    const map = new Map();
    for (const c of tabCreatedSales) {
      for (const sp of c.selectedProducts || []) {
        const key = normalizeCampaignProductKey(sp);
        if (key && !map.has(key)) {
          map.set(key, sp.title || `Product ${key}`);
        }
      }
    }
    for (const p of shopifyProducts || []) {
      const key = normalizeCampaignProductKey({ productId: p.id, title: p.title });
      if (key && !map.has(key)) {
        map.set(key, p.title || `Product ${key}`);
      }
    }
    const opts = [{ label: "All Products", value: "all" }];
    for (const [value, label] of map.entries()) {
      opts.push({ label, value });
    }
    return opts;
  }, [tabCreatedSales, shopifyProducts]);

  const filteredCreatedSales = useMemo(() => {
    if (selectedCampaignProductKey === "all") return tabCreatedSales;
    return tabCreatedSales.filter((c) =>
      (c.selectedProducts || []).some(
        (sp) => normalizeCampaignProductKey(sp) === selectedCampaignProductKey
      )
    );
  }, [tabCreatedSales, selectedCampaignProductKey]);

  const createdSalesWinners = useMemo(() => {
    if (filteredCreatedSales.length === 0) {
      return { mostUnitsSale: null, mostProfitSale: null, mostRevenueSale: null };
    }
    let mostUnitsSale = filteredCreatedSales[0];
    let mostProfitSale = filteredCreatedSales[0];
    let mostRevenueSale = filteredCreatedSales[0];

    for (const c of filteredCreatedSales) {
      const m = c.metrics || {};
      const u = Number(m.unitsSold || 0);
      const p = Number(m.netProfit || 0);
      const r = Number(m.netSales || 0);

      if (u > Number(mostUnitsSale.metrics?.unitsSold || 0)) mostUnitsSale = c;
      if (p > Number(mostProfitSale.metrics?.netProfit || 0)) mostProfitSale = c;
      if (r > Number(mostRevenueSale.metrics?.netSales || 0)) mostRevenueSale = c;
    }

    return { mostUnitsSale, mostProfitSale, mostRevenueSale };
  }, [filteredCreatedSales]);

  const createdSalesPagination = usePagination(filteredCreatedSales);

  const handleCloseModal = () => {
    setActiveModalProduct(null);
  };

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      "Product Title",
      "SKU",
      "Regular Price ($)",
      "Loaded Cost ($)",
      "Regular Profit ($)",
      "Regular Margin (%)",
      `Simulated Discount (${activeDiscountRate}%)`,
      "Discounted Price ($)",
      "Post-Discount Profit ($)",
      "Post-Discount Margin (%)",
      "Profit Sacrificed ($)",
      "Profit Erosion (%)",
      "Max Safe Discount (%)",
      "Volume Surge Needed (%)",
      "Safety Status",
    ];

    const rows = analyzedCatalog.map((p) => [
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.regularPrice.toFixed(2),
      p.regularLoadedCost.toFixed(2),
      p.regularNetProfit.toFixed(2),
      `${p.regularNetMargin}%`,
      `${p.discPercent}% (-$${p.discAmount.toFixed(2)})`,
      p.discountedPrice.toFixed(2),
      p.discountedNetProfit.toFixed(2),
      `${p.discountedNetMargin}%`,
      `-$${p.profitSacrificedPerUnit.toFixed(2)}`,
      `${p.profitErosionPercent}%`,
      `${p.maxSafeDiscountPercent}%`,
      p.breakEvenVolumeSurgePercent > 0 ? `+${p.breakEvenVolumeSurgePercent}%` : "Impossible (Negative Margin)",
      p.safetyLabel,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Discount_Impact_Analysis_${selectedTab === 0 ? "Merchant" : "Competitor"}_${activeDiscountRate}pct.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <Page
      title="Discount Impact Analyzer"
      subtitle="Calculates how discounts affect actual profit margins before campaigns run, preventing profit erosion (Doc Group B #8)."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Discount Impact CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Profit Leakage Detector",
          icon: CashDollarIcon,
          onAction: () => navigate("/app/profit-leakage-detector"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Discount Impact Analyzer..."
            description="Calculating discount safety floors, margin erosion, and break-even volume surges."
          />
        ) : (
          <>
            <BlockStack gap="500">
              {/* Specification Banner above the four boxes */}
              <Banner tone="info">
                <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                  <BlockStack gap="100">
                    <Text variant="headingSm" as="h4">
                      What Discount Impact Analyzer Does (Pre-Campaign Profit Protection)
                    </Text>
                    <Text variant="bodySm" as="p">
                      Calculates how discounts affect actual profit margins before promotional campaigns run, preventing profit erosion. Fixed overhead (COGS, freight, packaging, payment processor fees, marketing CAC, and returns) stays 100% fixed, so every dollar of markdown comes directly out of bottom-line profit. Evaluates both your stores catalog and competitor benchmarks to establish safe discount ceilings, identify cash-bleeding SKUs, and model break-even volume surges.
                    </Text>
                  </BlockStack>
                </InlineStack>
              </Banner>

              {/* Top 4 Summary KPI Cards */}
              <PlanLockOverlay
                isLocked={planLimits.lockDiscountKpiBoxes}
                title="Discount Impact Summary Locked"
                description="Discount impact summary metrics are not available on the Free plan. Upgrade to unlock."
              >
                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                  <Card>
                    <BlockStack gap="100">
                      <Text variant="headingXs" as="h6" tone="subdued" truncate>
                        PRE-SALE REVENUE
                      </Text>
                      <Text variant="heading2xl" as="p">
                        ${stats.totalStockProjectedRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                      <Text variant="bodyXs" as="p" tone="subdued" truncate>
                        {effectiveDisplayRate}% OFF • {stats.totalPredictedUnits.toLocaleString()} units ({preSaleDays}d)
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text variant="headingXs" as="h6" tone="subdued" truncate>
                        PRE-SALE NET PROFIT
                      </Text>
                      <Text
                        variant="heading2xl"
                        as="p"
                        tone={stats.totalStockProjectedProfit >= 0 ? "success" : "critical"}
                      >
                        ${stats.totalStockProjectedProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                      <Text
                        variant="bodyXs"
                        as="p"
                        tone={stats.stockProjectedMarginPct >= 15 ? "success" : stats.stockProjectedMarginPct > 0 ? "caution" : "critical"}
                        truncate
                      >
                        {stats.stockProjectedMarginPct}% margin • Cost -${stats.totalStockProjectedCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text variant="headingXs" as="h6" tone="subdued" truncate>
                        SAFE DISCOUNT CEILING
                      </Text>
                      <Text variant="heading2xl" as="p" tone="success">
                        {stats.avgMaxSafeDiscount}%
                      </Text>
                      <Text variant="bodyXs" as="p" tone={stats.dangerBleedCount > 0 ? "critical" : "subdued"} truncate>
                        Max safe discount • {stats.dangerBleedCount} bleeding SKU(s)
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text variant="headingXs" as="h6" tone="subdued" truncate>
                        TOP SALE PROFIT
                      </Text>
                      <Text
                        variant="heading2xl"
                        as="p"
                        tone={
                          createdSalesWinners.mostProfitSale &&
                            Number(createdSalesWinners.mostProfitSale?.metrics?.netProfit || 0) >= 0
                            ? "success"
                            : "subdued"
                        }
                      >
                        {createdSalesWinners.mostProfitSale
                          ? `$${Number(createdSalesWinners.mostProfitSale.metrics?.netProfit || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : "N/A"}
                      </Text>
                      <Text variant="bodyXs" as="p" tone="subdued" truncate>
                        {createdSalesWinners.mostProfitSale
                          ? `${createdSalesWinners.mostProfitSale.saleName} • ${Number(createdSalesWinners.mostUnitsSale?.metrics?.unitsSold || 0)} top units`
                          : `No created sales for ${selectedTab === 1 ? "competitor" : "your store"}`}
                      </Text>
                    </BlockStack>
                  </Card>
                </InlineGrid>
              </PlanLockOverlay>

              {/* Navigation Tabs between Merchant Store & Competitor Benchmark (Set below Top 4 Summary KPI Cards) */}
              <Card padding="0">
                <Tabs
                  tabs={tabs}
                  selected={selectedTab}
                  onSelect={(tabIndex) => {
                    setSelectedTab(tabIndex);
                    setSelectedDiscountKeys([]);
                    setTableCheckedKeys([]);
                    setAnalyzedPage(1);
                  }}
                  fitted
                />
              </Card>

              {/* Pre-Campaign Discount Simulation Toolbar Card */}
              <Card>
                {(() => {
                  const tabPrefix = selectedTab === 1 ? "competitor:" : "merchant:";
                  const validCatalogKeys = new Set(analyzedCatalog.map((item) => item.discountKey));
                  const targetKeys = (selectedDiscountKeys.length > 0 ? selectedDiscountKeys : tableCheckedKeys).filter(
                    (k) => validCatalogKeys.has(k)
                  );
                  const isAllSelected = targetKeys.length === 0;
                  const firstSelectedOverride = !isAllSelected ? productDiscountOverrides[targetKeys[0]] : null;
                  const currentPct = isAllSelected ? discountPercent : (firstSelectedOverride?.percent ?? discountPercent);
                  const currentType = isAllSelected ? customDiscountType : (firstSelectedOverride?.type ?? customDiscountType);
                  const currentCustom = isAllSelected ? customValue : (firstSelectedOverride?.customValue ?? customValue);
                  const hasAnyProductOverride = Object.keys(productDiscountOverrides).some((k) =>
                    k.startsWith(tabPrefix)
                  );

                  const clearCurrentTabOverrides = () => {
                    setProductDiscountOverrides((prev) => {
                      const next = {};
                      Object.entries(prev).forEach(([k, v]) => {
                        if (!k.startsWith(tabPrefix)) next[k] = v;
                      });
                      return next;
                    });
                  };

                  const handleSelectPreset = (rate) => {
                    if (isAllSelected) {
                      setDiscountPercent(rate);
                      setCustomValue("");
                      clearCurrentTabOverrides();
                    } else {
                      setProductDiscountOverrides((prev) => {
                        const next = { ...prev };
                        targetKeys.forEach((key) => {
                          next[key] = {
                            percent: rate,
                            type: currentType,
                            customValue: "",
                          };
                        });
                        return next;
                      });
                    }
                  };

                  const handleCustomValueChange = (val) => {
                    if (val !== "") {
                      const num = Number(val);
                      if (Number.isNaN(num) || num < 0) return;
                      if (currentType === "percent" && num > 100) return;

                      const oldNum = parseFloat(currentCustom) || 0;
                      const targetItems = isAllSelected
                        ? analyzedCatalog
                        : analyzedCatalog.filter((item) => targetKeys.includes(item.discountKey));

                      const wouldCauseNegative = targetItems.some((item) => {
                        const regularPrice = item.regularPrice || 0;
                        const discAmt =
                          currentType === "dollar"
                            ? Math.min(regularPrice, Math.max(0, num))
                            : (regularPrice * num) / 100;
                        const simPrice = Math.max(0, regularPrice - discAmt);
                        const simGw = simPrice > 0 ? simPrice * 0.029 + 0.3 : 0;
                        const simLoadedCost =
                          (item.cogs || 0) +
                          (item.pkgLabor || 0) +
                          (item.shippingCost || 0) +
                          simGw +
                          (item.adSpendPerUnit || 0) +
                          (item.returnLoss || 0);
                        const nextProfit = simPrice - simLoadedCost;
                        return nextProfit < 0 && (item.discountedNetProfit >= 0 || num > oldNum);
                      });

                      if (wouldCauseNegative) {
                        setCustomDiscountError(
                          "Not a valid value: total costs exceed selling price and would cause negative profit."
                        );
                        return;
                      }
                    }
                    setCustomDiscountError("");
                    if (isAllSelected) {
                      setCustomValue(val);
                      clearCurrentTabOverrides();
                    } else {
                      setProductDiscountOverrides((prev) => {
                        const next = { ...prev };
                        targetKeys.forEach((key) => {
                          next[key] = {
                            percent: currentPct,
                            type: currentType,
                            customValue: val,
                          };
                        });
                        return next;
                      });
                    }
                  };

                  const handleCustomTypeChange = (typeVal) => {
                    let clampedCustom = currentCustom;
                    if (typeVal === "percent" && currentCustom !== "") {
                      const num = Number(currentCustom);
                      if (!Number.isNaN(num) && num > 100) {
                        clampedCustom = "100";
                      }
                    }
                    if (isAllSelected) {
                      setCustomDiscountType(typeVal);
                      if (clampedCustom !== currentCustom) {
                        setCustomValue(clampedCustom);
                      }
                    } else {
                      setProductDiscountOverrides((prev) => {
                        const next = { ...prev };
                        targetKeys.forEach((key) => {
                          next[key] = {
                            percent: currentPct,
                            type: typeVal,
                            customValue: clampedCustom,
                          };
                        });
                        return next;
                      });
                    }
                  };

                  const uniqueProductButtons = [];
                  const productButtonMap = new Map();
                  analyzedCatalog.forEach((item) => {
                    const itemKey = item.discountKey;
                    const groupKey = itemKey;
                    if (!productButtonMap.has(groupKey)) {
                      const entry = {
                        groupKey,
                        title: item.title,
                        variantTitle: item.variantTitle,
                        storeName: item.storeName || "",
                        memberKeys: [itemKey],
                      };
                      productButtonMap.set(groupKey, entry);
                      uniqueProductButtons.push(entry);
                    } else {
                      productButtonMap.get(groupKey).memberKeys.push(itemKey);
                    }
                  });

                  const toggleProductGroup = (memberKeys) => {
                    setTableCheckedKeys([]);
                    setAnalyzedPage(1);
                    setSelectedDiscountKeys((prev) => {
                      const cleaned = prev.filter((k) => validCatalogKeys.has(k));
                      const allIn = memberKeys.every((k) => cleaned.includes(k));
                      if (allIn) {
                        return cleaned.filter((k) => !memberKeys.includes(k));
                      }
                      const next = new Set(cleaned);
                      memberKeys.forEach((k) => next.add(k));
                      return Array.from(next);
                    });
                  };

                  const getOverrideSummary = (memberKeys) => {
                    const firstKey = memberKeys.find((k) => productDiscountOverrides[k]);
                    if (!firstKey) return null;
                    const ov = productDiscountOverrides[firstKey];
                    const hasCustom = ov.customValue && String(ov.customValue).trim() !== "";
                    if (ov.type === "dollar" && hasCustom) {
                      return `$${ov.customValue} off`;
                    }
                    const pctVal = hasCustom ? ov.customValue : ov.percent;
                    return `${pctVal}%`;
                  };

                  return (
                    <BlockStack gap="400">
                      <BlockStack gap="200">
                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                          <InlineStack gap="200" blockAlign="center" wrap>
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              Apply Discount To:
                            </Text>
                            <Badge tone={isAllSelected ? "info" : "success"}>
                              {isAllSelected
                                ? `All Products (${uniqueProductButtons.length})`
                                : `${targetKeys.length} of ${uniqueProductButtons.length} Selected`}
                            </Badge>
                          </InlineStack>
                          <InlineStack gap="200" blockAlign="center" wrap>
                            {!isAllSelected && (
                              <Button
                                size="slim"
                                variant="plain"
                                onClick={() => {
                                  setSelectedDiscountKeys([]);
                                  setTableCheckedKeys([]);
                                  setAnalyzedPage(1);
                                }}
                              >
                                Clear Selection
                              </Button>
                            )}
                            {hasAnyProductOverride && (
                              <Button
                                size="slim"
                                tone="critical"
                                onClick={() => {
                                  clearCurrentTabOverrides();
                                  setSelectedDiscountKeys([]);
                                  setTableCheckedKeys([]);
                                }}
                              >
                                Reset Product Overrides
                              </Button>
                            )}
                          </InlineStack>
                        </InlineStack>

                        <Box
                          padding="300"
                          borderWidth="025"
                          borderColor="border"
                          borderRadius="200"
                          background="bg-surface-secondary"
                        >
                          {uniqueProductButtons.length === 0 ? (
                            <Text variant="bodySm" tone="subdued" as="p">
                              No {selectedTab === 1 ? "competitor benchmark" : "merchant store"} products available yet.
                            </Text>
                          ) : (
                            <Scrollable shadow>
                              <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="200">
                                <Button
                                  fullWidth
                                  size="slim"
                                  variant={isAllSelected ? "primary" : "secondary"}
                                  onClick={() => {
                                    setSelectedDiscountKeys([]);
                                    setTableCheckedKeys([]);
                                    setAnalyzedPage(1);
                                  }}
                                >
                                  {`All Products (${uniqueProductButtons.length})`}
                                </Button>
                                {applyProductLimit(uniqueProductButtons, planLimits.productLimit).map((group) => {
                                  const isPicked = group.memberKeys.some((k) => targetKeys.includes(k));
                                  const hasVariant =
                                    group.variantTitle && group.variantTitle !== "Default Title";
                                  const overrideLabel = getOverrideSummary(group.memberKeys);
                                  const labelParts = [group.title];
                                  if (hasVariant) {
                                    labelParts.push(`(${group.variantTitle})`);
                                  }
                                  if (selectedTab === 1 && group.storeName) {
                                    labelParts.push(`• ${group.storeName}`);
                                  }
                                  if (overrideLabel) {
                                    labelParts.push(`[${overrideLabel}]`);
                                  }
                                  return (
                                    <Button
                                      key={group.groupKey}
                                      fullWidth
                                      size="slim"
                                      variant={isPicked ? "primary" : "secondary"}
                                      onClick={() => toggleProductGroup(group.memberKeys)}
                                    >
                                      {labelParts.join(" ")}
                                    </Button>
                                  );
                                })}
                              </InlineGrid>
                            </Scrollable>
                          )}
                        </Box>

                        <Text variant="bodyXs" tone="subdued" as="p">
                          {uniqueProductButtons.length === 0
                            ? `Add ${selectedTab === 1 ? "competitor benchmark" : "merchant store"} products to simulate targeted discounts.`
                            : isAllSelected
                              ? "All Products active: discount applies to every product in this tab. Click any product option above to target 1 or multiple products."
                              : `Targeting ${targetKeys.length} selected product${targetKeys.length === 1 ? "" : "s"}: discount changes and projections apply only to your selected product${targetKeys.length === 1 ? "" : "s"}.`}
                        </Text>
                      </BlockStack>

                      <InlineStack gap="300" blockAlign="center" wrap>
                        <Box width={mdUp ? "auto" : "100%"}>
                          <Text variant="bodyMd" fontWeight="bold">
                            Proposed Discount Depth:
                          </Text>
                        </Box>
                        {["0", "5", "10", "15", "20", "25", "30"].map((rate) => {
                          const active = currentPct === rate && !currentCustom.trim();
                          return (
                            <Button
                              key={rate}
                              pressed={active}
                              variant={active ? "primary" : "secondary"}
                              size="slim"
                              onClick={() => handleSelectPreset(rate)}
                            >
                              {rate === "0" ? "0% (No Promo)" : `${rate}% Off`}
                            </Button>
                          );
                        })}

                        <Box width={mdUp ? "auto" : "100%"}>
                          <InlineStack gap="300" blockAlign="center" wrap>
                            <Box minWidth={mdUp ? "150px" : "100%"} maxWidth={mdUp ? "150px" : "100%"}>
                              <DollarField
                                label="Custom Value"
                                labelHidden
                                min={0}
                                max={currentType === "percent" ? 100 : 100000}
                                value={currentCustom}
                                onChange={handleCustomValueChange}
                                error={customDiscountError}
                                placeholder="Custom % or $"
                                autoComplete="off"
                                clearButton
                                disabled={planLimits.lockDiscountCustomInput}
                                onClearButtonClick={() => handleCustomValueChange("")}
                              />
                            </Box>
                            <Box minWidth={mdUp ? "140px" : "100%"}>
                              <Select
                                label="Type"
                                labelHidden
                                disabled={planLimits.lockDiscountCustomInput}
                                options={[
                                  { label: "% Percent Off", value: "percent" },
                                  { label: "$ Dollar Off", value: "dollar" },
                                ]}
                                value={currentType}
                                onChange={handleCustomTypeChange}
                              />
                            </Box>
                          </InlineStack>
                        </Box>
                      </InlineStack>

                      <Divider />

                      {/* Pre-Sale Units Sold & Date Range Projection (Before Creating Sale) */}
                      <Box
                        padding="300"
                        borderWidth="025"
                        borderColor="border"
                        borderRadius="200"
                        background="bg-surface-secondary"
                      >
                        <BlockStack gap="300">
                          <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                            <BlockStack gap="050">
                              <Text variant="headingSm" as="h4">
                                Pre-Sale Units Sold &amp; Date Range Projection ({effectiveDisplayRate}% OFF)
                              </Text>
                              <Text variant="bodyXs" tone="subdued" as="p">
                                Enter Start Date, End Date ({preSaleStartDate} to {preSaleEndDate} • {preSaleDays} day(s)) and Predicted Units Sold to calculate Revenue, Cost Deduction, Net Profit &amp; Margin before creating a sale in AI Sales Forecasting.
                              </Text>
                            </BlockStack>
                            <Badge tone="info">{`${stats.totalPredictedUnits.toLocaleString()} Predicted Units Sold`}</Badge>
                          </InlineStack>

                          <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                            <TextField
                              label="Start Date"
                              type="date"
                              min={localToday}
                              value={preSaleStartDate}
                              onChange={(val) => {
                                const next = val && val < localToday ? localToday : val;
                                setPreSaleStartDate(next);
                                if (next && preSaleEndDate && preSaleEndDate < next) {
                                  setPreSaleEndDate(next);
                                }
                              }}
                              autoComplete="off"
                            />
                            <TextField
                              label="End Date"
                              type="date"
                              min={preSaleStartDate || localToday}
                              value={preSaleEndDate}
                              onChange={(val) => {
                                const minD = preSaleStartDate || localToday;
                                setPreSaleEndDate(val && val < minD ? minD : val);
                              }}
                              autoComplete="off"
                            />
                            <Box
                              role="presentation"
                              onKeyDown={(e) => {
                                if (["+", "-", "e", "E", "."].includes(e.key)) e.preventDefault();
                              }}
                            >
                              <TextField
                                label="Units Sold (Editable)"
                                type="number"
                                min={0}
                                max={10000}
                                value={preSaleUnitsSold}
                                onChange={(val) => {
                                  const cleaned = String(val || "").replace(/[^0-9]/g, "");
                                  if (cleaned === "") {
                                    setPreSaleUnitsSold("");
                                    return;
                                  }
                                  const num = Number(cleaned);
                                  setPreSaleUnitsSold(num > 10000 ? "10000" : String(num));
                                }}
                                helpText="Max 10,000 units (applies across products or edit per product below)"
                                autoComplete="off"
                              />
                            </Box>
                          </InlineGrid>

                          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued">
                                Projected Revenue ({stats.totalPredictedUnits.toLocaleString()} units)
                              </Text>
                              <Text variant="headingMd" fontWeight="bold">
                                ${stats.totalStockProjectedRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued">
                                Projected Cost Deduction
                              </Text>
                              <Text variant="headingMd" fontWeight="bold" tone="critical">
                                -${stats.totalStockProjectedCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued">
                                Projected Net Profit
                              </Text>
                              <Text
                                variant="headingMd"
                                fontWeight="bold"
                                tone={stats.totalStockProjectedProfit >= 0 ? "success" : "critical"}
                              >
                                ${stats.totalStockProjectedProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text variant="bodyXs" tone="subdued">
                                Projected Margin
                              </Text>
                              <Text
                                variant="headingMd"
                                fontWeight="bold"
                                tone={stats.stockProjectedMarginPct >= 15 ? "success" : stats.stockProjectedMarginPct > 0 ? "caution" : "critical"}
                              >
                                {stats.stockProjectedMarginPct}%
                              </Text>
                            </BlockStack>
                          </InlineGrid>
                        </BlockStack>
                      </Box>

                      {/* Visual Margin Sensitivity Bar */}
                      <BlockStack gap="150">
                        <InlineStack align="space-between">
                          <Text variant="bodySm" fontWeight="semibold">
                            Catalog Margin Health Under {effectiveDisplayRate}% Discount Simulation
                          </Text>
                          <Text variant="bodyXs" tone="subdued">
                            {stats.safeCount} Safe &bull; {stats.marginSqueezeCount} Squeeze &bull; {stats.dangerBleedCount} Bleeding
                          </Text>
                        </InlineStack>
                        <ProgressBar
                          progress={Math.round((stats.safeCount / (stats.totalProducts || 1)) * 100)}
                          tone={stats.dangerBleedCount > 0 ? "critical" : stats.marginSqueezeCount > 0 ? "highlight" : "success"}
                          size="small"
                        />
                      </BlockStack>
                    </BlockStack>
                  );
                })()}
              </Card>

              {/* Created Sales Winners & Productwise Performance (from AI Sales Forecasting) */}
              <PlanLockOverlay
                isLocked={planLimits.lockDiscountSalesWinners}
                title="Created Sales Performance Locked"
                description="Created Sales Performance & Top Winners require Essential or Professional plan. Upgrade to unlock."
              >
                <Card>
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                      <BlockStack gap="050">
                        <Text variant="headingMd" as="h2">
                          Created Sales Performance &amp; Top Winners (Productwise)
                        </Text>
                        <Text variant="bodySm" tone="subdued" as="p">
                          Shows which created sales generated the most units sold, highest net profit (after all cost deductions), and highest revenue — filterable productwise.
                        </Text>
                      </BlockStack>
                      <InlineStack gap="200" blockAlign="center" wrap>
                        <Box minWidth="240px">
                          <Select
                            label="Filter by Product"
                            labelHidden
                            options={campaignProductOptions}
                            value={selectedCampaignProductKey}
                            onChange={setSelectedCampaignProductKey}
                          />
                        </Box>
                        <Button size="slim" onClick={() => navigate("/app/sales-forecasting")}>
                          Manage Sales
                        </Button>
                      </InlineStack>
                    </InlineStack>

                    {filteredCreatedSales.length > 0 ? (
                      <BlockStack gap="400">
                        {/* Top 3 Winning Sales Highlight Cards */}
                        <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                          {[
                            {
                              key: "most-units",
                              badge: "Most Units Sold",
                              tone: "info",
                              sale: createdSalesWinners.mostUnitsSale,
                              primaryValue: `${Number(createdSalesWinners.mostUnitsSale?.metrics?.unitsSold || 0).toLocaleString()} units`,
                              subText: `Rev $${Number(createdSalesWinners.mostUnitsSale?.metrics?.netSales || 0).toFixed(2)} • Profit $${Number(createdSalesWinners.mostUnitsSale?.metrics?.netProfit || 0).toFixed(2)}`,
                            },
                            {
                              key: "most-profit",
                              badge: "Most Profit Generated",
                              tone: "success",
                              sale: createdSalesWinners.mostProfitSale,
                              primaryValue: `$${Number(createdSalesWinners.mostProfitSale?.metrics?.netProfit || 0).toFixed(2)}`,
                              subText: `${createdSalesWinners.mostProfitSale?.metrics?.marginPercent || 0}% margin • Costs -$${Number(createdSalesWinners.mostProfitSale?.metrics?.totalAllCosts || 0).toFixed(2)}`,
                            },
                            {
                              key: "most-revenue",
                              badge: "Most Revenue Generated",
                              tone: "warning",
                              sale: createdSalesWinners.mostRevenueSale,
                              primaryValue: `$${Number(createdSalesWinners.mostRevenueSale?.metrics?.netSales || 0).toFixed(2)}`,
                              subText: `${Number(createdSalesWinners.mostRevenueSale?.metrics?.unitsSold || 0)} units • Costs -$${Number(createdSalesWinners.mostRevenueSale?.metrics?.totalAllCosts || 0).toFixed(2)}`,
                            },
                          ].map((winner) => (
                            <Box
                              key={winner.key}
                              padding="300"
                              borderWidth="025"
                              borderColor="border"
                              borderRadius="200"
                              background="bg-surface-secondary"
                            >
                              <BlockStack gap="150">
                                <InlineStack align="space-between" blockAlign="center" gap="100">
                                  <Badge tone={winner.tone}>{winner.badge}</Badge>
                                  <Badge size="small">{`${winner.sale?.discountPercent || 0}% OFF`}</Badge>
                                </InlineStack>
                                <InlineStack align="space-between" blockAlign="center" gap="100" wrap>
                                  <Text variant="headingSm" as="h3">
                                    {winner.sale?.saleName || "—"}
                                  </Text>
                                  {winner.sale && (
                                    <Badge
                                      size="small"
                                      tone={winner.sale.type === "competitor" ? "warning" : "info"}
                                    >
                                      {winner.sale.type === "competitor"
                                        ? `Competitor: ${winner.sale.competitorStoreName || "Store"}`
                                        : "Your Store"}
                                    </Badge>
                                  )}
                                </InlineStack>
                                <Text variant="headingLg" as="p" fontWeight="bold" tone={winner.key === "most-profit" ? "success" : "base"}>
                                  {winner.primaryValue}
                                </Text>
                                {(winner.sale?.selectedProducts || []).length > 0 && (
                                  <InlineStack gap="100" blockAlign="center" wrap>
                                    {(winner.sale.selectedProducts || []).map((sp, spIdx) => {
                                      const varTitle = getSaleProductVariantTitle(sp);
                                      return (
                                        <InlineStack key={`${sp.productId || sp.title || spIdx}-${spIdx}`} gap="100" blockAlign="center" wrap={false}>
                                          <Text as="span" variant="bodyXs" tone="subdued">
                                            {sp.title}
                                          </Text>
                                          {varTitle && (
                                            <Badge tone="attention" size="small">
                                              {varTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                      );
                                    })}
                                  </InlineStack>
                                )}
                                <Text variant="bodyXs" tone="subdued" as="p">
                                  {winner.subText}
                                </Text>
                              </BlockStack>
                            </Box>
                          ))}
                        </InlineGrid>

                        {/* Productwise Created Sales Breakdown Table (Desktop) / Card List (Mobile) */}
                        {mdUp ? (
                          <IndexTable
                            resourceName={{ singular: "created sale", plural: "created sales" }}
                            itemCount={createdSalesPagination.paginatedItems.length}
                            selectable={false}
                            headings={[
                              { title: "Sale Name" },
                              { title: "Products" },
                              { title: "Discount" },
                              { title: "Units Sold" },
                              { title: "Revenue" },
                              { title: "All Costs Deducted" },
                              { title: "Net Profit & Margin" },
                            ]}
                          >
                            {createdSalesPagination.paginatedItems.map((camp, idx) => {
                              const isUnitsWinner =
                                String(camp._id) === String(createdSalesWinners.mostUnitsSale?._id) &&
                                Number(camp.metrics?.unitsSold || 0) > 0;
                              const isProfitWinner =
                                String(camp._id) === String(createdSalesWinners.mostProfitSale?._id) &&
                                Number(camp.metrics?.netProfit || 0) > 0;
                              const isRevenueWinner =
                                String(camp._id) === String(createdSalesWinners.mostRevenueSale?._id) &&
                                Number(camp.metrics?.netSales || 0) > 0;

                              return (
                                <IndexTable.Row
                                  id={`dia-sale-${camp._id}-${idx}`}
                                  key={`dia-sale-${camp._id}-${idx}`}
                                  position={idx}
                                >
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {camp.saleName}
                                      </Text>
                                      <InlineStack gap="100" wrap>
                                        <Badge
                                          size="small"
                                          tone={camp.type === "competitor" ? "warning" : "info"}
                                        >
                                          {camp.type === "competitor"
                                            ? `Competitor: ${camp.competitorStoreName || "Store"}`
                                            : "Your Store"}
                                        </Badge>
                                        {camp.type !== "competitor" && (
                                          <Badge
                                            tone={
                                              camp.status === "active"
                                                ? "success"
                                                : camp.status === "scheduled"
                                                  ? "info"
                                                  : "subdued"
                                            }
                                          >
                                            {camp.status === "active"
                                              ? "Active Live"
                                              : camp.status === "scheduled"
                                                ? "Scheduled"
                                                : "Ended"}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    {(camp.selectedProducts || []).length > 0 ? (
                                      <InlineStack gap="100" blockAlign="center" wrap>
                                        {(camp.selectedProducts || []).map((sp, spIdx) => {
                                          const varTitle = getSaleProductVariantTitle(sp);
                                          return (
                                            <InlineStack key={`${sp.productId || sp.title || spIdx}-${spIdx}`} gap="100" blockAlign="center" wrap={false}>
                                              <Text as="span" variant="bodyXs">
                                                {sp.title}
                                                {spIdx < (camp.selectedProducts || []).length - 1 && !varTitle ? "," : ""}
                                              </Text>
                                              {varTitle && (
                                                <Badge tone="attention" size="small">
                                                  {varTitle}
                                                </Badge>
                                              )}
                                            </InlineStack>
                                          );
                                        })}
                                      </InlineStack>
                                    ) : (
                                      <Text as="span" variant="bodyXs">
                                        {`${(camp.selectedProducts || []).length} product(s)`}
                                      </Text>
                                    )}
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone="warning">{`${camp.discountPercent}% OFF`}</Badge>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="100" blockAlign="center">
                                      <Text as="span" fontWeight="bold">
                                        {Number(camp.metrics?.unitsSold || 0).toLocaleString()} units
                                      </Text>
                                      {isUnitsWinner && <Badge tone="info" size="small">Top Units</Badge>}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="100" blockAlign="center">
                                      <Text as="span" fontWeight="semibold">
                                        ${Number(camp.metrics?.netSales || 0).toFixed(2)}
                                      </Text>
                                      {isRevenueWinner && <Badge tone="warning" size="small">Top Rev</Badge>}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" tone="critical">
                                        -${Number(camp.metrics?.totalAllCosts || 0).toFixed(2)}
                                      </Text>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        COGS ${Number(camp.metrics?.totalCogs || 0).toFixed(2)} • Ship ${Number(camp.metrics?.totalShippingCost || 0).toFixed(2)} • Fee ${Number(camp.metrics?.totalGatewayFee || 0).toFixed(2)}
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <InlineStack gap="100" blockAlign="center">
                                        <Text
                                          as="span"
                                          fontWeight="bold"
                                          tone={Number(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}
                                        >
                                          ${Number(camp.metrics?.netProfit || 0).toFixed(2)}
                                        </Text>
                                        {isProfitWinner && <Badge tone="success" size="small">Top Profit</Badge>}
                                      </InlineStack>
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        {camp.metrics?.marginPercent || 0}% margin
                                      </Text>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              );
                            })}
                          </IndexTable>
                        ) : (
                          <BlockStack gap="300">
                            {createdSalesPagination.paginatedItems.map((camp, idx) => {
                              const isUnitsWinner =
                                String(camp._id) === String(createdSalesWinners.mostUnitsSale?._id) &&
                                Number(camp.metrics?.unitsSold || 0) > 0;
                              const isProfitWinner =
                                String(camp._id) === String(createdSalesWinners.mostProfitSale?._id) &&
                                Number(camp.metrics?.netProfit || 0) > 0;
                              const isRevenueWinner =
                                String(camp._id) === String(createdSalesWinners.mostRevenueSale?._id) &&
                                Number(camp.metrics?.netSales || 0) > 0;

                              return (
                                <Box
                                  key={`dia-sale-mobile-${camp._id}-${idx}`}
                                  padding="300"
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="200"
                                  background="bg-surface-secondary"
                                >
                                  <BlockStack gap="250">
                                    <InlineStack align="space-between" blockAlign="start" gap="200" wrap>
                                      <BlockStack gap="100">
                                        <Text as="h3" variant="headingSm" fontWeight="semibold">
                                          {camp.saleName}
                                        </Text>
                                        <InlineStack gap="100" wrap>
                                          <Badge
                                            size="small"
                                            tone={camp.type === "competitor" ? "warning" : "info"}
                                          >
                                            {camp.type === "competitor"
                                              ? `Competitor: ${camp.competitorStoreName || "Store"}`
                                              : "Your Store"}
                                          </Badge>
                                          {camp.type !== "competitor" && (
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
                                                ? "Active Live"
                                                : camp.status === "scheduled"
                                                  ? "Scheduled"
                                                  : "Ended"}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                      </BlockStack>
                                      <Badge tone="warning">{`${camp.discountPercent}% OFF`}</Badge>
                                    </InlineStack>

                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyXs" tone="subdued">
                                        Products
                                      </Text>
                                      {(camp.selectedProducts || []).length > 0 ? (
                                        <InlineStack gap="100" blockAlign="center" wrap>
                                          {(camp.selectedProducts || []).map((sp, spIdx) => {
                                            const varTitle = getSaleProductVariantTitle(sp);
                                            return (
                                              <InlineStack key={`${sp.productId || sp.title || spIdx}-${spIdx}`} gap="100" blockAlign="center" wrap={false}>
                                                <Text as="span" variant="bodyXs">
                                                  {sp.title}
                                                  {spIdx < (camp.selectedProducts || []).length - 1 && !varTitle ? "," : ""}
                                                </Text>
                                                {varTitle && (
                                                  <Badge tone="attention" size="small">
                                                    {varTitle}
                                                  </Badge>
                                                )}
                                              </InlineStack>
                                            );
                                          })}
                                        </InlineStack>
                                      ) : (
                                        <Text as="span" variant="bodyXs">
                                          {`${(camp.selectedProducts || []).length} product(s)`}
                                        </Text>
                                      )}
                                    </BlockStack>

                                    <InlineGrid columns={2} gap="200">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Units Sold
                                        </Text>
                                        <InlineStack gap="100" blockAlign="center" wrap>
                                          <Text as="span" variant="bodySm" fontWeight="bold">
                                            {Number(camp.metrics?.unitsSold || 0).toLocaleString()} units
                                          </Text>
                                          {isUnitsWinner && <Badge tone="info" size="small">Top Units</Badge>}
                                        </InlineStack>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Revenue
                                        </Text>
                                        <InlineStack gap="100" blockAlign="center" wrap>
                                          <Text as="span" variant="bodySm" fontWeight="semibold">
                                            ${Number(camp.metrics?.netSales || 0).toFixed(2)}
                                          </Text>
                                          {isRevenueWinner && <Badge tone="warning" size="small">Top Rev</Badge>}
                                        </InlineStack>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          All Costs Deducted
                                        </Text>
                                        <Text as="span" variant="bodySm" tone="critical">
                                          -${Number(camp.metrics?.totalAllCosts || 0).toFixed(2)}
                                        </Text>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          COGS ${Number(camp.metrics?.totalCogs || 0).toFixed(2)} • Ship ${Number(camp.metrics?.totalShippingCost || 0).toFixed(2)} • Fee ${Number(camp.metrics?.totalGatewayFee || 0).toFixed(2)}
                                        </Text>
                                      </BlockStack>

                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          Net Profit &amp; Margin
                                        </Text>
                                        <InlineStack gap="100" blockAlign="center" wrap>
                                          <Text
                                            as="span"
                                            variant="bodySm"
                                            fontWeight="bold"
                                            tone={Number(camp.metrics?.netProfit || 0) >= 0 ? "success" : "critical"}
                                          >
                                            ${Number(camp.metrics?.netProfit || 0).toFixed(2)}
                                          </Text>
                                          {isProfitWinner && <Badge tone="success" size="small">Top Profit</Badge>}
                                        </InlineStack>
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {camp.metrics?.marginPercent || 0}% margin
                                        </Text>
                                      </BlockStack>
                                    </InlineGrid>
                                  </BlockStack>
                                </Box>
                              );
                            })}
                          </BlockStack>
                        )}
                        <ListPagination
                          page={createdSalesPagination.page}
                          totalPages={createdSalesPagination.totalPages}
                          totalItems={createdSalesPagination.totalItems}
                          onPageChange={createdSalesPagination.setPage}
                        />
                      </BlockStack>
                    ) : (
                      <Banner tone="info">
                        No created sales found for this product yet. Create a sale in AI Sales Forecasting to track units sold, revenue, deducted costs, and profit winners.
                      </Banner>
                    )}
                  </BlockStack>
                </Card>
              </PlanLockOverlay>

            </BlockStack>

            {/* Drilldown "Inspect & Simulate Discount" Modal */}
            {activeModalProduct && (
              <Modal
                open={Boolean(activeModalProduct)}
                onClose={handleCloseModal}
                title={`Discount Impact Simulation: ${activeModalProduct.title}`}
                primaryAction={{
                  content: "Optimize Price in Smart Pricing Advisor",
                  icon: LightbulbIcon,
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
                        title={`Discount Safety Status: ${activeModalProduct.safetyLabel}`}
                        tone={activeModalProduct.safetyTone}
                      >
                        <p>{activeModalProduct.recommendation}</p>
                      </Banner>

                      <InlineGrid columns={2} gap="300">
                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="subdued">Regular Retail Price</Text>
                          <Text variant="headingMd">${activeModalProduct.regularPrice.toFixed(2)}</Text>
                        </Box>
                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="subdued">Loaded Cost / Unit</Text>
                          <Text variant="headingMd">${activeModalProduct.regularLoadedCost.toFixed(2)}</Text>
                        </Box>
                        <Box background="bg-surface-success-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="success">Regular Net Profit</Text>
                          <Text variant="headingMd" tone="success">
                            ${activeModalProduct.regularNetProfit.toFixed(2)} ({activeModalProduct.regularNetMargin}%)
                          </Text>
                        </Box>
                        <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                          <Text variant="bodyXs" tone="caution">Max Safe Discount Floor</Text>
                          <Text variant="headingMd" tone="caution">
                            Max {activeModalProduct.maxSafeDiscountPercent}% (-${activeModalProduct.maxSafeDiscountAmount.toFixed(2)})
                          </Text>
                        </Box>
                      </InlineGrid>

                      {/* Doc Section 3: Where the Profit Actually Goes Breakdown */}
                      <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between">
                            <Text variant="bodySm" fontWeight="bold">Where the Profit Actually Goes (Doc Section 3):</Text>
                            <Badge tone="info">Per Unit Breakdown</Badge>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">Regular Sale Price</Text>
                            <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.regularPrice.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: product cost (COGS)</Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.cogs.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: shipping</Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.shippingCost.toFixed(2)}</Text>
                          </InlineStack>
                          {(activeModalProduct.pkgLabor || 0) > 0 && (
                            <InlineStack align="space-between">
                              <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: packaging &amp; fulfillment labor</Text>
                              <Text variant="bodyXs" tone="critical">-${Number(activeModalProduct.pkgLabor).toFixed(2)}</Text>
                            </InlineStack>
                          )}
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: payment / transaction fees</Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: advertising expense (CAC)</Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: returns (amortized)</Text>
                            <Text variant="bodyXs" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodySm" fontWeight="bold" tone="success">Baseline Unit Profit</Text>
                            <Text variant="bodySm" fontWeight="bold" tone="success">
                              ${activeModalProduct.regularNetProfit.toFixed(2)} ({activeModalProduct.regularNetMargin}%)
                            </Text>
                          </InlineStack>
                        </BlockStack>
                      </Box>

                      <Divider />

                      {/* Interactive Modal Slider / Simulation */}
                      <BlockStack gap="200">
                        <Text variant="headingSm" as="h4">
                          Test Custom Discount On This Product
                        </Text>
                        <PercentageField
                          label="Simulated Discount Percentage (%)"
                          min={0}
                          max={100}
                          value={modalCustomDiscount}
                          error={modalDiscountError}
                          onChange={(val) => {
                            if (val !== "" && activeModalProduct) {
                              const calcModalProfit = (pctStr) => {
                                const pct = parseFloat(pctStr) || 0;
                                const discAmt = (activeModalProduct.regularPrice * pct) / 100;
                                const simP = Math.max(0, activeModalProduct.regularPrice - discAmt);
                                const simGw = simP > 0 ? simP * 0.029 + 0.3 : 0;
                                const simCost =
                                  activeModalProduct.cogs +
                                  (activeModalProduct.pkgLabor || 0) +
                                  activeModalProduct.shippingCost +
                                  simGw +
                                  activeModalProduct.adSpendPerUnit +
                                  activeModalProduct.returnLoss;
                                return simP - simCost;
                              };
                              const curProfit = calcModalProfit(modalCustomDiscount);
                              const nextProfit = calcModalProfit(val);
                              const oldNum = parseFloat(modalCustomDiscount) || 0;
                              const newNum = parseFloat(val) || 0;
                              if (nextProfit < 0 && (curProfit >= 0 || newNum > oldNum)) {
                                setModalDiscountError(
                                  "Not a valid value: total costs exceed selling price and would cause negative profit."
                                );
                                return;
                              }
                            }
                            setModalDiscountError("");
                            setModalCustomDiscount(val);
                          }}
                          helpText="See immediate impact on post-discount cash margin and required volume surge."
                        />

                        {(() => {
                          const simPct = parseFloat(modalCustomDiscount) || 0;
                          const simDiscountAmount = (activeModalProduct.regularPrice * simPct) / 100;
                          const simPrice = Math.max(0, activeModalProduct.regularPrice - simDiscountAmount);
                          const simGateway = simPrice > 0 ? (simPrice * 0.029 + 0.3) : 0;
                          const simLoadedCost = activeModalProduct.cogs + (activeModalProduct.pkgLabor || 0) + activeModalProduct.shippingCost + simGateway + activeModalProduct.adSpendPerUnit + activeModalProduct.returnLoss;
                          const simProfit = simPrice - simLoadedCost;
                          const simMargin = simPrice > 0 ? (simProfit / simPrice) * 100 : 0;
                          const simSurge = simProfit > 0 ? Math.round(((activeModalProduct.regularNetProfit / simProfit) - 1) * 100) : -1;

                          return (
                            <Box
                              background={simProfit > 0 && simMargin >= 15 ? "bg-surface-success-subdued" : simProfit > 0 ? "bg-surface-warning-subdued" : "bg-surface-critical-subdued"}
                              padding="400"
                              borderRadius="200"
                            >
                              <InlineStack align="space-between" blockAlign="center">
                                <BlockStack gap="050">
                                  <Text variant="bodyMd" fontWeight="semibold" tone={simProfit > 0 ? "success" : "critical"}>
                                    Discounted Price: ${simPrice.toFixed(2)} (-${simDiscountAmount.toFixed(2)})
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued">
                                    Post-Discount Margin: {simMargin.toFixed(1)}% (${simProfit.toFixed(2)} / unit)
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050" align="end">
                                  <Text variant="headingSm" tone={simProfit > 0 ? "success" : "critical"}>
                                    {simSurge > 0 ? `+${simSurge}% Sales Needed` : "Negative Profit"}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued">
                                    Volume Break-Even Uplift
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                            </Box>
                          );
                        })()}
                      </BlockStack>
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
