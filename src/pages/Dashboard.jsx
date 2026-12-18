// eslint-disable react/prop-types 
import { useState, useEffect, useMemo, useCallback } from "react";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  InlineGrid,
  Box,
  Text,
  Badge,
  Banner,
  Button,
  ButtonGroup,
  Select,
  Tabs,
  IndexTable,
  ProgressBar,
  Divider,
  EmptyState,
  useBreakpoints,
} from "@shopify/polaris";
import { RefreshIcon } from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

const BACKEND_URL = "http://localhost:5000";
const DEFAULT_SHOP = "test-demo-store.myshopify.com";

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

const ROUTE_TO_TAB = {
  "/app": "profit-calculator",
  "/app/profit-calculator": "profit-calculator",
  "/app/analytics": "analytics",
  "/app/hidden-cost-detector": "hidden-cost-detector",
  "/app/smart-pricing-advisor": "smart-pricing-advisor",
  "/app/competitor-price-intelligence": "competitor-pricing",
  "/app/profit-leakage-detector": "profit-leakage-detector",
  "/app/product-profitability-ranking": "profitability-ranking",
  "/app/sales-forecasting": "sales-forecasting",
  "/app/discount-impact-analyzer": "discount-impact-analyzer",
  "/app/supplier-cost-tracker": "supplier-cost-tracker",
  "/app/inventory-profit-intelligence": "inventory-profit",
  "/app/automated-profit-reports": "profit-reports",
  "/app/dashboard": "dashboard",
};

const APP_MODULES = [
  { title: "AI Profit Calculator", desc: "Unit & SKU cost breakdown", tabId: "profit-calculator", tag: "Core" },
  { title: "Store Analytics", desc: "Deep profit & trend charts", tabId: "analytics", tag: "Analytics" },
  { title: "Hidden Cost Detector", desc: "Packaging, shipping & returns", tabId: "hidden-cost-detector", tag: "Audit" },
  { title: "Smart Pricing Advisor", desc: "Target-margin price engine", tabId: "smart-pricing-advisor", tag: "Pricing" },
  { title: "Competitor Intel", desc: "Track rival store prices", tabId: "competitor-pricing", tag: "Market" },
  { title: "Profit Leakage", desc: "Discounts, fees & ad CAC", tabId: "profit-leakage-detector", tag: "Audit" },
  { title: "AI Sales Forecasting", desc: "Projected revenue & profit", tabId: "sales-forecasting", tag: "AI" },
  { title: "Discount Analyzer", desc: "Break-even promo simulator", tabId: "discount-impact-analyzer", tag: "Pricing" },
  { title: "Supplier Cost Tracker", desc: "Wholesale cost drift alerts", tabId: "supplier-cost-tracker", tag: "Costs" },
  { title: "Inventory Intelligence", desc: "GMROI & trapped capital", tabId: "inventory-profit", tag: "Stock" },
  { title: "Profit Reports", desc: "Automated P&L statements", tabId: "profit-reports", tag: "Reports" },
];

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

