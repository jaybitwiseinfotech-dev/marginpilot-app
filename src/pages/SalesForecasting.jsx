import { useState, useEffect, useMemo } from "react";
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
  Banner,
  Button,
  ButtonGroup,
  Select,
  TextField,
  IndexTable,
  Tabs,
  ProgressBar,
  Thumbnail,
  Divider,
  Icon,
  EmptyState,
} from "@shopify/polaris";
import {
  MagicIcon,
  OrganizationIcon,
  ExportIcon,
  RefreshIcon,
  LightbulbIcon,
  PackageIcon,
  AlertTriangleIcon,
  CalendarIcon,
  SearchIcon,
  StarIcon,
  CheckCircleIcon,
  ChartVerticalIcon,
  ShieldCheckMarkIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";

const BACKEND_URL = "http://localhost:5000";

async function fetchForecastingData(shop) {
  const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
  if (!res.ok) return null;

  const json = await res.json();
  const savedItems = (json.data || []).filter(
    (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
  );

  if (savedItems.length === 0) return null;

  const merchantFormatted = savedItems.map((p, idx) => ({
    productId: p.productId || `prod-${idx}`,
    title: p.title || "Untitled Product",
    sku: p.sku || "N/A",
    imageUrl: p.imageUrl || "",
    salePrice: parseFloat(p.salePrice) || 50,
    cogs: parseFloat(p.cogs) || 15,
    pkgLabor: Number(((Math.max(0, parseFloat(p.packagingCost) || 1.8) + Math.max(0, parseFloat(p.handlingLabor) || 1.2))).toFixed(2)),
    shippingCost: parseFloat(p.shippingCost) || 5.0,
    gatewayRate: parseFloat(p.paymentGatewayRate) || 0.029,
    gatewayFixed: parseFloat(p.paymentGatewayFixed) !== undefined ? parseFloat(p.paymentGatewayFixed) : 0.3,
    adSpendPerUnit: parseFloat(p.adSpendPerUnit) || 0,
    discountPerUnit: parseFloat(p.discountPerUnit) || 0,
    returnLoss: parseFloat(p.amortizedReturnLoss) || 0.6,
    inventoryCount: parseInt(p.inventoryCount, 10) || Math.max(30, 240 - idx * 25),
    monthlyRunRate: parseInt(p.monthlyVolume, 10) || Math.max(25, 170 - idx * 18),
    trendVelocity: 1.0 + (idx % 3 === 0 ? 0.08 : idx % 2 === 0 ? -0.03 : 0.02),
  }));

  const compSaved = savedItems.filter(
    (p) =>
      p.hasCompetitorProfile ||
      (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
  );

  let compFormatted = null;
  if (compSaved.length > 0) {
    compFormatted = compSaved.map((sp, idx) => {
      const comp = sp.competitor || {};
      const price = parseFloat(comp.salePrice || sp.salePrice || 50);
      const cogs = parseFloat(comp.cogs || sp.cogs || 18);
      const ship = parseFloat(comp.shippingCost || sp.shippingCost || 6);
      const gwRate = 0.029;
      const gwFixed = 0.3;
      const runRate = Math.max(20, Math.round(140 - idx * 15));

      return {
        productId: `comp-${sp.productId}`,
        title: comp.title || `${sp.title} (Competitor)`,
        storeName: comp.storeName || "Market Competitor",
        sku: `COMP-${sp.sku || idx + 1}`,
        imageUrl: comp.imageUrl || sp.imageUrl || "",
        salePrice: price,
        cogs,
        shippingCost: ship,
        gatewayRate: gwRate,
        gatewayFixed: gwFixed,
        adSpendPerUnit: Number((price * 0.15).toFixed(2)),
        discountPerUnit: Number((price * 0.05).toFixed(2)),
        returnLoss: Number((0.03 * 15).toFixed(2)),
        inventoryCount: 999,
        monthlyRunRate: runRate,
        trendVelocity: 1.05,
      };
    });
  }

  return { merchantFormatted, compFormatted };
}

const DEFAULT_MERCHANT_CATALOG = [
  {
    productId: "prod_001",
    title: "Wireless Ergonomic Mechanical Keyboard",
    sku: "KB-WL-01",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    cogs: 42.0,
    shippingCost: 8.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 14.5,
    discountPerUnit: 5.0,
    returnLoss: 0.45,
    inventoryCount: 320,
    monthlyRunRate: 140,
    trendVelocity: 1.08,
  },
  {
    productId: "prod_002",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    shippingCost: 6.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 24.0,
    discountPerUnit: 12.0,
    returnLoss: 1.13,
    inventoryCount: 85,
    monthlyRunRate: 260,
    trendVelocity: 1.15,
  },
  {
    productId: "prod_003",
    title: "Anodized Aluminum Laptop Stand",
    sku: "ACC-STND",
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 18.5,
    shippingCost: 5.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 7.2,
    discountPerUnit: 3.5,
    returnLoss: 0.22,
    inventoryCount: 410,
    monthlyRunRate: 155,
    trendVelocity: 1.02,
  },
  {
    productId: "prod_004",
    title: "Braided 4K DisplayPort to USB-C Cable",
    sku: "CBL-4K-02",
    imageUrl: "",
    salePrice: 24.99,
    cogs: 6.8,
    shippingCost: 3.8,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 4.8,
    discountPerUnit: 2.0,
    returnLoss: 0.12,
    inventoryCount: 650,
    monthlyRunRate: 200,
    trendVelocity: 0.98,
  },
  {
    productId: "prod_005",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    cogs: 12.0,
    shippingCost: 6.2,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 11.0,
    discountPerUnit: 7.5,
    returnLoss: 0.45,
    inventoryCount: 120,
    monthlyRunRate: 95,
    trendVelocity: 1.04,
  },
  {
    productId: "prod_006",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    cogs: 28.0,
    shippingCost: 8.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 16.5,
    discountPerUnit: 8.0,
    returnLoss: 1.7,
    inventoryCount: 90,
    monthlyRunRate: 60,
    trendVelocity: 0.95,
  },
];

const DEFAULT_COMPETITOR_CATALOG = [
  {
    productId: "comp_001",
    title: "Pro Ergonomic Board",
    storeName: "DeskMaster Supply",
    sku: "COMP-KB-01",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 139.99,
    cogs: 45.0,
    shippingCost: 9.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 18.0,
    discountPerUnit: 6.0,
    returnLoss: 0.6,
    inventoryCount: 999,
    monthlyRunRate: 120,
    trendVelocity: 1.04,
  },
  {
    productId: "comp_002",
    title: "GaN Fast Charger 100W",
    storeName: "VoltTech Direct",
    sku: "COMP-CHG-02",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 64.99,
    cogs: 24.0,
    shippingCost: 7.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 19.5,
    discountPerUnit: 9.0,
    returnLoss: 1.2,
    inventoryCount: 999,
    monthlyRunRate: 290,
    trendVelocity: 1.10,
  },
  {
    productId: "comp_003",
    title: "Aluminum Laptop Elevator",
    storeName: "ErgoGear Prime",
    sku: "COMP-STND-03",
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 52.0,
    cogs: 19.0,
    shippingCost: 6.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 9.0,
    discountPerUnit: 4.0,
    returnLoss: 0.3,
    inventoryCount: 999,
    monthlyRunRate: 140,
    trendVelocity: 1.02,
  },
  {
    productId: "comp_004",
    title: "4K USB-C Braided Cable",
    storeName: "CablePro Direct",
    sku: "COMP-CBL-04",
    imageUrl: "",
    salePrice: 22.99,
    cogs: 7.0,
    shippingCost: 4.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 5.0,
    discountPerUnit: 2.0,
    returnLoss: 0.15,
    inventoryCount: 999,
    monthlyRunRate: 210,
    trendVelocity: 0.99,
  },
  {
    productId: "comp_005",
    title: "XXL Desk Pad Leather",
    storeName: "MinimalDesk Co",
    sku: "COMP-MAT-05",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 39.99,
    cogs: 13.0,
    shippingCost: 6.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 12.0,
    discountPerUnit: 5.0,
    returnLoss: 0.5,
    inventoryCount: 999,
    monthlyRunRate: 85,
    trendVelocity: 1.03,
  },
  {
    productId: "comp_006",
    title: "RGB Monitor Lightbar",
    storeName: "GlowTech Studio",
    sku: "COMP-LAMP-06",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 26.0,
    shippingCost: 8.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 14.0,
    discountPerUnit: 6.0,
    returnLoss: 1.4,
    inventoryCount: 999,
    monthlyRunRate: 70,
    trendVelocity: 0.96,
  },
];

export default function SalesForecasting({ onNavigate }) {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [loading, setLoading] = useState(true);

  // Tab State: 0 = Merchant Own Store, 1 = Competitor Benchmark
  const [selectedTab, setSelectedTab] = useState(0);

  // Filter State
  const [searchTerm, setSearchTerm] = useState("");
  const [horizonDays, setHorizonDays] = useState("30");
  const [scenario, setScenario] = useState("expected");
  const [stockoutFilter, setStockoutFilter] = useState("all");
  const [sortBy, setSortBy] = useState("profit_desc");

  // Catalogs
  const [merchantCatalog, setMerchantCatalog] = useState(DEFAULT_MERCHANT_CATALOG);
  const [competitorCatalog, setCompetitorCatalog] = useState(DEFAULT_COMPETITOR_CATALOG);
  const [selectedProductId, setSelectedProductId] = useState(DEFAULT_MERCHANT_CATALOG[0].productId);

  // Price Uplift Simulator Input per product
  const [simPriceChangeByProductId, setSimPriceChangeByProductId] = useState({});

  // Fetch saved products from AI Profit Calculator
  const fetchProducts = async () => {
    try {
      setLoading(true);
      const data = await fetchForecastingData(shop);
      if (data?.merchantFormatted) {
        setMerchantCatalog(data.merchantFormatted);
      } else {
        setMerchantCatalog(DEFAULT_MERCHANT_CATALOG);
      }
      if (data?.compFormatted) {
        setCompetitorCatalog(data.compFormatted);
      } else {
        setCompetitorCatalog(DEFAULT_COMPETITOR_CATALOG);
      }
    } catch {
      setMerchantCatalog(DEFAULT_MERCHANT_CATALOG);
      setCompetitorCatalog(DEFAULT_COMPETITOR_CATALOG);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    fetchForecastingData(shop)
      .then((data) => {
        if (!isMounted) return;
        if (data?.merchantFormatted) {
          setMerchantCatalog(data.merchantFormatted);
        } else {
          setMerchantCatalog(DEFAULT_MERCHANT_CATALOG);
        }
        if (data?.compFormatted) {
          setCompetitorCatalog(data.compFormatted);
        } else {
          setCompetitorCatalog(DEFAULT_COMPETITOR_CATALOG);
        }
      })
      .catch(() => {
        if (!isMounted) return;
        setMerchantCatalog(DEFAULT_MERCHANT_CATALOG);
        setCompetitorCatalog(DEFAULT_COMPETITOR_CATALOG);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [shop]);

  // Current active catalog based on selectedTab
  const currentCatalog = selectedTab === 0 ? merchantCatalog : competitorCatalog;

  const activeProduct =
    currentCatalog.find((p) => p.productId === selectedProductId) ||
    currentCatalog[0] ||
    (selectedTab === 0 ? DEFAULT_MERCHANT_CATALOG[0] : DEFAULT_COMPETITOR_CATALOG[0]);

  const activeSimPriceChange = simPriceChangeByProductId[activeProduct.productId] || "0";

  // Compute forecast for all catalog items based on horizon & scenario
  const forecastedCatalog = useMemo(() => {
    const days = parseInt(horizonDays, 10) || 30;
    const horizonMultiplier = days / 30;

    let scenarioMultiplier = 1.0;
    if (scenario === "optimistic") scenarioMultiplier = 1.15;
    else if (scenario === "conservative") scenarioMultiplier = 0.90;

    return currentCatalog.map((p) => {
      const price = Math.max(0.01, p.salePrice);
      const cogs = p.cogs || 0;
      const shipping = p.shippingCost || 0;
      const gw = (price * (p.gatewayRate || 0.029)) + (p.gatewayFixed !== undefined ? p.gatewayFixed : 0.3);
      const discount = p.discountPerUnit || 0;
      const retLoss = p.returnLoss || 0.6;
      const adSpend = p.adSpendPerUnit || 0;

      const pkgLabor = p.pkgLabor || 0;
      const unitLoadedCost = Number((cogs + pkgLabor + shipping + gw + discount + retLoss + adSpend).toFixed(2));
      const trueNetProfitPerUnit = Number((price - unitLoadedCost).toFixed(2));
      const netMargin = Number(((trueNetProfitPerUnit / price) * 100).toFixed(1));

      // Demand forecast
      const baseRunRate = p.monthlyRunRate || 100;
      const projectedUnits = Math.round(baseRunRate * horizonMultiplier * (p.trendVelocity || 1.0) * scenarioMultiplier);
      const projectedRevenue = Number((projectedUnits * price).toFixed(2));
      const projectedCost = Number((projectedUnits * unitLoadedCost).toFixed(2));
      const projectedNetProfit = Number((projectedUnits * trueNetProfitPerUnit).toFixed(2));

      // Stockout calculations
      const dailyRunRate = baseRunRate / 30;
      const inventory = p.inventoryCount || 50;
      const daysOfInventory = dailyRunRate > 0 ? Math.round(inventory / dailyRunRate) : 999;

      let stockoutRisk = "safe";
      let stockoutBadge = "60+ Days Buffer";
      let stockoutBadgeTone = "success";

      if (daysOfInventory <= 14) {
        stockoutRisk = "critical";
        stockoutBadge = `Stockout in ${daysOfInventory}d`;
        stockoutBadgeTone = "critical";
      } else if (daysOfInventory <= 30) {
        stockoutRisk = "warning";
        stockoutBadge = `Stockout in ${daysOfInventory}d`;
        stockoutBadgeTone = "warning";
      }

      // Reorder recommendation to cover forecast + 14-day safety buffer
      const neededUnits = Math.round(dailyRunRate * (days + 14));
      const recommendedReorder = Math.max(0, neededUnits - inventory);

      return {
        ...p,
        gatewayFee: gw,
        unitLoadedCost,
        trueNetProfitPerUnit,
        netMargin,
        projectedUnits,
        projectedRevenue,
        projectedCost,
        projectedNetProfit,
        daysOfInventory,
        stockoutRisk,
        stockoutBadge,
        stockoutBadgeTone,
        recommendedReorder,
        reorderCost: Number((recommendedReorder * cogs).toFixed(2)),
        reorderProfitPotential: Number((recommendedReorder * trueNetProfitPerUnit).toFixed(2)),
      };
    });
  }, [currentCatalog, horizonDays, scenario]);

  // Overall catalog summary KPIs
  const summary = useMemo(() => {
    let totalRevenue = 0;
    let totalProfit = 0;
    let totalUnits = 0;
    let highMarginStockoutAlerts = 0;

    forecastedCatalog.forEach((p) => {
      totalRevenue += p.projectedRevenue;
      totalProfit += p.projectedNetProfit;
      totalUnits += p.projectedUnits;

      if (p.daysOfInventory <= 30 && p.netMargin >= 20) {
        highMarginStockoutAlerts++;
      }
    });

    const overallMargin = totalRevenue > 0 ? Number(((totalProfit / totalRevenue) * 100).toFixed(1)) : 0;

    return {
      totalProducts: forecastedCatalog.length,
      totalRevenue: Math.round(totalRevenue),
      totalProfit: Math.round(totalProfit),
      totalUnits,
      overallMargin,
      highMarginStockoutAlerts,
    };
  }, [forecastedCatalog]);

  // Filtered and sorted catalog
  const filteredCatalog = useMemo(() => {
    let list = [...forecastedCatalog];

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      );
    }

    if (stockoutFilter === "stockout_soon") {
      list = list.filter((p) => p.daysOfInventory <= 30);
    } else if (stockoutFilter === "high_margin") {
      list = list.filter((p) => p.netMargin >= 25);
    }

    list.sort((a, b) => {
      if (sortBy === "profit_desc") return b.projectedNetProfit - a.projectedNetProfit;
      if (sortBy === "revenue_desc") return b.projectedRevenue - a.projectedRevenue;
      if (sortBy === "units_desc") return b.projectedUnits - a.projectedUnits;
      if (sortBy === "margin_desc") return b.netMargin - a.netMargin;
      if (sortBy === "urgency_asc") return a.daysOfInventory - b.daysOfInventory;
      return 0;
    });

    return list;
  }, [forecastedCatalog, searchTerm, stockoutFilter, sortBy]);

  // Active inspected product computed values
  const activeForecast = forecastedCatalog.find((p) => p.productId === activeProduct.productId) || activeProduct;

  // Simulation calculations
  const simCalc = useMemo(() => {
    const delta = parseFloat(activeSimPriceChange) || 0;
    const newPrice = (activeForecast.salePrice || 50) + delta;
    const newProfitPerUnit = (activeForecast.trueNetProfitPerUnit || 10) + delta;
    const newMargin = newPrice > 0 ? (newProfitPerUnit / newPrice) * 100 : 0;
    const newTotalProfit = (activeForecast.projectedUnits || 100) * newProfitPerUnit;
    const profitDelta = newTotalProfit - (activeForecast.projectedNetProfit || 0);

    return {
      newPrice: Number(newPrice.toFixed(2)),
      newProfitPerUnit: Number(newProfitPerUnit.toFixed(2)),
      newMargin: Number(newMargin.toFixed(1)),
      profitDelta: Math.round(profitDelta),
    };
  }, [activeForecast, activeSimPriceChange]);

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      "Product Title",
      "SKU",
      "Retail Price ($)",
      "True Unit Profit ($)",
      "Net Margin (%)",
      "Current Stock",
      "Days of Inventory Left",
      "Stockout Risk",
      `Projected Units (${horizonDays}d)`,
      "Projected Revenue ($)",
      "Projected Net Profit ($)",
      "Recommended Reorder (units)",
      "Reorder PO Cost ($)",
    ];

    const rows = forecastedCatalog.map((p) => [
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.salePrice.toFixed(2),
      p.trueNetProfitPerUnit.toFixed(2),
      `${p.netMargin}%`,
      p.inventoryCount,
      p.daysOfInventory,
      p.stockoutRisk,
      p.projectedUnits,
      p.projectedRevenue.toFixed(2),
      p.projectedNetProfit.toFixed(2),
      p.recommendedReorder,
      p.reorderCost.toFixed(2),
    ]);

    const csvContent = [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `AI_Sales_Forecast_${selectedTab === 0 ? "Merchant" : "Competitor"}_${horizonDays}d.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const tabs = [
    {
      id: "merchant-forecast",
      content: "Merchant Own Store Forecast",
    },
    {
      id: "competitor-forecast",
      content: "Competitor Store Benchmark Forecast",
    },
  ];

  const sortOptions = [
    { label: "Highest Projected Net Profit ($)", value: "profit_desc" },
    { label: "Highest Projected Revenue ($)", value: "revenue_desc" },
    { label: "Highest Projected Units", value: "units_desc" },
    { label: "Highest Profit Margin (%)", value: "margin_desc" },
    { label: "Stockout Urgency", value: "urgency_asc" },
  ];

  return (
    <Page
      fullWidth
      title="AI Sales Forecasting"
      titleMetadata={<Badge tone="success">Doc Group C #7</Badge>}
      subtitle="Predicts future product sales and estimated profit forward, not just expected revenue."
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => onNavigate && onNavigate("smart-pricing-advisor"),
      }}
      secondaryActions={[
        {
          content: "Export Forecast CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Refresh Catalog",
          icon: RefreshIcon,
          onAction: fetchProducts,
        },
      ]}
    >
      {loading ? (
        <PageLoadingState
          title="Loading AI Sales Forecasting..."
          description="Synthesizing historical trends, sales velocity, and profit projections."
        />
      ) : (
        <BlockStack gap="500">
          {/* Top 4 KPI Summary Cards */}
          <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
            <Card>
              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="success">
                  PROJECTED NET PROFIT ({horizonDays}D)
                </Text>
                <Text as="p" variant="headingXl" fontWeight="bold" tone="success">
                  ${summary.totalProfit.toLocaleString()}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  {selectedTab === 0 ? "Merchant store real cash return" : "Competitor benchmark profit"}
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  PROJECTED GROSS REVENUE ({horizonDays}D)
                </Text>
                <Text as="p" variant="headingXl" fontWeight="bold">
                  ${summary.totalRevenue.toLocaleString()}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Average net margin: {summary.overallMargin}%
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="subdued">
                  FORECASTED UNIT DEMAND
                </Text>
                <Text as="p" variant="headingXl" fontWeight="bold">
                  {summary.totalUnits.toLocaleString()}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Across {summary.totalProducts} {selectedTab === 0 ? "store" : "competitor"} products
                </Text>
              </BlockStack>
            </Card>

            <Card>
              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold" tone="critical">
                  HIGH-MARGIN STOCKOUT RISK
                </Text>
                <Text as="p" variant="headingXl" fontWeight="bold" tone="critical">
                  {summary.highMarginStockoutAlerts}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Champions depleting in ≤ 30 days
                </Text>
              </BlockStack>
            </Card>
          </InlineGrid>

          {/* Time Horizon & Growth Scenario Toggle Bar */}
          <Card>
            <BlockStack gap="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="400">
                {/* Horizon Selection */}
                <InlineStack gap="200" blockAlign="center" wrap>
                  <Text as="span" variant="bodySm" fontWeight="bold">
                    Forecast Horizon:
                  </Text>
                  <ButtonGroup variant="segmented">
                    {[
                      { id: "30", label: "30 Days" },
                      { id: "60", label: "60 Days" },
                      { id: "90", label: "90 Days (Quarter)" },
                    ].map((item) => (
                      <Button
                        key={item.id}
                        icon={CalendarIcon}
                        pressed={horizonDays === item.id}
                        onClick={() => setHorizonDays(item.id)}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </ButtonGroup>
                </InlineStack>

                {/* Scenario Selection */}
                <InlineStack gap="200" blockAlign="center" wrap>
                  <Text as="span" variant="bodySm" fontWeight="bold">
                    Growth Scenario:
                  </Text>
                  <ButtonGroup variant="segmented">
                    {[
                      { id: "conservative", label: "Conservative (-10%)" },
                      { id: "expected", label: "Expected (Baseline)" },
                      { id: "optimistic", label: "Optimistic (+15%)" },
                    ].map((item) => (
                      <Button
                        key={item.id}
                        pressed={scenario === item.id}
                        onClick={() => setScenario(item.id)}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </ButtonGroup>
                </InlineStack>
              </InlineStack>

              <Divider />

              {/* Visual Revenue vs Net Profit Gap Bar */}
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <Text as="span" variant="bodySm" fontWeight="semibold">
                    Projected Gross Revenue vs. Retained True Profit ({summary.overallMargin}% Retention)
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    ${summary.totalProfit.toLocaleString()} Net Cash / ${summary.totalRevenue.toLocaleString()} Revenue
                  </Text>
                </InlineStack>
                <ProgressBar
                  progress={Math.min(100, Math.max(5, summary.overallMargin))}
                  tone="success"
                  size="small"
                />
              </BlockStack>
            </BlockStack>
          </Card>

          {/* Main 2-Column Section: Table on Left + Inspector on Right */}
          <Layout>
            <Layout.Section>
              <BlockStack gap="400">
                <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab} />

                {/* Table Toolbar */}
                <Card>
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <InlineStack gap="300" blockAlign="center" wrap>
                      <Box minWidth="220px">
                        <TextField
                          label="Search products"
                          labelHidden
                          placeholder="Search product or SKU..."
                          value={searchTerm}
                          onChange={setSearchTerm}
                          prefix={<Icon source={SearchIcon} />}
                          autoComplete="off"
                          clearButton
                          onClearButtonClick={() => setSearchTerm("")}
                        />
                      </Box>

                      <ButtonGroup variant="segmented">
                        <Button
                          pressed={stockoutFilter === "all"}
                          onClick={() => setStockoutFilter("all")}
                        >
                          All
                        </Button>
                        <Button
                          icon={AlertTriangleIcon}
                          pressed={stockoutFilter === "stockout_soon"}
                          onClick={() => setStockoutFilter("stockout_soon")}
                        >
                          Stockout Soon
                        </Button>
                        <Button
                          icon={StarIcon}
                          pressed={stockoutFilter === "high_margin"}
                          onClick={() => setStockoutFilter("high_margin")}
                        >
                          Champions
                        </Button>
                      </ButtonGroup>
                    </InlineStack>

                    <InlineStack gap="200" blockAlign="center">
                      <Text as="span" variant="bodySm" tone="subdued" fontWeight="semibold">
                        Sort:
                      </Text>
                      <Select
                        label="Sort by"
                        labelHidden
                        options={sortOptions}
                        value={sortBy}
                        onChange={setSortBy}
                      />
                    </InlineStack>
                  </InlineStack>
                </Card>

                {/* Forecast Table */}
                <Card padding="0">
                  <Box padding="400" background="bg-surface-secondary">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="h3" variant="headingSm">
                          {selectedTab === 0 ? "Merchant Own Store Sales & Profit Forecast" : "Competitor Store Benchmark Forecast"}
                        </Text>
                        <Badge tone="success">{filteredCatalog.length} Products</Badge>
                      </InlineStack>
                      <Text as="span" variant="bodySm" tone="subdued">
                        Forward {horizonDays}-Day Projection ({scenario.toUpperCase()})
                      </Text>
                    </InlineStack>
                  </Box>

                  <IndexTable
                    resourceName={{ singular: "product", plural: "products" }}
                    itemCount={filteredCatalog.length}
                    selectable={false}
                    emptyState={
                      <EmptyState heading="No forecasted products found" image="">
                        <p>Try adjusting your search or filter selection.</p>
                      </EmptyState>
                    }
                    headings={[
                      { title: "Product" },
                      { title: "Stock / Runway" },
                      { title: `Forecast (${horizonDays}d)` },
                      { title: "Revenue" },
                      { title: "Net Profit" },
                      { title: "Margin" },
                    ]}
                  >
                    {filteredCatalog.map((p, index) => {
                      const isSelected = p.productId === activeForecast.productId;
                      const velocityDelta = (p.trendVelocity * 100 - 100).toFixed(0);
                      return (
                        <IndexTable.Row
                          id={p.productId}
                          key={p.productId}
                          position={index}
                          selected={isSelected}
                          onClick={() => setSelectedProductId(p.productId)}
                        >
                          <IndexTable.Cell>
                            <InlineStack gap="300" blockAlign="center" wrap={false}>
                              {p.imageUrl ? (
                                <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
                              ) : (
                                <Box padding="200" background="bg-surface-secondary" borderRadius="100">
                                  <Icon
                                    source={selectedTab === 1 ? OrganizationIcon : PackageIcon}
                                    tone="subdued"
                                  />
                                </Box>
                              )}
                              <BlockStack gap="050">
                                <Text as="span" variant="bodyMd" fontWeight="semibold">
                                  {p.title}
                                </Text>
                                <Text as="span" variant="bodySm" tone="subdued">
                                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku} • ${p.salePrice.toFixed(2)}
                                </Text>
                              </BlockStack>
                            </InlineStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="100">
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                {p.inventoryCount > 500 ? "Market Stock" : `${p.inventoryCount} units`}
                              </Text>
                              <Badge
                                tone={p.stockoutBadgeTone}
                                icon={p.stockoutRisk === "safe" ? CheckCircleIcon : AlertTriangleIcon}
                              >
                                {p.stockoutBadge}
                              </Badge>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="bold">
                                {p.projectedUnits.toLocaleString()} units
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Velocity: {Number(velocityDelta) >= 0 ? `+${velocityDelta}%` : `${velocityDelta}%`}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                ${Math.round(p.projectedRevenue).toLocaleString()}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                ${p.salePrice.toFixed(2)}/ea
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="bold"
                                tone={p.projectedNetProfit > 0 ? "success" : "critical"}
                              >
                                ${Math.round(p.projectedNetProfit).toLocaleString()}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                ${p.trueNetProfitPerUnit.toFixed(2)}/unit
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          <IndexTable.Cell>
                            <Badge
                              tone={
                                p.netMargin >= 25
                                  ? "success"
                                  : p.netMargin >= 10
                                  ? "warning"
                                  : "critical"
                              }
                            >
                              {p.netMargin}%
                            </Badge>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      );
                    })}
                  </IndexTable>
                </Card>
              </BlockStack>
            </Layout.Section>

            {/* Right Column: Active Forecast & Reorder Inspector */}
            <Layout.Section variant="oneThird">
              <Card>
                <BlockStack gap="400">
                  <BlockStack gap="050">
                    <Text as="p" variant="bodySm" fontWeight="bold" tone="subdued">
                      ACTIVE FORECAST INSPECTOR ({selectedTab === 0 ? "MERCHANT" : "COMPETITOR"})
                    </Text>
                    <Text as="h3" variant="headingMd">
                      {activeForecast.title}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      {activeForecast.storeName ? `${activeForecast.storeName} • ` : ""}SKU: {activeForecast.sku} • Retail: ${activeForecast.salePrice?.toFixed(2)}
                    </Text>
                  </BlockStack>

                  {/* Doc Section 3: Where the Profit Actually Goes Breakdown */}
                  <Box
                    padding="300"
                    background="bg-surface-secondary"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor="border"
                  >
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="span" variant="bodySm" fontWeight="bold">
                          WHERE THE PROFIT ACTUALLY GOES
                        </Text>
                        <Badge tone="success">Doc Section 3</Badge>
                      </InlineStack>

                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="subdued">Sale price:</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          ${activeForecast.salePrice?.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: product cost (COGS)</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${activeForecast.cogs?.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: shipping</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${activeForecast.shippingCost?.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: payment / transaction fees</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${(activeForecast.gatewayFee || 0).toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: advertising expense</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${activeForecast.adSpendPerUnit?.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: discounts</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${activeForecast.discountPerUnit?.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="critical">less: returns (amortized)</Text>
                        <Text as="span" variant="bodySm" tone="critical">-${activeForecast.returnLoss?.toFixed(2)}</Text>
                      </InlineStack>

                      <Divider />

                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                          Actual Unit Profit:
                        </Text>
                        <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                          ${activeForecast.trueNetProfitPerUnit?.toFixed(2)} ({activeForecast.netMargin}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  {/* Forward Projection Summary */}
                  <Box
                    padding="300"
                    background="bg-surface-secondary"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor="border"
                  >
                    <BlockStack gap="150">
                      <Text as="p" variant="bodySm" fontWeight="bold">
                        FORWARD {horizonDays}-DAY FORECAST ({scenario.toUpperCase()})
                      </Text>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="subdued">Projected Demand:</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold">
                          {activeForecast.projectedUnits?.toLocaleString()} units
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="subdued">Projected Revenue:</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          ${Math.round(activeForecast.projectedRevenue || 0).toLocaleString()}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodySm" tone="subdued">Total Loaded Costs:</Text>
                        <Text as="span" variant="bodySm" fontWeight="semibold" tone="caution">
                          -${Math.round(activeForecast.projectedCost || 0).toLocaleString()}
                        </Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodyMd" fontWeight="bold">Projected Net Profit:</Text>
                        <Text
                          as="span"
                          variant="bodyMd"
                          fontWeight="bold"
                          tone={activeForecast.projectedNetProfit > 0 ? "success" : "critical"}
                        >
                          ${Math.round(activeForecast.projectedNetProfit || 0).toLocaleString()} ({activeForecast.netMargin}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  {/* Reorder Recommendation Box */}
                  {activeForecast.recommendedReorder > 0 ? (
                    <Banner
                      tone="warning"
                      title={`Reorder Trigger Recommended (+${activeForecast.recommendedReorder} units)`}
                      icon={AlertTriangleIcon}
                    >
                      <Text as="p" variant="bodySm">
                        Current stock ({activeForecast.inventoryCount} units) will deplete in{" "}
                        <Text as="span" fontWeight="bold">{activeForecast.daysOfInventory} days</Text>. Ordering{" "}
                        <Text as="span" fontWeight="bold">{activeForecast.recommendedReorder} units</Text> prevents lost sales and unlocks ~${Math.round(activeForecast.reorderProfitPotential).toLocaleString()} in profit.
                      </Text>
                    </Banner>
                  ) : (
                    <Banner tone="success" icon={CheckCircleIcon}>
                      <Text as="p" variant="bodySm">
                        Adequate stock buffer ({activeForecast.daysOfInventory} days of supply on hand).
                      </Text>
                    </Banner>
                  )}

                  {/* Price Uplift Simulator */}
                  <Box
                    padding="300"
                    background="bg-surface-success"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor="border-success"
                  >
                    <BlockStack gap="300">
                      <InlineStack gap="150" blockAlign="center">
                        <Icon source={MagicIcon} tone="success" />
                        <Text as="h4" variant="headingSm" tone="success">
                          Price Uplift Simulator
                        </Text>
                      </InlineStack>

                      <DollarField
                        label="Adjust Selling Price ($)"
                        step="1"
                        prefix="$"
                        value={activeSimPriceChange}
                        onChange={(value) =>
                          setSimPriceChangeByProductId((prev) => ({
                            ...prev,
                            [activeProduct.productId]: value,
                          }))
                        }
                        autoComplete="off"
                      />

                      <Box
                        padding="250"
                        background="bg-surface"
                        borderRadius="150"
                        borderWidth="025"
                        borderColor="border-success"
                      >
                        <BlockStack gap="100">
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodySm" fontWeight="semibold" tone="success">
                              Simulated Margin:
                            </Text>
                            <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                              {simCalc.newMargin}%
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodySm" fontWeight="semibold" tone="success">
                              Forecasted Profit Delta:
                            </Text>
                            <Text
                              as="span"
                              variant="bodySm"
                              fontWeight="bold"
                              tone={simCalc.profitDelta >= 0 ? "success" : "critical"}
                            >
                              {simCalc.profitDelta >= 0
                                ? `+$${simCalc.profitDelta.toLocaleString()}`
                                : `-$${Math.abs(simCalc.profitDelta).toLocaleString()}`}
                            </Text>
                          </InlineStack>
                        </BlockStack>
                      </Box>
                    </BlockStack>
                  </Box>

                  {/* Navigation Action Buttons */}
                  <BlockStack gap="200">
                    <Button
                      variant="primary"
                      fullWidth
                      icon={LightbulbIcon}
                      onClick={() => onNavigate && onNavigate("smart-pricing-advisor")}
                    >
                      Optimize Price in Pricing Advisor
                    </Button>
                    <Button
                      fullWidth
                      icon={ChartVerticalIcon}
                      onClick={() => onNavigate && onNavigate("profitability-ranking")}
                    >
                      View in Profitability Ranking
                    </Button>
                  </BlockStack>
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>

          {/* Forecasting & Capital Playbook: The 3 Principles of Profit-First Forecasting */}
          <Card>
            <BlockStack gap="400">
              <InlineStack gap="300" blockAlign="center">
                <Box padding="200" background="bg-surface-success" borderRadius="200">
                  <Icon source={ShieldCheckMarkIcon} tone="success" />
                </Box>
                <BlockStack gap="050">
                  <InlineStack gap="200" blockAlign="center">
                    <Text as="h3" variant="headingMd">
                      The 3 Principles of Profit-First Forecasting
                    </Text>
                    <Badge tone="success">Forecasting Playbook</Badge>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Core demand-planning rules to preserve working capital and prevent expensive stockouts
                  </Text>
                </BlockStack>
              </InlineStack>

              <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                <Box
                  padding="400"
                  background="bg-surface-success"
                  borderRadius="200"
                  borderWidth="025"
                  borderColor="border-success"
                >
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Icon source={PackageIcon} tone="success" />
                      <Badge tone="success">Principle 1</Badge>
                    </InlineStack>
                    <Text as="h4" variant="headingSm" tone="success">
                      Protect High-Margin Inventory Runways
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Stocking out on a 35% margin Champion costs real cash. Always trigger purchase orders when runway drops below supplier lead time + 14 days.
                    </Text>
                  </BlockStack>
                </Box>

                <Box
                  padding="400"
                  background="bg-surface-warning"
                  borderRadius="200"
                  borderWidth="025"
                  borderColor="border-warning"
                >
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Icon source={AlertTriangleIcon} tone="caution" />
                      <Badge tone="warning">Principle 2</Badge>
                    </InlineStack>
                    <Text as="h4" variant="headingSm" tone="caution">
                      Beware the Volume Illusion
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      High projected unit sales on a 5% margin product ties up working capital with minimal return. Prioritize cash into higher-margin SKUs.
                    </Text>
                  </BlockStack>
                </Box>

                <Box
                  padding="400"
                  background="bg-surface-info"
                  borderRadius="200"
                  borderWidth="025"
                  borderColor="border-info"
                >
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Icon source={LightbulbIcon} tone="info" />
                      <Badge tone="info">Principle 3</Badge>
                    </InlineStack>
                    <Text as="h4" variant="headingSm" tone="info">
                      Align Prices with Surging Demand
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      When velocity trends upward (+10%), test a modest price increase (+3% to +5%) in Smart Pricing Advisor to boost net profit without hurting conversion.
                    </Text>
                  </BlockStack>
                </Box>
              </InlineGrid>
            </BlockStack>
          </Card>
        </BlockStack>
      )}
    </Page>
  );
}
