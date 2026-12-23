import { useState, useMemo, useEffect } from "react";
import {
  Page,
  Layout,
  Card,
  BlockStack,
  InlineStack,
  InlineGrid,
  Box,
  Text,
  Badge,
  Button,
  ButtonGroup,
  TextField,
  Tabs,
  Divider,
  Icon,
  Modal,
  DataTable,
  Scrollable,
  Pagination,
} from "@shopify/polaris";
import {
  CalendarIcon,
  ExportIcon,
  ShieldCheckMarkIcon,
  AlertTriangleIcon,
  SearchIcon,
  NotificationIcon,
  StarIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

export default function AutomatedProfitReports({ onNavigate }) {
  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Tab State: 0 = Store Performance Reports, 1 = Industry & Competitor Benchmark Reports
  const [selectedTab, setSelectedTab] = useState(0);

  // Cadence State: "daily" | "weekly" | "monthly"
  const [cadence, setCadence] = useState("weekly");
  const [activeModalStatement, setActiveModalStatement] = useState(false);
  const [selectedProductSearch, setSelectedProductSearch] = useState("");
  const ITEMS_PER_PAGE = 6;
  const [starDriversPage, setStarDriversPage] = useState(1);
  const [bleedersPage, setBleedersPage] = useState(1);

  const handleTabChange = (tabIndex) => {
    setSelectedTab(tabIndex);
    setStarDriversPage(1);
    setBleedersPage(1);
  };

  const handleCadenceChange = (newCadence) => {
    setCadence(newCadence);
    setStarDriversPage(1);
    setBleedersPage(1);
  };

  // Compile Period Report Math (Doc Section 3 Waterfall)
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

    const productBreakdown = [].map((p) => {
      const salePrice = p.salePrice;
      const cogs = isBenchmark ? Number((p.cogs * 1.05).toFixed(2)) : p.cogs;
      const shipping = p.shippingCost;
      const adSpend = p.adSpendPerUnit;
      const returnLoss = p.returnLoss;
      const monthlyVolume = p.monthlyVolume;

      const unitsSold = Math.max(1, Math.round((monthlyVolume / 30) * multiplier));
      const discountRate = isBenchmark ? 0.12 : 0.08;
      const grossSales = Number((salePrice * unitsSold).toFixed(2));
      const discountsSurrendered = Number((grossSales * discountRate).toFixed(2));
      const netSales = Number((grossSales - discountsSurrendered).toFixed(2));

      const totalProductCogs = Number((cogs * unitsSold).toFixed(2));
      const totalProductShipping = Number((shipping * unitsSold).toFixed(2));
      const gatewayFee = Number((netSales * 0.029 + unitsSold * 0.3).toFixed(2));
      const totalProductAdSpend = Number((adSpend * unitsSold).toFixed(2));
      const totalProductReturnLoss = Number((returnLoss * unitsSold).toFixed(2));

      const totalProductLoadedCost = Number(
        (
          totalProductCogs +
          totalProductShipping +
          gatewayFee +
          totalProductAdSpend +
          totalProductReturnLoss
        ).toFixed(2)
      );
      const netProfitTakeHome = Number((netSales - totalProductLoadedCost).toFixed(2));
      const netMarginPercent =
        netSales > 0 ? Number(((netProfitTakeHome / netSales) * 100).toFixed(1)) : 0;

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
        netProfitTakeHome,
        netMarginPercent,
      };
    });

    const netSalesRevenue = Number((totalGrossRevenue - totalDiscounts).toFixed(2));
    const totalOperatingCosts = Number(
      (totalCogs + totalShipping + totalGateway + totalAdSpend + totalReturnLoss).toFixed(2)
    );
    const trueNetProfit = Number((netSalesRevenue - totalOperatingCosts).toFixed(2));
    const trueNetMarginPercent =
      netSalesRevenue > 0 ? Number(((trueNetProfit / netSalesRevenue) * 100).toFixed(1)) : 0;

    // Sort Top Drivers (highest profit) vs Bleeders (lowest margin)
    const sortedByProfit = [...productBreakdown].sort(
      (a, b) => b.netProfitTakeHome - a.netProfitTakeHome
    );
    const starDrivers = sortedByProfit;
    const sortedByMargin = [...productBreakdown].sort(
      (a, b) => a.netMarginPercent - b.netMarginPercent
    );
    const bleeders = sortedByMargin;

    return {
      cadence,
      multiplier,
      totalGrossRevenue: Number(totalGrossRevenue.toFixed(2)),
      totalDiscounts: Number(totalDiscounts.toFixed(2)),
      netSalesRevenue,
      totalCogs: Number(totalCogs.toFixed(2)),
      totalShipping: Number(totalShipping.toFixed(2)),
      totalGateway: Number(totalGateway.toFixed(2)),
      totalAdSpend: Number(totalAdSpend.toFixed(2)),
      totalReturnLoss: Number(totalReturnLoss.toFixed(2)),
      totalOperatingCosts,
      trueNetProfit,
      trueNetMarginPercent,
      totalUnitsSold,
      productBreakdown,
      starDrivers,
      bleeders,
    };
  }, [selectedTab, cadence]);

  // Waterfall Line Items for reconciliation display
  const waterfallItems = useMemo(() => {
    const net = reportData.netSalesRevenue;
    const calcPct = (val) => (net > 0 ? Number(((val / net) * 100).toFixed(1)) : 0);

    return [
      {
        item: "1. Gross Retail Orders",
        category: "Topline Revenue",
        amount: reportData.totalGrossRevenue,
        pct: Number(((reportData.totalGrossRevenue / net) * 100).toFixed(1)),
        isDeduction: false,
        isSubtotal: false,
        note: "Catalog checkout gross volume before merchant vouchers and promotions",
      },
      {
        item: "2. Surrendered Discounts & Promos",
        category: "Price Reductions",
        amount: -reportData.totalDiscounts,
        pct: -calcPct(reportData.totalDiscounts),
        isDeduction: true,
        isSubtotal: false,
        note: "Coupons, flash discounts, and cart voucher concessions surrendered",
      },
      {
        item: "3. Net Realized Sales Revenue",
        category: "Realized Inflow",
        amount: reportData.netSalesRevenue,
        pct: 100.0,
        isDeduction: false,
        isSubtotal: true,
        note: "Actual cash collected from customers entering payment clearance",
      },
      {
        item: "4. Wholesale Product COGS",
        category: "Cost Pool (Section 3 #1)",
        amount: -reportData.totalCogs,
        pct: -calcPct(reportData.totalCogs),
        isDeduction: true,
        isSubtotal: false,
        note: "Direct manufacturing and supplier procurement invoices for sold units",
      },
      {
        item: "5. Carrier Shipping & Packaging",
        category: "Cost Pool (Section 3 #2)",
        amount: -reportData.totalShipping,
        pct: -calcPct(reportData.totalShipping),
        isDeduction: true,
        isSubtotal: false,
        note: "Box inserts, bubble envelopes, and courier dispatch freight labels",
      },
      {
        item: "6. Merchant Gateway Processing Fees",
        category: "Cost Pool (Section 3 #3)",
        amount: -reportData.totalGateway,
        pct: -calcPct(reportData.totalGateway),
        isDeduction: true,
        isSubtotal: false,
        note: "Standard credit card & digital wallet interchange (2.9% + $0.30/txn)",
      },
      {
        item: "7. Advertising Spend (Blended Ad CAC)",
        category: "Cost Pool (Section 3 #4)",
        amount: -reportData.totalAdSpend,
        pct: -calcPct(reportData.totalAdSpend),
        isDeduction: true,
        isSubtotal: false,
        note: "Direct paid customer acquisition spend across Meta, TikTok, and Google Ads",
      },
      {
        item: "8. Amortized Return & Rework Losses",
        category: "Cost Pool (Section 3 #5)",
        amount: -reportData.totalReturnLoss,
        pct: -calcPct(reportData.totalReturnLoss),
        isDeduction: true,
        isSubtotal: false,
        note: "Estimated 5% return rate write-offs, damaged goods, and repackaging reserve",
      },
      {
        item: "9. True Net Take-Home Cash Profit",
        category: "Bottomline Operating Margin",
        amount: reportData.trueNetProfit,
        pct: reportData.trueNetMarginPercent,
        isDeduction: false,
        isSubtotal: true,
        isFinal: true,
        note: "Bankable bottom-line cash remaining after all 6 waterfall obligations are settled",
      },
    ];
  }, [reportData]);

  // Handle Export CSV
  const handleExportCSV = () => {
    const headers = "Category,Line Item,Amount ($),% of Net Sales,Accounting Audit Note\n";
    const rows = waterfallItems
      .map(
        (i) =>
          `"${i.category}","${i.item}",${i.amount.toFixed(2)},${i.pct}%,` +
          `"${i.note}"`
      )
      .join("\n");
    const blob = new Blob([headers + rows], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Profit-Waterfall-Statement-${cadence}-${Date.now()}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  // Filtered breakdown for modal
  const filteredBreakdown = useMemo(() => {
    if (!selectedProductSearch.trim()) return reportData.productBreakdown;
    const query = selectedProductSearch.toLowerCase();
    return reportData.productBreakdown.filter(
      (p) =>
        p.title.toLowerCase().includes(query) ||
        p.sku.toLowerCase().includes(query) ||
        p.vendor.toLowerCase().includes(query)
    );
  }, [reportData.productBreakdown, selectedProductSearch]);

  const tabs = [
    {
      id: "store-performance",
      content: "Store Performance Profit Reports",
    },
    {
      id: "industry-benchmark",
      content: "Industry & Benchmark Profit Reports",
    },
  ];

  const cadenceOptions = [
    { id: "daily", label: "Daily Flash" },
    { id: "weekly", label: "Weekly Brief" },
    { id: "monthly", label: "Monthly Statement" },
  ];

  const waterfallRows = useMemo(
    () =>
      waterfallItems.map((item, idx) => {
        const isFinal = Boolean(item.isFinal);
        const isSubtotal = Boolean(item.isSubtotal);
        const amountTone = isFinal
          ? item.amount >= 0
            ? "success"
            : "critical"
          : item.isDeduction
            ? "critical"
            : undefined;

        return [
          <BlockStack key={`item-${idx}`} gap="050">
            <Text
              as="span"
              variant="bodyMd"
              fontWeight={isSubtotal ? "bold" : "regular"}
              tone={isFinal ? "success" : undefined}
            >
              {item.item}
            </Text>
            <Text as="span" variant="bodyXs" tone="subdued">
              {item.note}
            </Text>
          </BlockStack>,
          <Text
            key={`amt-${idx}`}
            as="span"
            variant="bodyMd"
            fontWeight={isSubtotal ? "bold" : "semibold"}
            tone={amountTone}
            numeric
          >
            {item.amount < 0 ? `-$${Math.abs(item.amount).toFixed(2)}` : `$${item.amount.toFixed(2)}`}
          </Text>,
          <Text key={`pct-${idx}`} as="span" variant="bodyMd" tone="subdued" fontWeight="semibold" numeric>
            {item.pct > 0 ? `+${item.pct}%` : `${item.pct}%`}
          </Text>,
          <Badge key={`cat-${idx}`} tone={isFinal ? "success" : isSubtotal ? "info" : undefined}>
            {item.category}
          </Badge>,
        ];
      }),
    [waterfallItems]
  );

  const modalBreakdownRows = useMemo(
    () =>
      filteredBreakdown.map((p, idx) => (
        [
          <BlockStack key={`prod-${idx}`} gap="050">
            <Text as="span" variant="bodySm" fontWeight="semibold">
              {p.title}
            </Text>
            <Text as="span" variant="bodyXs" tone="subdued">
              SKU: {p.sku} • {p.vendor}
            </Text>
          </BlockStack>,
          p.unitsSold,
          <Text key={`sales-${idx}`} as="span" fontWeight="semibold" numeric>
            ${p.netSales.toFixed(2)}
          </Text>,
          <Text key={`cogs-${idx}`} as="span" tone="critical" numeric>
            -${p.cogs.toFixed(2)}
          </Text>,
          <Text key={`ship-${idx}`} as="span" tone="critical" numeric>
            -${(p.shipping + p.gateway).toFixed(2)}
          </Text>,
          <Text key={`ad-${idx}`} as="span" tone="critical" numeric>
            -${p.adSpend.toFixed(2)}
          </Text>,
          <Text
            key={`prof-${idx}`}
            as="span"
            fontWeight="bold"
            tone={p.netProfitTakeHome >= 0 ? "success" : "critical"}
            numeric
          >
            ${p.netProfitTakeHome.toFixed(2)}
          </Text>,
          <Badge
            key={`marg-${idx}`}
            tone={p.netMarginPercent > 20 ? "success" : p.netMarginPercent > 10 ? "warning" : "critical"}
          >
            {p.netMarginPercent}%
          </Badge>,
        ]
      )),
    [filteredBreakdown]
  );

  return (
    <Page
      fullWidth
      title="Automated Profit Reports"
      titleMetadata={
        <Badge tone="success" icon={ShieldCheckMarkIcon}>
          Doc Section 3 Reconciled
        </Badge>
      }
      subtitle="Standing financial intelligence statements delivering daily, weekly, and monthly true net profit visibility. Reconciles gross sales against wholesale COGS, pick-pack shipping, gateway fees, blended Ad CAC, and return losses."
      primaryAction={{
        content: "Export Statement (CSV)",
        icon: ExportIcon,
        onAction: handleExportCSV,
      }}
      secondaryActions={[
        {
          content: "Audit SKU Breakdown",
          icon: SearchIcon,
          onAction: () => setActiveModalStatement(true),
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
            <BlockStack gap="500">
              {/* Dual Tab Navigation */}
              <Card padding="0">
                <Tabs tabs={tabs} selected={selectedTab} onSelect={handleTabChange} />
              </Card>

              {/* Cadence Pills & Schedule Alert Bar */}
              <Card>
                <InlineStack align="space-between" blockAlign="center" wrap gap="400">
                  <InlineStack gap="300" blockAlign="center" wrap>
                    <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                      REPORT CADENCE:
                    </Text>
                    <ButtonGroup variant="segmented">
                      {cadenceOptions.map((c) => (
                        <Button
                          key={c.id}
                          pressed={cadence === c.id}
                          variant={cadence === c.id ? "primary" : "secondary"}
                          onClick={() => handleCadenceChange(c.id)}
                        >
                          {c.label}
                        </Button>
                      ))}
                    </ButtonGroup>
                  </InlineStack>

                  <InlineStack gap="300" blockAlign="center" wrap>
                    <InlineStack gap="150" blockAlign="center">
                      <Icon source={NotificationIcon} tone="success" />
                      <Text as="span" variant="bodySm" tone="subdued">
                        Next Scheduled Dispatch:{" "}
                        <Text as="span" fontWeight="bold">
                          {cadence === "daily"
                            ? "Tomorrow at 8:00 AM"
                            : cadence === "weekly"
                              ? "Next Monday at 9:00 AM"
                              : "1st of Month at 7:00 AM"}
                        </Text>
                      </Text>
                    </InlineStack>
                    <Badge tone="info">Auto-Sync Active</Badge>
                  </InlineStack>
                </InlineStack>
              </Card>

              {/* Top 4 KPI Metrics */}
              <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="p" variant="bodySm" fontWeight="bold" tone="subdued">
                        TRUE NET TAKE-HOME PROFIT
                      </Text>
                      <Badge tone={reportData.trueNetProfit >= 0 ? "success" : "critical"}>
                        {reportData.trueNetMarginPercent}% margin
                      </Badge>
                    </InlineStack>
                    <Text
                      as="p"
                      variant="headingXl"
                      tone={reportData.trueNetProfit >= 0 ? "success" : "critical"}
                    >
                      ${reportData.trueNetProfit.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      After settling COGS, shipping, ad spend, merchant fees &amp; returns
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="p" variant="bodySm" fontWeight="bold" tone="subdued">
                        NET REALIZED SALES
                      </Text>
                      <Badge>-${reportData.totalDiscounts.toFixed(2)} discounts</Badge>
                    </InlineStack>
                    <Text as="p" variant="headingXl">
                      ${reportData.netSalesRevenue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Gross checkout sales: $
                      {reportData.totalGrossRevenue.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="p" variant="bodySm" fontWeight="bold" tone="subdued">
                        TOTAL LOADED COSTS
                      </Text>
                      <Badge tone="warning">5 Cost Pools</Badge>
                    </InlineStack>
                    <Text as="p" variant="headingXl" tone="critical">
                      -${reportData.totalOperatingCosts.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      {((reportData.totalOperatingCosts / (reportData.netSalesRevenue || 1)) * 100).toFixed(1)}% of net realized revenue
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="p" variant="bodySm" fontWeight="bold" tone="subdued">
                        PERIOD UNIT VOLUME
                      </Text>
                      <Badge tone="success">Active Velocity</Badge>
                    </InlineStack>
                    <Text as="p" variant="headingXl">
                      {reportData.totalUnitsSold.toLocaleString()} units
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Avg net profit per unit: $
                      {(reportData.trueNetProfit / (reportData.totalUnitsSold || 1)).toFixed(2)}
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* Main Grid: Cost Waterfall Reconciliation (Left) & Star Drivers/Bleeders (Right) */}
              <Layout>
                <Layout.Section>
                  <Card padding="0">
                    <Box padding="400">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                        <BlockStack gap="050">
                          <Text as="h2" variant="headingMd">
                            Doc Section 3 Profit &amp; Loss Waterfall
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            True Net Profit = Net Sales - COGS - Shipping - Gateway - Ad CAC - Returns
                          </Text>
                        </BlockStack>
                        <Badge>{cadence.toUpperCase()} RECONCILIATION</Badge>
                      </InlineStack>
                    </Box>
                    <Divider />
                    <DataTable
                      columnContentTypes={["text", "numeric", "numeric", "text"]}
                      headings={["Waterfall Line Item", "Amount ($)", "% Net Sales", "Audit Classification"]}
                      rows={waterfallRows}
                    />
                  </Card>
                </Layout.Section>

                <Layout.Section variant="oneThird">
                  <BlockStack gap="400">
                    {/* Star Drivers Card */}
                    <Card>
                      <BlockStack gap="300">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                            <Box minWidth="20px">
                              <Icon source={StarIcon} tone="success" />
                            </Box>
                            <Text as="h3" variant="headingMd">
                              Top Profit Contributors (Star Drivers)
                            </Text>
                          </InlineStack>
                          <Text as="span" variant="bodyXs" tone="subdued" fontWeight="semibold">
                            Highest $ Take-Home
                          </Text>
                        </InlineStack>

                        <BlockStack gap="200">
                          {reportData.starDrivers
                            .slice((starDriversPage - 1) * ITEMS_PER_PAGE, starDriversPage * ITEMS_PER_PAGE)
                            .map((p, idx) => (
                            <Box
                              key={p.productId}
                              background="bg-surface-secondary"
                              padding="300"
                              borderRadius="200"
                              borderWidth="025"
                              borderColor="border"
                            >
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <InlineStack gap="200" blockAlign="center">
                                  <Badge tone="success">#{(starDriversPage - 1) * ITEMS_PER_PAGE + idx + 1}</Badge>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodySm" fontWeight="semibold">
                                      {p.title}
                                    </Text>
                                    <Text as="span" variant="bodyXs" tone="subdued">
                                      SKU: {p.sku} • {p.unitsSold} units
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                                <BlockStack gap="050" inlineAlign="end">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                                    +${p.netProfitTakeHome.toFixed(2)}
                                  </Text>
                                  <Text as="span" variant="bodyXs" tone="success" fontWeight="semibold">
                                    {p.netMarginPercent}% margin
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                            </Box>
                          ))}
                        </BlockStack>
                        {Math.ceil(reportData.starDrivers.length / ITEMS_PER_PAGE) > 1 && (
                          <InlineStack align="center">
                            <Pagination
                              hasPrevious={starDriversPage > 1}
                              onPrevious={() => setStarDriversPage((p) => Math.max(1, p - 1))}
                              hasNext={starDriversPage < Math.ceil(reportData.starDrivers.length / ITEMS_PER_PAGE)}
                              onNext={() =>
                                setStarDriversPage((p) =>
                                  Math.min(Math.ceil(reportData.starDrivers.length / ITEMS_PER_PAGE), p + 1)
                                )
                              }
                              label={`Page ${starDriversPage} of ${Math.ceil(reportData.starDrivers.length / ITEMS_PER_PAGE)}`}
                            />
                          </InlineStack>
                        )}
                      </BlockStack>
                    </Card>

                    {/* Profit Bleeders Card */}
                    <Card>
                      <BlockStack gap="300">
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                            <Box minWidth="20px">
                              <Icon source={AlertTriangleIcon} tone="critical" />
                            </Box>
                            <Text as="h3" variant="headingMd">
                              Lowest Margin Yields (Profit Bleeders)
                            </Text>
                          </InlineStack>
                          <Text as="span" variant="bodyXs" tone="subdued" fontWeight="semibold">
                            Needs Attention
                          </Text>
                        </InlineStack>

                        <BlockStack gap="200">
                          {reportData.bleeders
                            .slice((bleedersPage - 1) * ITEMS_PER_PAGE, bleedersPage * ITEMS_PER_PAGE)
                            .map((p) => (
                            <Box
                              key={p.productId}
                              background="bg-surface-critical-secondary"
                              padding="300"
                              borderRadius="200"
                              borderWidth="025"
                              borderColor="border-critical"
                            >
                              <InlineStack align="space-between" blockAlign="center" gap="200">
                                <InlineStack gap="200" blockAlign="center">
                                  <Badge tone="critical">!</Badge>
                                  <BlockStack gap="050">
                                    <Text as="span" variant="bodySm" fontWeight="semibold">
                                      {p.title}
                                    </Text>
                                    <Text as="span" variant="bodyXs" tone="subdued">
                                      SKU: {p.sku} • {p.unitsSold} units
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                                <BlockStack gap="050" inlineAlign="end">
                                  <Text
                                    as="span"
                                    variant="bodySm"
                                    fontWeight="bold"
                                    tone={p.netProfitTakeHome >= 0 ? "caution" : "critical"}
                                  >
                                    ${p.netProfitTakeHome.toFixed(2)}
                                  </Text>
                                  <Text
                                    as="span"
                                    variant="bodyXs"
                                    tone={p.netMarginPercent > 10 ? "caution" : "critical"}
                                    fontWeight="semibold"
                                  >
                                    {p.netMarginPercent}% margin
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                            </Box>
                          ))}
                        </BlockStack>
                        {Math.ceil(reportData.bleeders.length / ITEMS_PER_PAGE) > 1 && (
                          <InlineStack align="center">
                            <Pagination
                              hasPrevious={bleedersPage > 1}
                              onPrevious={() => setBleedersPage((p) => Math.max(1, p - 1))}
                              hasNext={bleedersPage < Math.ceil(reportData.bleeders.length / ITEMS_PER_PAGE)}
                              onNext={() =>
                                setBleedersPage((p) =>
                                  Math.min(Math.ceil(reportData.bleeders.length / ITEMS_PER_PAGE), p + 1)
                                )
                              }
                              label={`Page ${bleedersPage} of ${Math.ceil(reportData.bleeders.length / ITEMS_PER_PAGE)}`}
                            />
                          </InlineStack>
                        )}

                        <Divider />
                        <InlineStack align="end">
                          <Button
                            variant="plain"
                            onClick={() => onNavigate && onNavigate("smart-pricing-advisor")}
                          >
                            Fix with Smart Pricing Advisor →
                          </Button>
                        </InlineStack>
                      </BlockStack>
                    </Card>
                  </BlockStack>
                </Layout.Section>
              </Layout>

              {/* Automated Delivery Schedule & Governance Playbook */}
              <InlineGrid columns={{ xs: 1, md: 2 }} gap="500">
                {/* Automated Schedule Card */}
                <Card>
                  <BlockStack gap="300">
                    <InlineStack gap="200" blockAlign="center">
                      <Icon source={CalendarIcon} tone="success" />
                      <Text as="h2" variant="headingMd">
                        Automated Report Schedule &amp; Alert Triggers
                      </Text>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Reports are automatically compiled and delivered to merchant executives. Never go into a weekend or month-end blind to cash margin erosion.
                    </Text>

                    <BlockStack gap="200">
                      <Box
                        background="bg-surface-secondary"
                        padding="300"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <Text as="span" variant="bodySm">
                            <Text as="strong" fontWeight="bold">Daily Flash:</Text> Delivered at 8:00 AM daily
                          </Text>
                          <Badge tone="success">Active (Email &amp; Webhook)</Badge>
                        </InlineStack>
                      </Box>

                      <Box
                        background="bg-surface-secondary"
                        padding="300"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <Text as="span" variant="bodySm">
                            <Text as="strong" fontWeight="bold">Weekly Brief:</Text> Delivered Mondays at 9:00 AM
                          </Text>
                          <Badge tone="success">Active (PDF &amp; CSV)</Badge>
                        </InlineStack>
                      </Box>

                      <Box
                        background="bg-surface-secondary"
                        padding="300"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <Text as="span" variant="bodySm">
                            <Text as="strong" fontWeight="bold">Monthly Statement:</Text> Delivered 1st of month at 7:00 AM
                          </Text>
                          <Badge tone="success">Active (Full Audit Pack)</Badge>
                        </InlineStack>
                      </Box>

                      <Box
                        background="bg-surface-caution-secondary"
                        padding="300"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border-caution"
                      >
                        <InlineStack align="space-between" blockAlign="center" wrap>
                          <Text as="span" variant="bodySm">
                            <Text as="strong" fontWeight="bold">Margin Contraction Alert:</Text> Triggered when net margin drops &gt;15%
                          </Text>
                          <Badge tone="warning">Instant Push Alert</Badge>
                        </InlineStack>
                      </Box>
                    </BlockStack>
                  </BlockStack>
                </Card>

              </InlineGrid>
            </BlockStack>

            {/* Audit SKU Breakdown Modal */}
            <Modal
              open={activeModalStatement}
              onClose={() => setActiveModalStatement(false)}
              size="large"
              title="Per-Product Unit Economics & Profit Audit"
              subtitle={`Detailed ${cadence} statement reconciling units sold, revenue, and all 5 cost pools per catalog SKU.`}
              secondaryActions={[
                {
                  content: "Close Audit",
                  onAction: () => setActiveModalStatement(false),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="300">
                    <TextField
                      label="Filter products"
                      labelHidden
                      placeholder="Filter by product title, SKU, or supplier vendor..."
                      value={selectedProductSearch}
                      onChange={setSelectedProductSearch}
                      prefix={<Icon source={SearchIcon} />}
                      clearButton
                      onClearButtonClick={() => setSelectedProductSearch("")}
                      autoComplete="off"
                    />
                    <Scrollable shadow>
                      <DataTable
                        columnContentTypes={[
                          "text",
                          "numeric",
                          "numeric",
                          "numeric",
                          "numeric",
                          "numeric",
                          "numeric",
                          "numeric",
                        ]}
                        headings={[
                          "Product SKU & Title",
                          "Units",
                          "Net Sales",
                          "COGS",
                          "Ship + Gate",
                          "Ad CAC",
                          "Net Profit",
                          "Margin %",
                        ]}
                        rows={modalBreakdownRows}
                      />
                    </Scrollable>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Displaying {filteredBreakdown.length} active SKUs reconciled in {cadence} statement.
                    </Text>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>
          </>
        )}
      </Box>
    </Page>
  );
}
