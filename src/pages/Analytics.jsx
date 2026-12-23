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
  TextField,
  IndexTable,
  ProgressBar,
  Divider,
  EmptyState,
} from "@shopify/polaris";
import { RefreshIcon, ExportIcon, SearchIcon } from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

const BACKEND_URL = "http://localhost:5000";

const RANGE_OPTIONS = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 Days" },
  { key: "30d", label: "Last 30 Days" },
  { key: "90d", label: "Last 90 Days" },
];

function fmtMoney(v) {
  const num = Number(v) || 0;
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function TrendChart({ series, metricView }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);

  if (!series || series.length === 0) {
    return (
      <Box paddingBlock="400">
        <Text as="p" variant="bodySm" tone="subdued">
          No trend data available for the selected filters.
        </Text>
      </Box>
    );
  }

  const width = 640;
  const height = 220;
  const padLeft = 56;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const allValues = series.flatMap((d) =>
    metricView === "profit" ? [d.netProfit, 0] : [d.netSales, d.totalCosts, d.netProfit, 0]
  );
  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(100, ...allValues);
  const span = maxVal - minVal || 1;

  const xFor = (i) =>
    series.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (series.length - 1)) * plotW;
  const yFor = (val) => padTop + plotH - ((val - minVal) / span) * plotH;

  const buildPath = (getter) =>
    series
      .map((d, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(getter(d)).toFixed(1)}`)
      .join(" ");

  const buildArea = (getter) => {
    const line = buildPath(getter);
    const baseY = yFor(0).toFixed(1);
    return `${line} L ${xFor(series.length - 1).toFixed(1)} ${baseY} L ${xFor(0).toFixed(1)} ${baseY} Z`;
  };

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minVal + span * t);
  const activePoint = hoveredIdx !== null ? series[hoveredIdx] : null;

  return (
    <BlockStack gap="300">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height="220"
        preserveAspectRatio="xMidYMid meet"
      >
        {gridTicks.map((tick, idx) => {
          const y = yFor(tick);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#e4e5e7"
                strokeDasharray={tick === 0 ? undefined : "3 3"}
                strokeWidth={tick === 0 ? 1.2 : 1}
              />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#6d7175">
                ${Math.round(tick).toLocaleString("en-US")}
              </text>
            </g>
          );
        })}

        {metricView !== "profit" && (
          <>
            <path d={buildArea((d) => d.netSales)} fill="rgba(0, 128, 96, 0.08)" />
            <path d={buildPath((d) => d.netSales)} fill="none" stroke="#008060" strokeWidth="2.5" strokeLinecap="round" />
            <path
              d={buildPath((d) => d.totalCosts)}
              fill="none"
              stroke="#d72c0d"
              strokeWidth="2"
              strokeDasharray="5 4"
              strokeLinecap="round"
            />
          </>
        )}

        {metricView === "profit" && (
          <path d={buildArea((d) => d.netProfit)} fill="rgba(44, 110, 203, 0.12)" />
        )}
        <path d={buildPath((d) => d.netProfit)} fill="none" stroke="#2c6ecb" strokeWidth="2.5" strokeLinecap="round" />

        {series.map((d, i) => {
          const cx = xFor(i);
          return (
            <g key={d.label}>
              {(i === 0 || i === series.length - 1 || i % Math.ceil(series.length / 6) === 0) && (
                <text x={cx} y={height - 8} textAnchor="middle" fontSize="10" fill="#6d7175">
                  {d.label}
                </text>
              )}
              {hoveredIdx === i && (
                <line x1={cx} y1={padTop} x2={cx} y2={height - padBottom} stroke="#8c9196" strokeDasharray="2 2" />
              )}
              {metricView !== "profit" && (
                <circle
                  cx={cx}
                  cy={yFor(d.netSales)}
                  r={hoveredIdx === i ? 5 : 3}
                  fill="#008060"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                />
              )}
              <circle
                cx={cx}
                cy={yFor(d.netProfit)}
                r={hoveredIdx === i ? 5 : 3}
                fill="#2c6ecb"
                stroke="#ffffff"
                strokeWidth="1.5"
              />
              <rect
                x={cx - plotW / (series.length * 2)}
                y={padTop}
                width={plotW / Math.max(1, series.length)}
                height={plotH}
                fill="transparent"
                cursor="pointer"
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            </g>
          );
        })}
      </svg>

      <InlineStack align="space-between" blockAlign="center" wrap gap="300">
        <InlineStack gap="400" blockAlign="center">
          {metricView !== "profit" && (
            <>
              <InlineStack gap="150" blockAlign="center">
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <rect width="10" height="10" rx="2" fill="#008060" />
                </svg>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Net Sales
                </Text>
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <svg width="12" height="4" viewBox="0 0 12 4">
                  <rect width="12" height="2" y="1" fill="#d72c0d" />
                </svg>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Total Loaded Costs
                </Text>
              </InlineStack>
            </>
          )}
          <InlineStack gap="150" blockAlign="center">
            <svg width="10" height="10" viewBox="0 0 10 10">
              <rect width="10" height="10" rx="2" fill="#2c6ecb" />
            </svg>
            <Text as="span" variant="bodyXs" tone="subdued">
              True Net Profit
            </Text>
          </InlineStack>
        </InlineStack>

        {activePoint ? (
          <InlineStack gap="300" blockAlign="center" wrap>
            <Badge tone="info">{activePoint.label}</Badge>
            <Text as="span" variant="bodyXs">
              Sales: <strong>{fmtMoney(activePoint.netSales)}</strong>
            </Text>
            <Text as="span" variant="bodyXs" tone="critical">
              Costs: <strong>{fmtMoney(activePoint.totalCosts)}</strong>
            </Text>
            <Text as="span" variant="bodyXs" tone={activePoint.netProfit >= 0 ? "success" : "critical"}>
              Profit: <strong>{fmtMoney(activePoint.netProfit)} ({activePoint.marginPercent}%)</strong>
            </Text>
          </InlineStack>
        ) : (
          <Text as="span" variant="bodyXs" tone="subdued">
            Hover over chart points to inspect period breakdown
          </Text>
        )}
      </InlineStack>
    </BlockStack>
  );
}

const ROUTE_TO_TAB = {
  "/app/smart-pricing-advisor": "smart-pricing-advisor",
  "/app/profit-leakage-detector": "profit-leakage-detector",
  "/app/inventory-profit-intelligence": "inventory-profit",
  "/app/discount-impact-analyzer": "discount-impact-analyzer",
  "/app/profit-calculator": "profit-calculator",
  "/app/competitor-price-intelligence": "competitor-pricing",
  "/app/automated-profit-reports": "profit-reports",
};

export default function Analytics({ onNavigate }) {
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState("30d");
  const [vendorFilter, setVendorFilter] = useState("all");
  const [tierFilter, setTierFilter] = useState("all");
  const [sortBy, setSortBy] = useState("profit_desc");
  const [searchQuery, setSearchQuery] = useState("");
  const [metricView, setMetricView] = useState("all");
  const [matrixSection, setMatrixSection] = useState("both");
  const [analytics, setAnalytics] = useState(null);
  const [competitorAnalytics, setCompetitorAnalytics] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");

  const go = (route) => {
    if (onNavigate && ROUTE_TO_TAB[route]) {
      onNavigate(ROUTE_TO_TAB[route]);
    }
  };

  const loadAnalyticsData = useCallback(async () => {
    const params = new URLSearchParams({
      shop: "demo.myshopify.com",
      range,
      vendor: vendorFilter,
      tier: tierFilter,
    });
    const res = await fetch(`${BACKEND_URL}/api/analytics?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }, [range, vendorFilter, tierFilter]);

  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const json = await loadAnalyticsData();
      if (json?.success) {
        setAnalytics(json.data);
        setCompetitorAnalytics(json.competitorAnalytics || { summary: {}, items: [] });
      }
    } catch (err) {
      setErrorMsg(`Could not reach backend analytics API (${err.message}). Make sure backend server is running on port 5000.`);
    } finally {
      setLoading(false);
    }
  }, [loadAnalyticsData]);

  useEffect(() => {
    let cancelled = false;

    loadAnalyticsData()
      .then((json) => {
        if (!cancelled && json?.success) {
          setAnalytics(json.data);
          setCompetitorAnalytics(json.competitorAnalytics || { summary: {}, items: [] });
          setErrorMsg("");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(`Could not reach backend analytics API (${err.message}). Make sure backend server is running on port 5000.`);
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
  }, [loadAnalyticsData]);

  const products = useMemo(() => analytics?.products || [], [analytics?.products]);
  const competitorItems = useMemo(
    () => competitorAnalytics?.items || [],
    [competitorAnalytics?.items]
  );

  const visibleProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? products.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          (p.variantTitle && p.variantTitle.toLowerCase().includes(q)) ||
          p.sku.toLowerCase().includes(q) ||
          p.vendor.toLowerCase().includes(q)
      )
      : products;

    const sorted = [...filtered];
    if (sortBy === "profit_desc") sorted.sort((a, b) => b.netProfit - a.netProfit);
    else if (sortBy === "profit_asc") sorted.sort((a, b) => a.netProfit - b.netProfit);
    else if (sortBy === "margin_desc") sorted.sort((a, b) => b.netMarginPercent - a.netMarginPercent);
    else if (sortBy === "margin_asc") sorted.sort((a, b) => a.netMarginPercent - b.netMarginPercent);
    else if (sortBy === "sales_desc") sorted.sort((a, b) => b.netSales - a.netSales);
    return sorted;
  }, [products, searchQuery, sortBy]);

  const visibleCompetitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return competitorItems;
    return competitorItems.filter(
      (c) =>
        c.productTitle.toLowerCase().includes(q) ||
        (c.variantTitle && c.variantTitle.toLowerCase().includes(q)) ||
        (c.sku && c.sku.toLowerCase().includes(q)) ||
        c.competitorStore.toLowerCase().includes(q)
    );
  }, [competitorItems, searchQuery]);

  const handleExportCsv = () => {
    const headers = [
      "Section",
      "Store / Vendor",
      "Product",
      "Variant",
      "SKU",
      "Units Sold",
      "Your Price / Net Sales",
      "Competitor Price / Loaded Cost",
      "Net Profit / Match Profit",
      "Margin %",
      "Stock",
    ];
    const ownRows = visibleProducts.map((p) => [
      '"Merchant Own Store"',
      `"${String(p.vendor).replace(/"/g, '""')}"`,
      `"${String(p.title).replace(/"/g, '""')}"`,
      `"${String(p.variantTitle || "").replace(/"/g, '""')}"`,
      `"${String(p.sku).replace(/"/g, '""')}"`,
      p.unitsSold,
      p.netSales,
      p.totalLoadedCost,
      p.netProfit,
      p.netMarginPercent,
      p.inventoryQuantity,
    ]);
    const compRows = visibleCompetitors.map((c) => [
      '"Competitor Store"',
      `"${String(c.competitorStore).replace(/"/g, '""')}"`,
      `"${String(c.productTitle).replace(/"/g, '""')}"`,
      `"${String(c.variantTitle || "").replace(/"/g, '""')}"`,
      `"${String(c.sku).replace(/"/g, '""')}"`,
      "-",
      c.myPrice,
      c.competitorLandedPrice,
      c.matchProfit,
      c.matchMarginPercent,
      c.inStock ? "In Stock" : "Out of Stock",
    ]);
    const csv = [headers.join(","), ...ownRows.map((r) => r.join(",")), ...compRows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `marginpilot-analytics-${range}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (loading && !analytics) {
    return (
      <Page title="Store Profit Analytics" fullWidth>
        <Box paddingInline={{ xs: "400", sm: "0" }}>
          <PageLoadingState
            title="Loading Store Profit Analytics..."
            description="Aggregating app-worked products, 6-item cost waterfalls, and tracked competitor listings."
          />
        </Box>
      </Page>
    );
  }

  const kpis = analytics?.kpis || {};
  const trendSeries = analytics?.trendSeries || [];
  const waterfall = analytics?.waterfall || [];
  const healthDistribution = analytics?.healthDistribution || {
    healthy: { count: 0, netProfit: 0 },
    moderate: { count: 0, netProfit: 0 },
    at_risk: { count: 0, netProfit: 0 },
    loss: { count: 0, netProfit: 0 },
  };
  const alerts = analytics?.alerts || [];
  const vendors = analytics?.filters?.vendors || [];

  const totalTierCount =
    healthDistribution.healthy.count +
    healthDistribution.moderate.count +
    healthDistribution.at_risk.count +
    healthDistribution.loss.count;

  const vendorOptions = [
    { label: "All Vendors", value: "all" },
    ...vendors.map((v) => ({ label: v, value: v })),
  ];

  const tierOptions = [
    { label: "All Margin Tiers", value: "all" },
    { label: "Healthy (>= 25%)", value: "healthy" },
    { label: "Moderate (10% - 25%)", value: "moderate" },
    { label: "At-Risk (0% - 10%)", value: "at_risk" },
    { label: "Loss-Making (< 0%)", value: "loss" },
  ];

  const sortOptions = [
    { label: "Sort: Highest Net Profit", value: "profit_desc" },
    { label: "Sort: Lowest Net Profit", value: "profit_asc" },
    { label: "Sort: Highest Margin %", value: "margin_desc" },
    { label: "Sort: Lowest Margin %", value: "margin_asc" },
    { label: "Sort: Highest Net Sales", value: "sales_desc" },
  ];

  return (
    <Page
      title="Store Profit Analytics"
      subtitle="Executive profit, 6-item cost waterfall, and margin health intelligence for products worked on in MarginPilot AI."
      primaryAction={{
        content: "Export CSV",
        icon: ExportIcon,
        onAction: handleExportCsv,
      }}
      secondaryActions={[
        {
          content: "Automated Profit Reports",
          onAction: () => go("/app/automated-profit-reports"),
        },
        {
          content: "Refresh",
          icon: RefreshIcon,
          onAction: fetchAnalytics,
        },
      ]}
      fullWidth
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        <BlockStack gap="500">
          {errorMsg && (
            <Banner tone="critical" title="Analytics API Error">
              <Text as="p" variant="bodyMd">
                {errorMsg}
              </Text>
            </Banner>
          )}

          {/* Filter Bar */}
          <Card>
            <BlockStack gap="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <InlineStack gap="300" blockAlign="center" wrap>
                  <Text as="span" variant="bodySm" fontWeight="semibold">
                    Date Range:
                  </Text>
                  <ButtonGroup variant="segmented">
                    {RANGE_OPTIONS.map((opt) => (
                      <Button
                        key={opt.key}
                        size="slim"
                        pressed={range === opt.key}
                        onClick={() => setRange(opt.key)}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </ButtonGroup>
                </InlineStack>

                <InlineStack gap="200" wrap>
                  <Badge tone={products.length > 0 ? "success" : "warning"}>
                    {products.length} Own Store SKUs in App
                  </Badge>
                  <Badge tone={competitorItems.length > 0 ? "info" : "neutral"}>
                    {competitorItems.length} Competitor Listings Tracked
                  </Badge>
                </InlineStack>
              </InlineStack>

              <Divider />

              <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                <Select
                  label="Vendor"
                  options={vendorOptions}
                  value={vendorFilter}
                  onChange={setVendorFilter}
                />
                <Select
                  label="Margin Tier"
                  options={tierOptions}
                  value={tierFilter}
                  onChange={setTierFilter}
                />
                <Select
                  label="Product Sort"
                  options={sortOptions}
                  value={sortBy}
                  onChange={setSortBy}
                />
              </InlineGrid>
            </BlockStack>
          </Card>

          {/* Executive KPI Strip */}
          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" gap="200">
                  <Text as="span" variant="bodySm" tone="subdued" fontWeight="semibold">
                    Net Sales ({analytics?.rangeLabel || "Last 30 Days"})
                  </Text>
                  <Badge tone={(kpis.netSalesDeltaPercent || 0) >= 0 ? "success" : "critical"}>
                    {(kpis.netSalesDeltaPercent || 0) >= 0 ? "+" : ""}{kpis.netSalesDeltaPercent || 0}%
                  </Badge>
                </InlineStack>
                <Text as="p" variant="headingLg" fontWeight="bold">
                  {fmtMoney(kpis.netSales)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Gross: {fmtMoney(kpis.grossSales)} · Discounts: -{fmtMoney(kpis.discounts)}
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" gap="200">
                  <Text as="span" variant="bodySm" tone="subdued" fontWeight="semibold">
                    True Net Profit
                  </Text>
                  <Badge tone={(kpis.netProfitDeltaPercent || 0) >= 0 ? "success" : "critical"}>
                    {(kpis.netProfitDeltaPercent || 0) >= 0 ? "+" : ""}{kpis.netProfitDeltaPercent || 0}%
                  </Badge>
                </InlineStack>
                <Text
                  as="p"
                  variant="headingLg"
                  fontWeight="bold"
                  tone={(kpis.trueNetProfit || 0) >= 0 ? "success" : "critical"}
                >
                  {fmtMoney(kpis.trueNetProfit)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Net Margin: <strong>{kpis.netMarginPercent || 0}%</strong> · {fmtMoney(kpis.avgProfitPerUnit)}/unit
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" gap="200">
                  <Text as="span" variant="bodySm" tone="subdued" fontWeight="semibold">
                    Total Costs &amp; Leakage
                  </Text>
                  <Badge tone="warning">MER {kpis.merPercent || 0}%</Badge>
                </InlineStack>
                <Text as="p" variant="headingLg" fontWeight="bold">
                  {fmtMoney(kpis.totalLoadedCost)}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Hidden Leakage: {fmtMoney(kpis.hiddenLeakage)} · ROAS: {kpis.roas || 0}x
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" gap="200">
                  <Text as="span" variant="bodySm" tone="subdued" fontWeight="semibold">
                    Inventory Capital &amp; GMROI
                  </Text>
                  <Badge tone={(kpis.gmroi || 0) >= 2 ? "success" : "warning"}>
                    {kpis.gmroi || 0}x GMROI
                  </Badge>
                </InlineStack>
                <Text as="p" variant="headingLg" fontWeight="bold">
                  {fmtMoney(kpis.totalInventoryValue)}
                </Text>
                <Text
                  as="span"
                  variant="bodyXs"
                  tone={(kpis.trappedCapital || 0) > 0 ? "critical" : "subdued"}
                >
                  Trapped in Low-Margin SKUs: {fmtMoney(kpis.trappedCapital)}
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Trend Chart + 6-Item Cost Waterfall */}
          <InlineGrid columns={{ xs: 1, lg: "2fr 1fr" }} gap="400">
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <BlockStack gap="050">
                    <Text as="h2" variant="headingMd">
                      Revenue, Costs &amp; True Net Profit Trend
                    </Text>
                    <Text as="p" variant="bodyXs" tone="subdued">
                      {analytics?.rangeLabel || "Last 30 Days"} across {kpis.productCount || 0} active SKUs ({(kpis.totalUnitsSold || 0).toLocaleString("en-US")} units)
                    </Text>
                  </BlockStack>
                  <ButtonGroup variant="segmented">
                    <Button
                      size="slim"
                      pressed={metricView === "all"}
                      onClick={() => setMetricView("all")}
                    >
                      Sales vs Costs
                    </Button>
                    <Button
                      size="slim"
                      pressed={metricView === "profit"}
                      onClick={() => setMetricView("profit")}
                    >
                      Net Profit Only
                    </Button>
                  </ButtonGroup>
                </InlineStack>
                <TrendChart series={trendSeries} metricView={metricView} />
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    6-Item Cost Waterfall
                  </Text>
                  <Badge tone="info">% of Gross</Badge>
                </InlineStack>
                <Text as="p" variant="bodyXs" tone="subdued">
                  How Gross Revenue converts into True Net Profit
                </Text>
                <BlockStack gap="250">
                  {waterfall.map((item) => {
                    const isNet = item.key === "netProfit";
                    const isGross = item.key === "grossSales";
                    const tone = isGross
                      ? "success"
                      : isNet
                        ? item.amount >= 0
                          ? "success"
                          : "critical"
                        : "primary";
                    const widthPct = Math.min(100, Math.max(0, Math.abs(item.percent)));
                    return (
                      <BlockStack key={item.key} gap="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <Text
                            as="span"
                            variant="bodyXs"
                            fontWeight={isNet || isGross ? "bold" : "medium"}
                          >
                            {item.label}
                          </Text>
                          <Text
                            as="span"
                            variant="bodyXs"
                            fontWeight={isNet || isGross ? "bold" : "semibold"}
                            tone={isNet ? (item.amount >= 0 ? "success" : "critical") : "subdued"}
                          >
                            {item.type === "deduction" ? "-" : ""}
                            {fmtMoney(item.amount)} ({item.percent}%)
                          </Text>
                        </InlineStack>
                        <ProgressBar progress={widthPct} size="small" tone={tone} />
                      </BlockStack>
                    );
                  })}
                </BlockStack>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Margin Health Distribution + Actionable Alerts */}
          <InlineGrid columns={{ xs: 1, lg: "3fr 2fr" }} gap="400">
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <BlockStack gap="050">
                    <Text as="h2" variant="headingMd">
                      Catalog Margin Health Distribution
                    </Text>
                    <Text as="p" variant="bodyXs" tone="subdued">
                      Click any tier card to filter the SKU matrix below
                    </Text>
                  </BlockStack>
                  {tierFilter !== "all" && (
                    <Button variant="plain" size="slim" onClick={() => setTierFilter("all")}>
                      Clear filter
                    </Button>
                  )}
                </InlineStack>

                <InlineGrid columns={{ xs: 2, sm: 4 }} gap="250">
                  {[
                    { key: "healthy", label: "Healthy", sub: ">= 25%", tone: "success" },
                    { key: "moderate", label: "Moderate", sub: "10% - 25%", tone: "info" },
                    { key: "at_risk", label: "At-Risk", sub: "0% - 10%", tone: "warning" },
                    { key: "loss", label: "Losing", sub: "< 0%", tone: "critical" },
                  ].map((t) => {
                    const stat = healthDistribution[t.key] || { count: 0, netProfit: 0 };
                    const isSelected = tierFilter === t.key;
                    const sharePct = totalTierCount > 0 ? Math.round((stat.count / totalTierCount) * 100) : 0;
                    return (
                      <Box
                        key={t.key}
                        padding="250"
                        borderRadius="200"
                        borderWidth={isSelected ? "050" : "025"}
                        borderColor={isSelected ? "border-emphasis" : "border"}
                        background={isSelected ? "bg-surface-info" : "bg-surface"}
                      >
                        <BlockStack gap="150">
                          <Badge tone={t.tone}>{t.label}</Badge>
                          <Text as="p" variant="headingMd" fontWeight="bold">
                            {stat.count} SKUs
                          </Text>
                          <Text as="span" variant="bodyXs" tone="subdued">
                            {t.sub} ({sharePct}%)
                          </Text>
                          <Text as="span" variant="bodyXs" fontWeight="semibold">
                            {fmtMoney(stat.netProfit)}
                          </Text>
                          <Button
                            variant="plain"
                            size="slim"
                            onClick={() => setTierFilter(isSelected ? "all" : t.key)}
                          >
                            {isSelected ? "Selected" : "Filter"}
                          </Button>
                        </BlockStack>
                      </Box>
                    );
                  })}
                </InlineGrid>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">
                    Actionable Profit Alerts
                  </Text>
                </InlineStack>
                <BlockStack gap="250">
                  {alerts.map((alert) => (
                    <Box key={alert.id} background="bg-surface-secondary" padding="300" borderRadius="200">
                      <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                        <BlockStack gap="050">
                          <Text as="span" variant="bodySm" fontWeight="semibold">
                            {alert.title}
                          </Text>
                          <Text as="span" variant="bodyXs" tone="subdued">
                            {alert.description}
                          </Text>
                        </BlockStack>
                        <Button size="slim" onClick={() => go(alert.route)}>
                          {alert.actionLabel}
                        </Button>
                      </InlineStack>
                    </Box>
                  ))}
                </BlockStack>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Product Profitability & Margin Matrix */}
          <Card padding="0">
            <Box padding="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="050">
                  <Text as="h2" variant="headingMd">
                    Product Profitability &amp; Margin Matrix
                  </Text>
                  <Text as="p" variant="bodyXs" tone="subdued">
                    Showing only products actively worked on in MarginPilot AI across your store &amp; tracked competitors
                  </Text>
                </BlockStack>

                <InlineStack gap="200" blockAlign="center" wrap>
                  <ButtonGroup variant="segmented">
                    {[
                      { id: "both", label: `Both (${visibleProducts.length + visibleCompetitors.length})` },
                      { id: "own", label: `Own Store (${visibleProducts.length})` },
                      { id: "competitor", label: `Competitor (${visibleCompetitors.length})` },
                    ].map((tab) => (
                      <Button
                        key={tab.id}
                        size="slim"
                        pressed={matrixSection === tab.id}
                        onClick={() => setMatrixSection(tab.id)}
                      >
                        {tab.label}
                      </Button>
                    ))}
                  </ButtonGroup>

                  <Box minWidth="240px">
                    <TextField
                      label="Search products"
                      labelHidden
                      placeholder="Search product, variant, SKU, or store..."
                      value={searchQuery}
                      onChange={setSearchQuery}
                      prefix={<SearchIcon />}
                      autoComplete="off"
                      clearButton
                      onClearButtonClick={() => setSearchQuery("")}
                    />
                  </Box>
                </InlineStack>
              </InlineStack>
            </Box>

            {/* Section 1: Merchant Own Store Products */}
            {(matrixSection === "both" || matrixSection === "own") && (
              <BlockStack gap="0">
                <Divider />
                <Box background="bg-surface-secondary" paddingBlock="250" paddingInline="400">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                    <InlineStack gap="200" blockAlign="center">
                      <Text as="span" variant="bodySm" fontWeight="bold">
                        Merchant Own Store Product Analytics
                      </Text>
                      <Badge tone="success">{visibleProducts.length} Active in App</Badge>
                    </InlineStack>
                    <Button variant="plain" size="slim" onClick={() => go("/app/profit-calculator")}>
                      Manage in AI Profit Calculator
                    </Button>
                  </InlineStack>
                </Box>
                <Divider />

                {visibleProducts.length === 0 ? (
                  <Box padding="600">
                    <EmptyState heading="No Merchant Own Store products worked on yet" image="">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Open AI Profit Calculator to analyze and save your first product.
                      </Text>
                    </EmptyState>
                  </Box>
                ) : (
                  <IndexTable
                    resourceName={{ singular: "product", plural: "products" }}
                    itemCount={visibleProducts.length}
                    selectable={false}
                    headings={[
                      { title: "Product" },
                      { title: "Units", alignment: "end" },
                      { title: "Net Sales", alignment: "end" },
                      { title: "Loaded Cost", alignment: "end" },
                      { title: "Net Profit", alignment: "end" },
                      { title: "Margin" },
                      { title: "Stock", alignment: "end" },
                      { title: "Action" },
                    ]}
                  >
                    {visibleProducts.map((p, idx) => {
                      const hasVariant = Boolean(p.variantTitle && p.variantTitle !== "Default Title");
                      const tierTone =
                        p.marginTier === "healthy"
                          ? "success"
                          : p.marginTier === "moderate"
                            ? "info"
                            : p.marginTier === "at_risk"
                              ? "warning"
                              : "critical";
                      return (
                        <IndexTable.Row
                          id={`own-${p.productId}-${p.variantId || idx}`}
                          key={`own-${p.productId}-${p.variantId || idx}`}
                          position={idx}
                        >
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <InlineStack gap="200" blockAlign="center" wrap>
                                <Text as="span" variant="bodySm" fontWeight="semibold">
                                  {p.title}
                                </Text>
                                {hasVariant && <Badge tone="info">Variant: {p.variantTitle}</Badge>}
                              </InlineStack>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                {p.sku} · {p.vendor}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {p.unitsSold.toLocaleString("en-US")}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {fmtMoney(p.netSales)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" tone="subdued" alignment="end" numeric>
                              {fmtMoney(p.totalLoadedCost)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text
                              as="span"
                              variant="bodySm"
                              fontWeight="bold"
                              tone={p.netProfit >= 0 ? "success" : "critical"}
                              alignment="end"
                              numeric
                            >
                              {fmtMoney(p.netProfit)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <InlineStack gap="150" blockAlign="center">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                {p.netMarginPercent}%
                              </Text>
                              <Badge tone={tierTone}>
                                {p.marginTier === "healthy"
                                  ? "Healthy"
                                  : p.marginTier === "moderate"
                                    ? "Moderate"
                                    : p.marginTier === "at_risk"
                                      ? "At-Risk"
                                      : "Loss"}
                              </Badge>
                            </InlineStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {p.inventoryQuantity}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Button
                              size="slim"
                              onClick={() =>
                                go(
                                  p.marginTier === "loss" || p.marginTier === "at_risk"
                                    ? "/app/smart-pricing-advisor"
                                    : "/app/profit-calculator"
                                )
                              }
                            >
                              {p.marginTier === "loss" || p.marginTier === "at_risk" ? "Optimize Price" : "Inspect"}
                            </Button>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      );
                    })}
                  </IndexTable>
                )}
              </BlockStack>
            )}

            {/* Section 2: Competitor Store Products */}
            {(matrixSection === "both" || matrixSection === "competitor") && (
              <BlockStack gap="0">
                <Divider />
                <Box background="bg-surface-secondary" paddingBlock="250" paddingInline="400">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                    <InlineStack gap="200" blockAlign="center" wrap>
                      <Text as="span" variant="bodySm" fontWeight="bold">
                        Competitor Store Product Analytics
                      </Text>
                      <Badge tone="info">{visibleCompetitors.length} Tracked Listings</Badge>
                      <Badge>{competitorAnalytics?.summary?.uniqueCompetitorStores || 0} Competitor Stores</Badge>
                    </InlineStack>
                    <Button variant="plain" size="slim" onClick={() => go("/app/competitor-price-intelligence")}>
                      Manage in Competitor Price Intelligence
                    </Button>
                  </InlineStack>
                </Box>
                <Divider />

                {visibleCompetitors.length === 0 ? (
                  <Box padding="600">
                    <EmptyState heading="No Competitor Store products tracked yet" image="">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Open Competitor Price Intelligence to track competitor store pricing and match-price margins.
                      </Text>
                    </EmptyState>
                  </Box>
                ) : (
                  <IndexTable
                    resourceName={{ singular: "listing", plural: "listings" }}
                    itemCount={visibleCompetitors.length}
                    selectable={false}
                    headings={[
                      { title: "Product" },
                      { title: "Competitor Store" },
                      { title: "Competitor Price", alignment: "end" },
                      { title: "Your Price", alignment: "end" },
                      { title: "Price Gap", alignment: "end" },
                      { title: "Match Margin" },
                      { title: "Stock" },
                      { title: "Action" },
                    ]}
                  >
                    {visibleCompetitors.map((c, idx) => {
                      const hasVariant = Boolean(c.variantTitle && c.variantTitle !== "Default Title");
                      const safetyTone =
                        c.safetyStatus === "safe_to_match"
                          ? "success"
                          : c.safetyStatus === "risk_low_margin"
                            ? "warning"
                            : "critical";
                      return (
                        <IndexTable.Row id={`comp-${c.id}`} key={`comp-${c.id}`} position={idx}>
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <InlineStack gap="200" blockAlign="center" wrap>
                                <Text as="span" variant="bodySm" fontWeight="semibold">
                                  {c.productTitle}
                                </Text>
                                {hasVariant && <Badge tone="info">Variant: {c.variantTitle}</Badge>}
                              </InlineStack>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                {c.sku || "Tracked SKU"}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <BlockStack gap="100">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                {c.competitorStore}
                              </Text>
                              <Badge
                                tone={
                                  c.position === "cheaper_than_us"
                                    ? "critical"
                                    : c.position === "pricier_than_us"
                                      ? "success"
                                      : "info"
                                }
                              >
                                {c.position === "cheaper_than_us"
                                  ? "Cheaper than us"
                                  : c.position === "pricier_than_us"
                                    ? "Pricier than us"
                                    : "At market"}
                              </Badge>
                            </BlockStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" fontWeight="semibold" alignment="end" numeric>
                              {fmtMoney(c.competitorLandedPrice)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" alignment="end" numeric>
                              {fmtMoney(c.myPrice)}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text
                              as="span"
                              variant="bodySm"
                              fontWeight="semibold"
                              tone={c.priceDiffDollar > 0 ? "critical" : "success"}
                              alignment="end"
                              numeric
                            >
                              {c.priceDiffDollar > 0 ? "+" : ""}
                              {fmtMoney(c.priceDiffDollar)} ({c.priceDiffPercent > 0 ? "+" : ""}
                              {c.priceDiffPercent}%)
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <InlineStack gap="150" blockAlign="center">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                {c.matchMarginPercent}%
                              </Text>
                              <Badge tone={safetyTone}>
                                {c.safetyStatus === "safe_to_match"
                                  ? "Safe to Match"
                                  : c.safetyStatus === "risk_low_margin"
                                    ? "Low Margin"
                                    : "Loss Risk"}
                              </Badge>
                            </InlineStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Badge tone={c.inStock ? "success" : "critical"}>
                              {c.inStock ? "In Stock" : "Out of Stock"}
                            </Badge>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Button size="slim" onClick={() => go("/app/competitor-price-intelligence")}>
                              Compare
                            </Button>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      );
                    })}
                  </IndexTable>
                )}
              </BlockStack>
            )}
          </Card>
        </BlockStack>
      </Box>
    </Page>
  );
}
