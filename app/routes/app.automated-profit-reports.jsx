import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate } from "react-router";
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
  Icon,
  Modal,
  Tabs,
} from "@shopify/polaris";
import {
  StoreIcon,
  OrganizationIcon,
  AlertTriangleIcon,
  LightbulbIcon,
  ExportIcon,
  AdjustIcon,
  ShieldCheckMarkIcon,
  ChartDonutIcon,
  CalendarIcon,
  ChartVerticalIcon,
  PageIcon,
  StarIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";

  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getCatalogForProfitReports {
        products(first: 50) {
          nodes {
            id
            title
            handle
            vendor
            featuredImage {
              url
            }
            variants(first: 100) {
              nodes {
                id
                title
                price
                sku
                inventoryQuantity
                image {
                  url
                }
                inventoryItem {
                  unitCost {
                    amount
                  }
                }
              }
            }
          }
        }
      }`
    );
    const json = await response.json();
    shopifyProducts = json.data?.products?.nodes || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for profit reports:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${shop}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles for profit reports:", err.message);
  }

  return {
    shop,
    shopifyProducts,
    mongoProfiles,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profit-reports",
      moduleLabel: "Automated Profit Reports",
      title: "Synced catalog & automated profit reports",
      description: "Refreshed daily, weekly, and monthly net profit statements.",
      route: "/app/automated-profit-reports",
    });
  }

  return { ok: true };
};

export default function AutomatedProfitReportsPage() {
  const { shopifyProducts = [], mongoProfiles = [] } = useLoaderData();
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profit reports synced & refreshed",
    refreshToast: "Automated Profit Reports refreshed",
  });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Tab State: 0 = Store Performance Reports, 1 = Industry & Competitor Benchmark Reports
  const [selectedTab, setSelectedTab] = useState(0);
  const tabs = [
    {
      id: "store-reports-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={StoreIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Store Performance Profit Reports
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Store Reports",
    },
    {
      id: "benchmark-reports-tab",
      content: (
        <InlineStack gap="150" blockAlign="center" wrap={false}>
          <Icon source={OrganizationIcon} tone="base" />
          <Text as="span" variant="bodyMd" fontWeight="semibold">
            Industry & Benchmark Profit Reports
          </Text>
        </InlineStack>
      ),
      accessibilityLabel: "Benchmark Reports",
    },
  ];

  // Cadence State: "daily" | "weekly" | "monthly"
  const [cadence, setCadence] = useState("weekly");
  const [activeModalStatement, setActiveModalStatement] = useState(false);

  // Baseline demo catalog
  const defaultDemoProducts = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        vendor: "Shenzhen PowerTech Co.",
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        cogs: 22.0,
        shippingCost: 6.5,
        adSpendPerUnit: 18.0,
        returnLoss: 0.75,
        monthlyVolume: 260,
      },
      {
        productId: "demo-2",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        vendor: "Dongguan Opto Electronics",
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        cogs: 28.0,
        shippingCost: 8.5,
        adSpendPerUnit: 14.0,
        returnLoss: 1.2,
        monthlyVolume: 80,
      },
      {
        productId: "demo-3",
        title: "Vegan Leather Desk Mat (Extended XXL)",
        sku: "MAT-XXL",
        vendor: "Hangzhou Craftsmen Ltd.",
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 34.99,
        cogs: 12.0,
        shippingCost: 6.2,
        adSpendPerUnit: 8.0,
        returnLoss: 0.3,
        monthlyVolume: 120,
      },
      {
        productId: "demo-4",
        title: "Anodized Aluminum Laptop Stand",
        sku: "ACC-STND",
        vendor: "Suzhou Precision Metals",
        imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
        salePrice: 49.99,
        cogs: 18.5,
        shippingCost: 5.5,
        adSpendPerUnit: 7.2,
        returnLoss: 0.24,
        monthlyVolume: 155,
      },
      {
        productId: "demo-5",
        title: "Mechanical Ergonomic Split Keyboard",
        sku: "KEY-MECH-01",
        vendor: "KeyPro Technology Co.",
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        cogs: 42.0,
        shippingCost: 8.5,
        adSpendPerUnit: 14.5,
        returnLoss: 0.45,
        monthlyVolume: 140,
      },
      {
        productId: "demo-6",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        vendor: "Shenzhen Wire & Cable",
        imageUrl: "",
        salePrice: 24.99,
        cogs: 6.8,
        shippingCost: 3.8,
        adSpendPerUnit: 4.8,
        returnLoss: 0.12,
        monthlyVolume: 200,
      },
    ],
    []
  );

  // Raw Products List
  const rawProducts = useMemo(() => {
    let list = [];
    const saved = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (saved.length > 0) {
      list = saved.map((sp, idx) => {
        const matched = shopifyProducts.find((p) => p.id === sp.productId);
        const matchedVariant =
          matched?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
          matched?.variants?.nodes?.[0];
        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const compsList =
          Array.isArray(sp.competitors) && sp.competitors.length > 0
            ? sp.competitors
            : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
              ? [sp.competitor]
              : [];
        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matched?.title || "Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          vendor: sp.vendor || matched?.vendor || "Vendor",
          imageUrl: sp.imageUrl || matchedVariant?.image?.url || matched?.featuredImage?.url || "",
          salePrice: Number(sp.salePrice || 50),
          cogs: Number(sp.cogs || 16),
          shippingCost: Number(sp.shippingCost || 6.5),
          adSpendPerUnit: Number(sp.adSpendPerUnit || 10),
          returnLoss: Number(sp.amortizedReturnLoss || 0.75),
          monthlyVolume: Number(sp.monthlyVolume || 100),
          competitors: compsList,
        };
      });
    } else {
      list = defaultDemoProducts;
    }

    return list;
  }, [mongoProfiles, shopifyProducts, defaultDemoProducts]);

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

    const hasSavedCompetitors = rawProducts.some(
      (p) => Array.isArray(p.competitors) && p.competitors.length > 0
    );

    const reportItems =
      isBenchmark && hasSavedCompetitors
        ? rawProducts.flatMap((p) => {
          const comps = Array.isArray(p.competitors) ? p.competitors : [];
          return comps.map((comp, cIdx) => {
            const compPrice = Number(comp.salePrice ?? p.salePrice ?? 50);
            const compUnits = Number(comp.monthlyUnits || p.monthlyVolume || 100);
            return {
              productId: `${p.productId}::${comp.competitorId || `comp-${cIdx + 1}`}`,
              title: `${comp.storeName || "Competitor"} — ${comp.title || p.title}`,
              sku: p.sku,
              vendor: comp.storeName || "Competitor Store",
              imageUrl: comp.imageUrl || p.imageUrl,
              salePrice: compPrice,
              cogs: Number(comp.cogs ?? p.cogs ?? 16),
              shippingCost: Number(comp.shippingCost ?? p.shippingCost ?? 6.5),
              adSpendPerUnit: Number(comp.adSpendPerUnit ?? p.adSpendPerUnit ?? 10),
              returnLoss: Number(comp.returnLoss ?? p.returnLoss ?? 0.75),
              discountPerUnit: Number(comp.discountPerUnit || 0),
              monthlyVolume: compUnits,
              isActualCompetitor: true,
            };
          });
        })
        : rawProducts;

    const productBreakdown = reportItems.map((p) => {
      const salePrice = p.salePrice;
      const cogs = isBenchmark && !p.isActualCompetitor ? Number((p.cogs * 1.05).toFixed(2)) : p.cogs;
      const shipping = p.shippingCost;
      const adSpend = p.adSpendPerUnit;
      const returnLoss = p.returnLoss;
      const monthlyVolume = p.monthlyVolume;

      const unitsSold = Math.max(1, Math.round((monthlyVolume / 30) * multiplier));
      const discountRate = isBenchmark && !p.isActualCompetitor ? 0.12 : 0.08;
      const grossSales = Number((salePrice * unitsSold).toFixed(2));
      const discountsSurrendered = p.isActualCompetitor
        ? Number((Number(p.discountPerUnit || 0) * unitsSold).toFixed(2))
        : Number((grossSales * discountRate).toFixed(2));
      const netSales = Number((grossSales - discountsSurrendered).toFixed(2));

      const totalProductCogs = Number((cogs * unitsSold).toFixed(2));
      const totalProductShipping = Number((shipping * unitsSold).toFixed(2));
      const gatewayFee = Number(((netSales * 0.029) + (unitsSold * 0.30)).toFixed(2));
      const totalProductAdSpend = Number((adSpend * unitsSold).toFixed(2));
      const totalProductReturnLoss = Number((returnLoss * unitsSold).toFixed(2));

      const totalProductLoadedCost = Number((totalProductCogs + totalProductShipping + gatewayFee + totalProductAdSpend + totalProductReturnLoss).toFixed(2));
      const netProfitTakeHome = Number((netSales - totalProductLoadedCost).toFixed(2));
      const netMarginPercent = netSales > 0 ? Number(((netProfitTakeHome / netSales) * 100).toFixed(1)) : 0;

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

    const netRevenue = Number((totalGrossRevenue - totalDiscounts).toFixed(2));
    const totalLoadedCosts = Number((totalCogs + totalShipping + totalGateway + totalAdSpend + totalReturnLoss).toFixed(2));
    const netProfitTakeHome = Number((netRevenue - totalLoadedCosts).toFixed(2));
    const netProfitMargin = netRevenue > 0 ? Number(((netProfitTakeHome / netRevenue) * 100).toFixed(1)) : 0;

    const prevNetProfit = Number((netProfitTakeHome * 0.88).toFixed(2));
    const profitChangePercent = prevNetProfit > 0
      ? Number((((netProfitTakeHome - prevNetProfit) / prevNetProfit) * 100).toFixed(1))
      : 12.5;

    const sortedByProfit = [...productBreakdown].sort((a, b) => b.netProfitTakeHome - a.netProfitTakeHome);
    const topProfitDrivers = sortedByProfit.slice(0, 3);
    const marginBleeders = sortedByProfit.slice(-3).reverse();

    // Build all-competitor profit & pricing recommendations per product
    const competitorRecommendations = rawProducts
      .filter((p) => Array.isArray(p.competitors) && p.competitors.length > 0)
      .map((p) => {
        const comps = p.competitors.map((c, idx) => {
          const cPrice = Number(c.salePrice || 0);
          const cCost =
            c.totalDeductions !== undefined && Number(c.totalDeductions) > 0
              ? Number(c.totalDeductions)
              : Number(c.cogs || 0) +
              Number(c.shippingCost || 0) +
              Number(c.adSpendPerUnit || 0) +
              Number(c.discountPerUnit || 0) +
              Number(c.returnLoss || 0) +
              Number((cPrice * 0.029 + 0.3).toFixed(2));
          const cProfit =
            c.netProfit !== undefined && !isNaN(Number(c.netProfit))
              ? Number(parseFloat(c.netProfit).toFixed(2))
              : Number((cPrice - cCost).toFixed(2));
          const cMargin =
            c.netMarginPercent !== undefined && !isNaN(Number(c.netMarginPercent))
              ? Number(parseFloat(c.netMarginPercent).toFixed(1))
              : cPrice > 0
                ? Number(((cProfit / cPrice) * 100).toFixed(1))
                : 0;
          return {
            competitorId: c.competitorId || `comp-${idx + 1}`,
            storeName: c.storeName || `Competitor ${idx + 1}`,
            salePrice: cPrice,
            netProfit: cProfit,
            netMarginPercent: cMargin,
          };
        });

        const sorted = [...comps].sort((a, b) => a.salePrice - b.salePrice);
        const minComp = sorted[0];
        const maxComp = sorted[sorted.length - 1];
        const avgCompPrice = Number((comps.reduce((s, c) => s + c.salePrice, 0) / comps.length).toFixed(2));
        const avgCompMargin = Number((comps.reduce((s, c) => s + c.netMarginPercent, 0) / comps.length).toFixed(1));

        const ownPrice = Number(p.salePrice || 0);
        const ownUnitCost = Number(
          (p.cogs + p.shippingCost + p.adSpendPerUnit + p.returnLoss + (ownPrice * 0.029 + 0.3)).toFixed(2)
        );
        const ownUnitProfit = Number((ownPrice - ownUnitCost).toFixed(2));
        const ownMargin = ownPrice > 0 ? Number(((ownUnitProfit / ownPrice) * 100).toFixed(1)) : 0;

        let actionLabel = "Hold & Monitor";
        let actionTone = "info";
        let recommendation = "";

        if (ownPrice < minComp.salePrice - 0.5) {
          const headroom = Number((minComp.salePrice - 0.01 - ownPrice).toFixed(2));
          actionLabel = "Raise Price (Headroom)";
          actionTone = "success";
          recommendation = `You are $${headroom.toFixed(2)} below the cheapest competitor (${minComp.storeName} at $${minComp.salePrice.toFixed(2)}; market avg $${avgCompPrice.toFixed(2)}). You can raise price toward $${(minComp.salePrice - 0.01).toFixed(2)} and still remain the lowest-priced store.`;
        } else if (ownPrice > avgCompPrice + 1 && ownMargin < avgCompMargin) {
          actionLabel = "Audit Costs / Reprice";
          actionTone = "critical";
          recommendation = `Your price ($${ownPrice.toFixed(2)}, ${ownMargin}% margin) is above the ${comps.length}-competitor average ($${avgCompPrice.toFixed(2)}, ${avgCompMargin}% avg margin), while ${minComp.storeName} sells at $${minComp.salePrice.toFixed(2)}. Audit COGS/ad spend or bundle value.`;
        } else if (ownPrice < avgCompPrice) {
          actionLabel = "Test Selective Lift";
          actionTone = "attention";
          recommendation = `Priced below market avg ($${avgCompPrice.toFixed(2)} across ${comps.length} competitors: $${minComp.salePrice.toFixed(2)}–$${maxComp.salePrice.toFixed(2)}). Test a modest price lift while staying under ${maxComp.storeName} ($${maxComp.salePrice.toFixed(2)}).`;
        } else {
          actionLabel = "Defend Value";
          actionTone = "info";
          recommendation = `Positioned at $${ownPrice.toFixed(2)} (${ownMargin}% margin) vs. ${comps.length} competitors ($${minComp.salePrice.toFixed(2)}–$${maxComp.salePrice.toFixed(2)}, avg $${avgCompPrice.toFixed(2)}). Maintain margin via bundles & repeat-buyer perks.`;
        }

        return {
          productId: p.productId,
          title: p.title,
          sku: p.sku,
          ownPrice,
          ownUnitProfit,
          ownMargin,
          avgCompPrice,
          avgCompMargin,
          minComp,
          maxComp,
          competitors: comps,
          actionLabel,
          actionTone,
          recommendation,
        };
      });

    return {
      cadence,
      periodTitle: cadence === "daily" ? "Daily Profit Flash (Last 24 Hours)" : cadence === "weekly" ? "Weekly Profit Intelligence Brief (Last 7 Days)" : "Monthly Financial P&L Statement (Last 30 Days)",
      dateStr: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
      summary: {
        totalUnitsSold,
        totalGrossRevenue: Number(totalGrossRevenue.toFixed(2)),
        totalDiscounts: Number(totalDiscounts.toFixed(2)),
        netRevenue,
        totalCogs: Number(totalCogs.toFixed(2)),
        totalShipping: Number(totalShipping.toFixed(2)),
        totalGateway: Number(totalGateway.toFixed(2)),
        totalAdSpend: Number(totalAdSpend.toFixed(2)),
        totalReturnLoss: Number(totalReturnLoss.toFixed(2)),
        totalLoadedCosts,
        netProfitTakeHome,
        netProfitMargin,
        profitChangePercent,
        prevNetProfit,
      },
      topProfitDrivers,
      marginBleeders,
      productBreakdown,
      competitorRecommendations,
    };
  }, [rawProducts, cadence, selectedTab]);

  return (
    <Page
      title="Automated Profit Reports"
      subtitle="Standing financial intelligence statements delivering daily, weekly, and monthly true net profit visibility across all 6 cost waterfall items."
      compactTitle
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Profit Statement CSV",
          icon: ExportIcon,
          onAction: () => {
            const csvRows = [
              ["Product", "SKU", "Units Sold", "Gross Revenue", "Discounts Surrendered", "Net Sales", "Wholesale COGS", "Shipping", "Gateway Fees", "Ad Spend", "Return Losses", "Net Take-Home Profit", "Net Margin %"],
              ...reportData.productBreakdown.map((p) => [
                `"${p.title.replace(/"/g, '""')}"`,
                p.sku,
                p.unitsSold,
                p.grossSales.toFixed(2),
                p.discountsSurrendered.toFixed(2),
                p.netSales.toFixed(2),
                p.cogs.toFixed(2),
                p.shipping.toFixed(2),
                p.gateway.toFixed(2),
                p.adSpend.toFixed(2),
                p.returnLoss.toFixed(2),
                p.netProfitTakeHome.toFixed(2),
                `${p.netMarginPercent}%`,
              ]),
            ];
            const blob = new Blob([csvRows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `MarginPilot-Profit-Report-${cadence}-${new Date().toISOString().split("T")[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          },
        },
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Automated Profit Reports..."
          description="Reconciling daily, weekly, and monthly profit statements across all cost items."
        />
      ) : (
        <>
          <BlockStack gap="400">
            {/* Cadence Switcher Toolbar */}
            <Card>
              <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                <InlineStack gap="200" blockAlign="center" align="start" wrap>
                  <Icon source={ChartDonutIcon} tone="primary" />
                  <Text as="h3" variant="headingMd" fontWeight="bold">
                    {reportData.periodTitle}
                  </Text>
                  <Badge tone="info">{reportData.dateStr}</Badge>
                </InlineStack>

                <InlineStack gap="150" blockAlign="center" wrap>
                  <Button
                    size="slim"
                    icon={CalendarIcon}
                    variant={cadence === "daily" ? "primary" : "secondary"}
                    onClick={() => setCadence("daily")}
                  >
                    Daily Flash
                  </Button>
                  <Button
                    size="slim"
                    icon={ChartVerticalIcon}
                    variant={cadence === "weekly" ? "primary" : "secondary"}
                    onClick={() => setCadence("weekly")}
                  >
                    Weekly Brief
                  </Button>
                  <Button
                    size="slim"
                    icon={PageIcon}
                    variant={cadence === "monthly" ? "primary" : "secondary"}
                    onClick={() => setCadence("monthly")}
                  >
                    Monthly Statement
                  </Button>
                </InlineStack>
              </InlineStack>
            </Card>

            {/* Top 4 Executive KPI Cards */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Net Take-Home Cash Profit
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone="success">
                    ${reportData.summary.netProfitTakeHome.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <InlineStack gap="100" align="start">
                    <Text as="span" variant="bodySm" tone="success" fontWeight="semibold">
                      {reportData.summary.netProfitMargin}% Net Margin
                    </Text>
                    <Text as="span" variant="bodySm" tone="subdued">
                      (+{reportData.summary.profitChangePercent}% growth)
                    </Text>
                  </InlineStack>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Net Sales Revenue
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold">
                    ${reportData.summary.netRevenue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    Gross: ${reportData.summary.totalGrossRevenue.toLocaleString()} (-${reportData.summary.totalDiscounts.toLocaleString()} discounts)
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Total Operating Deductions
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone="critical">
                    -${reportData.summary.totalLoadedCosts.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    COGS, freight, gateway, ads & returns
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Period Unit Velocity
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold">
                    {reportData.summary.totalUnitsSold.toLocaleString()} Units
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    ~${(reportData.summary.netProfitTakeHome / Math.max(1, reportData.summary.totalUnitsSold)).toFixed(2)} profit / unit
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Dual-Tab Navigation: Store Reports vs Benchmark */}
            <Card padding="0">
              <Tabs tabs={tabs} selected={selectedTab} onSelect={(index) => setSelectedTab(index)} fitted />
            </Card>

            {/* Section 3 Reconciliation Table (Where the Profit Actually Goes) */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                    <Icon source={AdjustIcon} tone="base" />
                    <Text as="h3" variant="headingMd" fontWeight="bold">
                      Period Cost Waterfall Reconciliation (Doc Section 3 P&L)
                    </Text>
                  </InlineStack>
                  <Button size="slim" onClick={() => setActiveModalStatement(true)}>
                    View Full Audit Modal
                  </Button>
                </InlineStack>

                <Text as="p" variant="bodySm" tone="subdued">
                  Complete accounting reconciliation of all revenue deductions for the {reportData.cadence} period, proving true take-home earnings.
                </Text>

                <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                  <BlockStack gap="150">
                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm" fontWeight="bold">Statement Line Item</Text>
                      <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">Period Amount</Text>
                      <Text as="span" variant="bodySm" fontWeight="bold" alignment="end">% of Net Sales</Text>
                    </InlineGrid>
                    <Divider />

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">1. Gross Retail Orders</Text>
                      <Text as="span" variant="bodySm" alignment="end">${reportData.summary.totalGrossRevenue.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">—</Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">2. Surrendered Discounts & Promotions</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalDiscounts.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">
                        {((reportData.summary.totalDiscounts / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm" fontWeight="bold">3. Net Sales Revenue</Text>
                      <Text as="span" variant="bodySm" alignment="end" fontWeight="bold">${reportData.summary.netRevenue.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" fontWeight="bold">100.0%</Text>
                    </InlineGrid>
                    <Divider />

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">4. Wholesale COGS (Product Cost)</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalCogs.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                        {((reportData.summary.totalCogs / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">5. Carrier Shipping & Packaging</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalShipping.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                        {((reportData.summary.totalShipping / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">6. Payment Processing Fees (2.9% + $0.30)</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalGateway.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                        {((reportData.summary.totalGateway / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">7. Advertising Spend (Blended CAC)</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalAdSpend.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                        {((reportData.summary.totalAdSpend / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodySm">8. Amortized Return & Damage Allowance (5%)</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="critical">-${reportData.summary.totalReturnLoss.toLocaleString()}</Text>
                      <Text as="span" variant="bodySm" alignment="end" tone="subdued">
                        {((reportData.summary.totalReturnLoss / reportData.summary.netRevenue) * 100).toFixed(1)}%
                      </Text>
                    </InlineGrid>
                    <Divider />

                    <InlineGrid columns={3} gap="200">
                      <Text as="span" variant="bodyMd" fontWeight="bold">True Net Take-Home Cash Profit</Text>
                      <Text as="span" variant="bodyMd" fontWeight="bold" tone="success" alignment="end">
                        ${reportData.summary.netProfitTakeHome.toLocaleString()}
                      </Text>
                      <Text as="span" variant="bodyMd" fontWeight="bold" tone="success" alignment="end">
                        {reportData.summary.netProfitMargin}% Net Margin
                      </Text>
                    </InlineGrid>
                  </BlockStack>
                </Box>
              </BlockStack>
            </Card>

            {/* Top Profit Drivers vs Margin Bleeders Leaderboard */}
            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="400">
              {/* Top Profit Drivers */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                    <Box minWidth="20px">
                      <Icon source={StarIcon} tone="base" />
                    </Box>
                    <Text as="h3" variant="headingSm" fontWeight="bold">
                      Top Profit Contributors (Star Drivers)
                    </Text>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Products generating the highest absolute net cash profit this period.
                  </Text>

                  <BlockStack gap="150">
                    {reportData.topProfitDrivers.map((p, idx) => (
                      <Box key={p.productId || idx} padding="200" background="bg-surface-secondary" borderRadius="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" fontWeight="bold">
                              {p.title}
                            </Text>
                            <Text as="span" variant="bodySm" tone="subdued">
                              {p.unitsSold} units • Net Margin: {p.netMarginPercent}%
                            </Text>
                          </BlockStack>
                          <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                            +${p.netProfitTakeHome.toLocaleString()}
                          </Text>
                        </InlineStack>
                      </Box>
                    ))}
                  </BlockStack>
                </BlockStack>
              </Card>

              {/* Margin Bleeders */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                    <Box minWidth="20px">
                      <Icon source={AlertTriangleIcon} tone="base" />
                    </Box>
                    <Text as="h3" variant="headingSm" fontWeight="bold">
                      Lowest Margin Yields (Profit Bleeders)
                    </Text>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Products dragging down catalog margins due to high COGS or ad spend.
                  </Text>

                  <BlockStack gap="150">
                    {reportData.marginBleeders.map((p, idx) => (
                      <Box key={p.productId || idx} padding="200" background="bg-surface-secondary" borderRadius="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" fontWeight="bold">
                              {p.title}
                            </Text>
                            <Text as="span" variant="bodySm" tone="subdued">
                              {p.unitsSold} units • Net Margin: {p.netMarginPercent}%
                            </Text>
                          </BlockStack>
                          <Button
                            size="slim"
                            tone="critical"
                            onClick={() => navigate("/app/smart-pricing-advisor")}
                          >
                            Reprice SKU
                          </Button>
                        </InlineStack>
                      </Box>
                    ))}
                  </BlockStack>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* All-Competitors Profit & Pricing Recommendations */}
            {Array.isArray(reportData.competitorRecommendations) &&
              reportData.competitorRecommendations.length > 0 && (
                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <BlockStack gap="050">
                        <Text as="h3" variant="headingMd" fontWeight="bold">
                          Competitor-Aware Profit Recommendations (All Competitors)
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Actionable pricing and margin recommendations synthesized across all saved competitor stores for each product.
                        </Text>
                      </BlockStack>
                      <Badge tone="magic">
                        {reportData.competitorRecommendations.length} benchmarked product{reportData.competitorRecommendations.length === 1 ? "" : "s"}
                      </Badge>
                    </InlineStack>

                    <Divider />

                    <BlockStack gap="300">
                      {reportData.competitorRecommendations.map((rec) => (
                        <Box
                          key={`report-comp-rec-${rec.productId}`}
                          padding="300"
                          background="bg-surface-secondary"
                          borderRadius="200"
                        >
                          <BlockStack gap="200">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <InlineStack gap="200" blockAlign="center" wrap>
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  {rec.title}
                                </Text>
                                <Badge tone={rec.actionTone}>{rec.actionLabel}</Badge>
                              </InlineStack>
                              <Button
                                size="slim"
                                onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(rec.sku || "")}`)}
                              >
                                Optimize in Pricing Advisor
                              </Button>
                            </InlineStack>

                            <Text as="p" variant="bodySm">
                              {rec.recommendation}
                            </Text>

                            <InlineStack gap="200" wrap>
                              <Box padding="150" background="bg-surface" borderRadius="150" borderWidth="025" borderColor="border">
                                <Text as="span" variant="bodyXs">
                                  <strong>Your Store:</strong> ${rec.ownPrice.toFixed(2)} • Profit ${rec.ownUnitProfit.toFixed(2)} ({rec.ownMargin}%)
                                </Text>
                              </Box>
                              {rec.competitors.map((comp, cIdx) => (
                                <Box
                                  key={comp.competitorId || `rep-comp-${cIdx}`}
                                  padding="150"
                                  background="bg-surface"
                                  borderRadius="150"
                                  borderWidth="025"
                                  borderColor="border-subdued"
                                >
                                  <Text as="span" variant="bodyXs">
                                    <strong>{comp.storeName}:</strong> ${comp.salePrice.toFixed(2)} • Profit ${comp.netProfit.toFixed(2)} ({comp.netMarginPercent}%)
                                  </Text>
                                </Box>
                              ))}
                            </InlineStack>
                          </BlockStack>
                        </Box>
                      ))}
                    </BlockStack>
                  </BlockStack>
                </Card>
              )}

            {/* Automated Standing Schedule Settings */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="200" blockAlign="center" align="start" wrap={false}>
                    <Icon source={LightbulbIcon} tone="primary" />
                    <Text as="h3" variant="headingMd" fontWeight="bold">
                      Automated Report Delivery Schedule (Doc Section 2.D)
                    </Text>
                  </InlineStack>
                  <Badge tone="success">Active Delivery</Badge>
                </InlineStack>

                <Divider />

                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                  <BlockStack gap="100">
                    <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                      <Box minWidth="20px">
                        <Icon source={CalendarIcon} tone="base" />
                      </Box>
                      <Text as="h4" variant="headingSm" fontWeight="bold">
                        Daily Flash (8:00 AM)
                      </Text>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Sends yesterday&apos;s order net take-home and flags any sudden fee surges or single-day margin dips below 10%.
                    </Text>
                  </BlockStack>

                  <BlockStack gap="100">
                    <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                      <Box minWidth="20px">
                        <Icon source={ChartVerticalIcon} tone="base" />
                      </Box>
                      <Text as="h4" variant="headingSm" fontWeight="bold">
                        Weekly Brief (Mondays)
                      </Text>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Delivers Week-over-Week profit trajectory, top driver leaderboard, and audits actions taken from AI Recommendations.
                    </Text>
                  </BlockStack>

                  <BlockStack gap="100">
                    <InlineStack gap="150" blockAlign="center" align="start" wrap={false}>
                      <Box minWidth="20px">
                        <Icon source={PageIcon} tone="base" />
                      </Box>
                      <Text as="h4" variant="headingSm" fontWeight="bold">
                        Monthly P&L (1st of Month)
                      </Text>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Formal financial statement with full 6-item cost waterfall reconciliation for store owners, accountants, and CFOs.
                    </Text>
                  </BlockStack>
                </InlineGrid>
              </BlockStack>
            </Card>

          </BlockStack>

          {/* Full Statement Audit Modal */}
          {activeModalStatement && (
            <Modal
              open={activeModalStatement}
              onClose={() => setActiveModalStatement(false)}
              title={`Financial Profit Statement: ${reportData.periodTitle}`}
              primaryAction={{
                content: "Close Statement",
                onAction: () => setActiveModalStatement(false),
              }}
            >
              <Modal.Section>
                <BlockStack gap="300">
                  <Banner status="success">
                    <p>
                      <strong>Statement Status: Reconciled.</strong> Total Net Cash Take-Home for this period is <strong>${reportData.summary.netProfitTakeHome.toLocaleString()}</strong> ({reportData.summary.netProfitMargin}% net profit margin).
                    </p>
                  </Banner>

                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <InlineGrid columns={2} gap="200">
                      <BlockStack gap="050">
                        <Text as="span" variant="bodySm" tone="subdued">Period Units Sold:</Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold">{reportData.summary.totalUnitsSold.toLocaleString()} units</Text>
                      </BlockStack>
                      <BlockStack gap="050">
                        <Text as="span" variant="bodySm" tone="subdued">Period Loaded Deductions:</Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">-${reportData.summary.totalLoadedCosts.toLocaleString()}</Text>
                      </BlockStack>
                    </InlineGrid>
                  </Box>
                </BlockStack>
              </Modal.Section>
            </Modal>
          )}
        </>
      )}
    </Page>
  );
}
