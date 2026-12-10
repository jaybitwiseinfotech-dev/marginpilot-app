import { useState, useMemo, useEffect } from "react";
import { useLoaderData, useNavigate, useFetcher } from "react-router";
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
  TextField,
  Select,
  IndexTable,
  Thumbnail,
  Icon,
  Modal,
  Tabs,
  ProgressBar,
  Popover,
  Scrollable,
  useBreakpoints,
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
  CheckIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import ListPagination, { usePagination } from "../components/ListPagination";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";
import { calculateMerchantEconomics } from "../utils/merchantEconomics";

const LEAKAGE_STORAGE_PREFIX = "mp_profit_leakage_overrides_v1_";

function readLocalLeakageOverrides(shop) {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(`${LEAKAGE_STORAGE_PREFIX}${shop || "default"}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalLeakageOverrides(shop, map) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${LEAKAGE_STORAGE_PREFIX}${shop || "default"}`, JSON.stringify(map || {}));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Sequential Profit Leakage Waterfall:
 * 1. Base & Hidden Costs (AI Profit Calculator + Hidden Cost Detector) are deducted from Sale Price -> Profit After Base Costs
 * 2. Discounting (% of Selling Price) is deducted -> After Discount
 * 3. Transaction Fee ($) is deducted -> After Transaction Fee
 * 4. Customer Return Cost ($) is deducted -> Final Net Profit & Margin
 */
function computeLeakageWaterfall({
  salePrice,
  baseCosts,
  discountPercent,
  transactionFee,
  customerReturnCost,
}) {
  const safePrice = Math.max(0, Number(salePrice || 0));
  const safeBaseCosts = Math.max(0, Number(baseCosts || 0));
  const profitAfterBaseCosts = Number((safePrice - safeBaseCosts).toFixed(2));

  const safeDiscountPct = Math.max(0, Math.min(100, Number(discountPercent || 0)));
  const discountAmount = Number(((safePrice * safeDiscountPct) / 100).toFixed(2));
  const profitAfterDiscount = Number((profitAfterBaseCosts - discountAmount).toFixed(2));

  const safeTransactionFee = Math.max(0, Number(transactionFee || 0));
  const profitAfterTransactionFee = Number((profitAfterDiscount - safeTransactionFee).toFixed(2));

  const safeReturnCost = Math.max(0, Number(customerReturnCost || 0));
  const finalNetProfit = Number((profitAfterTransactionFee - safeReturnCost).toFixed(2));

  const totalLeakageDeductions = Number(
    (discountAmount + safeTransactionFee + safeReturnCost).toFixed(2)
  );
  const totalAllCosts = Number((safeBaseCosts + totalLeakageDeductions).toFixed(2));
  const netMarginPercent =
    safePrice > 0 ? Number(((finalNetProfit / safePrice) * 100).toFixed(1)) : 0;

  return {
    salePrice: Number(safePrice.toFixed(2)),
    baseCosts: Number(safeBaseCosts.toFixed(2)),
    profitAfterBaseCosts,
    discountPercent: Number(safeDiscountPct.toFixed(1)),
    discountAmount,
    profitAfterDiscount,
    transactionFee: Number(safeTransactionFee.toFixed(2)),
    profitAfterTransactionFee,
    customerReturnCost: Number(safeReturnCost.toFixed(2)),
    finalNetProfit,
    totalLeakageDeductions,
    totalAllCosts,
    netMarginPercent,
  };
}

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog via Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getCatalogForProfitLeakage {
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
    console.warn("[GraphQL] Could not query Shopify catalog:", err.message);
  }

  // 2. Fetch stored product cost profiles from backend MongoDB
  let mongoProfiles = [];
  try {
    let res = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (!res.ok) {
      res = await fetch(`${BACKEND_URL}/api/profit-leakage/products?shop=${encodeURIComponent(shop)}`);
    }
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Backend] Could not query MongoDB profiles:", err.message);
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
  const shop = session.shop || "demo.myshopify.com";
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "apply-leakage-updates") {
    try {
      const updatesRaw = formData.get("updates");
      const updates = updatesRaw ? JSON.parse(String(updatesRaw)) : [];
      if (!Array.isArray(updates) || updates.length === 0) {
        return { success: false, error: "No products selected to update." };
      }

      let existingProfiles = [];
      try {
        const listRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
        if (listRes.ok) {
          const listData = await listRes.json();
          if (listData?.success && Array.isArray(listData.data)) {
            existingProfiles = listData.data;
          }
        }
      } catch (err) {
        console.warn("[ProfitLeakage] Could not fetch existing profiles:", err.message);
      }

      let updatedCount = 0;
      for (const item of updates) {
        const existing =
          existingProfiles.find(
            (p) => p.productId === item.productId && (p.variantId || "") === (item.variantId || "")
          ) || existingProfiles.find((p) => p.productId === item.productId);

        const effectiveReturnRate =
          existing?.returnRate !== undefined && Number(existing.returnRate) > 0
            ? Number(existing.returnRate)
            : Number(item.returnRate) > 0
              ? Number(item.returnRate)
              : 0.05;

        const payload = {
          shop,
          productId: item.productId,
          variantId: item.variantId || existing?.variantId || "",
          variantTitle: item.variantTitle || existing?.variantTitle || "",
          title: existing?.title || item.title || "Product",
          sku: existing?.sku || item.sku || "",
          imageUrl: existing?.imageUrl || item.imageUrl || "",
          salePrice: existing?.salePrice ?? item.salePrice ?? 50,
          cogs: existing?.cogs ?? item.cogs ?? 15,
          shippingCost: existing?.shippingCost ?? item.shippingCost ?? 0,
          adSpendPerUnit: existing?.adSpendPerUnit ?? item.adSpendPerUnit ?? 0,
          discountPerUnit: Number(parseFloat(item.discountPerUnit ?? existing?.discountPerUnit ?? 0).toFixed(2)),
          paymentGatewayRate: item.hasGatewayOverride
            ? 0
            : (existing?.paymentGatewayRate ?? 0.029),
          paymentGatewayFixed: item.hasGatewayOverride
            ? Number(parseFloat(item.gatewayFee ?? 0).toFixed(2))
            : (existing?.paymentGatewayFixed ?? 0.30),
          returnRate: effectiveReturnRate,
          returnCostPerUnit: item.hasReturnOverride
            ? Number((Number(parseFloat(item.returnLoss ?? 0)) / effectiveReturnRate).toFixed(4))
            : (existing?.returnCostPerUnit ?? 15),
          notes: existing?.notes || "",
        };

        const saveRes = await fetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (saveRes.ok) {
          updatedCount += 1;
        }
      }

      if (updatedCount === 0) {
        return {
          success: false,
          error: "Failed to save profit leakage updates to backend.",
        };
      }

      return {
        success: true,
        updatedCount,
        message: `Updated discount, gateway fee, and return loss for ${updatedCount} product(s) across the entire app.`,
      };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Error saving profit leakage updates.",
      };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "profit-leakage",
      moduleLabel: "Profit Leakage Detector",
      title: "Synced catalog & profit leakage audit",
      description: "Refreshed compounding discounts, carrier deficits, and fee leakage.",
      route: "/app/profit-leakage-detector",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function ProfitLeakageDetectorPage() {
  const { shop, shopifyProducts = [], mongoProfiles = [], hiddenCostSummary = null } = useLoaderData();
  const navigate = useNavigate();
  const applyFetcher = useFetcher();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Profit leakage audit synced & refreshed",
    refreshToast: "Profit Leakage Detector refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [applyBanner, setApplyBanner] = useState(null);

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (applyFetcher.state === "idle" && applyFetcher.data) {
      if (applyFetcher.data.success) {
        setApplyBanner({
          tone: "success",
          title: applyFetcher.data.message || "Leakage values updated across all pages.",
        });
        setManualOverridesByKey({});
      } else if (applyFetcher.data.error) {
        setApplyBanner({
          tone: "critical",
          title: applyFetcher.data.error,
        });
      }
    }
  }, [applyFetcher.state, applyFetcher.data]);

  // Tab State: 0 = Merchant Store
  const [selectedTab, setSelectedTab] = useState(0);
  const tabs = [
    { id: "merchant-leak-tab", content: "Merchant Own Store Leakage", accessibilityLabel: "Merchant Leakage" },
  ];

  // Search & Filter State
  const [searchValue, setSearchValue] = useState("");
  const [selectedSeverity, setSelectedSeverity] = useState("ALL");
  const [sortBy, setSortBy] = useState("total_leak_desc");

  // Manual Leakage Override State (isolated to Profit Leakage Detector — never alters Hidden Cost or AI Profit Calculator)
  const [selectedManualProductKey, setSelectedManualProductKey] = useState("ALL");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [savedLeakageByKey, setSavedLeakageByKey] = useState({});
  const [manualOverridesByKey, setManualOverridesByKey] = useState({});

  useEffect(() => {
    setSavedLeakageByKey(readLocalLeakageOverrides(shop));
  }, [shop]);

  // Selected product drilldown modal state
  const [activeModalProduct, setActiveModalProduct] = useState(null);
  const [plugSimulationDiscount, setPlugSimulationDiscount] = useState("0");
  const [plugSimulationGatewayFee, setPlugSimulationGatewayFee] = useState("0");
  const [plugSimulationReturnCost, setPlugSimulationReturnCost] = useState("0");

  // Default demo products if store catalog is empty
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
        discountPerUnit: 12.0,
        returnRate: 0.075,
        returnCostPerUnit: 15.0,
        returnLoss: 1.13,
        adSpendPerUnit: 24.0,
        monthlyVolume: 1650,
        competitor: {
          storeName: "VoltTech Direct",
          title: "GaN Fast Charger 100W",
          salePrice: 64.99,
          cogs: 24.0,
          shippingCost: 7.0,
          discountPerUnit: 9.0,
          returnRate: 0.08,
          returnCostPerUnit: 15.0,
          returnLoss: 1.2,
          adSpendPerUnit: 19.5,
          monthlyVolume: 1800,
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
        discountPerUnit: 8.0,
        returnRate: 0.085,
        returnCostPerUnit: 20.0,
        returnLoss: 1.7,
        adSpendPerUnit: 16.5,
        monthlyVolume: 340,
        competitor: {
          storeName: "GlowTech Studio",
          title: "RGB Monitor Lightbar",
          salePrice: 49.99,
          cogs: 26.0,
          shippingCost: 8.0,
          discountPerUnit: 6.0,
          returnRate: 0.09,
          returnCostPerUnit: 20.0,
          returnLoss: 1.8,
          adSpendPerUnit: 14.0,
          monthlyVolume: 420,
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
        discountPerUnit: 7.5,
        returnRate: 0.045,
        returnCostPerUnit: 10.0,
        returnLoss: 0.45,
        adSpendPerUnit: 11.0,
        monthlyVolume: 600,
        competitor: {
          storeName: "MinimalDesk Co",
          title: "XXL Desk Pad Leather",
          salePrice: 39.99,
          cogs: 13.0,
          shippingCost: 6.5,
          discountPerUnit: 5.0,
          returnRate: 0.04,
          returnCostPerUnit: 10.0,
          returnLoss: 0.4,
          adSpendPerUnit: 12.0,
          monthlyVolume: 710,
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
        discountPerUnit: 3.5,
        returnRate: 0.018,
        returnCostPerUnit: 12.0,
        returnLoss: 0.22,
        adSpendPerUnit: 7.2,
        monthlyVolume: 920,
        competitor: {
          storeName: "ErgoGear Prime",
          title: "Aluminum Laptop Elevator",
          salePrice: 52.0,
          cogs: 19.0,
          shippingCost: 6.0,
          discountPerUnit: 4.0,
          returnRate: 0.02,
          returnCostPerUnit: 12.0,
          returnLoss: 0.24,
          adSpendPerUnit: 9.0,
          monthlyVolume: 880,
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
        discountPerUnit: 5.0,
        returnRate: 0.025,
        returnCostPerUnit: 18.0,
        returnLoss: 0.45,
        adSpendPerUnit: 14.5,
        monthlyVolume: 850,
        competitor: {
          storeName: "DeskMaster Supply",
          title: "Pro Ergonomic Board",
          salePrice: 139.99,
          cogs: 45.0,
          shippingCost: 9.0,
          discountPerUnit: 6.0,
          returnRate: 0.03,
          returnCostPerUnit: 18.0,
          returnLoss: 0.54,
          adSpendPerUnit: 18.0,
          monthlyVolume: 790,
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
        discountPerUnit: 2.0,
        returnRate: 0.015,
        returnCostPerUnit: 8.0,
        returnLoss: 0.12,
        adSpendPerUnit: 4.8,
        monthlyVolume: 1200,
        competitor: {
          storeName: "CablePro Direct",
          title: "4K USB-C Braided Cable",
          salePrice: 22.99,
          cogs: 7.0,
          shippingCost: 4.0,
          discountPerUnit: 2.0,
          returnRate: 0.02,
          returnCostPerUnit: 8.0,
          returnLoss: 0.16,
          adSpendPerUnit: 5.0,
          monthlyVolume: 1350,
        },
      },
    ],
    []
  );

  // Merge and calculate full leakage list
  const analyzedProducts = useMemo(() => {
    let rawList = [];

    // Filter out dummy test seeds if present
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    // Merchant Own Store
    const merchantProfiles = savedProfiles.filter((p) => !p.isCompetitorOnly);
    if (merchantProfiles.length > 0) {
      rawList = merchantProfiles.map((sp, idx) => {
        const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
        const collectionIds = matchedShopify?.collections?.nodes?.map((c) => c.id) || [];

        const matchedVariant =
          (sp.variantId ? matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) : null) ||
          (sp.sku && sp.sku !== "N/A" ? matchedShopify?.variants?.nodes?.find((v) => v.sku === sp.sku) : null) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVariantTitle = matchedVariant?.title || "";
        const cleanSavedVariant =
          sp.variantTitle && sp.variantTitle !== "Default Title" ? sp.variantTitle : "";
        const variantTitle =
          cleanSavedVariant || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const volume = Number(sp.monthlyVolume || Math.max(20, Math.round(150 - idx * 15)));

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
          merchantSavedHistory: sp.merchantSavedHistory || [],
          salePrice: eco.salePrice,
          cogs: eco.cogs,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          discountPerUnit: eco.discountPerUnit,
          returnRate: eco.returnRate,
          returnCostPerUnit: eco.returnCost,
          returnLoss: eco.returnLoss,
          adSpendPerUnit: eco.adSpendPerUnit,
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

          const discount = Number((price * (idx % 2 === 0 ? 0.15 : 0.05)).toFixed(2));
          const gateway = Number((price * 0.029 + 0.3).toFixed(2));
          const rRate = idx === 1 ? 0.08 : 0.03;
          const rLoss = Number((rRate * 15.0).toFixed(2));
          const adSpend = Number((price * 0.22).toFixed(2));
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
            merchantSavedHistory: [],
            salePrice: price,
            cogs,
            pkgLabor,
            shippingCost: 6.5,
            gatewayFee: gateway,
            discountPerUnit: discount,
            returnRate: rRate,
            returnCostPerUnit: 15.0,
            returnLoss: rLoss,
            adSpendPerUnit: adSpend,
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

    const allSaved = savedLeakageByKey["ALL"] || {};
    const allOverride = manualOverridesByKey["ALL"] || {};

    // Calculate profit leak metrics for each product using sequential waterfall
    const processed = rawList.map((raw) => {
      const itemKey = raw.variantId || raw.productId;
      const itemSaved = savedLeakageByKey[itemKey] || {};
      const itemOverride = manualOverridesByKey[itemKey] || {};

      const pickValue = (field) => {
        if (itemOverride[field] !== undefined && String(itemOverride[field]).trim() !== "") return itemOverride[field];
        if (allOverride[field] !== undefined && String(allOverride[field]).trim() !== "") return allOverride[field];
        if (itemSaved[field] !== undefined && String(itemSaved[field]).trim() !== "") return itemSaved[field];
        if (allSaved[field] !== undefined && String(allSaved[field]).trim() !== "") return allSaved[field];
        return undefined;
      };

      const pkgLabor = Number(raw.pkgLabor ?? 0);
      // Combined Total Cost from AI Profit Calculator + Hidden Cost Detector
      const baseCosts = Number(
        (
          Number(raw.cogs || 0) +
          pkgLabor +
          Number(raw.shippingCost || 0) +
          Number(raw.adSpendPerUnit || 0) +
          Number(raw.gatewayFee || 0) +
          Number(raw.discountPerUnit || 0) +
          Number(raw.returnLoss || 0)
        ).toFixed(2)
      );
      const defaultDiscountPct = 0;

      const discPctStr = pickValue("discountPercent");
      const gwStr = pickValue("gatewayFee");
      const retStr = pickValue("returnLoss");

      const discountPercent =
        discPctStr !== undefined && !isNaN(parseFloat(discPctStr))
          ? Math.max(0, Math.min(100, Number(parseFloat(discPctStr).toFixed(1))))
          : defaultDiscountPct;
      const gatewayFee =
        gwStr !== undefined && !isNaN(parseFloat(gwStr))
          ? Math.max(0, Number(parseFloat(gwStr).toFixed(2)))
          : 0;
      const returnLoss =
        retStr !== undefined && !isNaN(parseFloat(retStr))
          ? Math.max(0, Number(parseFloat(retStr).toFixed(2)))
          : 0;

      const waterfall = computeLeakageWaterfall({
        salePrice: raw.salePrice,
        baseCosts,
        discountPercent,
        transactionFee: gatewayFee,
        customerReturnCost: returnLoss,
      });

      const p = {
        ...raw,
        itemKey,
        pkgLabor,
        baseCosts: waterfall.baseCosts,
        profitAfterBaseCosts: waterfall.profitAfterBaseCosts,
        discountPercent: waterfall.discountPercent,
        discountPerUnit: waterfall.discountAmount,
        profitAfterDiscount: waterfall.profitAfterDiscount,
        gatewayFee: waterfall.transactionFee,
        profitAfterTransactionFee: waterfall.profitAfterTransactionFee,
        returnLoss: waterfall.customerReturnCost,
      };
      const grossRevenue = Number((p.salePrice * p.monthlyVolume).toFixed(2));
      const totalDeductions = waterfall.totalAllCosts;
      const netProfit = waterfall.finalNetProfit;
      const netMarginPercent = waterfall.netMarginPercent;

      // Leak amounts (pattern-level combination: discounts + transaction fees + returns)
      const combinedPatternLeak = waterfall.totalLeakageDeductions;
      const monthlyCombinedPatternLeak = Number((combinedPatternLeak * p.monthlyVolume).toFixed(2));
      const isFlaggedNegativeOrMarginal =
        combinedPatternLeak > 0 && (netProfit <= 0 || netMarginPercent < 15);
      const unitTotalLeak = combinedPatternLeak;
      const monthlyDiscountLoss = Number((p.discountPerUnit * p.monthlyVolume).toFixed(2));
      const monthlyFeeLoss = Number((p.gatewayFee * p.monthlyVolume).toFixed(2));
      const monthlyReturnLoss = Number((p.returnLoss * p.monthlyVolume).toFixed(2));
      const monthlyAdLoss = Number((p.adSpendPerUnit * p.monthlyVolume).toFixed(2));
      const monthlyTotalLeak = monthlyCombinedPatternLeak;
      const leakPercentOfPrice = p.salePrice > 0 ? Number(((combinedPatternLeak / p.salePrice) * 100).toFixed(1)) : 0;
      const profitHistory = (raw.merchantSavedHistory || [])
        .filter((snapshot) => Number.isFinite(Number(snapshot.netProfit)))
        .slice(-6)
        .reverse();
      const olderSnapshot = profitHistory[1];
      const latestSnapshot = profitHistory[0];
      const profitTrend =
        olderSnapshot && latestSnapshot
          ? {
              profitChange: Number((Number(latestSnapshot.netProfit) - Number(olderSnapshot.netProfit)).toFixed(2)),
              marginChange: Number(
                (Number(latestSnapshot.netMarginPercent) - Number(olderSnapshot.netMarginPercent)).toFixed(1)
              ),
              snapshots: profitHistory,
            }
          : { profitChange: null, marginChange: null, snapshots: profitHistory };

      // Classify Severity
      let severity = "PROTECTED";
      let severityLabel = "Protected / Healthy";
      let severityTone = "success";
      let primaryLeak = "Well Controlled";
      let recommendedFix = "Maintain healthy profit controls.";

      if (netProfit <= 0 || netMarginPercent < 5 || leakPercentOfPrice > 45) {
        severity = "CRITICAL";
        severityLabel = "Critical Bleed";
        severityTone = "critical";

        if (p.discountPerUnit >= p.returnLoss && p.discountPerUnit >= p.gatewayFee) {
          primaryLeak = `Compounding Discounts (-$${p.discountPerUnit.toFixed(2)}/unit)`;
          recommendedFix = "Cap promotional discount to 5% or raise baseline price.";
        } else if (p.returnLoss >= p.discountPerUnit && p.returnLoss >= p.gatewayFee) {
          primaryLeak = `High Returns (${(p.returnRate * 100).toFixed(1)}% rate, -$${p.returnLoss.toFixed(2)})`;
          recommendedFix = "Audit return causes, update size guide, or add restocking fee.";
        } else {
          primaryLeak = `Transaction Fees (-$${p.gatewayFee.toFixed(2)}/unit)`;
          recommendedFix = "Review processor rates and fixed fees, and consider increasing average order value.";
        }
      } else if (netMarginPercent < 18 || leakPercentOfPrice > 25) {
        severity = "MODERATE";
        severityLabel = "Moderate Leak";
        severityTone = "warning";
        primaryLeak = `Fee & Promo Erosion (${leakPercentOfPrice}% of price)`;
        recommendedFix = "Bundle with higher-margin items or tighten promo rules.";
      }

      return {
        ...p,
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
        combinedPatternLeak,
        monthlyCombinedPatternLeak,
        isFlaggedNegativeOrMarginal,
        profitTrend,
        leakPercentOfPrice,
        severity,
        severityLabel,
        severityTone,
        primaryLeak,
        recommendedFix,
      };
    });

    // Filter by Search Query
    let filtered = processed;
    if (searchValue.trim()) {
      const q = searchValue.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      );
    }

    // Filter by Severity
    if (selectedSeverity !== "ALL") {
      filtered = filtered.filter((p) => p.severity === selectedSeverity);
    }

    // Sort list
    filtered.sort((a, b) => {
      if (sortBy === "total_leak_desc") return b.monthlyCombinedPatternLeak - a.monthlyCombinedPatternLeak;
      if (sortBy === "discount_desc") return b.monthlyDiscountLoss - a.monthlyDiscountLoss;
      if (sortBy === "return_desc") return b.monthlyReturnLoss - a.monthlyReturnLoss;
      if (sortBy === "margin_asc") return a.netMarginPercent - b.netMarginPercent;
      if (sortBy === "margin_desc") return b.netMarginPercent - a.netMarginPercent;
      if (sortBy === "profit_asc") return a.netProfit - b.netProfit;
      return 0;
    });

    return filtered;
  }, [mongoProfiles, shopifyProducts, hiddenCostSummary, defaultDemoProfiles, searchValue, selectedSeverity, sortBy, savedLeakageByKey, manualOverridesByKey]);

  // Overall catalog summary stats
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
        flaggedCount: 0,
        leakBreakdown: {
          discountPct: 0,
          feePct: 0,
          returnPct: 0,
        },
      };
    }

    let totalMonthlyLeak = 0;
    let totalDiscountLeak = 0;
    let totalFeeLeak = 0;
    let totalReturnLeak = 0;
    let totalAdLeak = 0;
    let flaggedCount = 0;
    let criticalCount = 0;
    let moderateCount = 0;
    let protectedCount = 0;

    analyzedProducts.forEach((p) => {
      totalMonthlyLeak += p.monthlyCombinedPatternLeak;
      totalDiscountLeak += p.monthlyDiscountLoss;
      totalFeeLeak += p.monthlyFeeLoss;
      totalReturnLeak += p.monthlyReturnLoss;
      totalAdLeak += p.monthlyAdLoss;
      if (p.isFlaggedNegativeOrMarginal) flaggedCount++;

      if (p.severity === "CRITICAL") criticalCount++;
      else if (p.severity === "MODERATE") moderateCount++;
      else protectedCount++;
    });

    const grandLeak = totalDiscountLeak + totalFeeLeak + totalReturnLeak || 1;
    const leakBreakdown = {
      discountPct: Math.round((totalDiscountLeak / grandLeak) * 100),
      feePct: Math.round((totalFeeLeak / grandLeak) * 100),
      returnPct: Math.round((totalReturnLeak / grandLeak) * 100),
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
      flaggedCount,
      leakBreakdown,
    };
  }, [analyzedProducts]);

  // Open drilldown modal for product
  const handleOpenModal = (product) => {
    setActiveModalProduct(product);
    setPlugSimulationDiscount(String(product.discountPercent ?? 0));
    setPlugSimulationGatewayFee(String(product.gatewayFee ?? 0));
    setPlugSimulationReturnCost(String(product.returnLoss ?? 0));
  };

  // Close drilldown modal
  const handleCloseModal = () => {
    setActiveModalProduct(null);
  };

  // Severity filter options
  const severityOptions = [
    { label: "All Leakage Statuses", value: "ALL" },
    { label: "Critical Bleed (< 5% Margin or negative)", value: "CRITICAL" },
    { label: "Moderate Leak (5% - 18% Margin)", value: "MODERATE" },
    { label: "Protected / Healthy (18%+ Margin)", value: "PROTECTED" },
  ];

  // Sort options
  const sortOptions = [
    { label: "Biggest Monthly Leak ($)", value: "total_leak_desc" },
    { label: "Highest Discount Loss ($)", value: "discount_desc" },
    { label: "Highest Return Loss ($)", value: "return_desc" },
    { label: "Lowest Net Margin (%)", value: "margin_asc" },
    { label: "Highest Net Margin (%)", value: "margin_desc" },
    { label: "Lowest Net Profit ($)", value: "profit_asc" },
  ];

  // Export ranked table as CSV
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
      "Monthly Discount, Fee & Return Leak ($)",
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
      p.monthlyCombinedPatternLeak.toFixed(2),
      p.netProfit.toFixed(2),
      `${p.netMarginPercent}%`,
      p.severityLabel,
      `"${p.primaryLeak.replace(/"/g, '""')}"`,
      `"${p.recommendedFix.replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Profit_Leakage_Analysis_${shop || "store"}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const {
    page: analyzedPage,
    setPage: setAnalyzedPage,
    totalPages: analyzedTotalPages,
    paginatedItems: paginatedAnalyzedProducts,
    totalItems: analyzedTotalItems,
  } = usePagination(analyzedProducts);

  // Build row markup for Polaris IndexTable
  const rowMarkup = paginatedAnalyzedProducts.map((p, index) => {
    const rowKey = p.variantId || `${p.productId}-${p.sku}-${index}`;
    return (
      <IndexTable.Row id={rowKey} key={rowKey} position={index}>
        {/* 1. Product Info */}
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
                  &bull; ${p.salePrice.toFixed(2)}
                </Text>
              </InlineStack>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>

        {/* 2. Base Profit (After AI Calc & Hidden Costs) */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span">
              ${p.profitAfterBaseCosts.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              Base cost: -${p.baseCosts.toFixed(2)} ({p.monthlyVolume.toLocaleString()} u)
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 3. Discount Leak */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span" tone="caution">
              -${p.discountPerUnit.toFixed(2)} ({p.discountPercent}%)
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              After disc: ${p.profitAfterDiscount.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 4. Transaction Fee */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" as="span">
              -${p.gatewayFee.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              After fee: ${p.profitAfterTransactionFee.toFixed(2)}
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 5. Customer Return Cost */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span" tone="critical">
              -${p.returnLoss.toFixed(2)}
            </Text>
            <Text variant="bodyXs" tone="subdued" as="span">
              -${Math.round(p.monthlyReturnLoss).toLocaleString()}/mo
            </Text>
          </BlockStack>
        </IndexTable.Cell>

        {/* 6. Monthly pattern leakage */}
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

        {/* 7. Real Net Margin & Profit */}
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

        {/* 8. Leak Severity Status */}
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Badge tone={p.severityTone}>{p.severityLabel}</Badge>
            {p.profitTrend.marginChange !== null && (
              <Text
                variant="bodyXs"
                tone={p.profitTrend.marginChange < 0 ? "critical" : p.profitTrend.marginChange > 0 ? "success" : "subdued"}
                as="span"
              >
                Saved margin {p.profitTrend.marginChange > 0 ? "+" : ""}
                {p.profitTrend.marginChange} pts
              </Text>
            )}
          </BlockStack>
        </IndexTable.Cell>

        {/* 9. Action Button */}
        <IndexTable.Cell>
          <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
            Inspect &amp; Plug
          </Button>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  // Mobile-only card markup for Profit Leakage Detector
  const mobileCardMarkup = paginatedAnalyzedProducts.map((p) => {
    return (
      <Box
        key={`pld-mobile-${p.productId}`}
        borderWidth="025"
        borderColor="border"
        borderRadius="300"
        padding="300"
        background="bg-surface"
      >
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="start" gap="200" wrap={false}>
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              {p.imageUrl ? (
                <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
              ) : (
                <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                  <Icon source={ProductIcon} tone="subdued" />
                </Box>
              )}
              <BlockStack gap="050">
                <Text variant="bodyMd" fontWeight="bold" as="span">
                  {p.title}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.storeName ? `${p.storeName} • ` : ""}SKU: {p.sku} &bull; ${p.salePrice.toFixed(2)}
                </Text>
              </BlockStack>
            </InlineStack>
            <BlockStack gap="050">
              <Badge tone={p.severityTone}>{p.severityLabel}</Badge>
              {p.profitTrend.marginChange !== null && (
                <Text
                  variant="bodyXs"
                  tone={p.profitTrend.marginChange < 0 ? "critical" : p.profitTrend.marginChange > 0 ? "success" : "subdued"}
                  as="span"
                >
                  Saved margin {p.profitTrend.marginChange > 0 ? "+" : ""}
                  {p.profitTrend.marginChange} pts
                </Text>
              )}
            </BlockStack>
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
                  Discount, Fee &amp; Return Leak
                </Text>
                <Text variant="bodyMd" fontWeight="bold" tone="critical" as="span">
                  ${Math.round(p.monthlyTotalLeak).toLocaleString()}
                </Text>
                <Text variant="bodyXs" tone="subdued" as="span">
                  {p.leakPercentOfPrice}% of price
                </Text>
              </BlockStack>
              <BlockStack gap="050">
                <Text variant="bodyXs" tone="subdued" as="span">
                  Net Margin
                </Text>
                <div>
                  <Badge tone={p.netMarginPercent >= 20 ? "success" : p.netMarginPercent >= 5 ? "warning" : "critical"}>
                    {`${p.netMarginPercent}%`}
                  </Badge>
                </div>
                <Text variant="bodyXs" tone={p.netProfit > 0 ? "success" : "critical"} as="span">
                  ${p.netProfit.toFixed(2)} / unit
                </Text>
              </BlockStack>
            </InlineGrid>
          </Box>

          <InlineGrid columns={2} gap="200">
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Profit After Base Costs
              </Text>
              <Text variant="bodySm" fontWeight="semibold" as="span">
                ${p.profitAfterBaseCosts.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                Base cost: -${p.baseCosts.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Discount ({p.discountPercent}%)
              </Text>
              <Text variant="bodySm" fontWeight="semibold" tone="caution" as="span">
                -${p.discountPerUnit.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                After disc: ${p.profitAfterDiscount.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Transaction Fee
              </Text>
              <Text variant="bodySm" fontWeight="medium" as="span">
                -${p.gatewayFee.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                After fee: ${p.profitAfterTransactionFee.toFixed(2)}
              </Text>
            </BlockStack>
            <BlockStack gap="050">
              <Text variant="bodyXs" tone="subdued" as="span">
                Customer Return Cost
              </Text>
              <Text variant="bodySm" fontWeight="semibold" tone="critical" as="span">
                -${p.returnLoss.toFixed(2)}
              </Text>
              <Text variant="bodyXs" tone="subdued" as="span">
                -${Math.round(p.monthlyReturnLoss).toLocaleString()}/mo
              </Text>
            </BlockStack>
          </InlineGrid>

          <Divider />

          <InlineStack align="end">
            <Button size="slim" icon={AdjustIcon} onClick={() => handleOpenModal(p)}>
              Inspect &amp; Plug
            </Button>
          </InlineStack>
        </BlockStack>
      </Box>
    );
  });

  return (
    <Page
      title="Profit Leakage Detector"
      subtitle="Catalog-level counterpart to per-discount analysis: combines recurring discount, transaction-fee, and return losses to flag products with negative or marginal net profit. Review saved margin snapshots to track changes over time."
      primaryAction={{
        content: "Open Smart Pricing Advisor",
        icon: LightbulbIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
        {
          content: "Export Leakage CSV",
          icon: ExportIcon,
          onAction: handleExportCSV,
        },
        {
          content: "Hidden Cost Detector",
          icon: AdjustIcon,
          onAction: () => navigate("/app/hidden-cost-detector"),
        },
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Profit Leakage Detector..."
          description="Combining product discounts, transaction fees, return losses, and net margins."
        />
      ) : (
        <>
          <BlockStack gap="500">
            {/* Core pattern-level leakage KPIs */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="subdued">
                    DISCOUNT, FEE &amp; RETURN LEAKAGE
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    ${stats.totalMonthlyLeak.toLocaleString()}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="subdued">
                    Estimated recurring monthly impact
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text variant="headingXs" as="h6" tone="critical">
                    NEGATIVE OR MARGINAL PRODUCTS
                  </Text>
                  <Text variant="heading2xl" as="p" tone="critical">
                    {stats.flaggedCount}
                  </Text>
                  <Text variant="bodyXs" as="p" tone="critical">
                    Net margin below 15% with pattern leakage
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

            {/* Visual Leakage Distribution Bar */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                  <InlineStack gap="300" blockAlign="center" wrap={false}>
                    <Box padding="200" borderRadius="200" background="bg-surface-secondary">
                      <Icon source={ChartDonutIcon} tone="base" />
                    </Box>
                    <Box minWidth="0">
                      <BlockStack gap="050">
                        <InlineStack gap="150" blockAlign="center" wrap>
                          <Text variant="headingMd" as="h3">
                            Where Is Your Profit Leaking?
                          </Text>
                          <Badge tone="info">Discounts · Fees · Returns</Badge>
                        </InlineStack>
                        <Text variant="bodyXs" as="span" tone="subdued">
                          Share of the three combined monthly leakage drivers
                        </Text>
                      </BlockStack>
                    </Box>
                  </InlineStack>
                </InlineStack>

                <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                  <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box padding="200" borderRadius="200" background="bg-surface-warning">
                          <Icon source={DiscountIcon} tone="caution" />
                        </Box>
                        <Text variant="headingLg" tone="caution">
                          {stats.leakBreakdown.discountPct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.discountPct} size="small" tone="highlight" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="caution" fontWeight="semibold">
                          Discounts &amp; Promotions
                        </Text>
                        <Text variant="bodyXs" tone="subdued">
                          ${stats.totalDiscountLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box padding="200" borderRadius="200" background="bg-surface-critical">
                          <Icon source={ReturnIcon} tone="critical" />
                        </Box>
                        <Text variant="headingLg" tone="critical">
                          {stats.leakBreakdown.returnPct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.returnPct} size="small" tone="critical" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="critical" fontWeight="semibold">
                          Customer Returns
                        </Text>
                        <Text variant="bodyXs" tone="subdued">
                          ${stats.totalReturnLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                  <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center">
                        <Box padding="200" borderRadius="200" background="bg-surface-magic">
                          <Icon source={CreditCardIcon} tone="magic" />
                        </Box>
                        <Text variant="headingLg" tone="magic">
                          {stats.leakBreakdown.feePct}%
                        </Text>
                      </InlineStack>
                      <ProgressBar progress={stats.leakBreakdown.feePct} size="small" tone="primary" />
                      <BlockStack gap="050">
                        <Text variant="bodySm" tone="magic" fontWeight="semibold">
                          Payment Gateway Fees
                        </Text>
                        <Text variant="bodyXs" tone="subdued">
                          ${stats.totalFeeLeak.toLocaleString()} / mo
                        </Text>
                      </BlockStack>
                    </BlockStack>
                  </Box>

                </InlineGrid>
              </BlockStack>
            </Card>

            {/* Manual Leakage Override Controls (Per Selected Product or All Products) */}
            <Card>
              {(() => {
                const activeManualOverride = manualOverridesByKey[selectedManualProductKey] || {
                  discountPercent: "",
                  gatewayFee: "",
                  returnLoss: "",
                };
                const hasAnyOverride = Object.keys(manualOverridesByKey).some((k) => {
                  const o = manualOverridesByKey[k] || {};
                  return (
                    (o.discountPercent || "").trim() !== "" ||
                    (o.gatewayFee || "").trim() !== "" ||
                    (o.returnLoss || "").trim() !== ""
                  );
                });
                const hasSavedOverrides = Object.keys(savedLeakageByKey).some((k) => {
                  const o = savedLeakageByKey[k] || {};
                  return (
                    (o.discountPercent || "").trim() !== "" ||
                    (o.gatewayFee || "").trim() !== "" ||
                    (o.returnLoss || "").trim() !== ""
                  );
                });
                const selectedManualProduct =
                  selectedManualProductKey === "ALL"
                    ? null
                    : analyzedProducts.find(
                        (item) => (item.itemKey || item.variantId || item.productId) === selectedManualProductKey
                      ) || null;
                const previewProduct = selectedManualProduct || analyzedProducts[0] || null;
                const updateManualField = (field, val) => {
                  setManualOverridesByKey((prev) => ({
                    ...prev,
                    [selectedManualProductKey]: {
                      ...(prev[selectedManualProductKey] || { discountPercent: "", gatewayFee: "", returnLoss: "" }),
                      [field]: val,
                    },
                  }));
                };

                const handleApplyManualLeakage = () => {
                  const nextSaved = { ...savedLeakageByKey };
                  Object.keys(manualOverridesByKey).forEach((key) => {
                    const ov = manualOverridesByKey[key] || {};
                    const prev = nextSaved[key] || {};
                    const merged = {
                      discountPercent:
                        ov.discountPercent !== undefined && String(ov.discountPercent).trim() !== ""
                          ? String(ov.discountPercent).trim()
                          : prev.discountPercent || "",
                      gatewayFee:
                        ov.gatewayFee !== undefined && String(ov.gatewayFee).trim() !== ""
                          ? String(ov.gatewayFee).trim()
                          : prev.gatewayFee || "",
                      returnLoss:
                        ov.returnLoss !== undefined && String(ov.returnLoss).trim() !== ""
                          ? String(ov.returnLoss).trim()
                          : prev.returnLoss || "",
                    };
                    if (merged.discountPercent || merged.gatewayFee || merged.returnLoss) {
                      nextSaved[key] = merged;
                    }
                  });

                  setSavedLeakageByKey(nextSaved);
                  writeLocalLeakageOverrides(shop, nextSaved);
                  setManualOverridesByKey({});
                  setApplyBanner({
                    tone: "success",
                    title:
                      "Saved Profit Leakage Detector deductions locally. Hidden Cost Detector and AI Profit Calculator remain unchanged.",
                  });
                };

                const handleResetSavedLeakage = () => {
                  setSavedLeakageByKey({});
                  setManualOverridesByKey({});
                  writeLocalLeakageOverrides(shop, {});
                  setApplyBanner({
                    tone: "info",
                    title: "Cleared saved Profit Leakage Detector overrides.",
                  });
                };

                return (
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <InlineStack gap="200" blockAlign="center">
                        <Text variant="headingSm" as="h3">
                          Manual Leakage Input Simulator (Selected Product)
                        </Text>
                        <Badge tone={hasAnyOverride ? "attention" : hasSavedOverrides ? "success" : "info"}>
                          {hasAnyOverride
                            ? "Manual Values Active"
                            : hasSavedOverrides
                              ? "Saved Leakage Active"
                              : "Using Catalog Defaults"}
                        </Badge>
                      </InlineStack>
                      <InlineStack gap="200" blockAlign="center">
                        {hasSavedOverrides && (
                          <Button size="slim" onClick={handleResetSavedLeakage}>
                            Clear Saved
                          </Button>
                        )}
                        {hasAnyOverride && (
                          <Button
                            size="slim"
                            onClick={() => setManualOverridesByKey({})}
                          >
                            Reset All to Saved Values
                          </Button>
                        )}
                        <Button
                          variant="primary"
                          size="slim"
                          onClick={handleApplyManualLeakage}
                          loading={applyFetcher.state !== "idle"}
                          disabled={!hasAnyOverride || analyzedProducts.length === 0}
                        >
                          Apply
                        </Button>
                      </InlineStack>
                    </InlineStack>

                    {applyBanner && (
                      <Banner
                        title={applyBanner.title}
                        tone={applyBanner.tone}
                        onDismiss={() => setApplyBanner(null)}
                      />
                    )}

                    <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
                      <BlockStack gap="100">
                        <Text as="label" variant="bodyMd">
                          Select Product
                        </Text>
                        <Popover
                          active={productPickerOpen}
                          autofocusTarget="first-node"
                          preferredPosition="below"
                          preferredAlignment="left"
                          onClose={() => setProductPickerOpen(false)}
                          activator={
                            <Button
                              fullWidth
                              disclosure
                              textAlign="left"
                              onClick={() => setProductPickerOpen((open) => !open)}
                            >
                              {selectedManualProduct
                                ? `${selectedManualProduct.title}${selectedManualProduct.variantTitle ? ` (${selectedManualProduct.variantTitle})` : ""}`
                                : "All Products (Store-Wide)"}
                            </Button>
                          }
                        >
                          <Box width="360px" maxWidth="90vw" padding="200">
                            <Scrollable shadow>
                              <BlockStack gap="100">
                                <Button
                                  fullWidth
                                  textAlign="left"
                                  variant={selectedManualProductKey === "ALL" ? "secondary" : "tertiary"}
                                  onClick={() => {
                                    setSelectedManualProductKey("ALL");
                                    setProductPickerOpen(false);
                                  }}
                                >
                                  <InlineStack align="space-between" blockAlign="center" gap="200">
                                    <InlineStack gap="200" blockAlign="center">
                                      <Icon source={ProductIcon} tone="base" />
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        All Products (Store-Wide)
                                      </Text>
                                    </InlineStack>
                                    {selectedManualProductKey === "ALL" && (
                                      <Icon source={CheckIcon} tone="success" />
                                    )}
                                  </InlineStack>
                                </Button>

                                {analyzedProducts.map((item) => {
                                  const key = item.itemKey || item.variantId || item.productId;
                                  const isSelected = key === selectedManualProductKey;
                                  return (
                                    <Button
                                      key={key}
                                      fullWidth
                                      textAlign="left"
                                      variant={isSelected ? "secondary" : "tertiary"}
                                      onClick={() => {
                                        setSelectedManualProductKey(key);
                                        setProductPickerOpen(false);
                                      }}
                                    >
                                      <InlineStack align="space-between" blockAlign="center" gap="300" wrap={false}>
                                        <InlineStack gap="300" blockAlign="center" wrap={false}>
                                          <Thumbnail
                                            source={item.imageUrl || ProductIcon}
                                            alt={item.title}
                                            size="small"
                                          />
                                          <BlockStack gap="050">
                                            <Text as="span" variant="bodyMd" fontWeight="medium">
                                              {item.title}
                                              {item.variantTitle ? ` (${item.variantTitle})` : ""}
                                            </Text>
                                            <Text as="span" variant="bodySm" tone="subdued">
                                              SKU: {item.sku || "N/A"} · ${Number(item.salePrice || 0).toFixed(2)}
                                            </Text>
                                          </BlockStack>
                                        </InlineStack>
                                        {isSelected && <Icon source={CheckIcon} tone="success" />}
                                      </InlineStack>
                                    </Button>
                                  );
                                })}
                              </BlockStack>
                            </Scrollable>
                          </Box>
                        </Popover>
                      </BlockStack>
                      <PercentageField
                        label="Compounding Discount (%)"
                        min={0}
                        max={100}
                        value={activeManualOverride.discountPercent || ""}
                        onChange={(val) => updateManualField("discountPercent", val)}
                        placeholder="Leave blank for default"
                        helpText="Deducted % of selling price"
                        autoComplete="off"
                      />
                      <DollarField
                        label="Transaction Fee ($/unit)"
                        step="0.1"
                        value={activeManualOverride.gatewayFee || ""}
                        onChange={(val) => updateManualField("gatewayFee", val)}
                        placeholder="Leave blank for default"
                        helpText="Deducted after discount"
                        autoComplete="off"
                      />
                      <DollarField
                        label="Customer Return Cost ($/unit)"
                        step="0.25"
                        value={activeManualOverride.returnLoss || ""}
                        onChange={(val) => updateManualField("returnLoss", val)}
                        placeholder="Leave blank for default"
                        helpText="Deducted after transaction fee"
                        autoComplete="off"
                      />
                    </InlineGrid>

                    {previewProduct && (
                      <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack align="space-between" blockAlign="center" wrap>
                            <Text variant="bodySm" fontWeight="bold" as="span">
                              Sequential Profit Leakage Waterfall — {previewProduct.title}
                              {previewProduct.variantTitle ? ` (${previewProduct.variantTitle})` : ""}
                            </Text>
                            <Badge tone="info">Isolated from Hidden Cost &amp; AI Profit Calculator</Badge>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">Selling Price</Text>
                            <Text variant="bodyXs" fontWeight="semibold">${previewProduct.salePrice.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">
                              Less: Base &amp; Hidden Costs (AI Profit Calculator + Hidden Cost Detector)
                            </Text>
                            <Text variant="bodyXs" tone="critical">-${previewProduct.baseCosts.toFixed(2)}</Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" fontWeight="semibold">Profit After Base &amp; Hidden Costs</Text>
                            <Text variant="bodyXs" fontWeight="semibold">${previewProduct.profitAfterBaseCosts.toFixed(2)}</Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="caution">
                              Less: Discounting ({previewProduct.discountPercent}% of ${previewProduct.salePrice.toFixed(2)})
                            </Text>
                            <Text variant="bodyXs" tone="caution">
                              -${previewProduct.discountPerUnit.toFixed(2)} → ${previewProduct.profitAfterDiscount.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">
                              Less: Transaction Fee
                            </Text>
                            <Text variant="bodyXs" tone="critical">
                              -${previewProduct.gatewayFee.toFixed(2)} → ${previewProduct.profitAfterTransactionFee.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="critical">
                              Less: Customer Return Cost
                            </Text>
                            <Text variant="bodyXs" tone="critical">
                              -${previewProduct.returnLoss.toFixed(2)} → ${previewProduct.netProfit.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">
                              Total Leakage Deductions (${previewProduct.discountPerUnit.toFixed(2)} + ${previewProduct.gatewayFee.toFixed(2)} + ${previewProduct.returnLoss.toFixed(2)})
                            </Text>
                            <Text variant="bodyXs" fontWeight="semibold" tone="critical">
                              -${previewProduct.combinedPatternLeak.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodyXs" tone="subdued">
                              Total All Costs (Base/Hidden ${previewProduct.baseCosts.toFixed(2)} + Leakage ${previewProduct.combinedPatternLeak.toFixed(2)})
                            </Text>
                            <Text variant="bodyXs" fontWeight="semibold">
                              ${previewProduct.totalDeductions.toFixed(2)}
                            </Text>
                          </InlineStack>
                          <InlineStack align="space-between">
                            <Text variant="bodySm" fontWeight="bold" tone={previewProduct.netProfit > 0 ? "success" : "critical"}>
                              Final Profit &amp; Margin Result
                            </Text>
                            <Text variant="bodySm" fontWeight="bold" tone={previewProduct.netProfit > 0 ? "success" : "critical"}>
                              ${previewProduct.netProfit.toFixed(2)} ({previewProduct.netMarginPercent}%)
                            </Text>
                          </InlineStack>
                        </BlockStack>
                      </Box>
                    )}
                  </BlockStack>
                );
              })()}
            </Card>

            {/* Critical Bleed Warning Banner */}
            {stats.flaggedCount > 0 && (
              <Banner
                title={`Flagged Profit Leakage: ${stats.flaggedCount} Product${stats.flaggedCount === 1 ? " is" : "s are"} in Negative or Marginal Territory`}
                tone="critical"
              >
                <p>
                  Discounts, transaction fees, and amortized return losses are compared with each product&apos;s fully
                  loaded net margin. Saved profit snapshots show margin changes between updates; they are not
                  transaction-level order history.
                </p>
              </Banner>
            )}

            {/* Navigation Tabs between Merchant Store & Competitor Benchmark */}
            <Card padding="0">
              <Tabs tabs={tabs} selected={selectedTab} onSelect={setSelectedTab} />
            </Card>

            {/* Search & Filters Card */}
            <Card>
              <BlockStack gap="400">
                <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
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
              {analyzedProducts.length === 0 ? (
                <Box padding="600">
                  <Text tone="subdued" alignment="center" as="p">
                    No products match the current filters.
                  </Text>
                </Box>
              ) : mdUp ? (
                <IndexTable
                  resourceName={{ singular: "product", plural: "products" }}
                  itemCount={paginatedAnalyzedProducts.length}
                  headings={[
                    { title: "Product" },
                    { title: "Base Profit" },
                    { title: "Discount (%)" },
                    { title: "Transaction Fee" },
                    { title: "Customer Return Cost" },
                    { title: "Monthly Leakage" },
                    { title: "Final Margin" },
                    { title: "Status" },
                    { title: "Actions" },
                  ]}
                  selectable={false}
                >
                  {rowMarkup}
                </IndexTable>
              ) : (
                <Box padding="400">
                  <BlockStack gap="300">
                    {mobileCardMarkup}
                  </BlockStack>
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

          {/* Drilldown "Inspect & Plug Leak" Polaris Modal */}
          {activeModalProduct && (
            <Modal
              open={Boolean(activeModalProduct)}
              onClose={handleCloseModal}
              title={`Inspect & Plug Leak: ${activeModalProduct.title}`}
              primaryAction={{
                content: "Open Smart Pricing Advisor",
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
                    title={`Primary Profit Culprit: ${activeModalProduct.primaryLeak}`}
                    tone={activeModalProduct.severityTone}
                  >
                    <p>{activeModalProduct.recommendedFix}</p>
                  </Banner>

                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text variant="headingSm" as="h4">Saved Profit History</Text>
                        <Badge tone={activeModalProduct.profitTrend.snapshots.length > 1 ? "info" : "attention"}>
                          {activeModalProduct.profitTrend.snapshots.length > 1
                            ? `${activeModalProduct.profitTrend.snapshots.length} snapshots`
                            : "History building"}
                        </Badge>
                      </InlineStack>
                      <Text variant="bodyXs" tone="subdued" as="p">
                        Margin snapshots are recorded when product costs are saved. They show saved estimate changes,
                        not actual order-by-order performance.
                      </Text>
                      {activeModalProduct.profitTrend.snapshots.length > 0 ? (
                        activeModalProduct.profitTrend.snapshots.map((snapshot, index) => (
                          <InlineStack key={`${snapshot.savedAt || "snapshot"}-${index}`} align="space-between" blockAlign="center">
                            <Text variant="bodySm" as="span">
                              {snapshot.savedAt && !Number.isNaN(Date.parse(snapshot.savedAt))
                                ? new Date(snapshot.savedAt).toLocaleDateString()
                                : "Saved snapshot"}
                            </Text>
                            <BlockStack gap="050" align="end">
                              <Text variant="bodySm" as="span">
                                {Number(snapshot.netMarginPercent || 0).toFixed(1)}% margin · ${Number(snapshot.netProfit || 0).toFixed(2)} / unit
                              </Text>
                              {snapshot.discountPerUnit !== undefined &&
                                snapshot.gatewayFee !== undefined &&
                                snapshot.amortizedReturnLoss !== undefined && (
                                  <Text variant="bodyXs" tone="subdued" as="span">
                                    Discounts ${Number(snapshot.discountPerUnit).toFixed(2)} · Fees ${Number(snapshot.gatewayFee).toFixed(2)} · Returns ${Number(snapshot.amortizedReturnLoss).toFixed(2)} / unit
                                  </Text>
                                )}
                            </BlockStack>
                          </InlineStack>
                        ))
                      ) : (
                        <Text variant="bodySm" tone="subdued" as="p">
                          No saved profit history yet. Save this product&apos;s cost profile to start tracking changes.
                        </Text>
                      )}
                    </BlockStack>
                  </Box>

                  <InlineGrid columns={2} gap="300">
                    <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued">Retail Selling Price</Text>
                      <Text variant="headingMd">${activeModalProduct.salePrice.toFixed(2)}</Text>
                    </Box>
                    <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="subdued">COGS + Freight</Text>
                      <Text variant="headingMd">${(activeModalProduct.cogs + activeModalProduct.shippingCost).toFixed(2)}</Text>
                    </Box>
                    <Box background="bg-surface-warning-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="caution">Discount Per Unit</Text>
                      <Text variant="headingMd" tone="caution">-${activeModalProduct.discountPerUnit.toFixed(2)}</Text>
                    </Box>
                    <Box background="bg-surface-critical-subdued" padding="300" borderRadius="200">
                      <Text variant="bodyXs" tone="critical">Return Loss Per Unit</Text>
                      <Text variant="headingMd" tone="critical">-${activeModalProduct.returnLoss.toFixed(2)}</Text>
                    </Box>
                  </InlineGrid>

                  {/* Sequential Profit Leakage Waterfall Breakdown */}
                  <Box background="bg-surface-magic-subdued" padding="300" borderRadius="200">
                    <BlockStack gap="150">
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold">Sequential Profit Leakage Waterfall:</Text>
                        <Badge tone="info">Per Unit Breakdown</Badge>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">Selling Price</Text>
                        <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.salePrice.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">
                          &nbsp;&nbsp;less: Base &amp; Hidden Costs (AI Profit Calculator + Hidden Cost Detector)
                        </Text>
                        <Text variant="bodyXs" tone="critical">-${activeModalProduct.baseCosts.toFixed(2)}</Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" fontWeight="semibold">Profit After Base &amp; Hidden Costs</Text>
                        <Text variant="bodyXs" fontWeight="semibold">${activeModalProduct.profitAfterBaseCosts.toFixed(2)}</Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="caution">
                          &nbsp;&nbsp;less: Discounting ({activeModalProduct.discountPercent}% of ${activeModalProduct.salePrice.toFixed(2)})
                        </Text>
                        <Text variant="bodyXs" tone="caution">
                          -${activeModalProduct.discountPerUnit.toFixed(2)} → ${activeModalProduct.profitAfterDiscount.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="subdued">&nbsp;&nbsp;less: Transaction Fee</Text>
                        <Text variant="bodyXs" tone="critical">
                          -${activeModalProduct.gatewayFee.toFixed(2)} → ${activeModalProduct.profitAfterTransactionFee.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between">
                        <Text variant="bodyXs" tone="critical">&nbsp;&nbsp;less: Customer Return Cost</Text>
                        <Text variant="bodyXs" tone="critical">
                          -${activeModalProduct.returnLoss.toFixed(2)} → ${activeModalProduct.netProfit.toFixed(2)}
                        </Text>
                      </InlineStack>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}>
                          Final Profit &amp; Margin
                        </Text>
                        <Text variant="bodySm" fontWeight="bold" tone={activeModalProduct.netProfit > 0 ? "success" : "critical"}>
                          ${activeModalProduct.netProfit.toFixed(2)} ({activeModalProduct.netMarginPercent}%)
                        </Text>
                      </InlineStack>
                    </BlockStack>
                  </Box>

                  <Divider />

                  <Text variant="headingSm" as="h4">
                    Simulate Margin Recovery
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                    <PercentageField
                      label="Simulated Discount (%)"
                      min={0}
                      max={100}
                      value={plugSimulationDiscount}
                      onChange={setPlugSimulationDiscount}
                      helpText="Discount % deducted from profit after base & hidden costs."
                    />
                    <DollarField
                      label="Simulated Transaction Fee ($)"
                      step="0.1"
                      value={plugSimulationGatewayFee}
                      onChange={setPlugSimulationGatewayFee}
                      helpText="Transaction fee deducted after discount."
                    />
                    <DollarField
                      label="Simulated Customer Return Cost ($)"
                      step="0.25"
                      value={plugSimulationReturnCost}
                      onChange={setPlugSimulationReturnCost}
                      helpText="Customer return cost deducted after transaction fee."
                    />
                  </InlineGrid>

                  {(() => {
                    const simWaterfall = computeLeakageWaterfall({
                      salePrice: activeModalProduct.salePrice,
                      baseCosts: activeModalProduct.baseCosts,
                      discountPercent: parseFloat(plugSimulationDiscount) || 0,
                      transactionFee: parseFloat(plugSimulationGatewayFee) || 0,
                      customerReturnCost: parseFloat(plugSimulationReturnCost) || 0,
                    });
                    const simNetProfit = simWaterfall.finalNetProfit;
                    const simMargin = simWaterfall.netMarginPercent;
                    const recoveredPerMonth = (simNetProfit - activeModalProduct.netProfit) * activeModalProduct.monthlyVolume;

                    return (
                      <Box background="bg-surface-success-subdued" padding="400" borderRadius="200">
                        <InlineStack align="space-between" blockAlign="center">
                          <BlockStack gap="050">
                            <Text variant="bodyMd" fontWeight="semibold" tone="success">
                              Simulated Margin: {simMargin.toFixed(1)}% (${simNetProfit.toFixed(2)}/unit)
                            </Text>
                            <Text variant="bodyXs" tone="subdued">
                              Original: {activeModalProduct.netMarginPercent}% (${activeModalProduct.netProfit.toFixed(2)}/unit)
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050" align="end">
                            <Text variant="headingSm" tone="success">
                              +${Math.max(0, Math.round(recoveredPerMonth)).toLocaleString()}/mo
                            </Text>
                            <Text variant="bodyXs" tone="subdued">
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

