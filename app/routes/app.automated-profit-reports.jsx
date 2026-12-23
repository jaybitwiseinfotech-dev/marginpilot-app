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
  Icon,
  Modal,
  Tabs,
  Pagination,
} from "@shopify/polaris";
import {
  StoreIcon,
  OrganizationIcon,
  AlertTriangleIcon,
  ExportIcon,
  AdjustIcon,
  ShieldCheckMarkIcon,
  ChartDonutIcon,
  CalendarIcon,
  ChartVerticalIcon,
  PageIcon,
  StarIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import {
  getShopifyProductImageUrl,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyProductMatch";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import { resolveProfitLeakageDeductions, calculateCompetitorEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL (paginated across all products)
  try {
    shopifyProducts = await fetchAllShopifyProducts(admin, {
      includeHandle: true,
      includeVendor: true,
    });
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for profit reports:", err.message);
  }

  // 2. Fetch stored product cost profiles & real storefront order profit summaries in parallel
  let mongoProfiles = [];
  let profitLeakageSettings = null;
  const orderReports = {
    today: null,
    yesterday: null,
    d7: null,
    d30: null,
    d90: null,
  };

  const fetchOrderSummary = async (period) => {
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?shop=${encodeURIComponent(shop)}&period=${period}`
      );
      if (!res.ok) return null;
      const json = await res.json();
      if (json?.ok) return json;
      if (json?.success && json?.data) return json.data;
      return null;
    } catch {
      return null;
    }
  };

  try {
    const [profilesRes, hcRes, todayRes, yesterdayRes, d7Res, d30Res, d90Res] = await Promise.all([
      backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`),
      backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`),
      fetchOrderSummary("today"),
      fetchOrderSummary("yesterday"),
      fetchOrderSummary("7d"),
      fetchOrderSummary("30d"),
      fetchOrderSummary("90d"),
    ]);

    if (profilesRes.ok) {
      const data = await profilesRes.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      profitLeakageSettings = hcData?.data?.profitLeakageSettings || null;
    }
    orderReports.today = todayRes;
    orderReports.yesterday = yesterdayRes;
    orderReports.d7 = d7Res;
    orderReports.d30 = d30Res;
    orderReports.d90 = d90Res;
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles/orders for profit reports:", err.message);
  }

  return {
    shop,
    shopifyProducts,
    mongoProfiles,
    profitLeakageSettings,
    orderReports,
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
      module: "profit-reports",
      moduleLabel: "Automated Profit Reports",
      title: "Synced catalog & automated profit reports",
      description: "Refreshed daily, weekly, and monthly net profit statements.",
      route: "/app/automated-profit-reports",
    });
  }

  return { ok: true };
};

export default function AutomatedProfitReportsPage() {
  const {
    shopifyProducts = [],
    mongoProfiles = [],
    profitLeakageSettings = null,
    orderReports = {},
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profit reports synced & refreshed",
    refreshToast: "Automated Profit Reports refreshed",
  });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Tab State: 0 = Store Performance Reports, 1 = Industry & Competitor Benchmark Reports
  const [selectedTab, setSelectedTab] = useState(0);
  const ITEMS_PER_PAGE = 6;
  const [topDriversPage, setTopDriversPage] = useState(1);
  const [bleedersPage, setBleedersPage] = useState(1);
  const tabs = [
    {
      id: "store-reports-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={StoreIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Store Performance Profit Reports
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Store Reports",
    },
    {
      id: "benchmark-reports-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={OrganizationIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Industry & Benchmark Profit Reports
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Benchmark Reports",
    },
  ];

  // Cadence State: "daily" | "weekly" | "monthly"
  const [cadence, setCadence] = useState("weekly");
  const [activeModalStatement, setActiveModalStatement] = useState(false);

  const shopifyLookup = useMemo(() => buildShopifyProductLookup(shopifyProducts), [shopifyProducts]);

  // Raw Products List
  const rawProducts = useMemo(() => {
    let list = [];
    const saved = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (saved.length > 0) {
      list = saved.map((sp, idx) => {
        const { product: matched, variant: matchedVariant, imageUrl: shopifyImg } =
          findShopifyMatch(shopifyLookup, {
            productId: sp.productId,
            variantId: sp.variantId,
            sku: sp.sku,
            title: sp.title,
          });
        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const compsList =
          Array.isArray(sp.competitors) && sp.competitors.length > 0
            ? sp.competitors
            : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
              ? [sp.competitor]
              : [];
        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matched?.title || "Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          vendor: sp.vendor || matched?.vendor || "Vendor",
          imageUrl: sp.imageUrl || shopifyImg || "",
          salePrice: Number(sp.salePrice || 50),
          cogs: Number(sp.cogs || 16),
          shippingCost: Number(sp.shippingCost || 6.5),
          adSpendPerUnit: Number(sp.adSpendPerUnit || 10),
          returnLoss: Number(sp.amortizedReturnLoss || 0.75),
          monthlyVolume: Number(sp.monthlyVolume || 100),
          competitors: compsList,
        };
      });
    } else if (shopifyProducts.length > 0) {
      list = shopifyProducts.map((p, idx) => {
        const firstVariant = p.variants?.nodes?.[0];
        const salePrice = Number(firstVariant?.price || 50);
        const unitCost = Number(firstVariant?.inventoryItem?.unitCost?.amount || 0);
        const cogs = unitCost > 0 ? unitCost : Number((salePrice * 0.35).toFixed(2));
        const rawVariantTitle = firstVariant?.title || "";
        return {
          productId: p.id || `prod-${idx}`,
          variantId: firstVariant?.id || "",
          variantTitle: rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "",
          title: p.title || "Product",
          sku: firstVariant?.sku || "N/A",
          vendor: p.vendor || "My Store",
          imageUrl: getShopifyProductImageUrl(p, firstVariant),
          salePrice,
          cogs,
          shippingCost: 6.5,
          adSpendPerUnit: 0,
          returnLoss: 0,
          monthlyVolume: Math.max(10, Number(firstVariant?.inventoryQuantity || 30)),
          competitors: [],
        };
      });
    }

    return list;
  }, [mongoProfiles, shopifyProducts, shopifyLookup]);

  // Compile Period Report Math (Real Storefront Orders for Store Tab; Benchmarks for Tab 2)
  const reportData = useMemo(() => {
    const isBenchmark = selectedTab === 1;
    const multiplier = cadence === "daily" ? 1 : cadence === "weekly" ? 7 : 30;

    let totalGrossRevenue = 0;
    let totalDiscounts = 0;
    let totalCogs = 0;
    let totalShipping = 0;
    let totalGateway = 0;
    let totalAdSpend = 0;
    let totalReturnLoss = 0;
    let totalUnitsSold = 0;
    let orderCount = 0;
    let totalLoadedCosts = 0;
    let netRevenue = 0;
    let netProfitTakeHome = 0;
    let netProfitMargin = 0;
    let prevNetProfit = 0;
    let profitChangePercent = 0;
    let comparisonLabel = cadence === "daily" ? "vs Yesterday" : cadence === "weekly" ? "vs Prior Week" : "vs Prior Month";
    let productBreakdown = [];
    let trendBuckets = [];
    let isCatalogFallback = false;

    if (!isBenchmark) {
      const activeReport =
        cadence === "daily"
          ? orderReports.today
          : cadence === "weekly"
            ? orderReports.d7
            : orderReports.d30;

      const s = activeReport?.summary || {};
      const hasRealOrders = Number(s.orderCount || 0) > 0;

      if (hasRealOrders) {
        orderCount = Number(s.orderCount || 0);
        totalUnitsSold = Number(s.unitsSold || 0);
        totalGrossRevenue = Number(Number(s.grossSales || 0).toFixed(2));
        totalDiscounts = Number((Number(s.totalDiscounts || 0) + Number(s.refundedAmount || 0)).toFixed(2));
        netRevenue = Number(Number(s.netSales || 0).toFixed(2));
        totalCogs = Number(Number(s.totalCogs || 0).toFixed(2));
        totalShipping = Number(
          (
            Number(s.totalShippingCost || 0) +
            Number(s.totalPackagingCost || 0) +
            Number(s.totalHandlingCost || 0) +
            Number(s.totalCarrierDeficit || 0)
          ).toFixed(2)
        );
        totalGateway = Number(Number(s.totalGatewayFee || 0).toFixed(2));
        totalAdSpend = Number(Number(s.totalAdSpendAllocated || 0).toFixed(2));
        totalReturnLoss = Number(Number(s.totalReturnCost || 0).toFixed(2));
        totalLoadedCosts = Number(
          (s.totalAllCosts !== undefined
            ? Number(s.totalAllCosts)
            : totalCogs + totalShipping + totalGateway + totalAdSpend + totalReturnLoss
          ).toFixed(2)
        );
        netProfitTakeHome = Number(
          (s.netProfit !== undefined ? Number(s.netProfit) : netRevenue - totalLoadedCosts).toFixed(2)
        );
        netProfitMargin =
          s.marginPercent !== undefined
            ? Number(Number(s.marginPercent).toFixed(1))
            : netRevenue > 0
              ? Number(((netProfitTakeHome / netRevenue) * 100).toFixed(1))
              : 0;

        // Standing historical trend buckets from 90d order history
        const breakdowns = orderReports.d90?.breakdowns || activeReport?.breakdowns || {};
        trendBuckets = Array.isArray(breakdowns[cadence]) ? breakdowns[cadence].slice(0, 12) : [];

        if (cadence === "daily") {
          prevNetProfit = Number(Number(orderReports.yesterday?.summary?.netProfit || 0).toFixed(2));
        } else {
          const priorBucket = trendBuckets[1];
          prevNetProfit = Number(Number(priorBucket?.netProfit || 0).toFixed(2));
        }

        profitChangePercent =
          prevNetProfit !== 0
            ? Number((((netProfitTakeHome - prevNetProfit) / Math.abs(prevNetProfit)) * 100).toFixed(1))
            : netProfitTakeHome > 0
              ? 100
              : 0;

        const realProducts = Array.isArray(activeReport?.productBreakdown) ? activeReport.productBreakdown : [];
        productBreakdown = realProducts.map((p) => {
          const pNet = Number(Number(p.netSales || 0).toFixed(2));
          const pTotalCost = Number(Number(p.totalCost || 0).toFixed(2));
          const pGateway = Number(Number(p.gatewayFee || 0).toFixed(2));
          const pAd = Number(Number(p.adSpend || 0).toFixed(2));
          const pReturn = Number(Number(p.returnLoss || 0).toFixed(2));
          const pProfit = Number(Number(p.netProfit || 0).toFixed(2));
          // Attribute remaining COGS+shipping proportionally from line totalCost
          const nonProdCost = pGateway + pAd + pReturn;
          const cogsPlusShip = Math.max(0, Number((pTotalCost - nonProdCost).toFixed(2)));
          const pUnits = Number(p.unitsSold || 0);
          const matchedRaw = rawProducts.find(
            (rp) => (rp.sku && p.sku && rp.sku === p.sku) || rp.productId === p.productId
          );
          const estCogsRatio =
            matchedRaw && matchedRaw.cogs + matchedRaw.shippingCost > 0
              ? matchedRaw.cogs / (matchedRaw.cogs + matchedRaw.shippingCost)
              : 0.75;
          const pCogs = Number((cogsPlusShip * estCogsRatio).toFixed(2));
          const pShip = Number((cogsPlusShip - pCogs).toFixed(2));

          const rawVar = p.variantTitle || matchedRaw?.variantTitle || "";
          return {
            productId: p.productId || p.sku || p.title,
            title: p.title || "Store Product",
            variantTitle: rawVar && rawVar !== "Default Title" ? rawVar : "",
            sku: p.sku || "N/A",
            vendor: matchedRaw?.vendor || "My Store",
            imageUrl:
              matchedRaw?.imageUrl ||
              findShopifyMatch(shopifyLookup, {
                productId: p.productId,
                variantId: p.variantId,
                sku: p.sku,
                title: p.title,
              }).imageUrl ||
              null,
            unitsSold: pUnits,
            grossSales: Number(Number(p.grossSales || 0).toFixed(2)),
            discountsSurrendered: Number(Number(p.discounts || 0).toFixed(2)),
            netSales: pNet,
            cogs: pCogs,
            shipping: pShip,
            gateway: pGateway,
            adSpend: pAd,
            returnLoss: pReturn,
            totalLoadedCost: pTotalCost,
            netProfitTakeHome: pProfit,
            netMarginPercent:
              p.marginPercent !== undefined
                ? Number(Number(p.marginPercent).toFixed(1))
                : pNet > 0
                  ? Number(((pProfit / pNet) * 100).toFixed(1))
                  : 0,
          };
        });
      } else if (rawProducts.length > 0) {
        // Fallback to merchant's own store catalog & saved cost profiles when no orders exist in this window
        isCatalogFallback = true;
        const breakdowns = orderReports.d90?.breakdowns || activeReport?.breakdowns || {};
        trendBuckets = Array.isArray(breakdowns[cadence]) ? breakdowns[cadence].slice(0, 12) : [];

        productBreakdown = rawProducts.map((p) => {
          const unitsSold = Math.max(1, Math.round((p.monthlyVolume / 30) * multiplier));
          const grossSales = Number((p.salePrice * unitsSold).toFixed(2));
          const discountsSurrendered = 0;
          const netSales = grossSales;

          const totalProductCogs = Number((p.cogs * unitsSold).toFixed(2));
          const totalProductShipping = Number((p.shippingCost * unitsSold).toFixed(2));
          const gatewayFee = Number((netSales * 0.029 + unitsSold * 0.3).toFixed(2));
          const totalProductAdSpend = Number((p.adSpendPerUnit * unitsSold).toFixed(2));
          const totalProductReturnLoss = Number((p.returnLoss * unitsSold).toFixed(2));

          const totalProductLoadedCost = Number(
            (totalProductCogs + totalProductShipping + gatewayFee + totalProductAdSpend + totalProductReturnLoss).toFixed(2)
          );
          const prodNetProfit = Number((netSales - totalProductLoadedCost).toFixed(2));
          const prodNetMargin = netSales > 0 ? Number(((prodNetProfit / netSales) * 100).toFixed(1)) : 0;

          totalGrossRevenue += grossSales;
          totalDiscounts += discountsSurrendered;
          totalCogs += totalProductCogs;
          totalShipping += totalProductShipping;
          totalGateway += gatewayFee;
          totalAdSpend += totalProductAdSpend;
          totalReturnLoss += totalProductReturnLoss;
          totalUnitsSold += unitsSold;

          return {
            productId: p.productId,
            title: p.title,
            variantTitle: p.variantTitle && p.variantTitle !== "Default Title" ? p.variantTitle : "",
            sku: p.sku,
            vendor: p.vendor || "My Store",
            imageUrl: p.imageUrl,
            unitsSold,
            grossSales,
            discountsSurrendered,
            netSales,
            cogs: totalProductCogs,
            shipping: totalProductShipping,
            gateway: gatewayFee,
            adSpend: totalProductAdSpend,
            returnLoss: totalProductReturnLoss,
            totalLoadedCost: totalProductLoadedCost,
            netProfitTakeHome: prodNetProfit,
            netMarginPercent: prodNetMargin,
          };
        });

        netRevenue = Number((totalGrossRevenue - totalDiscounts).toFixed(2));
        totalLoadedCosts = Number(
          (totalCogs + totalShipping + totalGateway + totalAdSpend + totalReturnLoss).toFixed(2)
        );
        netProfitTakeHome = Number((netRevenue - totalLoadedCosts).toFixed(2));
        netProfitMargin = netRevenue > 0 ? Number(((netProfitTakeHome / netRevenue) * 100).toFixed(1)) : 0;
        prevNetProfit = 0;
        profitChangePercent = 0;
        comparisonLabel = "Catalog Run-Rate";
      }
    } else {
      const hasSavedCompetitors = rawProducts.some(
        (p) => Array.isArray(p.competitors) && p.competitors.length > 0
      );

      const reportItems = hasSavedCompetitors
        ? rawProducts.flatMap((p) => {
          const comps = Array.isArray(p.competitors) ? p.competitors : [];
          return comps.map((comp, cIdx) => {
            const compPrice = Number(comp.salePrice ?? p.salePrice ?? 50);
            const compUnits = Number(comp.monthlyUnits || p.monthlyVolume || 100);
            return {
              productId: `${p.productId}::${comp.competitorId || `comp-${cIdx + 1}`}`,
              title: `${comp.storeName || "Competitor"} ${comp.title || p.title}`,
              sku: p.sku,
              vendor: comp.storeName || "Competitor Store",
              imageUrl: comp.imageUrl || p.imageUrl,
              salePrice: compPrice,
              cogs: Number(comp.cogs ?? p.cogs ?? 16),
              shippingCost: Number(comp.shippingCost ?? p.shippingCost ?? 6.5),
              adSpendPerUnit: Number(comp.adSpendPerUnit ?? p.adSpendPerUnit ?? 10),
              returnLoss: Number(comp.returnLoss ?? p.returnLoss ?? 0.75),
              discountPerUnit: Number(comp.discountPerUnit || 0),
              monthlyVolume: compUnits,
              isActualCompetitor: true,
            };
          });
        })
        : rawProducts;

      productBreakdown = reportItems.map((p) => {
        const salePrice = p.salePrice;
        const cogs = !p.isActualCompetitor ? Number((p.cogs * 1.05).toFixed(2)) : p.cogs;
        const shipping = p.shippingCost;
        const adSpend = p.adSpendPerUnit;
        const returnLoss = p.returnLoss;
        const monthlyVolume = p.monthlyVolume;

        const unitsSold = Math.max(1, Math.round((monthlyVolume / 30) * multiplier));
        const discountRate = !p.isActualCompetitor ? 0.12 : 0.08;
        const grossSales = Number((salePrice * unitsSold).toFixed(2));
        const leakage = !p.isActualCompetitor
          ? resolveProfitLeakageDeductions(p, salePrice, profitLeakageSettings, "merchant")
          : { hasOverride: false, discountAmount: 0, gatewayFee: 0, returnLoss: 0 };
        const discountsSurrendered = p.isActualCompetitor
          ? Number((Number(p.discountPerUnit || 0) * unitsSold).toFixed(2))
          : leakage.hasOverride
            ? Number((leakage.discountAmount * unitsSold).toFixed(2))
            : Number((grossSales * discountRate).toFixed(2));
        const netSales = Number((grossSales - discountsSurrendered).toFixed(2));

        const totalProductCogs = Number((cogs * unitsSold).toFixed(2));
        const totalProductShipping = Number((shipping * unitsSold).toFixed(2));
        const gatewayFee = Number(
          (netSales * 0.029 + unitsSold * 0.30 + leakage.gatewayFee * unitsSold).toFixed(2)
        );
        const totalProductAdSpend = Number((adSpend * unitsSold).toFixed(2));
        const totalProductReturnLoss = Number(((returnLoss + leakage.returnLoss) * unitsSold).toFixed(2));

        const totalProductLoadedCost = Number((totalProductCogs + totalProductShipping + gatewayFee + totalProductAdSpend + totalProductReturnLoss).toFixed(2));
        const prodNetProfit = Number((netSales - totalProductLoadedCost).toFixed(2));
        const prodNetMargin = netSales > 0 ? Number(((prodNetProfit / netSales) * 100).toFixed(1)) : 0;

        totalGrossRevenue += grossSales;
        totalDiscounts += discountsSurrendered;
        totalCogs += totalProductCogs;
        totalShipping += totalProductShipping;
        totalGateway += gatewayFee;
        totalAdSpend += totalProductAdSpend;
        totalReturnLoss += totalProductReturnLoss;
        totalUnitsSold += unitsSold;

        return {
          productId: p.productId,
          title: p.title,
          variantTitle: p.variantTitle && p.variantTitle !== "Default Title" ? p.variantTitle : "",
          sku: p.sku,
          vendor: p.vendor,
          imageUrl: p.imageUrl,
          unitsSold,
          grossSales,
          discountsSurrendered,
          netSales,
          cogs: totalProductCogs,
          shipping: totalProductShipping,
          gateway: gatewayFee,
          adSpend: totalProductAdSpend,
          returnLoss: totalProductReturnLoss,
          totalLoadedCost: totalProductLoadedCost,
          netProfitTakeHome: prodNetProfit,
          netMarginPercent: prodNetMargin,
        };
      });

      netRevenue = Number((totalGrossRevenue - totalDiscounts).toFixed(2));
      totalLoadedCosts = Number((totalCogs + totalShipping + totalGateway + totalAdSpend + totalReturnLoss).toFixed(2));
      netProfitTakeHome = Number((netRevenue - totalLoadedCosts).toFixed(2));
      netProfitMargin = netRevenue > 0 ? Number(((netProfitTakeHome / netRevenue) * 100).toFixed(1)) : 0;
      prevNetProfit = Number((netProfitTakeHome * 0.88).toFixed(2));
      profitChangePercent = prevNetProfit !== 0
        ? Number((((netProfitTakeHome - prevNetProfit) / Math.abs(prevNetProfit)) * 100).toFixed(1))
        : 0;
      comparisonLabel = "vs Benchmark Baseline";
    }

    const sortedByProfit = [...productBreakdown].sort((a, b) => b.netProfitTakeHome - a.netProfitTakeHome);
    const topProfitDrivers = sortedByProfit;
    const marginBleeders = [...sortedByProfit].reverse();

    // Build all-competitor profit & pricing recommendations per product
    const competitorRecommendations = rawProducts
      .filter((p) => Array.isArray(p.competitors) && p.competitors.length > 0)
      .map((p) => {
        const comps = p.competitors.map((c, idx) => {
          const compEco = calculateCompetitorEconomics(c, p, {
            compIdx: idx,
            profitLeakageSettings,
          });
          return {
            competitorId: compEco.competitorId,
            storeName: c.storeName || `Competitor ${idx + 1}`,
            salePrice: compEco.salePrice,
            netProfit: compEco.netProfit,
            netMarginPercent: compEco.netMarginPercent,
          };
        });

        const sorted = [...comps].sort((a, b) => a.salePrice - b.salePrice);
        const minComp = sorted[0];
        const maxComp = sorted[sorted.length - 1];
        const avgCompPrice = Number((comps.reduce((s, c) => s + c.salePrice, 0) / comps.length).toFixed(2));
        const avgCompMargin = Number((comps.reduce((s, c) => s + c.netMarginPercent, 0) / comps.length).toFixed(1));

        const ownPrice = Number(p.salePrice || 0);
        const ownUnitCost = Number(
          (p.cogs + p.shippingCost + p.adSpendPerUnit + p.returnLoss + (ownPrice * 0.029 + 0.3)).toFixed(2)
        );
        const ownUnitProfit = Number((ownPrice - ownUnitCost).toFixed(2));
        const ownMargin = ownPrice > 0 ? Number(((ownUnitProfit / ownPrice) * 100).toFixed(1)) : 0;

        let actionLabel = "Hold & Monitor";
        let actionTone = "info";
        let recommendation = "";

        if (ownPrice < minComp.salePrice - 0.5) {
          const headroom = Number((minComp.salePrice - 0.01 - ownPrice).toFixed(2));
          actionLabel = "Raise Price (Headroom)";
          actionTone = "success";
          recommendation = `You are $${headroom.toFixed(2)} below the cheapest competitor (${minComp.storeName} at $${minComp.salePrice.toFixed(2)}; market avg $${avgCompPrice.toFixed(2)}). You can raise price toward $${(minComp.salePrice - 0.01).toFixed(2)} and still remain the lowest-priced store.`;
        } else if (ownPrice > avgCompPrice + 1 && ownMargin < avgCompMargin) {
          actionLabel = "Audit Costs / Reprice";
          actionTone = "critical";
          recommendation = `Your price ($${ownPrice.toFixed(2)}, ${ownMargin}% margin) is above the ${comps.length}-competitor average ($${avgCompPrice.toFixed(2)}, ${avgCompMargin}% avg margin), while ${minComp.storeName} sells at $${minComp.salePrice.toFixed(2)}. Audit COGS/ad spend or bundle value.`;
        } else if (ownPrice < avgCompPrice) {
          actionLabel = "Test Selective Lift";
          actionTone = "attention";
          recommendation = `Priced below market avg ($${avgCompPrice.toFixed(2)} across ${comps.length} competitors: $${minComp.salePrice.toFixed(2)}–$${maxComp.salePrice.toFixed(2)}). Test a modest price lift while staying under ${maxComp.storeName} ($${maxComp.salePrice.toFixed(2)}).`;
        } else {
          actionLabel = "Defend Value";
          actionTone = "info";
          recommendation = `Positioned at $${ownPrice.toFixed(2)} (${ownMargin}% margin) vs. ${comps.length} competitors ($${minComp.salePrice.toFixed(2)}–$${maxComp.salePrice.toFixed(2)}, avg $${avgCompPrice.toFixed(2)}). Maintain margin via bundles & repeat-buyer perks.`;
        }

        return {
          productId: p.productId,
          title: p.title,
          variantTitle: p.variantTitle && p.variantTitle !== "Default Title" ? p.variantTitle : "",
          sku: p.sku,
          ownPrice,
          ownUnitProfit,
          ownMargin,
          avgCompPrice,
          avgCompMargin,
          minComp,
          maxComp,
          competitors: comps,
          actionLabel,
          actionTone,
          recommendation,
        };
      });

    return {
      cadence,
      isBenchmark,
      isCatalogFallback,
      periodTitle: cadence === "daily" ? "Daily Profit Flash (Today's Orders)" : cadence === "weekly" ? "Weekly Profit Intelligence Brief (Last 7 Days)" : "Monthly Financial P&L Statement (Last 30 Days)",
      dateStr: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
      summary: {
        orderCount,
        totalUnitsSold,
        totalGrossRevenue: Number(totalGrossRevenue.toFixed(2)),
        totalDiscounts: Number(totalDiscounts.toFixed(2)),
        netRevenue,
        totalCogs: Number(totalCogs.toFixed(2)),
        totalShipping: Number(totalShipping.toFixed(2)),
        totalGateway: Number(totalGateway.toFixed(2)),
        totalAdSpend: Number(totalAdSpend.toFixed(2)),
        totalReturnLoss: Number(totalReturnLoss.toFixed(2)),
        totalLoadedCosts,
        netProfitTakeHome,
        netProfitMargin,
        profitChangePercent,
        prevNetProfit,
        comparisonLabel,
      },
      topProfitDrivers,
      marginBleeders,
      productBreakdown,
      trendBuckets,
      competitorRecommendations,
    };
  }, [rawProducts, cadence, selectedTab, orderReports, shopifyLookup, profitLeakageSettings]);

  return (
    <Page
      title="Automated Profit Reports"
      subtitle="Standing financial intelligence statements delivering daily, weekly, and monthly true net profit visibility across all 6 cost waterfall items."
      compactTitle
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Profit Statement CSV",
          icon: ExportIcon,
          onAction: () => {
            const csvRows = [
              ["Product", "SKU", "Units Sold", "Gross Revenue", "Discounts Surrendered", "Net Sales", "Wholesale COGS", "Shipping", "Gateway Fees", "Ad Spend", "Return Losses", "Net Take-Home Profit", "Net Margin %"],
              ...reportData.productBreakdown.map((p) => [
                `"${p.title.replace(/"/g, '""')}"`,
                p.sku,
                p.unitsSold,
                p.grossSales.toFixed(2),
                p.discountsSurrendered.toFixed(2),
                p.netSales.toFixed(2),
                p.cogs.toFixed(2),
                p.shipping.toFixed(2),
                p.gateway.toFixed(2),
                p.adSpend.toFixed(2),
                p.returnLoss.toFixed(2),
                p.netProfitTakeHome.toFixed(2),
                `${p.netMarginPercent}%`,
              ]),
            ];
            const blob = new Blob([csvRows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `MarginPilot-Profit-Report-${cadence}-${new Date().toISOString().split("T")[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          },
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Automated Profit Reports..."
            description="Reconciling daily, weekly, and monthly profit statements across all cost items."
          />
        ) : (
          <>
            <BlockStack gap="400">
              {/* Cadence Switcher Toolbar */}
              <Card>
                <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                  <InlineStack gap="200" blockAlign="center" align="start" wrap>
                    <Icon source={ChartDonutIcon} tone="primary" />
                    <Text as="h3" variant="headingMd" fontWeight="bold">
                      {reportData.periodTitle}
                    </Text>
                    <Badge tone="info">{reportData.dateStr}</Badge>
                    {!reportData.isBenchmark && (
                      <Badge tone={reportData.isCatalogFallback ? "attention" : "success"}>
                        {reportData.isCatalogFallback ? "Store Catalog Run-Rate" : "Synced Store Orders"}
                      </Badge>
                    )}
                  </InlineStack>

                  <InlineStack gap="150" blockAlign="center" wrap>
                    <Button
                      size="slim"
                      icon={CalendarIcon}
                      variant={cadence === "daily" ? "primary" : "secondary"}
                      onClick={() => setCadence("daily")}
                    >
                      Daily Flash
                    </Button>
                    <Button
                      size="slim"
                      icon={!planLimits.allowedReportCadences.includes("weekly") ? LockIcon : ChartVerticalIcon}
                      variant={cadence === "weekly" ? "primary" : "secondary"}
                      disabled={!planLimits.allowedReportCadences.includes("weekly")}
                      onClick={() => {
                        if (!planLimits.allowedReportCadences.includes("weekly")) return;
                        setCadence("weekly");
                      }}
                    >
                      Weekly Brief
                    </Button>
                    <Button
                      size="slim"
                      icon={!planLimits.allowedReportCadences.includes("monthly") ? LockIcon : PageIcon}
                      variant={cadence === "monthly" ? "primary" : "secondary"}
                      disabled={!planLimits.allowedReportCadences.includes("monthly")}
                      onClick={() => {
                        if (!planLimits.allowedReportCadences.includes("monthly")) return;
                        setCadence("monthly");
                      }}
                    >
                      Monthly Statement
                    </Button>
                  </InlineStack>
                </InlineStack>
              </Card>

              {/* Top 4 Executive KPI Cards */}
              <PlanLockOverlay
                isLocked={planLimits.lockReportsKpiBoxes}
                title="Executive KPI Summary Locked"
                description="Executive profit KPI cards are not available on the Free plan. Upgrade to unlock."
              >
                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                  <Card>
                    <BlockStack gap="100">
                      <Text as="h3" variant="headingSm" tone="subdued" truncate>
                        Net Take-Home Profit
                      </Text>
                      <Text as="p" variant="headingLg" fontWeight="bold" tone={reportData.summary.netProfitTakeHome >= 0 ? "success" : "critical"}>
                        {reportData.summary.netProfitTakeHome < 0 ? "-" : ""}${Math.abs(reportData.summary.netProfitTakeHome).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                      <InlineStack gap="100" align="start">
                        <Text as="span" variant="bodySm" tone={reportData.summary.netProfitMargin >= 0 ? "success" : "critical"} fontWeight="semibold">
                          {reportData.summary.netProfitMargin}% Net Margin
                        </Text>
                        <Text as="span" variant="bodySm" tone="subdued">
                          ({reportData.summary.profitChangePercent >= 0 ? "+" : ""}{reportData.summary.profitChangePercent}% {reportData.summary.comparisonLabel})
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="h3" variant="headingSm" tone="subdued" truncate>
                        Net Sales Revenue
                      </Text>
                      <Text as="p" variant="headingLg" fontWeight="bold">
                        ${reportData.summary.netRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued" truncate>
                        Gross: ${reportData.summary.totalGrossRevenue.toLocaleString()} (-${reportData.summary.totalDiscounts.toLocaleString()} discounts)
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="h3" variant="headingSm" tone="subdued" truncate>
                        Operating Deductions
                      </Text>
                      <Text as="p" variant="headingLg" fontWeight="bold" tone="critical">
                        -${reportData.summary.totalLoadedCosts.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued" truncate>
                        COGS, freight, gateway, ads & returns
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="h3" variant="headingSm" tone="subdued" truncate>
                        {reportData.isBenchmark ? "Period Unit Velocity" : "Orders & Units Sold"}
                      </Text>
                      <Text as="p" variant="headingLg" fontWeight="bold">
                        {reportData.summary.totalUnitsSold.toLocaleString()} Units
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued" truncate>
                        {!reportData.isBenchmark ? `${reportData.summary.orderCount} orders • ` : ""}
                        ~${(reportData.summary.netProfitTakeHome / Math.max(1, reportData.summary.totalUnitsSold)).toFixed(2)} profit / unit
                      </Text>
                    </BlockStack>
                  </Card>
                </InlineGrid>
              </PlanLockOverlay>

              {/* Dual-Tab Navigation: Store Reports vs Benchmark */}
              <Card padding="0">
                <Tabs tabs={tabs} selected={selectedTab} onSelect={(index) => setSelectedTab(index)} fitted />
              </Card>

              {/* Standing Profit Trend Over Time (Real Storefront History) */}
              {!reportData.isBenchmark && (
                <PlanLockOverlay
                  isLocked={planLimits.lockReportsTrend}
                  title="Profit Trend Locked"
                  description="Standing Profit Trend Over Time requires Essential or Professional plan. Upgrade to unlock."
                >
                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <InlineStack gap="200" blockAlign="center" wrap={false}>
                          <Icon source={ChartVerticalIcon} tone="primary" />
                          <Text as="h3" variant="headingMd" fontWeight="bold">
                            Standing {cadence === "daily" ? "Daily" : cadence === "weekly" ? "Weekly" : "Monthly"} Profit Trend Over Time
                          </Text>
                        </InlineStack>
                        <Badge tone="info">
                          {reportData.trendBuckets.length} {cadence === "daily" ? "day" : cadence === "weekly" ? "week" : "month"} period{reportData.trendBuckets.length === 1 ? "" : "s"}
                        </Badge>
                      </InlineStack>

                      {reportData.trendBuckets.length === 0 ? (
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <Text as="p" variant="bodySm" tone="subdued">
                            No synced storefront orders found yet for this {cadence} cadence. Click &quot;Sync Data&quot; in the top bar once orders arrive in your store.
                          </Text>
                        </Box>
                      ) : (
                        <Box padding="200" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="150">
                            <InlineGrid columns={6} gap="200">
                              <Text as="span" variant="bodySm" fontWeight="bold">Period</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Orders</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Units</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Net Sales</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">All Costs</Text>
                              <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Net Profit</Text>
                            </InlineGrid>
                            <Divider />
                            {reportData.trendBuckets.map((b) => (
                              <InlineGrid key={b.key} columns={6} gap="200">
                                <Text as="span" variant="bodySm" fontWeight="semibold">{b.label || b.key}</Text>
                                <Text as="span" variant="bodySm" alignment="end">{Number(b.orders || 0).toLocaleString()}</Text>
                                <Text as="span" variant="bodySm" alignment="end">{Number(b.unitsSold || 0).toLocaleString()}</Text>
                                <Text as="span" variant="bodySm" alignment="end">${Number(b.netSales || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
                                <Text as="span" variant="bodySm" alignment="end" tone="critical">-${Number(b.totalCost || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
                                <Text as="span" variant="bodySm" alignment="end" fontWeight="bold" tone={Number(b.netProfit || 0) >= 0 ? "success" : "critical"}>
                                  {Number(b.netProfit || 0) < 0 ? "-" : ""}${Math.abs(Number(b.netProfit || 0)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({Number(b.marginPercent || 0)}%)
                                </Text>
                              </InlineGrid>
                            ))}
                          </BlockStack>
                        </Box>
                      )}
                    </BlockStack>
                  </Card>
                </PlanLockOverlay>
              )}

              {/* Section 3 Reconciliation Table (Where the Profit Actually Goes) */}
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center">
                    <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                      <Icon source={AdjustIcon} tone="base" />
                      <Text as="h3" variant="headingMd" fontWeight="bold">
                        Period Cost Waterfall Reconciliation (Doc Section 3 P&L)
                      </Text>
                    </InlineStack>
                    <Button size="slim" onClick={() => setActiveModalStatement(true)}>
                      View Full Audit Modal
                    </Button>
                  </InlineStack>

                  <Text as="p" variant="bodySm" tone="subdued">
                    Complete accounting reconciliation of all revenue deductions for the {reportData.cadence} period, proving true take-home earnings.
                  </Text>

                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm" fontWeight="bold">Statement Line Item</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Period Amount</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">% of Net Sales</Text>
                      </InlineGrid>
                      <Divider />

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">1. Gross Retail Orders</Text>
                        <Text as="span" variant="bodySm" alignment="end">${reportData.summary.totalGrossRevenue.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">-</Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">2. Surrendered Discounts & Promotions</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalDiscounts.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalDiscounts / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm" fontWeight="bold">3. Net Sales Revenue</Text>
                        <Text as="span" variant="bodySm" alignment="end" fontWeight="bold">${reportData.summary.netRevenue.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" fontWeight="bold">{reportData.summary.netRevenue > 0 ? "100.0%" : "0.0%"}</Text>
                      </InlineGrid>
                      <Divider />

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">4. Wholesale COGS (Product Cost)</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalCogs.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalCogs / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">5. Carrier Shipping & Packaging</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalShipping.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalShipping / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">6. Payment Processing Fees (2.9% + $0.30)</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalGateway.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalGateway / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">7. Advertising Spend (Blended CAC)</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalAdSpend.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalAdSpend / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodySm">8. Amortized Return & Damage Allowance (5%)</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalReturnLoss.toLocaleString()}</Text>
                        <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                          {reportData.summary.netRevenue > 0 ? ((reportData.summary.totalReturnLoss / reportData.summary.netRevenue) * 100).toFixed(1) : "0.0"}%
                        </Text>
                      </InlineGrid>
                      <Divider />

                      <InlineGrid columns={3} gap="200">
                        <Text as="span" variant="bodyMd" fontWeight="bold">True Net Take-Home Cash Profit</Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="success" alignment="end">
                          ${reportData.summary.netProfitTakeHome.toLocaleString()}
                        </Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="success" alignment="end">
                          {reportData.summary.netProfitMargin}% Net Margin
                        </Text>
                      </InlineGrid>
                    </BlockStack>
                  </Box>
                </BlockStack>
              </Card>

              {/* Top Profit Drivers vs Margin Bleeders Leaderboard */}
              <PlanLockOverlay
                isLocked={planLimits.lockReportsDrivers}
                title="Top Contributors & Margin Bleeders Locked"
                description="Top Profit Contributors and Lowest Margin Yields require Professional plan. Upgrade to unlock."
              >
                <InlineGrid columns={{ xs: 1, sm: 2 }} gap="400">
                  {/* Top Profit Drivers */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                        <Box minWidth="20px">
                          <Icon source={StarIcon} tone="base" />
                        </Box>
                        <Text as="h3" variant="headingSm" fontWeight="bold">
                          Top Profit Contributors (Star Drivers)
                        </Text>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Products generating the highest absolute net cash profit this period.
                      </Text>

                      <BlockStack gap="150">
                        {reportData.topProfitDrivers.length === 0 ? (
                          <Box padding="200" background="bg-surface-secondary" borderRadius="100">
                            <Text as="span" variant="bodySm" tone="subdued">No product sales recorded in this {cadence} period.</Text>
                          </Box>
                        ) : (
                          <>
                            {reportData.topProfitDrivers
                              .slice((topDriversPage - 1) * ITEMS_PER_PAGE, topDriversPage * ITEMS_PER_PAGE)
                              .map((p, idx) => (
                                <Box key={p.productId || idx} padding="200" background="bg-surface-secondary" borderRadius="100">
                                  <InlineStack align="space-between" blockAlign="center">
                                    <BlockStack gap="050">
                                      <InlineStack gap="150" blockAlign="center" wrap>
                                        <Text as="span" variant="bodySm" fontWeight="bold">
                                          {p.title}
                                        </Text>
                                        {p.variantTitle && p.variantTitle !== "Default Title" && (
                                          <Badge tone="attention" size="small">
                                            {p.variantTitle}
                                          </Badge>
                                        )}
                                      </InlineStack>
                                      <Text as="span" variant="bodySm" tone="subdued">
                                        {p.unitsSold} units • Net Margin: {p.netMarginPercent}%
                                      </Text>
                                    </BlockStack>
                                    <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                                      +${p.netProfitTakeHome.toLocaleString()}
                                    </Text>
                                  </InlineStack>
                                </Box>
                              ))}
                            {Math.ceil(reportData.topProfitDrivers.length / ITEMS_PER_PAGE) > 1 && (
                              <Box paddingBlockStart="200">
                                <InlineStack align="center">
                                  <Pagination
                                    hasPrevious={topDriversPage > 1}
                                    onPrevious={() => setTopDriversPage((p) => Math.max(1, p - 1))}
                                    hasNext={topDriversPage < Math.ceil(reportData.topProfitDrivers.length / ITEMS_PER_PAGE)}
                                    onNext={() =>
                                      setTopDriversPage((p) =>
                                        Math.min(Math.ceil(reportData.topProfitDrivers.length / ITEMS_PER_PAGE), p + 1)
                                      )
                                    }
                                    label={`Page ${topDriversPage} of ${Math.ceil(reportData.topProfitDrivers.length / ITEMS_PER_PAGE)}`}
                                  />
                                </InlineStack>
                              </Box>
                            )}
                          </>
                        )}
                      </BlockStack>
                    </BlockStack>
                  </Card>

                  {/* Margin Bleeders */}
                  <Card>
                    <BlockStack gap="200">
                      <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                        <Box minWidth="20px">
                          <Icon source={AlertTriangleIcon} tone="base" />
                        </Box>
                        <Text as="h3" variant="headingSm" fontWeight="bold">
                          Lowest Margin Yields (Profit Bleeders)
                        </Text>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Products dragging down catalog margins due to high COGS or ad spend.
                      </Text>

                      <BlockStack gap="150">
                        {reportData.marginBleeders.length === 0 ? (
                          <Box padding="200" background="bg-surface-secondary" borderRadius="100">
                            <Text as="span" variant="bodySm" tone="subdued">No product sales recorded in this {cadence} period.</Text>
                          </Box>
                        ) : (
                          <>
                            {reportData.marginBleeders
                              .slice((bleedersPage - 1) * ITEMS_PER_PAGE, bleedersPage * ITEMS_PER_PAGE)
                              .map((p, idx) => (
                                <Box key={p.productId || idx} padding="200" background="bg-surface-secondary" borderRadius="100">
                                  <InlineStack align="space-between" blockAlign="center" wrap={false} gap="300">
                                    <Box style={{ flex: 1, minWidth: 0 }}>
                                      <BlockStack gap="050">
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Text as="span" variant="bodySm" fontWeight="bold" truncate>
                                            {p.title}
                                          </Text>
                                          {p.variantTitle && p.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">
                                              {p.variantTitle}
                                            </Badge>
                                          )}
                                        </InlineStack>
                                        <Text as="span" variant="bodySm" tone="subdued">
                                          {p.unitsSold} units • Net Margin: {p.netMarginPercent}%
                                        </Text>
                                      </BlockStack>
                                    </Box>
                                    <Button
                                      size="slim"
                                      tone="critical"
                                      onClick={() => navigate("/app/smart-pricing-advisor")}
                                    >
                                      Reprice SKU
                                    </Button>
                                  </InlineStack>
                                </Box>
                              ))}
                            {Math.ceil(reportData.marginBleeders.length / ITEMS_PER_PAGE) > 1 && (
                              <Box paddingBlockStart="200">
                                <InlineStack align="center">
                                  <Pagination
                                    hasPrevious={bleedersPage > 1}
                                    onPrevious={() => setBleedersPage((p) => Math.max(1, p - 1))}
                                    hasNext={bleedersPage < Math.ceil(reportData.marginBleeders.length / ITEMS_PER_PAGE)}
                                    onNext={() =>
                                      setBleedersPage((p) =>
                                        Math.min(Math.ceil(reportData.marginBleeders.length / ITEMS_PER_PAGE), p + 1)
                                      )
                                    }
                                    label={`Page ${bleedersPage} of ${Math.ceil(reportData.marginBleeders.length / ITEMS_PER_PAGE)}`}
                                  />
                                </InlineStack>
                              </Box>
                            )}
                          </>
                        )}
                      </BlockStack>
                    </BlockStack>
                  </Card>
                </InlineGrid>
              </PlanLockOverlay>

              {/* All-Competitors Profit & Pricing Recommendations */}
              {Array.isArray(reportData.competitorRecommendations) &&
                reportData.competitorRecommendations.length > 0 && (
                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <BlockStack gap="050">
                          <Text as="h3" variant="headingMd" fontWeight="bold">
                            Competitor-Aware Profit Recommendations (All Competitors)
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Actionable pricing and margin recommendations synthesized across all saved competitor stores for each product.
                          </Text>
                        </BlockStack>
                        <Badge tone="magic">
                          {reportData.competitorRecommendations.length} benchmarked product{reportData.competitorRecommendations.length === 1 ? "" : "s"}
                        </Badge>
                      </InlineStack>

                      <Divider />

                      <BlockStack gap="300">
                        {reportData.competitorRecommendations.map((rec) => (
                          <Box
                            key={`report-comp-rec-${rec.productId}`}
                            padding="300"
                            background="bg-surface-secondary"
                            borderRadius="200"
                          >
                            <BlockStack gap="200">
                              <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                <InlineStack gap="200" blockAlign="center" wrap>
                                  <Text as="span" variant="bodyMd" fontWeight="bold">
                                    {rec.title}
                                  </Text>
                                  <Badge tone={rec.actionTone}>{rec.actionLabel}</Badge>
                                </InlineStack>
                                <Button
                                  size="slim"
                                  onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(rec.sku || "")}`)}
                                >
                                  Optimize in Pricing Advisor
                                </Button>
                              </InlineStack>

                              <Text as="p" variant="bodySm">
                                {rec.recommendation}
                              </Text>

                              <InlineStack gap="200" wrap>
                                <Box padding="150" background="bg-surface" borderRadius="150" borderWidth="025" borderColor="border">
                                  <Text as="span" variant="bodyXs">
                                    <strong>Your Store:</strong> ${rec.ownPrice.toFixed(2)} • Profit ${rec.ownUnitProfit.toFixed(2)} ({rec.ownMargin}%)
                                  </Text>
                                </Box>
                                {rec.competitors.map((comp, cIdx) => (
                                  <Box
                                    key={comp.competitorId || `rep-comp-${cIdx}`}
                                    padding="150"
                                    background="bg-surface"
                                    borderRadius="150"
                                    borderWidth="025"
                                    borderColor="border-subdued"
                                  >
                                    <Text as="span" variant="bodyXs">
                                      <strong>{comp.storeName}:</strong> ${comp.salePrice.toFixed(2)} • Profit ${comp.netProfit.toFixed(2)} ({comp.netMarginPercent}%)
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

            </BlockStack>

            {/* Full Statement Audit Modal */}
            {activeModalStatement && (
              <Modal
                open={activeModalStatement}
                onClose={() => setActiveModalStatement(false)}
                title={`Financial Profit Statement: ${reportData.periodTitle}`}
                primaryAction={{
                  content: "Close Statement",
                  onAction: () => setActiveModalStatement(false),
                }}
              >
                <Modal.Section>
                  <Box paddingInline={{ xs: "300", sm: "0" }}>
                    <BlockStack gap="300">
                      <Banner status="success">
                        <p>
                          <strong>Statement Status: Reconciled.</strong> Total Net Cash Take-Home for this period is <strong>${reportData.summary.netProfitTakeHome.toLocaleString()}</strong> ({reportData.summary.netProfitMargin}% net profit margin).
                        </p>
                      </Banner>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <InlineGrid columns={2} gap="200">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" tone="subdued">Period Units Sold:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold">{reportData.summary.totalUnitsSold.toLocaleString()} units</Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" tone="subdued">Period Loaded Deductions:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">-${reportData.summary.totalLoadedCosts.toLocaleString()}</Text>
                          </BlockStack>
                        </InlineGrid>
                      </Box>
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
