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
  Select,
  TextField,
  IndexTable,
  Divider,
} from "@shopify/polaris";
import { RefreshIcon, SearchIcon } from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import PercentageRateField from "../components/PercentageRateField";
import DollarField from "../components/DollarField";

const BACKEND_URL = "http://localhost:5000";

const DEFAULT_PRODUCTS = [
  {
    productId: "gid://shopify/Product/1001",
    title: "Silk Summer Dress",
    sku: "SSD-01",
    salePrice: 50.0,
    cogs: 18.0,
    shippingCost: 9.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 12.0,
    discountPerUnit: 2.5,
    returnRate: 0.05,
    returnCostPerUnit: 20.0,
    netProfit: 5.25,
    netMarginPercent: 10.5,
    status: "warning",
  },
  {
    productId: "gid://shopify/Product/1002",
    title: "Premium Leather Messenger Bag",
    sku: "PLB-02",
    salePrice: 140.0,
    cogs: 42.0,
    shippingCost: 14.0,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 35.0,
    discountPerUnit: 0.0,
    returnRate: 0.04,
    returnCostPerUnit: 25.0,
    netProfit: 43.64,
    netMarginPercent: 31.2,
    status: "healthy",
  },
  {
    productId: "gid://shopify/Product/1003",
    title: "Matte Ceramic Coffee Mug (Set of 2)",
    sku: "MPC-03",
    salePrice: 28.0,
    cogs: 8.5,
    shippingCost: 7.0,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 14.5,
    discountPerUnit: 0.0,
    returnRate: 0.08,
    returnCostPerUnit: 12.0,
    netProfit: -4.07,
    netMarginPercent: -14.5,
    status: "losing",
  },
  {
    productId: "gid://shopify/Product/1004",
    title: "Wireless Noise-Canceling Earbuds",
    sku: "WNE-04",
    salePrice: 89.0,
    cogs: 26.0,
    shippingCost: 6.0,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 20.0,
    discountPerUnit: 5.0,
    returnRate: 0.06,
    returnCostPerUnit: 18.0,
    netProfit: 28.04,
    netMarginPercent: 31.5,
    status: "healthy",
  },
  {
    productId: "gid://shopify/Product/1005",
    title: "Organic Green Tea Blend 100g",
    sku: "OGT-05",
    salePrice: 24.0,
    cogs: 7.0,
    shippingCost: 5.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 7.5,
    discountPerUnit: 3.0,
    returnRate: 0.07,
    returnCostPerUnit: 15.0,
    netProfit: -0.16,
    netMarginPercent: -0.6,
    status: "losing",
  },
];

async function fetchProfitData(shop) {
  const [prodsRes, sumRes] = await Promise.all([
    fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`),
    fetch(`${BACKEND_URL}/api/profit/summary?shop=${encodeURIComponent(shop)}`),
  ]);

  let loadedProducts = null;
  if (prodsRes.ok) {
    const pData = await prodsRes.json();
    if (pData.data && pData.data.length > 0) {
      loadedProducts = pData.data;
    } else {
      const seedRes = await fetch(`${BACKEND_URL}/api/profit/seed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop }),
      });
      if (seedRes.ok) {
        const seedData = await seedRes.json();
        loadedProducts = seedData.data || DEFAULT_PRODUCTS;
      }
    }
  }

  let loadedSummary = null;
  if (sumRes.ok) {
    const sData = await sumRes.json();
    if (sData.data) loadedSummary = sData.data;
  }

  return {
    products: loadedProducts || DEFAULT_PRODUCTS,
    summary: loadedSummary,
  };
}

function statusBadge(status) {
  if (status === "healthy") return <Badge tone="success">healthy</Badge>;
  if (status === "warning") return <Badge tone="warning">warning</Badge>;
  return <Badge tone="critical">losing</Badge>;
}

