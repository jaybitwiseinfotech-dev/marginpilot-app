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
  ProgressBar,
  TextField,
  Select,
  IndexTable,
  Thumbnail,
  Icon,
  Modal,
  Tabs,
  Checkbox,
  useBreakpoints,
} from "@shopify/polaris";
import {
  SearchIcon,
  ProductIcon,
  StoreIcon,
  LightbulbIcon,
  ExportIcon,
  AdjustIcon,
  CashDollarIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getCatalogForDiscountImpact {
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
    console.warn("[GraphQL] Could not query Shopify catalog for discount impact:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    const res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles for discount impact:", err.message);
  }

  // 3. Fetch Hidden Cost Detector overrides so loaded cost & margin match across all pages
  let hiddenCostSummary = null;
  try {
    const hcRes = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      hiddenCostSummary = hcData.data || null;
    }
  } catch (err) {
    console.warn("[Backend] Hidden Cost summary API call error:", err.message);
  }

  return {
    shop,
    shopifyCollections,
    shopifyProducts,
    mongoProfiles,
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
      module: "discount-analyzer",
      moduleLabel: "Discount Impact Analyzer",
      title: "Synced catalog & discount impact simulator",
      description: "Refreshed product margins and break-even discount thresholds.",
      route: "/app/discount-impact-analyzer",
    });
  }

  return { ok: true };
};

