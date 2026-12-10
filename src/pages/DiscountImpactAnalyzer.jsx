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
  ButtonGroup,
  Select,
  TextField,
  IndexTable,
  Modal,
  Tabs,
  ProgressBar,
  Thumbnail,
  Divider,
  Icon,
  EmptyState,
} from "@shopify/polaris";
import {
  DiscountIcon,
  AlertTriangleIcon,
  ShieldCheckMarkIcon,
  SearchIcon,
  PackageIcon,
  CheckCircleIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";

export default function DiscountImpactAnalyzer({ onNavigate }) {
  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [selectedTab, setSelectedTab] = useState(0); // 0 = Merchant Store, 1 = Competitor Benchmark
  const [discountPercent, setDiscountPercent] = useState("15");
  const [customDiscountType, setCustomDiscountType] = useState("percent"); // "percent" | "dollar"
  const [customValue, setCustomValue] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory] = useState("all");
  const [selectedTier, setSelectedTier] = useState("all");
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Default demo products based on extracted_doc product catalog
  const demoProducts = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        category: "Electronics",
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        cogs: 22.0,
        shippingCost: 6.5,
        gatewayFee: 2.33,
        adSpendPerUnit: 18.0,
        returnRate: 0.05,
        returnCostPerUnit: 15.0,
        returnLoss: 0.75,
        monthlyVolume: 260,
        competitor: {
          storeName: "VoltTech Direct",
          title: "GaN Fast Charger 100W",
          salePrice: 64.99,
          cogs: 24.0,
          shippingCost: 7.0,
          adSpendPerUnit: 16.0,
          returnRate: 0.06,
          returnLoss: 0.9,
          monthlyVolume: 310,
        },
      },
      {
        productId: "demo-2",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        category: "Accessories",
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        cogs: 28.0,
        shippingCost: 8.5,
        gatewayFee: 1.89,
        adSpendPerUnit: 14.0,
        returnRate: 0.06,
        returnCostPerUnit: 20.0,
        returnLoss: 1.2,
        monthlyVolume: 80,
        competitor: {
          storeName: "GlowTech Studio",
          title: "RGB Monitor Lightbar",
          salePrice: 49.99,
          cogs: 26.0,
          shippingCost: 8.0,
          adSpendPerUnit: 12.0,
          returnRate: 0.07,
          returnLoss: 1.4,
          monthlyVolume: 110,
        },
      },
      {
        productId: "demo-3",
        title: "Vegan Leather Desk Mat (Extended XXL)",
        sku: "MAT-XXL",
        category: "Office",
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 34.99,
        cogs: 12.0,
        shippingCost: 6.2,
        gatewayFee: 1.31,
        adSpendPerUnit: 8.0,
        returnRate: 0.03,
        returnCostPerUnit: 10.0,
        returnLoss: 0.3,
        monthlyVolume: 120,
        competitor: {
          storeName: "MinimalDesk Co",
          title: "XXL Desk Pad Leather",
          salePrice: 39.99,
          cogs: 13.0,
          shippingCost: 6.5,
          adSpendPerUnit: 9.0,
          returnRate: 0.03,
          returnLoss: 0.3,
          monthlyVolume: 140,
        },
      },
      {
        productId: "demo-4",
        title: "Anodized Aluminum Laptop Stand",
        sku: "ACC-STND",
        category: "Accessories",
        imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
        salePrice: 49.99,
        cogs: 18.5,
        shippingCost: 5.5,
        gatewayFee: 1.75,
        adSpendPerUnit: 7.2,
        returnRate: 0.02,
        returnCostPerUnit: 12.0,
        returnLoss: 0.24,
        monthlyVolume: 155,
        competitor: {
          storeName: "ErgoGear Prime",
          title: "Aluminum Laptop Elevator",
          salePrice: 52.0,
          cogs: 19.0,
          shippingCost: 6.0,
          adSpendPerUnit: 8.0,
          returnRate: 0.02,
          returnLoss: 0.24,
          monthlyVolume: 160,
        },
      },
      {
        productId: "demo-5",
        title: "Mechanical Ergonomic Split Keyboard",
        sku: "KEY-MECH-01",
        category: "Electronics",
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        cogs: 42.0,
        shippingCost: 8.5,
        gatewayFee: 4.07,
        adSpendPerUnit: 14.5,
        returnRate: 0.025,
        returnCostPerUnit: 18.0,
        returnLoss: 0.45,
        monthlyVolume: 140,
        competitor: {
          storeName: "DeskMaster Supply",
          title: "Pro Ergonomic Board",
          salePrice: 139.99,
          cogs: 45.0,
          shippingCost: 9.0,
          adSpendPerUnit: 15.0,
          returnRate: 0.03,
          returnLoss: 0.54,
          monthlyVolume: 125,
        },
      },
      {
        productId: "demo-6",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        category: "Accessories",
        imageUrl: "",
        salePrice: 24.99,
        cogs: 6.8,
        shippingCost: 3.8,
        gatewayFee: 1.02,
        adSpendPerUnit: 4.8,
        returnRate: 0.015,
        returnCostPerUnit: 8.0,
        returnLoss: 0.12,
        monthlyVolume: 200,
        competitor: {
          storeName: "CablePro Direct",
          title: "4K USB-C Braided Cable",
          salePrice: 22.99,
          cogs: 7.0,
          shippingCost: 4.0,
          adSpendPerUnit: 4.5,
          returnRate: 0.02,
          returnLoss: 0.16,
          monthlyVolume: 240,
        },
      },
    ],
    []
  );

  // Active simulated discount rate
  const activeDiscountRate = useMemo(() => {
    if (customValue.trim() && !isNaN(parseFloat(customValue))) {
      return parseFloat(customValue);
    }
    return parseFloat(discountPercent) || 15.0;
  }, [discountPercent, customValue]);

  // Compute discount analysis across products
  const analyzedCatalog = useMemo(() => {
    const isCompetitor = selectedTab === 1;

    const rawList = demoProducts.map((p) => {
      if (isCompetitor) {
        const comp = p.competitor || {};
        return {
          productId: `comp-${p.productId}`,
          title: comp.title || `${p.title} (Competitor)`,
          sku: `COMP-${p.sku}`,
          category: p.category,
          storeName: comp.storeName || "Market Competitor",
          imageUrl: p.imageUrl,
          salePrice: comp.salePrice || p.salePrice,
          cogs: comp.cogs || p.cogs,
          shippingCost: comp.shippingCost || p.shippingCost,
          gatewayFee: Number(((comp.salePrice * 0.029) + 0.3).toFixed(2)),
          adSpendPerUnit: comp.adSpendPerUnit || p.adSpendPerUnit,
          returnRate: comp.returnRate || p.returnRate,
          returnCostPerUnit: 15.0,
          returnLoss: comp.returnLoss || p.returnLoss,
          monthlyVolume: comp.monthlyVolume || p.monthlyVolume,
        };
      }
      return { ...p };
    });

    return rawList.map((p) => {
      const regularPrice = Math.max(0.01, p.salePrice);
      const cogs = p.cogs || 0;
      const shippingCost = p.shippingCost || 0;
      const gatewayRate = 0.029;
      const gatewayFixed = 0.3;
      const regularGatewayFee = Number(((regularPrice * gatewayRate) + gatewayFixed).toFixed(2));
      const adSpendPerUnit = p.adSpendPerUnit || 0;
      const returnLoss = p.returnLoss || 0.6;
      const monthlyVolume = p.monthlyVolume || 100;

      // Regular loaded cost & net profit
      const regularLoadedCost = Number((cogs + shippingCost + regularGatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const regularNetProfit = Number((regularPrice - regularLoadedCost).toFixed(2));
      const regularNetMargin = regularPrice > 0 ? Number(((regularNetProfit / regularPrice) * 100).toFixed(1)) : 0;

      // Discount Calculation
      let discPercent = activeDiscountRate;
      let discAmount;

      if (customDiscountType === "dollar" && customValue.trim() && !isNaN(parseFloat(customValue))) {
        discAmount = Math.min(regularPrice, parseFloat(customValue));
        discPercent = regularPrice > 0 ? Number(((discAmount / regularPrice) * 100).toFixed(1)) : 0;
      } else {
        discAmount = Number(((regularPrice * discPercent) / 100).toFixed(2));
      }

      const discountedPrice = Math.max(0, Number((regularPrice - discAmount).toFixed(2)));
      const discountedGatewayFee = discountedPrice > 0 ? Number(((discountedPrice * gatewayRate) + gatewayFixed).toFixed(2)) : 0;
      const discountedLoadedCost = Number((cogs + shippingCost + discountedGatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const discountedNetProfit = Number((discountedPrice - discountedLoadedCost).toFixed(2));
      const discountedNetMargin = discountedPrice > 0 ? Number(((discountedNetProfit / discountedPrice) * 100).toFixed(1)) : 0;

      // Sacrificed unit profit & erosion
      const profitSacrificedPerUnit = Number((regularNetProfit - discountedNetProfit).toFixed(2));
      const profitErosionPercent = regularNetProfit > 0 ? Math.min(999, Number(((profitSacrificedPerUnit / regularNetProfit) * 100).toFixed(1))) : 100;
      const monthlyBaselineProfit = Number((regularNetProfit * monthlyVolume).toFixed(2));
      const monthlyDiscountedProfit = Number((discountedNetProfit * monthlyVolume).toFixed(2));
      const monthlyProfitLoss = Number((monthlyBaselineProfit - monthlyDiscountedProfit).toFixed(2));

      // Break-Even Volume Surge
      const breakEvenVolumeSurgePercent =
        discountedNetProfit > 0
          ? Number((((regularNetProfit / discountedNetProfit) - 1) * 100).toFixed(1))
          : -1; // Negative / impossible
      const breakEvenUnitsNeeded =
        discountedNetProfit > 0
          ? Math.ceil(monthlyBaselineProfit / discountedNetProfit)
          : null;

      // Max Safe Discount Floor
      const fixedOverheadWithoutRate = cogs + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
      const breakEvenPrice = Number((fixedOverheadWithoutRate / (1 - gatewayRate)).toFixed(2));
      const maxSafeDiscountAmount = Math.max(0, Number((regularPrice - breakEvenPrice).toFixed(2)));
      const maxSafeDiscountPercent = regularPrice > 0 ? Math.max(0, Number(((maxSafeDiscountAmount / regularPrice) * 100).toFixed(1))) : 0;

      // Tier Classification
      let safetyTier = "SAFE";
      let safetyLabel = "Profitable (>15%)";
      let badgeTone = "success";
      let recommendation = `Safe promotion. Preserves healthy ${discountedNetMargin}% net margin.`;

      if (discountedNetProfit <= 0 || discountedNetMargin < 5) {
        safetyTier = "DANGER_BLEED";
        safetyLabel = discountedNetProfit <= 0 ? "Outright Cash Loss" : "Critical (<5%)";
        badgeTone = "critical";
        recommendation = `Profit Killer! Erases ${profitErosionPercent}% of net profit. Cap discount to max ${maxSafeDiscountPercent}%.`;
      } else if (discountedNetMargin < 15) {
        safetyTier = "MARGIN_SQUEEZE";
        safetyLabel = "Margin Squeeze (5-15%)";
        badgeTone = "warning";
        recommendation = `Requires +${breakEvenVolumeSurgePercent}% volume surge just to break even on profit dollars.`;
      }

      return {
        ...p,
        regularPrice,
        regularLoadedCost,
        regularNetProfit,
        regularNetMargin,
        discPercent,
        discAmount,
        discountedPrice,
        discountedLoadedCost,
        discountedGatewayFee,
        discountedNetProfit,
        discountedNetMargin,
        profitSacrificedPerUnit,
        profitErosionPercent,
        monthlyBaselineProfit,
        monthlyDiscountedProfit,
        monthlyProfitLoss,
        breakEvenVolumeSurgePercent,
        breakEvenUnitsNeeded,
        breakEvenPrice,
        maxSafeDiscountAmount,
        maxSafeDiscountPercent,
        safetyTier,
        safetyLabel,
        badgeTone,
        recommendation,
      };
    });
  }, [demoProducts, selectedTab, activeDiscountRate, customDiscountType, customValue]);

  // Aggregate Portfolio KPIs
  const portfolioSummary = useMemo(() => {
    let baselineTotalProfit = 0;
    let baselineTotalRevenue = 0;
    let postDiscountTotalProfit = 0;
    let postDiscountTotalRevenue = 0;
    let safeCount = 0;
    let squeezeCount = 0;
    let bleedCount = 0;

    analyzedCatalog.forEach((item) => {
      const vol = item.monthlyVolume || 100;
      baselineTotalRevenue += item.regularPrice * vol;
      baselineTotalProfit += item.regularNetProfit * vol;
      postDiscountTotalRevenue += item.discountedPrice * vol;
      postDiscountTotalProfit += item.discountedNetProfit * vol;

      if (item.safetyTier === "SAFE") safeCount++;
      else if (item.safetyTier === "MARGIN_SQUEEZE") squeezeCount++;
      else bleedCount++;
    });

    const profitSacrificed = Math.max(0, baselineTotalProfit - postDiscountTotalProfit);
    const overallErosion = baselineTotalProfit > 0 ? (profitSacrificed / baselineTotalProfit) * 100 : 0;
    const baselineMargin = baselineTotalRevenue > 0 ? (baselineTotalProfit / baselineTotalRevenue) * 100 : 0;
    const postMargin = postDiscountTotalRevenue > 0 ? (postDiscountTotalProfit / postDiscountTotalRevenue) * 100 : 0;
    const avgVolumeSurge = postDiscountTotalProfit > 0 ? ((baselineTotalProfit / postDiscountTotalProfit) - 1) * 100 : -1;

    return {
      baselineTotalProfit,
      baselineMargin,
      postDiscountTotalProfit,
      postMargin,
      profitSacrificed,
      overallErosion,
      avgVolumeSurge,
      safeCount,
      squeezeCount,
      bleedCount,
      totalCount: analyzedCatalog.length,
    };
  }, [analyzedCatalog]);

  // Filtered List for Table
  const filteredCatalog = useMemo(() => {
    return analyzedCatalog.filter((item) => {
      const matchesSearch =
        item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.storeName && item.storeName.toLowerCase().includes(searchQuery.toLowerCase()));

      const matchesCategory = selectedCategory === "all" || item.category === selectedCategory;
      const matchesTier = selectedTier === "all" || item.safetyTier === selectedTier;

      return matchesSearch && matchesCategory && matchesTier;
    });
  }, [analyzedCatalog, searchQuery, selectedCategory, selectedTier]);

  const tabs = [
    {
      id: "merchant-discounts",
      content: "Merchant Own Store Discounts",
    },
    {
      id: "competitor-discounts",
      content: "Competitor Store Benchmark Discounts",
    },
  ];

  const tierOptions = [
    { label: `All Health Tiers (${analyzedCatalog.length})`, value: "all" },
    { label: `Safe Only (${portfolioSummary.safeCount})`, value: "SAFE" },
    { label: `Margin Squeeze (${portfolioSummary.squeezeCount})`, value: "MARGIN_SQUEEZE" },
    { label: `Danger / Cash Loss (${portfolioSummary.bleedCount})`, value: "DANGER_BLEED" },
  ];

  const safeHealthPct = portfolioSummary.totalCount > 0
    ? Math.round((portfolioSummary.safeCount / portfolioSummary.totalCount) * 100)
    : 0;

  return (
    <Page
      fullWidth
      title="Discount Impact Analyzer"
      titleMetadata={<Badge tone="success">Pre-Campaign Profit Protection</Badge>}
      subtitle="Simulate proposed discounts, model net margin erosion, calculate required break-even volume surges, and verify discount safety floors before promotions go live."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => {
          if (onNavigate) onNavigate("smart-pricing-advisor");
        },
      }}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Discount Impact Analyzer..."
          description="Calculating discount safety floors, margin erosion, and break-even volume surges."
        />
      ) : (
        <>
          <BlockStack gap="500">
        {/* Document Specification Callout Banner */}
        <Banner
          tone="info"
          title="What Discount Impact Analyzer Does (Pre-Campaign Profit Protection)"
          icon={DiscountIcon}
        >
          <Text as="p" variant="bodyMd">
            Calculates how discounts affect actual profit margins before promotional campaigns run, preventing profit erosion. Because fixed overhead (COGS, freight, packaging, payment processing, marketing CAC, and returns) never discounts with you, every dollar of markdown comes directly out of bottom-line profit. Evaluates both your store's catalog and competitor benchmarks to establish safe discount ceilings, identify cash-bleeding SKUs, and model break-even volume surges.
          </Text>
        </Banner>

        {/* Top 4 Metric KPI Summary Cards */}
        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                REGULAR BASELINE PROFIT POOL
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold">
                ${portfolioSummary.baselineTotalProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </Text>
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="success">
                {portfolioSummary.baselineMargin.toFixed(1)}% Unit Net Margin
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                SIMULATED POST-DISCOUNT PROFIT
              </Text>
              <Text
                as="p"
                variant="headingXl"
                fontWeight="bold"
                tone={portfolioSummary.postDiscountTotalProfit > 0 ? undefined : "critical"}
              >
                ${portfolioSummary.postDiscountTotalProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </Text>
              <Text
                as="p"
                variant="bodySm"
                fontWeight="semibold"
                tone={
                  portfolioSummary.postMargin > 15
                    ? "success"
                    : portfolioSummary.postMargin > 5
                    ? "caution"
                    : "critical"
                }
              >
                {portfolioSummary.postMargin.toFixed(1)}% Projected Margin ({activeDiscountRate}% off)
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                SACRIFICED PROFIT POOL
              </Text>
              <Text as="p" variant="headingXl" fontWeight="bold" tone="critical">
                -${portfolioSummary.profitSacrificed.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </Text>
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="critical">
                {portfolioSummary.overallErosion.toFixed(1)}% Net Margin Erosion
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                REQ. BREAK-EVEN VOLUME SURGE
              </Text>
              <Text
                as="p"
                variant="headingXl"
                fontWeight="bold"
                tone={portfolioSummary.avgVolumeSurge > 0 ? undefined : "critical"}
              >
                {portfolioSummary.avgVolumeSurge >= 0 ? `+${portfolioSummary.avgVolumeSurge.toFixed(1)}%` : "Impossible"}
              </Text>
              <Text as="p" variant="bodySm" tone="subdued">
                Extra unit velocity to match dollar profit
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        {/* Simulator Toolbar & Preset Controller */}
        <Card>
          <BlockStack gap="400">
            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
              <BlockStack gap="050">
                <Text as="h2" variant="headingMd">
                  Pre-Campaign Discount Simulator
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Toggle presets or enter custom markdowns to dynamically evaluate margin sensitivity across {analyzedCatalog.length} products.
                </Text>
              </BlockStack>

              <InlineStack gap="200" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued" fontWeight="medium">
                  Mode:
                </Text>
                <ButtonGroup variant="segmented">
                  <Button
                    pressed={customDiscountType === "percent"}
                    onClick={() => {
                      setCustomDiscountType("percent");
                      setCustomValue("");
                    }}
                  >
                    % Percent Off
                  </Button>
                  <Button
                    pressed={customDiscountType === "dollar"}
                    onClick={() => {
                      setCustomDiscountType("dollar");
                      setCustomValue("10");
                    }}
                  >
                    $ Fixed Dollar Off
                  </Button>
                </ButtonGroup>
              </InlineStack>
            </InlineStack>

            {customDiscountType === "percent" ? (
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <InlineStack gap="200" blockAlign="center" wrap>
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    Quick Presets:
                  </Text>
                  {["5", "10", "15", "20", "25", "30", "40"].map((pct) => {
                    const isSelected = discountPercent === pct && !customValue.trim();
                    return (
                      <Button
                        key={pct}
                        size="slim"
                        variant={isSelected ? "primary" : "secondary"}
                        onClick={() => {
                          setDiscountPercent(pct);
                          setCustomValue("");
                        }}
                      >
                        {pct}% Off
                      </Button>
                    );
                  })}
                </InlineStack>

                <InlineStack gap="200" blockAlign="center">
                  <Box width="130px">
                    <PercentageField
                      label="Custom %"
                      labelHidden
                      min={0}
                      max={100}
                      placeholder="Custom % (e.g. 18)"
                      value={customValue}
                      onChange={setCustomValue}
                      suffix="%"
                      autoComplete="off"
                    />
                  </Box>
                  {customValue && (
                    <Button size="slim" onClick={() => setCustomValue("")}>
                      Clear
                    </Button>
                  )}
                </InlineStack>
              </InlineStack>
            ) : (
              <InlineStack gap="300" blockAlign="center" wrap>
                <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                  Simulate Flat Dollar Markdown:
                </Text>
                <Box width="140px">
                  <DollarField
                    label="Flat Dollar Markdown"
                    labelHidden
                    placeholder="e.g. 10.00"
                    value={customValue}
                    onChange={setCustomValue}
                    prefix="$"
                    autoComplete="off"
                  />
                </Box>
                <Text as="span" variant="bodySm" tone="subdued">
                  Deducts ${customValue || 0} from every item's retail price and recalculates gateway processing and margins.
                </Text>
              </InlineStack>
            )}

            <Divider />

            {/* Portfolio Sensitivity Health Bar */}
            <BlockStack gap="200">
              <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                <Text as="span" variant="bodySm" fontWeight="semibold">
                  Catalog Health Under {activeDiscountRate}% Discount:
                </Text>
                <InlineStack gap="300" blockAlign="center" wrap>
                  <Badge tone="success" icon={CheckCircleIcon}>
                    Safe: {portfolioSummary.safeCount} ({((portfolioSummary.safeCount / portfolioSummary.totalCount) * 100).toFixed(0)}%)
                  </Badge>
                  <Badge tone="warning" icon={AlertTriangleIcon}>
                    Squeeze: {portfolioSummary.squeezeCount} ({((portfolioSummary.squeezeCount / portfolioSummary.totalCount) * 100).toFixed(0)}%)
                  </Badge>
                  <Badge tone="critical">
                    Danger / Loss: {portfolioSummary.bleedCount} ({((portfolioSummary.bleedCount / portfolioSummary.totalCount) * 100).toFixed(0)}%)
                  </Badge>
                </InlineStack>
              </InlineStack>
              <ProgressBar
                progress={safeHealthPct}
                tone={portfolioSummary.bleedCount > 0 ? "critical" : portfolioSummary.squeezeCount > 0 ? "highlight" : "success"}
                size="small"
              />
            </BlockStack>
          </BlockStack>
        </Card>

        {/* Navigation Tabs between Merchant Store & Competitor Benchmark */}
        <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab} />

        {/* Critical Warning Banner if bleed items exist */}
        {portfolioSummary.bleedCount > 0 && (
          <Banner
            tone="critical"
            title={`Warning: ${portfolioSummary.bleedCount} Product${portfolioSummary.bleedCount > 1 ? "s" : ""} will enter Danger / Cash Loss territory at ${activeDiscountRate}% discount!`}
            icon={AlertTriangleIcon}
          >
            <Text as="p" variant="bodyMd">
              Discounts come 100% out of net profit, not cost. Fixed overhead (COGS, freight, ad spend, return losses) does not shrink when you discount. Selling these items at this markdown will generate negative cash flow or erase over 75% of your baseline margin.
            </Text>
          </Banner>
        )}

        {/* Main Table with Filters */}
        <Card padding="0">
          <Box padding="400">
            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
              <InlineStack gap="300" blockAlign="center" wrap>
                <Box minWidth="260px">
                  <TextField
                    label="Search products"
                    labelHidden
                    placeholder="Search product, SKU, store..."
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
                    label="Health tier"
                    labelHidden
                    options={tierOptions}
                    value={selectedTier}
                    onChange={setSelectedTier}
                  />
                </Box>
              </InlineStack>

              <Text as="span" variant="bodySm" tone="subdued" fontWeight="medium">
                Showing {filteredCatalog.length} of {analyzedCatalog.length} analyzed products
              </Text>
            </InlineStack>
          </Box>

          <IndexTable
            resourceName={{ singular: "product", plural: "products" }}
            itemCount={filteredCatalog.length}
            selectable={false}
            emptyState={
              <EmptyState heading="No products matched your search or filter criteria." image="">
                <p>Try clearing your search query or selecting All Health Tiers.</p>
              </EmptyState>
            }
            headings={[
              { title: "Product & SKU" },
              { title: "Regular Price & Margin", alignment: "end" },
              { title: `Simulated Price (${activeDiscountRate}%)`, alignment: "end" },
              { title: "Post-Discount Net Profit", alignment: "end" },
              { title: "Erosion / Sacrificed", alignment: "end" },
              { title: "Break-Even Surge", alignment: "center" },
              { title: "Max Safe Discount", alignment: "center" },
              { title: "Margin Health", alignment: "center" },
              { title: "Action", alignment: "center" },
            ]}
          >
            {filteredCatalog.map((item, idx) => (
              <IndexTable.Row id={item.productId || String(idx)} key={item.productId || idx} position={idx}>
                <IndexTable.Cell>
                  <InlineStack gap="300" blockAlign="center" wrap={false}>
                    {item.imageUrl ? (
                      <Thumbnail source={item.imageUrl} alt={item.title} size="small" />
                    ) : (
                      <Box padding="200" background="bg-surface-secondary" borderRadius="100">
                        <Icon source={PackageIcon} tone="subdued" />
                      </Box>
                    )}
                    <BlockStack gap="050">
                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                        {item.title}
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued">
                        SKU: {item.sku} {item.storeName ? `• ${item.storeName}` : ""}
                      </Text>
                    </BlockStack>
                  </InlineStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <BlockStack gap="050" inlineAlign="end">
                    <Text as="span" variant="bodyMd" fontWeight="semibold">
                      ${item.regularPrice.toFixed(2)}
                    </Text>
                    <Text as="span" variant="bodySm" fontWeight="semibold" tone="success">
                      ${item.regularNetProfit.toFixed(2)} ({item.regularNetMargin}%)
                    </Text>
                  </BlockStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <BlockStack gap="050" inlineAlign="end">
                    <Text as="span" variant="bodyMd" fontWeight="semibold">
                      ${item.discountedPrice.toFixed(2)}
                    </Text>
                    <Text as="span" variant="bodySm" tone="critical">
                      -${item.discAmount.toFixed(2)} ({item.discPercent}%)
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
                        item.discountedNetProfit > 0
                          ? item.discountedNetMargin > 15
                            ? "success"
                            : "caution"
                          : "critical"
                      }
                    >
                      ${item.discountedNetProfit.toFixed(2)}
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      {item.discountedNetMargin}% net
                    </Text>
                  </BlockStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <BlockStack gap="050" inlineAlign="end">
                    <Text as="span" variant="bodyMd" fontWeight="semibold" tone="critical">
                      -{item.profitErosionPercent}%
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      -${item.profitSacrificedPerUnit.toFixed(2)} / unit
                    </Text>
                  </BlockStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  {item.breakEvenVolumeSurgePercent >= 0 ? (
                    <BlockStack gap="050" inlineAlign="center">
                      <Text
                        as="span"
                        variant="bodyMd"
                        fontWeight="bold"
                        tone={
                          item.breakEvenVolumeSurgePercent > 100
                            ? "critical"
                            : item.breakEvenVolumeSurgePercent > 40
                            ? "caution"
                            : undefined
                        }
                      >
                        +{item.breakEvenVolumeSurgePercent}%
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued">
                        {item.breakEvenUnitsNeeded} units
                      </Text>
                    </BlockStack>
                  ) : (
                    <Text as="span" variant="bodySm" fontWeight="semibold" tone="critical">
                      Impossible (loss)
                    </Text>
                  )}
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <BlockStack gap="050" inlineAlign="center">
                    <Badge>{item.maxSafeDiscountPercent}% Max</Badge>
                    <Text as="span" variant="bodySm" tone="subdued">
                      Floor: ${item.breakEvenPrice.toFixed(2)}
                    </Text>
                  </BlockStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <InlineStack align="center">
                    <Badge tone={item.badgeTone}>{item.safetyLabel}</Badge>
                  </InlineStack>
                </IndexTable.Cell>

                <IndexTable.Cell>
                  <InlineStack align="center">
                    <Button size="slim" onClick={() => setActiveModalProduct(item)}>
                      Cost Waterfall
                    </Button>
                  </InlineStack>
                </IndexTable.Cell>
              </IndexTable.Row>
            ))}
          </IndexTable>
        </Card>

      </BlockStack>

      {/* Cost Waterfall Breakdown Modal */}
      <Modal
        open={Boolean(activeModalProduct)}
        onClose={() => setActiveModalProduct(null)}
        title={activeModalProduct ? `${activeModalProduct.title} — Cost Waterfall Breakdown` : "Cost Waterfall Breakdown"}
        primaryAction={{
          content: "Optimize in Smart Pricing Advisor",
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
            <BlockStack gap="400">
              <InlineStack gap="200" blockAlign="center" wrap>
                <Badge tone="success">Cost Waterfall Breakdown</Badge>
                <Text as="span" variant="bodySm" tone="subdued">
                  SKU: {activeModalProduct.sku} • Simulated Discount: {activeModalProduct.discPercent}% (-${activeModalProduct.discAmount.toFixed(2)})
                </Text>
              </InlineStack>

              <Text as="h3" variant="headingSm">
                Where the Profit Actually Goes (Doc Section 3 Waterfall):
              </Text>

              <Card padding="0">
                <IndexTable
                  resourceName={{ singular: "component", plural: "components" }}
                  itemCount={7}
                  selectable={false}
                  headings={[
                    { title: "Cost Component" },
                    { title: "Regular Retail", alignment: "end" },
                    { title: `Discounted (${activeModalProduct.discPercent}%)`, alignment: "end" },
                    { title: "Impact Note", alignment: "end" },
                  ]}
                >
                  <IndexTable.Row id="wf-price" position={0}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">1. Selling Price</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">${activeModalProduct.regularPrice.toFixed(2)}</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="semibold" tone="critical">${activeModalProduct.discountedPrice.toFixed(2)}</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="critical">-${activeModalProduct.discAmount.toFixed(2)} markdown</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-cogs" position={1}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd">2. Unit COGS (Wholesale/Mfg)</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.cogs.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.cogs.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="subdued">Fixed (0% discount)</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-ship" position={2}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd">3. Shipping & Packaging</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.shippingCost.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.shippingCost.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="subdued">Fixed carrier fee</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-gw" position={3}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd">4. Payment Gateway (2.9% + $0.30)</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>${((activeModalProduct.regularPrice * 0.029) + 0.3).toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.discountedGatewayFee.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="success">Slight fee reduction</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-ads" position={4}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd">5. Ad Spend / CAC Allocation</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.adSpendPerUnit.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.adSpendPerUnit.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="subdued">Fixed ad acquisition</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-ret" position={5}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd">6. Amortized Return Loss</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.returnLoss.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>${activeModalProduct.returnLoss.toFixed(2)}</IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" tone="subdued">Return rate allowance</Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>

                  <IndexTable.Row id="wf-net" position={6}>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="bold">Net Unit Profit Take-Home</Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                        ${activeModalProduct.regularNetProfit.toFixed(2)} ({activeModalProduct.regularNetMargin}%)
                      </Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text
                        as="span"
                        variant="bodyMd"
                        fontWeight="bold"
                        tone={
                          activeModalProduct.discountedNetProfit > 0
                            ? activeModalProduct.discountedNetMargin > 15
                              ? "success"
                              : "caution"
                            : "critical"
                        }
                      >
                        ${activeModalProduct.discountedNetProfit.toFixed(2)} ({activeModalProduct.discountedNetMargin}%)
                      </Text>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Text as="span" variant="bodySm" fontWeight="bold" tone="critical">
                        -{activeModalProduct.profitErosionPercent}% profit erased
                      </Text>
                    </IndexTable.Cell>
                  </IndexTable.Row>
                </IndexTable>
              </Card>

              <Banner
                tone={activeModalProduct.badgeTone}
                title={`${activeModalProduct.safetyLabel}: ${activeModalProduct.recommendation}`}
              >
                <Text as="p" variant="bodySm">
                  <Text as="span" fontWeight="bold">Discount Safety Floor:</Text> Do not exceed {activeModalProduct.maxSafeDiscountPercent}% discount (${activeModalProduct.maxSafeDiscountAmount.toFixed(2)} off). Any discount above this will cause the SKU to sell below loaded cost (${activeModalProduct.breakEvenPrice.toFixed(2)} break-even).
                </Text>
              </Banner>
            </BlockStack>
          </Modal.Section>
        )}
      </Modal>
        </>
      )}
    </Page>
  );
}