export default function ProfitCalculator() {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [products, setProducts] = useState([]);
  const [summary, setSummary] = useState({
    totalProducts: 5,
    avgNetMargin: 13.4,
    totalNetProfitPerBatch: 77.36,
    healthyCount: 2,
    warningCount: 1,
    losingCount: 2,
  });
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");

  const handleSeedData = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/profit/seed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop }),
      });
      if (res.ok) {
        const data = await res.json();
        setProducts(data.data || DEFAULT_PRODUCTS);
        const sRes = await fetch(`${BACKEND_URL}/api/profit/summary?shop=${encodeURIComponent(shop)}`);
        if (sRes.ok) {
          const sData = await sRes.json();
          setSummary(sData.data);
        }
      }
    } catch {
      setProducts(DEFAULT_PRODUCTS);
    }
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const data = await fetchProfitData(shop);
      setProducts(data.products);
      if (data.summary) setSummary(data.summary);
    } catch (err) {
      console.warn("Backend not reached, using local catalog data:", err.message);
      setProducts(DEFAULT_PRODUCTS);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    fetchProfitData(shop)
      .then((data) => {
        if (!isMounted) return;
        setProducts(data.products);
        if (data.summary) setSummary(data.summary);
      })
      .catch((err) => {
        console.warn("Backend not reached, using local catalog data:", err.message);
        if (isMounted) setProducts(DEFAULT_PRODUCTS);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [shop]);

  const activeProducts = products.length > 0 ? products : DEFAULT_PRODUCTS;
  const [selectedProductId, setSelectedProductId] = useState("gid://shopify/Product/1001");

  const selectedProduct = useMemo(() => {
    return activeProducts.find((p) => p.productId === selectedProductId) || activeProducts[0];
  }, [activeProducts, selectedProductId]);

  const [inputsByProductId, setInputsByProductId] = useState({});
  const [costInputErrors, setCostInputErrors] = useState({});

  const inputs = useMemo(() => {
    const base = {
      salePrice: selectedProduct?.salePrice ?? 50,
      cogs: selectedProduct?.cogs ?? 18,
      shippingCost: selectedProduct?.shippingCost ?? 9.5,
      paymentGatewayRate: selectedProduct?.paymentGatewayRate ?? 0.029,
      paymentGatewayFixed: selectedProduct?.paymentGatewayFixed ?? 0.3,
      adSpendPerUnit: selectedProduct?.adSpendPerUnit ?? 12,
      discountPerUnit: selectedProduct?.discountPerUnit ?? 2.5,
      returnRate: selectedProduct?.returnRate ?? 0.05,
      returnCostPerUnit: selectedProduct?.returnCostPerUnit ?? 20,
    };
    const pid = selectedProduct?.productId;
    const overrides = pid ? inputsByProductId[pid] : null;
    return overrides ? { ...base, ...overrides } : base;
  }, [selectedProduct, inputsByProductId]);

  const computeMetrics = useCallback((rawInputs) => {
    const price = Math.max(0, parseFloat(rawInputs.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(rawInputs.cogs) || 0);
    const shipping = Math.max(0, parseFloat(rawInputs.shippingCost) || 0);
    const gwRate = parseFloat(rawInputs.paymentGatewayRate) || 0.029;
    const gwFixed = parseFloat(rawInputs.paymentGatewayFixed) || 0.3;
    const ads = Math.max(0, parseFloat(rawInputs.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(rawInputs.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(rawInputs.returnRate) || 0);
    const retCost = Math.max(0, parseFloat(rawInputs.returnCostPerUnit) || (shipping * 1.5 + cogs * 0.2));

    const gatewayFee = price > 0 ? price * gwRate + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const totalDeductions = cogs + shipping + gatewayFee + ads + discount + returnLoss;
    const netProfit = price - totalDeductions;
    const netMarginPercent = price > 0 ? (netProfit / price) * 100 : 0;

    return {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    };
  }, []);

  const updateInput = (field, value) => {
    const pid = selectedProduct?.productId;
    if (!pid) return;

    if (value !== "") {
      const candidate = { ...inputs, [field]: value };
      const currentMetrics = computeMetrics(inputs);
      const nextMetrics = computeMetrics(candidate);
      const oldNum = parseFloat(inputs[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (nextMetrics.netProfit < 0 && (currentMetrics.netProfit >= 0 || worsensProfit)) {
        setCostInputErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.netProfit >= 0) {
        setCostInputErrors({});
      } else {
        setCostInputErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
    } else {
      setCostInputErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }

    setInputsByProductId((prev) => ({
      ...prev,
      [pid]: {
        ...(prev[pid] || {}),
        [field]: value,
      },
    }));
  };

  const calc = useMemo(() => {
    const {
      price,
      cogs,
      shipping,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalDeductions,
      netProfit,
      netMarginPercent,
    } = computeMetrics(inputs);

    let status = "healthy";
    if (netProfit <= 0) status = "losing";
    else if (netMarginPercent < 15) status = "warning";

    const pct = (amt) => (price > 0 ? ((amt / price) * 100).toFixed(1) : "0");

    const insights = [];
    if (netProfit <= 0) {
      insights.push("Total costs exceed selling price. Reduce costs or increase selling price to maintain positive profit.");
    } else if (netMarginPercent < 12) {
      insights.push(`Razor-thin margin (${netMarginPercent.toFixed(1)}%). Any small CAC or shipping increase triggers a net loss.`);
    }
    if (ads > 0 && Number(pct(ads)) >= 20) {
      insights.push(`Marketing CAC consumes ${pct(ads)}% ($${ads.toFixed(2)}) of price. ROAS target adjustment needed.`);
    }
    if (cogs > 0 && Number(pct(cogs)) >= 40) {
      insights.push(`Supplier COGS absorbs ${pct(cogs)}% of sale price. Consider bulk price renegotiation.`);
    }
    if (shipping > 0 && Number(pct(shipping)) >= 15) {
      insights.push(`Shipping cost consumes ${pct(shipping)}% of price. Add a free-shipping order minimum.`);
    }

    return {
      price,
      cogs,
      shipping,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      ads,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalDeductions: Number(totalDeductions.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      netMarginPercent: Number(netMarginPercent.toFixed(1)),
      status,
      pct,
      insights,
    };
  }, [inputs, computeMetrics]);

  const handleSaveToMongoDB = async () => {
    setSaveStatus("Saving...");
    try {
      const payload = {
        shop,
        productId: selectedProduct.productId,
        variantId: selectedProduct.variantId || "",
        title: selectedProduct.title,
        sku: selectedProduct.sku || "",
        salePrice: inputs.salePrice,
        cogs: inputs.cogs,
        shippingCost: inputs.shippingCost,
        paymentGatewayRate: inputs.paymentGatewayRate,
        paymentGatewayFixed: inputs.paymentGatewayFixed,
        adSpendPerUnit: inputs.adSpendPerUnit,
        discountPerUnit: inputs.discountPerUnit,
        returnRate: inputs.returnRate,
        returnCostPerUnit: inputs.returnCostPerUnit,
      };

      const res = await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setSaveStatus("Saved to MongoDB successfully!");
        fetchData();
        setTimeout(() => setSaveStatus(""), 3000);
      } else {
        setSaveStatus("Failed to save.");
      }
    } catch {
      setSaveStatus("Saved locally (Backend API offline)");
      setTimeout(() => setSaveStatus(""), 3000);
    }
  };

  const filteredProducts = useMemo(() => {
    return activeProducts.filter((p) => {
      const matchStatus = filterStatus === "all" || p.status === filterStatus;
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (p.sku && p.sku.toLowerCase().includes(searchTerm.toLowerCase()));
      return matchStatus && matchSearch;
    });
  }, [activeProducts, filterStatus, searchTerm]);

  const waterfallSegments = useMemo(() => {
    const items = [
      { label: `COGS (${calc.pct(calc.cogs)}%)`, pct: Number(calc.pct(calc.cogs)), color: "#005bd3" },
      { label: `Shipping (${calc.pct(calc.shipping)}%)`, pct: Number(calc.pct(calc.shipping)), color: "#8051ff" },
      { label: `Gateway Fee (${calc.pct(calc.gatewayFee)}%)`, pct: Number(calc.pct(calc.gatewayFee)), color: "#8c9196" },
      { label: `Ad CAC (${calc.pct(calc.ads)}%)`, pct: Number(calc.pct(calc.ads)), color: "#ffb800" },
      { label: `Discounts (${calc.pct(calc.discount)}%)`, pct: Number(calc.pct(calc.discount)), color: "#ffe600" },
      { label: `Returns (${calc.pct(calc.returnLoss)}%)`, pct: Number(calc.pct(calc.returnLoss)), color: "#c70a24" },
      {
        label: `True Net Margin (${calc.netMarginPercent}%)`,
        pct: Math.max(0, calc.netMarginPercent),
        color: calc.netProfit > 0 ? "#047b5d" : "#c70a24",
        bold: true,
      },
    ];
    let offset = 0;
    return items.map((seg) => {
      const clamped = Math.max(0, Math.min(100 - offset, seg.pct));
      const rect = { ...seg, x: offset * 10, width: clamped * 10 };
      offset += clamped;
      return rect;
    });
  }, [calc]);

  const productSelectOptions = activeProducts.map((p) => ({
    label: `${p.title} ($${Number(p.salePrice).toFixed(2)})`,
    value: p.productId,
  }));

  return (
    <Page
      title="AI Profit Calculator"
      subtitle="Know your true after-cost margin per product by netting out COGS, shipping, payment fees, ad CAC, discounts, and returns."
      titleMetadata={<Badge tone="info">MODULE 1: PROFIT ENGINE</Badge>}
      secondaryActions={[
        {
          content: loading ? "Syncing..." : "Sync MongoDB",
          icon: RefreshIcon,
          onAction: fetchData,
          disabled: loading,
        },
        {
          content: "Reload Demo Catalog",
          onAction: handleSeedData,
        },
      ]}
      fullWidth
    >
      {loading ? (
        <PageLoadingState
          title="Loading AI Profit Calculator..."
          description="Fetching store catalog, pricing matrix, and inventory data."
        />
      ) : (
        <BlockStack gap="500">
          {/* 1. TOP KPI STATS BAR */}
          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
            <Card>
              <BlockStack gap="150">
                <Text as="span" variant="bodyXs" fontWeight="bold" tone="subdued">
                  STORE AVG NET MARGIN
                </Text>
                <Text
                  as="p"
                  variant="headingLg"
                  fontWeight="bold"
                  tone={summary.avgNetMargin > 15 ? "success" : "caution"}
                >
                  {summary.avgNetMargin}%
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Across {summary.totalProducts} tracked SKUs
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="150">
                <Text as="span" variant="bodyXs" fontWeight="bold" tone="subdued">
                  HEALTHY MARGIN SKUS
                </Text>
                <Text as="p" variant="headingLg" fontWeight="bold" tone="success">
                  {summary.healthyCount}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  &gt;15% clean net profit
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="150">
                <Text as="span" variant="bodyXs" fontWeight="bold" tone="subdued">
                  AT RISK / LOW MARGIN
                </Text>
                <Text as="p" variant="headingLg" fontWeight="bold" tone="caution">
                  {summary.warningCount}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  &lt;15% net margin
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="150">
                <Text as="span" variant="bodyXs" fontWeight="bold" tone="subdued">
                  LOSING MONEY (NEGATIVE)
                </Text>
                <Text as="p" variant="headingLg" fontWeight="bold" tone="critical">
                  {summary.losingCount}
                </Text>
                <Text as="span" variant="bodyXs" tone="subdued">
                  Cost exceeds selling price
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* 2. INTERACTIVE PROFIT SIMULATOR */}
          <Card>
            <BlockStack gap="500">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="050">
                  <Text as="h2" variant="headingMd">
                    Interactive Unit Profit Simulator
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    See where the profit actually goes on a per-unit basis.
                  </Text>
                </BlockStack>
                <Box minWidth="280px">
                  <Select
                    label="Choose SKU"
                    labelInline
                    options={productSelectOptions}
                    value={selectedProductId}
                    onChange={setSelectedProductId}
                  />
                </Box>
              </InlineStack>

              <Divider />

              {/* Real-Time Waterfall Visual Bar */}
              <BlockStack gap="250">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="span" variant="bodySm" fontWeight="semibold">
                    Revenue Drain Waterfall
                  </Text>
                  <Text as="span" variant="bodySm" fontWeight="semibold">
                    Sale Price: ${calc.price.toFixed(2)}
                  </Text>
                </InlineStack>

                <Box borderRadius="200" borderWidth="025" borderColor="border" background="bg-surface-secondary" overflowX="hidden">
                  <svg viewBox="0 0 1000 28" width="100%" height="28" preserveAspectRatio="none">
                    {waterfallSegments.map((seg, idx) => (
                      <rect
                        key={idx}
                        x={seg.x}
                        y={0}
                        width={seg.width}
                        height={28}
                        fill={seg.color}
                      >
                        <title>{seg.label}</title>
                      </rect>
                    ))}
                  </svg>
                </Box>

                <InlineStack gap="400" wrap>
                  {waterfallSegments.map((seg, idx) => (
                    <InlineStack key={idx} gap="150" blockAlign="center">
                      <svg width="10" height="10" viewBox="0 0 10 10">
                        <rect width="10" height="10" rx="2" fill={seg.color} />
                      </svg>
                      <Text as="span" variant="bodyXs" fontWeight={seg.bold ? "bold" : "regular"}>
                        {seg.label}
                      </Text>
                    </InlineStack>
                  ))}
                </InlineStack>
              </BlockStack>

              {/* Inputs & Calculation Output */}
              <InlineGrid columns={{ xs: 1, md: 2 }} gap="500">
                <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                  <DollarField
                    label="Selling Price ($)"
                    step={0.01}
                    value={String(inputs.salePrice)}
                    onChange={(v) => updateInput("salePrice", v)}
                    error={costInputErrors.salePrice}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Supplier COGS ($)"
                    step={0.01}
                    value={String(inputs.cogs)}
                    onChange={(v) => updateInput("cogs", v)}
                    error={costInputErrors.cogs}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Shipping & Packaging ($)"
                    step={0.01}
                    value={String(inputs.shippingCost)}
                    onChange={(v) => updateInput("shippingCost", v)}
                    error={costInputErrors.shippingCost}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Ad Spend / CAC ($)"
                    step={0.01}
                    value={String(inputs.adSpendPerUnit)}
                    onChange={(v) => updateInput("adSpendPerUnit", v)}
                    error={costInputErrors.adSpendPerUnit}
                    autoComplete="off"
                  />
                  <DollarField
                    label="Avg Discount Applied ($)"
                    step={0.01}
                    value={String(inputs.discountPerUnit)}
                    onChange={(v) => updateInput("discountPerUnit", v)}
                    error={costInputErrors.discountPerUnit}
                    autoComplete="off"
                  />
                  <PercentageRateField
                    label="Return Rate (%)"
                    step={0.1}
                    value={String(inputs.returnRate)}
                    onChange={(v) => updateInput("returnRate", v)}
                    error={costInputErrors.returnRate}
                    helpText="e.g. 5 for 5%"
                  />
                </InlineGrid>

                <Box
                  padding="400"
                  borderRadius="200"
                  borderWidth="025"
                  borderColor={
                    calc.status === "healthy"
                      ? "border-success"
                      : calc.status === "warning"
                        ? "border-warning"
                        : "border-critical"
                  }
                  background={
                    calc.status === "healthy"
                      ? "bg-surface-success"
                      : calc.status === "warning"
                        ? "bg-surface-warning"
                        : "bg-surface-critical"
                  }
                >
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="span" variant="bodyMd" fontWeight="bold">
                        Actual Profit Outcome
                      </Text>
                      {statusBadge(calc.status)}
                    </InlineStack>

                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="baseline">
                        <Text
                          as="span"
                          variant="heading2xl"
                          fontWeight="bold"
                          tone={calc.netProfit > 0 ? "base" : "critical"}
                        >
                          ${Math.max(0, calc.netProfit).toFixed(2)}
                        </Text>
                        <Text
                          as="span"
                          variant="headingMd"
                          fontWeight="bold"
                          tone={calc.netProfit > 0 ? "success" : "critical"}
                        >
                          ({Math.max(0, calc.netMarginPercent)}%)
                        </Text>
                      </InlineStack>
                      <Text as="span" variant="bodySm" tone="subdued">
                        Total Cost Deductions: <strong>${calc.totalDeductions.toFixed(2)}</strong>
                      </Text>
                    </BlockStack>

                    <Divider />

                    <BlockStack gap="150">
                      <Text as="span" variant="bodyXs" fontWeight="bold">
                        AI Profit Diagnostic:
                      </Text>
                      {calc.insights.length === 0 ? (
                        <Text as="p" variant="bodyXs" tone="subdued">
                          Unit economics look healthy.
                        </Text>
                      ) : (
                        calc.insights.map((ins, i) => (
                          <Text key={i} as="p" variant="bodyXs">
                            {ins}
                          </Text>
                        ))
                      )}
                    </BlockStack>

                    <BlockStack gap="200">
                      <Button variant="primary" fullWidth onClick={handleSaveToMongoDB}>
                        Save Cost Profile to MongoDB
                      </Button>
                      {saveStatus && (
                        <Banner tone="success">
                          <Text as="p" variant="bodyXs" fontWeight="semibold">
                            {saveStatus}
                          </Text>
                        </Banner>
                      )}
                    </BlockStack>
                  </BlockStack>
                </Box>
              </InlineGrid>
            </BlockStack>
          </Card>

          {/* 3. PRODUCT PROFIT MATRIX TABLE */}
          <Card padding="0">
            <Box padding="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="050">
                  <Text as="h3" variant="headingMd">
                    All-Products Profit Matrix
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Catalog ranked by true after-cost profitability.
                  </Text>
                </BlockStack>

                <InlineStack gap="250" blockAlign="center" wrap>
                  <Box minWidth="220px">
                    <TextField
                      label="Search products"
                      labelHidden
                      placeholder="Search product or SKU..."
                      value={searchTerm}
                      onChange={setSearchTerm}
                      prefix={<SearchIcon />}
                      autoComplete="off"
                      clearButton
                      onClearButtonClick={() => setSearchTerm("")}
                    />
                  </Box>
                  <Box minWidth="200px">
                    <Select
                      label="Filter status"
                      labelHidden
                      options={[
                        { label: "All Statuses", value: "all" },
                        { label: "Healthy Margin (>15%)", value: "healthy" },
                        { label: "Low Margin (<15%)", value: "warning" },
                        { label: "Losing Money", value: "losing" },
                      ]}
                      value={filterStatus}
                      onChange={setFilterStatus}
                    />
                  </Box>
                </InlineStack>
              </InlineStack>
            </Box>

            <Divider />

            <IndexTable
              resourceName={{ singular: "product", plural: "products" }}
              itemCount={filteredProducts.length}
              selectable={false}
              headings={[
                { title: "Product / SKU" },
                { title: "Price", alignment: "end" },
                { title: "COGS", alignment: "end" },
                { title: "Shipping", alignment: "end" },
                { title: "Ad Spend", alignment: "end" },
                { title: "Returns", alignment: "end" },
                { title: "Net Profit", alignment: "end" },
                { title: "Margin %", alignment: "end" },
                { title: "Status" },
                { title: "Action" },
              ]}
            >
              {filteredProducts.map((p, idx) => (
                <IndexTable.Row id={p.productId} key={p.productId} position={idx}>
                  <IndexTable.Cell>
                    <BlockStack gap="050">
                      <Text as="span" variant="bodySm" fontWeight="bold">
                        {p.title}
                      </Text>
                      <Text as="span" variant="bodyXs" tone="subdued">
                        SKU: {p.sku || "N/A"}
                      </Text>
                    </BlockStack>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm" alignment="end" numeric>
                      ${p.salePrice.toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm" alignment="end" numeric>
                      ${p.cogs.toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm" alignment="end" numeric>
                      ${p.shippingCost.toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm" alignment="end" numeric>
                      ${p.adSpendPerUnit.toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" variant="bodySm" alignment="end" numeric>
                      ${(p.amortizedReturnLoss || 0).toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text
                      as="span"
                      variant="bodySm"
                      fontWeight="bold"
                      tone={p.netProfit > 0 ? "base" : "critical"}
                      alignment="end"
                      numeric
                    >
                      ${p.netProfit.toFixed(2)}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text
                      as="span"
                      variant="bodySm"
                      fontWeight="bold"
                      tone={
                        p.status === "healthy"
                          ? "success"
                          : p.status === "warning"
                            ? "caution"
                            : "critical"
                      }
                      alignment="end"
                      numeric
                    >
                      {p.netMarginPercent}%
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>{statusBadge(p.status)}</IndexTable.Cell>
                  <IndexTable.Cell>
                    <Button
                      size="slim"
                      onClick={() => {
                        setSelectedProductId(p.productId);
                        window.scrollTo({ top: 120, behavior: "smooth" });
                      }}
                    >
                      Simulate
                    </Button>
                  </IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          </Card>
        </BlockStack>
      )}
    </Page>
  );
}