function formatRelativeTime(isoDate, now) {
  if (!isoDate) return "Just now";
  const diffMs = now - new Date(isoDate).getTime();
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

function ProgressRow({ label, rightText, percent, tone = "success" }) {
  const clamped = Math.min(100, Math.max(0, Number(percent) || 0));
  return (
    <BlockStack gap="150">
      <InlineStack align="space-between" blockAlign="center" gap="200">
        <Text as="span" variant="bodySm" fontWeight="medium">
          {label}
        </Text>
        <Text as="span" variant="bodySm" tone="subdued">
          {rightText}
        </Text>
      </InlineStack>
      <ProgressBar progress={clamped} size="small" tone={tone} />
    </BlockStack>
  );
}

export default function Dashboard({ onNavigate }) {
  const { mdDown } = useBreakpoints();
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [dashboardData, setDashboardData] = useState(null);
  const [products, setProducts] = useState([]);

  const [range, setRange] = useState("30d");
  const [now, setNow] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState("activity");
  const [activityFilter, setActivityFilter] = useState("all");
  const [productFilter, setProductFilter] = useState("all");

  const fetchDashboardPayloads = useCallback(async () => {
    const [dashRes, prodRes] = await Promise.all([
      fetch(`${BACKEND_URL}/api/dashboard?shop=${encodeURIComponent(DEFAULT_SHOP)}&limit=30`),
      fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(DEFAULT_SHOP)}`),
    ]);

    if (!dashRes.ok) {
      throw new Error(`HTTP ${dashRes.status} from /api/dashboard`);
    }

    let dashJson = await dashRes.json();
    let prodJson = prodRes.ok ? await prodRes.json() : null;

    if ((!prodJson?.data || prodJson.data.length === 0) && prodRes.ok) {
      try {
        const seedRes = await fetch(`${BACKEND_URL}/api/profit/seed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shop: DEFAULT_SHOP }),
        });
        if (seedRes.ok) {
          const seedJson = await seedRes.json();
          if (seedJson?.data?.length > 0) {
            prodJson = seedJson;
            const refreshedDash = await fetch(
              `${BACKEND_URL}/api/dashboard?shop=${encodeURIComponent(DEFAULT_SHOP)}&limit=30`
            );
            if (refreshedDash.ok) {
              dashJson = await refreshedDash.json();
            }
          }
        }
      } catch {
        // ignore seed errors
      }
    }

    return { dashJson, prodJson };
  }, []);

  const loadDashboard = useCallback(async () => {
    setErrorMsg("");
    try {
      const { dashJson, prodJson } = await fetchDashboardPayloads();
      if (dashJson?.success) {
        setDashboardData(dashJson.data || null);
      }
      if (prodJson?.success && Array.isArray(prodJson.data)) {
        setProducts(prodJson.data);
      }
      setNow(Date.now());
    } catch (err) {
      setErrorMsg(
        `Could not reach backend dashboard API (${err.message}). Make sure backend server is running on port 5000.`
      );
    } finally {
      setLoading(false);
    }
  }, [fetchDashboardPayloads]);

  useEffect(() => {
    let cancelled = false;

    fetchDashboardPayloads()
      .then(({ dashJson, prodJson }) => {
        if (cancelled) return;
        setErrorMsg("");
        if (dashJson?.success) {
          setDashboardData(dashJson.data || null);
        }
        if (prodJson?.success && Array.isArray(prodJson.data)) {
          setProducts(prodJson.data);
        }
        setNow(Date.now());
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(
            `Could not reach backend dashboard API (${err.message}). Make sure backend server is running on port 5000.`
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fetchDashboardPayloads]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      await fetch(`${BACKEND_URL}/api/dashboard/activity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop: DEFAULT_SHOP,
          module: "dashboard",
          moduleLabel: "Dashboard & Sync",
          action: "manual_sync",
          title: "Synced store catalog & refreshed dashboard",
          description: "Re-evaluated catalog margins, cost breakdown, and activity feed.",
          severity: "success",
          route: "/app/dashboard",
        }),
      });
    } catch {
      // ignore if offline
    }
    await loadDashboard();
    setSyncing(false);
  };

  const go = (routeOrTab) => {
    if (!onNavigate) return;
    const mapped = ROUTE_TO_TAB[routeOrTab] || routeOrTab;
    onNavigate(mapped);
  };

  const rangeDays = ACTIVITY_RANGE_OPTIONS[range]?.days ?? 30;
  const rangeLabel = ACTIVITY_RANGE_OPTIONS[range]?.label || "Last 30 Days";

  const kpis = useMemo(() => dashboardData?.kpis || {}, [dashboardData]);
  const activities = useMemo(() => dashboardData?.activities || [], [dashboardData]);
  const alerts = useMemo(() => dashboardData?.alerts || [], [dashboardData]);

  const computed = useMemo(() => {
    let grossSales = 0;
    let discounts = 0;
    let netSales = 0;
    let cogs = 0;
    let shipping = 0;
    let gateway = 0;
    let ads = 0;
    let returns = 0;
    let netProfit = 0;
    let healthyCount = 0;
    let moderateCount = 0;
    let atRiskCount = 0;
    let lossCount = 0;

    const rows = [];
    for (const p of products) {
      const salePrice = Number(p.salePrice ?? 0);
      if (salePrice <= 0) continue;

      const cogsUnit = Number(p.cogs ?? 0);
      const shipUnit = Number(p.shippingCost ?? 0);
      const discUnit = Number(p.discountPerUnit ?? 0);
      const adUnit = Number(p.adSpendPerUnit ?? 0);
      const gwUnit =
        p.gatewayFee != null
          ? Number(p.gatewayFee)
          : round2(salePrice * Number(p.paymentGatewayRate ?? 0.029) + Number(p.paymentGatewayFixed ?? 0.3));
      const retUnit =
        p.amortizedReturnLoss != null
          ? Number(p.amortizedReturnLoss)
          : round2(Number(p.returnRate ?? 0) * Number(p.returnCostPerUnit ?? 0));

      const net = round2(Math.max(0, salePrice - discUnit));
      const profit =
        p.netProfit != null
          ? round2(p.netProfit)
          : round2(salePrice - (cogsUnit + shipUnit + gwUnit + adUnit + retUnit + discUnit));
      const marginPercent =
        p.netMarginPercent != null
          ? round1(p.netMarginPercent)
          : salePrice > 0
            ? round1((profit / salePrice) * 100)
            : 0;
      const tier =
        marginPercent < 0
          ? "loss"
          : marginPercent < 10
            ? "at_risk"
            : marginPercent < 25
              ? "moderate"
              : "healthy";

      grossSales = round2(grossSales + salePrice);
      discounts = round2(discounts + discUnit);
      netSales = round2(netSales + net);
      cogs = round2(cogs + cogsUnit);
      shipping = round2(shipping + shipUnit);
      gateway = round2(gateway + gwUnit);
      ads = round2(ads + adUnit);
      returns = round2(returns + retUnit);
      netProfit = round2(netProfit + profit);

      if (tier === "healthy") healthyCount += 1;
      else if (tier === "moderate") moderateCount += 1;
      else if (tier === "at_risk") atRiskCount += 1;
      else lossCount += 1;

      rows.push({
        productId: p.productId || p._id,
        title: p.title,
        sku: p.sku || "SKU",
        imageUrl: p.imageUrl || "",
        salePrice: round2(salePrice),
        netSales: net,
        netProfit: profit,
        marginPercent,
        tier,
      });
    }

    const useBackend = products.length === 0 && dashboardData?.kpis;
    const finalGross = useBackend ? round2(kpis.grossSales || 0) : grossSales;
    const finalDiscounts = useBackend ? round2(kpis.discounts || 0) : discounts;
    const finalNetSales = useBackend ? round2(kpis.netSales || 0) : netSales;
    const finalCogs = useBackend ? round2(kpis.cogs || 0) : cogs;
    const finalShipping = useBackend ? round2(kpis.shipping || 0) : shipping;
    const finalGateway = useBackend ? round2(kpis.gateway || 0) : gateway;
    const finalAds = useBackend ? round2(kpis.ads || 0) : ads;
    const finalReturns = useBackend ? round2(kpis.returns || 0) : returns;
    const totalCosts = useBackend
      ? round2(kpis.totalLoadedCost || 0)
      : round2(finalCogs + finalShipping + finalGateway + finalAds + finalReturns);
    const finalNetProfit = useBackend ? round2(kpis.netProfit || 0) : netProfit;
    const marginPercent = finalGross > 0 ? round1((finalNetProfit / finalGross) * 100) : 0;
    const recovery = round2(kpis.estimatedRecovery || 0);

    return {
      grossSales: finalGross,
      discounts: finalDiscounts,
      netSales: finalNetSales,
      cogs: finalCogs,
      shipping: finalShipping,
      gateway: finalGateway,
      ads: finalAds,
      returns: finalReturns,
      totalCosts,
      netProfit: finalNetProfit,
      marginPercent,
      recovery,
      healthyCount: useBackend ? kpis.healthyCount || 0 : healthyCount,
      moderateCount: useBackend ? kpis.moderateCount || 0 : moderateCount,
      atRiskCount: useBackend ? kpis.atRiskCount || 0 : atRiskCount,
      lossCount: useBackend ? kpis.lossCount || 0 : lossCount,
      totalSkus: useBackend ? kpis.totalProductsTracked || 0 : rows.length,
      rows,
    };
  }, [products, kpis, dashboardData]);

  const costBreakdown = useMemo(() => {
    const denom = computed.grossSales > 0 ? computed.grossSales : 1;
    return [
      { key: "cogs", label: "Product COGS", amount: computed.cogs, tone: "success" },
      { key: "ads", label: "Ad Spend / CAC", amount: computed.ads, tone: "highlight" },
      { key: "shipping", label: "Shipping & Fulfillment", amount: computed.shipping, tone: "primary" },
      { key: "gateway", label: "Payment Gateway Fees", amount: computed.gateway, tone: "highlight" },
      { key: "returns", label: "Returns & Refunds", amount: computed.returns, tone: "critical" },
    ].map((item) => ({
      ...item,
      pct: computed.grossSales > 0 ? Math.min(100, Math.max(0, round1((item.amount / denom) * 100))) : 0,
    }));
  }, [computed]);

  const filteredActivities = useMemo(() => {
    const cutoff = rangeDays > 0 ? now - rangeDays * 24 * 60 * 60 * 1000 : 0;
    return activities.filter((a) => {
      if (activityFilter !== "all" && a.module !== activityFilter) return false;
      if (cutoff > 0 && a.createdAt) {
        const ts = new Date(a.createdAt).getTime();
        if (!Number.isNaN(ts) && ts < cutoff) return false;
      }
      return true;
    });
  }, [activities, activityFilter, rangeDays, now]);

  const filteredProducts = useMemo(() => {
    let list = [...computed.rows];
    if (productFilter === "risk") {
      list = list.filter((p) => p.tier === "loss" || p.tier === "at_risk");
      list.sort((a, b) => a.netProfit - b.netProfit);
    } else if (productFilter === "winners") {
      list = list.filter((p) => p.tier === "healthy" || p.tier === "moderate");
      list.sort((a, b) => b.netProfit - a.netProfit);
    } else {
      list.sort((a, b) => b.netProfit - a.netProfit);
    }
    return list.slice(0, 12);
  }, [computed.rows, productFilter]);

  if (loading) {
    return (
      <Page title="Dashboard" fullWidth>
        <Box paddingInline={{ xs: "400", sm: "0" }}>
          <PageLoadingState
            title="Loading MarginPilot Dashboard..."
            description="Syncing store profit metrics, cost breakdown, and live app activity."
          />
        </Box>
      </Page>
    );
  }

  const totalSkus = Math.max(1, computed.totalSkus);
  const targetMargin = kpis.targetMarginPercent || 25;

  const tabs = [
    { id: "activity", content: `App Activity (${filteredActivities.length})` },
    { id: "products", content: `Saved Margins (${computed.totalSkus})` },
    { id: "alerts", content: `Alerts & Insights (${alerts.length})` },
  ];
  const selectedTabIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTab));

  return (
    <Page
      title="Dashboard"
      subtitle={`${DEFAULT_SHOP} · ${rangeLabel} · Real-time profit performance & app activity`}
      titleMetadata={
        <InlineStack gap="200" blockAlign="center">
          <Badge tone={errorMsg ? "warning" : "success"}>
            {errorMsg ? "Backend Offline" : "Live Connected"}
          </Badge>
          <Badge tone="info">{`${kpis.savedProfilesCount ?? products.length} Cost Profiles`}</Badge>
        </InlineStack>
      }
      primaryAction={{
        content: "Profit Calculator",
        onAction: () => go("profit-calculator"),
      }}
      secondaryActions={[
        {
          content: syncing ? "Syncing..." : "Sync Store",
          icon: RefreshIcon,
          onAction: handleSync,
          loading: syncing,
        },
      ]}
      fullWidth
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        <BlockStack gap="500">
          {/* Date Range Toolbar */}
          <InlineStack align="end">
            <ButtonGroup variant="segmented">
              {[
                { key: "7d", label: "7 Days" },
                { key: "30d", label: "30 Days" },
                { key: "90d", label: "90 Days" },
                { key: "all", label: "All Time" },
              ].map((opt) => (
                <Button
                  key={opt.key}
                  pressed={range === opt.key}
                  onClick={() => {
                    setRange(opt.key);
                    setNow(Date.now());
                  }}
                >
                  {opt.label}
                </Button>
              ))}
            </ButtonGroup>
          </InlineStack>

          {errorMsg && (
            <Banner tone="warning" title="Backend connection issue">
              <Text as="p" variant="bodyMd">
                {errorMsg}
              </Text>
            </Banner>
          )}

          {/* 4-Card Hero KPI Grid */}
          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" tone="subdued">
                    True Net Profit
                  </Text>
                  <Badge tone={computed.marginPercent >= targetMargin ? "success" : "warning"}>
                    {`${computed.marginPercent}% margin`}
                  </Badge>
                </InlineStack>
                <Text
                  as="p"
                  variant="headingLg"
                  fontWeight="bold"
                  tone={computed.netProfit >= 0 ? "success" : "critical"}
                >
                  {fmtMoney(computed.netProfit)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Target: {targetMargin}% net margin
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <Text as="span" variant="bodySm" tone="subdued">
                  Net Revenue
                </Text>
                <Text as="p" variant="headingLg" fontWeight="bold">
                  {fmtMoney(computed.netSales)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Gross {fmtMoney(computed.grossSales)} · Discounts -{fmtMoney(computed.discounts)}
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <Text as="span" variant="bodySm" tone="subdued">
                  Total Loaded Costs
                </Text>
                <Text as="p" variant="headingLg" fontWeight="bold" tone="critical">
                  {fmtMoney(computed.totalCosts)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  COGS, shipping, fees, ads &amp; returns
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" tone="subdued">
                    Catalog Health
                  </Text>
                  <Badge tone={computed.totalSkus === 0 ? "info" : computed.lossCount > 0 ? "critical" : "success"}>
                    {computed.totalSkus === 0 ? "No Profiles" : computed.lossCount > 0 ? `${computed.lossCount} Loss` : "Healthy"}
                  </Badge>
                </InlineStack>
                <Text as="p" variant="headingLg" fontWeight="bold">
                  {`${computed.healthyCount}/${computed.totalSkus}`}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Healthy SKUs · {kpis.competitorTrackersCount || 0} competitor trackers
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Cost Breakdown & Margin Distribution */}
          <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Cost Breakdown (Saved Profiles)
                  </Text>
                  <Button variant="plain" onClick={() => go("hidden-cost-detector")}>
                    Audit Costs
                  </Button>
                </InlineStack>
                <BlockStack gap="300">
                  {costBreakdown.map((item) => (
                    <ProgressRow
                      key={item.key}
                      label={item.label}
                      rightText={`${fmtMoney(item.amount)} (${item.pct}%)`}
                      percent={item.pct}
                      tone={item.tone}
                    />
                  ))}
                </BlockStack>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Margin Distribution &amp; Recovery
                  </Text>
                  <Button variant="plain" onClick={() => go("smart-pricing-advisor")}>
                    Optimize Prices
                  </Button>
                </InlineStack>
                <BlockStack gap="300">
                  <ProgressRow
                    label="Healthy (≥25% margin)"
                    rightText={`${computed.healthyCount} SKUs`}
                    percent={Math.round((computed.healthyCount / totalSkus) * 100)}
                    tone="success"
                  />
                  <ProgressRow
                    label="Moderate (10%–25%)"
                    rightText={`${computed.moderateCount} SKUs`}
                    percent={Math.round((computed.moderateCount / totalSkus) * 100)}
                    tone="primary"
                  />
                  <ProgressRow
                    label="At Risk (0%–10%)"
                    rightText={`${computed.atRiskCount} SKUs`}
                    percent={Math.round((computed.atRiskCount / totalSkus) * 100)}
                    tone="highlight"
                  />
                  <ProgressRow
                    label="Losing Money (<0%)"
                    rightText={`${computed.lossCount} SKUs`}
                    percent={Math.round((computed.lossCount / totalSkus) * 100)}
                    tone="critical"
                  />

                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <InlineStack align="space-between" blockAlign="center" gap="300">
                      <BlockStack gap="050">
                        <Text as="span" variant="bodyXs" tone="subdued">
                          Estimated Unit Profit Recovery
                        </Text>
                        <Text as="span" variant="headingMd" fontWeight="bold" tone="success">
                          +{fmtMoney(computed.recovery)}
                        </Text>
                      </BlockStack>
                    </InlineStack>
                  </Box>
                </BlockStack>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Tabbed Workspace: App Activity | Catalog Margins | Alerts */}
          <Card padding="0">
            <Tabs
              tabs={tabs}
              selected={selectedTabIndex}
              onSelect={(idx) => setActiveTab(tabs[idx].id)}
            />
            <Divider />
            <Box padding="400">
              {activeTab === "activity" && (
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <BlockStack gap="050">
                      <Text as="h2" variant="headingMd">
                        Live App Activity
                      </Text>
                      <Text as="p" variant="bodyXs" tone="subdued">
                        Audit log of cost profile saves, hidden cost rules, competitor checks &amp; syncs
                      </Text>
                    </BlockStack>
                    <Box minWidth="220px">
                      <Select
                        label="Filter by module"
                        labelHidden
                        options={MODULE_FILTER_OPTIONS}
                        value={activityFilter}
                        onChange={setActivityFilter}
                      />
                    </Box>
                  </InlineStack>

                  {filteredActivities.length === 0 ? (
                    <EmptyState
                      heading="No app activity recorded yet"
                      image=""
                    >
                      <Text as="p" variant="bodySm" tone="subdued">
                        Save a product cost profile or click Sync Store to record live activity.
                      </Text>
                    </EmptyState>
                  ) : (
                    <BlockStack gap="0">
                      {filteredActivities.map((act, idx) => (
                        <Box key={act._id || idx}>
                          {idx > 0 && <Divider />}
                          <Box paddingBlock="300">
                            <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                              <BlockStack gap="100">
                                <InlineStack gap="200" blockAlign="center" wrap>
                                  <Badge tone={severityTone(act.severity)}>
                                    {act.moduleLabel || act.module}
                                  </Badge>
                                  <Text as="span" variant="bodySm" fontWeight="semibold">
                                    {act.title}
                                  </Text>
                                </InlineStack>
                                {act.description && (
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    {act.description}
                                  </Text>
                                )}
                              </BlockStack>
                              <InlineStack gap="300" blockAlign="center">
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  {formatRelativeTime(act.createdAt, now)}
                                </Text>
                                {act.route && (
                                  <Button variant="plain" size="slim" onClick={() => go(act.route)}>
                                    Open
                                  </Button>
                                )}
                              </InlineStack>
                            </InlineStack>
                          </Box>
                        </Box>
                      ))}
                    </BlockStack>
                  )}
                </BlockStack>
              )}

              {activeTab === "products" && (
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <Text as="h2" variant="headingMd">
                      Product Margin Breakdown ({rangeLabel})
                    </Text>
                    {!mdDown ? (
                      <ButtonGroup variant="segmented">
                        {[
                          { key: "all", label: "All" },
                          { key: "risk", label: "At Risk / Loss" },
                          { key: "winners", label: "Winners" },
                        ].map((opt) => (
                          <Button
                            key={opt.key}
                            size="slim"
                            pressed={productFilter === opt.key}
                            onClick={() => setProductFilter(opt.key)}
                          >
                            {opt.label}
                          </Button>
                        ))}
                      </ButtonGroup>
                    ) : (
                      <Select
                        label="Saved margins filter"
                        labelHidden
                        options={[
                          { label: "All", value: "all" },
                          { label: "At Risk / Loss", value: "risk" },
                          { label: "Winners", value: "winners" },
                        ]}
                        value={productFilter}
                        onChange={setProductFilter}
                      />
                    )}
                  </InlineStack>

                  {filteredProducts.length === 0 ? (
                    <EmptyState heading="No products match this filter" image="">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Save products in AI Profit Calculator to see their margin breakdown here.
                      </Text>
                    </EmptyState>
                  ) : (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={filteredProducts.length}
                      selectable={false}
                      headings={[
                        { title: "Product" },
                        { title: "Sale Price", alignment: "end" },
                        { title: "Est. Net Sales", alignment: "end" },
                        { title: "Est. Net Profit", alignment: "end" },
                        { title: "Margin", alignment: "end" },
                        { title: "Health" },
                      ]}
                    >
                      {filteredProducts.map((item, idx) => (
                        <IndexTable.Row id={item.productId || String(idx)} key={item.productId || idx} position={idx}>
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                {item.title}
                              </Text>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                {item.sku}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {fmtMoney(item.salePrice)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {fmtMoney(item.netSales)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text
                              as="span"
                              variant="bodySm"
                              fontWeight="semibold"
                              tone={item.netProfit >= 0 ? "success" : "critical"}
                              alignment="end"
                              numeric
                            >
                              {fmtMoney(item.netProfit)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {item.marginPercent}%
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>{tierBadge(item.tier)}</IndexTable.Cell>
                        </IndexTable.Row>
                      ))}
                    </IndexTable>
                  )}
                </BlockStack>
              )}

              {activeTab === "alerts" && (
                <BlockStack gap="300">
                  <Text as="h2" variant="headingMd">
                    Priority Margin Alerts &amp; Recommendations
                  </Text>
                  {alerts.length === 0 ? (
                    <EmptyState heading="No active alerts" image="">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Your store margins look healthy.
                      </Text>
                    </EmptyState>
                  ) : (
                    <BlockStack gap="300">
                      {alerts.map((al) => (
                        <Box key={al.id} background="bg-surface-secondary" padding="300" borderRadius="200">
                          <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                            <BlockStack gap="100">
                              <InlineStack gap="200" blockAlign="center">
                                <Badge tone={severityTone(al.severity)}>
                                  {(al.severity || "info").toUpperCase()}
                                </Badge>
                                <Text as="span" variant="bodySm" fontWeight="semibold">
                                  {al.title}
                                </Text>
                              </InlineStack>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                {al.description}
                              </Text>
                            </BlockStack>
                            <Button size="slim" onClick={() => go(al.route)}>
                              {al.actionLabel} →
                            </Button>
                          </InlineStack>
                        </Box>
                      ))}
                    </BlockStack>
                  )}
                </BlockStack>
              )}
            </Box>
          </Card>

          {/* Compact App Modules Grid */}
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                MarginPilot AI Modules
              </Text>
              <InlineGrid columns={{ xs: 1, sm: 2, md: 3, lg: 4 }} gap="300">
                {APP_MODULES.map((mod) => (
                  <Box key={mod.tabId} background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center" gap="200">
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          {mod.title}
                        </Text>
                        <Badge tone="info">{mod.tag}</Badge>
                      </InlineStack>
                      <Text as="span" variant="bodyXs" tone="subdued">
                        {mod.desc}
                      </Text>
                      <Box>
                        <Button variant="plain" size="slim" onClick={() => go(mod.tabId)}>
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
      </Box>
    </Page>
  );
}
