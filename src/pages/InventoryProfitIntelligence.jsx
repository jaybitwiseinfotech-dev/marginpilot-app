import { useState, useMemo, useEffect } from "react";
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
  Tabs,
  EmptyState,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  StoreIcon,
  AlertTriangleIcon,
  ExportIcon,
  AdjustIcon,
  ShieldCheckMarkIcon,
  StarIcon,
  CashDollarIcon,
  StopCircleIcon,
  OrganizationIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

export default function InventoryProfitIntelligence({ onNavigate }) {
  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [selectedTab, setSelectedTab] = useState(0); // 0 = Merchant Store, 1 = Industry Turnover Benchmark
  const [clearanceDiscountPct, setClearanceDiscountPct] = useState("15");
  const [selectedQuadrantFilter, setSelectedQuadrantFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  const tabs = [
    {
      id: "merchant-inventory-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={StoreIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Merchant Store Inventory Profit
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Merchant Store Inventory Profit",
      panelID: "merchant-inventory-panel",
    },
    {
      id: "competitor-inventory-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={OrganizationIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Industry Turnover Benchmarks
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Industry Turnover Benchmarks",
      panelID: "competitor-inventory-panel",
    },
  ];

  // Raw Catalog Extraction
  const rawCatalog = useMemo(() => [], []);

  // Compute Inventory Math, GMROI, and 4-Quadrant Matrix
  const analyzedCatalog = useMemo(() => {
    const clearanceDiscRate = (parseFloat(clearanceDiscountPct) || 15) / 100;

    return rawCatalog.map((item) => {
      const salePrice = Math.max(0.01, item.salePrice);
      const cogs = item.cogs || 15;
      const stockOnHand = item.stockOnHand || 100;
      const monthlyVolume = item.monthlyVolume || 80;
      const dailyVelocity = Math.max(0.1, Number((monthlyVolume / 30).toFixed(2)));
      const shippingCost = item.shippingCost || 6.5;
      const gatewayRate = 0.029;
      const gatewayFixed = 0.3;
      const gatewayFee = item.gatewayFee || Number(((salePrice * gatewayRate) + gatewayFixed).toFixed(2));
      const adSpendPerUnit = item.adSpendPerUnit || 12.0;
      const returnLoss = item.returnLoss || 0.75;

      const unitLoadedCost = Number((cogs + shippingCost + gatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const unitNetProfit = Number((salePrice - unitLoadedCost).toFixed(2));
      const netMarginPercent = salePrice > 0 ? Number(((unitNetProfit / salePrice) * 100).toFixed(1)) : 0;

      const trappedWholesaleCapital = Number((stockOnHand * cogs).toFixed(2));
      const trappedLoadedCapital = Number((stockOnHand * unitLoadedCost).toFixed(2));
      const daysOfSupply = dailyVelocity > 0 ? Math.round(stockOnHand / dailyVelocity) : 999;

      const annualNetProfitDollars = Number((unitNetProfit * (monthlyVolume * 12)).toFixed(2));
      const gmroi =
        trappedWholesaleCapital > 0
          ? Number(((annualNetProfitDollars / trappedWholesaleCapital) * 100).toFixed(1))
          : 0;

      let quadrant = "CASH_COW";
      let quadrantLabel = "Cash Cow (Steady Profit)";
      let quadrantTone = "success";
      let recommendation = "Maintain baseline reorder buffer. Healthy turnover.";

      if (unitNetProfit <= 0 || netMarginPercent < 8) {
        if (daysOfSupply > 75) {
          quadrant = "TRAPPED_BLEEDER";
          quadrantLabel = "Trapped Capital Bleeder";
          quadrantTone = "critical";
          recommendation = `Capital Trap! $${trappedWholesaleCapital.toLocaleString()} frozen in ${stockOnHand} units with only ${netMarginPercent}% margin. Run clearance to unlock cash.`;
        } else {
          quadrant = "REPRICE_CANDIDATE";
          quadrantLabel = "Reprice Candidate (High Demand, Low Margin)";
          quadrantTone = "warning";
          recommendation = `High demand (${daysOfSupply} days supply) but leaving profit on table. Raise price in Smart Pricing Advisor to boost margin.`;
        }
      } else if (netMarginPercent >= 18 && daysOfSupply <= 70) {
        quadrant = "STAR_GENERATOR";
        quadrantLabel = "Star Generator (High Profit & Fast)";
        quadrantTone = "success";
        recommendation = `Top profit driver! Never stock out. Reallocate freed working capital here for highest GMROI (${gmroi}%).`;
      } else if (daysOfSupply > 120) {
        quadrant = "SLOW_ACCUMULATOR";
        quadrantLabel = "Slow Stock Accumulator";
        quadrantTone = "warning";
        recommendation = `Excess stock (${daysOfSupply} days of supply). Pause purchase orders to prevent inventory depreciation.`;
      }

      const clearancePrice = Number((salePrice * (1 - clearanceDiscRate)).toFixed(2));
      const clearanceGateway = Number(((clearancePrice * gatewayRate) + gatewayFixed).toFixed(2));
      const clearanceLoadedCost = Number((cogs + shippingCost + clearanceGateway + adSpendPerUnit + returnLoss).toFixed(2));
      const clearanceUnitProfit = Number((clearancePrice - clearanceLoadedCost).toFixed(2));
      const liberatedCashOnClearance = Number((clearancePrice * stockOnHand).toFixed(2));

      return {
        ...item,
        cogs,
        stockOnHand,
        dailyVelocity,
        daysOfSupply,
        unitLoadedCost,
        unitNetProfit,
        netMarginPercent,
        trappedWholesaleCapital,
        trappedLoadedCapital,
        annualNetProfitDollars,
        gmroi,
        quadrant,
        quadrantLabel,
        quadrantTone,
        recommendation,
        clearancePrice,
        clearanceUnitProfit,
        liberatedCashOnClearance,
        shippingCost,
        gatewayFee,
        adSpendPerUnit,
        returnLoss,
      };
    });
  }, [rawCatalog, clearanceDiscountPct]);

  // Aggregate Portfolio KPIs
  const portfolioSummary = useMemo(() => {
    let totalStockOnHand = 0;
    let totalTrappedWholesaleCapital = 0;
    let totalTrappedLoadedCapital = 0;
    let totalAnnualProfit = 0;

    let trappedBleederCapital = 0;
    let starGeneratorCapital = 0;
    let starCount = 0;
    let cowCount = 0;
    let repriceCount = 0;
    let bleederCount = 0;

    analyzedCatalog.forEach((item) => {
      totalStockOnHand += item.stockOnHand;
      totalTrappedWholesaleCapital += item.trappedWholesaleCapital;
      totalTrappedLoadedCapital += item.trappedLoadedCapital;
      totalAnnualProfit += item.annualNetProfitDollars;

      if (item.quadrant === "TRAPPED_BLEEDER" || item.quadrant === "SLOW_ACCUMULATOR") {
        trappedBleederCapital += item.trappedWholesaleCapital;
        bleederCount++;
      } else if (item.quadrant === "STAR_GENERATOR") {
        starGeneratorCapital += item.trappedWholesaleCapital;
        starCount++;
      } else if (item.quadrant === "REPRICE_CANDIDATE") {
        repriceCount++;
      } else {
        cowCount++;
      }
    });

    const portfolioGmroi =
      totalTrappedWholesaleCapital > 0
        ? Number(((totalAnnualProfit / totalTrappedWholesaleCapital) * 100).toFixed(1))
        : 0;

    const trappedBleederPercent =
      totalTrappedWholesaleCapital > 0
        ? Number(((trappedBleederCapital / totalTrappedWholesaleCapital) * 100).toFixed(1))
        : 0;

    const monthlySavedProfit = totalAnnualProfit / 12;
    const quarterlySavedProfit = totalAnnualProfit / 4;
    const halfYearSavedProfit = totalAnnualProfit / 2;

    return {
      totalStockOnHand,
      totalTrappedWholesaleCapital,
      totalTrappedLoadedCapital,
      totalAnnualProfit,
      monthlySavedProfit,
      quarterlySavedProfit,
      halfYearSavedProfit,
      trappedBleederCapital,
      trappedBleederPercent,
      starGeneratorCapital,
      portfolioGmroi,
      starCount,
      cowCount,
      repriceCount,
      bleederCount,
      totalCount: analyzedCatalog.length,
    };
  }, [analyzedCatalog]);

  // Filtered List
  const filteredCatalog = useMemo(() => {
    return analyzedCatalog.filter((item) => {
      const matchesSearch =
        item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.vendor.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesQuadrant =
        selectedQuadrantFilter === "all" || item.quadrant === selectedQuadrantFilter;

      return matchesSearch && matchesQuadrant;
    });
  }, [analyzedCatalog, searchQuery, selectedQuadrantFilter]);

  const handleExportCsv = () => {
    const csvRows = [
      [
        "Product",
        "SKU",
        "Stock On Hand",
        "Trapped Wholesale Capital",
        "Net Margin %",
        "Days of Supply",
        "Annual Net Profit",
        "GMROI %",
        "Quadrant Status",
      ],
      ...analyzedCatalog.map((item) => [
        `"${item.title.replace(/"/g, '""')}"`,
        item.sku,
        item.stockOnHand,
        item.trappedWholesaleCapital.toFixed(2),
        `${item.netMarginPercent}%`,
        item.daysOfSupply,
        item.annualNetProfitDollars.toFixed(2),
        `${item.gmroi}%`,
        item.quadrant,
      ]),
    ];
    const blob = new Blob([csvRows.map((r) => r.join(",")).join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `MarginPilot-Inventory-Profit-Audit-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Page
      title="Inventory Profit Intelligence"
      subtitle="Connect inventory stock levels to true net profitability, highlight trapped working capital in low-ranking products, and calculate GMROI."
      compactTitle
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => onNavigate && onNavigate("smart-pricing-advisor"),
      }}
      secondaryActions={[
        {
          content: "Export Inventory Audit CSV",
          icon: ExportIcon,
          onAction: handleExportCsv,
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {!pageReady ? (
          <PageLoadingState
            title="Loading Inventory Profit Intelligence..."
            description="Analyzing trapped working capital, GMROI, and stock turnover profitability."
          />
        ) : (
          <>
            <BlockStack gap="400">
              {/* Top 4 KPI Metric Cards - Saved Profit Durations */}
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
                <Card>
                  <BlockStack gap="100">
                    <Text as="h3" variant="headingSm" tone="subdued">
                      30-Day Saved Profit
                    </Text>
                    <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.monthlySavedProfit >= 0 ? "success" : "critical"}>
                      ${portfolioSummary.monthlySavedProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      1-month net profit across {portfolioSummary.totalCount} SKUs
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="h3" variant="headingSm" tone="subdued">
                      90-Day Saved Profit
                    </Text>
                    <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.quarterlySavedProfit >= 0 ? "success" : "critical"}>
                      ${portfolioSummary.quarterlySavedProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      Quarterly (3-month) projected profit
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="h3" variant="headingSm" tone="subdued">
                      180-Day Saved Profit
                    </Text>
                    <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.halfYearSavedProfit >= 0 ? "success" : "critical"}>
                      ${portfolioSummary.halfYearSavedProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      Half-year (6-month) projected profit
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="h3" variant="headingSm" tone="subdued">
                      365-Day Saved Profit
                    </Text>
                    <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.totalAnnualProfit >= 0 ? "success" : "critical"}>
                      ${portfolioSummary.totalAnnualProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      Annual (12-month) net profit • {portfolioSummary.portfolioGmroi.toFixed(1)}% GMROI
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* Working Capital Liberation Simulator */}
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                    <InlineStack gap="200" blockAlign="center" wrap={false}>
                      <Icon source={AdjustIcon} tone="base" />
                      <Text as="h3" variant="headingMd" fontWeight="bold">
                        Working Capital Liberation Simulator
                      </Text>
                    </InlineStack>
                    <InlineStack gap="200" blockAlign="center" wrap>
                      <Text as="span" variant="bodySm" fontWeight="semibold">
                        Clearance Markdown:
                      </Text>
                      {["10", "15", "20", "25", "30"].map((pct) => (
                        <Button
                          key={pct}
                          size="slim"
                          variant={clearanceDiscountPct === pct ? "primary" : "secondary"}
                          onClick={() => setClearanceDiscountPct(pct)}
                        >
                          {pct}% Off
                        </Button>
                      ))}
                    </InlineStack>
                  </InlineStack>

                  <Text as="p" variant="bodySm" tone="subdued">
                    Model how running a strategic {clearanceDiscountPct}% clearance sale on your {portfolioSummary.bleederCount} Trapped Bleeders unlocks liquid cash to reinvest into top-earning Star Generators.
                  </Text>

                  <Box paddingBlockStart="200">
                    <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                      <Text as="span" variant="bodySm" fontWeight="semibold">
                        Inventory Capital Matrix Distribution:
                      </Text>
                      <InlineStack gap="300" blockAlign="center" wrap>
                        <InlineStack gap="100" blockAlign="center">
                          <Icon source={StarIcon} tone="success" />
                          <Text as="span" variant="bodySm" tone="success">
                            Star Generators: {portfolioSummary.starCount}
                          </Text>
                        </InlineStack>
                        <InlineStack gap="100" blockAlign="center">
                          <Icon source={CashDollarIcon} tone="primary" />
                          <Text as="span" variant="bodySm" tone="primary">
                            Cash Cows: {portfolioSummary.cowCount}
                          </Text>
                        </InlineStack>
                        <InlineStack gap="100" blockAlign="center">
                          <Icon source={AlertTriangleIcon} tone="caution" />
                          <Text as="span" variant="bodySm" tone="caution">
                            Reprice Candidates: {portfolioSummary.repriceCount}
                          </Text>
                        </InlineStack>
                        <InlineStack gap="100" blockAlign="center">
                          <Icon source={StopCircleIcon} tone="critical" />
                          <Text as="span" variant="bodySm" tone="critical">
                            Trapped Bleeders: {portfolioSummary.bleederCount}
                          </Text>
                        </InlineStack>
                      </InlineStack>
                    </InlineStack>
                    <Box paddingBlockStart="100">
                      <ProgressBar
                        progress={
                          portfolioSummary.totalCount > 0
                            ? Math.round((portfolioSummary.starCount / portfolioSummary.totalCount) * 100)
                            : 0
                        }
                        tone={portfolioSummary.bleederCount > 0 ? "critical" : "primary"}
                        size="small"
                      />
                    </Box>
                  </Box>
                </BlockStack>
              </Card>

              {/* Dual-Tab Navigation & Portfolio View Header */}
              <Card padding="0">
                <Box padding="400" borderBlockEndWidth="025" borderColor="border">
                  <BlockStack gap="150">
                    <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                      <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                        <Icon source={selectedTab === 0 ? StoreIcon : OrganizationIcon} tone="base" />
                        <Text as="h2" variant="headingMd" fontWeight="bold">
                          {selectedTab === 0
                            ? "Merchant Store Inventory Profit & Capital Overview"
                            : "Industry Turnover & GMROI Benchmarks"}
                        </Text>
                        <Badge tone={selectedTab === 0 ? "info" : "attention"}>
                          {`${portfolioSummary.totalCount} SKUs Analyzed`}
                        </Badge>
                      </InlineStack>
                      <InlineStack gap="200" blockAlign="center">
                        <Badge tone={portfolioSummary.portfolioGmroi > 120 ? "success" : "warning"}>
                          {`Portfolio GMROI: ${portfolioSummary.portfolioGmroi.toFixed(1)}%`}
                        </Badge>
                        <Badge tone={portfolioSummary.trappedBleederPercent > 25 ? "critical" : "info"}>
                          {`Frozen Capital: ${portfolioSummary.trappedBleederPercent.toFixed(1)}%`}
                        </Badge>
                      </InlineStack>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      {selectedTab === 0
                        ? "Live working capital audit - track trapped COGS, true net margin, and GMROI across your warehouse."
                        : "Compare your store's inventory turnover, days of supply, and GMROI against industry benchmark targets."}
                    </Text>
                  </BlockStack>
                </Box>
                <Tabs tabs={tabs} selected={selectedTab} onSelect={(index) => setSelectedTab(index)} fitted />
              </Card>

              {/* Critical Working Capital Trap Banner */}
              {portfolioSummary.trappedBleederCapital > 0 && (
                <Banner
                  title={`Working Capital Alert: $${portfolioSummary.trappedBleederCapital.toLocaleString()} is frozen in low-profit, slow-moving inventory!`}
                  tone="critical"
                >
                  <p>
                    You have {portfolioSummary.bleederCount} product{portfolioSummary.bleederCount > 1 ? "s" : ""} ranking at the bottom of profitability with over 90 days of supply sitting in your warehouse. Holding this stock incurs warehouse holding costs and ties up cash flow that could be funding reorders of your top-earning <strong>Star Generators</strong>.
                  </p>
                </Banner>
              )}

              {/* Filter, Search & IndexTable */}
              <Card>
                <BlockStack gap="300">
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <TextField
                      label="Search Products, SKUs, or Vendors"
                      value={searchQuery}
                      onChange={(val) => setSearchQuery(val)}
                      placeholder="Search..."
                      prefix={<Icon source={SearchIcon} />}
                      autoComplete="off"
                      clearButton
                      onClearButtonClick={() => setSearchQuery("")}
                    />
                    <Select
                      label="Filter by 4-Quadrant Stock Status"
                      options={[
                        { label: "All Inventory Statuses", value: "all" },
                        { label: "Star Generators (High Margin, Fast)", value: "STAR_GENERATOR" },
                        { label: "Cash Cows (Steady Turnover)", value: "CASH_COW" },
                        { label: "Reprice Candidates (High Demand, Low Margin)", value: "REPRICE_CANDIDATE" },
                        { label: "Trapped Bleeders (Dead Working Capital)", value: "TRAPPED_BLEEDER" },
                      ]}
                      value={selectedQuadrantFilter}
                      onChange={(val) => setSelectedQuadrantFilter(val)}
                    />
                  </InlineGrid>

                  {filteredCatalog.length > 0 ? (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={filteredCatalog.length}
                      headings={[
                        { title: "Product & Stock" },
                        { title: "Trapped Capital (COGS)" },
                        { title: "Unit Margin (After Cost)" },
                        { title: "Velocity & Supply" },
                        { title: "Annual Profit & GMROI" },
                        { title: "Inventory Quadrant" },
                        { title: "Actions" },
                      ]}
                      selectable={false}
                    >
                      {filteredCatalog.map((item, index) => (
                        <IndexTable.Row id={item.productId} key={item.productId} position={index}>
                          <IndexTable.Cell>
                            <InlineStack gap="300" blockAlign="center" wrap={false}>
                              <Thumbnail
                                source={item.imageUrl || ProductIcon}
                                alt={item.title}
                                size="small"
                              />
                              <BlockStack gap="050">
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  {item.title}
                                </Text>
                                <Text as="span" variant="bodySm" tone="subdued">
                                  SKU: {item.sku} • Stock: <strong>{item.stockOnHand} units</strong>
                                </Text>
                              </BlockStack>
                            </InlineStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="bold">
                                ${item.trappedWholesaleCapital.toLocaleString()}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Loaded: ${item.trappedLoadedCapital.toLocaleString()}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="bold"
                                tone={item.unitNetProfit > 0 ? (item.netMarginPercent > 18 ? "success" : "caution") : "critical"}
                              >
                                ${item.unitNetProfit.toFixed(2)} ({item.netMarginPercent}%)
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Retail: ${item.salePrice.toFixed(2)}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="semibold"
                                tone={item.daysOfSupply > 90 ? "critical" : "base"}
                              >
                                {item.daysOfSupply} Days of Supply
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                ~{item.dailyVelocity} units / day
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="bold"
                                tone={item.gmroi > 100 ? "success" : "critical"}
                              >
                                GMROI: {item.gmroi}%
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                ${item.annualNetProfitDollars.toLocaleString()} / year
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <InlineStack gap="100" blockAlign="center" wrap={false}>
                              <Icon
                                source={
                                  item.quadrant === "STAR_GENERATOR"
                                    ? StarIcon
                                    : item.quadrant === "CASH_COW"
                                      ? CashDollarIcon
                                      : item.quadrant === "REPRICE_CANDIDATE"
                                        ? AlertTriangleIcon
                                        : StopCircleIcon
                                }
                                tone={item.quadrantTone}
                              />
                              <Badge tone={item.quadrantTone}>{item.quadrantLabel}</Badge>
                            </InlineStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <InlineStack gap="150" wrap={false}>
                              <Button size="slim" onClick={() => setActiveModalProduct(item)}>
                                Cost Waterfall
                              </Button>
                              {item.quadrant === "REPRICE_CANDIDATE" ? (
                                <Button
                                  size="slim"
                                  icon={ShieldCheckMarkIcon}
                                  onClick={() => onNavigate && onNavigate("smart-pricing-advisor")}
                                >
                                  Reprice
                                </Button>
                              ) : item.quadrant === "TRAPPED_BLEEDER" ? (
                                <Button
                                  size="slim"
                                  tone="critical"
                                  onClick={() => onNavigate && onNavigate("discount-impact-analyzer")}
                                >
                                  Clearance
                                </Button>
                              ) : (
                                <Button
                                  size="slim"
                                  onClick={() => onNavigate && onNavigate("profitability-ranking")}
                                >
                                  Ranking
                                </Button>
                              )}
                            </InlineStack>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      ))}
                    </IndexTable>
                  ) : (
                    <EmptyState
                      heading="No products match the current filters"
                      action={{
                        content: "Reset filters",
                        onAction: () => {
                          setSearchQuery("");
                          setSelectedQuadrantFilter("all");
                        },
                      }}
                      image=""
                    >
                      <p>Try adjusting your search query or quadrant status filter.</p>
                    </EmptyState>
                  )}
                </BlockStack>
              </Card>

            </BlockStack>

            {/* Cost Waterfall & Capital Liberation Modal */}
            {activeModalProduct && (
              <Modal
                open={Boolean(activeModalProduct)}
                onClose={() => setActiveModalProduct(null)}
                title={`Inventory Profit Waterfall: ${activeModalProduct.title}`}
                primaryAction={{
                  content:
                    activeModalProduct.quadrant === "REPRICE_CANDIDATE"
                      ? "Reprice in Smart Pricing Advisor"
                      : "Simulate Clearance in Discount Analyzer",
                  onAction: () => {
                    const target =
                      activeModalProduct.quadrant === "REPRICE_CANDIDATE"
                        ? "smart-pricing-advisor"
                        : "discount-impact-analyzer";
                    setActiveModalProduct(null);
                    if (onNavigate) onNavigate(target);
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
                      <Banner tone={activeModalProduct.quadrantTone}>
                        <p>
                          <strong>{activeModalProduct.quadrantLabel}:</strong> {activeModalProduct.recommendation}
                        </p>
                      </Banner>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <InlineGrid columns={3} gap="200">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" tone="subdued">
                              Stock On Hand:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              {activeModalProduct.stockOnHand} units
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" tone="subdued">
                              Trapped Wholesale Capital:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">
                              ${activeModalProduct.trappedWholesaleCapital.toLocaleString()}
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" tone="subdued">
                              Days of Supply:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              {activeModalProduct.daysOfSupply} days
                            </Text>
                          </BlockStack>
                        </InlineGrid>
                      </Box>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="200">
                          <Text as="h4" variant="headingSm" fontWeight="bold">
                            Where the Profit Actually Goes (Waterfall):
                          </Text>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm" fontWeight="bold">
                              Cost Component
                            </Text>
                            <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">
                              Per Unit Amount
                            </Text>
                            <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">
                              Trapped in Stock ({activeModalProduct.stockOnHand} units)
                            </Text>
                          </InlineGrid>
                          <Divider />

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm">
                              1. Sale Price
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              ${activeModalProduct.salePrice.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              ${(activeModalProduct.salePrice * activeModalProduct.stockOnHand).toLocaleString()}
                            </Text>
                          </InlineGrid>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm" fontWeight="bold">
                              2. Supplier COGS
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end" fontWeight="bold" tone="critical">
                              -${activeModalProduct.cogs.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end" fontWeight="bold" tone="critical">
                              -${activeModalProduct.trappedWholesaleCapital.toLocaleString()}
                            </Text>
                          </InlineGrid>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm">
                              3. Freight &amp; Shipping
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${activeModalProduct.shippingCost.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${(activeModalProduct.shippingCost * activeModalProduct.stockOnHand).toLocaleString()}
                            </Text>
                          </InlineGrid>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm">
                              4. Payment Processing Fee
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${activeModalProduct.gatewayFee.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${(activeModalProduct.gatewayFee * activeModalProduct.stockOnHand).toLocaleString()}
                            </Text>
                          </InlineGrid>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm">
                              5. Advertising (CAC)
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${activeModalProduct.adSpendPerUnit.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${(activeModalProduct.adSpendPerUnit * activeModalProduct.stockOnHand).toLocaleString()}
                            </Text>
                          </InlineGrid>

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodySm">
                              6. Return Allowance
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${activeModalProduct.returnLoss.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" alignment="end">
                              -${(activeModalProduct.returnLoss * activeModalProduct.stockOnHand).toLocaleString()}
                            </Text>
                          </InlineGrid>
                          <Divider />

                          <InlineGrid columns={3} gap="200">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              Actual Net Profit
                            </Text>
                            <Text
                              as="span"
                              variant="bodyMd"
                              fontWeight="bold"
                              tone={activeModalProduct.unitNetProfit > 0 ? "success" : "critical"}
                              alignment="end"
                            >
                              ${activeModalProduct.unitNetProfit.toFixed(2)} ({activeModalProduct.netMarginPercent}%)
                            </Text>
                            <Text
                              as="span"
                              variant="bodyMd"
                              fontWeight="bold"
                              tone={activeModalProduct.unitNetProfit > 0 ? "success" : "critical"}
                              alignment="end"
                            >
                              ${(activeModalProduct.unitNetProfit * activeModalProduct.stockOnHand).toLocaleString()} total profit
                            </Text>
                          </InlineGrid>
                        </BlockStack>
                      </Box>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="100">
                          <Text as="h4" variant="headingSm" fontWeight="bold">
                            Working Capital Liberation Scenario ({clearanceDiscountPct}% Clearance):
                          </Text>
                          <Text as="p" variant="bodySm">
                            Clearance Selling Price: <strong>${activeModalProduct.clearancePrice.toFixed(2)}</strong> (Net profit: ${activeModalProduct.clearanceUnitProfit.toFixed(2)}/unit). Selling all {activeModalProduct.stockOnHand} units frees up <strong>${activeModalProduct.liberatedCashOnClearance.toLocaleString()} in liquid cash</strong> to reallocate to top-performing SKUs.
                          </Text>
                        </BlockStack>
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
