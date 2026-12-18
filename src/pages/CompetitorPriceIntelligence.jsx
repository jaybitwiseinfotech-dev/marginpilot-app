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
  Select,
  TextField,
  IndexTable,
  Modal,
  Divider,
  Icon,
  EmptyState,
} from "@shopify/polaris";
import {
  RefreshIcon,
  SearchIcon,
  EditIcon,
  StoreIcon,
  TargetIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";

const BACKEND_URL = "http://localhost:5000";

async function fetchCompetitorProfiles() {
  const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=demo.myshopify.com`);
  const json = await res.json();
  return json && json.success && Array.isArray(json.data) ? json.data : null;
}

// Helper to calculate exact merchant loaded economics matching Smart Pricing Advisor & Hidden Cost Detector
const getMerchantEconomics = (p) => {
  if (!p) return { price: 0, cogs: 0, pkgLabor: 3.00, ship: 2.50, gwFee: 0, ads: 0, returns: 0, totalDeliveredCost: 0, netProfit: 0, netMargin: 0 };
  const price = Math.max(0, parseFloat(p.salePrice) || 0);
  const cogs = Math.max(0, parseFloat(p.cogs) || 0);
  const pkg = Math.max(0, parseFloat(p.packagingCost) || 1.80);
  const labor = Math.max(0, parseFloat(p.handlingLabor) || 1.20);
  const pkgLabor = pkg + labor; // $3.00 (packaging materials + fulfillment labor)
  const ship = Math.max(0, parseFloat(p.carrierDeficit) || (p.shippingCost ? Math.max(0, parseFloat(p.shippingCost)) : 2.50));
  const gwRate = parseFloat(p.gatewayRate || p.paymentGatewayRate) || 0.029;
  const gwFixed = parseFloat(p.gatewayFixed || p.paymentGatewayFixed) || 0.30;
  const gwFee = price > 0 ? (price * gwRate) + gwFixed : 0;
  const ads = Math.max(0, parseFloat(p.adSpendPerUnit) || 0);
  const discount = Math.max(0, parseFloat(p.discountPerUnit) || 0);
  const retRate = Math.max(0, parseFloat(p.returnRate) || 0.06);
  const retCost = Math.max(0, parseFloat(p.returnCost || p.returnCostPerUnit) || 15.00);
  const returns = (p.amortizedReturnLoss !== undefined && p.amortizedReturnLoss > 0) ? p.amortizedReturnLoss : (retRate * retCost);

  const totalDeliveredCost = cogs + pkgLabor + ship + gwFee + ads + discount + returns;
  const netProfit = price - totalDeliveredCost;
  const netMargin = price > 0 ? (netProfit / price) * 100 : 0;

  return {
    price,
    cogs,
    pkg,
    labor,
    pkgLabor,
    ship,
    gwFee,
    ads,
    discount,
    returns,
    totalDeliveredCost: Number(totalDeliveredCost.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMargin: Number(netMargin.toFixed(1)),
  };
};

// Helper to calculate exact competitor economics matching Smart Pricing Advisor & AI Profit Calculator
const getCompetitorEconomics = (p) => {
  const comp = p?.competitor || {};
  const merchantSalePrice = Math.max(0, parseFloat(p?.salePrice) || 0);
  const merchantCogs = Math.max(0, parseFloat(p?.cogs) || 0);

  // 1. Competitor Price (matching Smart Pricing Advisor fallback)
  const price =
    (comp.salePrice !== undefined && comp.salePrice !== null && parseFloat(comp.salePrice) > 0
      ? parseFloat(comp.salePrice)
      : null) ??
    (p?.competitorPrice > 0 ? parseFloat(p.competitorPrice) : null) ??
    (merchantSalePrice > 0 ? Number((merchantSalePrice * 1.05).toFixed(2)) : 0);

  // 2. Base itemized deductions
  const cogs = Math.max(0, parseFloat(comp.cogs) || 0);
  const ship = Math.max(0, parseFloat(comp.shippingCost) || 0);
  const ads = Math.max(0, parseFloat(comp.adSpendPerUnit) || 0);
  const discount = Math.max(0, parseFloat(comp.discountPerUnit) || 0);
  const returns = Math.max(0, parseFloat(comp.returnLoss ?? comp.returnCostPerUnit) || 0);
  const explicitPkgLabor = Math.max(0, parseFloat(comp.pkgLabor || ((comp.packagingCost || 0) + (comp.handlingLabor || 0))) || 0);
  const explicitGwFee = Math.max(0, parseFloat(comp.gatewayFee) || 0);

  // 3. Total Deductions / Delivered Cost (exactly matching Smart Pricing Advisor)
  const itemizedSum = cogs + explicitPkgLabor + ship + explicitGwFee + ads + discount + returns;
  const savedTotalDeductions =
    comp.totalDeductions !== undefined && comp.totalDeductions !== null && parseFloat(comp.totalDeductions) > 0
      ? parseFloat(comp.totalDeductions)
      : comp.totalDeliveredCost !== undefined && comp.totalDeliveredCost !== null && parseFloat(comp.totalDeliveredCost) > 0
        ? parseFloat(comp.totalDeliveredCost)
        : null;

  const totalDeliveredCost =
    savedTotalDeductions !== null
      ? savedTotalDeductions
      : itemizedSum > 0
        ? itemizedSum
        : Number((merchantCogs + 8.50).toFixed(2));

  // 4. Net Profit (exactly matching Smart Pricing Advisor)
  let netProfit;
  if (comp.netProfit !== undefined && comp.netProfit !== null && !isNaN(parseFloat(comp.netProfit))) {
    netProfit = parseFloat(comp.netProfit);
  } else {
    netProfit = Number((price - totalDeliveredCost).toFixed(2));
  }

  // 5. Net Margin Percent (exactly matching Smart Pricing Advisor)
  let netMargin;
  if (comp.netMarginPercent !== undefined && comp.netMarginPercent !== null && !isNaN(parseFloat(comp.netMarginPercent))) {
    netMargin = parseFloat(comp.netMarginPercent);
  } else {
    netMargin = price > 0 ? Number((((price - totalDeliveredCost) / price) * 100).toFixed(1)) : 0;
  }

  // 6. Harmonize itemized overhead breakdown to match totalDeliveredCost
  let pkgLabor = explicitPkgLabor;
  let gwFee = explicitGwFee;
  let resolvedReturns = returns;
  let resolvedShip = ship;

  const remainder = totalDeliveredCost - (cogs + ads + discount);
  if (remainder > 0 && pkgLabor === 0 && gwFee === 0 && resolvedShip === 0 && resolvedReturns === 0) {
    // When competitor deductions were estimated via loaded cost fallback (e.g. cogs + 8.50)
    pkgLabor = 3.00;
    resolvedShip = 2.50;
    gwFee = price > 0 ? Number(((price * 0.029) + 0.30).toFixed(2)) : 2.00;
    resolvedReturns = Math.max(0, Number((remainder - (pkgLabor + resolvedShip + gwFee)).toFixed(2)));
  } else if (savedTotalDeductions !== null && Math.abs(savedTotalDeductions - itemizedSum) > 0.01) {
    const unallocated = savedTotalDeductions - (cogs + ship + ads + discount + returns);
    if (unallocated > 0) {
      if (pkgLabor === 0) pkgLabor = Math.min(unallocated, 3.00);
      const remainingUnallocated = unallocated - pkgLabor;
      if (gwFee === 0 && remainingUnallocated > 0) gwFee = Number(remainingUnallocated.toFixed(2));
    }
  }

  return {
    storeName: comp.storeName || "Competitor Store",
    title: comp.title || p?.title || "Matched item",
    price: Number(price.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    pkg: comp.packagingCost ? Number(parseFloat(comp.packagingCost).toFixed(2)) : 0,
    labor: comp.handlingLabor ? Number(parseFloat(comp.handlingLabor).toFixed(2)) : 0,
    pkgLabor: Number(pkgLabor.toFixed(2)),
    ship: Number(resolvedShip.toFixed(2)),
    gwFee: Number(gwFee.toFixed(2)),
    ads: Number(ads.toFixed(2)),
    discount: Number(discount.toFixed(2)),
    returns: Number(resolvedReturns.toFixed(2)),
    totalDeliveredCost: Number(totalDeliveredCost.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMargin: Number(netMargin.toFixed(1)),
  };
};

export default function CompetitorPriceIntelligence({ onNavigate }) {
  const [loading, setLoading] = useState(true);
  const [profiles, setProfiles] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [positionFilter, setPositionFilter] = useState("all");
  const [selectedProductId, setSelectedProductId] = useState("");

  // Edit Competitor Modal state
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editForm, setEditForm] = useState({
    storeName: "",
    salePrice: "",
    cogs: "",
    pkgLabor: "3.00",
    shippingCost: "2.50",
    gatewayFee: "",
    adSpendPerUnit: "",
    returnLoss: "0.90",
  });

  const fetchData = () => {
    setLoading(true);
    fetchCompetitorProfiles()
      .then((data) => {
        if (data) setProfiles(data);
      })
      .catch((err) => {
        console.error("Failed to load products for competitor intelligence:", err);
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    let active = true;
    fetchCompetitorProfiles()
      .then((data) => {
        if (active && data) setProfiles(data);
      })
      .catch((err) => {
        console.error("Failed to load products for competitor intelligence:", err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Filter products that have competitor store calculations
  const competitorProducts = useMemo(() => {
    return profiles.filter(
      (p) =>
        p.hasCompetitorProfile ||
        (p.competitor &&
          (p.competitor.storeName ||
            p.competitor.salePrice > 0 ||
            p.competitor.title))
    );
  }, [profiles]);

  const selectedProduct = useMemo(() => {
    return (
      competitorProducts.find((p) => p.productId === selectedProductId) ||
      competitorProducts[0] ||
      null
    );
  }, [competitorProducts, selectedProductId]);

  const handleOpenEdit = (prod) => {
    const compEco = getCompetitorEconomics(prod);
    setEditForm({
      storeName: compEco.storeName || "Competitor Store",
      salePrice: String(compEco.price || prod.salePrice || 0),
      cogs: String(compEco.cogs || 0),
      pkgLabor: String(compEco.pkgLabor || 3.00),
      shippingCost: String(compEco.ship || 2.50),
      gatewayFee: String(compEco.gwFee || 0),
      adSpendPerUnit: String(compEco.ads || 0),
      returnLoss: String(compEco.returns || 0.90),
    });
    setSelectedProductId(prod.productId);
    setIsEditModalOpen(true);
  };

  const handleSaveCompetitor = async () => {
    if (!selectedProduct) return;
    setSavingEdit(true);

    const compSalePrice = parseFloat(editForm.salePrice) || 0;
    const compCogs = parseFloat(editForm.cogs) || 0;
    const compPkgLabor = parseFloat(editForm.pkgLabor) || 0;
    const compShipping = parseFloat(editForm.shippingCost) || 0;
    const compGatewayFee = parseFloat(editForm.gatewayFee) || 0;
    const compAdSpend = parseFloat(editForm.adSpendPerUnit) || 0;
    const compReturnLoss = parseFloat(editForm.returnLoss) || 0;

    const totalCompDeductions = compCogs + compPkgLabor + compShipping + compGatewayFee + compAdSpend + compReturnLoss;
    const compNetProfit = compSalePrice - totalCompDeductions;
    const compMarginPercent = compSalePrice > 0 ? (compNetProfit / compSalePrice) * 100 : 0;
    const compStatus = compNetProfit <= 0 ? "losing" : compMarginPercent < 15 ? "warning" : "healthy";

    const payload = {
      shop: "demo.myshopify.com",
      productId: selectedProduct.productId,
      variantId: selectedProduct.variantId || "",
      title: selectedProduct.title,
      sku: selectedProduct.sku || "",
      imageUrl: selectedProduct.imageUrl || "",
      salePrice: selectedProduct.salePrice,
      cogs: selectedProduct.cogs,
      shippingCost: selectedProduct.shippingCost,
      paymentGatewayRate: selectedProduct.paymentGatewayRate || 0.029,
      paymentGatewayFixed: selectedProduct.paymentGatewayFixed || 0.30,
      adSpendPerUnit: selectedProduct.adSpendPerUnit || 0,
      discountPerUnit: selectedProduct.discountPerUnit || 0,
      returnRate: selectedProduct.returnRate || 0.06,
      returnCostPerUnit: selectedProduct.returnCostPerUnit || 15.00,
      notes: selectedProduct.notes || "",
      competitor: {
        storeName: editForm.storeName,
        title: selectedProduct.competitor?.title || selectedProduct.title,
        imageUrl: selectedProduct.competitor?.imageUrl || selectedProduct.imageUrl,
        salePrice: compSalePrice,
        cogs: compCogs,
        pkgLabor: compPkgLabor,
        shippingCost: compShipping,
        gatewayFee: compGatewayFee,
        adSpendPerUnit: compAdSpend,
        returnLoss: compReturnLoss,
        discountPerUnit: selectedProduct.competitor?.discountPerUnit || 0,
        totalDeductions: totalCompDeductions,
        totalDeliveredCost: totalCompDeductions,
        netProfit: compNetProfit,
        netMarginPercent: compMarginPercent,
        status: compStatus,
      },
    };

    try {
      const res = await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data && data.success) {
        setProfiles((prev) =>
          prev.map((p) =>
            p.productId === selectedProduct.productId
              ? { ...p, competitor: payload.competitor }
              : p
          )
        );
        setIsEditModalOpen(false);
      }
    } catch (e) {
      console.error("Failed to save competitor calculation:", e);
    } finally {
      setSavingEdit(false);
    }
  };

  // Filtered rows for matrix table
  const filteredRows = useMemo(() => {
    return competitorProducts.filter((p) => {
      const myEco = getMerchantEconomics(p);
      const compEco = getCompetitorEconomics(p);
      const term = searchQuery.toLowerCase();
      const compStore = compEco.storeName;
      const matchesSearch =
        !term ||
        (p.title && p.title.toLowerCase().includes(term)) ||
        (p.sku && p.sku.toLowerCase().includes(term)) ||
        compStore.toLowerCase().includes(term);

      if (!matchesSearch) return false;

      const myPrice = myEco.price;
      const compPrice = compEco.price;
      const priceDiffPct = compPrice > 0 ? ((myPrice - compPrice) / compPrice) * 100 : 0;

      if (positionFilter === "under_market" && priceDiffPct >= -1.5) return false;
      if (positionFilter === "at_market" && (priceDiffPct < -1.5 || priceDiffPct > 1.5)) return false;
      if (positionFilter === "above_market" && priceDiffPct <= 1.5) return false;

      return true;
    });
  }, [competitorProducts, searchQuery, positionFilter]);

  // Metrics
  const metrics = useMemo(() => {
    let under = 0;
    let above = 0;
    let profitEdge = 0;

    competitorProducts.forEach((p) => {
      const myEco = getMerchantEconomics(p);
      const compEco = getCompetitorEconomics(p);
      const myPrice = myEco.price;
      const compPrice = compEco.price;
      const myProfit = myEco.netProfit;
      const compProfit = compEco.netProfit;

      if (myPrice < compPrice - 0.5) under++;
      else if (myPrice > compPrice + 0.5) above++;

      if (myProfit > compProfit) profitEdge++;
    });

    return {
      total: competitorProducts.length,
      under,
      above,
      profitEdge,
    };
  }, [competitorProducts]);

  const positionOptions = [
    { label: "All Market Positions", value: "all" },
    { label: "Under Market (Cheaper)", value: "under_market" },
    { label: "Market Match (±1.5%)", value: "at_market" },
    { label: "Above Market (Expensive)", value: "above_market" },
  ];

  return (
    <Page
      fullWidth
      title="Competitor Price Intelligence"
      subtitle="Powered by your saved Competitor Store Calculations from the AI Profit Calculator."
      primaryAction={{
        content: "Refresh Calculations",
        icon: RefreshIcon,
        onAction: fetchData,
      }}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {loading ? (
          <PageLoadingState
            title="Loading Competitor Price Intelligence..."
            description="Fetching competitor product prices, margin advantages, and market positioning."
          />
        ) : (
          <BlockStack gap="500">
            {/* KPI Cards */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                    COMPETITOR BENCHMARKS
                  </Text>
                  <Text as="p" variant="headingXl" fontWeight="bold">
                    {metrics.total}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Configured competitor calculations
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                      MARGIN OPPORTUNITY
                    </Text>
                    <Badge tone="success">Under Market</Badge>
                  </InlineStack>
                  <Text as="p" variant="headingXl" fontWeight="bold" tone="success">
                    {metrics.under}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Your price is lower - safe to raise
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                      VOLUME RISK
                    </Text>
                    <Badge tone="critical">Above Market</Badge>
                  </InlineStack>
                  <Text as="p" variant="headingXl" fontWeight="bold" tone="critical">
                    {metrics.above}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Priced above competitor store
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                      PROFIT EDGE LEADER
                    </Text>
                    <Badge tone="info">Net Leader</Badge>
                  </InlineStack>
                  <Text as="p" variant="headingXl" fontWeight="bold" tone="success">
                    {metrics.profitEdge}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Your profit beats rival's profit
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Main Benchmarking Table */}
            <Card padding="0">
              <Box padding="400">
                <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                  <Box minWidth="260px">
                    <TextField
                      label="Search products"
                      labelHidden
                      placeholder="Search product, SKU, or competitor store..."
                      value={searchQuery}
                      onChange={setSearchQuery}
                      prefix={<Icon source={SearchIcon} />}
                      autoComplete="off"
                      clearButton
                      onClearButtonClick={() => setSearchQuery("")}
                    />
                  </Box>
                  <Box minWidth="220px">
                    <Select
                      label="Market position"
                      labelHidden
                      options={positionOptions}
                      value={positionFilter}
                      onChange={setPositionFilter}
                    />
                  </Box>
                </InlineStack>
              </Box>

              <IndexTable
                resourceName={{ singular: "benchmark", plural: "benchmarks" }}
                itemCount={filteredRows.length}
                selectable={false}
                emptyState={
                  <EmptyState
                    heading="No competitor benchmarks found"
                    image=""
                  >
                    <p>
                      No products with saved Competitor Store Calculations found. Save a competitor profile in AI Profit Calculator to view it here.
                    </p>
                  </EmptyState>
                }
                headings={[
                  { title: "Your Product" },
                  { title: "Competitor Store" },
                  { title: "Your Price" },
                  { title: "Competitor Price" },
                  { title: "Price Gap" },
                  { title: "Market Position" },
                  { title: "Profit Edge" },
                  { title: "Actions" },
                ]}
              >
                {filteredRows.map((prod, index) => {
                  const myEco = getMerchantEconomics(prod);
                  const compEco = getCompetitorEconomics(prod);
                  const myPrice = myEco.price;
                  const compPrice = compEco.price;
                  const myProfit = myEco.netProfit;
                  const compProfit = compEco.netProfit;
                  const priceGap = myPrice - compPrice;
                  const isSelected = selectedProduct?.productId === prod.productId;

                  return (
                    <IndexTable.Row
                      id={prod.productId}
                      key={prod.productId}
                      position={index}
                      selected={isSelected}
                    >
                      <IndexTable.Cell>
                        <BlockStack gap="050">
                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                            {prod.title}
                          </Text>
                          <Text as="span" variant="bodySm" tone="subdued">
                            SKU: {prod.sku || "N/A"}
                          </Text>
                        </BlockStack>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <BlockStack gap="050">
                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                            {compEco.storeName || "Competitor"}
                          </Text>
                          <Text as="span" variant="bodySm" tone="subdued">
                            {compEco.title || "Matched item"}
                          </Text>
                        </BlockStack>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <Text as="span" variant="bodyMd" fontWeight="semibold">
                          ${myPrice.toFixed(2)}
                        </Text>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <Text as="span" variant="bodyMd" fontWeight="semibold" tone="success">
                          ${compPrice.toFixed(2)}
                        </Text>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <Text
                          as="span"
                          variant="bodyMd"
                          fontWeight="semibold"
                          tone={priceGap > 0 ? "critical" : priceGap < 0 ? "success" : "subdued"}
                        >
                          {priceGap > 0
                            ? `+$${priceGap.toFixed(2)}`
                            : priceGap < 0
                              ? `-$${Math.abs(priceGap).toFixed(2)}`
                              : "$0.00"}
                        </Text>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        {priceGap < -0.5 && <Badge tone="success">Under Market</Badge>}
                        {priceGap >= -0.5 && priceGap <= 0.5 && <Badge tone="info">Market Match</Badge>}
                        {priceGap > 0.5 && <Badge tone="critical">Above Market</Badge>}
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <Text
                          as="span"
                          variant="bodyMd"
                          fontWeight="semibold"
                          tone={myProfit >= compProfit ? "success" : "critical"}
                        >
                          {myProfit >= compProfit
                            ? `+Your Edge: +$${(myProfit - compProfit).toFixed(2)}`
                            : `-Rival Edge: -$${Math.abs(myProfit - compProfit).toFixed(2)}`}
                        </Text>
                      </IndexTable.Cell>

                      <IndexTable.Cell>
                        <InlineStack gap="200">
                          <Button size="slim" onClick={() => handleOpenEdit(prod)}>
                            Edit
                          </Button>
                          <Button
                            size="slim"
                            variant={isSelected ? "primary" : "secondary"}
                            onClick={() => setSelectedProductId(prod.productId)}
                          >
                            {isSelected ? "Inspecting" : "Select"}
                          </Button>
                        </InlineStack>
                      </IndexTable.Cell>
                    </IndexTable.Row>
                  );
                })}
              </IndexTable>
            </Card>

            {/* Side-by-Side Deep Dive */}
            {selectedProduct && (() => {
              const myEco = getMerchantEconomics(selectedProduct);
              const compEco = getCompetitorEconomics(selectedProduct);

              const priceGapDollar = myEco.price - compEco.price;
              const priceGapPercent = compEco.price > 0 ? (priceGapDollar / compEco.price) * 100 : 0;
              const cogsDiff = myEco.cogs - compEco.cogs;
              const pkgLaborDiff = myEco.pkgLabor - compEco.pkgLabor;
              const shippingDiff = myEco.ship - compEco.ship;
              const gatewayDiff = myEco.gwFee - compEco.gwFee;
              const adSpendDiff = myEco.ads - compEco.ads;
              const returnsDiff = myEco.returns - compEco.returns;
              const totalCostDiff = myEco.totalDeliveredCost - compEco.totalDeliveredCost;
              const profitEdgeDollar = myEco.netProfit - compEco.netProfit;
              const marginGapPercent = myEco.netMargin - compEco.netMargin;

              const isUnderMarket = priceGapDollar < -0.5;
              const isAboveMarket = priceGapDollar > 0.5;
              const compStore = compEco.storeName || "Competitor Store";

              const badgeLabel = isUnderMarket
                ? "Margin Opportunity • Strong Pricing Power"
                : isAboveMarket
                  ? "Volume Risk • Priced Above Rival"
                  : `Market Price Parity • ${profitEdgeDollar >= 0 ? "Profit Leader" : "Cost Deficit"}`;

              const subtitle = isUnderMarket
                ? "Priced below rival benchmark - Safe room to expand unit profit margins"
                : isAboveMarket
                  ? "Priced above rival benchmark - Monitor conversion and protect against margin erosion"
                  : "Priced within $0.50 of competitor - Focus on operational cost advantages and unit profit edge";

              const varianceRows = [
                {
                  id: "price",
                  field: "Selling Price",
                  yours: `$${myEco.price.toFixed(2)}`,
                  comp: `$${compEco.price.toFixed(2)}`,
                  diff:
                    priceGapDollar > 0
                      ? `+$${priceGapDollar.toFixed(2)} (+${priceGapPercent.toFixed(1)}%)`
                      : priceGapDollar < 0
                        ? `-$${Math.abs(priceGapDollar).toFixed(2)} (${priceGapPercent.toFixed(1)}%)`
                        : "$0.00 (Parity)",
                  diffTone: priceGapDollar > 0 ? "critical" : priceGapDollar < 0 ? "success" : undefined,
                  insight: priceGapDollar < -0.5 ? "Under Market (Pricing Room)" : priceGapDollar > 0.5 ? "Above Market (Volume Risk)" : "Market Parity",
                  insightTone: priceGapDollar < -0.5 ? "success" : priceGapDollar > 0.5 ? "critical" : "info",
                },
                {
                  id: "cogs",
                  field: "Product Cost (COGS)",
                  yours: `-$${myEco.cogs.toFixed(2)}`,
                  comp: `-$${compEco.cogs.toFixed(2)}`,
                  diff:
                    cogsDiff < 0
                      ? `-$${Math.abs(cogsDiff).toFixed(2)} (Leaner)`
                      : cogsDiff > 0
                        ? `+$${cogsDiff.toFixed(2)} (Higher)`
                        : "$0.00",
                  diffTone: cogsDiff < 0 ? "success" : cogsDiff > 0 ? "critical" : undefined,
                  insight: cogsDiff < 0 ? "COGS Advantage" : cogsDiff > 0 ? "Procurement Deficit" : "Equal COGS",
                  insightTone: cogsDiff < 0 ? "success" : cogsDiff > 0 ? "critical" : undefined,
                },
                {
                  id: "pkglabor",
                  field: "Packaging & Handling Labor",
                  yours: `-$${myEco.pkgLabor.toFixed(2)}`,
                  comp: `-$${compEco.pkgLabor.toFixed(2)}`,
                  diff:
                    pkgLaborDiff < 0
                      ? `-$${Math.abs(pkgLaborDiff).toFixed(2)}`
                      : pkgLaborDiff > 0
                        ? `+$${pkgLaborDiff.toFixed(2)}`
                        : "$0.00",
                  diffTone: pkgLaborDiff < 0 ? "success" : pkgLaborDiff > 0 ? "critical" : undefined,
                  insight: pkgLaborDiff < 0 ? "Fulfillment Edge" : pkgLaborDiff > 0 ? "Higher Labor" : "Fulfillment Parity",
                  insightTone: pkgLaborDiff < 0 ? "success" : pkgLaborDiff > 0 ? "critical" : undefined,
                },
                {
                  id: "ship",
                  field: "Carrier Shipping Gap",
                  yours: `-$${myEco.ship.toFixed(2)}`,
                  comp: `-$${compEco.ship.toFixed(2)}`,
                  diff:
                    shippingDiff < 0
                      ? `-$${Math.abs(shippingDiff).toFixed(2)}`
                      : shippingDiff > 0
                        ? `+$${shippingDiff.toFixed(2)}`
                        : "$0.00",
                  diffTone: shippingDiff < 0 ? "success" : shippingDiff > 0 ? "critical" : undefined,
                  insight: shippingDiff < 0 ? "Shipping Edge" : shippingDiff > 0 ? "Carrier Deficit" : "Equal Shipping",
                  insightTone: shippingDiff < 0 ? "success" : shippingDiff > 0 ? "critical" : undefined,
                },
                {
                  id: "gw",
                  field: "Payment Gateway Fee",
                  yours: `-$${myEco.gwFee.toFixed(2)}`,
                  comp: `-$${compEco.gwFee.toFixed(2)}`,
                  diff:
                    gatewayDiff < 0
                      ? `-$${Math.abs(gatewayDiff).toFixed(2)}`
                      : gatewayDiff > 0
                        ? `+$${gatewayDiff.toFixed(2)}`
                        : "$0.00",
                  diffTone: gatewayDiff < 0 ? "success" : gatewayDiff > 0 ? "critical" : undefined,
                  insight: "2.9% + $0.30 Rate",
                  insightTone: "info",
                },
                {
                  id: "ads",
                  field: "Ad Spend CAC",
                  yours: `-$${myEco.ads.toFixed(2)}`,
                  comp: `-$${compEco.ads.toFixed(2)}`,
                  diff:
                    adSpendDiff < 0
                      ? `-$${Math.abs(adSpendDiff).toFixed(2)} (Leaner)`
                      : adSpendDiff > 0
                        ? `+$${adSpendDiff.toFixed(2)} (Higher)`
                        : "$0.00",
                  diffTone: adSpendDiff < 0 ? "success" : adSpendDiff > 0 ? "critical" : undefined,
                  insight: adSpendDiff < 0 ? "CAC Efficiency Lead" : adSpendDiff > 0 ? "Higher CAC Burn" : "Equal Ad CAC",
                  insightTone: adSpendDiff < 0 ? "success" : adSpendDiff > 0 ? "critical" : undefined,
                },
                {
                  id: "returns",
                  field: "Amortized Return Loss",
                  yours: `-$${myEco.returns.toFixed(2)}`,
                  comp: `-$${compEco.returns.toFixed(2)}`,
                  diff:
                    returnsDiff < 0
                      ? `-$${Math.abs(returnsDiff).toFixed(2)}`
                      : returnsDiff > 0
                        ? `+$${returnsDiff.toFixed(2)}`
                        : "$0.00",
                  diffTone: returnsDiff < 0 ? "success" : returnsDiff > 0 ? "critical" : undefined,
                  insight: returnsDiff < 0 ? "Lower Return Rate" : returnsDiff > 0 ? "Higher Return Loss" : "Standard 6% Model",
                  insightTone: returnsDiff < 0 ? "success" : returnsDiff > 0 ? "critical" : undefined,
                },
                {
                  id: "totalcost",
                  field: "Total Delivered Cost",
                  yours: `$${myEco.totalDeliveredCost.toFixed(2)}`,
                  comp: `$${compEco.totalDeliveredCost.toFixed(2)}`,
                  diff:
                    totalCostDiff < 0
                      ? `-$${Math.abs(totalCostDiff).toFixed(2)} (Leaner Cost)`
                      : totalCostDiff > 0
                        ? `+$${totalCostDiff.toFixed(2)} (Cost Deficit)`
                        : "$0.00 (Parity)",
                  diffTone: totalCostDiff < 0 ? "success" : totalCostDiff > 0 ? "critical" : undefined,
                  insight: totalCostDiff <= 0 ? "Leaner Total Cost Structure" : "Higher Cost Structure",
                  insightTone: totalCostDiff <= 0 ? "success" : "critical",
                  bold: true,
                },
                {
                  id: "netprofit",
                  field: "Net Profit Per Unit",
                  yours: `$${myEco.netProfit.toFixed(2)}`,
                  comp: `$${compEco.netProfit.toFixed(2)}`,
                  diff:
                    profitEdgeDollar >= 0
                      ? `+$${profitEdgeDollar.toFixed(2)} Net Edge`
                      : `-$${Math.abs(profitEdgeDollar).toFixed(2)} Net Deficit`,
                  diffTone: profitEdgeDollar >= 0 ? "success" : "critical",
                  insight: profitEdgeDollar >= 0 ? "+Your Profit Advantage" : "-Rival Profit Advantage",
                  insightTone: profitEdgeDollar >= 0 ? "success" : "critical",
                  bold: true,
                },
                {
                  id: "netmargin",
                  field: "Net Profit Margin (%)",
                  yours: `${myEco.netMargin.toFixed(1)}%`,
                  comp: `${compEco.netMargin.toFixed(1)}%`,
                  diff:
                    marginGapPercent >= 0
                      ? `+${marginGapPercent.toFixed(1)}% Lead`
                      : `${marginGapPercent.toFixed(1)}% Deficit`,
                  diffTone: marginGapPercent >= 0 ? "success" : "critical",
                  insight: marginGapPercent >= 0 ? "Superior Margin Retention" : "Lower Margin Cushion",
                  insightTone: marginGapPercent >= 0 ? "success" : "critical",
                  bold: true,
                },
              ];

              return (
                <Card>
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                      <InlineStack gap="200" blockAlign="center">
                        <Icon source={SearchIcon} tone="info" />
                        <Text as="h2" variant="headingLg">
                          Head-to-Head Deep Dive: {selectedProduct.title}
                        </Text>
                      </InlineStack>
                      <Button icon={EditIcon} onClick={() => handleOpenEdit(selectedProduct)}>
                        Edit Competitor Economics
                      </Button>
                    </InlineStack>

                    <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                      {/* Merchant */}
                      <Box
                        padding="400"
                        background="bg-surface-secondary"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <BlockStack gap="200">
                          <InlineStack gap="200" blockAlign="center">
                            <Icon source={StoreIcon} />
                            <Text as="h3" variant="headingMd">
                              Your Store Economics
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd">Selling Price:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold">${myEco.price.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Product Cost (COGS):</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.cogs.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Packaging & Handling Labor:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.pkgLabor.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Carrier Shipping Gap:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.ship.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Payment Gateway Fee:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.gwFee.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Ad Spend CAC:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.ads.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Amortized Return Loss:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${myEco.returns.toFixed(2)}</Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" fontWeight="semibold">Total Delivered Cost:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="semibold">${myEco.totalDeliveredCost.toFixed(2)}</Text>
                          </InlineStack>
                          <Box
                            padding="300"
                            background="bg-surface"
                            borderRadius="200"
                            borderWidth="025"
                            borderColor="border"
                          >
                            <InlineStack align="space-between">
                              <Text as="span" variant="headingSm" tone="success">Net Profit:</Text>
                              <Text as="span" variant="headingSm" tone="success">
                                ${myEco.netProfit.toFixed(2)} ({myEco.netMargin.toFixed(1)}%)
                              </Text>
                            </InlineStack>
                          </Box>
                        </BlockStack>
                      </Box>

                      {/* Competitor */}
                      <Box
                        padding="400"
                        background="bg-surface-secondary"
                        borderRadius="200"
                        borderWidth="025"
                        borderColor="border"
                      >
                        <BlockStack gap="200">
                          <InlineStack gap="200" blockAlign="center">
                            <Icon source={TargetIcon} tone="caution" />
                            <Text as="h3" variant="headingMd">
                              {compEco.storeName} Economics
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd">Competitor Price:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold">${compEco.price.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Product Cost (COGS):</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.cogs.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Packaging & Handling Labor:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.pkgLabor.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Carrier Shipping Gap:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.ship.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Payment Gateway Fee:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.gwFee.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Ad Spend CAC:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.ads.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" tone="subdued">Amortized Return Loss:</Text>
                            <Text as="span" variant="bodyMd" tone="subdued">-${compEco.returns.toFixed(2)}</Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" fontWeight="semibold">Total Delivered Cost:</Text>
                            <Text as="span" variant="bodyMd" fontWeight="semibold">${compEco.totalDeliveredCost.toFixed(2)}</Text>
                          </InlineStack>
                          <Box
                            padding="300"
                            background="bg-surface"
                            borderRadius="200"
                            borderWidth="025"
                            borderColor="border"
                          >
                            <InlineStack align="space-between">
                              <Text as="span" variant="headingSm" tone={compEco.netProfit > 0 ? "info" : "critical"}>
                                Competitor Profit:
                              </Text>
                              <Text as="span" variant="headingSm" tone={compEco.netProfit > 0 ? "info" : "critical"}>
                                ${compEco.netProfit.toFixed(2)} ({compEco.netMargin.toFixed(1)}%)
                              </Text>
                            </InlineStack>
                          </Box>
                        </BlockStack>
                      </Box>
                    </InlineGrid>

                    {/* Head-to-Head Variance Matrix Table */}
                    <Card padding="0">
                      <Box padding="400" background="bg-surface-secondary">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <BlockStack gap="050">
                            <Text as="h3" variant="headingMd">
                              Head-to-Head Economics Variance (Direct Difference)
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Itemized cost and margin delta comparing Your Store side-by-side with {compEco.storeName}
                            </Text>
                          </BlockStack>
                          <Badge tone={profitEdgeDollar >= 0 ? "success" : "critical"}>
                            {profitEdgeDollar >= 0
                              ? `+Your Profit Edge: +$${profitEdgeDollar.toFixed(2)}`
                              : `-Competitor Edge: -$${Math.abs(profitEdgeDollar).toFixed(2)}`}
                          </Badge>
                        </InlineStack>
                      </Box>
                      <IndexTable
                        resourceName={{ singular: "metric", plural: "metrics" }}
                        itemCount={varianceRows.length}
                        selectable={false}
                        headings={[
                          { title: "Economics Field" },
                          { title: "Your Store" },
                          { title: compEco.storeName },
                          { title: "Difference (Variance)" },
                          { title: "Economic Insight" },
                        ]}
                      >
                        {varianceRows.map((row, idx) => (
                          <IndexTable.Row id={row.id} key={row.id} position={idx}>
                            <IndexTable.Cell>
                              <Text as="span" variant="bodyMd" fontWeight={row.bold ? "bold" : "semibold"}>
                                {row.field}
                              </Text>
                            </IndexTable.Cell>
                            <IndexTable.Cell>
                              <Text as="span" variant="bodyMd" fontWeight={row.bold ? "bold" : "regular"}>
                                {row.yours}
                              </Text>
                            </IndexTable.Cell>
                            <IndexTable.Cell>
                              <Text as="span" variant="bodyMd" fontWeight={row.bold ? "bold" : "regular"}>
                                {row.comp}
                              </Text>
                            </IndexTable.Cell>
                            <IndexTable.Cell>
                              <Text as="span" variant="bodyMd" fontWeight="semibold" tone={row.diffTone}>
                                {row.diff}
                              </Text>
                            </IndexTable.Cell>
                            <IndexTable.Cell>
                              <Badge tone={row.insightTone}>{row.insight}</Badge>
                            </IndexTable.Cell>
                          </IndexTable.Row>
                        ))}
                      </IndexTable>
                    </Card>

                    {/* Strategic Takeaway & Action Advice Section */}
                    <Banner
                      tone={isUnderMarket ? "success" : isAboveMarket ? "critical" : "info"}
                      title={`Competitor Intelligence Strategic Takeaway - ${badgeLabel}`}
                      action={
                        onNavigate
                          ? {
                            content: "Open Smart Pricing Advisor",
                            onAction: () => onNavigate("smart-pricing-advisor"),
                          }
                          : undefined
                      }
                    >
                      <BlockStack gap="200">
                        <Text as="p" variant="bodySm" tone="subdued">
                          {subtitle}
                        </Text>
                        {isUnderMarket ? (
                          <BlockStack gap="200">
                            <Text as="p" variant="bodyMd">
                              You are currently priced{" "}
                              <Text as="span" fontWeight="bold">
                                ${Math.abs(priceGapDollar).toFixed(2)} lower
                              </Text>{" "}
                              than {compStore} ({Math.abs(priceGapPercent).toFixed(1)}% cheaper).
                            </Text>
                            <Text as="p" variant="bodyMd">
                              <Text as="span" fontWeight="bold">Strategic Pricing Power Action:</Text>{" "}
                              Because your price is comfortably below the competitor benchmark, you have significant pricing power. You can safely increase your selling price by up to{" "}
                              <Text as="span" fontWeight="bold">
                                +${(Math.abs(priceGapDollar) * 0.75).toFixed(2)}
                              </Text>{" "}
                              in the Smart Pricing Advisor to capture higher net profit per unit while preserving your price competitiveness against {compStore}.
                            </Text>
                          </BlockStack>
                        ) : isAboveMarket ? (
                          <BlockStack gap="200">
                            <Text as="p" variant="bodyMd">
                              You are priced{" "}
                              <Text as="span" fontWeight="bold">
                                ${priceGapDollar.toFixed(2)} higher
                              </Text>{" "}
                              than {compStore} (+{priceGapPercent.toFixed(1)}% more expensive).
                            </Text>
                            {compEco.netProfit <= 0 ? (
                              <Text as="p" variant="bodyMd">
                                <Text as="span" fontWeight="bold">Price War Defense:</Text>{" "}
                                {compStore} is selling at a net loss or razor-thin margin (${compEco.netProfit.toFixed(2)}). Do NOT start a destructive price war by slashing your prices to match them. Maintain your margin-healthy price and differentiate via premium bundle offers, warranties, or faster shipping.
                              </Text>
                            ) : (
                              <Text as="p" variant="bodyMd">
                                <Text as="span" fontWeight="bold">Competitive Optimization:</Text>{" "}
                                If sales velocity or conversion drops, navigate to the Smart Pricing Advisor to model safe price adjustments, or audit your supplier COGS and carrier shipping in the Hidden Cost Detector to close the gap without sacrificing profit margins.
                              </Text>
                            )}
                          </BlockStack>
                        ) : (
                          <BlockStack gap="200">
                            <Text as="p" variant="bodyMd">
                              Your selling price is{" "}
                              <Text as="span" fontWeight="bold">matched evenly</Text>{" "}
                              with {compStore} (within $0.50 price parity).
                            </Text>
                            {profitEdgeDollar >= 0 ? (
                              <Text as="p" variant="bodyMd">
                                <Text as="span" fontWeight="bold">Strategic Profit Edge:</Text>{" "}
                                You hold a{" "}
                                <Text as="span" fontWeight="bold">
                                  +${profitEdgeDollar.toFixed(2)} net profit edge
                                </Text>{" "}
                                per unit over {compStore} due to superior cost controls and leaner overhead.
                              </Text>
                            ) : (
                              <Text as="p" variant="bodyMd">
                                <Text as="span" fontWeight="bold">Cost Reduction Opportunity:</Text>{" "}
                                {compStore} captures{" "}
                                <Text as="span" fontWeight="bold">
                                  ${Math.abs(profitEdgeDollar).toFixed(2)} more profit per unit
                                </Text>{" "}
                                despite identical pricing. Review the Hidden Cost Detector to identify potential savings across procurement COGS, gateway fees, and shipping.
                              </Text>
                            )}
                          </BlockStack>
                        )}
                      </BlockStack>
                    </Banner>
                  </BlockStack>
                </Card>
              );
            })()}
          </BlockStack>
        )}

        {/* Edit Competitor Calculation Modal */}
        <Modal
          open={isEditModalOpen && Boolean(selectedProduct)}
          onClose={() => setIsEditModalOpen(false)}
          title={
            selectedProduct
              ? `Edit Competitor Economics: ${selectedProduct.title}`
              : "Edit Competitor Economics"
          }
          primaryAction={{
            content: savingEdit ? "Saving..." : "Save Calculation",
            onAction: handleSaveCompetitor,
            loading: savingEdit,
            disabled: savingEdit,
          }}
          secondaryActions={[
            {
              content: "Cancel",
              onAction: () => setIsEditModalOpen(false),
              disabled: savingEdit,
            },
          ]}
        >
          <Modal.Section>
            <Box paddingInline={{ xs: "300", sm: "0" }}>
              <BlockStack gap="400">
                <Text as="p" variant="bodySm" tone="subdued">
                  Configure competitor economics fields matching your store loaded cost structure to model head-to-head unit profitability and price gaps accurately.
                </Text>

                <TextField
                  label="Competitor Store Name"
                  value={editForm.storeName}
                  onChange={(value) => setEditForm((prev) => ({ ...prev, storeName: value }))}
                  placeholder="e.g. Amazon, Rival Boutique, Walmart"
                  autoComplete="off"
                />

                <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                  <DollarField
                    label="Competitor Selling Price ($)"
                    step="0.01"
                    value={editForm.salePrice}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, salePrice: value }))}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Product Cost (COGS) ($)"
                    step="0.01"
                    value={editForm.cogs}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, cogs: value }))}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Packaging & Handling Labor ($)"
                    step="0.01"
                    value={editForm.pkgLabor}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, pkgLabor: value }))}
                    helpText="Standard: $3.00 ($1.80 materials + $1.20 labor)"
                    autoComplete="off"
                  />
                  <DollarField
                    label="Carrier Shipping Gap ($)"
                    step="0.01"
                    value={editForm.shippingCost}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, shippingCost: value }))}
                    helpText="Standard carrier deficit: $2.50"
                    autoComplete="off"
                  />
                  <DollarField
                    label="Payment Gateway Fee ($)"
                    step="0.01"
                    value={editForm.gatewayFee}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, gatewayFee: value }))}
                    helpText="Leave blank for auto 2.9% + $0.30"
                    autoComplete="off"
                  />
                  <DollarField
                    label="Ad Spend CAC ($)"
                    step="0.01"
                    value={editForm.adSpendPerUnit}
                    onChange={(value) => setEditForm((prev) => ({ ...prev, adSpendPerUnit: value }))}
                    autoComplete="off"
                  />
                </InlineGrid>

                <DollarField
                  label="Amortized Return Loss ($)"
                  step="0.01"
                  value={editForm.returnLoss}
                  onChange={(value) => setEditForm((prev) => ({ ...prev, returnLoss: value }))}
                  helpText="Standard 6% return rate model (~$0.90)"
                  autoComplete="off"
                />
              </BlockStack>
            </Box>
          </Modal.Section>
        </Modal>
      </Box>
    </Page>
  );
}
