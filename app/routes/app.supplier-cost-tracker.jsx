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
  ExportIcon,
  AdjustIcon,
  ShieldCheckMarkIcon,
  EditIcon,
  CheckIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import ListPagination, { usePagination } from "../components/ListPagination";
import DollarField from "../components/DollarField";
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
      query getCatalogForSupplierCosts {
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
            vendor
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
    console.warn("[GraphQL] Could not query Shopify catalog for supplier costs:", err.message);
  }

  // 2. Fetch stored product cost profiles & supplier histories from backend MongoDB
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
    console.warn("[Backend] Could not query MongoDB profiles for supplier costs:", err.message);
  }

  // 3. Fetch Hidden Cost Detector overrides so loaded cost matches Smart Pricing Advisor & Hidden Cost Detector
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

  if (intent === "apply-supplier-cost-updates") {
    try {
      const updatesRaw = formData.get("updates");
      const updates = updatesRaw ? JSON.parse(String(updatesRaw)) : [];
      if (!Array.isArray(updates) || updates.length === 0) {
        return { success: false, error: "No products selected to update." };
      }

      const res = await fetch(`${BACKEND_URL}/api/supplier-costs/apply-bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop, updates }),
      });

      if (res.status === 404) {
        // Fallback if backend process has not restarted yet: use existing /api/profit/product-cost endpoint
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
          console.warn("[Fallback] Could not fetch existing profiles:", err.message);
        }

        let updatedCount = 0;
        for (const item of updates) {
          const existing = existingProfiles.find(
            (p) => p.productId === item.productId && (p.variantId || "") === (item.variantId || "")
          ) || existingProfiles.find((p) => p.productId === item.productId);

          const saveRes = await fetch(`${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              shop,
              productId: item.productId,
              variantId: item.variantId || existing?.variantId || "",
              variantTitle: item.variantTitle || existing?.variantTitle || "",
              title: existing?.title || item.title || "Product",
              sku: existing?.sku || item.sku || "",
              imageUrl: existing?.imageUrl || item.imageUrl || "",
              salePrice: existing?.salePrice ?? item.salePrice ?? 50,
              cogs: Number(parseFloat(item.newCost).toFixed(2)),
              shippingCost: existing?.shippingCost ?? item.shippingCost ?? 0,
              paymentGatewayRate: existing?.paymentGatewayRate ?? 0.029,
              paymentGatewayFixed: existing?.paymentGatewayFixed ?? 0.30,
              adSpendPerUnit: existing?.adSpendPerUnit ?? item.adSpendPerUnit ?? 0,
              discountPerUnit: existing?.discountPerUnit ?? item.discountPerUnit ?? 0,
              returnRate: existing?.returnRate ?? 0.05,
              returnCostPerUnit:
                existing?.returnCostPerUnit ??
                (item.returnLoss !== undefined ? Number((Number(item.returnLoss) / 0.05).toFixed(2)) : 15),
              notes: item.note || existing?.notes || "",
            }),
          });
          if (saveRes.ok) {
            updatedCount += 1;
          }
        }

        if (updatedCount === 0) {
          return {
            success: false,
            error: "Failed to save supplier cost updates to backend.",
          };
        }

        return {
          success: true,
          updatedCount,
          message: `Updated supplier cost for ${updatedCount} product(s) across the entire app.`,
        };
      }

      const json = await res.json();
      if (!res.ok || !json.success) {
        return {
          success: false,
          error: json.error || "Failed to apply supplier cost updates.",
        };
      }

      return {
        success: true,
        updatedCount: json.updatedCount || updates.length,
        message: `Updated supplier cost for ${json.updatedCount || updates.length} product(s) across the entire app.`,
      };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Error saving supplier cost updates.",
      };
    }
  }

  if (intent === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "supplier-costs",
      moduleLabel: "Supplier Cost Tracker",
      title: "Synced catalog & supplier cost tracker",
      description: "Refreshed wholesale cost shifts, vendor tiers, and margin drift.",
      route: "/app/supplier-cost-tracker",
    });
  }

  return { success: false, error: "Invalid action intent" };
};

