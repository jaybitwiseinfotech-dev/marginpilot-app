import { useState, useEffect, useMemo } from "react";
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
  EmptyState,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  ChartDonutIcon,
  DiscountIcon,
  ReturnIcon,
  CreditCardIcon,
  ExportIcon,
  LightbulbIcon,
  AdjustIcon,
  MegaphoneIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";

const BACKEND_URL = "http://localhost:5000";

async function fetchLeakageProducts(shop) {
  const res = await fetch(`${BACKEND_URL}/api/profit-leakage/products?shop=${encodeURIComponent(shop)}`);
  if (res.ok) {
    const json = await res.json();
    if (json.data && json.data.length > 0) {
      return json.data;
    }
  }

  const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
  if (pRes.ok) {
    const pJson = await pRes.json();
    const items = (pJson.data || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );
    if (items.length > 0) {
      return items;
    }
  }

  return null;
}

export default function ProfitLeakageDetector({ onNavigate }) {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [loading, setLoading] = useState(true);
  const [catalog, setCatalog] = useState([]);
  const [searchValue, setSearchValue] = useState("");
  const [selectedSeverity, setSelectedSeverity] = useState("ALL");
  const [sortBy, setSortBy] = useState("total_leak_desc");

  const [activeModalProduct, setActiveModalProduct] = useState(null);
  const [plugSimulationDiscount, setPlugSimulationDiscount] = useState("0");
  const [plugSimulationReturnRate, setPlugSimulationReturnRate] = useState("0");

  const defaultSeeds = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        cogs: 22.0,
        shippingCost: 6.5,
        gatewayFee: 2.33,
        discountPerUnit: 12.0,
        returnRate: 0.075,
        returnCostPerUnit: 15.0,
        returnLoss: 1.13,
        adSpendPerUnit: 24.0,
        monthlyVolume: 1650,
      },
      {
        productId: "demo-2",
        title: 'Minimalist Matte Laptop Sleeve 14"',
        sku: "SLV-MATTE-14",
        imageUrl: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=150&auto=format&fit=crop",
        salePrice: 34.5,
        cogs: 8.5,
        shippingCost: 4.5,
        gatewayFee: 1.3,
        discountPerUnit: 7.5,
        returnRate: 0.045,
        returnCostPerUnit: 10.0,
        returnLoss: 0.45,
        adSpendPerUnit: 11.0,
        monthlyVolume: 600,
      },
      {
        productId: "demo-3",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        cogs: 28.0,
        shippingCost: 8.5,
        gatewayFee: 1.89,
        discountPerUnit: 8.0,
        returnRate: 0.085,
        returnCostPerUnit: 20.0,
        returnLoss: 1.7,
        adSpendPerUnit: 16.5,
        monthlyVolume: 340,
      },
      {
        productId: "demo-4",
        title: "Wireless Ergonomic Mechanical Keyboard",
        sku: "KB-WL-01",
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        cogs: 42.0,
        shippingCost: 8.5,
        gatewayFee: 4.07,
        discountPerUnit: 5.0,
        returnRate: 0.025,
        returnCostPerUnit: 18.0,
        returnLoss: 0.45,
        adSpendPerUnit: 14.5,
        monthlyVolume: 850,
      },
      {
        productId: "demo-5",
        title: "Multi-Angle Aluminium Laptop Stand",
        sku: "ALU-STND-05",
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 59.0,
        cogs: 16.0,
        shippingCost: 7.0,
        gatewayFee: 2.01,
        discountPerUnit: 4.0,
        returnRate: 0.03,
        returnCostPerUnit: 14.0,
        returnLoss: 0.42,
        adSpendPerUnit: 11.0,
        monthlyVolume: 820,
      },
      {
        productId: "demo-6",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        imageUrl: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=150&auto=format&fit=crop",
        salePrice: 24.99,
        cogs: 6.8,
        shippingCost: 3.8,
        gatewayFee: 1.02,
        discountPerUnit: 2.0,
        returnRate: 0.015,
        returnCostPerUnit: 8.0,
        returnLoss: 0.12,
        adSpendPerUnit: 4.8,
        monthlyVolume: 1200,
      },
    ],
    []
  );

  useEffect(() => {
    let isMounted = true;
    fetchLeakageProducts(shop)
      .then((items) => {
        if (!isMounted) return;
        setCatalog(items || defaultSeeds);
      })
      .catch((err) => {
        console.warn("Backend not available, using demo catalog:", err.message);
        if (isMounted) setCatalog(defaultSeeds);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [shop, defaultSeeds]);

  const analyzedProducts = useMemo(() => {
    const sourceList = catalog.length > 0 ? catalog : defaultSeeds;

    const list = sourceList.map((p, idx) => {
      const salePrice = Math.max(0, parseFloat(p.salePrice) || 0);
      const cogs = Math.max(0, parseFloat(p.cogs) || 0);
      const packagingCost = Math.max(0, parseFloat(p.packagingCost) || 1.8);
      const handlingLabor = Math.max(0, parseFloat(p.handlingLabor) || 1.2);
      const carrierDeficit = Math.max(0, parseFloat(p.carrierDeficit) || 0);
      const shippingCost = Math.max(0, parseFloat(p.shippingCost) || 0);
      const adSpendPerUnit = Math.max(0, parseFloat(p.adSpendPerUnit) || 0);
      const discountPerUnit = Math.max(0, parseFloat(p.discountPerUnit) || 0);

      const gwRate = parseFloat(p.gatewayRate ?? p.paymentGatewayRate ?? 0.029);
      const gwFixed = parseFloat(p.gatewayFixed ?? p.paymentGatewayFixed ?? 0.3);
      const gatewayFee = salePrice > 0 ? Number((salePrice * gwRate + gwFixed).toFixed(2)) : 0;

      const returnRate = p.returnRate !== undefined ? parseFloat(p.returnRate) : 0.06;
      const returnCostPerUnit = parseFloat(p.returnCost ?? p.returnCostPerUnit) || 15.0;
      const savedAmortized = parseFloat(p.amortizedReturnLoss);
      const returnLoss =
        !isNaN(savedAmortized) && savedAmortized > 0
          ? savedAmortized
          : Number((returnRate * returnCostPerUnit).toFixed(2));

      const monthlyVolume = Math.max(
        1,
        parseInt(p.monthlyVolume, 10) || Math.max(20, Math.round(150 - idx * 15))
      );

      const grossRevenue = Number((salePrice * monthlyVolume).toFixed(2));
      const totalDeductions = Number(
        (
          cogs +
          packagingCost +
          handlingLabor +
          carrierDeficit +
          shippingCost +
          gatewayFee +
          discountPerUnit +
          returnLoss +
          adSpendPerUnit
        ).toFixed(2)
      );
      const netProfit = Number((salePrice - totalDeductions).toFixed(2));
      const netMarginPercent = salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

      const unitTotalLeak = Number(
        (discountPerUnit + gatewayFee + returnLoss + adSpendPerUnit).toFixed(2)
      );
      const monthlyDiscountLoss = Number((discountPerUnit * monthlyVolume).toFixed(2));
      const monthlyFeeLoss = Number((gatewayFee * monthlyVolume).toFixed(2));
      const monthlyReturnLoss = Number((returnLoss * monthlyVolume).toFixed(2));
      const monthlyAdLoss = Number((adSpendPerUnit * monthlyVolume).toFixed(2));
      const monthlyTotalLeak = Number((unitTotalLeak * monthlyVolume).toFixed(2));
      const leakPercentOfPrice = salePrice > 0 ? Number(((unitTotalLeak / salePrice) * 100).toFixed(1)) : 0;

      let severity = "PROTECTED";
      let severityLabel = "Protected / Healthy";
      let severityTone = "success";
      let primaryLeak = "Well Controlled";
      let recommendedFix = "Maintain healthy profit controls.";

      if (netProfit <= 0 || netMarginPercent < 5 || leakPercentOfPrice > 45) {
        severity = "CRITICAL";
        severityLabel = "Critical Bleed";
        severityTone = "critical";
        if (discountPerUnit >= returnLoss && discountPerUnit >= adSpendPerUnit && discountPerUnit > 0) {
          primaryLeak = `Compounding Discounts (-$${discountPerUnit.toFixed(2)}/unit)`;
          recommendedFix = "Cap promotional discount to 5% or raise baseline retail price.";
        } else if (returnLoss >= discountPerUnit && returnLoss > 0) {
          primaryLeak = `High Returns (${(returnRate * 100).toFixed(1)}% rate, -$${returnLoss.toFixed(2)}/unit)`;
          recommendedFix = "Audit return causes, update size guide, or introduce a restocking fee.";
        } else {
          primaryLeak = `High Ad CAC (-$${adSpendPerUnit.toFixed(2)}/unit)`;
          recommendedFix = "Lower target ad CAC or optimize ad audience targeting.";
        }
      } else if (netMarginPercent < 18 || leakPercentOfPrice > 25) {
        severity = "MODERATE";
        severityLabel = "Moderate Leak";
        severityTone = "warning";
        primaryLeak = `Fee & Promo Erosion (${leakPercentOfPrice}% of price)`;
        recommendedFix = "Bundle with higher-margin accessories or tighten coupon rules.";
      }

      return {
        productId: p.productId || `prod-${idx}`,
        title: p.title || "Untitled Product",
        storeName: p.storeName || "",
        sku: p.sku || "N/A",
        imageUrl: p.imageUrl || "",
        salePrice,
        cogs,
        shippingCost,
        gatewayFee,
        discountPerUnit,
        returnRate,
        returnCostPerUnit,
        returnLoss,
        adSpendPerUnit,
        monthlyVolume,
        grossRevenue,
        totalDeductions,
        netProfit,
        netMarginPercent,
        unitTotalLeak,
        monthlyDiscountLoss,
        monthlyFeeLoss,
        monthlyReturnLoss,
        monthlyAdLoss,
        monthlyTotalLeak,
        leakPercentOfPrice,
        severity,
        severityLabel,
        severityTone,
        primaryLeak,
        recommendedFix,
      };
    });

    let filtered = list;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (p) => p.title.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)
      );
    }

    if (selectedSeverity !== "ALL") {
      filtered = filtered.filter((p) => p.severity === selectedSeverity);
    }

    filtered.sort((a, b) => {
      if (sortBy === "total_leak_desc") return b.monthlyTotalLeak - a.monthlyTotalLeak;
      if (sortBy === "discount_desc") return b.monthlyDiscountLoss - a.monthlyDiscountLoss;
      if (sortBy === "return_desc") return b.monthlyReturnLoss - a.monthlyReturnLoss;
      if (sortBy === "margin_asc") return a.netMarginPercent - b.netMarginPercent;
      if (sortBy === "margin_desc") return b.netMarginPercent - a.netMarginPercent;
      if (sortBy === "profit_asc") return a.netProfit - b.netProfit;
      return 0;
    });

    return filtered;
  }, [catalog, defaultSeeds, searchValue, selectedSeverity, sortBy]);

  const stats = useMemo(() => {
    if (!analyzedProducts.length) {
      return {
        totalProducts: 0,
        totalMonthlyLeak: 0,
        totalDiscountLeak: 0,
        totalFeeLeak: 0,
        totalReturnLeak: 0,
        totalAdLeak: 0,
        criticalCount: 0,
        moderateCount: 0,
        protectedCount: 0,
        leakBreakdown: { discountPct: 40, feePct: 15, returnPct: 20, adPct: 25 },
      };
    }

    let totalMonthlyLeak = 0;
    let totalDiscountLeak = 0;
    let totalFeeLeak = 0;
    let totalReturnLeak = 0;
    let totalAdLeak = 0;
    let criticalCount = 0;
    let moderateCount = 0;
    let protectedCount = 0;

    analyzedProducts.forEach((p) => {
      totalMonthlyLeak += p.monthlyTotalLeak;
      totalDiscountLeak += p.monthlyDiscountLoss;
      totalFeeLeak += p.monthlyFeeLoss;
      totalReturnLeak += p.monthlyReturnLoss;
      totalAdLeak += p.monthlyAdLoss;

      if (p.severity === "CRITICAL") criticalCount++;
      else if (p.severity === "MODERATE") moderateCount++;
      else protectedCount++;
    });

    const grandLeak = totalMonthlyLeak > 0 ? totalMonthlyLeak : 1;
    const leakBreakdown = {
      discountPct: Math.round((totalDiscountLeak / grandLeak) * 100),
      feePct: Math.round((totalFeeLeak / grandLeak) * 100),
      returnPct: Math.round((totalReturnLeak / grandLeak) * 100),
      adPct: Math.round((totalAdLeak / grandLeak) * 100),
    };

    return {
      totalProducts: analyzedProducts.length,
      totalMonthlyLeak: Math.round(totalMonthlyLeak),
      totalDiscountLeak: Math.round(totalDiscountLeak),
      totalFeeLeak: Math.round(totalFeeLeak),
      totalReturnLeak: Math.round(totalReturnLeak),
      totalAdLeak: Math.round(totalAdLeak),
      criticalCount,
      moderateCount,
      protectedCount,
      leakBreakdown,
    };
  }, [analyzedProducts]);

  const handleOpenModal = (product) => {
    setActiveModalProduct(product);
    setPlugSimulationDiscount(String(product.discountPerUnit || 0));
    setPlugSimulationReturnRate(String(Number((product.returnRate * 100).toFixed(1))));
  };

  const handleCloseModal = () => {
    setActiveModalProduct(null);
  };

  const severityOptions = [
    { label: "All Leakage Statuses", value: "ALL" },
    { label: "Critical Bleed (< 5% Margin)", value: "CRITICAL" },
    { label: "Moderate Leak (5% - 18% Margin)", value: "MODERATE" },
    { label: "Protected / Healthy (> 20% Margin)", value: "PROTECTED" },
  ];

  const sortOptions = [
    { label: "Biggest Monthly Leak ($)", value: "total_leak_desc" },
    { label: "Highest Discount Loss ($)", value: "discount_desc" },
    { label: "Highest Return Loss ($)", value: "return_desc" },
    { label: "Lowest Net Margin (%)", value: "margin_asc" },
    { label: "Highest Net Margin (%)", value: "margin_desc" },
    { label: "Lowest Net Profit ($)", value: "profit_asc" },
  ];

  const handleExportCSV = () => {
    const headers = [
      "Product Title",
      "SKU",
      "Sale Price ($)",
      "Monthly Volume",
      "Discount Leak ($/unit)",
      "Payment Fee ($/unit)",
      "Return Loss ($/unit)",
      "Ad CAC ($/unit)",
      "Monthly Total Leak ($)",
      "Net Profit ($)",
      "Net Margin (%)",
      "Leak Status",
      "Primary Leak Cause",
      "Recommended Action",
    ];

    const rows = analyzedProducts.map((p) => [
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.salePrice.toFixed(2),
      p.monthlyVolume,
      p.discountPerUnit.toFixed(2),
      p.gatewayFee.toFixed(2),
      p.returnLoss.toFixed(2),
      p.adSpendPerUnit.toFixed(2),
      p.monthlyTotalLeak.toFixed(2),
      p.netProfit.toFixed(2),
      `${p.netMarginPercent}%`,
      p.severityLabel,
      `"${p.primaryLeak.replace(/"/g, '""')}"`,
      `"${p.recommendedFix.replace(/"/g, '""')}"`,
    ]);

    const csvContent = [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Profit_Leakage_Analysis_${shop}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const rowMarkup = analyzedProducts.map((p, index) => (
    <IndexTable.Row id={p.productId} key={p.productId} position={index}>
      <IndexTable.Cell>
        <InlineStack gap="300" blockAlign="center" wrap={false}>
          {p.imageUrl ? (
            <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
          ) : (
            <Box background="bg-surface-secondary" padding="200" borderRadius="200">
              <Icon source={ProductIcon} tone="subdued" />
            </Box>
          )}
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span" truncate>
              {p.title}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku} • ${p.salePrice.toFixed(2)}
            </Text>
          </BlockStack>
        </InlineStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="semibold" as="span">
            {p.monthlyVolume.toLocaleString()} units
          </Text>
          <Text variant="bodyXs" tone="subdued" as="span">
            ${Math.round(p.grossRevenue).toLocaleString()} GMV
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="semibold" as="span" tone="caution">
            -${p.discountPerUnit.toFixed(2)}
          </Text>
          <Text variant="bodyXs" tone="subdued" as="span">
            -${Math.round(p.monthlyDiscountLoss).toLocaleString()}/mo
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" as="span">
            ${p.gatewayFee.toFixed(2)}
          </Text>
          <Text variant="bodyXs" tone="subdued" as="span">
            ${Math.round(p.monthlyFeeLoss).toLocaleString()}/mo
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="semibold" as="span" tone="critical">
            -${p.returnLoss.toFixed(2)}
          </Text>
          <Text variant="bodyXs" tone="critical" as="span">
            {(p.returnRate * 100).toFixed(1)}% rate
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <Text variant="bodyMd" fontWeight="bold" as="span" tone="critical">
            ${Math.round(p.monthlyTotalLeak).toLocaleString()}
          </Text>
          <Text variant="bodyXs" tone="subdued" as="span">
            {p.leakPercentOfPrice}% of price
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <BlockStack gap="050">
          <InlineStack gap="150" blockAlign="center">
            <Badge tone={p.netMarginPercent >= 20 ? "success" : p.netMarginPercent >= 5 ? "warning" : "critical"}>
              {`${p.netMarginPercent}%`}
            </Badge>
          </InlineStack>
          <Text variant="bodyXs" tone={p.netProfit > 0 ? "success" : "critical"} as="span">
            ${p.netProfit.toFixed(2)} / unit
          </Text>
        </BlockStack>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <Badge tone={p.severityTone}>{p.severityLabel}</Badge>
      </IndexTable.Cell>

      <IndexTable.Cell>
        <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
          Inspect &amp; Plug
        </Button>
      </IndexTable.Cell>
    </IndexTable.Row>
  ));

  return (
    <Page
      title="Profit Leakage Detector"
      subtitle="Audits compounding discounts, carrier deficits, payment processor fees, ad CAC, and customer returns to uncover true net profit."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => onNavigate && onNavigate("smart-pricing-advisor"),
      }}
      secondaryActions={[
        {
          content: "Export Leakage CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Hidden Cost Detector",
          icon: AdjustIcon,
          onAction: () => onNavigate && onNavigate("hidden-cost-detector"),
        },
      ]}
    >
      {loading ? (
        <PageLoadingState
          title="Loading Profit Leakage Detector..."
          description="Scanning compounding discounts, carrier deficits, payment processor fees, and ad CAC."
        />
      ) : (
        <>
          <BlockStack gap="500">
            {/* Top 4 Polaris Summary KPI Cards */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    TOTAL PROFIT LEAKAGE
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    ${stats.totalMonthlyLeak.toLocaleString()}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    Merchant store uncaptured losses
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="critical">
                    CRITICAL BLEEDING SKUS
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    {stats.criticalCount}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="critical">
                    Net margin &lt; 5% or negative profit
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    DISCOUNT MARGIN EROSION
                  </Text>
                  <Text variant="heading2xl" as="p" tone="caution">
                    ${stats.totalDiscountLeak.toLocaleString()}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    {stats.leakBreakdown.discountPct}% of total catalog leakage
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    CUSTOMER RETURN LOSSES
                  </Text>
                  <Text variant="heading2xl" as="p" tone="caution">
                    ${stats.totalReturnLeak.toLocaleString()}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    Two-way shipping &amp; damaged stock
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Visual Leakage Distribution Card */}
            <Card>
              <BlockStack gap="300">
                <InlineStack gap="300" blockAlign="center" wrap={false}>
                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                    <Icon source={ChartDonutIcon} tone="base" />
                  </Box>
                  <BlockStack gap="050">
                    <InlineStack gap="150" blockAlign="center" wrap>
                      <Text variant="headingMd" as="h3">
                        Where Is Your Profit Leaking?
                      </Text>
                      <Badge tone="info">Catalog Leak Distribution</Badge>
                    </InlineStack>
                    <Text variant="bodyXs" as="span" tone="subdued">
                      Aggregated across active catalog
                    </Text>
                  </BlockStack>
                </InlineStack>

                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                  <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box background="bg-surface-warning" padding="150" borderRadius="200">
                          <Icon source={DiscountIcon} tone="caution" />
                        </Box>
                        <Text variant="headingLg" tone="caution" as="span">
                          {stats.leakBreakdown.discountPct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.discountPct} tone="highlight" size="small" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="caution" fontWeight="semibold" as="span">
                          Discounts &amp; Promotions
                        </Text>
                        <Text variant="bodyXs" tone="subdued" as="span">
                          ${stats.totalDiscountLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box background="bg-surface-critical" padding="150" borderRadius="200">
                          <Icon source={ReturnIcon} tone="critical" />
                        </Box>
                        <Text variant="headingLg" tone="critical" as="span">
                          {stats.leakBreakdown.returnPct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.returnPct} tone="critical" size="small" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="critical" fontWeight="semibold" as="span">
                          Customer Returns
                        </Text>
                        <Text variant="bodyXs" tone="subdued" as="span">
                          ${stats.totalReturnLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box background="bg-surface-magic" padding="150" borderRadius="200">
                          <Icon source={CreditCardIcon} tone="magic" />
                        </Box>
                        <Text variant="headingLg" tone="magic" as="span">
                          {stats.leakBreakdown.feePct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.feePct} tone="primary" size="small" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="magic" fontWeight="semibold" as="span">
                          Payment Gateway Fees
                        </Text>
                        <Text variant="bodyXs" tone="subdued" as="span">
                          ${stats.totalFeeLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-info-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box background="bg-surface-info" padding="150" borderRadius="200">
                          <Icon source={MegaphoneIcon} tone="info" />
                        </Box>
                        <Text variant="headingLg" tone="info" as="span">
                          {stats.leakBreakdown.adPct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.adPct} tone="primary" size="small" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="info" fontWeight="semibold" as="span">
                          Advertising &amp; Ad CAC
                        </Text>
                        <Text variant="bodyXs" tone="subdued" as="span">
                          ${stats.totalAdLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>
                </InlineGrid>
              </BlockStack>
            </Card>

            {/* Critical Bleed Warning Banner */}
            {stats.criticalCount > 0 && (
              <Banner
                title={`Severe Profit Leakage Detected: ${stats.criticalCount} Product${stats.criticalCount > 1 ? "s are" : " is"} Bleeding Cash`}
                tone="critical"
              >
                <p>
                  These products look like revenue drivers on surface sales reports, but heavy compounding discounts, high customer return rates, and non-refundable payment fees push their actual net margins below 5% or into outright negative losses.
                </p>
              </Banner>
            )}

            {/* Search & Filters Card */}
            <Card>
              <BlockStack gap="400">
                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                  <TextField
                    label="Search product or SKU"
                    value={searchValue}
                    onChange={setSearchValue}
                    placeholder="e.g. GaN Charger, CHG-100W"
                    prefix={<Icon source={SearchIcon} />}
                    autoComplete="off"
                    clearButton
                    onClearButtonClick={() => setSearchValue("")}
                  />

                  <Select
                    label="Leakage Severity"
                    options={severityOptions}
                    value={selectedSeverity}
                    onChange={setSelectedSeverity}
                  />

                  <Select
                    label="Sort Order"
                    options={sortOptions}
                    value={sortBy}
                    onChange={setSortBy}
                  />
                </InlineGrid>
              </BlockStack>
            </Card>

            {/* Polaris IndexTable for Leakage Analysis */}
            <Card padding="0">
              {analyzedProducts.length > 0 ? (
                <IndexTable
                  resourceName={{ singular: "product", plural: "products" }}
                  itemCount={analyzedProducts.length}
                  headings={[
                    { title: "Product" },
                    { title: "Volume / GMV" },
                    { title: "Discount Leak" },
                    { title: "Payment Fee" },
                    { title: "Return Loss" },
                    { title: "Total Monthly Leak" },
                    { title: "Net Margin" },
                    { title: "Status" },
                    { title: "Actions" },
                  ]}
                  selectable={false}
                >
                  {rowMarkup}
                </IndexTable>
              ) : (
                <Box padding="600">
                  <EmptyState
                    heading="No products match the current filters"
                    action={{
                      content: "Reset filters",
                      onAction: () => {
                        setSearchValue("");
                        setSelectedSeverity("ALL");
                      },
                    }}
                    image=""
                  >
                    <p>Try adjusting your search query or severity filter.</p>
                  </EmptyState>
                </Box>
              )}
            </Card>

          </BlockStack>

          {/* Drilldown Modal */}
          {activeModalProduct && (
            <Modal
              open={Boolean(activeModalProduct)}
              onClose={handleCloseModal}
              title={`Inspect & Plug Leak: ${activeModalProduct.title}`}
              primaryAction={{
                content: "Open Smart Pricing Advisor",
                onAction: () => {
                  handleCloseModal();
                  if (onNavigate) onNavigate("smart-pricing-advisor");
                },
              }}
              secondaryActions={[
                {
                  content: "Close",
                  onAction: handleCloseModal,
                },
              ]}
            >
              <Modal.Section>
                <BlockStack gap="400">
                  <Banner
                    title={`Primary Profit Culprit: ${activeModalProduct.primaryLeak}`}
                    tone={activeModalProduct.severityTone}
                  >
                    <p>{activeModalProduct.recommendedFix}</p>
                  </Banner>

                  <InlineGrid columns={2} gap="300">
                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued" as="p">
                        Retail Selling Price
                      </Text>
                      <Text variant="headingMd" as="p">
                        ${activeModalProduct.salePrice.toFixed(2)}
                      </Text>
                    </Box>
                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued" as="p">
                        COGS + Freight
                      </Text>
                      <Text variant="headingMd" as="p">
                        ${(activeModalProduct.cogs + activeModalProduct.shippingCost).toFixed(2)}
                      </Text>
                    </Box>
                    <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="caution" as="p">
                        Discount Per Unit
                      </Text>
                      <Text variant="headingMd" tone="caution" as="p">
                        -${activeModalProduct.discountPerUnit.toFixed(2)}
                      </Text>
                    </Box>
                    <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="critical" as="p">
                        Return Loss Per Unit
                      </Text>
                      <Text variant="headingMd" tone="critical" as="p">
                        -${activeModalProduct.returnLoss.toFixed(2)}
                      </Text>
                    </Box>
                  </InlineGrid>

                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold" as="span">
                          Where the Profit Actually Goes:
                        </Text>
                        <Badge tone="info">Per Unit Breakdown</Badge>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          Sale price
                        </Text>
                        <Text variant="bodyXs" fontWeight="semibold" as="span">
                          ${activeModalProduct.salePrice.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: product cost (COGS)
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.cogs.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: shipping
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.shippingCost.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: payment / transaction fees
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.gatewayFee.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: advertising expense
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.adSpendPerUnit.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: discounts
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.discountPerUnit.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued" as="span">
                          less: returns (amortized)
                        </Text>
                        <Text variant="bodyXs" tone="critical" as="span">
                          -${activeModalProduct.returnLoss.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text
                          variant="bodySm"
                          fontWeight="bold"
                          tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}
                          as="span"
                        >
                          Actual Unit Profit
                        </Text>
                        <Text
                          variant="bodySm"
                          fontWeight="bold"
                          tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}
                          as="span"
                        >
                          ${activeModalProduct.netProfit.toFixed(2)} ({activeModalProduct.netMarginPercent}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  <Divider />

                  <Text variant="headingSm" as="h4">
                    Simulate Margin Recovery
                  </Text>
                  <InlineGrid columns={2} gap="300">
                    <DollarField
                      label="Simulated Discount ($)"
                      value={plugSimulationDiscount}
                      onChange={setPlugSimulationDiscount}
                      autoComplete="off"
                      helpText="Lowering discount directly recovers bottom line profit."
                    />
                    <PercentageField
                      label="Simulated Return Rate (%)"
                      min={0}
                      max={100}
                      value={plugSimulationReturnRate}
                      onChange={setPlugSimulationReturnRate}
                      autoComplete="off"
                      helpText="Reducing returns from sizing accuracy recovers lost shipping."
                    />
                  </InlineGrid>

                  {(() => {
                    const simDisc = parseFloat(plugSimulationDiscount) || 0;
                    const simRetRate = (parseFloat(plugSimulationReturnRate) || 0) / 100;
                    const simRetLoss = simRetRate * activeModalProduct.returnCostPerUnit;
                    const simTotalDeductions =
                      activeModalProduct.cogs +
                      activeModalProduct.shippingCost +
                      activeModalProduct.gatewayFee +
                      simDisc +
                      simRetLoss +
                      activeModalProduct.adSpendPerUnit;
                    const simNetProfit = activeModalProduct.salePrice - simTotalDeductions;
                    const simMargin =
                      activeModalProduct.salePrice > 0
                        ? (simNetProfit / activeModalProduct.salePrice) * 100
                        : 0;
                    const recoveredPerMonth =
                      (simNetProfit - activeModalProduct.netProfit) * activeModalProduct.monthlyVolume;

                    return (
                      <Box background="bg-surface-success-subdued" padding="400" borderRadius="200">
                        <InlineStack align="space-between" blockAlign="center">
                          <BlockStack gap="050">
                            <Text variant="bodyMd" fontWeight="semibold" tone="success" as="span">
                              Simulated Margin: {simMargin.toFixed(1)}% (${simNetProfit.toFixed(2)}/unit)
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="span">
                              Original: {activeModalProduct.netMarginPercent}% (${activeModalProduct.netProfit.toFixed(2)}/unit)
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050" align="end">
                            <Text variant="headingSm" tone="success" as="span">
                              +${Math.max(0, Math.round(recoveredPerMonth)).toLocaleString()}/mo
                            </Text>
                            <Text variant="bodyXs" tone="subdued" as="span">
                              Recovered Profit
                            </Text>
                          </BlockStack>
                        </InlineStack>
                      </Box>
                    );
                  })()}
                </BlockStack>
              </Modal.Section>
            </Modal>
          )}
        </>
      )}
    </Page>
  );
}
