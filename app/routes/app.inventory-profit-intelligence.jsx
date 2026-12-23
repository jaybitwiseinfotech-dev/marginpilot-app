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
  Thumbnail,
  IndexTable,
  Modal,
  Icon,
  useBreakpoints,
} from "@shopify/polaris";
import {
  ProductIcon,
  SearchIcon,
  CashDollarIcon,
  ExportIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import { buildShopifyProductLookup, findShopifyMatch } from "../utils/shopifyProductMatch";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import ListPagination, { usePagination } from "../components/ListPagination";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements } from "../utils/planLimits";

export const loader = async ({ request }) => {
  const { admin, session, billing } = await authenticate.admin(request);
  const { activePlanKey } = await getActivePlanKey({ admin, billing });
  const shop = session.shop || "demo.myshopify.com";

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live storefront catalog & inventory levels via Shopify Admin GraphQL (paginated)
  try {
    const catalogData = await fetchAllShopifyProducts(admin, {
      includeCollections: true,
      includeHandle: true,
      includeVendor: true,
    });
    shopifyCollections = catalogData.collections || [];
    shopifyProducts = catalogData.products || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for inventory profit:", err.message);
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
    console.warn("[Backend] Could not query MongoDB profiles for inventory profit:", err.message);
  }

  // 3. Fetch Hidden Cost Detector overrides
  let hiddenCostSummary = null;
  try {
    const hcRes = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Hidden Cost summary error:", err.message);
  }

  // 4. Fetch 30-day real storefront order summary for real sales velocity & profit ranking
  let orderSummary30d = null;
  try {
    const ordRes = await backendFetch(`${BACKEND_URL}/api/orders/profit-summary?shop=${encodeURIComponent(shop)}&period=30d`
    );
    if (ordRes.ok) {
      orderSummary30d = await ordRes.json();
    }
  } catch (err) {
    console.warn("[Backend] 30d order summary error:", err.message);
  }

  return {
    shop,
    activePlanKey,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary,
    orderSummary30d,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "inventory-profit",
      moduleLabel: "Inventory Profit Intelligence",
      title: "Synced inventory stock & working capital analysis",
      description: "Refreshed live Shopify stock levels, profitability rankings, and trapped working capital.",
      route: "/app/inventory-profit-intelligence",
    });
  }

  return { ok: true };
};

