import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate } from "react-router";
import {
  Page,
  Card,
  Text,
  BlockStack,
  InlineStack,
  InlineGrid,
  TextField,
  Select,
  Button,
  Badge,
  IndexTable,
  Divider,
  Box,
  Modal,
  Thumbnail,
  Icon,
  Banner,
  ProgressBar,
  Tooltip,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  ExportIcon,
  ArrowRightIcon,
  StarIcon,
  CheckCircleIcon,
  AlertCircleIcon,
  AlertTriangleIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Query store catalog from Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getStoreCatalogForProfitabilityRanking {
        collections(first: 50) {
          nodes {
            id
            title
            handle
            productsCount {
              count
            }
          }
        }
        products(first: 100) {
          nodes {
            id
            title
            handle
            featuredImage {
              url
            }
            collections(first: 10) {
              nodes {
                id
                title
              }
            }
            variants(first: 100) {
              nodes {
                id
                title
                price
                sku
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
    shopifyCollections = json.data?.collections?.nodes || [];
    shopifyProducts = json.data?.products?.nodes || [];
  } catch (err) {
    console.error("[GraphQL] Failed to query catalog:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (pRes.ok) {
      const pData = await pRes.json();
      mongoProfiles = pData.data || [];
    }
  } catch (error) {
    console.warn("[Backend] MongoDB API call error:", error.message);
  }

  // 3. Fetch pre-calculated ranking data from backend
  let backendRanking = null;
  try {
    const rRes = await fetch(`${BACKEND_URL}/api/profitability-ranking?shop=${encodeURIComponent(shop)}`);
    if (rRes.ok) {
      const rData = await rRes.json();
      backendRanking = rData.data || null;
    }
  } catch (error) {
    console.warn("[Backend] Profitability Ranking API error:", error.message);
  }

  // 4. Fetch Hidden Cost Detector overrides so loaded cost & margin match across all pages
  let hiddenCostSummary = null;
  try {
    const hcRes = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (error) {
    console.warn("[Backend] Hidden Cost summary API error:", error.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
    backendRanking,
    hiddenCostSummary,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profitability-ranking",
      moduleLabel: "Product Profitability Ranking",
      title: "Synced catalog & profitability rankings",
      description: "Refreshed net margin rankings, revenue tiers, and profit champions.",
      route: "/app/product-profitability-ranking",
    });
  }

  return { ok: true };
};

export default function ProductProfitabilityRanking() {
  const { shop, shopifyCollections, shopifyProducts, mongoProfiles, hiddenCostSummary = null } = useLoaderData();
  const navigate = useNavigate();
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Search & filter state
  const [searchValue, setSearchValue] = useState("");
  const [selectedCollection, setSelectedCollection] = useState("ALL");
  const [selectedTier, setSelectedTier] = useState("ALL");
  const [sortBy, setSortBy] = useState("profit_desc");
  const [starThresholdInput, setStarThresholdInput] = useState("30");
  const [healthyThresholdInput, setHealthyThresholdInput] = useState("15");
  const [bleederThresholdInput, setBleederThresholdInput] = useState("0");
  const [appliedTierThresholds, setAppliedTierThresholds] = useState({
    star: 30,
    healthy: 15,
    bleeder: 0,
  });

  const starMinThreshold = appliedTierThresholds.star;
  const healthyMinThreshold = appliedTierThresholds.healthy;
  const bleederMaxThreshold = appliedTierThresholds.bleeder;

  const tierStorageKey = `marginpilot_ranking_tier_thresholds_${shop || "default"}`;

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem(tierStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        const star = typeof parsed?.star === "number" ? parsed.star : 30;
        const healthy = typeof parsed?.healthy === "number" ? parsed.healthy : 15;
        const bleeder = typeof parsed?.bleeder === "number" ? parsed.bleeder : 0;
        setStarThresholdInput(String(star));
        setHealthyThresholdInput(String(healthy));
        setBleederThresholdInput(String(bleeder));
        setAppliedTierThresholds({ star, healthy, bleeder });
      }
    } catch (err) {
      console.warn("Could not restore saved tier thresholds:", err);
    }
  }, [tierStorageKey]);

  const handleApplyTierThresholds = () => {
    const star = isNaN(parseFloat(starThresholdInput)) ? 30 : parseFloat(starThresholdInput);
    const healthy = isNaN(parseFloat(healthyThresholdInput))
      ? 15
      : Math.min(star, parseFloat(healthyThresholdInput));
    const bleeder = isNaN(parseFloat(bleederThresholdInput))
      ? 0
      : Math.min(healthy, parseFloat(bleederThresholdInput));
    const next = { star, healthy, bleeder };
    setAppliedTierThresholds(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(tierStorageKey, JSON.stringify(next));
      } catch (err) {
        console.warn("Could not save tier thresholds:", err);
      }
    }
  };

  // Cost breakdown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Fallback demo/seed products if merchant hasn't saved cost profiles yet
  const defaultDemoProfiles = useMemo(() => [
    {
      productId: "demo-1",
      title: "Ultra-Light Carbon Ergonomic Chair",
      sku: "ULC-CHAIR-01",
      imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
      salePrice: 199.00,
      cogs: 68.00,
      shippingCost: 18.50,
      gatewayFee: 6.07,
      adSpendPerUnit: 22.00,
      discountPerUnit: 10.00,
      returnLoss: 4.80,
      netProfit: 69.63,
      netMarginPercent: 35.0,
      monthlyVolume: 45,
    },
    {
      productId: "demo-2",
      title: "Smart Ambient LED Desk Lamp",
      sku: "SAL-LAMP-02",
      imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
      salePrice: 79.00,
      cogs: 28.50,
      shippingCost: 8.50,
      gatewayFee: 2.59,
      adSpendPerUnit: 14.00,
      discountPerUnit: 5.00,
      returnLoss: 2.20,
      netProfit: 18.21,
      netMarginPercent: 23.1,
      monthlyVolume: 80,
    },
    {
      productId: "demo-3",
      title: "Wireless Mechanical Keyboard",
      sku: "WMK-KEY-03",
      imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
      salePrice: 110.00,
      cogs: 48.00,
      shippingCost: 10.50,
      gatewayFee: 3.49,
      adSpendPerUnit: 24.00,
      discountPerUnit: 12.00,
      returnLoss: 3.50,
      netProfit: 8.51,
      netMarginPercent: 7.7,
      monthlyVolume: 60,
    },
    {
      productId: "demo-4",
      title: "Dual Monitor Gas Spring Arm",
      sku: "DMG-ARM-04",
      imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
      salePrice: 65.00,
      cogs: 34.00,
      shippingCost: 14.00,
      gatewayFee: 2.19,
      adSpendPerUnit: 18.00,
      discountPerUnit: 8.00,
      returnLoss: 3.20,
      netProfit: -14.39,
      netMarginPercent: -22.1,
      monthlyVolume: 50,
    },
  ], []);

  // Merge and calculate full ranked list
  const rankedItems = useMemo(() => {
    // 1. Determine raw product base
    let rawList = [];

    // Filter out sample dummy SKUs from mongoProfiles
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (savedProfiles.length > 0) {
      rawList = savedProfiles.map((sp) => {
        const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
        const matchedVariant =
          matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];
        const imageUrl = sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "";

        const savedSalePrice = Number(sp.salePrice);
        const liveVariantPrice = parseFloat(matchedVariant?.price);
        const eco = calculateMerchantEconomics(sp, {
          hiddenCostSummary,
          liveSalePrice:
            Number.isFinite(savedSalePrice) && savedSalePrice > 0
              ? savedSalePrice
              : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
                ? liveVariantPrice
                : null,
        });

        return {
          productId: sp.productId,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title,
          sku: sp.sku || matchedVariant?.sku || "N/A",
          imageUrl,
          collectionIds,
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          packagingCost: eco.packagingCost,
          handlingLabor: eco.handlingLabor,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          adSpendPerUnit: eco.adSpendPerUnit,
          discountPerUnit: eco.discountPerUnit,
          returnLoss: eco.returnLoss,
          totalCost: eco.totalCost,
          netProfit: eco.netProfit,
          netMarginPercent: eco.netMarginPercent,
          monthlyVolume: Number(sp.monthlyUnits ?? 35) || 35,
        };
      });
    } else if (shopifyProducts.length > 0) {
      // Use Shopify live catalog with unitCost
      rawList = shopifyProducts.flatMap((sp) => {
        const variants = sp.variants?.nodes?.length > 0 ? sp.variants.nodes : [null];
        const collectionIds = sp.collections?.nodes?.map((c) => c.id) || [];
        return variants.map((variant) => {
          const rawVariantTitle = variant?.title || "";
          const variantTitle =
            rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
          const hcOverride = hiddenCostSummary?.settings?.skuOverrides?.find((o) => o.productId === sp.id);
          const packagingCost = Math.max(0, Number(hcOverride?.packagingCost ?? hiddenCostSummary?.settings?.defaultPackagingCost ?? 1.80));
          const handlingLabor = Math.max(0, Number(hcOverride?.handlingLabor ?? hiddenCostSummary?.settings?.defaultHandlingLabor ?? 1.20));
          const carrierDeficit = Math.max(0, Number(hcOverride?.carrierDeficit ?? 0));
          const pkgLabor = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
          const salePrice = parseFloat(variant?.price || "50.0");
          const cogs = parseFloat(variant?.inventoryItem?.unitCost?.amount || "18.0");
          const shippingCost = 6.50;
          const gatewayFee = Number((salePrice * 0.029 + 0.30).toFixed(2));
          const adSpendPerUnit = 8.00;
          const discountPerUnit = 2.00;
          const returnLoss = 1.25;

          const totalCost = Number((cogs + pkgLabor + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2));
          const netProfit = Number((salePrice - totalCost).toFixed(2));
          const netMarginPercent = salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

          return {
            productId: sp.id,
            variantId: variant?.id || "",
            variantTitle,
            title: sp.title,
            sku: variant?.sku || "N/A",
            imageUrl: variant?.image?.url || sp.featuredImage?.url || "",
            collectionIds,
            salePrice,
            cogs,
            packagingCost,
            handlingLabor,
            pkgLabor,
            shippingCost,
            gatewayFee,
            adSpendPerUnit,
            discountPerUnit,
            returnLoss,
            totalCost,
            netProfit,
            netMarginPercent,
            monthlyVolume: 30,
          };
        });
      });
    } else {
      // Use demo seed list
      rawList = defaultDemoProfiles.map((d) => ({
        ...d,
        collectionIds: [],
        totalCost: Number((d.cogs + d.shippingCost + d.gatewayFee + d.adSpendPerUnit + d.discountPerUnit + d.returnLoss).toFixed(2)),
      }));
    }

    // 2. Classify Tiers and Recommendations
    let classified = rawList.map((item) => {
      let tier = "HEALTHY";
      let tierLabel = "Healthy Margin";
      let badgeTone = "info";
      let recommendedAction = "Maintain stable price. Monitor shipping & supplier costs.";
      let strategicFocus = "Stable Cash Generator";
      let marketingSignal = "Maintain Spend";
      let marketingTone = "info";

      if (item.netMarginPercent < bleederMaxThreshold || (bleederMaxThreshold === 0 && item.netProfit <= 0)) {
        tier = "BLEEDER";
        tierLabel = "Profit Bleeder";
        badgeTone = "critical";
        recommendedAction = "Urgent: Pause ads & raise price via Smart Pricing Advisor or cut discounts.";
        strategicFocus = "Active Margin Drag";
        marketingSignal = "Pause Ads / Fix Price";
        marketingTone = "critical";
      } else if (item.netMarginPercent >= starMinThreshold) {
        tier = "STAR";
        tierLabel = "Star Product";
        badgeTone = "success";
        recommendedAction = "Scale ad spend aggressively to maximize store-wide net profit.";
        strategicFocus = "High Margin Engine";
        marketingSignal = "Scale Marketing";
        marketingTone = "success";
      } else if (item.netMarginPercent < healthyMinThreshold) {
        tier = "LOW_MARGIN";
        tierLabel = "Low Margin";
        badgeTone = "warning";
        recommendedAction = "Quietly dragging margin. Audit hidden costs or adjust price before scaling ads.";
        strategicFocus = "Quietly Dragging Margin";
        marketingSignal = "Hold / Optimize";
        marketingTone = "warning";
      }

      const totalMonthlyProfit = Number((item.netProfit * (item.monthlyVolume || 30)).toFixed(2));

      return {
        ...item,
        tier,
        tierLabel,
        badgeTone,
        recommendedAction,
        strategicFocus,
        marketingSignal,
        marketingTone,
        totalMonthlyProfit,
      };
    });

    // 3. Search Filter
    if (searchValue.trim() !== "") {
      const term = searchValue.trim().toLowerCase();
      classified = classified.filter(
        (p) =>
          p.title.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term)
      );
    }

    // 4. Collection Filter
    if (selectedCollection !== "ALL") {
      classified = classified.filter(
        (p) => p.collectionIds && p.collectionIds.includes(selectedCollection)
      );
    }

    // 5. Tier Filter
    if (selectedTier !== "ALL") {
      classified = classified.filter((p) => p.tier === selectedTier);
    }

    // 6. Sorting
    classified.sort((a, b) => {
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

    // 7. Assign Sequential Ranks (#1, #2, #3...)
    return classified.map((item, index) => ({
      rank: index + 1,
      ...item,
    }));
  }, [mongoProfiles, shopifyProducts, hiddenCostSummary, defaultDemoProfiles, searchValue, selectedCollection, selectedTier, sortBy, starMinThreshold, healthyMinThreshold, bleederMaxThreshold]);

  // Overall catalog summary KPIs
  const summary = useMemo(() => {
    if (!rankedItems.length) {
      return {
        totalProducts: 0,
        avgMargin: 0,
        avgProfit: 0,
        totalMonthlyProfit: 0,
        starCount: 0,
        healthyCount: 0,
        lowMarginCount: 0,
        bleederCount: 0,
        topProduct: null,
        worstProduct: null,
        topDrivers: [],
        marginDraggers: [],
      };
    }

    let profitSum = 0;
    let marginSum = 0;
    let monthlyProfitSum = 0;
    let starCount = 0;
    let healthyCount = 0;
    let lowMarginCount = 0;
    let bleederCount = 0;

    rankedItems.forEach((p) => {
      profitSum += p.netProfit;
      marginSum += p.netMarginPercent;
      monthlyProfitSum += p.totalMonthlyProfit;
      if (p.tier === "STAR") starCount++;
      else if (p.tier === "HEALTHY") healthyCount++;
      else if (p.tier === "LOW_MARGIN") lowMarginCount++;
      else if (p.tier === "BLEEDER") bleederCount++;
    });

    const avgMargin = Number((marginSum / rankedItems.length).toFixed(1));
    const avgProfit = Number((profitSum / rankedItems.length).toFixed(2));

    const sortedByProfit = [...rankedItems].sort((a, b) => b.netProfit - a.netProfit);
    const topProduct = sortedByProfit[0];
    const worstProduct = sortedByProfit[sortedByProfit.length - 1];
    const topDrivers = sortedByProfit.filter((p) => p.netProfit > 0).slice(0, 3);
    const marginDraggers = [...rankedItems]
      .filter((p) => p.tier === "BLEEDER" || p.tier === "LOW_MARGIN")
      .sort((a, b) => a.netMarginPercent - b.netMarginPercent)
      .slice(0, 3);

    return {
      totalProducts: rankedItems.length,
      avgMargin,
      avgProfit,
      totalMonthlyProfit: Number(monthlyProfitSum.toFixed(2)),
      starCount,
      healthyCount,
      lowMarginCount,
      bleederCount,
      topProduct,
      worstProduct,
      topDrivers,
      marginDraggers,
    };
  }, [rankedItems]);

  // Export ranked table as CSV
  const handleExportCSV = () => {
    const headers = [
      "Rank",
      "Product Title",
      "SKU",
      "Sale Price ($)",
      "COGS ($)",
      "Shipping Cost ($)",
      "Gateway Fee ($)",
      "Ad Spend ($)",
      "Discount ($)",
      "Return Loss ($)",
      "Total Deductions ($)",
      "Net Profit ($)",
      "Net Margin (%)",
      "Profit Tier",
      "Recommended Strategy",
    ];

    const rows = rankedItems.map((p) => [
      p.rank,
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.salePrice.toFixed(2),
      p.cogs.toFixed(2),
      p.shippingCost.toFixed(2),
      p.gatewayFee.toFixed(2),
      p.adSpendPerUnit.toFixed(2),
      p.discountPerUnit.toFixed(2),
      p.returnLoss.toFixed(2),
      p.totalCost.toFixed(2),
      p.netProfit.toFixed(2),
      `${p.netMarginPercent}%`,
      p.tierLabel,
      `"${p.recommendedAction.replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Product_Profitability_Ranking_${shop || "store"}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Rank badge styling helper
  const renderRankBadge = (rank) => {
    if (rank === 1) {
      return <Badge tone="warning">#{rank}</Badge>;
    }
    if (rank === 2) {
      return <Badge tone="info">#{rank}</Badge>;
    }
    if (rank === 3) {
      return <Badge tone="attention">#{rank}</Badge>;
    }
    return <Badge>#{rank}</Badge>;
  };

  // Collection options for dropdown
  const collectionOptions = useMemo(() => {
    const list = [{ label: "All Collections", value: "ALL" }];
    shopifyCollections.forEach((c) => {
      list.push({ label: c.title, value: c.id });
    });
    return list;
  }, [shopifyCollections]);

  // Tier filter options
  const tierOptions = [
    { label: "All Profit Tiers", value: "ALL" },
    { label: `Star Products (Margin >= ${starMinThreshold}%)`, value: "STAR" },
    { label: `Healthy Margin (${healthyMinThreshold}% - ${starMinThreshold}%)`, value: "HEALTHY" },
    { label: `Low Margin (${bleederMaxThreshold}% - ${healthyMinThreshold}%)`, value: "LOW_MARGIN" },
    { label: `Profit Bleeders / Drag (< ${bleederMaxThreshold}%)`, value: "BLEEDER" },
  ];

  // Sorting options
  const sortOptions = [
    { label: "Highest Net Profit ($) (Rank #1)", value: "profit_desc" },
    { label: "Lowest Net Profit ($) (Bleeders first)", value: "profit_asc" },
    { label: "Highest Net Margin (%)", value: "margin_desc" },
    { label: "Lowest Net Margin (%)", value: "margin_asc" },
    { label: "Highest Total Monthly Profit ($)", value: "monthly_profit_desc" },
    { label: "Highest Selling Price ($)", value: "price_desc" },
  ];

  const {
    page: rankedPage,
    setPage: setRankedPage,
    totalPages: rankedTotalPages,
    paginatedItems: paginatedRankedItems,
    totalItems: rankedTotalItems,
  } = usePagination(rankedItems);

  const rowMarkup = paginatedRankedItems.map((product, index) => {
    const isLoss = product.netProfit <= 0;
    const isStar = product.tier === "STAR";

    return (
      <IndexTable.Row id={product.productId} key={product.productId} position={index}>
        {/* 1. Rank */}
        <IndexTable.Cell>
          <InlineStack gap="200" blockAlign="center">
            {renderRankBadge(product.rank)}
          </InlineStack>
        </IndexTable.Cell>

        {/* 2. Product Info */}
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center" wrap={false}>
            {product.imageUrl ? (
              <Thumbnail source={product.imageUrl} alt={product.title} size="small" />
            ) : (
              <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                <Icon source={ProductIcon} tone="subdued" />
              </Box>
            )}
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="semibold" as="span" truncate>
                  {product.title}
                </Text>
                {product.variantTitle && (
                  <Badge tone="attention" size="small">
                    {product.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <Text variant="caption" tone="subdued" as="span">
                  SKU: {product.sku}
                </Text>
                <Badge tone={product.badgeTone} size="small">
                  {product.tierLabel}
                </Badge>
              </InlineStack>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>

        {/* 3. Selling Price */}
        <IndexTable.Cell>
          <Text variant="bodyMd" fontWeight="medium" as="span">
            ${product.salePrice.toFixed(2)}
          </Text>
        </IndexTable.Cell>

        {/* 4. Total Cost Deductions */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" as="span">
              ${product.totalCost.toFixed(2)}
            </Text>
            <Text variant="caption" tone="subdued" as="span">
              COGS: ${product.cogs.toFixed(2)} | Ship: ${product.shippingCost.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 5. Net Profit ($) */}
        <IndexTable.Cell>
          <Text
            variant="bodyMd"
            fontWeight="bold"
            as="span"
            tone={isLoss ? "critical" : isStar ? "success" : undefined}
          >
            {isLoss ? `-$${Math.abs(product.netProfit).toFixed(2)}` : `$${product.netProfit.toFixed(2)}`}
          </Text>
          <Text variant="caption" tone="subdued" as="span">
            / unit
          </Text>
        </IndexTable.Cell>

        {/* 6. Net Margin (%) */}
        <IndexTable.Cell>
          <BlockStack gap="100">
            <InlineStack gap="100" blockAlign="center">
              <Text
                variant="bodyMd"
                fontWeight="bold"
                as="span"
                tone={isLoss ? "critical" : isStar ? "success" : undefined}
              >
                {product.netMarginPercent.toFixed(1)}%
              </Text>
            </InlineStack>
            <Box width="90px">
              <ProgressBar
                progress={Math.max(0, Math.min(100, product.netMarginPercent))}
                size="small"
                tone={isLoss ? "critical" : isStar ? "success" : "highlight"}
              />
            </Box>
          </BlockStack>
        </IndexTable.Cell>

        {/* 7. Strategic AI Action */}
        <IndexTable.Cell>
          <Box maxWidth="240px" minWidth="170px">
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Badge tone={product.marketingTone} size="small">
                  {product.marketingSignal}
                </Badge>
              </InlineStack>
              <Tooltip content={product.recommendedAction}>
                <Text variant="bodyXs" tone="subdued" as="p" truncate>
                  {product.recommendedAction}
                </Text>
              </Tooltip>
            </BlockStack>
          </Box>
        </IndexTable.Cell>

        {/* 8. Quick Actions */}
        <IndexTable.Cell>
          <InlineStack gap="150" wrap={false}>
            <Tooltip content="View complete cost & deduction waterfall">
              <Button
                size="slim"
                onClick={() => setActiveModalProduct(product)}
              >
                Breakdown
              </Button>
            </Tooltip>
            <Tooltip content="Adjust price in Smart Pricing Advisor">
              <Button
                variant={isLoss ? "primary" : "secondary"}
                tone={isLoss ? "critical" : undefined}
                size="slim"
                onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}`)}
              >
                {isLoss ? "Fix Price" : "Reprice"}
              </Button>
            </Tooltip>
          </InlineStack>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Product Profitability Ranking
  const mobileCardMarkup = paginatedRankedItems.map((product) => {
    const isLoss = product.netProfit <= 0;
    const isStar = product.tier === "STAR";

    return (
      <Box
        key={`ppr-mobile-${product.productId}`}
        borderWidth="025"
        borderColor="border"
        borderRadius="300"
        padding="300"
        background="bg-surface"
      >
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              {renderRankBadge(product.rank)}
              {product.imageUrl ? (
                <Thumbnail source={product.imageUrl} alt={product.title} size="small" />
              ) : (
                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                  <Icon source={ProductIcon} tone="subdued" />
                </Box>
              )}
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {product.title}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  SKU: {product.sku}
                </Text>
              </BlockStack>
            </InlineStack>
            <Badge tone={product.badgeTone} size="small">
              {product.tierLabel}
            </Badge>
          </InlineStack>

          {product.variantTitle && (
            <InlineStack gap="100" wrap>
              <Badge tone="attention" size="small">
                {product.variantTitle}
              </Badge>
            </InlineStack>
          )}

          <Box
            background="bg-surface-secondary"
            borderRadius="200"
            padding="250"
          >
            <InlineGrid columns={2} gap="200">
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Net Profit
                </Text>
                <InlineStack gap="100" blockAlign="baseline">
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    as="span"
                    tone={isLoss ? "critical" : isStar ? "success" : undefined}
                  >
                    {isLoss ? `-$${Math.abs(product.netProfit).toFixed(2)}` : `$${product.netProfit.toFixed(2)}`}
                  </Text>
                  <Text variant="bodyXs" tone="subdued" as="span">
                    / unit
                  </Text>
                </InlineStack>
              </BlockStack>
              <BlockStack gap="100">
                <InlineStack align="space-between" blockAlign="center">
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Net Margin
                  </Text>
                  <Text
                    variant="bodyMd"
                    fontWeight="bold"
                    as="span"
                    tone={isLoss ? "critical" : isStar ? "success" : undefined}
                  >
                    {product.netMarginPercent.toFixed(1)}%
                  </Text>
                </InlineStack>
                <ProgressBar
                  progress={Math.max(0, Math.min(100, product.netMarginPercent))}
                  size="small"
                  tone={isLoss ? "critical" : isStar ? "success" : "highlight"}
                />
              </BlockStack>
            </InlineGrid>
          </Box>

          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Price
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                ${product.salePrice.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Loaded Costs
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                ${product.totalCost.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                COGS: ${product.cogs.toFixed(2)} | Ship: ${product.shippingCost.toFixed(2)}
              </Text>
            </BlockStack>
          </InlineGrid>

          <BlockStack gap="050">
            <InlineStack gap="150" blockAlign="center" wrap>
              <Badge tone={product.marketingTone} size="small">
                {product.marketingSignal}
              </Badge>
              <Text variant="bodySm" fontWeight="medium" as="span">
                {product.strategicFocus}
              </Text>
            </InlineStack>
            <Text variant="bodyXs" tone="subdued" as="p">
              {product.recommendedAction}
            </Text>
          </BlockStack>

          <Divider />

          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
            <Button
              size="slim"
              onClick={() => setActiveModalProduct(product)}
            >
              Breakdown
            </Button>
            <Button
              variant={isLoss ? "primary" : "secondary"}
              tone={isLoss ? "critical" : undefined}
              size="slim"
              onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(product.sku || product.productId)}`)}
            >
              {isLoss ? "Fix Price" : "Reprice"}
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profitability rankings synced & refreshed",
    refreshToast: "Profitability rankings refreshed",
  });

  return (
    <Page
      title="Product Profitability Ranking"
      subtitle="Rank products from most profitable to least profitable. Spot margin draggers and scale marketing on real profit drivers."
      compactTitle
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: ArrowRightIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export CSV Report",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "AI Profit Calculator",
          onAction: () => navigate("/app"),
        },
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Product Profitability Ranking..."
          description="Ranking catalog net margins, revenue tiers, and profit champions."
        />
      ) : (
        <>
          <BlockStack gap="500">
            {/* Profit Leakage / Margin Drag Alert Banner */}
            {summary.bleederCount > 0 && (
              <Banner
                title={`${summary.bleederCount} Product(s) Losing Money (Margin Drag Detected)`}
                tone="critical"
              >
                <Text as="p" variant="bodyMd">
                  These products return negative profit after shipping, payment fees, marketing spend, and returns are deducted.
                  Every unit sold erodes store margins. Review their prices immediately in the <strong>Smart Pricing Advisor</strong> or reduce discounts.
                </Text>
              </Banner>
            )}

            {/* 1. Executive Summary KPI Grid */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              {/* Card 1: Top Profit Driver */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text variant="subheadingMd" tone="subdued" as="span">
                      #1 Profit Driver
                    </Text>
                    <Badge tone="success" size="small">
                      Rank #1
                    </Badge>
                  </InlineStack>
                  {summary.topProduct ? (
                    <BlockStack gap="100">
                      <Text variant="headingLg" fontWeight="bold" as="h3">
                        ${summary.topProduct.netProfit.toFixed(2)}
                        <Text as="span" variant="bodyMd" fontWeight="regular" tone="subdued">
                          {" "}/ unit ({summary.topProduct.netMarginPercent.toFixed(1)}%)
                        </Text>
                      </Text>
                      <Text variant="bodySm" tone="subdued" as="span" truncate>
                        {summary.topProduct.title}
                      </Text>
                    </BlockStack>
                  ) : (
                    <Text variant="bodyMd" tone="subdued">No products audited</Text>
                  )}
                </BlockStack>
              </Card>

              {/* Card 2: Catalog Average Net Margin */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text variant="subheadingMd" tone="subdued" as="span">
                      Catalog Avg Margin
                    </Text>
                    <Badge tone={summary.avgMargin >= 20 ? "success" : summary.avgMargin >= 10 ? "info" : "warning"} size="small">
                      {summary.avgMargin >= 20 ? "Healthy" : "Moderate"}
                    </Badge>
                  </InlineStack>
                  <BlockStack gap="100">
                    <Text variant="headingLg" fontWeight="bold" as="h3">
                      {summary.avgMargin.toFixed(1)}%
                    </Text>
                    <Text variant="bodySm" tone="subdued" as="span">
                      Avg profit: ${summary.avgProfit.toFixed(2)} per unit
                    </Text>
                  </BlockStack>
                </BlockStack>
              </Card>

              {/* Card 3: Margin Draggers & Vulnerable Items */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text variant="subheadingMd" tone="subdued" as="span">
                      Margin Draggers
                    </Text>
                    <Badge tone={summary.bleederCount > 0 ? "critical" : "success"} size="small">
                      {summary.bleederCount > 0 ? "Action Required" : "All Profitable"}
                    </Badge>
                  </InlineStack>
                  <BlockStack gap="100">
                    <Text
                      variant="headingLg"
                      fontWeight="bold"
                      as="h3"
                      tone={summary.bleederCount > 0 ? "critical" : undefined}
                    >
                      {summary.bleederCount + summary.lowMarginCount} Products
                    </Text>
                    <Text variant="bodySm" tone="subdued" as="span">
                      {summary.bleederCount} losing money, {summary.lowMarginCount} low-margin
                    </Text>
                  </BlockStack>
                </BlockStack>
              </Card>

              {/* Card 4: Est. Realized Monthly Profit */}
              <Card>
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text variant="subheadingMd" tone="subdued" as="span">
                      Est. Monthly Profit
                    </Text>
                    <Badge tone="info" size="small">
                      {summary.totalProducts} Audited
                    </Badge>
                  </InlineStack>
                  <BlockStack gap="100">
                    <Text variant="headingLg" fontWeight="bold" as="h3">
                      ${summary.totalMonthlyProfit.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </Text>
                    <Text variant="bodySm" tone="subdued" as="span">
                      Across estimated catalog volume
                    </Text>
                  </BlockStack>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* 2. Strategic Tier Distribution Overview */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <Text variant="headingMd" as="h2">
                    Profitability Tiers &amp; Strategic Actions
                  </Text>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleApplyTierThresholds();
                    }}
                  >
                    <InlineStack gap="200" blockAlign="end" wrap>
                      <Box minWidth="115px" maxWidth="115px">
                        <PercentageField
                          label="Star Min (%)"
                          max={100}
                          value={starThresholdInput}
                          onChange={setStarThresholdInput}
                          autoComplete="off"
                        />
                      </Box>
                      <Box minWidth="120px" maxWidth="120px">
                        <PercentageField
                          label="Healthy Min (%)"
                          max={100}
                          value={healthyThresholdInput}
                          onChange={setHealthyThresholdInput}
                          autoComplete="off"
                        />
                      </Box>
                      <Box minWidth="125px" maxWidth="125px">
                        <PercentageField
                          label="Bleeder Below (%)"
                          max={100}
                          value={bleederThresholdInput}
                          onChange={setBleederThresholdInput}
                          autoComplete="off"
                        />
                      </Box>
                      <InlineStack gap="200" blockAlign="center">
                        <Button variant="primary" size="slim" submit>
                          Apply
                        </Button>
                        {(starThresholdInput !== "30" ||
                          healthyThresholdInput !== "15" ||
                          bleederThresholdInput !== "0" ||
                          appliedTierThresholds.star !== 30 ||
                          appliedTierThresholds.healthy !== 15 ||
                          appliedTierThresholds.bleeder !== 0) && (
                            <Button
                              size="slim"
                              onClick={() => {
                                setStarThresholdInput("30");
                                setHealthyThresholdInput("15");
                                setBleederThresholdInput("0");
                                setAppliedTierThresholds({ star: 30, healthy: 15, bleeder: 0 });
                                if (typeof window !== "undefined") {
                                  try {
                                    window.localStorage.removeItem(tierStorageKey);
                                    } catch (err) {
                                      console.warn("Could not clear tier thresholds:", err);
                                    }
                                  }
                                }}
                              >
                                Reset
                              </Button>
                            )}
                      </InlineStack>
                    </InlineStack>
                  </form>
                </InlineStack>

                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                  {/* Star Tier */}
                  <Box
                    background={selectedTier === "STAR" ? "bg-surface-selected" : "bg-surface-secondary"}
                    padding="200"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor={selectedTier === "STAR" ? "border-focus" : "border"}
                  >
                    <Button
                      variant="tertiary"
                      fullWidth
                      textAlign="left"
                      pressed={selectedTier === "STAR"}
                      onClick={() => setSelectedTier(selectedTier === "STAR" ? "ALL" : "STAR")}
                    >
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="150" blockAlign="center">
                            <Icon source={StarIcon} tone="success" />
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              Star Drivers ({summary.starCount})
                            </Text>
                          </InlineStack>
                          <Badge tone="success" size="small">&ge; {starMinThreshold}%</Badge>
                        </InlineStack>
                        <Text variant="caption" tone="subdued">
                          Action: Scale marketing & ad spend. High return per order.
                        </Text>
                      </BlockStack>
                    </Button>
                  </Box>

                  {/* Healthy Tier */}
                  <Box
                    background={selectedTier === "HEALTHY" ? "bg-surface-selected" : "bg-surface-secondary"}
                    padding="200"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor={selectedTier === "HEALTHY" ? "border-focus" : "border"}
                  >
                    <Button
                      variant="tertiary"
                      fullWidth
                      textAlign="left"
                      pressed={selectedTier === "HEALTHY"}
                      onClick={() => setSelectedTier(selectedTier === "HEALTHY" ? "ALL" : "HEALTHY")}
                    >
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="150" blockAlign="center">
                            <Icon source={CheckCircleIcon} tone="info" />
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              Healthy Margin ({summary.healthyCount})
                            </Text>
                          </InlineStack>
                          <Badge tone="info" size="small">{healthyMinThreshold}% - {starMinThreshold}%</Badge>
                        </InlineStack>
                        <Text variant="caption" tone="subdued">
                          Action: Protect margins. Keep supplier and fulfillment costs stable.
                        </Text>
                      </BlockStack>
                    </Button>
                  </Box>

                  {/* Low Margin Tier */}
                  <Box
                    background={selectedTier === "LOW_MARGIN" ? "bg-surface-selected" : "bg-surface-secondary"}
                    padding="200"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor={selectedTier === "LOW_MARGIN" ? "border-focus" : "border"}
                  >
                    <Button
                      variant="tertiary"
                      fullWidth
                      textAlign="left"
                      pressed={selectedTier === "LOW_MARGIN"}
                      onClick={() => setSelectedTier(selectedTier === "LOW_MARGIN" ? "ALL" : "LOW_MARGIN")}
                    >
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="150" blockAlign="center">
                            <Icon source={AlertCircleIcon} tone="warning" />
                            <Text variant="bodyMd" fontWeight="bold" as="span">
                              Low Margin ({summary.lowMarginCount})
                            </Text>
                          </InlineStack>
                          <Badge tone="warning" size="small">{bleederMaxThreshold}% - {healthyMinThreshold}%</Badge>
                        </InlineStack>
                        <Text variant="caption" tone="subdued">
                          Action: Optimize packaging, shipping deficit, and small price adjustments.
                        </Text>
                      </BlockStack>
                    </Button>
                  </Box>

                  {/* Bleeder Tier */}
                  <Box
                    background={selectedTier === "BLEEDER" ? "bg-surface-selected" : "bg-surface-secondary"}
                    padding="200"
                    borderRadius="200"
                    borderWidth="025"
                    borderColor={selectedTier === "BLEEDER" ? "border-focus" : "border"}
                  >
                    <Button
                      variant="tertiary"
                      fullWidth
                      textAlign="left"
                      pressed={selectedTier === "BLEEDER"}
                      onClick={() => setSelectedTier(selectedTier === "BLEEDER" ? "ALL" : "BLEEDER")}
                    >
                      <BlockStack gap="100">
                        <InlineStack align="space-between" blockAlign="center">
                          <InlineStack gap="150" blockAlign="center">
                            <Icon source={AlertTriangleIcon} tone="critical" />
                            <Text variant="bodyMd" fontWeight="bold" as="span" tone="critical">
                              Profit Bleeders ({summary.bleederCount})
                            </Text>
                          </InlineStack>
                          <Badge tone="critical" size="small">&lt; {bleederMaxThreshold}%</Badge>
                        </InlineStack>
                        <Text variant="caption" tone="subdued">
                          Action: Urgent reprice via Smart Advisor or eliminate discounts.
                        </Text>
                      </BlockStack>
                    </Button>
                  </Box>
                </InlineGrid>
              </BlockStack>
            </Card>

            {/* 2b. At-a-Glance Priority Order: Marketing Investment vs Margin Drag */}
            {rankedItems.length > 0 && (
              <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text variant="headingSm" as="h3" tone="success">
                        Deserves More Marketing Investment
                      </Text>
                      <Badge tone="success">Top Profit Drivers</Badge>
                    </InlineStack>
                    {summary.topDrivers.length > 0 ? (
                      <BlockStack gap="200">
                        {summary.topDrivers.map((item, idx) => (
                          <Box key={`top-${item.productId}-${idx}`} background="bg-surface-success-subdued" padding="250" borderRadius="200">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <InlineStack gap="300" blockAlign="center" wrap={false}>
                                <Thumbnail
                                  source={item.imageUrl || ProductIcon}
                                  alt={item.title}
                                  size="small"
                                />
                                <BlockStack gap="050">
                                  <Text variant="bodySm" fontWeight="bold" as="span">
                                    #{idx + 1} {item.title}{item.variantTitle ? ` (${item.variantTitle})` : ""}
                                  </Text>
                                  <Text variant="bodyXs" tone="subdued" as="span">
                                    Profit: +${item.netProfit.toFixed(2)}/unit &bull; Margin: {item.netMarginPercent.toFixed(1)}%
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                              <Button size="slim" onClick={() => setActiveModalProduct(item)}>
                                Breakdown
                              </Button>
                            </InlineStack>
                          </Box>
                        ))}
                      </BlockStack>
                    ) : (
                      <Text variant="bodySm" tone="subdued" as="p">
                        No profitable products found in the current filter.
                      </Text>
                    )}
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text variant="headingSm" as="h3" tone="critical">
                        Quietly Dragging on Margin
                      </Text>
                      <Badge tone={summary.marginDraggers.length > 0 ? "critical" : "success"}>
                        {summary.marginDraggers.length > 0 ? "Needs Attention" : "No Margin Drag"}
                      </Badge>
                    </InlineStack>
                    {summary.marginDraggers.length > 0 ? (
                      <BlockStack gap="200">
                        {summary.marginDraggers.map((item, idx) => (
                          <Box
                            key={`drag-${item.productId}-${idx}`}
                            background={item.netProfit <= 0 ? "bg-surface-critical-subdued" : "bg-surface-warning-subdued"}
                            padding="250"
                            borderRadius="200"
                          >
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <InlineStack gap="300" blockAlign="center" wrap={false}>
                                <Thumbnail
                                  source={item.imageUrl || ProductIcon}
                                  alt={item.title}
                                  size="small"
                                />
                                <BlockStack gap="050">
                                  <Text variant="bodySm" fontWeight="bold" as="span">
                                    {item.title}{item.variantTitle ? ` (${item.variantTitle})` : ""}
                                  </Text>
                                  <Text variant="bodyXs" tone={item.netProfit <= 0 ? "critical" : "caution"} as="span">
                                    {item.netProfit <= 0
                                      ? `-$${Math.abs(item.netProfit).toFixed(2)}/unit`
                                      : `+$${item.netProfit.toFixed(2)}/unit`} &bull; Margin: {item.netMarginPercent.toFixed(1)}%
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                              <Button
                                size="slim"
                                variant={item.netProfit <= 0 ? "primary" : "secondary"}
                                tone={item.netProfit <= 0 ? "critical" : undefined}
                                onClick={() => navigate(`/app/smart-pricing-advisor?selectSku=${encodeURIComponent(item.sku || item.productId)}`)}
                              >
                                {item.netProfit <= 0 ? "Fix Price" : "Optimize"}
                              </Button>
                            </InlineStack>
                          </Box>
                        ))}
                      </BlockStack>
                    ) : (
                      <Text variant="bodySm" tone="subdued" as="p">
                        All filtered products maintain healthy margins (&ge; 15%).
                      </Text>
                    )}
                  </BlockStack>
                </Card>
              </InlineGrid>
            )}

            {/* 3. Search, Filters & Controls Card */}
            <Card>
              <BlockStack gap="300">
                <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                  <TextField
                    label="Search Products or SKU"
                    value={searchValue}
                    onChange={setSearchValue}
                    placeholder="e.g. Chair, SKU-101"
                    prefix={<Icon source={SearchIcon} tone="subdued" />}
                    clearButton
                    onClearButtonClick={() => setSearchValue("")}
                    autoComplete="off"
                  />

                  <Select
                    label="Filter by Collection"
                    options={collectionOptions}
                    value={selectedCollection}
                    onChange={setSelectedCollection}
                  />

                  <Select
                    label="Profitability Tier"
                    options={tierOptions}
                    value={selectedTier}
                    onChange={setSelectedTier}
                  />

                  <Select
                    label="Sort Order"
                    options={sortOptions}
                    value={sortBy}
                    onChange={setSortBy}
                  />
                </InlineGrid>

                {/* Active Filters Clear Button */}
                {(searchValue || selectedCollection !== "ALL" || selectedTier !== "ALL") && (
                  <InlineStack align="end">
                    <Button
                      variant="plain"
                      onClick={() => {
                        setSearchValue("");
                        setSelectedCollection("ALL");
                        setSelectedTier("ALL");
                      }}
                    >
                      Reset all filters
                    </Button>
                  </InlineStack>
                )}
              </BlockStack>
            </Card>

            {/* 4. Full Product Profitability Ranking IndexTable */}
            <Card padding="0">
              {mdUp ? (
                <IndexTable
                  resourceName={{ singular: "product", plural: "products" }}
                  itemCount={paginatedRankedItems.length}
                  headings={[
                    { title: "Rank" },
                    { title: "Product" },
                    { title: "Price" },
                    { title: "Loaded Costs" },
                    { title: "Net Profit" },
                    { title: "Net Margin" },
                    { title: "Strategic Action" },
                    { title: "Actions" },
                  ]}
                  selectable={false}
                >
                  {rowMarkup}
                </IndexTable>
              ) : rankedItems.length > 0 ? (
                <Box padding="400">
                  <BlockStack gap="300">
                    {mobileCardMarkup}
                  </BlockStack>
                </Box>
              ) : (
                <Box padding="600">
                  <Text tone="subdued" alignment="center" as="p">
                    No products match the current filters.
                  </Text>
                </Box>
              )}
              <ListPagination
                page={rankedPage}
                totalPages={rankedTotalPages}
                totalItems={rankedTotalItems}
                onPageChange={setRankedPage}
              />
            </Card>

          </BlockStack>

          {/* 5. Detailed Waterfall Cost Breakdown Modal */}
          {activeModalProduct && (
            <Modal
              open={Boolean(activeModalProduct)}
              onClose={() => setActiveModalProduct(null)}
              title={`Profit Breakdown: ${activeModalProduct.title}`}
              primaryAction={{
                content: "Reprice with Smart Pricing Advisor",
                onAction: () => {
                  const pid = activeModalProduct.productId;
                  setActiveModalProduct(null);
                  navigate(`/app/smart-pricing-advisor?productId=${encodeURIComponent(pid)}`);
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
                <BlockStack gap="400">
                  {/* Product header in modal */}
                  <InlineStack gap="300" blockAlign="center">
                    {activeModalProduct.imageUrl ? (
                      <Thumbnail source={activeModalProduct.imageUrl} alt={activeModalProduct.title} size="medium" />
                    ) : (
                      <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                        <Icon source={ProductIcon} tone="subdued" />
                      </Box>
                    )}
                    <BlockStack gap="050">
                      <Text variant="headingMd" as="h4">
                        {activeModalProduct.title}
                      </Text>
                      <Text variant="caption" tone="subdued" as="span">
                        SKU: {activeModalProduct.sku} | Rank #{activeModalProduct.rank} in Catalog
                      </Text>
                      <div>
                        <Badge tone={activeModalProduct.badgeTone}>
                          {activeModalProduct.tierLabel}
                        </Badge>
                      </div>
                    </BlockStack>
                  </InlineStack>

                  <Divider />

                  {/* Worked Example Style Breakdown */}
                  <Text variant="headingSm" as="h4">
                    Unit Economics Waterfall (Per Unit)
                  </Text>

                  <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                    <BlockStack gap="200">
                      <InlineStack align="space-between">
                        <Text variant="bodyMd" fontWeight="bold">Customer Sale Price</Text>
                        <Text variant="bodyMd" fontWeight="bold">${activeModalProduct.salePrice.toFixed(2)}</Text>
                      </InlineStack>

                      <Divider />

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Product Cost (COGS / Supplier)</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.cogs.toFixed(2)}</Text>
                      </InlineStack>

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Shipping</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.shippingCost.toFixed(2)}</Text>
                      </InlineStack>

                      {activeModalProduct.pkgLabor > 0 && (
                        <InlineStack align="space-between">
                          <Text variant="bodySm" tone="subdued">less: Packaging &amp; Handling Labor</Text>
                          <Text variant="bodySm" tone="critical">-${activeModalProduct.pkgLabor.toFixed(2)}</Text>
                        </InlineStack>
                      )}

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Payment & Gateway Fees</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                      </InlineStack>

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Advertising / CAC Expense</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                      </InlineStack>

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Discounts & Promo Reductions</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.discountPerUnit.toFixed(2)}</Text>
                      </InlineStack>

                      <InlineStack align="space-between">
                        <Text variant="bodySm" tone="subdued">less: Amortized Returns Loss</Text>
                        <Text variant="bodySm" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                      </InlineStack>

                      <Divider />

                      <InlineStack align="space-between">
                        <Text variant="bodyMd" fontWeight="bold">Total Cost Deductions</Text>
                        <Text variant="bodyMd" fontWeight="bold">-${activeModalProduct.totalCost.toFixed(2)}</Text>
                      </InlineStack>

                      <Divider />

                      <InlineStack align="space-between">
                        <Text
                          variant="headingMd"
                          fontWeight="bold"
                          tone={activeModalProduct.netProfit <= 0 ? "critical" : "success"}
                        >
                          Actual Realized Net Profit
                        </Text>
                        <Text
                          variant="headingMd"
                          fontWeight="bold"
                          tone={activeModalProduct.netProfit <= 0 ? "critical" : "success"}
                        >
                          ${activeModalProduct.netProfit.toFixed(2)} ({activeModalProduct.netMarginPercent.toFixed(1)}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  {/* AI Strategic Advice Banner */}
                  <Banner
                    title={`AI Recommendation: ${activeModalProduct.strategicFocus}`}
                    tone={activeModalProduct.badgeTone}
                  >
                    <Text as="p" variant="bodyMd">
                      {activeModalProduct.recommendedAction}
                    </Text>
                  </Banner>
                </BlockStack>
              </Modal.Section>
            </Modal>
          )}
        </>
      )}
    </Page>
  );
}