export default function DiscountImpactAnalyzerPage() {
  const { shopifyCollections = [], shopifyProducts = [], mongoProfiles = [], hiddenCostSummary = null } = useLoaderData();
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Discount analyzer synced & refreshed",
    refreshToast: "Discount Impact Analyzer refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Tab State: 0 = Merchant Own Store, 1 = Competitor Benchmark
  const [selectedTab, setSelectedTab] = useState(0);
  const tabs = [
    {
      id: "merchant-discount-tab",
      content: "Merchant Own Store Discounts",
      panelID: "merchant-discount-panel",
    },
    {
      id: "competitor-discount-tab",
      content: "Competitor Store Benchmark Discounts",
      panelID: "competitor-discount-panel",
    },
  ];

  // Simulation State
  const [discountPercent, setDiscountPercent] = useState("15");
  const [customDiscountType, setCustomDiscountType] = useState("percent"); // "percent" | "dollar"
  const [customValue, setCustomValue] = useState("");
  const [selectedDiscountKeys, setSelectedDiscountKeys] = useState([]);
  const [tableCheckedKeys, setTableCheckedKeys] = useState([]);
  const [productDiscountOverrides, setProductDiscountOverrides] = useState({});

  // Search & Filter State
  const [searchValue, setSearchValue] = useState("");
  const [selectedCollection, setSelectedCollection] = useState("ALL");
  const [selectedTier, setSelectedTier] = useState("ALL");
  const [sortBy, setSortBy] = useState("loss_desc");

  // Selected product drilldown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);
  const [modalCustomDiscount, setModalCustomDiscount] = useState("15");

  // Default demo profiles
  const defaultDemoProfiles = useMemo(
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
          monthlyVolume: 130,
        },
      },
      {
        productId: "demo-5",
        title: "Wireless Ergonomic Mechanical Keyboard",
        sku: "KB-WL-01",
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

  // Compute Analyzed Products under active simulation
  const analyzedCatalog = useMemo(() => {
    let rawList = [];
    const isCompetitorView = selectedTab === 1;

    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (isCompetitorView) {
      const compSaved = savedProfiles.filter(
        (p) =>
          p.hasCompetitorProfile ||
          (Array.isArray(p.competitors) && p.competitors.length > 0) ||
          (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
      );

      if (compSaved.length > 0) {
        rawList = compSaved.flatMap((sp, idx) => {
          const compsList =
            Array.isArray(sp.competitors) && sp.competitors.length > 0
              ? sp.competitors
              : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
                ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
                : [];

          return compsList.map((comp, cIdx) => {
            const compId = comp.competitorId || `comp-${cIdx + 1}`;
            const price = Number(comp.salePrice ?? sp.salePrice ?? 50);
            const cogs = Number(comp.cogs ?? sp.cogs ?? 18);
            const ship = Number(comp.shippingCost ?? sp.shippingCost ?? 6);
            const gwRate = Number(comp.paymentGatewayRate ?? 0.029);
            const gwFixed = Number(comp.paymentGatewayFixed ?? 0.3);
            const gw =
              comp.gatewayFee !== undefined && !isNaN(Number(comp.gatewayFee))
                ? Number(comp.gatewayFee)
                : Number((price > 0 ? price * gwRate + gwFixed : 0).toFixed(2));
            const retRate = Number(comp.returnRate ?? 0.03);
            const retCost = Number(comp.returnCostPerUnit ?? 15.0);
            const rLoss =
              comp.returnLoss !== undefined && !isNaN(Number(comp.returnLoss))
                ? Number(comp.returnLoss)
                : Number((retRate * retCost).toFixed(2));
            const adSpend =
              comp.adSpendPerUnit !== undefined && !isNaN(Number(comp.adSpendPerUnit))
                ? Number(comp.adSpendPerUnit)
                : Number((price * 0.15).toFixed(2));
            const volume = Number(comp.monthlyVolume || comp.monthlyUnits || Math.max(30, Math.round(140 - idx * 15)));

            return {
              productId: `comp-${sp.productId}-${compId}`,
              baseProductId: sp.productId,
              title: comp.title || `${sp.title} (Competitor)`,
              storeName: comp.storeName || "Market Competitor",
              sku: `COMP-${sp.sku || idx + 1}`,
              imageUrl: comp.imageUrl || sp.imageUrl || "",
              collectionIds: sp.collectionIds || [],
              salePrice: price,
              cogs,
              shippingCost: ship,
              gatewayRate: gwRate,
              gatewayFixed: gwFixed,
              gatewayFee: gw,
              adSpendPerUnit: adSpend,
              discountPerUnit: Number(comp.discountPerUnit || 0),
              returnRate: retRate,
              returnCostPerUnit: retCost,
              returnLoss: rLoss,
              monthlyVolume: volume,
            };
          });
        });
      } else {
        rawList = defaultDemoProfiles.map((p) => {
          const comp = p.competitor || {};
          return {
            productId: `comp-${p.productId}`,
            title: comp.title || `${p.title} (Competitor)`,
            storeName: comp.storeName || "Market Competitor",
            sku: `COMP-${p.sku}`,
            imageUrl: p.imageUrl,
            collectionIds: [],
            salePrice: comp.salePrice || p.salePrice,
            cogs: comp.cogs || p.cogs,
            shippingCost: comp.shippingCost || p.shippingCost,
            gatewayFee: Number(((comp.salePrice || p.salePrice) * 0.029 + 0.3).toFixed(2)),
            adSpendPerUnit: comp.adSpendPerUnit || p.adSpendPerUnit,
            returnRate: comp.returnRate || p.returnRate,
            returnCostPerUnit: comp.returnCostPerUnit || p.returnCostPerUnit,
            returnLoss: comp.returnLoss || p.returnLoss,
            monthlyVolume: comp.monthlyVolume || p.monthlyVolume,
          };
        });
      }
    } else {
      // Merchant Store
      if (savedProfiles.length > 0) {
        rawList = savedProfiles.map((sp, idx) => {
          const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
          const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];

          const volume = Number(sp.monthlyVolume || Math.max(20, Math.round(150 - idx * 15)));

          const matchedVariant =
            matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
            matchedShopify?.variants?.nodes?.[0];
          const rawVariantTitle = matchedVariant?.title || "";
          const variantTitle =
            sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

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
            productId: sp.productId || `prod-${idx}`,
            variantId: sp.variantId || matchedVariant?.id || "",
            variantTitle,
            title: sp.title || matchedShopify?.title || "Untitled Product",
            sku: sp.sku || matchedVariant?.sku || "N/A",
            imageUrl: sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
            collectionIds,
            salePrice: eco.salePrice,
            cogs: eco.cogs,
            pkgLabor: eco.pkgLabor,
            shippingCost: eco.shippingCost,
            paymentGatewayRate: eco.gatewayRate,
            paymentGatewayFixed: eco.gatewayFixed,
            gatewayFee: eco.gatewayFee,
            adSpendPerUnit: eco.adSpendPerUnit,
            discountPerUnit: eco.discountPerUnit,
            returnRate: eco.returnRate,
            returnCostPerUnit: eco.returnCost,
            returnLoss: eco.returnLoss,
            totalCost: eco.totalCost,
            netProfit: eco.netProfit,
            netMarginPercent: eco.netMarginPercent,
            monthlyVolume: volume,
          };
        });
      } else if (shopifyProducts.length > 0) {
        rawList = shopifyProducts.flatMap((p, idx) => {
          const variants = p.variants?.nodes?.length > 0 ? p.variants.nodes : [null];
          const collectionIds = p.collections?.nodes?.map((c) => c.id) || [];
          return variants.map((variant) => {
            const rawVariantTitle = variant?.title || "";
            const variantTitle =
              rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
            const price = parseFloat(variant?.price || "50");
            const cogs = parseFloat(variant?.inventoryItem?.unitCost?.amount || "18");
            const gateway = Number((price * 0.029 + 0.3).toFixed(2));
            const rRate = idx === 1 ? 0.06 : 0.03;
            const rLoss = Number((rRate * 15.0).toFixed(2));
            const adSpend = Number((price * 0.20).toFixed(2));
            const volume = Math.max(30, 200 - idx * 25);

            const hcOverride = hiddenCostSummary?.settings?.skuOverrides?.find((o) => o.productId === p.id);
            const packagingCost = Number(hcOverride?.packagingCost ?? hiddenCostSummary?.settings?.defaultPackagingCost ?? 1.8);
            const handlingLabor = Number(hcOverride?.handlingLabor ?? hiddenCostSummary?.settings?.defaultHandlingLabor ?? 1.2);
            const carrierDeficit = Number(hcOverride?.carrierDeficit ?? 0);
            const pkgLabor = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));

            return {
              productId: p.id,
              variantId: variant?.id || "",
              variantTitle,
              title: p.title,
              sku: variant?.sku || "N/A",
              imageUrl: variant?.image?.url || p.featuredImage?.url || "",
              collectionIds,
              salePrice: price,
              cogs,
              pkgLabor,
              shippingCost: 6.5,
              gatewayFee: gateway,
              adSpendPerUnit: adSpend,
              returnRate: rRate,
              returnCostPerUnit: 15.0,
              returnLoss: rLoss,
              monthlyVolume: volume,
            };
          });
        });
      } else {
        rawList = defaultDemoProfiles.map((p) => ({
          ...p,
          collectionIds: [],
        }));
      }
    }

    // Process each product through discount math
    const processed = rawList.map((p) => {
      const regularPrice = Math.max(0.01, p.salePrice);
      const cogs = Number(p.cogs ?? 0);
      const pkgLabor = Number(p.pkgLabor ?? 0);
      const shippingCost = Number(p.shippingCost ?? 0);
      const gatewayRate = Number(p.paymentGatewayRate ?? 0.029);
      const gatewayFixed = Number(p.paymentGatewayFixed ?? 0.30);
      const regularGatewayFee = p.gatewayFee !== undefined ? Number(p.gatewayFee) : Number(((regularPrice * gatewayRate) + gatewayFixed).toFixed(2));
      const adSpendPerUnit = Number(p.adSpendPerUnit ?? 0);
      const existingDiscountPerUnit = Number(p.discountPerUnit ?? 0);
      const returnLoss = Number(p.returnLoss ?? 0);
      const monthlyVolume = Number.isFinite(p.monthlyVolume) ? p.monthlyVolume : 100;

      // Regular Baseline Loaded Cost & Net Profit
      const regularLoadedCost =
        p.totalCost !== undefined
          ? p.totalCost
          : Number((cogs + pkgLabor + shippingCost + regularGatewayFee + adSpendPerUnit + existingDiscountPerUnit + returnLoss).toFixed(2));
      const regularNetProfit =
        p.netProfit !== undefined
          ? p.netProfit
          : Number((regularPrice - regularLoadedCost).toFixed(2));
      const regularNetMargin =
        p.netMarginPercent !== undefined
          ? p.netMarginPercent
          : regularPrice > 0
            ? Number(((regularNetProfit / regularPrice) * 100).toFixed(1))
            : 0;

      // Discount Calculation (supports per-product override or store-wide)
      const itemKey = p.variantId || p.productId;
      const itemOverride = productDiscountOverrides[itemKey];
      const effType = itemOverride ? itemOverride.type : customDiscountType;
      const effCustom = itemOverride ? itemOverride.customValue : customValue;
      const effRate = itemOverride
        ? (effCustom.trim() && !isNaN(parseFloat(effCustom)) ? parseFloat(effCustom) : parseFloat(itemOverride.percent) || 0)
        : activeDiscountRate;

      let discPercent = effRate;
      let discAmount = 0;

      if (effType === "dollar" && effCustom.trim() && !isNaN(parseFloat(effCustom))) {
        discAmount = Math.min(regularPrice, Math.max(0, parseFloat(effCustom)));
        discPercent = regularPrice > 0 ? Number(((discAmount / regularPrice) * 100).toFixed(1)) : 0;
      } else {
        discAmount = Number(((regularPrice * discPercent) / 100).toFixed(2));
      }

      const discountedPrice = Math.max(0, Number((regularPrice - discAmount).toFixed(2)));
      const discountedGatewayFee = discountedPrice > 0 ? Number(((discountedPrice * gatewayRate) + gatewayFixed).toFixed(2)) : 0;
      const discountedLoadedCost = Number((cogs + pkgLabor + shippingCost + discountedGatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const discountedNetProfit = Number((discountedPrice - discountedLoadedCost).toFixed(2));
      const discountedNetMargin = discountedPrice > 0 ? Number(((discountedNetProfit / discountedPrice) * 100).toFixed(1)) : 0;

      // Erosion & Dollar Sacrifice
      const profitSacrificedPerUnit = Number((regularNetProfit - discountedNetProfit).toFixed(2));
      const profitErosionPercent = regularNetProfit > 0 ? Math.min(999, Number(((profitSacrificedPerUnit / regularNetProfit) * 100).toFixed(1))) : 100;
      const monthlyBaselineProfit = Number((regularNetProfit * monthlyVolume).toFixed(2));
      const monthlyDiscountedProfit = Number((discountedNetProfit * monthlyVolume).toFixed(2));
      const monthlyProfitLoss = Number((monthlyBaselineProfit - monthlyDiscountedProfit).toFixed(2));

      // Break-Even Volume Surge
      let breakEvenVolumeSurgePercent = null;
      let breakEvenUnitsNeeded = null;
      if (discountedNetProfit > 0) {
        breakEvenVolumeSurgePercent = Number((((regularNetProfit / discountedNetProfit) - 1) * 100).toFixed(1));
        breakEvenUnitsNeeded = Math.ceil(monthlyBaselineProfit / discountedNetProfit);
      } else {
        breakEvenVolumeSurgePercent = -1; // Negative / impossible
        breakEvenUnitsNeeded = null;
      }

      // Max Safe Discount Floor (where unit profit hits $0.00)
      const fixedOverheadWithoutRate = cogs + pkgLabor + shippingCost + gatewayFixed + adSpendPerUnit + returnLoss;
      const breakEvenPrice = Number((fixedOverheadWithoutRate / (1 - gatewayRate)).toFixed(2));
      const maxSafeDiscountAmount = Math.max(0, Number((regularPrice - breakEvenPrice).toFixed(2)));
      const maxSafeDiscountPercent = regularPrice > 0 ? Math.max(0, Number(((maxSafeDiscountAmount / regularPrice) * 100).toFixed(1))) : 0;

      // Tier Classification
      let safetyTier = "SAFE";
      let safetyLabel = "Profitable (>15%)";
      let safetyTone = "success";
      let recommendation = `Safe promotion. Preserves healthy ${discountedNetMargin}% net margin.`;

      if (discountedNetProfit <= 0 || discountedNetMargin < 5) {
        safetyTier = "DANGER_BLEED";
        safetyLabel = discountedNetProfit <= 0 ? "Outright Cash Loss" : "Critical (<5%)";
        safetyTone = "critical";
        recommendation = `Profit Killer! Erases ${profitErosionPercent}% of net profit. Cap discount to max ${maxSafeDiscountPercent}%.`;
      } else if (discountedNetMargin < 15) {
        safetyTier = "MARGIN_SQUEEZE";
        safetyLabel = "Margin Squeeze (5%-15%)";
        safetyTone = "warning";
        recommendation = `Tight squeeze. Requires +${breakEvenVolumeSurgePercent}% unit sales surge just to break even on profit dollars.`;
      }

      return {
        ...p,
        regularPrice,
        cogs,
        pkgLabor,
        shippingCost,
        gatewayFee: regularGatewayFee,
        discountedGatewayFee,
        adSpendPerUnit,
        returnLoss,
        monthlyVolume,
        regularLoadedCost,
        regularNetProfit,
        regularNetMargin,
        discPercent,
        discAmount,
        discountedPrice,
        discountedLoadedCost,
        discountedNetProfit,
        discountedNetMargin,
        profitSacrificedPerUnit,
        profitErosionPercent,
        monthlyBaselineProfit,
        monthlyDiscountedProfit,
        monthlyProfitLoss,
        breakEvenVolumeSurgePercent,
        breakEvenUnitsNeeded,
        maxSafeDiscountAmount,
        maxSafeDiscountPercent,
        safetyTier,
        safetyLabel,
        safetyTone,
        recommendation,
      };
    });

    // Search query filter
    let filtered = processed;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      );
    }

    // Collection filter
    if (selectedCollection !== "ALL") {
      filtered = filtered.filter((p) => p.collectionIds && p.collectionIds.includes(selectedCollection));
    }

    // Severity Tier filter
    if (selectedTier !== "ALL") {
      filtered = filtered.filter((p) => p.safetyTier === selectedTier);
    }

    // Sorting
    filtered.sort((a, b) => {
      if (sortBy === "loss_desc") return b.monthlyProfitLoss - a.monthlyProfitLoss;
      if (sortBy === "erosion_desc") return b.profitErosionPercent - a.profitErosionPercent;
      if (sortBy === "margin_asc") return a.discountedNetMargin - b.discountedNetMargin;
      if (sortBy === "surge_desc") return (b.breakEvenVolumeSurgePercent || 9999) - (a.breakEvenVolumeSurgePercent || 9999);
      if (sortBy === "safe_floor_asc") return a.maxSafeDiscountPercent - b.maxSafeDiscountPercent;
      return 0;
    });

    return filtered;
  }, [selectedTab, mongoProfiles, shopifyProducts, hiddenCostSummary, defaultDemoProfiles, activeDiscountRate, customDiscountType, customValue, productDiscountOverrides, searchValue, selectedCollection, selectedTier, sortBy]);

  const displayedCatalog = useMemo(() => {
    if (selectedDiscountKeys.length === 0) return analyzedCatalog;
    return analyzedCatalog.filter((item) =>
      selectedDiscountKeys.includes(item.variantId || item.productId)
    );
  }, [analyzedCatalog, selectedDiscountKeys]);

  const {
    page: analyzedPage,
    setPage: setAnalyzedPage,
    totalPages: analyzedTotalPages,
    paginatedItems: paginatedAnalyzedCatalog,
    totalItems: analyzedTotalItems,
  } = usePagination(displayedCatalog);

  // Overall catalog summary KPIs
  const stats = useMemo(() => {
    let totalBaselineMonthlyProfit = 0;
    let totalDiscountedMonthlyProfit = 0;
    let totalMonthlyLoss = 0;
    let dangerBleedCount = 0;
    let marginSqueezeCount = 0;
    let safeCount = 0;
    let sumMaxSafeDiscount = 0;

    analyzedCatalog.forEach((item) => {
      totalBaselineMonthlyProfit += item.monthlyBaselineProfit;
      totalDiscountedMonthlyProfit += item.monthlyDiscountedProfit;
      totalMonthlyLoss += item.monthlyProfitLoss;
      sumMaxSafeDiscount += item.maxSafeDiscountPercent;

      if (item.safetyTier === "DANGER_BLEED") dangerBleedCount++;
      else if (item.safetyTier === "MARGIN_SQUEEZE") marginSqueezeCount++;
      else safeCount++;
    });

    const count = analyzedCatalog.length || 1;
    const avgMaxSafeDiscount = Number((sumMaxSafeDiscount / count).toFixed(1));
    const overallProfitErosionPercent = totalBaselineMonthlyProfit > 0 ? Number(((totalMonthlyLoss / totalBaselineMonthlyProfit) * 100).toFixed(1)) : 0;
    const avgVolumeSurgeNeeded = totalDiscountedMonthlyProfit > 0 ? Number((((totalBaselineMonthlyProfit / totalDiscountedMonthlyProfit) - 1) * 100).toFixed(1)) : -1;

    return {
      totalProducts: analyzedCatalog.length,
      totalBaselineMonthlyProfit: Math.round(totalBaselineMonthlyProfit),
      totalDiscountedMonthlyProfit: Math.round(totalDiscountedMonthlyProfit),
      totalMonthlyLoss: Math.round(totalMonthlyLoss),
      overallProfitErosionPercent,
      avgMaxSafeDiscount,
      avgVolumeSurgeNeeded,
      dangerBleedCount,
      marginSqueezeCount,
      safeCount,
    };
  }, [analyzedCatalog]);

  // Open drilldown modal
  const handleOpenModal = (product) => {
    setActiveModalProduct(product);
    setModalCustomDiscount(String(product.discPercent || activeDiscountRate));
  };

  const handleCloseModal = () => {
    setActiveModalProduct(null);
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
    { label: "All Safety Tiers", value: "ALL" },
    { label: "Cash Bleed / Critical (< 5%)", value: "DANGER_BLEED" },
    { label: "Margin Squeeze (5% - 15%)", value: "MARGIN_SQUEEZE" },
    { label: "Profitable & Safe (> 15%)", value: "SAFE" },
  ];

  // Sorting options
  const sortOptions = [
    { label: "Biggest Monthly Dollar Loss ($)", value: "loss_desc" },
    { label: "Highest Profit Erosion (%)", value: "erosion_desc" },
    { label: "Lowest Post-Discount Margin (%)", value: "margin_asc" },
    { label: "Highest Volume Surge Needed", value: "surge_desc" },
    { label: "Lowest Max Safe Discount Ceiling", value: "safe_floor_asc" },
  ];

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      "Product Title",
      "SKU",
      "Regular Price ($)",
      "Loaded Cost ($)",
      "Regular Profit ($)",
      "Regular Margin (%)",
      `Simulated Discount (${activeDiscountRate}%)`,
      "Discounted Price ($)",
      "Post-Discount Profit ($)",
      "Post-Discount Margin (%)",
      "Profit Sacrificed ($)",
      "Profit Erosion (%)",
      "Max Safe Discount (%)",
      "Volume Surge Needed (%)",
      "Safety Status",
    ];

    const rows = analyzedCatalog.map((p) => [
      `"${p.title.replace(/"/g, '""')}"`,
      `"${p.sku}"`,
      p.regularPrice.toFixed(2),
      p.regularLoadedCost.toFixed(2),
      p.regularNetProfit.toFixed(2),
      `${p.regularNetMargin}%`,
      `${p.discPercent}% (-$${p.discAmount.toFixed(2)})`,
      p.discountedPrice.toFixed(2),
      p.discountedNetProfit.toFixed(2),
      `${p.discountedNetMargin}%`,
      `-$${p.profitSacrificedPerUnit.toFixed(2)}`,
      `${p.profitErosionPercent}%`,
      `${p.maxSafeDiscountPercent}%`,
      p.breakEvenVolumeSurgePercent > 0 ? `+${p.breakEvenVolumeSurgePercent}%` : "Impossible (Negative Margin)",
      p.safetyLabel,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Discount_Impact_Analysis_${selectedTab === 0 ? "Merchant" : "Competitor"}_${activeDiscountRate}pct.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Build row markup for Polaris IndexTable
  const rowMarkup = paginatedAnalyzedCatalog.map((p, index) => {
    const rowKey = p.variantId || p.productId;
    return (
      <IndexTable.Row
        id={rowKey}
        key={rowKey}
        position={index}
        selected={tableCheckedKeys.includes(rowKey)}
      >
        {/* 1. Product Info */}
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center" wrap={false}>
            {p.imageUrl ? (
              <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
            ) : (
              <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                <Icon source={selectedTab === 1 ? StoreIcon : ProductIcon} tone="subdued" />
              </Box>
            )}
            <BlockStack gap="050">
              <InlineStack gap="150" blockAlign="center" wrap>
                <Text variant="bodyMd" fontWeight="semibold" as="span" truncate>
                  {p.title}
                </Text>
                {p.variantTitle && (
                  <Badge tone="attention" size="small">
                    {p.variantTitle}
                  </Badge>
                )}
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  &bull; Regular: ${p.regularPrice.toFixed(2)}
                </Text>
              </InlineStack>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>

        {/* 2. Loaded Unit Cost */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" as="span">
              ${p.regularLoadedCost.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              COGS + ship + fee + ad
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 3. Regular Margin */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Badge tone={p.regularNetMargin >= 20 ? "success" : "warning"}>
              {`${p.regularNetMargin}%`}
            </Badge>
            <Text variant="bodyXs" tone="subdued" as="span">
              ${p.regularNetProfit.toFixed(2)} / unit
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 4. Simulated Price */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="bold" as="span">
              ${p.discountedPrice.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="critical" as="span">
              -${p.discAmount.toFixed(2)} ({p.discPercent}%)
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 5. Post-Discount Profit & Margin */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Badge tone={p.safetyTone}>
              {`${p.discountedNetMargin}%`}
            </Badge>
            <Text
              variant="bodyXs"
              fontWeight="semibold"
              tone={p.discountedNetProfit > 0 ? "success" : "critical"}
              as="span"
            >
              ${p.discountedNetProfit.toFixed(2)} / unit
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 6. Profit Erosion Sacrificed */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" tone="critical" as="span">
              -{p.profitErosionPercent}% profit
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              -${p.profitSacrificedPerUnit.toFixed(2)}/unit (-${Math.round(p.monthlyProfitLoss).toLocaleString()}/mo)
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 7. Max Safe Discount Floor */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="bold" tone={p.maxSafeDiscountPercent < 15 ? "critical" : "base"} as="span">
              Max {p.maxSafeDiscountPercent}%
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              Floor: ${(p.regularPrice - p.maxSafeDiscountAmount).toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 8. Required Volume Surge */}
        <IndexTable.Cell>
          {p.breakEvenVolumeSurgePercent > 0 ? (
            <BlockStack gap="050">
              <Text variant="bodySm" fontWeight="semibold" tone={p.breakEvenVolumeSurgePercent > 100 ? "critical" : "caution"} as="span">
                +{p.breakEvenVolumeSurgePercent}% sales
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Need {p.breakEvenUnitsNeeded} units/mo
              </Text>
            </BlockStack>
          ) : (
            <Badge tone="critical">Impossible Surge</Badge>
          )}
        </IndexTable.Cell>

        {/* 9. Action */}
        <IndexTable.Cell>
          <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
            Inspect &amp; Simulate
          </Button>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Discount Impact Analyzer (both tabs)
  const mobileCardMarkup = paginatedAnalyzedCatalog.map((p) => {
    const rowKey = p.variantId || p.productId;
    const isChecked = tableCheckedKeys.includes(rowKey);
    return (
      <Box
        key={`dia-mobile-${rowKey}`}
        borderWidth="025"
        borderColor={isChecked ? "border-emphasis" : "border"}
        borderRadius="300"
        padding="300"
        background={isChecked ? "bg-surface-selected" : "bg-surface"}
      >
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              <Checkbox
                label={`Select ${p.title}`}
                labelHidden
                checked={isChecked}
                onChange={(checked) => {
                  setTableCheckedKeys((prev) =>
                    checked
                      ? (prev.includes(rowKey) ? prev : [...prev, rowKey])
                      : prev.filter((k) => k !== rowKey)
                  );
                }}
              />
              {p.imageUrl ? (
                <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
              ) : (
                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                  <Icon source={selectedTab === 1 ? StoreIcon : ProductIcon} tone="subdued" />
                </Box>
              )}
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku} &bull; Regular: ${p.regularPrice.toFixed(2)}
                </Text>
              </BlockStack>
            </InlineStack>
            <Badge tone={p.safetyTone}>
              {`${p.discountedNetMargin}%`}
            </Badge>
          </InlineStack>

          {p.variantTitle && (
            <InlineStack gap="100" wrap>
              <Badge tone="attention" size="small">
                {p.variantTitle}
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
                  Simulated Price ({activeDiscountRate}%)
                </Text>
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  ${p.discountedPrice.toFixed(2)}
                </Text>
                <Text variant="bodyXs" tone="critical" as="span">
                  -${p.discAmount.toFixed(2)} ({p.discPercent}%)
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Post-Discount Profit
                </Text>
                <Text
                  variant="bodyMd"
                  fontWeight="bold"
                  tone={p.discountedNetProfit > 0 ? "success" : "critical"}
                  as="span"
                >
                  ${p.discountedNetProfit.toFixed(2)} / unit
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  Regular: {p.regularNetMargin}% (${p.regularNetProfit.toFixed(2)}/u)
                </Text>
              </BlockStack>
            </InlineGrid>
          </Box>

          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Loaded Cost
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                ${p.regularLoadedCost.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                COGS + ship + fee + ad
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Profit Sacrificed
              </Text>
              <Text variant="bodySm" fontWeight="semibold" tone="critical" as="span">
                -{p.profitErosionPercent}% profit
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                -${p.profitSacrificedPerUnit.toFixed(2)}/u (-${Math.round(p.monthlyProfitLoss).toLocaleString()}/mo)
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Max Safe Discount
              </Text>
              <Text
                variant="bodySm"
                fontWeight="bold"
                tone={p.maxSafeDiscountPercent < 15 ? "critical" : "base"}
                as="span"
              >
                Max {p.maxSafeDiscountPercent}%
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Floor: ${(p.regularPrice - p.maxSafeDiscountAmount).toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Volume Surge Needed
              </Text>
              {p.breakEvenVolumeSurgePercent > 0 ? (
                <>
                  <Text
                    variant="bodySm"
                    fontWeight="semibold"
                    tone={p.breakEvenVolumeSurgePercent > 100 ? "critical" : "caution"}
                    as="span"
                  >
                    +{p.breakEvenVolumeSurgePercent}% sales
                  </Text>
                  <Text variant="bodyXs" tone="subdued" as="span">
                    Need {p.breakEvenUnitsNeeded} units/mo
                  </Text>
                </>
              ) : (
                <div>
                  <Badge tone="critical" size="small">Impossible Surge</Badge>
                </div>
              )}
            </BlockStack>
          </InlineGrid>

          <Divider />

          <InlineStack align="end">
            <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
              Inspect &amp; Simulate
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  return (
    <Page
      title="Discount Impact Analyzer"
      subtitle="Calculates how discounts affect actual profit margins before campaigns run, preventing profit erosion (Doc Group B #8)."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Discount Impact CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Profit Leakage Detector",
          icon: CashDollarIcon,
          onAction: () => navigate("/app/profit-leakage-detector"),
        },
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Discount Impact Analyzer..."
          description="Calculating discount safety floors, margin erosion, and break-even volume surges."
        />
      ) : (
        <>
          <BlockStack gap="500">
            {/* Specification Banner above the four boxes */}
            <Banner tone="info">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="100">
                  <Text variant="headingSm" as="h4">
                    What Discount Impact Analyzer Does (Pre-Campaign Profit Protection)
                  </Text>
                  <Text variant="bodySm" as="p">
                    Calculates how discounts affect actual profit margins before promotional campaigns run, preventing profit erosion. Fixed overhead (COGS, freight, packaging, payment processor fees, marketing CAC, and returns) stays 100% fixed, so every dollar of markdown comes directly out of bottom-line profit. Evaluates both your stores catalog and competitor benchmarks to establish safe discount ceilings, identify cash-bleeding SKUs, and model break-even volume surges.
                  </Text>
                </BlockStack>
              </InlineStack>
            </Banner>

            {/* Top 4 Summary KPI Cards */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    SAFE DISCOUNT CEILING
                  </Text>
                  <Text variant="heading2xl" as="p" tone="success">
                    {stats.avgMaxSafeDiscount}%
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    Average max discount before $0 net profit
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    HIGH-SENSITIVITY SKUS
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    {stats.dangerBleedCount}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="critical">
                    Products bleeding cash at {activeDiscountRate}% off
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    MONTHLY PROFIT SACRIFICED
                  </Text>
                  <Text variant="heading2xl" as="p" tone="caution">
                    ${stats.totalMonthlyLoss.toLocaleString()}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    {stats.overallProfitErosionPercent}% of total store profit erased
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    VOLUME SURGE REQUIRED
                  </Text>
                  <Text variant="heading2xl" as="p">
                    {stats.avgVolumeSurgeNeeded > 0 ? `+${stats.avgVolumeSurgeNeeded}%` : "N/A"}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    Sales uplift needed to stay profit-neutral
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Pre-Campaign Discount Simulation Toolbar Card */}
            <Card>
              {(() => {
                const targetKeys = selectedDiscountKeys.length > 0 ? selectedDiscountKeys : tableCheckedKeys;
                const isAllSelected = targetKeys.length === 0;
                const firstSelectedOverride = !isAllSelected ? productDiscountOverrides[targetKeys[0]] : null;
                const currentPct = isAllSelected ? discountPercent : (firstSelectedOverride?.percent ?? discountPercent);
                const currentType = isAllSelected ? customDiscountType : (firstSelectedOverride?.type ?? "percent");
                const currentCustom = isAllSelected ? customValue : (firstSelectedOverride?.customValue ?? "");
                const hasAnyProductOverride = Object.keys(productDiscountOverrides).length > 0;

                const handleSelectPreset = (rate) => {
                  if (isAllSelected) {
                    setDiscountPercent(rate);
                    setCustomValue("");
                    setProductDiscountOverrides({});
                  } else {
                    setProductDiscountOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          percent: rate,
                          type: currentType,
                          customValue: "",
                        };
                      });
                      return next;
                    });
                  }
                };

                const handleCustomValueChange = (val) => {
                  if (val !== "") {
                    const num = Number(val);
                    if (Number.isNaN(num) || num < 0) return;
                    if (currentType === "percent" && num > 100) return;
                  }
                  if (isAllSelected) {
                    setCustomValue(val);
                    setProductDiscountOverrides({});
                  } else {
                    setProductDiscountOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          percent: currentPct,
                          type: currentType,
                          customValue: val,
                        };
                      });
                      return next;
                    });
                  }
                };

                const handleCustomTypeChange = (typeVal) => {
                  let clampedCustom = currentCustom;
                  if (typeVal === "percent" && currentCustom !== "") {
                    const num = Number(currentCustom);
                    if (!Number.isNaN(num) && num > 100) {
                      clampedCustom = "100";
                    }
                  }
                  if (isAllSelected) {
                    setCustomDiscountType(typeVal);
                    if (clampedCustom !== currentCustom) {
                      setCustomValue(clampedCustom);
                    }
                  } else {
                    setProductDiscountOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          percent: currentPct,
                          type: typeVal,
                          customValue: clampedCustom,
                        };
                      });
                      return next;
                    });
                  }
                };

                const uniqueProductButtons = [];
                const productButtonMap = new Map();
                analyzedCatalog.forEach((item) => {
                  const itemKey = item.variantId || item.productId;
                  const groupKey = item.baseProductId || itemKey;
                  if (!productButtonMap.has(groupKey)) {
                    const entry = {
                      groupKey,
                      title: item.title,
                      variantTitle: item.variantTitle,
                      memberKeys: [itemKey],
                    };
                    productButtonMap.set(groupKey, entry);
                    uniqueProductButtons.push(entry);
                  } else {
                    productButtonMap.get(groupKey).memberKeys.push(itemKey);
                  }
                });

                const toggleProductGroup = (memberKeys) => {
                  setTableCheckedKeys([]);
                  setAnalyzedPage(1);
                  setSelectedDiscountKeys((prev) => {
                    const allIn = memberKeys.every((k) => prev.includes(k));
                    if (allIn) {
                      return prev.filter((k) => !memberKeys.includes(k));
                    }
                    const next = new Set(prev);
                    memberKeys.forEach((k) => next.add(k));
                    return Array.from(next);
                  });
                };

                return (
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                      <InlineStack gap="200" blockAlign="center" wrap>
                        <Text variant="bodyMd" fontWeight="bold">
                          Apply Discount To:
                        </Text>
                        <InlineStack gap="200" blockAlign="center" wrap>
                          <Button
                            size="slim"
                            variant={isAllSelected ? "primary" : "secondary"}
                            onClick={() => {
                              setSelectedDiscountKeys([]);
                              setTableCheckedKeys([]);
                              setAnalyzedPage(1);
                            }}
                          >
                            All Products ({uniqueProductButtons.length})
                          </Button>
                          {uniqueProductButtons.map((group) => {
                            const isPicked = group.memberKeys.some((k) => selectedDiscountKeys.includes(k));
                            return (
                              <Button
                                key={group.groupKey}
                                size="slim"
                                variant={isPicked ? "primary" : "secondary"}
                                pressed={isPicked}
                                onClick={() => toggleProductGroup(group.memberKeys)}
                              >
                                {group.title}
                                {group.variantTitle ? ` (${group.variantTitle})` : ""}
                              </Button>
                            );
                          })}
                        </InlineStack>
                      </InlineStack>
                      {hasAnyProductOverride && (
                        <Button
                          size="slim"
                          onClick={() => {
                            setProductDiscountOverrides({});
                            setSelectedDiscountKeys([]);
                            setTableCheckedKeys([]);
                          }}
                        >
                          Reset Product Overrides
                        </Button>
                      )}
                    </InlineStack>

                    <Text variant="bodyXs" tone="subdued">
                      {isAllSelected
                        ? "All Products active: discount applies to every product in the list. Click any product button above (or check rows below) to target 1 or multiple products."
                        : `Targeting ${targetKeys.length} selected product(s): discount changes apply only to your selected product(s).`}
                    </Text>

                    <InlineStack gap="300" blockAlign="center" wrap>
                      <Box width={mdUp ? "auto" : "100%"}>
                        <Text variant="bodyMd" fontWeight="bold">
                          Proposed Discount Depth:
                        </Text>
                      </Box>
                      {["0", "5", "10", "15", "20", "25", "30"].map((rate) => {
                        const active = currentPct === rate && !currentCustom.trim();
                        return (
                          <Button
                            key={rate}
                            pressed={active}
                            variant={active ? "primary" : "secondary"}
                            size="slim"
                            onClick={() => handleSelectPreset(rate)}
                          >
                            {rate === "0" ? "0% (No Promo)" : `${rate}% Off`}
                          </Button>
                        );
                      })}

                      <Box width={mdUp ? "auto" : "100%"}>
                        <InlineStack gap="300" blockAlign="center" wrap>
                          <Box minWidth={mdUp ? "150px" : "100%"} maxWidth={mdUp ? "150px" : "100%"}>
                            <DollarField
                              label="Custom Value"
                              labelHidden
                              min={0}
                              max={currentType === "percent" ? 100 : 100000}
                              value={currentCustom}
                              onChange={handleCustomValueChange}
                              placeholder="Custom % or $"
                              autoComplete="off"
                              clearButton
                              onClearButtonClick={() => handleCustomValueChange("")}
                            />
                          </Box>
                          <Box minWidth={mdUp ? "140px" : "100%"}>
                            <Select
                              label="Type"
                              labelHidden
                              options={[
                                { label: "% Percent Off", value: "percent" },
                                { label: "$ Dollar Off", value: "dollar" },
                              ]}
                              value={currentType}
                              onChange={handleCustomTypeChange}
                            />
                          </Box>
                        </InlineStack>
                      </Box>
                    </InlineStack>

                    <Divider />

                    {/* Visual Margin Sensitivity Bar */}
                    <BlockStack gap="150">
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="semibold">
                          Catalog Margin Health Under {activeDiscountRate}% Discount Simulation
                        </Text>
                        <Text variant="bodyXs" tone="subdued">
                          {stats.safeCount} Safe &bull; {stats.marginSqueezeCount} Squeeze &bull; {stats.dangerBleedCount} Bleeding
                        </Text>
                      </InlineStack>
                      <ProgressBar
                        progress={Math.round((stats.safeCount / (stats.totalProducts || 1)) * 100)}
                        tone={stats.dangerBleedCount > 0 ? "critical" : stats.marginSqueezeCount > 0 ? "highlight" : "success"}
                        size="small"
                      />
                    </BlockStack>
                  </BlockStack>
                );
              })()}
            </Card>

            {/* Navigation Tabs between Merchant Store & Competitor Benchmark (Set below Proposed Discount Depth section) */}
            <Card padding="0">
              <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab} fitted />
            </Card>

            {/* Warning Banner if bleeding SKUs detected */}
            {stats.dangerBleedCount > 0 && (
              <Banner
                title={`Discount Warning: ${stats.dangerBleedCount} Product${stats.dangerBleedCount > 1 ? "s" : ""} will Suffer Outright Cash Loss or <5% Margin`}
                tone="critical"
              >
                <p>
                  Running a <strong>{activeDiscountRate}% discount</strong> erodes loaded profit down to negative
                  territory on these items. Because fixed costs (freight, payment fees, packaging, and ad CAC) remain unchanged,
                  we strongly recommend excluding them from the campaign or capping their discount.
                </p>
              </Banner>
            )}

            {/* Search & Filter Toolbar */}
            <Card>
              <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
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
                  label="Collection"
                  options={collectionOptions}
                  value={selectedCollection}
                  onChange={setSelectedCollection}
                />

                <Select
                  label="Safety Tier"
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
            </Card>

            {/* Polaris IndexTable for Discount Impact */}
            <Card padding="0">
              {mdUp ? (
                <IndexTable
                  resourceName={{ singular: "discount evaluation", plural: "discount evaluations" }}
                  itemCount={displayedCatalog.length}
                  selectedItemsCount={
                    tableCheckedKeys.length === displayedCatalog.length && displayedCatalog.length > 0
                      ? "All"
                      : tableCheckedKeys.length
                  }
                  onSelectionChange={(selectionType, toggleType, selection) => {
                    const allKeys = displayedCatalog.map((item) => item.variantId || item.productId);
                    if (selectionType === "all") {
                      setTableCheckedKeys(toggleType ? allKeys : []);
                    } else if (selectionType === "single") {
                      setTableCheckedKeys((prev) =>
                        prev.includes(selection) ? prev.filter((k) => k !== selection) : [...prev, selection]
                      );
                    } else if (selectionType === "multi") {
                      setTableCheckedKeys(Array.isArray(selection) ? selection : []);
                    } else if (selectionType === "page") {
                      setTableCheckedKeys(toggleType ? allKeys : []);
                    }
                  }}
                  headings={[
                    { title: "Product" },
                    { title: "Loaded Cost" },
                    { title: "Regular Margin" },
                    { title: `Simulated Price (${activeDiscountRate}%)` },
                    { title: "Post-Discount Margin" },
                    { title: "Profit Sacrificed" },
                    { title: "Max Safe Discount" },
                    { title: "Volume Surge Needed" },
                    { title: "Actions" },
                  ]}
                  selectable={true}
                >
                  {rowMarkup}
                </IndexTable>
              ) : analyzedCatalog.length > 0 ? (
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
                page={analyzedPage}
                totalPages={analyzedTotalPages}
                totalItems={analyzedTotalItems}
                onPageChange={setAnalyzedPage}
              />
            </Card>

          </BlockStack>

          {/* Drilldown "Inspect & Simulate Discount" Modal */}
          {activeModalProduct && (
            <Modal
              open={Boolean(activeModalProduct)}
              onClose={handleCloseModal}
              title={`Discount Impact Simulation: ${activeModalProduct.title}`}
              primaryAction={{
                content: "Optimize Price in Smart Pricing Advisor",
                icon: LightbulbIcon,
                onAction: () => {
                  handleCloseModal();
                  navigate("/app/smart-pricing-advisor");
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
                    title={`Discount Safety Status: ${activeModalProduct.safetyLabel}`}
                    tone={activeModalProduct.safetyTone}
                  >
                    <p>{activeModalProduct.recommendation}</p>
                  </Banner>

                  <InlineGrid columns={2} gap="300">
                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued">Regular Retail Price</Text>
                      <Text variant="headingMd">${activeModalProduct.regularPrice.toFixed(2)}</Text>
                    </Box>
                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued">Loaded Cost / Unit</Text>
                      <Text variant="headingMd">${activeModalProduct.regularLoadedCost.toFixed(2)}</Text>
                    </Box>
                    <Box background="bg-surface-success-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="success">Regular Net Profit</Text>
                      <Text variant="headingMd" tone="success">
                        ${activeModalProduct.regularNetProfit.toFixed(2)} ({activeModalProduct.regularNetMargin}%)
                      </Text>
                    </Box>
                    <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="caution">Max Safe Discount Floor</Text>
                      <Text variant="headingMd" tone="caution">
                        Max {activeModalProduct.maxSafeDiscountPercent}% (-${activeModalProduct.maxSafeDiscountAmount.toFixed(2)})
                      </Text>
                    </Box>
                  </InlineGrid>

                  {/* Doc Section 3: Where the Profit Actually Goes Breakdown */}
                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold">Where the Profit Actually Goes (Doc Section 3):</Text>
                        <Badge tone="info">Per Unit Breakdown</Badge>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">Regular Sale Price</Text>
                        <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.regularPrice.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: product cost (COGS)</Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.cogs.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: shipping</Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.shippingCost.toFixed(2)}</Text>
                      </InlineStack>
                      {(activeModalProduct.pkgLabor || 0) > 0 && (
                        <InlineStack align="space-between">
                          <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: packaging &amp; fulfillment labor</Text>
                          <Text variant="bodyXs" tone="critical">-${Number(activeModalProduct.pkgLabor).toFixed(2)}</Text>
                        </InlineStack>
                      )}
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: payment / transaction fees</Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: advertising expense (CAC)</Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: returns (amortized)</Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold" tone="success">Baseline Unit Profit</Text>
                        <Text variant="bodySm" fontWeight="bold" tone="success">
                          ${activeModalProduct.regularNetProfit.toFixed(2)} ({activeModalProduct.regularNetMargin}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  <Divider />

                  {/* Interactive Modal Slider / Simulation */}
                  <BlockStack gap="200">
                    <Text variant="headingSm" as="h4">
                      Test Custom Discount On This Product
                    </Text>
                    <PercentageField
                      label="Simulated Discount Percentage (%)"
                      min={0}
                      max={100}
                      value={modalCustomDiscount}
                      onChange={setModalCustomDiscount}
                      helpText="See immediate impact on post-discount cash margin and required volume surge."
                    />

                    {(() => {
                      const simPct = parseFloat(modalCustomDiscount) || 0;
                      const simDiscountAmount = (activeModalProduct.regularPrice * simPct) / 100;
                      const simPrice = Math.max(0, activeModalProduct.regularPrice - simDiscountAmount);
                      const simGateway = simPrice > 0 ? (simPrice * 0.029 + 0.3) : 0;
                      const simLoadedCost = activeModalProduct.cogs + (activeModalProduct.pkgLabor || 0) + activeModalProduct.shippingCost + simGateway + activeModalProduct.adSpendPerUnit + activeModalProduct.returnLoss;
                      const simProfit = simPrice - simLoadedCost;
                      const simMargin = simPrice > 0 ? (simProfit / simPrice) * 100 : 0;
                      const simSurge = simProfit > 0 ? Math.round(((activeModalProduct.regularNetProfit / simProfit) - 1) * 100) : -1;

                      return (
                        <Box
                          background={simProfit > 0 && simMargin >= 15 ? "bg-surface-success-subdued" : simProfit > 0 ? "bg-surface-warning-subdued" : "bg-surface-critical-subdued"}
                          padding="400"
                          borderRadius="200"
                        >
                          <InlineStack align="space-between" blockAlign="center">
                            <BlockStack gap="050">
                              <Text variant="bodyMd" fontWeight="semibold" tone={simProfit > 0 ? "success" : "critical"}>
                                Discounted Price: ${simPrice.toFixed(2)} (-${simDiscountAmount.toFixed(2)})
                              </Text>
                              <Text variant="bodyXs" tone="subdued">
                                Post-Discount Margin: {simMargin.toFixed(1)}% (${simProfit.toFixed(2)} / unit)
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050" align="end">
                              <Text variant="headingSm" tone={simProfit > 0 ? "success" : "critical"}>
                                {simSurge > 0 ? `+${simSurge}% Sales Needed` : "Negative Profit"}
                              </Text>
                              <Text variant="bodyXs" tone="subdued">
                                Volume Break-Even Uplift
                              </Text>
                            </BlockStack>
                          </InlineStack>
                        </Box>
                      );
                    })()}
                  </BlockStack>
                </BlockStack>
              </Modal.Section>
            </Modal>
          )}
        </>
      )}
    </Page>
  );
}