export default function SupplierCostTrackerPage() {
  const { shopifyProducts = [], mongoProfiles = [], hiddenCostSummary = null } = useLoaderData();
  const navigate = useNavigate();
  const applyFetcher = useFetcher();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Supplier cost tracker synced & refreshed",
    refreshToast: "Supplier Cost Tracker refreshed",
  });
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [applyBanner, setApplyBanner] = useState(null);

  useEffect(() => {
    if (applyFetcher.state === "idle" && applyFetcher.data) {
      if (applyFetcher.data.success) {
        setApplyBanner({
          tone: "success",
          title: applyFetcher.data.message || "Supplier costs updated across all pages.",
        });
        setSimulatedInflationPct("0");
        setCustomInflationValue("0");
        setCustomInflationType("percent");
        setProductInflationOverrides({});
        setSelectedInflationKeys([]);
      } else if (applyFetcher.data.error) {
        setApplyBanner({
          tone: "critical",
          title: applyFetcher.data.error,
        });
      }
    }
  }, [applyFetcher.state, applyFetcher.data]);

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  // Tab State: 0 = Merchant Own Store, 1 = Competitor / Industry Benchmark
  const [selectedTab, setSelectedTab] = useState(0);

  // Inflation Simulator State
  const [simulatedInflationPct, setSimulatedInflationPct] = useState("0");
  const [customInflationType, setCustomInflationType] = useState("percent"); // "percent" | "dollar"
  const [customInflationValue, setCustomInflationValue] = useState("0");
  const [selectedInflationKeys, setSelectedInflationKeys] = useState([]);
  const [tableCheckedKeys, setTableCheckedKeys] = useState([]);
  const [productInflationOverrides, setProductInflationOverrides] = useState({});
  const [selectedVendorFilter, setSelectedVendorFilter] = useState("all");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("all");
  const [searchValue, setSearchValue] = useState("");

  // Modals
  const [activeModalProduct, setActiveModalProduct] = useState(null);

  // Monthly Volume Inline Edit State
  const [volumeOverrides, setVolumeOverrides] = useState({});
  const [editingVolumeProductId, setEditingVolumeProductId] = useState(null);
  const [editingVolumeValue, setEditingVolumeValue] = useState("");

  const handleStartEditVolume = (item) => {
    setEditingVolumeProductId(item.productId);
    setEditingVolumeValue(String(item.monthlyVolume));
  };

  const handleCancelEditVolume = () => {
    setEditingVolumeProductId(null);
    setEditingVolumeValue("");
  };

  const handleSaveEditVolume = (productId) => {
    if (editingVolumeValue.trim() === "") return;
    const parsed = Math.max(0, Math.round(Number(editingVolumeValue)));
    if (Number.isNaN(parsed)) return;
    setVolumeOverrides((prev) => ({
      ...prev,
      [productId]: parsed,
    }));
    setEditingVolumeProductId(null);
    setEditingVolumeValue("");
  };

  const handleResetVolume = (productId) => {
    setVolumeOverrides((prev) => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  };

  // Default demo products based on extracted_doc
  const defaultDemoSupplierData = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        category: "Electronics",
        supplierName: "Shenzhen PowerTech Co.",
        supplierLeadTimeDays: 14,
        minimumOrderQty: 100,
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        previousCost: 18.5,
        currentCost: 22.0,
        shippingCost: 6.5,
        gatewayFee: 2.33,
        adSpendPerUnit: 18.0,
        returnLoss: 0.75,
        monthlyVolume: 260,
        competitorBenchmarkCost: 24.0,
        history: [
          { date: "2026-03-10", cost: 18.5, note: "Spring Bulk Order PO-1049" },
          { date: "2026-09-01", cost: 22.0, note: "Semiconductor & GaN raw material price increase (+18.9%)" },
        ],
      },
      {
        productId: "demo-2",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        category: "Accessories",
        supplierName: "Dongguan Opto Electronics",
        supplierLeadTimeDays: 21,
        minimumOrderQty: 50,
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        previousCost: 22.0,
        currentCost: 28.0,
        shippingCost: 8.5,
        gatewayFee: 1.89,
        adSpendPerUnit: 14.0,
        returnLoss: 1.2,
        monthlyVolume: 80,
        competitorBenchmarkCost: 26.0,
        history: [
          { date: "2026-02-14", cost: 22.0, note: "Initial production batch PO-890" },
          { date: "2026-08-15", cost: 28.0, note: "Aluminum casing and LED chip price revision (+27.3%)" },
        ],
      },
      {
        productId: "demo-3",
        title: "Vegan Leather Desk Mat (Extended XXL)",
        sku: "MAT-XXL",
        category: "Office",
        supplierName: "Hangzhou Craftsmen Ltd.",
        supplierLeadTimeDays: 10,
        minimumOrderQty: 150,
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 34.99,
        previousCost: 11.0,
        currentCost: 12.0,
        shippingCost: 6.2,
        gatewayFee: 1.31,
        adSpendPerUnit: 8.0,
        returnLoss: 0.3,
        monthlyVolume: 120,
        competitorBenchmarkCost: 13.0,
        history: [
          { date: "2026-05-01", cost: 11.0, note: "Volume contract PO-202" },
          { date: "2026-10-10", cost: 12.0, note: "Packaging box and polyurethane cost adjustment (+9.1%)" },
        ],
      },
      {
        productId: "demo-4",
        title: "Anodized Aluminum Laptop Stand",
        sku: "ACC-STND",
        category: "Accessories",
        supplierName: "Suzhou Precision Metals",
        supplierLeadTimeDays: 15,
        minimumOrderQty: 80,
        imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
        salePrice: 49.99,
        previousCost: 18.5,
        currentCost: 18.5,
        shippingCost: 5.5,
        gatewayFee: 1.75,
        adSpendPerUnit: 7.2,
        returnLoss: 0.24,
        monthlyVolume: 155,
        competitorBenchmarkCost: 19.0,
        history: [
          { date: "2026-04-12", cost: 18.5, note: "Annual locked contract PO-310 (Stable price)" },
        ],
      },
      {
        productId: "demo-5",
        title: "Mechanical Ergonomic Split Keyboard",
        sku: "KEY-MECH-01",
        category: "Electronics",
        supplierName: "KeyPro Technology Co.",
        supplierLeadTimeDays: 30,
        minimumOrderQty: 40,
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        previousCost: 38.0,
        currentCost: 42.0,
        shippingCost: 8.5,
        gatewayFee: 4.07,
        adSpendPerUnit: 14.5,
        returnLoss: 0.45,
        monthlyVolume: 140,
        competitorBenchmarkCost: 45.0,
        history: [
          { date: "2026-01-20", cost: 38.0, note: "Master PO-500" },
          { date: "2026-07-22", cost: 42.0, note: "Cherry MX compatible switch cost adjustment (+10.5%)" },
        ],
      },
      {
        productId: "demo-6",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        category: "Accessories",
        supplierName: "Shenzhen Wire & Cable",
        supplierLeadTimeDays: 7,
        minimumOrderQty: 300,
        imageUrl: "",
        salePrice: 24.99,
        previousCost: 7.5,
        currentCost: 6.8,
        shippingCost: 3.8,
        gatewayFee: 1.02,
        adSpendPerUnit: 4.8,
        returnLoss: 0.12,
        monthlyVolume: 200,
        competitorBenchmarkCost: 7.0,
        history: [
          { date: "2026-03-01", cost: 7.5, note: "Initial order PO-110" },
          { date: "2026-09-15", cost: 6.8, note: "Volume tier discount achieved (-9.3% cost reduction!)" },
        ],
      },
    ],
    []
  );

  // Compute Raw Catalog
  const savedProfiles = useMemo(
    () =>
      (mongoProfiles || []).filter(
        (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
      ),
    [mongoProfiles]
  );

  const competitorSaved = useMemo(
    () =>
      savedProfiles.filter(
        (p) =>
          p.hasCompetitorProfile ||
          (Array.isArray(p.competitors) && p.competitors.length > 0) ||
          (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
      ),
    [savedProfiles]
  );

  const competitorEntriesCount = useMemo(
    () =>
      competitorSaved.reduce((sum, sp) => {
        if (Array.isArray(sp.competitors) && sp.competitors.length > 0) {
          return sum + sp.competitors.length;
        }
        return sum + 1;
      }, 0),
    [competitorSaved]
  );

  const { merchantTabCount, competitorTabCount } = useMemo(() => {
    const merchCount =
      savedProfiles.length > 0
        ? savedProfiles.length
        : shopifyProducts.length > 0
          ? shopifyProducts.reduce(
            (sum, p) => sum + (p.variants?.nodes?.length > 0 ? p.variants.nodes.length : 1),
            0
          )
          : defaultDemoSupplierData.length;

    const compCount =
      competitorEntriesCount > 0
        ? competitorEntriesCount
        : savedProfiles.length > 0 || shopifyProducts.length > 0
          ? 0
          : defaultDemoSupplierData.length;

    return { merchantTabCount: merchCount, competitorTabCount: compCount };
  }, [savedProfiles, competitorEntriesCount, shopifyProducts, defaultDemoSupplierData]);

  const tabs = [
    {
      id: "merchant-supplier-tab",
      content: "Merchant Store Supplier Costs",
      accessibilityLabel: "Merchant Supplier Costs",
      badge: String(merchantTabCount),
      panelID: "merchant-supplier-panel",
    },
    {
      id: "competitor-supplier-tab",
      content: "Competitor & Industry Benchmarks",
      accessibilityLabel: "Competitor Benchmarks",
      badge: String(competitorTabCount),
      panelID: "competitor-supplier-panel",
    },
  ];

  const rawCatalog = useMemo(() => {
    const isCompetitor = selectedTab === 1;

    if (isCompetitor) {
      if (competitorSaved.length > 0) {
        return competitorSaved.flatMap((sp, idx) => {
          const compsList =
            Array.isArray(sp.competitors) && sp.competitors.length > 0
              ? sp.competitors
              : sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title)
                ? [{ ...sp.competitor, competitorId: sp.competitor.competitorId || "comp-primary" }]
                : [];

          const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
          const matchedVariant =
            matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
            matchedShopify?.variants?.nodes?.[0];
          const rawVariantTitle = matchedVariant?.title || "";
          const variantTitle =
            sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");

          return compsList.map((comp, cIdx) => {
            const compId = comp.competitorId || `comp-${cIdx + 1}`;
            const salePrice = Number(comp.salePrice ?? sp.salePrice ?? 50);
            const currentCost = Number(comp.cogs ?? comp.competitorBenchmarkCost ?? sp.cogs ?? 15);
            const previousCost = Number(comp.previousCost || (currentCost * 0.92).toFixed(2));
            const shippingCost = Number(comp.shippingCost ?? sp.shippingCost ?? 6);
            const adSpendPerUnit = Number(comp.adSpendPerUnit ?? sp.adSpendPerUnit ?? 10);
            const returnLoss = Number(comp.returnLoss ?? sp.amortizedReturnLoss ?? 0.7);
            const gwRate = Number(comp.paymentGatewayRate ?? 0.029);
            const gwFixed = Number(comp.paymentGatewayFixed ?? 0.3);
            const gatewayFee =
              comp.gatewayFee !== undefined && !isNaN(Number(comp.gatewayFee))
                ? Number(comp.gatewayFee)
                : Number((salePrice > 0 ? salePrice * gwRate + gwFixed : 0).toFixed(2));
            const volume = Number(comp.monthlyVolume || comp.monthlyUnits || sp.monthlyVolume || Math.max(30, Math.round(150 - idx * 15)));

            return {
              productId: `comp-${sp.productId || idx}-${compId}`,
              baseProductId: sp.productId,
              variantId: "",
              variantTitle,
              title: comp.title || `${sp.title || matchedShopify?.title || "Product"} (Competitor)`,
              sku: comp.sku || `COMP-${sp.sku || matchedVariant?.sku || idx + 1}`,
              category: "Competitor Benchmark",
              supplierName: comp.storeName || "Industry OEM / Market Avg",
              supplierLeadTimeDays: 14,
              minimumOrderQty: 50,
              imageUrl: comp.imageUrl || sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
              salePrice,
              previousCost,
              currentCost,
              shippingCost,
              gatewayFee,
              adSpendPerUnit,
              returnLoss,
              monthlyVolume: volume,
              competitorBenchmarkCost: currentCost,
              history: comp.costHistory || [
                { date: "2026-04-01", cost: previousCost, note: "Baseline Benchmark" },
                { date: "2026-09-15", cost: currentCost, note: "Competitor Benchmark COGS" },
              ],
            };
          });
        });
      }

      if (savedProfiles.length > 0 || shopifyProducts.length > 0) {
        return [];
      }

      return defaultDemoSupplierData.map((p) => ({
        ...p,
        productId: `comp-${p.productId}`,
        title: `${p.title} (Industry Benchmark)`,
        supplierName: "Industry OEM / Market Avg",
        currentCost: p.competitorBenchmarkCost || Number((p.currentCost * 1.05).toFixed(2)),
        previousCost: Number((p.previousCost * 1.02).toFixed(2)),
      }));
    }

    let baseList = [];

    if (savedProfiles.length > 0) {
      baseList = savedProfiles.map((sp, idx) => {
        const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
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

        const currentCost = eco.cogs;
        const previousCost = Number(sp.previousCost || (currentCost * 0.88));
        const volume = Number(sp.monthlyVolume || Math.max(30, Math.round(150 - idx * 15)));

        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matchedShopify?.title || "Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          category: "Catalog",
          supplierName: sp.vendor || matchedShopify?.vendor || "Direct Factory",
          supplierLeadTimeDays: 14,
          minimumOrderQty: 50,
          imageUrl: sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
          salePrice: eco.salePrice,
          previousCost,
          currentCost,
          pkgLabor: eco.pkgLabor,
          shippingCost: eco.shippingCost,
          gatewayFee: eco.gatewayFee,
          adSpendPerUnit: eco.adSpendPerUnit,
          discountPerUnit: eco.discountPerUnit,
          returnLoss: eco.returnLoss,
          totalCost: eco.totalCost,
          netProfit: eco.netProfit,
          netMarginPercent: eco.netMarginPercent,
          monthlyVolume: volume,
          competitorBenchmarkCost: Number((currentCost * 1.05).toFixed(2)),
          history: sp.costHistory || [
            { date: "2026-04-01", cost: previousCost, note: "Initial PO" },
            { date: "2026-09-15", cost: currentCost, note: "Updated Unit COGS" },
          ],
        };
      });
    } else if (shopifyProducts.length > 0) {
      baseList = shopifyProducts.flatMap((p, idx) => {
        const variants = p.variants?.nodes?.length > 0 ? p.variants.nodes : [null];
        return variants.map((variant) => {
          const rawVariantTitle = variant?.title || "";
          const variantTitle =
            rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
          const price = parseFloat(variant?.price || "50");
          const currentCost = parseFloat(variant?.inventoryItem?.unitCost?.amount || "18");
          const previousCost = Number((currentCost * 0.88).toFixed(2));
          const gateway = Number(((price * 0.029) + 0.3).toFixed(2));
          const volume = Math.max(40, 180 - idx * 20);

          return {
            productId: p.id,
            variantId: variant?.id || "",
            variantTitle,
            title: p.title,
            sku: variant?.sku || "N/A",
            category: "Shopify Catalog",
            supplierName: p.vendor || "Primary Supplier",
            supplierLeadTimeDays: 15,
            minimumOrderQty: 50,
            imageUrl: variant?.image?.url || p.featuredImage?.url || "",
            salePrice: price,
            previousCost,
            currentCost,
            shippingCost: 6.5,
            gatewayFee: gateway,
            adSpendPerUnit: Number((price * 0.20).toFixed(2)),
            returnLoss: 0.75,
            monthlyVolume: volume,
            competitorBenchmarkCost: Number((currentCost * 1.08).toFixed(2)),
            history: [
              { date: "2026-03-01", cost: previousCost, note: "Initial Contract" },
              { date: "2026-09-01", cost: currentCost, note: "Shopify Unit Cost Sync" },
            ],
          };
        });
      });
    } else {
      baseList = defaultDemoSupplierData;
    }

    return baseList;
  }, [
    selectedTab,
    savedProfiles,
    competitorSaved,
    shopifyProducts,
    defaultDemoSupplierData,
    hiddenCostSummary,
  ]);

  // Apply Inflation Simulation and Math
  const analyzedCatalog = useMemo(() => {
    return rawCatalog.map((item) => {
      const itemKey = item.variantId || item.productId;
      const itemOverride = productInflationOverrides[itemKey];
      const effType = itemOverride ? itemOverride.type : customInflationType;
      const effCustom = itemOverride ? itemOverride.customValue : customInflationValue;
      const effPct = itemOverride ? itemOverride.pct : simulatedInflationPct;
      const itemHasCustom = effCustom.trim() !== "" && !isNaN(parseFloat(effCustom));
      const itemCustomNum = itemHasCustom ? parseFloat(effCustom) : 0;
      const itemSimRate = parseFloat(effPct) || 0;

      const salePrice = Math.max(0.01, item.salePrice);
      const baselinePrevCost = item.previousCost;

      // Current cost after simulated inflation (supports per-product override or store-wide)
      let effectiveCurrentCost = item.currentCost;
      if (itemHasCustom) {
        if (effType === "dollar") {
          effectiveCurrentCost = Math.max(0, Number(itemCustomNum.toFixed(2)));
        } else {
          effectiveCurrentCost = Math.max(0, Number((item.currentCost * (1 + itemCustomNum / 100)).toFixed(2)));
        }
      } else if (itemSimRate !== 0) {
        effectiveCurrentCost = Math.max(0, Number((item.currentCost * (1 + itemSimRate / 100)).toFixed(2)));
      }

      const pkgLabor = Number(item.pkgLabor ?? 0);
      const shippingCost = Number(item.shippingCost ?? 0);
      const gatewayFee = item.gatewayFee !== undefined ? Number(item.gatewayFee) : Number(((salePrice * 0.029) + 0.3).toFixed(2));
      const adSpendPerUnit = Number(item.adSpendPerUnit ?? 0);
      const discountPerUnit = Number(item.discountPerUnit ?? 0);
      const returnLoss = Number(item.returnLoss ?? 0);
      const baseMonthlyVolume = Number.isFinite(item.monthlyVolume) ? item.monthlyVolume : 100;
      const hasVolumeOverride = Object.prototype.hasOwnProperty.call(volumeOverrides, item.productId);
      const monthlyVolume = hasVolumeOverride ? volumeOverrides[item.productId] : baseMonthlyVolume;

      // Cost Differences
      const costDiff = Number((effectiveCurrentCost - baselinePrevCost).toFixed(2));
      const costChangePercent = baselinePrevCost > 0 ? Number(((costDiff / baselinePrevCost) * 100).toFixed(1)) : 0;

      // Baseline Loaded Cost & Net Profit
      const prevLoadedCost = Number((baselinePrevCost + pkgLabor + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2));
      const prevNetProfit = Number((salePrice - prevLoadedCost).toFixed(2));
      const prevNetMargin = salePrice > 0 ? Number(((prevNetProfit / salePrice) * 100).toFixed(1)) : 0;

      // Current Loaded Cost & Net Profit
      const isBaselineCogs = effectiveCurrentCost === item.currentCost;
      const currentLoadedCost =
        isBaselineCogs && item.totalCost !== undefined
          ? item.totalCost
          : Number((effectiveCurrentCost + pkgLabor + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + returnLoss).toFixed(2));
      const currentNetProfit =
        isBaselineCogs && item.netProfit !== undefined
          ? item.netProfit
          : Number((salePrice - currentLoadedCost).toFixed(2));
      const currentNetMargin =
        isBaselineCogs && item.netMarginPercent !== undefined
          ? item.netMarginPercent
          : salePrice > 0
            ? Number(((currentNetProfit / salePrice) * 100).toFixed(1))
            : 0;

      // Margin Drift & Profit Erosion
      const profitErodedPerUnit = Number((prevNetProfit - currentNetProfit).toFixed(2));
      const marginDriftPoints = Number((prevNetMargin - currentNetMargin).toFixed(1));
      const profitErosionPercent = prevNetProfit > 0 ? Math.min(999, Number(((profitErodedPerUnit / prevNetProfit) * 100).toFixed(1))) : 100;
      const monthlyProfitImpact = Number((profitErodedPerUnit * monthlyVolume).toFixed(2));

      // Compensated Selling Price (to restore baseline net margin %)
      const targetMarginRate = prevNetMargin > 0 ? prevNetMargin / 100 : 0.20;
      const gatewayRate = 0.029;
      const gatewayFixed = 0.30;
      const fixedOverheadWithoutGatewayRate = effectiveCurrentCost + pkgLabor + shippingCost + gatewayFixed + adSpendPerUnit + discountPerUnit + returnLoss;
      const denominator = 1 - gatewayRate - targetMarginRate;
      let suggestedCompensatedPrice = salePrice;
      if (denominator > 0.05) {
        suggestedCompensatedPrice = Number((fixedOverheadWithoutGatewayRate / denominator).toFixed(2));
      } else {
        suggestedCompensatedPrice = Number((salePrice + costDiff).toFixed(2));
      }
      const suggestedPriceHike = Number((suggestedCompensatedPrice - salePrice).toFixed(2));

      // Status Classification
      let status = "STABLE";
      let statusLabel = "Stable / Protected";
      let statusTone = "success";
      let recommendation = "Supplier cost is stable. Margin intact.";

      if (costDiff > 0) {
        if (costChangePercent > 12 || currentNetProfit <= 0 || currentNetMargin < 5) {
          status = "CRITICAL_INFLATION";
          statusLabel = currentNetProfit <= 0 ? "Outright Cash Loss" : "Critical Margin Squeeze";
          statusTone = "critical";
          recommendation = `Cost spiked +${costChangePercent}%! Erases ${profitErosionPercent}% of net profit. Renegotiate MOQ or raise price to $${suggestedCompensatedPrice}.`;
        } else if (costChangePercent > 3 || currentNetMargin < 15) {
          status = "MODERATE_HIKE";
          statusLabel = "Moderate Cost Hike";
          statusTone = "warning";
          recommendation = `Cost increased +$${costDiff} (+${costChangePercent}%). Margin compressed by ${marginDriftPoints} pts.`;
        }
      } else if (costDiff < 0) {
        status = "COST_REDUCED";
        statusLabel = "Cost Savings Achieved";
        statusTone = "success";
        recommendation = `Unit COGS dropped by ${Math.abs(costChangePercent)}%! Margin expanded by +${Math.abs(marginDriftPoints)} pts.`;
      }

      return {
        ...item,
        monthlyVolume,
        baseMonthlyVolume,
        hasVolumeOverride,
        currentCost: effectiveCurrentCost,
        previousCost: baselinePrevCost,
        costDiff,
        costChangePercent,
        prevLoadedCost,
        prevNetProfit,
        prevNetMargin,
        currentLoadedCost,
        currentNetProfit,
        currentNetMargin,
        profitErodedPerUnit,
        marginDriftPoints,
        profitErosionPercent,
        monthlyProfitImpact,
        suggestedCompensatedPrice,
        suggestedPriceHike,
        status,
        statusLabel,
        statusTone,
        recommendation,
      };
    });
  }, [rawCatalog, simulatedInflationPct, customInflationType, customInflationValue, productInflationOverrides, volumeOverrides]);

  // Aggregate Portfolio KPIs
  const portfolioSummary = useMemo(() => {
    let baselineTotalCogs = 0;
    let currentTotalCogs = 0;
    let baselineTotalProfit = 0;
    let currentTotalProfit = 0;
    let stableCount = 0;
    let moderateCount = 0;
    let criticalCount = 0;

    analyzedCatalog.forEach((item) => {
      const vol = Number.isFinite(item.monthlyVolume) ? item.monthlyVolume : 100;
      baselineTotalCogs += item.previousCost * vol;
      currentTotalCogs += item.currentCost * vol;
      baselineTotalProfit += item.prevNetProfit * vol;
      currentTotalProfit += item.currentNetProfit * vol;

      if (item.status === "CRITICAL_INFLATION") criticalCount++;
      else if (item.status === "MODERATE_HIKE") moderateCount++;
      else stableCount++;
    });

    const totalCogsDiff = currentTotalCogs - baselineTotalCogs;
    const overallCogsInflationPercent = baselineTotalCogs > 0 ? (totalCogsDiff / baselineTotalCogs) * 100 : 0;
    const totalProfitLost = Math.max(0, baselineTotalProfit - currentTotalProfit);
    const overallMarginDrift = baselineTotalProfit > 0 ? (totalProfitLost / baselineTotalProfit) * 100 : 0;

    return {
      baselineTotalCogs,
      currentTotalCogs,
      totalCogsDiff,
      overallCogsInflationPercent,
      baselineTotalProfit,
      currentTotalProfit,
      totalProfitLost,
      overallMarginDrift,
      stableCount,
      moderateCount,
      criticalCount,
      totalCount: analyzedCatalog.length,
    };
  }, [analyzedCatalog]);

  // Filtered List
  const filteredCatalog = useMemo(() => {
    return analyzedCatalog.filter((item) => {
      const matchesSearch =
        item.title.toLowerCase().includes(searchValue.toLowerCase()) ||
        item.sku.toLowerCase().includes(searchValue.toLowerCase()) ||
        item.supplierName.toLowerCase().includes(searchValue.toLowerCase());

      const matchesVendor = selectedVendorFilter === "all" || item.supplierName === selectedVendorFilter;
      const matchesStatus = selectedStatusFilter === "all" || item.status === selectedStatusFilter;
      const matchesTarget =
        selectedInflationKeys.length === 0 ||
        selectedInflationKeys.includes(item.variantId || item.productId);

      return matchesSearch && matchesVendor && matchesStatus && matchesTarget;
    });
  }, [analyzedCatalog, searchValue, selectedVendorFilter, selectedStatusFilter, selectedInflationKeys]);

  const {
    page: catalogPage,
    setPage: setCatalogPage,
    totalPages: catalogTotalPages,
    paginatedItems: paginatedCatalog,
    totalItems: catalogTotalItems,
  } = usePagination(filteredCatalog);

  // Vendor options for filter
  const vendorOptions = useMemo(() => {
    const vendors = Array.from(new Set(analyzedCatalog.map((item) => item.supplierName)));
    return [
      { label: "All Suppliers", value: "all" },
      ...vendors.map((v) => ({ label: v, value: v })),
    ];
  }, [analyzedCatalog]);

  return (
    <Page
      title="Supplier Cost Tracker"
      subtitle="Track changes in supplier and product wholesale costs, audit historical price shifts, catch silent margin drift, and renegotiate vendor tiers."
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
          content: "Export Supplier Audit CSV",
          icon: ExportIcon,
          onAction: () => {
            const csvRows = [
              ["Product", "SKU", "Supplier", "Monthly Volume", "Previous Cost", "Current Cost", "Cost Change %", "Current Net Margin %", "Margin Drift Pts", "Monthly Impact ($)", "Status", "Suggested Compensated Price"],
              ...analyzedCatalog.map((item) => [
                `"${item.title.replace(/"/g, '""')}"`,
                item.sku,
                `"${item.supplierName.replace(/"/g, '""')}"`,
                item.monthlyVolume,
                item.previousCost.toFixed(2),
                item.currentCost.toFixed(2),
                `${item.costChangePercent}%`,
                `${item.currentNetMargin}%`,
                `${item.marginDriftPoints} pts`,
                item.monthlyProfitImpact.toFixed(2),
                item.status,
                item.suggestedCompensatedPrice.toFixed(2),
              ]),
            ];
            const blob = new Blob([csvRows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `MarginPilot-Supplier-Cost-Audit-${new Date().toISOString().split("T")[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          },
        },
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Supplier Cost Tracker..."
          description="Auditing wholesale COGS revisions, vendor drift, and inflation impact."
        />
      ) : (
        <>
          <BlockStack gap="400">
            {/* Top 4 KPI Metrics */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Tracked Monthly COGS Pool
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold">
                    ${portfolioSummary.currentTotalCogs.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <InlineStack gap="100" align="start">
                    <Text
                      as="span"
                      variant="bodySm"
                      tone={portfolioSummary.totalCogsDiff > 0 ? "critical" : "success"}
                      fontWeight="semibold"
                    >
                      {portfolioSummary.totalCogsDiff >= 0 ? `+$${portfolioSummary.totalCogsDiff.toLocaleString()}` : `-$${Math.abs(portfolioSummary.totalCogsDiff).toLocaleString()}`} ({portfolioSummary.overallCogsInflationPercent >= 0 ? `+${portfolioSummary.overallCogsInflationPercent}%` : `${portfolioSummary.overallCogsInflationPercent}%`})
                    </Text>
                  </InlineStack>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Silent Margin Drift Loss
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.totalProfitLost > 0 ? "critical" : "success"}>
                    -${portfolioSummary.totalProfitLost.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone="critical" fontWeight="semibold">
                    {portfolioSummary.overallMarginDrift.toFixed(1)}% Net Profit Eroded
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Catalog Inflation Status
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.criticalCount > 0 ? "critical" : "success"}>
                    {portfolioSummary.criticalCount} Critical Hike{portfolioSummary.criticalCount === 1 ? "" : "s"}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    {portfolioSummary.moderateCount} moderate • {portfolioSummary.stableCount} stable
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Suppliers Requiring Action
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone={portfolioSummary.criticalCount + portfolioSummary.moderateCount > 0 ? "caution" : "success"}>
                    {portfolioSummary.criticalCount + portfolioSummary.moderateCount} SKUs
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    Trigger renegotiation or price increase
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Inflation Simulation Toolbar */}
            <Card>
              {(() => {
                const targetKeys = selectedInflationKeys.length > 0 ? selectedInflationKeys : tableCheckedKeys;
                const isAllSelected = targetKeys.length === 0;
                const firstOverride = !isAllSelected ? productInflationOverrides[targetKeys[0]] : null;
                const currentPct = isAllSelected ? simulatedInflationPct : (firstOverride?.pct ?? simulatedInflationPct);
                const currentType = isAllSelected ? customInflationType : (firstOverride?.type ?? "percent");
                const currentCustom = isAllSelected ? customInflationValue : (firstOverride?.customValue ?? "");
                const hasAnyProductOverride = Object.keys(productInflationOverrides).length > 0;

                const handleSelectPreset = (pct) => {
                  if (isAllSelected) {
                    setCustomInflationValue("");
                    setCustomInflationType("percent");
                    setSimulatedInflationPct(pct);
                    setProductInflationOverrides({});
                  } else {
                    setProductInflationOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          pct,
                          type: "percent",
                          customValue: "",
                        };
                      });
                      return next;
                    });
                  }
                };

                const handleCustomValChange = (val) => {
                  if (val !== "") {
                    const num = Number(val);
                    if (Number.isNaN(num) || num < 0) return;
                    if (currentType === "percent" && num > 100) return;
                  }
                  if (isAllSelected) {
                    setCustomInflationValue(val);
                    setProductInflationOverrides({});
                  } else {
                    setProductInflationOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          pct: currentPct,
                          type: currentType,
                          customValue: val,
                        };
                      });
                      return next;
                    });
                  }
                };

                const handleCustomTypeChange = (typeVal) => {
                  let nextCustom = typeVal === currentType
                    ? currentCustom
                    : typeVal === "percent"
                      ? "0"
                      : "";
                  if (typeVal === "percent" && nextCustom !== "") {
                    const num = Number(nextCustom);
                    if (!Number.isNaN(num) && num > 100) {
                      nextCustom = "100";
                    }
                  }
                  if (isAllSelected) {
                    setCustomInflationType(typeVal);
                    setSimulatedInflationPct("0");
                    setCustomInflationValue(nextCustom);
                    setProductInflationOverrides({});
                  } else {
                    setProductInflationOverrides((prev) => {
                      const next = { ...prev };
                      targetKeys.forEach((key) => {
                        next[key] = {
                          pct: "0",
                          type: typeVal,
                          customValue: nextCustom,
                        };
                      });
                      return next;
                    });
                  }
                };

                const handleApplyCustomHike = () => {
                  const targetItems = isAllSelected
                    ? analyzedCatalog
                    : analyzedCatalog.filter((item) =>
                      targetKeys.includes(item.variantId || item.productId)
                    );

                  if (targetItems.length === 0) return;

                  const updates = targetItems.map((item) => {
                    const itemKey = item.variantId || item.productId;
                    const itemOverride = productInflationOverrides[itemKey];
                    const effType = itemOverride ? itemOverride.type : customInflationType;
                    const effCustom = itemOverride ? itemOverride.customValue : customInflationValue;
                    const effPct = itemOverride ? itemOverride.pct : simulatedInflationPct;
                    const noteLabel = effCustom && String(effCustom).trim() !== ""
                      ? effType === "dollar"
                        ? `Set Supplier COGS to $${Number(effCustom).toFixed(2)}`
                        : `Applied a ${effCustom}% supplier cost increase`
                      : `Applied a ${effPct}% supplier cost increase`;

                    return {
                      productId: item.productId,
                      variantId: item.variantId || "",
                      variantTitle: item.variantTitle || "",
                      title: item.title,
                      sku: item.sku || "",
                      imageUrl: item.imageUrl || "",
                      supplierName: item.supplierName || "",
                      salePrice: item.salePrice,
                      shippingCost: item.shippingCost,
                      adSpendPerUnit: item.adSpendPerUnit,
                      discountPerUnit: item.discountPerUnit,
                      returnLoss: item.returnLoss,
                      previousCost: item.previousCost,
                      newCost: item.currentCost,
                      note: noteLabel,
                    };
                  });

                  applyFetcher.submit(
                    {
                      intent: "apply-supplier-cost-updates",
                      updates: JSON.stringify(updates),
                    },
                    { method: "post" }
                  );
                };

                return (
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <InlineStack gap="200" blockAlign="center">
                        <Icon source={AdjustIcon} tone="base" />
                        <Text as="h3" variant="headingMd" fontWeight="bold">
                          Simulate Supplier Wholesale Cost Inflation
                        </Text>
                      </InlineStack>
                      {(simulatedInflationPct !== "0" ||
                        (customInflationType !== "percent" || (customInflationValue !== "" && customInflationValue !== "0")) ||
                        hasAnyProductOverride) && (
                          <Button
                            size="slim"
                            onClick={() => {
                              setSimulatedInflationPct("0");
                              setCustomInflationValue("0");
                              setCustomInflationType("percent");
                              setProductInflationOverrides({});
                              setSelectedInflationKeys([]);
                              setTableCheckedKeys([]);
                            }}
                          >
                            Reset Simulation
                          </Button>
                        )}
                    </InlineStack>

                    <Text as="p" variant="bodySm" tone="subdued">
                      Percentage changes start at 0%. Enter a percentage increase from current Supplier COGS, or choose Set Supplier COGS to enter an exact dollar cost. Apply the change to all products or selected products.
                    </Text>

                    {(() => {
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

                      const toggleInflationGroup = (memberKeys) => {
                        setTableCheckedKeys([]);
                        setCatalogPage(1);
                        setSelectedInflationKeys((prev) => {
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
                        <InlineStack gap="200" blockAlign="center" wrap>
                          <Text as="span" variant="bodySm" fontWeight="semibold">Apply Cost Hike To:</Text>
                          <Button
                            size="slim"
                            variant={isAllSelected ? "primary" : "secondary"}
                            onClick={() => {
                              setSelectedInflationKeys([]);
                              setTableCheckedKeys([]);
                              setCatalogPage(1);
                            }}
                          >
                            All Products ({uniqueProductButtons.length})
                          </Button>
                          {uniqueProductButtons.map((group) => {
                            const isPicked = group.memberKeys.some((k) => selectedInflationKeys.includes(k));
                            return (
                              <Button
                                key={group.groupKey}
                                size="slim"
                                variant={isPicked ? "primary" : "secondary"}
                                pressed={isPicked}
                                onClick={() => toggleInflationGroup(group.memberKeys)}
                              >
                                {group.title}
                                {group.variantTitle ? ` (${group.variantTitle})` : ""}
                              </Button>
                            );
                          })}
                        </InlineStack>
                      );
                    })()}

                    <InlineStack gap="200" blockAlign="center" wrap>
                      <Text as="span" variant="bodySm" fontWeight="semibold">Quick Presets:</Text>
                      {["0", "5", "10", "15", "20", "25"].map((pct) => (
                        <Button
                          key={pct}
                          size="slim"
                          variant={
                            (currentCustom.trim() === "" ||
                              (currentType === "percent" && currentCustom === "0")) &&
                              currentPct === pct
                              ? "primary"
                              : "secondary"
                          }
                          onClick={() => handleSelectPreset(pct)}
                        >
                          {pct === "0" ? "Current Baseline (0%)" : `+${pct}% Cost Hike`}
                        </Button>
                      ))}
                    </InlineStack>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleApplyCustomHike();
                      }}
                    >
                      <InlineStack gap="200" blockAlign="center" wrap>
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          {currentType === "dollar" ? "Set Supplier COGS:" : "Custom Hike:"}
                        </Text>
                        <Box minWidth={mdUp ? "150px" : "100%"} maxWidth={mdUp ? "150px" : "100%"}>
                          <DollarField
                            label={currentType === "dollar" ? "Supplier COGS" : "Inflation Percentage"}
                            labelHidden
                            min={0}
                            max={currentType === "percent" ? 100 : 100000}
                            step={currentType === "percent" ? "1" : "0.01"}
                            value={currentCustom}
                            onChange={handleCustomValChange}
                            prefix={currentType === "dollar" ? "$" : undefined}
                            suffix={currentType === "percent" ? "%" : undefined}
                            placeholder={currentType === "dollar" ? "Enter actual COGS" : "0"}
                            autoComplete="off"
                            clearButton
                            onClearButtonClick={() => handleCustomValChange("")}
                          />
                        </Box>
                        <Box minWidth={mdUp ? "150px" : "100%"} maxWidth={mdUp ? "150px" : "100%"}>
                          <Select
                            label="Type"
                            labelHidden
                            options={[
                              { label: "% Increase", value: "percent" },
                              { label: "$ Set Supplier COGS", value: "dollar" },
                            ]}
                            value={currentType}
                            onChange={handleCustomTypeChange}
                          />
                        </Box>
                        <Button
                          variant="primary"
                          size="slim"
                          submit
                          loading={applyFetcher.state !== "idle"}
                        >
                          Apply
                        </Button>
                      </InlineStack>
                    </form>

                    {applyBanner && (
                      <Banner
                        title={applyBanner.title}
                        tone={applyBanner.tone}
                        onDismiss={() => setApplyBanner(null)}
                      />
                    )}

                    {/* Catalog Cost Health Bar */}
                    <Box paddingBlockStart="200">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="span" variant="bodySm" fontWeight="semibold">Catalog Supplier Cost Health Breakdown:</Text>
                        <InlineStack gap="300">
                          <Text as="span" variant="bodySm" tone="success">● Stable: {portfolioSummary.stableCount}</Text>
                          <Text as="span" variant="bodySm" tone="caution">● Moderate Hike: {portfolioSummary.moderateCount}</Text>
                          <Text as="span" variant="bodySm" tone="critical">● Critical Margin Squeeze: {portfolioSummary.criticalCount}</Text>
                        </InlineStack>
                      </InlineStack>
                      <Box paddingBlockStart="100">
                        <ProgressBar
                          progress={Math.round((portfolioSummary.stableCount / portfolioSummary.totalCount) * 100)}
                          tone={portfolioSummary.criticalCount > 0 ? "critical" : "primary"}
                          size="small"
                        />
                      </Box>
                    </Box>
                  </BlockStack>
                );
              })()}
            </Card>

            {/* Critical Cost Hike Banner */}
            {portfolioSummary.criticalCount > 0 && (
              <Banner
                title={`Alert: ${portfolioSummary.criticalCount} Product${portfolioSummary.criticalCount > 1 ? "s" : ""} experiencing severe supplier cost creep!`}
                status="critical"
              >
                <p>
                  Recent vendor price hikes have eroded baseline net margins below safe thresholds (sub-5% or outright negative cash flow).
                  Fixed overhead costs do not adjust when suppliers increase prices. Use the <strong>Compensated Price</strong> recommendation or renegotiate MOQ volume tiers immediately.
                </p>
              </Banner>
            )}

            {/* Dual-Tab Navigation: Merchant vs Competitor */}
            <Card padding="0">
              <Tabs
                tabs={tabs}
                selected={selectedTab}
                onSelect={(tabIndex) => {
                  setSelectedTab(tabIndex);
                  setSelectedVendorFilter("all");
                }}
                fitted
              />
            </Card>

            {/* Filter and Search Bar */}
            <Card>
              <BlockStack gap="300">
                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                  <TextField
                    label="Search Products, SKUs, or Vendors"
                    value={searchValue}
                    onChange={(val) => setSearchValue(val)}
                    placeholder="Search..."
                    prefix={<Icon source={SearchIcon} />}
                    autoComplete="off"
                    clearButton
                    onClearButtonClick={() => setSearchValue("")}
                  />
                  <Select
                    label="Filter by Supplier"
                    options={vendorOptions}
                    value={selectedVendorFilter}
                    onChange={(val) => setSelectedVendorFilter(val)}
                  />
                  <Select
                    label="Filter by Cost Health"
                    options={[
                      { label: "All Health Statuses", value: "all" },
                      { label: "Stable / Optimal", value: "STABLE" },
                      { label: "Moderate Hike", value: "MODERATE_HIKE" },
                      { label: "Critical Margin Squeeze", value: "CRITICAL_INFLATION" },
                    ]}
                    value={selectedStatusFilter}
                    onChange={(val) => setSelectedStatusFilter(val)}
                  />
                </InlineGrid>

                {/* IndexTable / Mobile Cards */}
                {mdUp ? (
                  <IndexTable
                    resourceName={{ singular: "product", plural: "products" }}
                    itemCount={catalogTotalItems}
                    selectedItemsCount={
                      tableCheckedKeys.length === filteredCatalog.length && filteredCatalog.length > 0
                        ? "All"
                        : tableCheckedKeys.length
                    }
                    onSelectionChange={(selectionType, toggleType, selection) => {
                      const allKeys = filteredCatalog.map((item) => item.variantId || item.productId);
                      if (selectionType === "all" || selectionType === "page") {
                        setTableCheckedKeys(toggleType ? allKeys : []);
                      } else if (selectionType === "single") {
                        setTableCheckedKeys((prev) =>
                          prev.includes(selection) ? prev.filter((k) => k !== selection) : [...prev, selection]
                        );
                      } else if (selectionType === "multi") {
                        setTableCheckedKeys(Array.isArray(selection) ? selection : []);
                      }
                    }}
                    headings={[
                      { title: "Product & Vendor" },
                      { title: "Monthly Volume" },
                      { title: "Supplier Cost Shift" },
                      { title: "Retail & Loaded Cost" },
                      { title: "Net Margin Impact" },
                      { title: "Compensated Price" },
                      { title: "Status" },
                      { title: "Actions" },
                    ]}
                    selectable={true}
                  >
                    {paginatedCatalog.map((item, index) => {
                      const rowKey = item.variantId || item.productId;
                      return (
                        <IndexTable.Row
                          id={rowKey}
                          key={rowKey}
                          position={index}
                          selected={tableCheckedKeys.includes(rowKey)}
                        >
                          {/* Product & Vendor */}
                          <IndexTable.Cell>
                            <InlineStack gap="300" blockAlign="center" wrap={false}>
                              <Thumbnail
                                source={item.imageUrl || ProductIcon}
                                alt={item.title}
                                size="small"
                              />
                              <BlockStack gap="050">
                                <InlineStack gap="150" blockAlign="center" wrap>
                                  <Text as="span" variant="bodyMd" fontWeight="bold">
                                    {item.title}
                                  </Text>
                                  {item.variantTitle && (
                                    <Badge tone="attention" size="small">
                                      {item.variantTitle}
                                    </Badge>
                                  )}
                                </InlineStack>
                                <Text as="span" variant="bodySm" tone="subdued">
                                  SKU: {item.sku} • {item.supplierName} (MOQ: {item.minimumOrderQty})
                                </Text>
                              </BlockStack>
                            </InlineStack>
                          </IndexTable.Cell>

                          {/* Monthly Volume */}
                          <IndexTable.Cell>
                            {editingVolumeProductId === item.productId ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleSaveEditVolume(item.productId);
                                }}
                              >
                                <InlineStack gap="150" blockAlign="center" wrap={false}>
                                  <Box minWidth="96px" maxWidth="96px">
                                    <TextField
                                      label="Monthly Volume"
                                      labelHidden
                                      type="number"
                                      min={0}
                                      step="1"
                                      value={editingVolumeValue}
                                      onChange={setEditingVolumeValue}
                                      autoComplete="off"
                                    />
                                  </Box>
                                  <Button
                                    size="slim"
                                    variant="primary"
                                    icon={CheckIcon}
                                    submit
                                    accessibilityLabel={`Save monthly volume for ${item.title}`}
                                  >
                                    Save
                                  </Button>
                                  <Button
                                    size="slim"
                                    onClick={handleCancelEditVolume}
                                  >
                                    Cancel
                                  </Button>
                                </InlineStack>
                              </form>
                            ) : (
                              <BlockStack gap="050">
                                <InlineStack gap="150" blockAlign="center" wrap={false}>
                                  <Text as="span" variant="bodyMd" fontWeight="semibold">
                                    {item.monthlyVolume.toLocaleString()} units/mo
                                  </Text>
                                  <Button
                                    size="micro"
                                    variant="plain"
                                    icon={EditIcon}
                                    accessibilityLabel={`Edit monthly volume for ${item.title}`}
                                    onClick={() => handleStartEditVolume(item)}
                                  />
                                </InlineStack>
                                {item.hasVolumeOverride && (
                                  <InlineStack gap="150" blockAlign="center">
                                    <Badge tone="attention" size="small">Edited</Badge>
                                    <Text as="span" variant="bodyXs" tone="subdued">
                                      was {item.baseMonthlyVolume.toLocaleString()}
                                    </Text>
                                    <Button
                                      size="micro"
                                      variant="plain"
                                      tone="critical"
                                      onClick={() => handleResetVolume(item.productId)}
                                    >
                                      Reset
                                    </Button>
                                  </InlineStack>
                                )}
                                <Text
                                  as="span"
                                  variant="bodySm"
                                  tone={item.monthlyProfitImpact > 0 ? "critical" : item.monthlyProfitImpact < 0 ? "success" : "subdued"}
                                >
                                  {item.monthlyProfitImpact > 0
                                    ? `-$${Math.round(item.monthlyProfitImpact).toLocaleString()}/mo impact`
                                    : item.monthlyProfitImpact < 0
                                      ? `+$${Math.abs(Math.round(item.monthlyProfitImpact)).toLocaleString()}/mo saved`
                                      : "Neutral ($0/mo)"}
                                </Text>
                              </BlockStack>
                            )}
                          </IndexTable.Cell>

                          {/* Supplier Cost Shift */}
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <InlineStack gap="100">
                                <Text as="span" variant="bodySm" tone="subdued" textDecorationLine="line-through">
                                  ${item.previousCost.toFixed(2)}
                                </Text>
                                <Text as="span" variant="bodySm" fontWeight="bold">
                                  → ${item.currentCost.toFixed(2)}
                                </Text>
                              </InlineStack>
                              <Text
                                as="span"
                                variant="bodySm"
                                tone={item.costDiff > 0 ? "critical" : item.costDiff < 0 ? "success" : "subdued"}
                                fontWeight="semibold"
                              >
                                {item.costDiff >= 0 ? `+$${item.costDiff.toFixed(2)}` : `-$${Math.abs(item.costDiff).toFixed(2)}`} ({item.costChangePercent >= 0 ? `+${item.costChangePercent}%` : `${item.costChangePercent}%`})
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          {/* Retail & Loaded Cost */}
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="semibold">
                                Retail: ${item.salePrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Loaded Cost: ${item.currentLoadedCost.toFixed(2)}
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          {/* Net Margin Impact */}
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="bold" tone={item.currentNetProfit > 0 ? (item.currentNetMargin > 15 ? "success" : "caution") : "critical"}>
                                ${item.currentNetProfit.toFixed(2)} ({item.currentNetMargin}%)
                              </Text>
                              <Text as="span" variant="bodySm" tone="critical">
                                Drift: -{item.marginDriftPoints} pts (-{item.profitErosionPercent}%)
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          {/* Compensated Price */}
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyMd" fontWeight="bold" tone="primary">
                                ${item.suggestedCompensatedPrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Raise +${item.suggestedPriceHike.toFixed(2)} to protect margin
                              </Text>
                            </BlockStack>
                          </IndexTable.Cell>

                          {/* Status Badge */}
                          <IndexTable.Cell>
                            <Badge tone={item.statusTone}>
                              {item.statusLabel}
                            </Badge>
                          </IndexTable.Cell>

                          {/* Actions */}
                          <IndexTable.Cell>
                            <InlineStack gap="150" wrap={false}>
                              <Button
                                size="slim"
                                onClick={() => setActiveModalProduct(item)}
                              >
                                Cost Waterfall
                              </Button>
                              <Button
                                size="slim"
                                icon={ShieldCheckMarkIcon}
                                onClick={() => navigate("/app/smart-pricing-advisor")}
                              >
                                Advisor
                              </Button>
                            </InlineStack>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      );
                    })}
                  </IndexTable>
                ) : filteredCatalog.length > 0 ? (
                  <BlockStack gap="300">
                    {paginatedCatalog.map((item) => {
                      const rowKey = item.variantId || item.productId;
                      const isChecked = tableCheckedKeys.includes(rowKey);
                      return (
                      <Box
                        key={`sct-mobile-${rowKey}`}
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
                                label={`Select ${item.title}`}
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
                              <Thumbnail
                                source={item.imageUrl || ProductIcon}
                                alt={item.title}
                                size="small"
                              />
                              <BlockStack gap="050">
                                <Text as="span" variant="bodyMd" fontWeight="bold">
                                  {item.title}
                                </Text>
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  SKU: {item.sku} &bull; {item.supplierName} (MOQ: {item.minimumOrderQty})
                                </Text>
                              </BlockStack>
                            </InlineStack>
                            <Badge tone={item.statusTone}>
                              {item.statusLabel}
                            </Badge>
                          </InlineStack>

                          {item.variantTitle && (
                            <InlineStack gap="100" wrap>
                              <Badge tone="attention" size="small">
                                {item.variantTitle}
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
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  Net Margin Impact
                                </Text>
                                <Text
                                  as="span"
                                  variant="bodyMd"
                                  fontWeight="bold"
                                  tone={item.currentNetProfit > 0 ? (item.currentNetMargin > 15 ? "success" : "caution") : "critical"}
                                >
                                  ${item.currentNetProfit.toFixed(2)} ({item.currentNetMargin}%)
                                </Text>
                                <Text as="span" variant="bodyXs" tone="critical">
                                  Drift: -{item.marginDriftPoints} pts (-{item.profitErosionPercent}%)
                                </Text>
                              </BlockStack>
                              <BlockStack gap="050">
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  Compensated Price
                                </Text>
                                <Text as="span" variant="bodyMd" fontWeight="bold" tone="primary">
                                  ${item.suggestedCompensatedPrice.toFixed(2)}
                                </Text>
                                <Text as="span" variant="bodyXs" tone="subdued">
                                  Raise +${item.suggestedPriceHike.toFixed(2)}
                                </Text>
                              </BlockStack>
                            </InlineGrid>
                          </Box>

                          <InlineGrid columns={2} gap="200">
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">
                                Supplier Cost Shift
                              </Text>
                              <InlineStack gap="100" wrap>
                                <Text as="span" variant="bodySm" tone="subdued" textDecorationLine="line-through">
                                  ${item.previousCost.toFixed(2)}
                                </Text>
                                <Text as="span" variant="bodySm" fontWeight="bold">
                                  → ${item.currentCost.toFixed(2)}
                                </Text>
                              </InlineStack>
                              <Text
                                as="span"
                                variant="bodyXs"
                                tone={item.costDiff > 0 ? "critical" : item.costDiff < 0 ? "success" : "subdued"}
                                fontWeight="semibold"
                              >
                                {item.costDiff >= 0 ? `+$${item.costDiff.toFixed(2)}` : `-$${Math.abs(item.costDiff).toFixed(2)}`} ({item.costChangePercent >= 0 ? `+${item.costChangePercent}%` : `${item.costChangePercent}%`})
                              </Text>
                            </BlockStack>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodyXs" tone="subdued">
                                Retail &amp; Loaded Cost
                              </Text>
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                Retail: ${item.salePrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodyXs" tone="subdued">
                                Loaded Cost: ${item.currentLoadedCost.toFixed(2)}
                              </Text>
                            </BlockStack>
                          </InlineGrid>

                          <BlockStack gap="050">
                            <Text as="span" variant="bodyXs" tone="subdued">
                              Monthly Volume
                            </Text>
                            {editingVolumeProductId === item.productId ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleSaveEditVolume(item.productId);
                                }}
                              >
                                <InlineStack gap="150" blockAlign="center" wrap>
                                  <Box minWidth="96px" maxWidth="96px">
                                    <TextField
                                      label="Monthly Volume"
                                      labelHidden
                                      type="number"
                                      min={0}
                                      step="1"
                                      value={editingVolumeValue}
                                      onChange={setEditingVolumeValue}
                                      autoComplete="off"
                                    />
                                  </Box>
                                  <Button
                                    size="slim"
                                    variant="primary"
                                    icon={CheckIcon}
                                    submit
                                    accessibilityLabel={`Save monthly volume for ${item.title}`}
                                  >
                                    Save
                                  </Button>
                                  <Button size="slim" onClick={handleCancelEditVolume}>
                                    Cancel
                                  </Button>
                                </InlineStack>
                              </form>
                            ) : (
                              <BlockStack gap="050">
                                <InlineStack gap="150" blockAlign="center" wrap={false}>
                                  <Text as="span" variant="bodySm" fontWeight="semibold">
                                    {item.monthlyVolume.toLocaleString()} units/mo
                                  </Text>
                                  <Button
                                    size="micro"
                                    variant="plain"
                                    icon={EditIcon}
                                    accessibilityLabel={`Edit monthly volume for ${item.title}`}
                                    onClick={() => handleStartEditVolume(item)}
                                  />
                                </InlineStack>
                                {item.hasVolumeOverride && (
                                  <InlineStack gap="150" blockAlign="center" wrap>
                                    <Badge tone="attention" size="small">Edited</Badge>
                                    <Text as="span" variant="bodyXs" tone="subdued">
                                      was {item.baseMonthlyVolume.toLocaleString()}
                                    </Text>
                                    <Button
                                      size="micro"
                                      variant="plain"
                                      tone="critical"
                                      onClick={() => handleResetVolume(item.productId)}
                                    >
                                      Reset
                                    </Button>
                                  </InlineStack>
                                )}
                                <Text
                                  as="span"
                                  variant="bodyXs"
                                  tone={item.monthlyProfitImpact > 0 ? "critical" : item.monthlyProfitImpact < 0 ? "success" : "subdued"}
                                >
                                  {item.monthlyProfitImpact > 0
                                    ? `-$${Math.round(item.monthlyProfitImpact).toLocaleString()}/mo impact`
                                    : item.monthlyProfitImpact < 0
                                      ? `+$${Math.abs(Math.round(item.monthlyProfitImpact)).toLocaleString()}/mo saved`
                                      : "Neutral ($0/mo)"}
                                </Text>
                              </BlockStack>
                            )}
                          </BlockStack>

                          <Divider />

                          <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                            <Button
                              size="slim"
                              onClick={() => setActiveModalProduct(item)}
                            >
                              Cost Waterfall
                            </Button>
                            <Button
                              size="slim"
                              icon={ShieldCheckMarkIcon}
                              onClick={() => navigate("/app/smart-pricing-advisor")}
                            >
                              Advisor
                            </Button>
                          </InlineStack>
                        </BlockStack>
                      </Box>
                      );
                    })}
                  </BlockStack>
                ) : (
                  <Box padding="600">
                    <Text tone="subdued" alignment="center" as="p">
                      No products match the current filters.
                    </Text>
                  </Box>
                )}
                <ListPagination
                  page={catalogPage}
                  totalPages={catalogTotalPages}
                  totalItems={catalogTotalItems}
                  onPageChange={setCatalogPage}
                />
              </BlockStack>
            </Card>

          </BlockStack>

          {/* Cost Waterfall Breakdown Modal */}
          {activeModalProduct && (
            <Modal
              open={Boolean(activeModalProduct)}
              onClose={() => setActiveModalProduct(null)}
              title={`Supplier Cost Waterfall: ${activeModalProduct.title}`}
              primaryAction={{
                content: "Update Price in Smart Pricing Advisor",
                onAction: () => {
                  setActiveModalProduct(null);
                  navigate("/app/smart-pricing-advisor");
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
                  <Banner status={activeModalProduct.statusTone}>
                    <p>
                      <strong>{activeModalProduct.statusLabel}:</strong> {activeModalProduct.recommendation}
                    </p>
                  </Banner>

                  {/* Waterfall Table */}
                  <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                    <BlockStack gap="200">
                      <Text as="h4" variant="headingSm" fontWeight="bold">
                        Where the Profit Actually Goes (Cost Waterfall Breakdown):
                      </Text>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm" fontWeight="bold">Component</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold">Prior Baseline</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold">After Supplier Hike</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold">Impact</Text>
                      </InlineGrid>
                      <Divider />

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm">1. Sale Price</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.salePrice.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.salePrice.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">Unchanged</Text>
                      </InlineGrid>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm" fontWeight="bold">2. Supplier COGS</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.previousCost.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" fontWeight="bold" tone="critical">${activeModalProduct.currentCost.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="critical">+{activeModalProduct.costChangePercent}% (+$${activeModalProduct.costDiff.toFixed(2)})</Text>
                      </InlineGrid>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm">3. Freight & Shipping</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.shippingCost.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.shippingCost.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">Fixed Carrier Fee</Text>
                      </InlineGrid>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm">4. Payment Processing Fee</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.gatewayFee.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">2.9% + $0.30</Text>
                      </InlineGrid>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm">5. Advertising (CAC)</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.adSpendPerUnit.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">Fixed Acquisition</Text>
                      </InlineGrid>

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodySm">6. Return Allowance</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.returnLoss.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm">${activeModalProduct.returnLoss.toFixed(2)}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">Amortized Loss</Text>
                      </InlineGrid>
                      <Divider />

                      <InlineGrid columns={4} gap="200">
                        <Text as="span" variant="bodyMd" fontWeight="bold">Net Unit Take-Home</Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                          ${activeModalProduct.prevNetProfit.toFixed(2)} ({activeModalProduct.prevNetMargin}%)
                        </Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone={activeModalProduct.currentNetProfit > 0 ? "caution" : "critical"}>
                          ${activeModalProduct.currentNetProfit.toFixed(2)} ({activeModalProduct.currentNetMargin}%)
                        </Text>
                        <Text as="span" variant="bodySm" tone="critical" fontWeight="bold">
                          -{activeModalProduct.profitErosionPercent}% profit erased
                        </Text>
                      </InlineGrid>
                    </BlockStack>
                  </Box>

                  {/* Historical Cost Revision Log */}
                  <BlockStack gap="200">
                    <Text as="h4" variant="headingSm" fontWeight="bold">
                      Historical Supplier Price Revision Log:
                    </Text>
                    {activeModalProduct.history && activeModalProduct.history.length > 0 ? (
                      activeModalProduct.history.map((h, i) => (
                        <Box key={i} padding="200" background="bg-surface-secondary" borderRadius="100">
                          <InlineStack align="space-between" blockAlign="center">
                            <InlineStack gap="200">
                              <Text as="span" variant="bodySm" fontWeight="bold">{h.date}:</Text>
                              <Text as="span" variant="bodySm">{h.note}</Text>
                            </InlineStack>
                            <Text as="span" variant="bodySm" fontWeight="bold">${h.cost.toFixed(2)}</Text>
                          </InlineStack>
                        </Box>
                      ))
                    ) : (
                      <Text as="p" variant="bodySm" tone="subdued">No prior revisions logged.</Text>
                    )}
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
