import { useState, useMemo, useEffect } from "react";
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
  TextField,
  Select,
  IndexTable,
  DataTable,
  Modal,
  ProgressBar,
  Divider,
  Tabs,
  Icon,
  Thumbnail,
  EmptyState,
} from "@shopify/polaris";
import {
  PackageIcon,
  AlertTriangleIcon,
  ShieldCheckMarkIcon,
  SearchIcon,
  CashDollarIcon,
  ChartLineIcon,
  AdjustIcon,
  RefreshIcon,
  PersonIcon,
  CalendarIcon,
  ExportIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

export default function SupplierCostTracker({ onNavigate }) {
  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [selectedTab, setSelectedTab] = useState(0); // 0 = Merchant Store, 1 = Competitor / Industry Benchmark
  const [simulatedInflationPct, setSimulatedInflationPct] = useState("0");
  const [selectedVendorFilter, setSelectedVendorFilter] = useState("all");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Compute Raw Catalog
  const rawCatalog = useMemo(() => [], []);

  // Apply Inflation Simulation and Math
  const analyzedCatalog = useMemo(() => {
    const simRate = parseFloat(simulatedInflationPct) || 0;

    return rawCatalog.map((item) => {
      const salePrice = Math.max(0.01, item.salePrice);
      const baselinePrevCost = item.previousCost;

      // Current cost after simulated inflation
      let effectiveCurrentCost = item.currentCost;
      if (simRate !== 0) {
        effectiveCurrentCost = Number((item.currentCost * (1 + simRate / 100)).toFixed(2));
      }

      const shippingCost = item.shippingCost || 6.5;
      const gatewayFee = item.gatewayFee || Number(((salePrice * 0.029) + 0.3).toFixed(2));
      const adSpendPerUnit = item.adSpendPerUnit || 12.0;
      const returnLoss = item.returnLoss || 0.75;
      const monthlyVolume = item.monthlyVolume || 100;

      // Cost Differences
      const costDiff = Number((effectiveCurrentCost - baselinePrevCost).toFixed(2));
      const costChangePercent = baselinePrevCost > 0 ? Number(((costDiff / baselinePrevCost) * 100).toFixed(1)) : 0;

      // Baseline Loaded Cost & Net Profit
      const prevLoadedCost = Number((baselinePrevCost + shippingCost + gatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const prevNetProfit = Number((salePrice - prevLoadedCost).toFixed(2));
      const prevNetMargin = salePrice > 0 ? Number(((prevNetProfit / salePrice) * 100).toFixed(1)) : 0;

      // Current Loaded Cost & Net Profit
      const currentLoadedCost = Number((effectiveCurrentCost + shippingCost + gatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const currentNetProfit = Number((salePrice - currentLoadedCost).toFixed(2));
      const currentNetMargin = salePrice > 0 ? Number(((currentNetProfit / salePrice) * 100).toFixed(1)) : 0;

      // Margin Drift & Profit Erosion
      const profitErodedPerUnit = Number((prevNetProfit - currentNetProfit).toFixed(2));
      const marginDriftPoints = Number((prevNetMargin - currentNetMargin).toFixed(1));
      const profitErosionPercent = prevNetProfit > 0 ? Math.min(999, Number(((profitErodedPerUnit / prevNetProfit) * 100).toFixed(1))) : 100;
      const monthlyProfitImpact = Number((profitErodedPerUnit * monthlyVolume).toFixed(2));

      // Compensated Selling Price (to restore baseline net margin %)
      const targetMarginRate = prevNetMargin > 0 ? prevNetMargin / 100 : 0.20;
      const gatewayRate = 0.029;
      const gatewayFixed = 0.30;
      const fixedOverheadWithoutGatewayRate = effectiveCurrentCost + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
      const denominator = 1 - gatewayRate - targetMarginRate;
      let suggestedCompensatedPrice;
      if (denominator > 0.05) {
        suggestedCompensatedPrice = Number((fixedOverheadWithoutGatewayRate / denominator).toFixed(2));
      } else {
        suggestedCompensatedPrice = Number((salePrice + costDiff).toFixed(2));
      }
      const suggestedPriceHike = Number((suggestedCompensatedPrice - salePrice).toFixed(2));

      // Status Classification
      let status = "STABLE";
      let statusLabel = "Stable / Optimal";
      let badgeTone = "success";
      let recommendation = "Supplier cost is stable. Margin intact.";

      if (costDiff > 0) {
        if (costChangePercent > 12 || currentNetProfit <= 0 || currentNetMargin < 5) {
          status = "CRITICAL_INFLATION";
          statusLabel = currentNetProfit <= 0 ? "Cash Loss Bleed" : "Critical Margin Squeeze";
          badgeTone = "critical";
          recommendation = `Cost spiked +${costChangePercent}%! Erases ${profitErosionPercent}% of net profit. Renegotiate MOQ or raise price to $${suggestedCompensatedPrice}.`;
        } else if (costChangePercent > 3 || currentNetMargin < 15) {
          status = "MODERATE_HIKE";
          statusLabel = "Moderate Cost Hike";
          badgeTone = "warning";
          recommendation = `Cost increased +$${costDiff} (+${costChangePercent}%). Margin compressed by ${marginDriftPoints} pts.`;
        }
      } else if (costDiff < 0) {
        status = "COST_REDUCED";
        statusLabel = "Cost Savings Achieved";
        badgeTone = "success";
        recommendation = `Unit COGS dropped by ${Math.abs(costChangePercent)}%! Margin expanded by +${Math.abs(marginDriftPoints)} pts.`;
      }

      return {
        ...item,
        currentCost: effectiveCurrentCost,
        previousCost: baselinePrevCost,
        costDiff,
        costChangePercent,
        prevLoadedCost,
        prevNetProfit,
        prevNetMargin,
        currentLoadedCost,
        currentNetProfit,
        currentNetMargin,
        profitErodedPerUnit,
        marginDriftPoints,
        profitErosionPercent,
        monthlyProfitImpact,
        suggestedCompensatedPrice,
        suggestedPriceHike,
        status,
        statusLabel,
        badgeTone,
        recommendation,
      };
    });
  }, [rawCatalog, simulatedInflationPct]);

  // Aggregate Portfolio KPIs
  const portfolioSummary = useMemo(() => {
    let baselineTotalCogs = 0;
    let currentTotalCogs = 0;
    let baselineTotalProfit = 0;
    let currentTotalProfit = 0;
    let stableCount = 0;
    let moderateCount = 0;
    let criticalCount = 0;

    analyzedCatalog.forEach((item) => {
      const vol = item.monthlyVolume || 100;
      baselineTotalCogs += item.previousCost * vol;
      currentTotalCogs += item.currentCost * vol;
      baselineTotalProfit += item.prevNetProfit * vol;
      currentTotalProfit += item.currentNetProfit * vol;

      if (item.status === "CRITICAL_INFLATION") criticalCount++;
      else if (item.status === "MODERATE_HIKE") moderateCount++;
      else stableCount++;
    });

    const totalCogsDiff = currentTotalCogs - baselineTotalCogs;
    const overallCogsInflationPercent = baselineTotalCogs > 0 ? (totalCogsDiff / baselineTotalCogs) * 100 : 0;
    const totalProfitLost = Math.max(0, baselineTotalProfit - currentTotalProfit);
    const overallMarginDrift = baselineTotalProfit > 0 ? (totalProfitLost / baselineTotalProfit) * 100 : 0;

    return {
      baselineTotalCogs,
      currentTotalCogs,
      totalCogsDiff,
      overallCogsInflationPercent,
      baselineTotalProfit,
      currentTotalProfit,
      totalProfitLost,
      overallMarginDrift,
      stableCount,
      moderateCount,
      criticalCount,
      totalCount: analyzedCatalog.length,
    };
  }, [analyzedCatalog]);

  // Filtered List
  const filteredCatalog = useMemo(() => {
    return analyzedCatalog.filter((item) => {
      const matchesSearch =
        item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.supplierName.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesVendor = selectedVendorFilter === "all" || item.supplierName === selectedVendorFilter;
      const matchesStatus = selectedStatusFilter === "all" || item.status === selectedStatusFilter;

      return matchesSearch && matchesVendor && matchesStatus;
    });
  }, [analyzedCatalog, searchQuery, selectedVendorFilter, selectedStatusFilter]);

  const vendorOptions = useMemo(() => {
    const vendors = Array.from(new Set(analyzedCatalog.map((item) => item.supplierName)));
    return [
      { label: "All Suppliers", value: "all" },
      ...vendors.map((v) => ({ label: v, value: v })),
    ];
  }, [analyzedCatalog]);

  const statusOptions = [
    { label: "All Cost Health Statuses", value: "all" },
    { label: `Stable / Optimal (${portfolioSummary.stableCount})`, value: "STABLE" },
    { label: `Moderate Hike (${portfolioSummary.moderateCount})`, value: "MODERATE_HIKE" },
    { label: `Critical Margin Squeeze (${portfolioSummary.criticalCount})`, value: "CRITICAL_INFLATION" },
  ];

  const handleExportCsv = () => {
    const csvRows = [
      ["Product", "SKU", "Supplier", "Previous Cost", "Current Cost", "Cost Change %", "Current Net Margin %", "Margin Drift Pts", "Status", "Suggested Compensated Price"],
      ...analyzedCatalog.map((item) => [
        `"${item.title.replace(/"/g, '""')}"`,
        item.sku,
        `"${item.supplierName.replace(/"/g, '""')}"`,
        item.previousCost.toFixed(2),
        item.currentCost.toFixed(2),
        `${item.costChangePercent}%`,
        `${item.currentNetMargin}%`,
        `${item.marginDriftPoints} pts`,
        item.status,
        item.suggestedCompensatedPrice.toFixed(2),
      ]),
    ];
    const blob = new Blob([csvRows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `MarginPilot-Supplier-Cost-Audit-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tabs = [
    {
      id: "merchant-supplier-costs",
      content: "Merchant Store Supplier Costs",
      accessibilityLabel: "Merchant Store Supplier Costs",
      panelID: "merchant-supplier-panel",
    },
    {
      id: "competitor-benchmarks",
      content: "Competitor & Industry Benchmarks",
      accessibilityLabel: "Competitor & Industry Benchmarks",
      panelID: "competitor-benchmarks-panel",
    },
  ];

  const stablePct = portfolioSummary.totalCount > 0
    ? Math.round((portfolioSummary.stableCount / portfolioSummary.totalCount) * 100)
    : 0;
  const moderatePct = portfolioSummary.totalCount > 0
    ? Math.round((portfolioSummary.moderateCount / portfolioSummary.totalCount) * 100)
    : 0;
  const criticalPct = portfolioSummary.totalCount > 0
    ? Math.round((portfolioSummary.criticalCount / portfolioSummary.totalCount) * 100)
    : 0;

  return (
    <Page
      fullWidth
      title="Supplier Cost Tracker"
      subtitle="Track changes in supplier and product wholesale costs, audit historical price shifts, catch silent margin drift, and renegotiate vendor tiers."
      titleMetadata={<Badge tone="success">Wholesale Cost Auditing</Badge>}
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => {
          if (onNavigate) onNavigate("smart-pricing-advisor");
        },
      }}
      secondaryActions={[
        {
          content: "Export CSV",
          icon: ExportIcon,
          onAction: handleExportCsv,
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
        <PageLoadingState
          title="Loading Supplier Cost Tracker..."
          description="Auditing wholesale COGS revisions, vendor drift, and inflation impact."
        />
      ) : (
        <BlockStack gap="500">
          {/* Top 4 Metric KPI Summary Cards */}
          <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    TRACKED MONTHLY COGS POOL
                  </Text>
                  <Icon source={CashDollarIcon} tone="subdued" />
                </InlineStack>
                <Text as="p" variant="headingLg">
                  ${portfolioSummary.currentTotalCogs.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </Text>
                <Text
                  as="p"
                  variant="bodySm"
                  fontWeight="semibold"
                  tone={portfolioSummary.totalCogsDiff > 0 ? "critical" : "success"}
                >
                  {portfolioSummary.totalCogsDiff >= 0
                    ? `+$${portfolioSummary.totalCogsDiff.toLocaleString()}`
                    : `-$${Math.abs(portfolioSummary.totalCogsDiff).toLocaleString()}`}{" "}
                  ({portfolioSummary.overallCogsInflationPercent >= 0
                    ? `+${portfolioSummary.overallCogsInflationPercent.toFixed(1)}%`
                    : `${portfolioSummary.overallCogsInflationPercent.toFixed(1)}%`})
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    SILENT MARGIN DRIFT LOSS
                  </Text>
                  <Icon
                    source={ChartLineIcon}
                    tone={portfolioSummary.totalProfitLost > 0 ? "critical" : "success"}
                  />
                </InlineStack>
                <Text
                  as="p"
                  variant="headingLg"
                  tone={portfolioSummary.totalProfitLost > 0 ? "critical" : "success"}
                >
                  -${portfolioSummary.totalProfitLost.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </Text>
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="critical">
                  {portfolioSummary.overallMarginDrift.toFixed(1)}% Net Profit Eroded
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    CATALOG INFLATION STATUS
                  </Text>
                  <Icon
                    source={AlertTriangleIcon}
                    tone={portfolioSummary.criticalCount > 0 ? "critical" : "success"}
                  />
                </InlineStack>
                <Text
                  as="p"
                  variant="headingLg"
                  tone={portfolioSummary.criticalCount > 0 ? "critical" : "success"}
                >
                  {portfolioSummary.criticalCount} Critical Hike{portfolioSummary.criticalCount === 1 ? "" : "s"}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  {portfolioSummary.moderateCount} moderate • {portfolioSummary.stableCount} stable
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    SUPPLIERS REQUIRING ACTION
                  </Text>
                  <Icon
                    source={PersonIcon}
                    tone={portfolioSummary.criticalCount + portfolioSummary.moderateCount > 0 ? "caution" : "success"}
                  />
                </InlineStack>
                <Text
                  as="p"
                  variant="headingLg"
                  tone={portfolioSummary.criticalCount + portfolioSummary.moderateCount > 0 ? "caution" : "success"}
                >
                  {portfolioSummary.criticalCount + portfolioSummary.moderateCount} SKUs
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Trigger renegotiation or price update
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Inflation Simulation Toolbar */}
          <Card>
            <BlockStack gap="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <InlineStack gap="200" blockAlign="center" wrap>
                  <Icon source={AdjustIcon} tone="success" />
                  <Text as="h2" variant="headingMd">
                    Simulate Supplier Wholesale Cost Inflation
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    Model how raw material price spikes (+5%, +10%, +15%) or vendor tariff increases will impact your catalog take-home profit before signing new purchase orders.
                  </Text>
                </InlineStack>
                {simulatedInflationPct !== "0" && (
                  <Button
                    size="slim"
                    icon={RefreshIcon}
                    onClick={() => setSimulatedInflationPct("0")}
                  >
                    Reset Simulation
                  </Button>
                )}
              </InlineStack>

              <InlineStack gap="200" blockAlign="center" wrap>
                <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                  Quick Presets:
                </Text>
                {["0", "5", "10", "15", "20", "25"].map((pct) => {
                  const isSelected = simulatedInflationPct === pct;
                  return (
                    <Button
                      key={pct}
                      size="slim"
                      variant={isSelected ? "primary" : "secondary"}
                      onClick={() => setSimulatedInflationPct(pct)}
                    >
                      {pct === "0" ? "Current Baseline (0%)" : `+${pct}% Cost Hike`}
                    </Button>
                  );
                })}
              </InlineStack>

              <Divider />

              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <Text as="span" variant="bodySm" fontWeight="semibold">
                    Catalog Supplier Cost Health Breakdown
                  </Text>
                  <InlineStack gap="300" wrap>
                    <Badge tone="success">{`Stable: ${portfolioSummary.stableCount} (${stablePct}%)`}</Badge>
                    <Badge tone="warning">{`Moderate Hike: ${portfolioSummary.moderateCount} (${moderatePct}%)`}</Badge>
                    <Badge tone="critical">{`Critical Squeeze: ${portfolioSummary.criticalCount} (${criticalPct}%)`}</Badge>
                  </InlineStack>
                </InlineStack>
                <ProgressBar
                  progress={stablePct}
                  tone={portfolioSummary.criticalCount > 0 ? "critical" : "success"}
                  size="small"
                />
              </BlockStack>
            </BlockStack>
          </Card>

          {/* Critical Cost Hike Banner */}
          {portfolioSummary.criticalCount > 0 && (
            <Banner
              tone="critical"
              title={`Alert: ${portfolioSummary.criticalCount} Product${portfolioSummary.criticalCount > 1 ? "s" : ""} experiencing severe supplier cost creep!`}
            >
              <Text as="p" variant="bodyMd">
                Recent vendor price hikes have eroded baseline net margins below safe thresholds (sub-5% or outright negative cash flow).
                Fixed overhead costs do not adjust when suppliers increase prices. Use the{" "}
                <Text as="span" fontWeight="bold">Compensated Price</Text> recommendation or renegotiate MOQ volume tiers immediately.
              </Text>
            </Banner>
          )}

          {/* Navigation Tabs + Table Card */}
          <Card padding="0">
            <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab}>
              <Box padding="400">
                <BlockStack gap="400">
                  {/* Table Filters & Search */}
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <InlineStack gap="300" blockAlign="center" wrap>
                      <Box minWidth="240px">
                        <TextField
                          label="Search"
                          labelHidden
                          placeholder="Search product, SKU, vendor..."
                          value={searchQuery}
                          onChange={setSearchQuery}
                          prefix={<Icon source={SearchIcon} />}
                          clearButton
                          onClearButtonClick={() => setSearchQuery("")}
                          autoComplete="off"
                        />
                      </Box>
                      <Select
                        label="Supplier"
                        labelHidden
                        options={vendorOptions}
                        value={selectedVendorFilter}
                        onChange={setSelectedVendorFilter}
                      />
                      <Select
                        label="Status"
                        labelHidden
                        options={statusOptions}
                        value={selectedStatusFilter}
                        onChange={setSelectedStatusFilter}
                      />
                    </InlineStack>
                    <Text as="span" variant="bodySm" tone="subdued">
                      Showing {filteredCatalog.length} of {analyzedCatalog.length} tracked products
                    </Text>
                  </InlineStack>

                  {/* Main Table */}
                  {filteredCatalog.length === 0 ? (
                    <EmptyState
                      heading="No products matched your filters"
                      image=""
                    >
                      <Text as="p" variant="bodyMd" tone="subdued">
                        No products matched your search or filter criteria. Try clearing your filters.
                      </Text>
                    </EmptyState>
                  ) : (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={filteredCatalog.length}
                      selectable={false}
                      headings={[
                        { title: "Product & Vendor" },
                        { title: "Supplier Cost Shift", alignment: "end" },
                        { title: "Retail & Loaded Cost", alignment: "end" },
                        { title: "Net Margin Impact", alignment: "end" },
                        { title: "Compensated Price", alignment: "end" },
                        { title: "Status", alignment: "center" },
                        { title: "Actions", alignment: "center" },
                      ]}
                    >
                      {filteredCatalog.map((item, idx) => (
                        <IndexTable.Row
                          id={item.productId || String(idx)}
                          key={item.productId || idx}
                          position={idx}
                        >
                          <IndexTable.Cell>
                            <InlineStack gap="300" blockAlign="center" wrap={false}>
                              {item.imageUrl ? (
                                <Thumbnail source={item.imageUrl} alt={item.title} size="small" />
                              ) : (
                                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                  <Icon source={PackageIcon} tone="subdued" />
                                </Box>
                              )}
                              <BlockStack gap="050">
                                <Text as="span" variant="bodyMd" fontWeight="semibold">
                                  {item.title}
                                </Text>
                                <Text as="span" variant="bodySm" tone="subdued">
                                  SKU: {item.sku} • {item.supplierName} (MOQ: {item.minimumOrderQty})
                                </Text>
                              </BlockStack>
                            </InlineStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050" inlineAlign="end">
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                <Text as="span" tone="subdued" textDecorationLine="line-through">
                                  ${item.previousCost.toFixed(2)}
                                </Text>{" "}
                                → ${item.currentCost.toFixed(2)}
                              </Text>
                              <Text
                                as="span"
                                variant="bodySm"
                                fontWeight="semibold"
                                tone={item.costDiff > 0 ? "critical" : item.costDiff < 0 ? "success" : "subdued"}
                              >
                                {item.costDiff >= 0
                                  ? `+$${item.costDiff.toFixed(2)}`
                                  : `-$${Math.abs(item.costDiff).toFixed(2)}`}{" "}
                                ({item.costChangePercent >= 0 ? `+${item.costChangePercent}%` : `${item.costChangePercent}%`})
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050" inlineAlign="end">
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                Retail: ${item.salePrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Loaded: ${item.currentLoadedCost.toFixed(2)}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050" inlineAlign="end">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="bold"
                                tone={
                                  item.currentNetProfit > 0
                                    ? item.currentNetMargin > 15
                                      ? "success"
                                      : "caution"
                                    : "critical"
                                }
                              >
                                ${item.currentNetProfit.toFixed(2)} ({item.currentNetMargin}%)
                              </Text>
                              <Text as="span" variant="bodySm" tone="critical">
                                Drift: -{item.marginDriftPoints} pts (-{item.profitErosionPercent}%)
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050" inlineAlign="end">
                              <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                                ${item.suggestedCompensatedPrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Raise +${item.suggestedPriceHike.toFixed(2)} to protect
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <InlineStack align="center">
                              <Badge tone={item.badgeTone}>{item.statusLabel}</Badge>
                            </InlineStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <InlineStack gap="200" align="center" wrap={false}>
                              <Button
                                size="slim"
                                onClick={() => setActiveModalProduct(item)}
                              >
                                Cost Waterfall
                              </Button>
                              <Button
                                size="slim"
                                variant="primary"
                                onClick={() => {
                                  if (onNavigate) onNavigate("smart-pricing-advisor");
                                }}
                              >
                                Advisor
                              </Button>
                            </InlineStack>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      ))}
                    </IndexTable>
                  )}
                </BlockStack>
              </Box>
            </Tabs>
          </Card>

          {/* Cost Waterfall Breakdown Modal */}
          <Modal
            open={Boolean(activeModalProduct)}
            onClose={() => setActiveModalProduct(null)}
            title={activeModalProduct ? `${activeModalProduct.title} - Supplier Cost Waterfall` : "Supplier Cost Waterfall"}
            size="large"
            primaryAction={{
              content: "Apply in Smart Pricing Advisor",
              icon: ShieldCheckMarkIcon,
              onAction: () => {
                setActiveModalProduct(null);
                if (onNavigate) onNavigate("smart-pricing-advisor");
              },
            }}
            secondaryActions={[
              {
                content: "Close",
                onAction: () => setActiveModalProduct(null),
              },
            ]}
          >
            {activeModalProduct && (
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                <BlockStack gap="400">
                  <InlineStack gap="200" blockAlign="center" wrap>
                    <Badge tone="success">Supplier Cost Waterfall</Badge>
                    <Text as="span" variant="bodySm" tone="subdued">
                      SKU: {activeModalProduct.sku} • Supplier: {activeModalProduct.supplierName}
                    </Text>
                  </InlineStack>

                  <BlockStack gap="200">
                    <Text as="h3" variant="headingSm">
                      Where the Profit Actually Goes (Cost Waterfall Breakdown)
                    </Text>
                    <DataTable
                      columnContentTypes={["text", "numeric", "numeric", "text"]}
                      headings={["Cost Component", "Prior Baseline", "After Supplier Hike", "Impact"]}
                      rows={[
                        [
                          <Text key="sp" as="span" fontWeight="semibold">1. Selling Price</Text>,
                          `$${activeModalProduct.salePrice.toFixed(2)}`,
                          `$${activeModalProduct.salePrice.toFixed(2)}`,
                          "Unchanged",
                        ],
                        [
                          <Text key="cogs" as="span" fontWeight="bold">2. Supplier COGS</Text>,
                          `$${activeModalProduct.previousCost.toFixed(2)}`,
                          <Text key="cogs-cur" as="span" fontWeight="bold" tone="critical">
                            ${activeModalProduct.currentCost.toFixed(2)}
                          </Text>,
                          <Text key="cogs-imp" as="span" fontWeight="semibold" tone="critical">
                            {activeModalProduct.costChangePercent >= 0 ? `+${activeModalProduct.costChangePercent}%` : `${activeModalProduct.costChangePercent}%`} ({activeModalProduct.costDiff >= 0 ? `+$${activeModalProduct.costDiff.toFixed(2)}` : `-$${Math.abs(activeModalProduct.costDiff).toFixed(2)}`})
                          </Text>,
                        ],
                        [
                          "3. Shipping & Packaging",
                          `$${activeModalProduct.shippingCost.toFixed(2)}`,
                          `$${activeModalProduct.shippingCost.toFixed(2)}`,
                          "Fixed carrier fee",
                        ],
                        [
                          "4. Payment Gateway (2.9% + $0.30)",
                          `$${activeModalProduct.gatewayFee.toFixed(2)}`,
                          `$${activeModalProduct.gatewayFee.toFixed(2)}`,
                          "Processing fee",
                        ],
                        [
                          "5. Ad Spend / CAC Allocation",
                          `$${activeModalProduct.adSpendPerUnit.toFixed(2)}`,
                          `$${activeModalProduct.adSpendPerUnit.toFixed(2)}`,
                          "Fixed acquisition",
                        ],
                        [
                          "6. Amortized Return Loss",
                          `$${activeModalProduct.returnLoss.toFixed(2)}`,
                          `$${activeModalProduct.returnLoss.toFixed(2)}`,
                          "Return allowance",
                        ],
                        [
                          <Text key="net" as="span" fontWeight="bold">Net Unit Profit Take-Home</Text>,
                          <Text key="net-prev" as="span" fontWeight="bold" tone="success">
                            ${activeModalProduct.prevNetProfit.toFixed(2)} ({activeModalProduct.prevNetMargin}%)
                          </Text>,
                          <Text
                            key="net-cur"
                            as="span"
                            fontWeight="bold"
                            tone={
                              activeModalProduct.currentNetProfit > 0
                                ? activeModalProduct.currentNetMargin > 15
                                  ? "success"
                                  : "caution"
                                : "critical"
                            }
                          >
                            ${activeModalProduct.currentNetProfit.toFixed(2)} ({activeModalProduct.currentNetMargin}%)
                          </Text>,
                          <Text key="net-ero" as="span" fontWeight="bold" tone="critical">
                            -{activeModalProduct.profitErosionPercent}% profit erased
                          </Text>,
                        ],
                      ]}
                    />
                  </BlockStack>

                  <Banner tone={activeModalProduct.badgeTone} title={`${activeModalProduct.statusLabel}: ${activeModalProduct.recommendation}`}>
                    <Text as="p" variant="bodySm">
                      <Text as="span" fontWeight="bold">Compensated Retail Price:</Text> Raise selling price to{" "}
                      <Text as="span" fontWeight="bold">${activeModalProduct.suggestedCompensatedPrice.toFixed(2)}</Text> (+${activeModalProduct.suggestedPriceHike.toFixed(2)}) to maintain your target {activeModalProduct.prevNetMargin}% net margin.
                    </Text>
                  </Banner>

                  <BlockStack gap="200">
                    <Text as="h3" variant="headingSm">
                      Historical Supplier Price Revision Log
                    </Text>
                    {activeModalProduct.history && activeModalProduct.history.length > 0 ? (
                      <BlockStack gap="200">
                        {activeModalProduct.history.map((h, idx) => (
                          <Box key={idx} background="bg-surface-secondary" padding="300" borderRadius="200">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <InlineStack gap="200" blockAlign="center">
                                <Icon source={CalendarIcon} tone="subdued" />
                                <Text as="span" variant="bodySm">
                                  <Text as="span" fontWeight="bold">{h.date}:</Text>{" "}
                                  <Text as="span" tone="subdued">{h.note}</Text>
                                </Text>
                              </InlineStack>
                              <Text as="span" variant="bodySm" fontWeight="bold">
                                ${h.cost.toFixed(2)}
                              </Text>
                            </InlineStack>
                          </Box>
                        ))}
                      </BlockStack>
                    ) : (
                      <Text as="p" variant="bodySm" tone="subdued">
                        No prior revisions logged.
                      </Text>
                    )}
                  </BlockStack>
                </BlockStack>
                </Box>
              </Modal.Section>
            )}
          </Modal>
        </BlockStack>
      )}
      </Box>
    </Page>
  );
}
