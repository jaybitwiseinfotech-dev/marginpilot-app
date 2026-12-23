/* eslint-disable react/prop-types */
import { useState, useMemo, useEffect, useCallback } from "react";
import { useLoaderData, useNavigate, useFetcher } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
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
  Tabs,
  Modal,
  EmptyState,
  Icon,
  useBreakpoints,
} from "@shopify/polaris";
import {
  ProductIcon,
  SearchIcon,
  CheckIcon,
  ArrowRightIcon,
  LightbulbIcon,
  AlertTriangleIcon,
  ShieldCheckMarkIcon,
  ExportIcon,
  InfoIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { fetchAllShopifyProducts } from "../utils/shopifyCatalog.server";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { buildReal5PillarRecommendations } from "../utils/realBusinessRecommendations.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";

const PILLAR_COLORS = {
  Profit: "success",
  Cost: "warning",
  Pricing: "info",
  Competitor: "attention",
  Forecasting: "magic",
};

const ACTION_TYPE_OPTIONS = [
  { label: "All Action Types", value: "ALL" },
  { label: "Raise Price", value: "Raise Price" },
  { label: "Discontinue Product", value: "Discontinue Product" },
  { label: "Renegotiate Supplier", value: "Renegotiate Supplier" },
  { label: "Exclude from Discounts", value: "Exclude from Discounts" },
  { label: "Liquidate Dead Stock", value: "Liquidate Dead Stock" },
  { label: "Scale & Reorder", value: "Scale & Reorder" },
  { label: "Cut Ad CAC", value: "Cut Ad CAC" },
  { label: "Beat Competitor Value", value: "Beat Competitor Value" },
  { label: "Capture Rival Stockout", value: "Capture Rival Stockout" },
  { label: "Audit Hidden Costs", value: "Audit Hidden Costs" },
];

const URGENCY_OPTIONS = [
  { label: "All Urgency Levels", value: "ALL" },
  { label: "Critical Action", value: "CRITICAL_ACTION" },
  { label: "High Leverage", value: "HIGH_LEVERAGE" },
  { label: "Growth Opportunity", value: "GROWTH_OPPORTUNITY" },
];

const SORT_OPTIONS = [
  { label: "Urgency + Monthly Profit Lift", value: "priority" },
  { label: "Highest Monthly Profit Lift", value: "profit_desc" },
  { label: "Highest Margin Lift (pts)", value: "margin_desc" },
  { label: "Trapped Capital Liberated", value: "capital_desc" },
];

function formatCurrency(value, decimals = 2) {
  const num = Number(value || 0);
  const abs = Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return num < 0 ? `-$${abs}` : `$${abs}`;
}

function buildCsvContent(items = [], stateMap = {}) {
  const headers = [
    "Status",
    "Urgency",
    "Action Type",
    "Pillar",
    "SKU",
    "Product Title",
    "Recommendation Title",
    "Monthly Profit Lift ($)",
    "Margin Lift (pts)",
    "Trapped Capital Liberated ($)",
    "Profit Signal",
    "Cost Signal",
    "Pricing Signal",
    "Competitor Signal",
    "Forecasting Signal",
    "Action Steps",
    "Target Module",
  ];

  const escapeCell = (val) => {
    const str = String(val ?? "").replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = items.map((rec) => {
    const status = stateMap[rec.id] || "active";
    const s = rec.signals5Pillar || {};
    return [
      status,
      rec.urgencyLabel || rec.urgency,
      rec.actionType,
      rec.pillarLabel,
      rec.sku,
      rec.productTitle,
      rec.title,
      Number(rec.projectedMonthlyProfitLift || 0).toFixed(2),
      Number(rec.projectedMarginLiftPoints || 0).toFixed(1),
      Number(rec.trappedCapitalLiberated || 0).toFixed(2),
      s.profit || "",
      s.cost || "",
      s.pricing || "",
      s.competitor || "",
      s.forecasting || "",
      (rec.actionSteps || []).join(" | "),
      rec.targetModuleLabel || rec.targetModule || "",
    ]
      .map(escapeCell)
      .join(",");
  });

  return [headers.map(escapeCell).join(","), ...rows].join("\n");
}

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  let shopifyProducts = [];
  let mongoProfiles = [];
  let hiddenCostSummary = null;
  let orderSummary30d = null;
  let saleCampaigns = [];
  let persistedStates = {};
  let backendError = null;

  // 1. Fetch live Shopify products (paginated across all store products)
  try {
    shopifyProducts = await fetchAllShopifyProducts(admin, {
      includeVendor: true,
      variantsFirst: 25,
    });
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for recommendations:", err.message);
  }

  // 2. Fetch Profit, Cost, Hidden Costs, Real Orders, Sale Campaigns & Persisted States in parallel
  try {
    const [prodRes, hcRes, ordRes, campRes, stateRes] = await Promise.all([
      backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`),
      backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`),
      backendFetch(`${BACKEND_URL}/api/orders/profit-summary?shop=${encodeURIComponent(shop)}&period=30d`),
      backendFetch(`${BACKEND_URL}/api/sales-campaigns?shop=${encodeURIComponent(shop)}`),
      backendFetch(`${BACKEND_URL}/api/business-recommendations/states?shop=${encodeURIComponent(shop)}`),
    ]);

    if (prodRes.ok) {
      const prodJson = await prodRes.json();
      if (prodJson?.success && Array.isArray(prodJson.data)) {
        mongoProfiles = prodJson.data;
      }
    }
    if (hcRes.ok) {
      const hcJson = await hcRes.json();
      hiddenCostSummary = hcJson?.data || null;
    }
    if (ordRes.ok) {
      orderSummary30d = await ordRes.json();
    }
    if (campRes.ok) {
      const campJson = await campRes.json();
      if (campJson?.ok && Array.isArray(campJson.data)) {
        saleCampaigns = campJson.data;
      }
    }
    if (stateRes.ok) {
      const stateJson = await stateRes.json();
      if (stateJson?.success && stateJson?.data) {
        persistedStates = stateJson.data;
      }
    }
  } catch (err) {
    backendError = err?.message || "Could not reach MarginPilot backend service";
    console.warn("[BusinessImproveRecommend] Backend fetch warning:", backendError);
  }

  // 3. Synthesize 5-pillar recommendations grounded in real store data
  const recommendationsData = buildReal5PillarRecommendations({
    shopifyProducts,
    mongoProfiles,
    hiddenCostSummary,
    orderSummary30d,
    saleCampaigns,
  });

  const variantByKey = new Map();
  for (const prof of mongoProfiles) {
    const cleanVar = prof.variantTitle && prof.variantTitle !== "Default Title" ? prof.variantTitle : "";
    if (cleanVar) {
      if (prof.variantId) variantByKey.set(String(prof.variantId), cleanVar);
      if (prof.productId) variantByKey.set(String(prof.productId), cleanVar);
      if (prof.sku) variantByKey.set(String(prof.sku), cleanVar);
    }
  }
  for (const sp of shopifyProducts) {
    for (const v of sp.variants?.nodes || []) {
      const cleanVar = v.title && v.title !== "Default Title" ? v.title : "";
      if (cleanVar) {
        if (v.id) variantByKey.set(String(v.id), cleanVar);
        if (v.sku && !variantByKey.has(String(v.sku))) variantByKey.set(String(v.sku), cleanVar);
      }
    }
  }
  const enrichedItems = (recommendationsData.items || []).map((rec) => {
    const rawVar =
      rec.variantTitle ||
      (rec.variantId && variantByKey.get(String(rec.variantId))) ||
      (rec.productId && variantByKey.get(String(rec.productId))) ||
      (rec.sku && variantByKey.get(String(rec.sku))) ||
      "";
    return {
      ...rec,
      variantTitle: rawVar && rawVar !== "Default Title" ? rawVar : "",
    };
  });

  return {
    shop,
    summary: recommendationsData.summary,
    items: enrichedItems,
    persistedStates,
    backendError,
    activePlanKey,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "business-improve-recommend",
      moduleLabel: "AI Business Recommendations",
      title: "Synced 5-pillar business recommendations",
      description:
        "Synthesized profit, cost, pricing, competitor, and forecasting signals into prioritized actions.",
      route: "/app/business-improve-recommend",
    });
  }

  if (intent === "update_state") {
    const recommendationId = String(formData.get("recommendationId") || "");
    const rawStatus = formData.get("status");
    const status = rawStatus === "done" || rawStatus === "dismissed" ? rawStatus : null;

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/business-recommendations/states`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop, recommendationId, status }),
      });
      const data = await res.json();
      return {
        ok: res.ok && data?.success,
        intent: "update_state",
        recommendationId,
        status,
        error: data?.error || null,
      };
    } catch (err) {
      return {
        ok: false,
        intent: "update_state",
        recommendationId,
        status,
        error: err?.message || "Failed to update recommendation state",
      };
    }
  }

  return { ok: true };
};

function PillarSignalsRow({ signals5Pillar, crossSignals }) {
  const pillars = useMemo(() => {
    if (Array.isArray(crossSignals) && crossSignals.length > 0) {
      return crossSignals;
    }
    if (!signals5Pillar) return [];
    return [
      { module: "Profit", signal: signals5Pillar.profit },
      { module: "Cost", signal: signals5Pillar.cost },
      { module: "Pricing", signal: signals5Pillar.pricing },
      { module: "Competitor", signal: signals5Pillar.competitor },
      { module: "Forecasting", signal: signals5Pillar.forecasting },
    ].filter((p) => Boolean(p.signal));
  }, [signals5Pillar, crossSignals]);

  if (!pillars.length) return null;

  return (
    <Box
      background="bg-surface-secondary"
      padding="300"
      borderRadius="200"
      borderWidth="025"
      borderColor="border"
    >
      <BlockStack gap="200">
        <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
          5-PILLAR INTELLIGENCE GROUNDING
        </Text>
        <InlineGrid columns={{ xs: 1, sm: 2, md: 5 }} gap="200">
          {pillars.map((p) => (
            <Box
              key={p.module}
              background="bg-surface"
              padding="200"
              borderRadius="150"
              borderWidth="025"
              borderColor="border"
            >
              <BlockStack gap="100">
                <Badge tone={PILLAR_COLORS[p.module] || "info"} size="small">
                  {p.module}
                </Badge>
                <Text as="p" variant="bodyXs" fontWeight="medium">
                  {p.signal}
                </Text>
              </BlockStack>
            </Box>
          ))}
        </InlineGrid>
      </BlockStack>
    </Box>
  );
}

function WaterfallComparison({ before, after }) {
  if (!before || !after) return null;
  const profitDelta = Number(((after.profit || 0) - (before.profit || 0)).toFixed(2));
  const marginDelta = Number(((after.margin || 0) - (before.margin || 0)).toFixed(1));

  return (
    <Box
      background="bg-surface-secondary"
      padding="300"
      borderRadius="200"
      borderWidth="025"
      borderColor="border"
    >
      <BlockStack gap="300">
        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
          <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
            UNIT ECONOMICS: BEFORE VS. AFTER ACTION
          </Text>
          <InlineStack gap="200" blockAlign="center" wrap>
            <Badge tone={profitDelta >= 0 ? "success" : "info"}>
              {`Unit change: ${profitDelta >= 0 ? "+" : ""}${formatCurrency(profitDelta)}/unit`}
            </Badge>
            <Badge tone={marginDelta >= 0 ? "success" : "info"}>
              {`${marginDelta >= 0 ? "+" : ""}${marginDelta} pts margin`}
            </Badge>
          </InlineStack>
        </InlineStack>
        <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
          <Box background="bg-surface" padding="300" borderRadius="200" borderWidth="025" borderColor="border">
            <BlockStack gap="200">
              <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="semibold">
                  CURRENT STATE
                </Text>
                <Badge tone={before.margin < 5 ? "critical" : "attention"}>
                  {`${before.margin}% margin`}
                </Badge>
              </InlineStack>
              <InlineStack align="space-between" blockAlign="baseline" gap="200" wrap>
                <Text as="span" variant="bodySm" tone="subdued">
                  Price: <strong>{formatCurrency(before.price)}</strong>
                </Text>
                <Text as="span" variant="bodyMd" fontWeight="bold" tone={before.profit > 0 ? "base" : "critical"}>
                  Net {formatCurrency(before.profit)}/unit
                </Text>
              </InlineStack>
              <Divider />
              <InlineStack gap="200" wrap>
                <Text as="span" variant="bodyXs" tone="subdued">
                  COGS {formatCurrency(before.cogs)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ship {formatCurrency(before.shipping)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Fee {formatCurrency(before.gateway)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ad {formatCurrency(before.adSpend)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ret {formatCurrency(before.returnLoss)}
                </Text>
              </InlineStack>
            </BlockStack>
          </Box>
          <Box background="bg-surface" padding="300" borderRadius="200" borderWidth="025" borderColor="border-success">
            <BlockStack gap="200">
              <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                <Text as="span" variant="bodyXs" tone="success" fontWeight="semibold">
                  PROJECTED AFTER ACTION
                </Text>
                <Badge tone="success">{`${after.margin}% margin`}</Badge>
              </InlineStack>
              <InlineStack align="space-between" blockAlign="baseline" gap="200" wrap>
                <Text as="span" variant="bodySm" tone="subdued">
                  Price: <strong>{formatCurrency(after.price)}</strong>
                </Text>
                <Text as="span" variant="bodyMd" fontWeight="bold" tone={after.profit > 0 ? "success" : "critical"}>
                  Net {formatCurrency(after.profit)}/unit
                </Text>
              </InlineStack>
              <Divider />
              <InlineStack gap="200" wrap>
                <Text as="span" variant="bodyXs" tone="subdued">
                  COGS {formatCurrency(after.cogs)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ship {formatCurrency(after.shipping)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Fee {formatCurrency(after.gateway)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ad {formatCurrency(after.adSpend)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  • Ret {formatCurrency(after.returnLoss)}
                </Text>
              </InlineStack>
            </BlockStack>
          </Box>
        </InlineGrid>
      </BlockStack>
    </Box>
  );
}

export default function BusinessImproveRecommendPage() {
  const { items = [], persistedStates = {}, backendError, activePlanKey = "free" } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });
  const shopify = useAppBridge();
  const stateFetcher = useFetcher();

  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "AI Business Recommendations synced & refreshed",
    refreshToast: "AI Business Recommendations refreshed",
  });

  const [pageReady, setPageReady] = useState(false);
  const [stateMap, setStateMap] = useState(persistedStates);
  const [selectedTab, setSelectedTab] = useState(0); // 0: Active, 1: Completed, 2: Dismissed, 3: All
  const [searchQuery, setSearchQuery] = useState("");
  const [urgencyFilter, setUrgencyFilter] = useState("ALL");
  const [actionTypeFilter, setActionTypeFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("priority");
  const [inspectRec, setInspectRec] = useState(null);

  useEffect(() => {
    setStateMap(persistedStates || {});
  }, [persistedStates]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setPageReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const handleUpdateState = useCallback(
    (recommendationId, nextStatus) => {
      // Optimistic local update
      setStateMap((prev) => {
        const copy = { ...prev };
        if (nextStatus === "done" || nextStatus === "dismissed") {
          copy[recommendationId] = nextStatus;
        } else {
          delete copy[recommendationId];
        }
        return copy;
      });

      stateFetcher.submit(
        {
          intent: "update_state",
          recommendationId,
          status: nextStatus || "",
        },
        { method: "post" }
      );

      if (shopify?.toast?.show) {
        const msg =
          nextStatus === "done"
            ? "Recommendation marked as completed"
            : nextStatus === "dismissed"
              ? "Recommendation dismissed"
              : "Recommendation reopened";
        shopify.toast.show(msg);
      }
    },
    [stateFetcher, shopify]
  );

  const handleCopyScript = useCallback(
    async (scriptText) => {
      try {
        await navigator.clipboard.writeText(scriptText);
        if (shopify?.toast?.show) {
          shopify.toast.show("Supplier negotiation script copied to clipboard");
        }
      } catch {
        if (shopify?.toast?.show) {
          shopify.toast.show("Copy failed select and copy the script manually", { isError: true });
        }
      }
    },
    [shopify]
  );

  const handleExportCsv = useCallback(() => {
    const csv = buildCsvContent(items, stateMap);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `marginpilot-business-recommendations-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (shopify?.toast?.show) {
      shopify.toast.show("Action plan exported as CSV");
    }
  }, [items, stateMap, shopify]);

  // Compute live KPIs reflecting Active vs Completed vs Dismissed
  const metrics = useMemo(() => {
    let activeCount = 0;
    let doneCount = 0;
    let dismissedCount = 0;
    let activeMonthlyProfit = 0;
    let capturedMonthlyProfit = 0;
    let activeCritical = 0;
    let activeHighLeverage = 0;
    let activeGrowth = 0;
    let activeTrappedCapital = 0;
    let activeMarginLiftSum = 0;

    items.forEach((rec) => {
      const st = stateMap[rec.id];
      const lift = Number(rec.projectedMonthlyProfitLift || 0);
      if (st === "done") {
        doneCount++;
        capturedMonthlyProfit += lift;
      } else if (st === "dismissed") {
        dismissedCount++;
      } else {
        activeCount++;
        activeMonthlyProfit += lift;
        activeTrappedCapital += Number(rec.trappedCapitalLiberated || 0);
        activeMarginLiftSum += Number(rec.projectedMarginLiftPoints || 0);
        if (rec.urgency === "CRITICAL_ACTION") activeCritical++;
        else if (rec.urgency === "HIGH_LEVERAGE") activeHighLeverage++;
        else activeGrowth++;
      }
    });

    const totalActionable = activeCount + doneCount;
    const completionPct = totalActionable > 0 ? Math.round((doneCount / totalActionable) * 100) : 0;

    return {
      total: items.length,
      activeCount,
      doneCount,
      dismissedCount,
      activeMonthlyProfit,
      activeAnnualProfit: activeMonthlyProfit * 12,
      capturedMonthlyProfit,
      activeCritical,
      activeHighLeverage,
      activeGrowth,
      activeTrappedCapital,
      avgMarginLift: activeCount > 0 ? (activeMarginLiftSum / activeCount).toFixed(1) : "0.0",
      completionPct,
    };
  }, [items, stateMap]);

  const tabs = useMemo(
    () => [
      { id: "active", content: `Active (${metrics.activeCount})` },
      { id: "done", content: `Completed (${metrics.doneCount})` },
      { id: "dismissed", content: `Dismissed (${metrics.dismissedCount})` },
      { id: "all", content: `All (${metrics.total})` },
    ],
    [metrics]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const urgencyRank = { CRITICAL_ACTION: 3, HIGH_LEVERAGE: 2, GROWTH_OPPORTUNITY: 1 };

    const list = items.filter((rec) => {
      const st = stateMap[rec.id];
      if (selectedTab === 0 && (st === "done" || st === "dismissed")) return false;
      if (selectedTab === 1 && st !== "done") return false;
      if (selectedTab === 2 && st !== "dismissed") return false;

      if (urgencyFilter !== "ALL" && rec.urgency !== urgencyFilter) return false;
      if (actionTypeFilter !== "ALL" && rec.actionType !== actionTypeFilter) return false;

      if (q) {
        const hay = `${rec.title} ${rec.productTitle} ${rec.sku} ${rec.actionType} ${rec.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return list.slice().sort((a, b) => {
      if (sortBy === "profit_desc") {
        return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
      }
      if (sortBy === "margin_desc") {
        return (b.projectedMarginLiftPoints || 0) - (a.projectedMarginLiftPoints || 0);
      }
      if (sortBy === "capital_desc") {
        return (b.trappedCapitalLiberated || 0) - (a.trappedCapitalLiberated || 0);
      }
      const rankDiff = (urgencyRank[b.urgency] || 0) - (urgencyRank[a.urgency] || 0);
      if (rankDiff !== 0) return rankDiff;
      return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
    });
  }, [items, stateMap, selectedTab, urgencyFilter, actionTypeFilter, searchQuery, sortBy]);

  const { page, setPage, totalPages, totalItems, paginatedItems } = usePagination(filteredItems, 3);

  if (!pageReady) {
    return (
      <Page
        title="AI Business Recommendations"
        subtitle="Actionable, 5-pillar profitability recommendations synthesized from Profit, Cost, Pricing, Competitor, and Forecasting intelligence."
      >
        <Box paddingInline={{ xs: "400", sm: "0" }}>
          <PageLoadingState
            title="Synthesizing 5-Pillar Business Recommendations..."
            description="Combining profit margins, cost hikes, pricing floors, competitor benchmarks, and demand forecasts."
          />
        </Box>
      </Page>
    );
  }

  return (
    <Page
      title="AI Business Recommendations"
      subtitle="Turns everything MarginPilot has calculated - Profit, Cost, Pricing, Competitor, and Forecasting - into prioritized actions you can execute right now."
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Action Plan (CSV)",
          icon: ExportIcon,
          onAction: handleExportCsv,
          disabled: items.length === 0,
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        <PlanLockOverlay
          isLocked={planLimits.lockBusinessRecommendPage}
          title="AI Business Recommendations Locked"
          description="AI Business Recommendations require Essential or Professional plan. Upgrade to unlock."
        >
          <BlockStack gap="500">
            {backendError && (
              <Banner tone="warning" title="Live backend connection notice">
                <p>
                  Could not reach the MarginPilot recommendations engine ({backendError}). Ensure the
                  backend server is running on port 5000 and click Sync Store.
                </p>
              </Banner>
            )}

            {/* 5-Pillar Synthesis Banner */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center" wrap>
                  <InlineStack gap="200" blockAlign="center">
                    <Icon source={LightbulbIcon} tone="info" />
                    <Text as="h2" variant="headingMd">
                      Full-Picture Decision Engine (No Single-Metric Guesswork)
                    </Text>
                  </InlineStack>
                  <Badge tone="info">5 Pillars Connected</Badge>
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  Every recommendation cross-checks all five intelligence modules before suggesting a
                  price hike, supplier renegotiation, discount block, stockout reorder, or SKU sunset.
                </Text>
                <InlineGrid columns={{ xs: 1, sm: 2, md: 5 }} gap="200">
                  {[
                    { name: "1. Profit", desc: "Net unit profit, margin %, ad CAC, return loss", tone: "success" },
                    { name: "2. Cost", desc: "COGS, supplier hikes, shipping, gateway, trapped cash", tone: "warning" },
                    { name: "3. Pricing", desc: "Retail vs. break-even floor & max safe discount", tone: "info" },
                    { name: "4. Competitor", desc: "Rival price ceiling, margin gap & stockouts", tone: "attention" },
                    { name: "5. Forecasting", desc: "30/90-day demand velocity & stockout runway", tone: "magic" },
                  ].map((pillar) => (
                    <Box
                      key={pillar.name}
                      background="bg-surface-secondary"
                      padding="250"
                      borderRadius="200"
                    >
                      <BlockStack gap="100">
                        <Badge tone={pillar.tone}>{pillar.name}</Badge>
                        <Text as="p" variant="bodyXs" tone="subdued">
                          {pillar.desc}
                        </Text>
                      </BlockStack>
                    </Box>
                  ))}
                </InlineGrid>
              </BlockStack>
            </Card>

            {/* Executive KPI Grid */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" tone="subdued">
                    Overall Projected Profit Lift
                  </Text>
                  <Text as="p" variant="headingXl" tone="success">
                    +{formatCurrency(metrics.activeMonthlyProfit, 2)}/mo
                  </Text>
                  <Text as="span" variant="bodyXs" tone="subdued">
                    Annualized: +{formatCurrency(metrics.activeAnnualProfit, 2)}/yr
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" tone="subdued">
                    Critical Actions Pending
                  </Text>
                  <InlineStack gap="200" blockAlign="center">
                    <Text as="p" variant="headingXl" tone={metrics.activeCritical > 0 ? "critical" : "success"}>
                      {metrics.activeCritical}
                    </Text>
                    {metrics.activeCritical > 0 && <Badge tone="critical">Immediate</Badge>}
                  </InlineStack>
                  <Text as="span" variant="bodyXs" tone="subdued">
                    {metrics.activeHighLeverage} high-leverage · {metrics.activeGrowth} growth
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" tone="subdued">
                    Trapped Capital & Margin Lift
                  </Text>
                  <Text as="p" variant="headingXl">
                    {formatCurrency(metrics.activeTrappedCapital, 0)}
                  </Text>
                  <Text as="span" variant="bodyXs" tone="subdued">
                    Avg. projected lift: +{metrics.avgMarginLift} margin pts
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="150">
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodySm" tone="subdued">
                      Execution Progress
                    </Text>
                    <Text as="span" variant="bodySm" fontWeight="semibold">
                      {metrics.completionPct}%
                    </Text>
                  </InlineStack>
                  <ProgressBar progress={metrics.completionPct} tone="success" size="small" />
                  <Text as="span" variant="bodyXs" tone="subdued">
                    {metrics.doneCount} completed (+{formatCurrency(metrics.capturedMonthlyProfit, 0)}/mo captured)
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Filter & Tab Controls */}
            <Card padding="0">
              <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab} />
              <Divider />
              <Box padding="400">
                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                  <TextField
                    label="Search recommendations"
                    labelHidden
                    placeholder="Search SKU, product, or action..."
                    value={searchQuery}
                    onChange={setSearchQuery}
                    prefix={<Icon source={SearchIcon} />}
                    clearButton
                    onClearButtonClick={() => setSearchQuery("")}
                    autoComplete="off"
                  />
                  <Select
                    label="Urgency"
                    labelHidden
                    options={URGENCY_OPTIONS}
                    value={urgencyFilter}
                    onChange={setUrgencyFilter}
                  />
                  <Select
                    label="Action Type"
                    labelHidden
                    options={ACTION_TYPE_OPTIONS}
                    value={actionTypeFilter}
                    onChange={setActionTypeFilter}
                  />
                  <Select
                    label="Sort by"
                    labelHidden
                    options={SORT_OPTIONS}
                    value={sortBy}
                    onChange={setSortBy}
                  />
                </InlineGrid>
              </Box>
            </Card>

            {/* Recommendation Cards List */}
            {paginatedItems.length === 0 ? (
              <Card>
                <EmptyState
                  heading="No recommendations match your current filters"
                  image=""
                  action={{
                    content: "Reset Filters",
                    onAction: () => {
                      setSearchQuery("");
                      setUrgencyFilter("ALL");
                      setActionTypeFilter("ALL");
                      setSelectedTab(3);
                    },
                  }}
                >
                  <p>
                    Try switching tabs or clearing your search and urgency filters to view all
                    synthesized profitability actions.
                  </p>
                </EmptyState>
              </Card>
            ) : (
              <BlockStack gap="400">
                {paginatedItems.map((rec) => {
                  const currentStatus = stateMap[rec.id];
                  const isDone = currentStatus === "done";
                  const isDismissed = currentStatus === "dismissed";

                  return (
                    <Card key={rec.id}>
                      <BlockStack gap="400">
                        {/* Card Header */}
                        <InlineStack align="space-between" blockAlign="start" gap="400" wrap>
                          <Box minWidth="0" maxWidth={mdUp ? "calc(100% - 200px)" : "100%"}>
                            <InlineStack gap="300" blockAlign="start" wrap={false}>
                              <Thumbnail
                                source={rec.imageUrl || ProductIcon}
                                alt={rec.productTitle || rec.title}
                                size="medium"
                              />
                              <Box minWidth="0">
                                <BlockStack gap="150">
                                  <InlineStack gap="150" wrap>
                                    <Badge tone={rec.urgencyTone || "info"}>
                                      {rec.urgencyLabel || rec.urgency}
                                    </Badge>
                                    <Badge tone="info">{rec.actionType}</Badge>
                                    {rec.sku && <Badge>{`SKU: ${rec.sku}`}</Badge>}
                                    {isDone && (
                                      <Badge tone="success" icon={CheckIcon}>
                                        Completed
                                      </Badge>
                                    )}
                                    {isDismissed && <Badge tone="subdued">Dismissed</Badge>}
                                  </InlineStack>
                                  <Text as="h3" variant="headingMd">
                                    {rec.title}
                                  </Text>
                                  <InlineStack gap="150" blockAlign="center" wrap>
                                    <Text as="span" variant="bodySm" tone="subdued">
                                      {rec.productTitle} · {rec.pillarLabel}
                                    </Text>
                                    {rec.variantTitle && rec.variantTitle !== "Default Title" && (
                                      <Badge tone="attention" size="small">
                                        {rec.variantTitle}
                                      </Badge>
                                    )}
                                  </InlineStack>
                                </BlockStack>
                              </Box>
                            </InlineStack>
                          </Box>

                          <Box
                            background="bg-surface-secondary"
                            padding="300"
                            borderRadius="200"
                            minWidth={mdUp ? "170px" : undefined}
                            width={mdUp ? undefined : "100%"}
                          >
                            <BlockStack gap="050" inlineAlign={mdUp ? "end" : "start"}>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                Projected Profit Lift
                              </Text>
                              <Text as="p" variant="headingLg" tone="success">
                                +{formatCurrency(rec.projectedMonthlyProfitLift, 2)}/mo
                              </Text>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                +{Number(rec.projectedMarginLiftPoints || 0).toFixed(1)} margin pts
                                {rec.trappedCapitalLiberated
                                  ? ` · ${formatCurrency(rec.trappedCapitalLiberated, 0)} cash`
                                  : ""}
                              </Text>
                            </BlockStack>
                          </Box>
                        </InlineStack>

                        {/* Plain-English Diagnosis */}
                        <Text as="p" variant="bodyMd">
                          {rec.summary}
                        </Text>

                        {/* 5-Pillar Grounding */}
                        <PillarSignalsRow
                          signals5Pillar={rec.signals5Pillar}
                          crossSignals={rec.crossSignals}
                        />

                        {/* Before vs After Unit Economics */}
                        <WaterfallComparison
                          before={rec.waterfallBefore}
                          after={rec.waterfallAfter}
                        />

                        {/* Action Steps */}
                        {Array.isArray(rec.actionSteps) && rec.actionSteps.length > 0 && (
                          <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                            <BlockStack gap="150">
                              <InlineStack align="start" gap="150" blockAlign="center" wrap={false}>
                                <Box>
                                  <Icon source={ShieldCheckMarkIcon} tone="success" />
                                </Box>
                                <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
                                  RECOMMENDED EXECUTION STEPS
                                </Text>
                              </InlineStack>
                              <BlockStack gap="100">
                                {rec.actionSteps.map((step, idx) => (
                                  <Text key={idx} as="p" variant="bodySm">
                                    {`${idx + 1}. ${step}`}
                                  </Text>
                                ))}
                              </BlockStack>
                            </BlockStack>
                          </Box>
                        )}

                        {/* Optional Supplier Negotiation Script */}
                        {rec.negotiationScript && (
                          <Banner
                            tone="info"
                            title="Ready-to-send Supplier Negotiation Script"
                            action={{
                              content: "Copy Script",
                              onAction: () => handleCopyScript(rec.negotiationScript),
                            }}
                          >
                            <p>{rec.negotiationScript}</p>
                          </Banner>
                        )}

                        <Divider />

                        {/* Card Footer Actions */}
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <InlineStack gap="200" wrap>
                            {rec.targetModule && (
                              <Button
                                variant="primary"
                                icon={ArrowRightIcon}
                                onClick={() => navigate(rec.targetModule)}
                              >
                                {rec.ctaText || `Open ${rec.targetModuleLabel}`}
                              </Button>
                            )}
                            <Button
                              icon={InfoIcon}
                              onClick={() => setInspectRec(rec)}
                            >
                              Full Breakdown
                            </Button>
                          </InlineStack>

                          <InlineStack gap="200">
                            {isDone ? (
                              <Button onClick={() => handleUpdateState(rec.id, null)}>
                                Reopen Action
                              </Button>
                            ) : (
                              <Button
                                tone="success"
                                icon={CheckIcon}
                                onClick={() => handleUpdateState(rec.id, "done")}
                              >
                                Mark as Done
                              </Button>
                            )}

                            {isDismissed ? (
                              <Button onClick={() => handleUpdateState(rec.id, null)}>
                                Restore
                              </Button>
                            ) : (
                              <Button
                                tone="critical"
                                variant="tertiary"
                                onClick={() => handleUpdateState(rec.id, "dismissed")}
                              >
                                Dismiss
                              </Button>
                            )}
                          </InlineStack>
                        </InlineStack>
                      </BlockStack>
                    </Card>
                  );
                })}

                <Card padding="0">
                  <ListPagination
                    page={page}
                    totalPages={totalPages}
                    totalItems={totalItems}
                    onPageChange={setPage}
                    pageSize={3}
                  />
                </Card>
              </BlockStack>
            )}

            {/* Deep-Dive Modal */}
            <Modal
              open={Boolean(inspectRec)}
              onClose={() => setInspectRec(null)}
              title={inspectRec ? `${inspectRec.actionType}: ${inspectRec.productTitle}` : ""}
              primaryAction={
                inspectRec?.targetModule
                  ? {
                    content: inspectRec.ctaText || "Open Target Module",
                    onAction: () => {
                      const target = inspectRec.targetModule;
                      setInspectRec(null);
                      navigate(target);
                    },
                  }
                  : undefined
              }
              secondaryActions={[{ content: "Close", onAction: () => setInspectRec(null) }]}
              size="large"
            >
              {inspectRec && (
                <Modal.Section>
                  <Box paddingInline={{ xs: "300", sm: "0" }}>
                    <BlockStack gap="400">
                      <InlineStack gap="200" wrap>
                        <Badge tone={inspectRec.urgencyTone || "info"}>
                          {inspectRec.urgencyLabel}
                        </Badge>
                        <Badge>{`SKU: ${inspectRec.sku}`}</Badge>
                        <Badge tone="success">
                          {`+${formatCurrency(inspectRec.projectedMonthlyProfitLift, 0)}/mo`}
                        </Badge>
                      </InlineStack>

                      <Text as="p" variant="bodyMd">
                        {inspectRec.summary}
                      </Text>

                      <PillarSignalsRow
                        signals5Pillar={inspectRec.signals5Pillar}
                        crossSignals={inspectRec.crossSignals}
                      />

                      <WaterfallComparison
                        before={inspectRec.waterfallBefore}
                        after={inspectRec.waterfallAfter}
                      />

                      {inspectRec.salesComparison && (
                        <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                          <BlockStack gap="200">
                            <InlineStack gap="150" blockAlign="center">
                              <Icon source={AlertTriangleIcon} tone="warning" />
                              <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
                                COMPETITOR REVENUE & PROFIT BENCHMARK
                              </Text>
                            </InlineStack>
                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <Box background="bg-surface" padding="250" borderRadius="150">
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    YOUR STORE
                                  </Text>
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    {inspectRec.salesComparison.ourUnits} units/mo ·{" "}
                                    {formatCurrency(inspectRec.salesComparison.ourRevenue, 0)} rev
                                  </Text>
                                  <Text as="p" variant="bodyXs">
                                    Net Profit: {formatCurrency(inspectRec.salesComparison.ourProfit, 0)}/mo (
                                    {inspectRec.salesComparison.ourMargin}%)
                                  </Text>
                                </BlockStack>
                              </Box>
                              <Box background="bg-surface" padding="250" borderRadius="150">
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    {inspectRec.salesComparison.compName?.toUpperCase()} (EST.)
                                  </Text>
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    {inspectRec.salesComparison.compUnits} units/mo @{" "}
                                    {formatCurrency(inspectRec.salesComparison.compPrice)} ·{" "}
                                    {formatCurrency(inspectRec.salesComparison.compRevenue, 0)} rev
                                  </Text>
                                  <Text as="p" variant="bodyXs">
                                    Net Profit: {formatCurrency(inspectRec.salesComparison.compProfit, 0)}/mo (
                                    {inspectRec.salesComparison.compMargin}%)
                                  </Text>
                                </BlockStack>
                              </Box>
                            </InlineGrid>

                            {Array.isArray(inspectRec.salesComparison.competitors) &&
                              inspectRec.salesComparison.competitors.length > 1 && (
                                <BlockStack gap="150">
                                  <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
                                    ALL TRACKED COMPETITORS ({inspectRec.salesComparison.competitors.length})
                                  </Text>
                                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="200">
                                    {inspectRec.salesComparison.competitors.map((comp, cIdx) => (
                                      <Box
                                        key={comp.competitorId || `rec-comp-${cIdx}`}
                                        background="bg-surface"
                                        padding="200"
                                        borderRadius="150"
                                        borderWidth="025"
                                        borderColor="border-subdued"
                                      >
                                        <BlockStack gap="050">
                                          <InlineStack align="space-between" blockAlign="center">
                                            <Badge tone="magic" size="small">
                                              {comp.storeName}
                                            </Badge>
                                            <Text as="span" variant="bodySm" fontWeight="bold">
                                              {formatCurrency(comp.salePrice)}
                                            </Text>
                                          </InlineStack>
                                          <Text as="p" variant="bodyXs" tone="subdued">
                                            {comp.units} units/mo · {formatCurrency(comp.revenue, 0)} rev
                                          </Text>
                                          <Text as="p" variant="bodyXs">
                                            Unit Profit: {formatCurrency(comp.unitProfit)} ({comp.margin}% margin) ·{" "}
                                            {formatCurrency(comp.monthlyProfit, 0)}/mo
                                          </Text>
                                        </BlockStack>
                                      </Box>
                                    ))}
                                  </InlineGrid>
                                </BlockStack>
                              )}
                          </BlockStack>
                        </Box>
                      )}
                    </BlockStack>
                  </Box>
                </Modal.Section>
              )}
            </Modal>
          </BlockStack>
        </PlanLockOverlay>
      </Box>
    </Page>
  );
}
