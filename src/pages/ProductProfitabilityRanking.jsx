import { useState, useEffect, useMemo } from "react";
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
  Divider,
  Icon,
  Modal,
  Tooltip,
} from "@shopify/polaris";
import { SearchIcon } from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

const BACKEND_URL = "http://localhost:5000";

export default function ProductProfitabilityRanking() {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [loading, setLoading] = useState(true);
  const [catalog, setCatalog] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedTier, setSelectedTier] = useState("ALL");
  const [sortBy, setSortBy] = useState("profit_desc");
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Default seed data for initial rendering or when backend is empty
  const defaultSeeds = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Light Carbon Ergonomic Chair",
        sku: "ULC-CHAIR-01",
        salePrice: 199.0,
        cogs: 68.0,
        shippingCost: 18.5,
        gatewayFee: 6.07,
        adSpendPerUnit: 22.0,
        discountPerUnit: 10.0,
        returnLoss: 4.8,
        netProfit: 69.63,
        netMarginPercent: 35.0,
        monthlyVolume: 45,
      },
      {
        productId: "demo-2",
        title: "Smart Ambient LED Desk Lamp",
        sku: "SAL-LAMP-02",
        salePrice: 79.0,
        cogs: 28.5,
        shippingCost: 8.5,
        gatewayFee: 2.59,
        adSpendPerUnit: 14.0,
        discountPerUnit: 5.0,
        returnLoss: 2.2,
        netProfit: 18.21,
        netMarginPercent: 23.1,
        monthlyVolume: 80,
      },
      {
        productId: "demo-3",
        title: "Wireless Mechanical Keyboard",
        sku: "WMK-KEY-03",
        salePrice: 110.0,
        cogs: 48.0,
        shippingCost: 10.5,
        gatewayFee: 3.49,
        adSpendPerUnit: 24.0,
        discountPerUnit: 12.0,
        returnLoss: 3.5,
        netProfit: 8.51,
        netMarginPercent: 7.7,
        monthlyVolume: 60,
      },
      {
        productId: "demo-4",
        title: "Dual Monitor Gas Spring Arm",
        sku: "DMG-ARM-04",
        salePrice: 65.0,
        cogs: 34.0,
        shippingCost: 14.0,
        gatewayFee: 2.19,
        adSpendPerUnit: 18.0,
        discountPerUnit: 8.0,
        returnLoss: 3.2,
        netProfit: -14.39,
        netMarginPercent: -22.1,
        monthlyVolume: 50,
      },
    ],
    []
  );

  // Fetch saved products from backend
  useEffect(() => {
    async function loadData() {
      setLoading(true);
      try {
        const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
        if (res.ok) {
          const json = await res.json();
          const items = (json.data || []).filter(
            (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
          );
          if (items.length > 0) {
            setCatalog(items);
          } else {
            setCatalog(defaultSeeds);
          }
        } else {
          setCatalog(defaultSeeds);
        }
      } catch (err) {
        console.warn("Backend not reachable, using seed products:", err.message);
        setCatalog(defaultSeeds);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, [shop, defaultSeeds]);

  // Process, classify tiers and rank (matching Smart Pricing Advisor & Competitor Price Intelligence)
  const rankedProducts = useMemo(() => {
    let list = catalog.map((p) => {
      const salePrice = Math.max(0, parseFloat(p.salePrice) || 0);
      const cogs = Math.max(0, parseFloat(p.cogs) || 0);
      const packagingCost = Math.max(0, parseFloat(p.packagingCost) || 1.8);
      const handlingLabor = Math.max(0, parseFloat(p.handlingLabor) || 1.2);
      const carrierDeficit = Math.max(0, parseFloat(p.carrierDeficit) || 0);
      const pkgLabor = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
      const shippingCost = Math.max(0, parseFloat(p.shippingCost) || 0);
      const adSpendPerUnit = Math.max(0, parseFloat(p.adSpendPerUnit) || 0);
      const discountPerUnit = Math.max(0, parseFloat(p.discountPerUnit) || 0);

      const gwRate = parseFloat(p.gatewayRate || p.paymentGatewayRate) || 0.029;
      const gwFixed = parseFloat(p.gatewayFixed || p.paymentGatewayFixed) || 0.3;
      const rawGwFee = salePrice > 0 ? salePrice * gwRate + gwFixed : 0;

      const retRate = Math.max(0, parseFloat(p.returnRate) || 0.06);
      const retCost = Math.max(0, parseFloat(p.returnCost || p.returnCostPerUnit) || 15.0);
      const rawRetLoss =
        p.amortizedReturnLoss !== undefined && p.amortizedReturnLoss > 0
          ? parseFloat(p.amortizedReturnLoss)
          : retRate * retCost;

      const rawTotalCost =
        cogs + packagingCost + handlingLabor + carrierDeficit + shippingCost + rawGwFee + adSpendPerUnit + discountPerUnit + rawRetLoss;

      const gwFee = Number(rawGwFee.toFixed(2));
      const retLoss = Number(rawRetLoss.toFixed(2));
      const totalCost = Number(rawTotalCost.toFixed(2));
      const netProfit = Number((salePrice - totalCost).toFixed(2));
      const netMarginPercent =
        salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

      let tier = "HEALTHY";
      let tierLabel = "Healthy Margin";
      let badgeTone = "info";
      let recommendedAction = "Maintain price. Monitor supplier cost shifts.";

      if (netProfit <= 0 || netMarginPercent < 0) {
        tier = "BLEEDER";
        tierLabel = "Profit Bleeder";
        badgeTone = "critical";
        recommendedAction = "Urgent: Increase price or eliminate unprofitable discounts.";
      } else if (netMarginPercent >= 30) {
        tier = "STAR";
        tierLabel = "Star Product";
        badgeTone = "success";
        recommendedAction = "Scale marketing and increase ad spend to drive maximum profit.";
      } else if (netMarginPercent < 15) {
        tier = "LOW_MARGIN";
        tierLabel = "Low Margin";
        badgeTone = "warning";
        recommendedAction = "Vulnerable to cost spikes. Audit packaging and shipping fees.";
      }

      const monthlyVolume = p.monthlyVolume || 35;
      const totalMonthlyProfit = Number((netProfit * monthlyVolume).toFixed(2));

      return {
        ...p,
        salePrice: Number(salePrice.toFixed(2)),
        cogs: Number(cogs.toFixed(2)),
        packagingCost: Number(packagingCost.toFixed(2)),
        handlingLabor: Number(handlingLabor.toFixed(2)),
        pkgLabor: Number(pkgLabor.toFixed(2)),
        shippingCost: Number(shippingCost.toFixed(2)),
        gatewayFee: gwFee,
        adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
        discountPerUnit: Number(discountPerUnit.toFixed(2)),
        returnLoss: retLoss,
        totalCost,
        netProfit,
        netMarginPercent,
        monthlyVolume,
        totalMonthlyProfit,
        tier,
        tierLabel,
        badgeTone,
        recommendedAction,
      };
    });

    // Search filter
    if (searchTerm.trim() !== "") {
      const term = searchTerm.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.title.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term)
      );
    }

    // Tier filter
    if (selectedTier !== "ALL") {
      list = list.filter((p) => p.tier === selectedTier);
    }

    // Sorting
    list.sort((a, b) => {
      switch (sortBy) {
        case "profit_asc":
          return a.netProfit - b.netProfit;
        case "margin_desc":
          return b.netMarginPercent - a.netMarginPercent;
        case "margin_asc":
          return a.netMarginPercent - b.netMarginPercent;
        case "monthly_profit_desc":
          return b.totalMonthlyProfit - a.totalMonthlyProfit;
        case "price_desc":
          return b.salePrice - a.salePrice;
        case "profit_desc":
        default:
          return b.netProfit - a.netProfit;
      }
    });

    return list.map((item, index) => ({
      rank: index + 1,
      ...item,
    }));
  }, [catalog, searchTerm, selectedTier, sortBy]);

  // Catalog summary stats
  const summary = useMemo(() => {
    if (!rankedProducts.length) {
      return { total: 0, avgMargin: 0, topProfit: null, bleederCount: 0, totalMonthly: 0 };
    }
    let marginSum = 0;
    let monthlySum = 0;
    let bleeders = 0;
    rankedProducts.forEach((p) => {
      marginSum += p.netMarginPercent;
      monthlySum += p.totalMonthlyProfit;
      if (p.tier === "BLEEDER") bleeders++;
    });

    const sorted = [...rankedProducts].sort((a, b) => b.netProfit - a.netProfit);
    return {
      total: rankedProducts.length,
      avgMargin: (marginSum / rankedProducts.length).toFixed(1),
      topProfit: sorted[0],
      bleederCount: bleeders,
      totalMonthly: monthlySum.toFixed(2),
    };
  }, [rankedProducts]);

  const tierOptions = [
    { label: "All Profit Tiers", value: "ALL" },
    { label: "Star Products (> 30%)", value: "STAR" },
    { label: "Healthy Margin (15% - 30%)", value: "HEALTHY" },
    { label: "Low Margin (0% - 15%)", value: "LOW_MARGIN" },
    { label: "Profit Bleeders (< 0%)", value: "BLEEDER" },
  ];

  const sortOptions = [
    { label: "Highest Net Profit ($) (Rank #1)", value: "profit_desc" },
    { label: "Lowest Net Profit ($) (Worst First)", value: "profit_asc" },
    { label: "Highest Margin (%)", value: "margin_desc" },
    { label: "Lowest Margin (%)", value: "margin_asc" },
    { label: "Highest Total Monthly Profit ($)", value: "monthly_profit_desc" },
  ];

  const rowMarkup = rankedProducts.map((p, index) => {
    const isLoss = p.netProfit <= 0;
    const rankTone =
      p.rank === 1 ? "attention" : p.rank === 2 ? "info" : p.rank === 3 ? "warning" : undefined;

    return (
      <IndexTable.Row id={p.productId} key={p.productId} position={index}>
        <IndexTable.Cell>
          <Badge tone={rankTone}>#{p.rank}</Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text as="span" variant="bodyMd" fontWeight="semibold">
              {p.title}
            </Text>
            <Text as="span" variant="bodySm" tone="subdued">
              SKU: {p.sku}
            </Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text as="span" variant="bodyMd" fontWeight="semibold" alignment="end" numeric>
            ${p.salePrice.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text as="span" variant="bodyMd" tone="subdued" alignment="end" numeric>
            ${p.totalCost.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text
            as="span"
            variant="bodyMd"
            fontWeight="bold"
            tone={isLoss ? "critical" : "success"}
            alignment="end"
            numeric
          >
            ${p.netProfit.toFixed(2)}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center" wrap>
            <Text
              as="span"
              variant="bodyMd"
              fontWeight="bold"
              tone={isLoss ? "critical" : "success"}
              numeric
            >
              {p.netMarginPercent.toFixed(1)}%
            </Text>
            <Badge tone={p.badgeTone}>{p.tierLabel}</Badge>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Box maxWidth="240px">
            <Tooltip content={p.recommendedAction}>
              <Text as="p" variant="bodySm" tone="subdued" truncate>
                {p.recommendedAction}
              </Text>
            </Tooltip>
          </Box>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <InlineStack align="end">
            <Button size="slim" onClick={() => setActiveModalProduct(p)}>
              Inspect
            </Button>
          </InlineStack>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  return (
    <Page
      fullWidth
      title="Product Profitability Ranking"
      subtitle="Ranks products from most profitable to least profitable to prioritize ad spend and stop margin drag."
    >
      {loading ? (
        <PageLoadingState
          title="Loading Product Profitability Ranking..."
          description="Ranking catalog net margins, revenue tiers, and profit champions."
        />
      ) : (
        <BlockStack gap="500">
          {/* Bleeder Alert Banner */}
          {summary.bleederCount > 0 && (
            <Banner tone="critical" title="Margin Drag Warning">
              <p>
                {summary.bleederCount} product(s) in your catalog lose money on every unit sold once all costs are factored in.
              </p>
            </Banner>
          )}

          {/* Top Metric Cards */}
          <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
            <Card>
              <BlockStack gap="200">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  #1 PROFIT DRIVER
                </Text>
                <InlineStack gap="100" blockAlign="baseline">
                  <Text as="p" variant="headingLg" tone="success">
                    ${summary.topProfit ? summary.topProfit.netProfit.toFixed(2) : "0.00"}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    / unit
                  </Text>
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  {summary.topProfit?.title || "N/A"}
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  CATALOG AVG MARGIN
                </Text>
                <Text as="p" variant="headingLg">
                  {summary.avgMargin}%
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Across {summary.total} audited items
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  MARGIN DRAGGERS
                </Text>
                <Text
                  as="p"
                  variant="headingLg"
                  tone={summary.bleederCount > 0 ? "critical" : "success"}
                >
                  {summary.bleederCount} Products
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Operating at negative net profit
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="200">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  EST. MONTHLY PROFIT
                </Text>
                <Text as="p" variant="headingLg">
                  ${Number(summary.totalMonthly).toLocaleString()}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Monthly realized profit volume
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Filters and Controls */}
          <Card>
            <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
              <TextField
                label="Search products"
                labelHidden
                placeholder="Search by title or SKU..."
                value={searchTerm}
                onChange={setSearchTerm}
                prefix={<Icon source={SearchIcon} />}
                clearButton
                onClearButtonClick={() => setSearchTerm("")}
                autoComplete="off"
              />

              <Select
                label="Profit Tier"
                labelHidden
                options={tierOptions}
                value={selectedTier}
                onChange={setSelectedTier}
              />

              <Select
                label="Sort By"
                labelHidden
                options={sortOptions}
                value={sortBy}
                onChange={setSortBy}
              />
            </InlineGrid>
          </Card>

          {/* Ranked Table */}
          <Card padding="0">
            <IndexTable
              resourceName={{ singular: "product", plural: "products" }}
              itemCount={rankedProducts.length}
              selectable={false}
              headings={[
                { title: "Rank" },
                { title: "Product" },
                { title: "Price", alignment: "end" },
                { title: "Loaded Costs", alignment: "end" },
                { title: "Net Profit", alignment: "end" },
                { title: "Net Margin" },
                { title: "Recommended Action" },
                { title: "Breakdown", alignment: "end" },
              ]}
            >
              {rowMarkup}
            </IndexTable>
          </Card>

          {/* Inspect Modal */}
          <Modal
            open={Boolean(activeModalProduct)}
            onClose={() => setActiveModalProduct(null)}
            title={
              activeModalProduct
                ? `${activeModalProduct.title} (Rank #${activeModalProduct.rank})`
                : ""
            }
            secondaryActions={[
              {
                content: "Close",
                onAction: () => setActiveModalProduct(null),
              },
            ]}
          >
            {activeModalProduct && (
              <Modal.Section>
                <BlockStack gap="200">
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd">Sale Price:</Text>
                    <Text as="span" variant="bodyMd" fontWeight="bold">
                      ${activeModalProduct.salePrice.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Product Cost (COGS):</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.cogs.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Shipping:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.shippingCost.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Packaging &amp; Handling Labor:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.pkgLabor.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Payment Fees:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.gatewayFee.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Ad Spend:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.adSpendPerUnit.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Discounts:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.discountPerUnit.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" variant="bodyMd" tone="critical">- Amortized Returns:</Text>
                    <Text as="span" variant="bodyMd" tone="critical">
                      -${activeModalProduct.returnLoss.toFixed(2)}
                    </Text>
                  </InlineStack>
                  <Divider />
                  <InlineStack align="space-between">
                    <Text as="span" variant="headingSm">Net Profit:</Text>
                    <Text
                      as="span"
                      variant="headingSm"
                      tone={activeModalProduct.netProfit <= 0 ? "critical" : "success"}
                    >
                      ${activeModalProduct.netProfit.toFixed(2)} (
                      {activeModalProduct.netMarginPercent.toFixed(1)}%)
                    </Text>
                  </InlineStack>
                </BlockStack>
              </Modal.Section>
            )}
          </Modal>
        </BlockStack>
      )}
    </Page>
  );
}