function formatCurrency(val) {
  const num = Number(val || 0);
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function normalizeProductId(id) {
  const s = String(id || "").trim();
  const m = s.match(/(\d+)$/);
  return m ? m[1] : s;
}

export default function InventoryProfitIntelligencePage() {
  const {
    shop,
    activePlanKey = "free",
    shopifyProducts = [],
    mongoProfiles = [],
    hiddenCostSummary = null,
    orderSummary30d = null,
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Inventory Profit Intelligence synced",
    refreshToast: "Inventory Profit Intelligence refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setPageReady(true), 200);
    return () => clearTimeout(t);
  }, []);

  // Filter & Sort State
  const [searchValue, setSearchValue] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("capital_desc");
  const [activeModalItem, setActiveModalItem] = useState(null);
  const [clearanceDiscountPct, setClearanceDiscountPct] = useState("15");

  // Sync tier thresholds with Product Profitability Ranking
  const [tierThresholds, setTierThresholds] = useState({
    star: 30,
    healthy: 15,
    bleeder: 0,
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem(
        `marginpilot_ranking_tier_thresholds_${shop || "default"}`
      );
      if (saved) {
        const parsed = JSON.parse(saved);
        setTierThresholds({
          star: typeof parsed?.star === "number" ? parsed.star : 30,
          healthy: typeof parsed?.healthy === "number" ? parsed.healthy : 15,
          bleeder: typeof parsed?.bleeder === "number" ? parsed.bleeder : 0,
        });
      }
    } catch {
      // Ignore storage errors
    }
  }, [shop]);

  // Map real 30d storefront order metrics by normalized productId
  const realOrderMetricsMap = useMemo(() => {
    const map = new Map();
    const products = orderSummary30d?.data?.products || orderSummary30d?.products || [];
    for (const p of products) {
      const key = normalizeProductId(p.productId);
      if (!key) continue;
      const prev = map.get(key) || { unitsSold: 0, netSales: 0, netProfit: 0 };
      map.set(key, {
        unitsSold: prev.unitsSold + Number(p.unitsSold || 0),
        netSales: prev.netSales + Number(p.netSales || 0),
        netProfit: prev.netProfit + Number(p.netProfit || 0),
      });
    }
    return map;
  }, [orderSummary30d]);

  // Build catalog matching Product Profitability Ranking (only saved/tracked products first, enriched with live Shopify stock & prices)
  const rankedInventoryCatalog = useMemo(() => {
    const savedProfiles = (mongoProfiles || []).filter(
      (p) =>
        p.productId &&
        !String(p.productId).startsWith("comp-") &&
        !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    const rawItems = [];

    if (savedProfiles.length > 0) {
      const shopifyLookup = buildShopifyProductLookup(shopifyProducts);
      for (const sp of savedProfiles) {
        const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
          findShopifyMatch(shopifyLookup, {
            productId: sp.productId,
            variantId: sp.variantId,
            sku: sp.sku,
            title: sp.title,
          });

        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle ||
          (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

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

        const stockOnHand =
          matchedVariant?.inventoryQuantity !== undefined &&
            matchedVariant?.inventoryQuantity !== null
            ? Math.max(0, Number(matchedVariant.inventoryQuantity))
            : Math.max(0, Number(sp.inventoryQuantity ?? sp.inventoryCount ?? 0));

        const ord30 = realOrderMetricsMap.get(normalizeProductId(sp.productId));
        const realUnits30d = ord30 ? ord30.unitsSold : Number(sp.monthlyUnits ?? sp.monthlyVolume ?? 0);
        const realProfit30d = ord30
          ? ord30.netProfit
          : Number((eco.netProfit * realUnits30d).toFixed(2));

        rawItems.push({
          key: sp.variantId || matchedVariant?.id || sp.productId,
          productId: sp.productId,
          variantId: sp.variantId || matchedVariant?.id || "",
          title: sp.title || matchedShopify?.title || "Untitled Product",
          variantTitle,
          sku: sp.sku || matchedVariant?.sku || "N/A",
          imageUrl: sp.imageUrl || shopifyImg || "",
          stockOnHand,
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          gatewayRate: eco.gatewayRate,
          gatewayFixed: eco.gatewayFixed,
          adSpendPerUnit: eco.adSpendPerUnit,
          discountPerUnit: eco.discountPerUnit,
          returnLoss: eco.returnLoss,
          unitLoadedCost: eco.totalCost,
          unitNetProfit: eco.netProfit,
          netMarginPercent: eco.netMarginPercent,
          realUnits30d,
          realProfit30d,
        });
      }
    }

    // Rank products matching Product Profitability Ranking (High Profit -> Low Profit)
    const sortedForRank = [...rawItems].sort((a, b) => {
      if (b.realProfit30d !== a.realProfit30d) {
        return b.realProfit30d - a.realProfit30d;
      }
      if (b.netMarginPercent !== a.netMarginPercent) {
        return b.netMarginPercent - a.netMarginPercent;
      }
      return b.unitNetProfit - a.unitNetProfit;
    });
    const rankMap = new Map();
    sortedForRank.forEach((item, index) => {
      rankMap.set(item.key, index + 1);
    });
    const totalCount = sortedForRank.length;

    return rawItems.map((item) => {
      const profitRank = rankMap.get(item.key) || totalCount;
      // Working capital tied up in stock (COGS basis + Loaded Cost basis)
      const capitalTiedCogs = Number((item.stockOnHand * item.cogs).toFixed(2));
      const capitalTiedLoaded = Number((item.stockOnHand * item.unitLoadedCost).toFixed(2));
      const expectedStockRevenue = Number((item.stockOnHand * item.salePrice).toFixed(2));
      const expectedStockProfit = Number((item.stockOnHand * item.unitNetProfit).toFixed(2));
      const capitalReturnPercent =
        capitalTiedLoaded > 0
          ? Number(((expectedStockProfit / capitalTiedLoaded) * 100).toFixed(1))
          : 0;

      const dailyVelocity = item.realUnits30d > 0 ? item.realUnits30d / 30 : 0;
      const daysOfSupply =
        item.stockOnHand === 0
          ? 0
          : dailyVelocity > 0
            ? Math.round(item.stockOnHand / dailyVelocity)
            : null;

      // Assign exact Product Profitability Ranking tier
      let rankingTierLabel = "Healthy Margin";
      let isPoorRankTier = false;
      if (item.netMarginPercent <= tierThresholds.bleeder || item.unitNetProfit <= 0) {
        rankingTierLabel = "Profit Bleeder";
        isPoorRankTier = true;
      } else if (item.netMarginPercent < tierThresholds.healthy) {
        rankingTierLabel = "Low Margin";
        isPoorRankTier = true;
      } else if (item.netMarginPercent >= tierThresholds.star) {
        rankingTierLabel = "Star Driver";
      }

      // Flag stock sitting in poorly ranked / low-profit products
      const isPoorlyRanked =
        isPoorRankTier ||
        (totalCount >= 3 && profitRank > Math.ceil(totalCount * 0.65));

      let statusKey = "HEALTHY";
      let statusLabel = `${rankingTierLabel} • Healthy Stock`;
      let statusTone = "success";
      let actionRecommendation = `Ranked #${profitRank} (${rankingTierLabel}). Healthy return on working capital.`;

      if (item.stockOnHand === 0) {
        statusKey = "OUT_OF_STOCK";
        statusLabel = `${rankingTierLabel} • Out of Stock`;
        statusTone = "subdued";
        actionRecommendation = !isPoorRankTier
          ? `Top-ranked (${rankingTierLabel}) SKU has 0 stock — prioritize restocking.`
          : "0 stock tied up. Reprice before restocking.";
      } else if (item.unitNetProfit <= 0 || item.netMarginPercent <= tierThresholds.bleeder) {
        statusKey = "TRAPPED_LOW_PROFIT";
        statusLabel = `Flagged: ${rankingTierLabel} Capital Trap`;
        statusTone = "critical";
        actionRecommendation = `Stop reordering! Ranked #${profitRank} (${rankingTierLabel}) with ${formatCurrency(capitalTiedLoaded)} tied up in ${item.stockOnHand} units losing ${formatCurrency(Math.abs(item.unitNetProfit))}/unit.`;
      } else if (isPoorlyRanked) {
        statusKey = "TRAPPED_LOW_PROFIT";
        statusLabel = `Flagged: ${rankingTierLabel} Stock`;
        statusTone = "warning";
        actionRecommendation = `Ranked #${profitRank}/${totalCount} (${rankingTierLabel}, ${item.netMarginPercent}%). ${formatCurrency(capitalTiedLoaded)} tied up for only ${formatCurrency(expectedStockProfit)} profit — run clearance or raise price.`;
      } else if (item.netMarginPercent >= tierThresholds.star) {
        statusKey = "STAR_RETURN";
        statusLabel = "Star Driver • High Return";
        statusTone = "success";
        actionRecommendation = `Top-ranked #${profitRank} (${rankingTierLabel}). ${formatCurrency(expectedStockProfit)} expected profit on ${formatCurrency(capitalTiedLoaded)} capital — scale & protect stock.`;
      }

      return {
        ...item,
        profitRank,
        rankingTierLabel,
        totalRankedCount: totalCount,
        capitalTiedCogs,
        capitalTiedLoaded,
        expectedStockRevenue,
        expectedStockProfit,
        capitalReturnPercent,
        daysOfSupply,
        isFlaggedLowProfit: statusKey === "TRAPPED_LOW_PROFIT",
        statusKey,
        statusLabel,
        statusTone,
        actionRecommendation,
      };
    });
  }, [shopifyProducts, mongoProfiles, hiddenCostSummary, realOrderMetricsMap, tierThresholds]);

  // Summary KPIs across the storefront catalog
  const summary = useMemo(() => {
    let totalStockUnits = 0;
    let totalCapitalCogs = 0;
    let totalCapitalLoaded = 0;
    let trappedCapitalLoaded = 0;
    let trappedCapitalCogs = 0;
    let trappedUnits = 0;
    let flaggedSkuCount = 0;
    let starSkuCount = 0;
    let totalExpectedProfit = 0;
    let totalExpectedRevenue = 0;

    for (const item of rankedInventoryCatalog) {
      totalStockUnits += item.stockOnHand;
      totalCapitalCogs += item.capitalTiedCogs;
      totalCapitalLoaded += item.capitalTiedLoaded;
      totalExpectedProfit += item.expectedStockProfit;
      totalExpectedRevenue += item.expectedStockRevenue;

      if (item.isFlaggedLowProfit) {
        trappedCapitalLoaded += item.capitalTiedLoaded;
        trappedCapitalCogs += item.capitalTiedCogs;
        trappedUnits += item.stockOnHand;
        flaggedSkuCount += 1;
      } else if (item.statusKey === "STAR_RETURN") {
        starSkuCount += 1;
      }
    }

    const trappedSharePct =
      totalCapitalLoaded > 0
        ? Number(((trappedCapitalLoaded / totalCapitalLoaded) * 100).toFixed(1))
        : 0;
    const overallCapitalReturnPct =
      totalCapitalLoaded > 0
        ? Number(((totalExpectedProfit / totalCapitalLoaded) * 100).toFixed(1))
        : 0;

    return {
      totalStockUnits,
      totalCapitalCogs: Number(totalCapitalCogs.toFixed(2)),
      totalCapitalLoaded: Number(totalCapitalLoaded.toFixed(2)),
      trappedCapitalLoaded: Number(trappedCapitalLoaded.toFixed(2)),
      trappedCapitalCogs: Number(trappedCapitalCogs.toFixed(2)),
      trappedUnits,
      flaggedSkuCount,
      starSkuCount,
      totalExpectedProfit: Number(totalExpectedProfit.toFixed(2)),
      totalExpectedRevenue: Number(totalExpectedRevenue.toFixed(2)),
      trappedSharePct,
      overallCapitalReturnPct,
    };
  }, [rankedInventoryCatalog]);

  // Filtered & sorted rows
  const filteredCatalog = useMemo(() => {
    let list = [...rankedInventoryCatalog];

    if (searchValue.trim()) {
      const q = searchValue.trim().toLowerCase();
      list = list.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.sku.toLowerCase().includes(q) ||
          i.variantTitle.toLowerCase().includes(q)
      );
    }

    if (statusFilter !== "ALL") {
      list = list.filter((i) => i.statusKey === statusFilter);
    }

    list.sort((a, b) => {
      if (sortBy === "capital_desc") return b.capitalTiedLoaded - a.capitalTiedLoaded;
      if (sortBy === "rank_worst") return b.profitRank - a.profitRank;
      if (sortBy === "rank_best") return a.profitRank - b.profitRank;
      if (sortBy === "profit_desc") return b.expectedStockProfit - a.expectedStockProfit;
      if (sortBy === "stock_desc") return b.stockOnHand - a.stockOnHand;
      return 0;
    });

    return list;
  }, [rankedInventoryCatalog, searchValue, statusFilter, sortBy]);

  const {
    page,
    setPage,
    totalPages,
    paginatedItems,
    totalItems,
  } = usePagination(filteredCatalog);

  const handleExportCSV = () => {
    const headers = [
      "Rank",
      "Ranking Tier",
      "Product",
      "SKU",
      "Status",
      "Stock On Hand",
      "Selling Price",
      "Unit Loaded Cost",
      "Unit Net Profit",
      "Net Margin %",
      "Working Capital (COGS)",
      "Working Capital (Loaded)",
      "Expected Profit From Stock",
      "Capital Return %",
    ];
    const rows = filteredCatalog.map((i) => [
      `#${i.profitRank}`,
      `"${i.rankingTierLabel}"`,
      `"${i.title.replace(/"/g, '""')}"`,
      i.sku,
      `"${i.statusLabel}"`,
      i.stockOnHand,
      i.salePrice.toFixed(2),
      i.unitLoadedCost.toFixed(2),
      i.unitNetProfit.toFixed(2),
      `${i.netMarginPercent}%`,
      i.capitalTiedCogs.toFixed(2),
      i.capitalTiedLoaded.toFixed(2),
      i.expectedStockProfit.toFixed(2),
      `${i.capitalReturnPercent}%`,
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "inventory-profit-intelligence.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Page
      title="Inventory Profit Intelligence"
      subtitle="Connects live Shopify stock & Product Profitability Ranking back to working capital — flagging where cash is tied up in low-profit products."
      primaryAction={{
        content: "Export Inventory CSV",
        icon: ExportIcon,
        onAction: handleExportCSV,
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Product Profitability Ranking",
          onAction: () => navigate("/app/product-profitability-ranking"),
        },
        {
          content: "Smart Pricing Advisor",
          onAction: () => navigate("/app/smart-pricing-advisor"),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Inventory Profit Intelligence..."
            description="Connecting live Shopify stock levels, loaded unit costs, and profitability rankings to working capital."
          />
        ) : (
          <PlanLockOverlay
            isLocked={planLimits.lockInventoryIntelPage}
            title="Inventory Profit Intelligence Locked"
            description="Inventory Profit Intelligence requires Essential or Professional plan. Upgrade to unlock."
          >
            <BlockStack gap="500">
              {/* Explanation Banner */}
              <Banner tone="info">
                <Text variant="bodySm" as="p">
                  <strong>Working Capital vs. Profitability:</strong> Shows how much cash is locked inside your current Shopify stock (<strong>Stock × Unit Cost</strong>) and flags products that rank poorly on{" "}
                  <strong>Product Profitability Ranking</strong> so you can free trapped cash instead of restocking low-return SKUs.
                </Text>
              </Banner>

              {/* Top 4 Working Capital KPI Cards */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      WORKING CAPITAL TIED UP
                    </Text>
                    <Text variant="heading2xl" as="p">
                      {formatCurrency(summary.totalCapitalLoaded)}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      {summary.totalStockUnits.toLocaleString()} units • COGS {formatCurrency(summary.totalCapitalCogs)}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      LOW-PROFIT CAPITAL
                    </Text>
                    <Text
                      variant="heading2xl"
                      as="p"
                      tone={summary.trappedCapitalLoaded > 0 ? "critical" : "success"}
                    >
                      {formatCurrency(summary.trappedCapitalLoaded)}
                    </Text>
                    <Text
                      variant="bodyXs"
                      as="p"
                      tone={summary.flaggedSkuCount > 0 ? "critical" : "subdued"}
                      truncate
                    >
                      {summary.trappedSharePct}% capital • {summary.flaggedSkuCount} flagged SKUs
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      EXPECTED STOCK PROFIT
                    </Text>
                    <Text
                      variant="heading2xl"
                      as="p"
                      tone={summary.totalExpectedProfit >= 0 ? "success" : "critical"}
                    >
                      {formatCurrency(summary.totalExpectedProfit)}
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued" truncate>
                      From {formatCurrency(summary.totalExpectedRevenue)} retail value
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text variant="headingXs" as="h6" tone="subdued" truncate>
                      CAPITAL RETURN ON STOCK
                    </Text>
                    <Text
                      variant="heading2xl"
                      as="p"
                      tone={
                        summary.overallCapitalReturnPct >= 20
                          ? "success"
                          : summary.overallCapitalReturnPct > 0
                            ? "caution"
                            : "critical"
                      }
                    >
                      {summary.overallCapitalReturnPct}%
                    </Text>
                    <Text variant="bodyXs" as="p" tone="subdued">
                      {summary.starSkuCount} Star SKU(s) vs {summary.flaggedSkuCount} Low-Profit Flag(s)
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* Flagged Low-Profit Capital Trap Alert */}
              {summary.flaggedSkuCount > 0 && (
                <Banner
                  tone="warning"
                  title={`Working Capital Alert: ${formatCurrency(summary.trappedCapitalLoaded)} is tied up in ${summary.flaggedSkuCount} low-profit / poorly ranked product(s)`}
                  action={{
                    content: "Show Flagged SKUs Only",
                    onAction: () => setStatusFilter("TRAPPED_LOW_PROFIT"),
                  }}
                  secondaryAction={{
                    content: "Open Smart Pricing Advisor",
                    onAction: () => navigate("/app/smart-pricing-advisor"),
                  }}
                >
                  <p>
                    {summary.trappedUnits.toLocaleString()} units in stock sit in low-margin or poorly ranked SKUs. Consider pausing reorders, raising prices, or running a clearance sale to convert this stock back into cash for higher-profit products.
                  </p>
                </Banner>
              )}

              {/* Capital Allocation Health Bar */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <Text variant="headingSm" as="h3">
                      Working Capital Health Split
                    </Text>
                    <Text variant="bodyXs" tone="subdued">
                      Healthy / Star Capital: {(100 - summary.trappedSharePct).toFixed(1)}% &bull; Flagged Low-Profit Capital: {summary.trappedSharePct}%
                    </Text>
                  </InlineStack>
                  <ProgressBar
                    progress={Math.max(0, Math.min(100, Math.round(100 - summary.trappedSharePct)))}
                    tone={summary.trappedSharePct > 35 ? "critical" : summary.trappedSharePct > 15 ? "highlight" : "success"}
                    size="small"
                  />
                </BlockStack>
              </Card>

              {/* Search, Filter & Sort Toolbar */}
              <Card>
                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                  <TextField
                    label="Search Product or SKU"
                    value={searchValue}
                    onChange={setSearchValue}
                    placeholder="e.g. Snowboard, sku-hosted-1"
                    prefix={<Icon source={SearchIcon} />}
                    autoComplete="off"
                    clearButton
                    onClearButtonClick={() => setSearchValue("")}
                  />
                  <Select
                    label="Capital & Rank Status"
                    options={[
                      { label: "All Products", value: "ALL" },
                      { label: "Flagged: Low-Profit / Trapped Capital", value: "TRAPPED_LOW_PROFIT" },
                      { label: "Star Capital Return", value: "STAR_RETURN" },
                      { label: "Healthy Return", value: "HEALTHY" },
                      { label: "Out of Stock (0 units)", value: "OUT_OF_STOCK" },
                    ]}
                    value={statusFilter}
                    onChange={setStatusFilter}
                  />
                  <Select
                    label="Sort By"
                    options={[
                      { label: "Most Working Capital Tied Up", value: "capital_desc" },
                      { label: "Worst Profitability Rank First", value: "rank_worst" },
                      { label: "Best Profitability Rank First", value: "rank_best" },
                      { label: "Highest Expected Stock Profit", value: "profit_desc" },
                      { label: "Highest Stock Units", value: "stock_desc" },
                    ]}
                    value={sortBy}
                    onChange={setSortBy}
                  />
                </InlineGrid>
              </Card>

              {/* Productwise Inventory & Working Capital Table */}
              <Card padding="0">
                {mdUp ? (
                  <IndexTable
                    resourceName={{ singular: "inventory product", plural: "inventory products" }}
                    itemCount={paginatedItems.length}
                    selectable={false}
                    headings={[
                      { title: "Product & Profitability Rank" },
                      { title: "Live Stock" },
                      { title: "Price & Loaded Cost" },
                      { title: "Unit Profit & Margin" },
                      { title: "Working Capital Tied Up" },
                      { title: "Expected Stock Profit" },
                      { title: "Strategic Action" },
                    ]}
                  >
                    {paginatedItems.map((item, idx) => (
                      <IndexTable.Row id={`ipi-${item.key}`} key={`ipi-${item.key}`} position={idx}>
                        <IndexTable.Cell>
                          <InlineStack gap="300" blockAlign="center" wrap={false}>
                            {item.imageUrl ? (
                              <Thumbnail source={item.imageUrl} alt={item.title} size="small" />
                            ) : (
                              <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                <Icon source={ProductIcon} tone="subdued" />
                              </Box>
                            )}
                            <BlockStack gap="050">
                              <InlineStack gap="100" blockAlign="center" wrap>
                                <Badge tone="info" size="small">{`Rank #${item.profitRank}/${item.totalRankedCount}`}</Badge>
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  {item.title}
                                </Text>
                                {item.variantTitle && item.variantTitle !== "Default Title" && (
                                  <Badge tone="attention" size="small">
                                    {item.variantTitle}
                                  </Badge>
                                )}
                              </InlineStack>
                              <InlineStack gap="100" blockAlign="center" wrap>
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  SKU: {item.sku}
                                </Text>
                                <Badge tone={item.statusTone} size="small">
                                  {item.statusLabel}
                                </Badge>
                              </InlineStack>
                            </BlockStack>
                          </InlineStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              {item.stockOnHand.toLocaleString()} units
                            </Text>
                            <Text as="span" variant="bodyXs" tone="subdued">
                              {item.daysOfSupply !== null
                                ? `${item.daysOfSupply}d supply (${item.realUnits30d} sold/30d)`
                                : `${item.realUnits30d} sold/30d`}
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodyMd" fontWeight="semibold">
                              {formatCurrency(item.salePrice)}
                            </Text>
                            <Text as="span" variant="bodyXs" tone="critical">
                              Cost -{formatCurrency(item.unitLoadedCost)}/unit
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Badge tone={item.netMarginPercent >= tierThresholds.healthy ? "success" : item.netMarginPercent > tierThresholds.bleeder ? "warning" : "critical"}>
                              {`${item.netMarginPercent}%`}
                            </Badge>
                            <Text
                              as="span"
                              variant="bodyXs"
                              fontWeight="semibold"
                              tone={item.unitNetProfit >= 0 ? "success" : "critical"}
                            >
                              {formatCurrency(item.unitNetProfit)} / unit
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              {formatCurrency(item.capitalTiedLoaded)}
                            </Text>
                            <Text as="span" variant="bodyXs" tone="subdued">
                              COGS only: {formatCurrency(item.capitalTiedCogs)}
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text
                              as="span"
                              variant="bodyMd"
                              fontWeight="bold"
                              tone={item.expectedStockProfit >= 0 ? "success" : "critical"}
                            >
                              {formatCurrency(item.expectedStockProfit)}
                            </Text>
                            <Text as="span" variant="bodyXs" tone="subdued">
                              {item.capitalReturnPercent}% capital return
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <InlineStack gap="150" blockAlign="center">
                            <Button size="slim" onClick={() => setActiveModalItem(item)}>
                              Inspect &amp; Free Cash
                            </Button>
                          </InlineStack>
                        </IndexTable.Cell>
                      </IndexTable.Row>
                    ))}
                  </IndexTable>
                ) : (
                  <Box padding="400">
                    <BlockStack gap="300">
                      {paginatedItems.map((item) => (
                        <Box
                          key={`ipi-mob-${item.key}`}
                          padding="300"
                          borderWidth="025"
                          borderColor="border"
                          borderRadius="200"
                          background="bg-surface-secondary"
                        >
                          <BlockStack gap="200">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="100">
                              <Text variant="bodyMd" fontWeight="bold">
                                #{item.profitRank} {item.title}
                              </Text>
                              <Badge tone={item.statusTone}>{item.statusLabel}</Badge>
                            </InlineStack>
                            <InlineGrid columns={2} gap="200">
                              <Text variant="bodyXs">Stock: {item.stockOnHand} units</Text>
                              <Text variant="bodyXs">Margin: {item.netMarginPercent}%</Text>
                              <Text variant="bodyXs">Capital: {formatCurrency(item.capitalTiedLoaded)}</Text>
                              <Text variant="bodyXs" tone={item.expectedStockProfit >= 0 ? "success" : "critical"}>
                                Stock Profit: {formatCurrency(item.expectedStockProfit)}
                              </Text>
                            </InlineGrid>
                            <Text variant="bodyXs" tone="subdued">{item.actionRecommendation}</Text>
                            <Button size="slim" onClick={() => setActiveModalItem(item)}>
                              Inspect &amp; Free Cash
                            </Button>
                          </BlockStack>
                        </Box>
                      ))}
                    </BlockStack>
                  </Box>
                )}
                <ListPagination
                  page={page}
                  totalPages={totalPages}
                  totalItems={totalItems}
                  onPageChange={setPage}
                />
              </Card>
            </BlockStack>
          </PlanLockOverlay>
        )}

        {/* Capital & Clearance Breakdown Modal */}
        {activeModalItem && (
          <Modal
            open={Boolean(activeModalItem)}
            onClose={() => setActiveModalItem(null)}
            title={`${activeModalItem.title} — Working Capital & Profit Breakdown`}
            primaryAction={{
              content: "Close",
              onAction: () => setActiveModalItem(null),
            }}
            secondaryActions={[
              {
                content: "Reprice in Smart Pricing Advisor",
                onAction: () => navigate("/app/smart-pricing-advisor"),
              },
            ]}
          >
            <Modal.Section>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <InlineStack gap="200" blockAlign="center">
                    <Icon source={CashDollarIcon} tone="success" />
                    <Text variant="headingSm" as="h3">
                      Profitability Rank #{activeModalItem.profitRank} of {activeModalItem.totalRankedCount} ({activeModalItem.rankingTierLabel})
                    </Text>
                  </InlineStack>
                  <Badge tone={activeModalItem.statusTone}>{activeModalItem.statusLabel}</Badge>
                </InlineStack>

                <Banner tone={activeModalItem.isFlaggedLowProfit ? "warning" : "info"}>
                  <p>{activeModalItem.actionRecommendation}</p>
                </Banner>

                <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <BlockStack gap="150">
                      <Text variant="headingXs" as="h4">Per-Unit Loaded Economics</Text>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Selling Price</Text>
                        <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalItem.salePrice)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">COGS</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.cogs)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Pkg, Labor &amp; Carrier</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.pkgLabor)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Shipping Cost</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.shippingCost)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Gateway Fee</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.gatewayFee)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Ad Spend (CAC)</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.adSpendPerUnit)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Return Loss</Text>
                        <Text variant="bodyXs">-{formatCurrency(activeModalItem.returnLoss)}</Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold">Unit Net Profit</Text>
                        <Text
                          variant="bodySm"
                          fontWeight="bold"
                          tone={activeModalItem.unitNetProfit >= 0 ? "success" : "critical"}
                        >
                          {formatCurrency(activeModalItem.unitNetProfit)} ({activeModalItem.netMarginPercent}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <BlockStack gap="150">
                      <Text variant="headingXs" as="h4">
                        Working Capital ({activeModalItem.stockOnHand.toLocaleString()} Units in Stock)
                      </Text>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Capital Tied Up (COGS)</Text>
                        <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalItem.capitalTiedCogs)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Capital Tied Up (Loaded Cost)</Text>
                        <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalItem.capitalTiedLoaded)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Stock Retail Value</Text>
                        <Text variant="bodyXs" fontWeight="semibold">{formatCurrency(activeModalItem.expectedStockRevenue)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Expected Net Profit</Text>
                        <Text
                          variant="bodyXs"
                          fontWeight="bold"
                          tone={activeModalItem.expectedStockProfit >= 0 ? "success" : "critical"}
                        >
                          {formatCurrency(activeModalItem.expectedStockProfit)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs">Capital Return</Text>
                        <Text variant="bodyXs" fontWeight="semibold">{activeModalItem.capitalReturnPercent}%</Text>
                      </InlineStack>
                      <Divider />
                      <Text variant="headingXs" as="h5">Clearance Cash-Release Simulator</Text>
                      <TextField
                        label="Clearance Discount (%)"
                        type="text"
                        inputMode="decimal"
                        value={clearanceDiscountPct}
                        onChange={(val) => {
                          if (val === "") {
                            setClearanceDiscountPct("");
                            return;
                          }
                          const normalized = val.replace(/^0+(?=\d)/, "");
                          if (!/^\d*(\.\d*)?$/.test(normalized)) return;
                          const num = Number(normalized);
                          if (Number.isNaN(num) || num < 0 || num > 80) return;
                          setClearanceDiscountPct(normalized);
                        }}
                        autoComplete="off"
                      />
                      {(() => {
                        const pct = Math.min(80, Math.max(0, Number(clearanceDiscountPct || 0)));
                        const clearPrice = activeModalItem.salePrice * (1 - pct / 100);
                        const cashReleased = clearPrice * activeModalItem.stockOnHand;
                        const clearUnitProfit = clearPrice - activeModalItem.unitLoadedCost;
                        const clearNetProfit = clearUnitProfit * activeModalItem.stockOnHand;
                        return (
                          <BlockStack gap="050">
                            <InlineStack align="space-between">
                              <Text variant="bodyXs">Cash Recovered ({pct}% OFF)</Text>
                              <Text variant="bodyXs" fontWeight="bold">{formatCurrency(cashReleased)}</Text>
                            </InlineStack>
                            <InlineStack align="space-between">
                              <Text variant="bodyXs">Net Profit / Loss on Clearance</Text>
                              <Text
                                variant="bodyXs"
                                fontWeight="bold"
                                tone={clearNetProfit >= 0 ? "success" : "critical"}
                              >
                                {formatCurrency(clearNetProfit)}
                              </Text>
                            </InlineStack>
                          </BlockStack>
                        );
                      })()}
                    </BlockStack>
                  </Box>
                </InlineGrid>
              </BlockStack>
            </Modal.Section>
          </Modal>
        )}
      </Box>
    </Page>
  );
}
