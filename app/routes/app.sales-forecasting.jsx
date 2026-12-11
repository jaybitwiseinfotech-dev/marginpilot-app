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
  Thumbnail,
  Icon,
  Modal,
  Checkbox,
  Form,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  CalendarIcon,
  LightbulbIcon,
  ExportIcon,
  StarIcon,
  CashDollarIcon,
  AdjustIcon,
  EditIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getCatalogForSalesForecasting {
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
    console.warn("[GraphQL] Could not query Shopify catalog for forecasting:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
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
    const hcRes = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Hidden Cost summary API call error:", err.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary,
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

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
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
  const {
    shopifyProducts = [],
    mongoProfiles = [],
    hiddenCostSummary = null,
  } = useLoaderData();
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Sales forecasting synced & refreshed",
    refreshToast: "AI Sales Forecasting refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 200);
    return () => clearTimeout(timer);
  }, []);

  // Merchant Manual Sale Campaign Inputs
  const [saleName, setSaleName] = useState("Flash Margin Sale");
  const [saleDiscountPct, setSaleDiscountPct] = useState("15");
  const [saleDurationDays, setSaleDurationDays] = useState("7");
  const [saleStartDate, setSaleStartDate] = useState(() => new Date().toISOString().slice(0, 10));

  // AI Demand Elasticity vs Manual Demand Lift
  const [useAiDemandLift, setUseAiDemandLift] = useState(true);
  const [manualDemandLiftPct, setManualDemandLiftPct] = useState("30");

  // Scope & Product Selection
  const [saleScope, setSaleScope] = useState("ALL"); // ALL | SELECTED
  const [selectedProductIds, setSelectedProductIds] = useState({});

  // Table Filters & Sort
  const [searchValue, setSearchValue] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("sale_profit_desc");

  // Per-Product Predicted Sale Units Override (keyed by `${duration}:${productId}`)
  const [unitOverrides, setUnitOverrides] = useState({});

  // Store-wide Expected Units Sold Override (keyed by `${duration}`)
  const [baselineUnitsOverrides, setBaselineUnitsOverrides] = useState({});
  const [isEditingExpectedUnits, setIsEditingExpectedUnits] = useState(false);
  const [expectedUnitsInput, setExpectedUnitsInput] = useState("");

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

  const saleEndDate = useMemo(
    () => addDaysToIsoDate(saleStartDate, parsedDurationDays),
    [saleStartDate, parsedDurationDays]
  );

  // Build normalized current store catalog matching Profit Calculator & Hidden Cost Detector
  const baseCatalog = useMemo(() => {
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (savedProfiles.length > 0) {
      return savedProfiles.map((sp, idx) => {
        const baseProductId = String(sp.productId || "").split("::")[0];
        const matchedShopify = shopifyProducts.find(
          (p) => p.id === sp.productId || p.id === baseProductId
        );
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];

        const matchedVariant =
          matchedShopify?.variants?.nodes?.find(
            (v) => v.id === sp.variantId || `${matchedShopify.id}::${v.id}` === sp.productId
          ) ||
          matchedShopify?.variants?.nodes?.[0];
        const liveShopifyPrice =
          matchedVariant?.price !== undefined && matchedVariant?.price !== null
            ? parseFloat(matchedVariant.price)
            : undefined;
        const profitCalculatorPrice = Number(sp.salePrice);
        const hasProfitCalculatorPrice =
          Number.isFinite(profitCalculatorPrice) && profitCalculatorPrice > 0;
        const eco = calculateMerchantEconomics(sp, {
          hiddenCostSummary,
          liveSalePrice: hasProfitCalculatorPrice
            ? profitCalculatorPrice
            : liveShopifyPrice !== undefined && Number.isFinite(liveShopifyPrice) && liveShopifyPrice > 0
              ? liveShopifyPrice
              : null,
        });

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
          imageUrl: sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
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

    if (shopifyProducts.length > 0) {
      return shopifyProducts.flatMap((p, idx) => {
        const variants = p.variants?.nodes?.length > 0 ? p.variants.nodes : [null];
        const collectionIds = p.collections?.nodes?.map((c) => c.id) || [];
        return variants.map((variant) => {
          const rawVariantTitle = variant?.title || "";
          const variantTitle =
            rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
          const price = parseFloat(variant?.price || "50");
          const cogs = parseFloat(variant?.inventoryItem?.unitCost?.amount || "18");
          const inv =
            variant?.inventoryQuantity !== undefined && variant?.inventoryQuantity !== null
              ? Number(variant.inventoryQuantity)
              : 0;

          const gateway = Number((price * 0.029 + 0.3).toFixed(2));
          const rLoss = Number((0.04 * 15.0).toFixed(2));
          const adSpend = Number((price * 0.15).toFixed(2));
          const runRate = Math.max(30, 190 - idx * 25);

          const hcOverride = hiddenCostSummary?.settings?.skuOverrides?.find(
            (o) => o.productId === p.id
          );
          const packagingCost = Number(
            hcOverride?.packagingCost ?? hiddenCostSummary?.settings?.defaultPackagingCost ?? 1.8
          );
          const handlingLabor = Number(
            hcOverride?.handlingLabor ?? hiddenCostSummary?.settings?.defaultHandlingLabor ?? 1.2
          );
          const carrierDeficit = Number(hcOverride?.carrierDeficit ?? 0);
          const pkgLabor = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));

          return {
            productId: variant?.id ? `${p.id}::${variant.id}` : p.id,
            variantId: variant?.id || "",
            variantTitle,
            title: p.title,
            sku: variant?.sku || "N/A",
            imageUrl: variant?.image?.url || p.featuredImage?.url || "",
            collectionIds,
            salePrice: price,
            cogs,
            pkgLabor,
            shippingCost: 6.0,
            paymentGatewayRate: 0.029,
            paymentGatewayFixed: 0.3,
            gatewayFee: gateway,
            discountPerUnit: 0,
            returnLoss: rLoss,
            adSpendPerUnit: adSpend,
            monthlyRunRate: runRate,
            inventoryCount: inv,
          };
        });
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

  const {
    page: productsPage,
    setPage: setProductsPage,
    totalPages: productsTotalPages,
    paginatedItems: paginatedProducts,
    totalItems: productsTotalItems,
  } = usePagination(filteredProducts);
  const savedCampaignsPagination = usePagination(savedCampaigns);

  // Store-wide aggregated totals (across all products in catalog)
  const summary = useMemo(() => {
    let currentUnits = 0;
    let currentRevenue = 0;
    let currentCost = 0;
    let currentProfit = 0;

    let saleUnits = 0;
    let saleRevenue = 0;
    let saleCost = 0;
    let saleProfit = 0;
    let totalDiscountGiven = 0;

    let cogsTotal = 0;
    let pkgLaborTotal = 0;
    let shippingTotal = 0;
    let gatewayTotal = 0;
    let returnLossTotal = 0;
    let adSpendTotal = 0;

    let stockoutCount = 0;
    let losingMoneyCount = 0;
    let includedCount = 0;

    forecastProducts.forEach((p) => {
      currentUnits += p.currentUnits;
      currentRevenue += p.currentRevenue;
      currentCost += p.currentTotalCost;
      currentProfit += p.currentNetProfit;

      saleUnits += p.predictedSaleUnits;
      saleRevenue += p.predictedSaleRevenue;
      saleCost += p.predictedSaleCost;
      saleProfit += p.predictedSaleProfit;
      totalDiscountGiven += p.totalDiscountGiven;

      cogsTotal += p.cogs * p.predictedSaleUnits;
      pkgLaborTotal += p.pkgLabor * p.predictedSaleUnits;
      shippingTotal += p.shippingCost * p.predictedSaleUnits;
      gatewayTotal += p.saleGatewayFee * p.predictedSaleUnits;
      returnLossTotal += p.returnLoss * p.predictedSaleUnits;
      adSpendTotal += p.adSpendPerUnit * p.predictedSaleUnits;

      if (p.willStockout) stockoutCount++;
      if (p.saleUnitProfit <= 0) losingMoneyCount++;
      if (p.isIncludedInSale) includedCount++;
    });

    const currentMarginPct =
      currentRevenue > 0 ? Number(((currentProfit / currentRevenue) * 100).toFixed(1)) : 0;
    const saleMarginPct =
      saleRevenue > 0 ? Number(((saleProfit / saleRevenue) * 100).toFixed(1)) : 0;

    return {
      totalProducts: forecastProducts.length,
      includedCount,
      currentUnits,
      currentRevenue,
      currentCost,
      currentProfit,
      currentMarginPct,
      saleUnits,
      saleRevenue,
      saleCost,
      saleProfit,
      saleMarginPct,
      totalDiscountGiven,
      profitDelta: saleProfit - currentProfit,
      revenueDelta: saleRevenue - currentRevenue,
      unitsDelta: saleUnits - currentUnits,
      costDelta: saleCost - currentCost,
      cogsTotal,
      pkgLaborTotal,
      shippingTotal,
      gatewayTotal,
      returnLossTotal,
      adSpendTotal,
      stockoutCount,
      losingMoneyCount,
    };
  }, [forecastProducts]);

  const baselineOverrideKey = String(parsedDurationDays);
  const hasBaselineUnitsOverride = Object.prototype.hasOwnProperty.call(
    baselineUnitsOverrides,
    baselineOverrideKey
  );

  useEffect(() => {
    setIsEditingExpectedUnits(false);
  }, [parsedDurationDays]);

  useEffect(() => {
    if (!isEditingExpectedUnits) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsEditingExpectedUnits(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isEditingExpectedUnits]);

  const handleStartEditExpectedUnits = () => {
    setExpectedUnitsInput(String(summary.currentUnits));
    setIsEditingExpectedUnits(true);
  };

  const handleSaveExpectedUnits = () => {
    const parsed = parseInt(expectedUnitsInput, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      setBaselineUnitsOverrides((prev) => ({
        ...prev,
        [baselineOverrideKey]: parsed,
      }));
    }
    setIsEditingExpectedUnits(false);
  };

  const handleResetExpectedUnits = () => {
    setBaselineUnitsOverrides((prev) => {
      const next = { ...prev };
      delete next[baselineOverrideKey];
      return next;
    });
    setIsEditingExpectedUnits(false);
  };

  // Handlers
  const handleResetSale = () => {
    setSaleName("Flash Margin Sale");
    setSaleDiscountPct("15");
    setSaleDurationDays("7");
    setUseAiDemandLift(true);
    setManualDemandLiftPct("30");
    setSaleScope("ALL");
    setSelectedProductIds({});
    setUnitOverrides({});
    setBaselineUnitsOverrides({});
    setIsEditingExpectedUnits(false);
  };

  const handleToggleProductSelection = (productId, checked) => {
    setSelectedProductIds((prev) => ({
      ...prev,
      [productId]: checked,
    }));
  };

  const selectedFilteredCount = useMemo(
    () => filteredProducts.filter((p) => Boolean(selectedProductIds[p.productId])).length,
    [filteredProducts, selectedProductIds]
  );

  const handleSelectAllFiltered = () => {
    setSelectedProductIds((prev) => {
      const next = { ...prev };
      filteredProducts.forEach((p) => {
        next[p.productId] = true;
      });
      return next;
    });
  };

  const handleClearProductSelection = () => {
    setSelectedProductIds({});
  };

  const handleIndexTableSelectionChange = (selectionType, toggleType, selection) => {
    if (selectionType === "all" || selectionType === "page") {
      setSelectedProductIds((prev) => {
        const next = { ...prev };
        filteredProducts.forEach((p) => {
          next[p.productId] = Boolean(toggleType);
        });
        return next;
      });
    } else if (selectionType === "single") {
      setSelectedProductIds((prev) => ({
        ...prev,
        [selection]: !prev[selection],
      }));
    } else if (selectionType === "multi" && Array.isArray(selection)) {
      setSelectedProductIds((prev) => {
        const next = { ...prev };
        filteredProducts.forEach((p) => {
          next[p.productId] = selection.includes(p.productId);
        });
        return next;
      });
    } else if (selectionType === "range" && Array.isArray(selection) && selection.length === 2) {
      const [start, end] = selection;
      const minIdx = Math.min(start, end);
      const maxIdx = Math.max(start, end);
      setSelectedProductIds((prev) => {
        const next = { ...prev };
        for (let i = minIdx; i <= maxIdx; i++) {
          if (filteredProducts[i]) {
            next[filteredProducts[i].productId] = Boolean(toggleType);
          }
        }
        return next;
      });
    }
  };

  const handleSaveCampaignToCompare = () => {
    const cleanName = saleName.trim() || `Sale (${parsedDiscountPct}% OFF)`;
    const entry = {
      id: `${Date.now()}`,
      saleName: cleanName,
      discountPct: parsedDiscountPct,
      durationDays: parsedDurationDays,
      demandLiftPct: effectiveDemandLiftPct,
      saleUnits: summary.saleUnits,
      saleRevenue: summary.saleRevenue,
      saleCost: summary.saleCost,
      saleProfit: summary.saleProfit,
      profitDelta: summary.profitDelta,
      saleMarginPct: summary.saleMarginPct,
    };
    setSavedCampaigns((prev) => [entry, ...prev].slice(0, 6));
  };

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

  const statusFilterOptions = [
    { label: "All Products", value: "ALL" },
    { label: "Included in Sale", value: "IN_SALE" },
    { label: "Profit Increasing (+$)", value: "PROFIT_UP" },
    { label: "Margin Compression / Loss", value: "MARGIN_LOSS" },
    { label: "Stockout Risk During Sale", value: "STOCKOUT" },
  ];

  const sortOptions = [
    { label: "Highest Predicted Sale Profit", value: "sale_profit_desc" },
    { label: "Biggest Profit Gain vs Current", value: "profit_delta_desc" },
    { label: "Highest Predicted Sale Revenue", value: "sale_revenue_desc" },
    { label: "Highest Predicted Units", value: "sale_units_desc" },
    { label: "Highest Sale Net Margin (%)", value: "margin_desc" },
  ];

  // IndexTable rows
  const rowMarkup = paginatedProducts.map((p, index) => (
    <IndexTable.Row
      id={p.productId}
      key={p.productId}
      position={index}
      selected={saleScope === "SELECTED" && Boolean(selectedProductIds[p.productId])}
    >
      {/* 1. Product & Sale Price */}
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
              <Text variant="bodyMd" fontWeight="semibold" as="span">
                {p.title}
              </Text>
              {p.variantTitle && (
                <Badge tone="attention" size="small">
                  {p.variantTitle}
                </Badge>
              )}
            </InlineStack>
            <InlineStack gap="150" blockAlign="center" wrap>
              <Text variant="bodyXs" tone="subdued" as="span">
                SKU: {p.sku}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                &bull; {formatCurrency(p.salePrice)} &rarr;{" "}
                <Text as="span" fontWeight="bold">
                  {formatCurrency(p.predictedUnitPrice)}
                </Text>
              </Text>
              {p.appliedDiscountPct > 0 ? (
                <Badge tone="info" size="small">{`${p.appliedDiscountPct}% OFF`}</Badge>
              ) : (
                <Badge size="small">Regular Price</Badge>
              )}
            </InlineStack>
          </BlockStack>
        </InlineStack>
      </IndexTable.Cell>

      {/* 2. Current Stock */}
      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="semibold" as="span">
            {p.inventoryCount.toLocaleString()} units
          </Text>
          {p.inventoryCount <= 0 ? (
            <Badge tone="critical" size="small">Out of stock</Badge>
          ) : p.inventoryCount <= 10 ? (
            <Badge tone="warning" size="small">Low stock</Badge>
          ) : (
            <Text variant="bodyXs" tone="subdued" as="span">
              In stock
            </Text>
          )}
        </BlockStack>
      </IndexTable.Cell>

      {/* 4. Current Cost Deduction */}
      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="semibold" tone="subdued" as="span">
            -{formatWholeCurrency(p.predictedSaleCost)}
          </Text>
          <Text variant="bodyXs" tone="subdued" as="span">
            {formatCurrency(p.saleUnitCost)} / unit
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      {/* 5. Predicted Sale Revenue */}
      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="bold" as="span">
            {formatWholeCurrency(p.predictedSaleRevenue)}
          </Text>
          <Text
            variant="bodyXs"
            tone={p.revenueDelta >= 0 ? "success" : "critical"}
            as="span"
          >
            {formatWholeCurrency(p.revenueDelta, true)} vs predicted selling price
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      {/* 6. Predicted Sale Profit & Margin */}
      <IndexTable.Cell>
        <BlockStack gap="050">
          <InlineStack gap="150" blockAlign="center">
            <Text
              variant="bodyMd"
              fontWeight="bold"
              tone={p.predictedSaleProfit > 0 ? "success" : "critical"}
              as="span"
            >
              {formatWholeCurrency(p.predictedSaleProfit)}
            </Text>
            <Badge
              tone={
                p.saleMarginPct >= 20
                  ? "success"
                  : p.saleMarginPct > 0
                    ? "warning"
                    : "critical"
              }
            >
              {`${p.saleMarginPct}%`}
            </Badge>
          </InlineStack>
          <Text
            variant="bodyXs"
            tone={p.profitDelta >= 0 ? "success" : "critical"}
            as="span"
          >
            {formatWholeCurrency(p.profitDelta, true)} vs predicted selling price
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      {/* 7. Stock Status */}
      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodySm" as="span">
            {p.inventoryCount.toLocaleString()} in stock
          </Text>
          {p.willStockout ? (
            <Badge tone="critical">{`Short by ${p.stockShortfall}`}</Badge>
          ) : (
            <Badge tone="success">Stock OK</Badge>
          )}
        </BlockStack>
      </IndexTable.Cell>

      {/* 8. Cost Breakdown Action */}
      <IndexTable.Cell>
        <Button size="slim" onClick={() => setActiveModalProduct(p)}>
          Cost Breakdown
        </Button>
      </IndexTable.Cell>
    </IndexTable.Row>
  ));

  // Mobile cards
  const mobileCardMarkup = paginatedProducts.map((p) => (
    <Box
      key={`sf-mobile-${p.productId}`}
      borderWidth="025"
      borderColor="border"
      borderRadius="300"
      padding="300"
      background="bg-surface"
    >
      <BlockStack gap="300">
        <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
          <InlineStack gap="200" blockAlign="center" wrap={false}>
            {saleScope === "SELECTED" && (
              <Checkbox
                label={`Select ${p.title}`}
                labelHidden
                checked={Boolean(selectedProductIds[p.productId])}
                onChange={(checked) => handleToggleProductSelection(p.productId, checked)}
              />
            )}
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
                SKU: {p.sku} &bull; {formatCurrency(p.salePrice)} &rarr; {formatCurrency(p.predictedUnitPrice)}
              </Text>
            </BlockStack>
          </InlineStack>
          <Badge tone={p.saleMarginPct >= 20 ? "success" : p.saleMarginPct > 0 ? "warning" : "critical"}>
            {`${p.saleMarginPct}%`}
          </Badge>
        </InlineStack>

        <Box background="bg-surface-secondary" borderRadius="200" padding="250">
          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Predicted Sale Revenue
              </Text>
              <Text variant="bodyMd" fontWeight="bold" as="span">
                {formatWholeCurrency(p.predictedSaleRevenue)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Selling Price: {formatWholeCurrency(p.currentRevenue)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Predicted Sale Profit
              </Text>
              <Text
                variant="bodyMd"
                fontWeight="bold"
                tone={p.predictedSaleProfit > 0 ? "success" : "critical"}
                as="span"
              >
                {formatWholeCurrency(p.predictedSaleProfit)}
              </Text>
              <Text
                variant="bodyXs"
                tone={p.profitDelta >= 0 ? "success" : "critical"}
                as="span"
              >
                {formatWholeCurrency(p.profitDelta, true)} vs predicted selling price
              </Text>
            </BlockStack>
          </InlineGrid>
        </Box>

        <InlineStack align="space-between" blockAlign="center">
          <Text variant="bodyXs" tone="subdued" as="span">
            Stock: {p.inventoryCount.toLocaleString()} units &bull; Cost: -{formatWholeCurrency(p.predictedSaleCost)}
          </Text>
          <Button size="slim" onClick={() => setActiveModalProduct(p)}>
            Cost Breakdown
          </Button>
        </InlineStack>
      </BlockStack>
    </Box>
  ));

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
          <BlockStack gap="500">
            {/* 1. Top 4 KPI Cards for the Sale Campaign */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text variant="headingSm" as="h3" tone="subdued">
                    Predicted Sale Profit ({parsedDurationDays}d)
                  </Text>
                  <Text
                    variant="heading2xl"
                    as="p"
                    tone={summary.saleProfit >= 0 ? "success" : "critical"}
                  >
                    {formatWholeCurrency(summary.saleProfit)}
                  </Text>
                  <Text
                    variant="bodyXs"
                    as="p"
                    tone={summary.profitDelta >= 0 ? "success" : "critical"}
                  >
                    {formatWholeCurrency(summary.profitDelta, true)} vs predicted selling price (
                    {formatWholeCurrency(summary.currentProfit)})
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingSm" as="h3" tone="subdued">
                    Predicted Sale Revenue ({parsedDurationDays}d)
                  </Text>
                  <Text variant="heading2xl" as="p">
                    {formatWholeCurrency(summary.saleRevenue)}
                  </Text>
                  <Text
                    variant="bodyXs"
                    as="p"
                    tone={summary.revenueDelta >= 0 ? "success" : "subdued"}
                  >
                    {formatWholeCurrency(summary.revenueDelta, true)} vs predicted selling price (
                    {formatWholeCurrency(summary.currentRevenue)})
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingSm" as="h3" tone="subdued">
                    Current Cost Deduction ({parsedDurationDays}d)
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    -{formatWholeCurrency(summary.saleCost)}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    COGS, Shipping, Pkg/Labor, Fees, Ads &amp; Returns
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingSm" as="h3" tone="subdued">
                    Predicted Units Sold ({parsedDurationDays}d)
                  </Text>
                  <Text variant="heading2xl" as="p">
                    {summary.saleUnits.toLocaleString()}
                  </Text>
                  <Text
                    variant="bodyXs"
                    as="p"
                    tone={summary.stockoutCount > 0 ? "critical" : "success"}
                  >
                    {summary.unitsDelta >= 0 ? `+${summary.unitsDelta}` : summary.unitsDelta} vs
                    current • {summary.stockoutCount} stockout alert(s)
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* 2. Manual Sale Campaign Configuration Card */}
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <InlineStack gap="200" blockAlign="center" wrap>
                    <Text variant="headingMd" as="h2">
                      Sale Campaign Predictor
                    </Text>
                    <Badge tone="info">
                      {`${saleName.trim() || "Custom Sale"} • ${parsedDiscountPct}% OFF • ${parsedDurationDays} Days`}
                    </Badge>
                  </InlineStack>
                  <InlineStack gap="200" wrap>
                    <Button size="slim" onClick={handleSaveCampaignToCompare}>
                      Save Campaign to Compare
                    </Button>
                    <Button size="slim" tone="critical" onClick={handleResetSale}>
                      Reset Sale
                    </Button>
                  </InlineStack>
                </InlineStack>

                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                  <TextField
                    label="Sale Name"
                    value={saleName}
                    onChange={setSaleName}
                    placeholder="e.g. Black Friday Flash Sale"
                    autoComplete="off"
                    helpText="Enter a name for this sale campaign"
                  />

                  <PercentageField
                    label="Sale Discount Percentage (%)"
                    min={0}
                    max={90}
                    suffix="%"
                    value={saleDiscountPct}
                    onChange={setSaleDiscountPct}
                    autoComplete="off"
                    helpText="0% matches your predicted selling price"
                  />

                  <TextField
                    label="Sale Duration (Days)"
                    type="number"
                    min={1}
                    max={365}
                    step={1}
                    suffix="days"
                    value={saleDurationDays}
                    onChange={setSaleDurationDays}
                    autoComplete="off"
                    helpText={`Runs ${saleStartDate} to ${saleEndDate}`}
                  />

                  <TextField
                    label="Sale Start Date"
                    type="date"
                    value={saleStartDate}
                    onChange={setSaleStartDate}
                    autoComplete="off"
                    helpText={`Ends on ${saleEndDate}`}
                  />
                </InlineGrid>

                {/* Quick Discount & Duration Presets */}
                <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                  <InlineStack gap="150" blockAlign="center" wrap>
                    <Text variant="bodyXs" fontWeight="semibold" tone="subdued">
                      Quick Discount:
                    </Text>
                    <InlineStack gap="150" blockAlign="center" wrap>
                      {["0", "10", "15", "20", "25", "30"].map((pct) => (
                        <Button
                          key={`disc-${pct}`}
                          size="micro"
                          pressed={saleDiscountPct === pct}
                          variant={saleDiscountPct === pct ? "primary" : "secondary"}
                          onClick={() => setSaleDiscountPct(pct)}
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
                      {["3", "7", "14", "30", "60", "90"].map((d) => (
                        <Button
                          key={`dur-${d}`}
                          size="micro"
                          icon={CalendarIcon}
                          pressed={saleDurationDays === d}
                          variant={saleDurationDays === d ? "primary" : "secondary"}
                          onClick={() => setSaleDurationDays(d)}
                        >
                          {`${d}d`}
                        </Button>
                      ))}
                    </InlineStack>
                  </InlineStack>
                </InlineStack>

                <Divider />

                {/* Scope & Demand Lift Controls */}
                <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                  <Select
                    label="Apply Sale To"
                    options={[
                      { label: `All Store Products (${baseCatalog.length})`, value: "ALL" },
                      { label: "Selected Products Only (Checkboxes)", value: "SELECTED" },
                    ]}
                    value={saleScope}
                    onChange={setSaleScope}
                  />

                  <Select
                    label="Demand Lift Model"
                    options={[
                      {
                        label: `AI Elasticity Auto-Predict (+${aiPredictedLiftPct}% units for ${parsedDiscountPct}% off)`,
                        value: "AI",
                      },
                      { label: "Manual Demand Lift (%)", value: "MANUAL" },
                    ]}
                    value={useAiDemandLift ? "AI" : "MANUAL"}
                    onChange={(val) => setUseAiDemandLift(val === "AI")}
                  />

                  <PercentageField
                    label="Predicted Unit Demand Lift (%)"
                    min={0}
                    max={500}
                    suffix="%"
                    disabled={useAiDemandLift}
                    value={useAiDemandLift ? String(aiPredictedLiftPct) : manualDemandLiftPct}
                    onChange={setManualDemandLiftPct}
                    autoComplete="off"
                    helpText={
                      useAiDemandLift
                        ? "Auto-calculated from discount % elasticity"
                        : "Manual volume boost override"
                    }
                  />
                </InlineGrid>
              </BlockStack>
            </Card>

            {/* 3. Sale Verdict Banner & Side-by-Side Current vs Predicted Comparison */}
            <Card>
              <BlockStack gap="400">
                <Banner
                  title={
                    parsedDiscountPct === 0 && effectiveDemandLiftPct === 0
                      ? `Predicted Selling Price Forecast (${parsedDurationDays} Days): ${formatWholeCurrency(summary.currentProfit)} Net Profit`
                      : summary.profitDelta >= 0
                        ? `"${saleName || "Sale"}" (${parsedDiscountPct}% OFF for ${parsedDurationDays}d) Increases Net Profit by ${formatWholeCurrency(summary.profitDelta, true)}`
                        : `"${saleName || "Sale"}" (${parsedDiscountPct}% OFF for ${parsedDurationDays}d) Reduces Net Profit by ${formatWholeCurrency(summary.profitDelta)}`
                  }
                  tone={
                    parsedDiscountPct === 0 && effectiveDemandLiftPct === 0
                      ? "info"
                      : summary.profitDelta >= 0
                        ? "success"
                        : "warning"
                  }
                >
                  <Text as="p" variant="bodyMd">
                    {parsedDiscountPct === 0 && effectiveDemandLiftPct === 0
                      ? `At 0% discount, your predicted revenue (${formatWholeCurrency(summary.saleRevenue)}), current cost deduction (-${formatWholeCurrency(summary.saleCost)}), and net profit (${formatWholeCurrency(summary.saleProfit)}) match your AI Profit Calculator selling price.`
                      : `Over ${parsedDurationDays} days (${saleStartDate} to ${saleEndDate}), ${summary.includedCount} sale product(s) generate ${formatWholeCurrency(summary.saleRevenue)} in revenue after ${formatWholeCurrency(summary.totalDiscountGiven)} in customer discounts. After deducting ${formatWholeCurrency(summary.saleCost)} in current costs, your net profit is ${formatWholeCurrency(summary.saleProfit)} (${summary.saleMarginPct}% net margin) compared to ${formatWholeCurrency(summary.currentProfit)} without the sale.`}
                    {summary.stockoutCount > 0
                      ? ` Warning: ${summary.stockoutCount} product(s) exceed available inventory during this ${parsedDurationDays}-day sale.`
                      : ""}
                  </Text>
                </Banner>

                {/* Current vs Predicted Sale Comparison Grid */}
                <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                  <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="headingSm" as="h3">
                          Predicted Selling Price (No Sale • {parsedDurationDays} Days)
                        </Text>
                        <Badge>{`${summary.currentMarginPct}% Net Margin`}</Badge>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between" blockAlign="center" gap="200">
                        <Text variant="bodySm" tone="subdued">Expected Units Sold</Text>
                        {isEditingExpectedUnits ? (
                          <Form onSubmit={handleSaveExpectedUnits} preventDefault>
                            <InlineStack gap="150" blockAlign="center">
                              <Box width="96px">
                                <TextField
                                  label="Expected Units Sold"
                                  labelHidden
                                  type="number"
                                  min={0}
                                  size="slim"
                                  autoComplete="off"
                                  value={expectedUnitsInput}
                                  onChange={setExpectedUnitsInput}
                                />
                              </Box>
                              <Button
                                size="micro"
                                variant="primary"
                                submit
                              >
                                Save
                              </Button>
                              <Button
                                size="micro"
                                onClick={() => setIsEditingExpectedUnits(false)}
                              >
                                Cancel
                              </Button>
                            </InlineStack>
                          </Form>
                        ) : (
                          <InlineStack gap="150" blockAlign="center">
                            <Text variant="bodySm" fontWeight="semibold">
                              {summary.currentUnits.toLocaleString()} units
                            </Text>
                            {hasBaselineUnitsOverride && (
                              <Button
                                size="micro"
                                variant="plain"
                                onClick={handleResetExpectedUnits}
                              >
                                Reset
                              </Button>
                            )}
                            <Button
                              size="micro"
                              icon={EditIcon}
                              onClick={handleStartEditExpectedUnits}
                              accessibilityLabel="Edit expected units sold"
                            >
                              Edit
                            </Button>
                          </InlineStack>
                        )}
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">Predicted Selling Price Revenue</Text>
                        <Text variant="bodySm" fontWeight="semibold">{formatWholeCurrency(summary.currentRevenue)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">Current Cost Deduction</Text>
                        <Text variant="bodySm" fontWeight="semibold" tone="critical">-{formatWholeCurrency(summary.currentCost)}</Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyMd" fontWeight="bold">Predicted Selling Price Net Profit</Text>
                        <Text variant="bodyMd" fontWeight="bold" tone={summary.currentProfit >= 0 ? "success" : "critical"}>
                          {formatWholeCurrency(summary.currentProfit)}
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="headingSm" as="h3">
                          {`${saleName.trim() || "Sale Campaign"} (${parsedDiscountPct}% OFF • ${parsedDurationDays} Days)`}
                        </Text>
                        <Badge tone={summary.saleMarginPct >= 20 ? "success" : summary.saleMarginPct > 0 ? "warning" : "critical"}>
                          {`${summary.saleMarginPct}% Net Margin`}
                        </Badge>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">Predicted Sale Units</Text>
                        <Text variant="bodySm" fontWeight="semibold">
                          {summary.saleUnits.toLocaleString()} units ({summary.unitsDelta >= 0 ? `+${summary.unitsDelta}` : summary.unitsDelta})
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">Predicted Sale Revenue (Net of Discount)</Text>
                        <Text variant="bodySm" fontWeight="semibold">
                          {formatWholeCurrency(summary.saleRevenue)} ({formatWholeCurrency(summary.revenueDelta, true)})
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">Current Cost Deduction (All Loaded Costs)</Text>
                        <Text variant="bodySm" fontWeight="semibold" tone="critical">
                          -{formatWholeCurrency(summary.saleCost)}
                        </Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyMd" fontWeight="bold">Predicted Sale Net Profit</Text>
                        <Text variant="bodyMd" fontWeight="bold" tone={summary.saleProfit >= 0 ? "success" : "critical"}>
                          {formatWholeCurrency(summary.saleProfit)} ({formatWholeCurrency(summary.profitDelta, true)})
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>
                </InlineGrid>

                {/* Cost Deduction Breakdown Bar */}
                <Box paddingBlockStart="100">
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                      <Text variant="bodySm" fontWeight="semibold">
                        Sale Cost Deduction Breakdown ({parsedDurationDays} Days)
                      </Text>
                      <Text variant="bodyXs" tone="subdued">
                        COGS: {formatWholeCurrency(summary.cogsTotal)} &bull; Shipping:{" "}
                        {formatWholeCurrency(summary.shippingTotal)} &bull; Pkg/Labor:{" "}
                        {formatWholeCurrency(summary.pkgLaborTotal)} &bull; Gateway:{" "}
                        {formatWholeCurrency(summary.gatewayTotal)} &bull; Ads:{" "}
                        {formatWholeCurrency(summary.adSpendTotal)} &bull; Returns:{" "}
                        {formatWholeCurrency(summary.returnLossTotal)}
                      </Text>
                    </InlineStack>
                    <ProgressBar
                      progress={Math.min(100, Math.max(2, summary.saleMarginPct))}
                      size="small"
                      tone={summary.saleMarginPct >= 15 ? "success" : "critical"}
                    />
                  </BlockStack>
                </Box>
              </BlockStack>
            </Card>

            {/* 4. Filter Toolbar */}
            <Card>
              <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                <TextField
                  label="Search product or SKU"
                  value={searchValue}
                  onChange={setSearchValue}
                  placeholder="e.g. Keyboard, CHG-100W"
                  prefix={<Icon source={SearchIcon} />}
                  autoComplete="off"
                  clearButton
                  onClearButtonClick={() => setSearchValue("")}
                />

                <Select
                  label="Filter Forecast Status"
                  options={statusFilterOptions}
                  value={statusFilter}
                  onChange={setStatusFilter}
                />

                <Select
                  label="Sort By"
                  options={sortOptions}
                  value={sortBy}
                  onChange={setSortBy}
                />
              </InlineGrid>
            </Card>

            {/* 5. Product-Level Sale Forecast Table */}
            <Card padding="0">
              <Box padding="400" borderBlockEndWidth="025" borderColor="border">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <InlineStack gap="200" blockAlign="center" wrap>
                    <Text variant="headingMd" as="h2">
                      Product-by-Product Sale Forecast ({parsedDurationDays} Days)
                    </Text>
                    <Badge tone="info">{`${filteredProducts.length} Products`}</Badge>
                    {saleScope === "SELECTED" && (
                      <Badge tone={selectedFilteredCount > 0 ? "success" : "attention"}>
                        {`${selectedFilteredCount} Selected for Sale`}
                      </Badge>
                    )}
                  </InlineStack>
                  <InlineStack gap="200" blockAlign="center" wrap>
                    {saleScope === "SELECTED" && (
                      <>
                        <Button size="slim" onClick={handleSelectAllFiltered}>
                          Select All
                        </Button>
                        <Button
                          size="slim"
                          tone="critical"
                          onClick={handleClearProductSelection}
                          disabled={selectedFilteredCount === 0}
                        >
                          Clear
                        </Button>
                      </>
                    )}
                    <Text variant="bodyXs" tone="subdued">
                      Click the pencil icon on Predicted Units to manually override any product&apos;s sale volume.
                    </Text>
                  </InlineStack>
                </InlineStack>
              </Box>

              {mdUp ? (
                <IndexTable
                  resourceName={{ singular: "product forecast", plural: "product forecasts" }}
                  itemCount={filteredProducts.length}
                  selectedItemsCount={
                    saleScope === "SELECTED"
                      ? selectedFilteredCount === filteredProducts.length && filteredProducts.length > 0
                        ? "All"
                        : selectedFilteredCount
                      : undefined
                  }
                  onSelectionChange={
                    saleScope === "SELECTED" ? handleIndexTableSelectionChange : undefined
                  }
                  headings={[
                    { title: "Product & Sale Price" },
                    { title: "Current Stock" },
                    { title: "Current Cost Deduction" },
                    { title: "Predicted Sale Revenue" },
                    { title: "Predicted Sale Profit" },
                    { title: "Stock Check" },
                    { title: "Breakdown" },
                  ]}
                  selectable={saleScope === "SELECTED"}
                >
                  {rowMarkup}
                </IndexTable>
              ) : filteredProducts.length > 0 ? (
                <Box padding="400">
                  <BlockStack gap="300">{mobileCardMarkup}</BlockStack>
                </Box>
              ) : (
                <Box padding="600">
                  <Text alignment="center" tone="subdued">
                    No products match your search or filter.
                  </Text>
                </Box>
              )}
              <ListPagination
                page={productsPage}
                totalPages={productsTotalPages}
                totalItems={productsTotalItems}
                onPageChange={setProductsPage}
              />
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
          </BlockStack>
        )}
      </Box>
    </Page>
  );
}
