import { useState, useMemo, useEffect, useCallback } from "react";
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
  Thumbnail,
  Checkbox,
  IndexTable,
  EmptyState,
} from "@shopify/polaris";
import {
  ProductIcon,
  ShieldCheckMarkIcon,
} from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";

  let shopifyCollections = [];
  let shopifyProducts = [];

  // 1. Fetch live catalog & inventory levels via Shopify Admin GraphQL
  try {
    const response = await admin.graphql(
      `#graphql
      query getCatalogForInventoryProfit {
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
    shopifyCollections = json.data?.collections?.nodes || [];
    shopifyProducts = json.data?.products?.nodes || [];
  } catch (err) {
    console.warn("[GraphQL] Could not query Shopify catalog for inventory profit:", err.message);
  }

  // 2. Fetch stored product cost profiles & inventory records from backend MongoDB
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
    console.warn("[Backend] Could not query MongoDB profiles for inventory profit:", err.message);
  }

  return {
    shop,
    shopifyCollections,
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
      module: "inventory-profit",
      moduleLabel: "Inventory Profit Intelligence",
      title: "Synced inventory stock & GMROI analysis",
      description: "Refreshed stock levels, trapped capital, and inventory turnover metrics.",
      route: "/app/inventory-profit-intelligence",
    });
  }

  return { ok: true };
};

export default function InventoryProfitIntelligencePage() {
  const { shop, shopifyProducts = [], mongoProfiles = [] } = useLoaderData();
  const navigate = useNavigate();
  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Inventory intelligence synced & refreshed",
    refreshToast: "Inventory Profit Intelligence refreshed",
  });

  const [pageReady, setPageReady] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    setCurrentTimeMs(Date.now());
    const timer = setInterval(() => setCurrentTimeMs(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  // Capital Liberation Simulator State
  const [clearanceDiscountPct] = useState("15");

  // Profit Target & Time Duration State
  const formatDateTimeLocal = (date) => {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const minimumTargetStartTime = formatDateTimeLocal(todayStart);

  const [targetStartTime, setTargetStartTime] = useState(() => {
    return formatDateTimeLocal(new Date());
  });
  const [targetEndTime, setTargetEndTime] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    d.setHours(23, 59, 0, 0);
    return formatDateTimeLocal(d);
  });
  const [targetProfitInput, setTargetProfitInput] = useState("5000");
  const [selectedTargetProductIds, setSelectedTargetProductIds] = useState([]);
  const [savedProfitTargets, setSavedProfitTargets] = useState([]);
  const [editingProfitTargetId, setEditingProfitTargetId] = useState(null);
  const [targetSaveMessage, setTargetSaveMessage] = useState("");
  const DEFAULT_PROFIT_MESSAGES = {
    lessThan: "Congrats your target is complete and good profits happened",
    greaterThan: "Your target is not complete, your product is in less profits",
    equalTo: "Congrats your target is completed",
  };
  const [profitMessages, setProfitMessages] = useState(DEFAULT_PROFIT_MESSAGES);

  useEffect(() => {
    try {
      const rawList = localStorage.getItem(`marginpilot_inventory_profit_targets_${shop}`);
      if (rawList) {
        const parsed = JSON.parse(rawList);
        if (Array.isArray(parsed)) {
          setSavedProfitTargets(parsed);
        }
      } else {
        const rawSingle = localStorage.getItem(`marginpilot_inventory_profit_target_${shop}`);
        if (rawSingle) {
          const parsed = JSON.parse(rawSingle);
          if (parsed && parsed.startTime) {
            setSavedProfitTargets([{ id: `target-${Date.now()}`, ...parsed }]);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
    try {
      const rawMsgs = localStorage.getItem(`marginpilot_inventory_profit_messages_${shop}`);
      if (rawMsgs) {
        const parsedMsgs = JSON.parse(rawMsgs);
        if (parsedMsgs && typeof parsedMsgs === "object") {
          setProfitMessages((prev) => ({ ...prev, ...parsedMsgs }));
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, [shop]);

  const countWords = (text) => {
    const trimmed = String(text || "").trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  };

  const handleProfitMessageChange = (key, value) => {
    const words = String(value || "").trim().split(/\s+/).filter(Boolean);
    const limitedValue = words.length > 15 ? words.slice(0, 15).join(" ") : value;
    setProfitMessages((prev) => {
      const next = { ...prev, [key]: limitedValue };
      try {
        localStorage.setItem(`marginpilot_inventory_profit_messages_${shop}`, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleResetProfitMessages = () => {
    setProfitMessages(DEFAULT_PROFIT_MESSAGES);
    try {
      localStorage.setItem(
        `marginpilot_inventory_profit_messages_${shop}`,
        JSON.stringify(DEFAULT_PROFIT_MESSAGES)
      );
    } catch {
      // Ignore storage errors
    }
  };

  const normalizeProductId = (id) =>
    String(id || "").replace(/^gid:\/\/shopify\/Product\//, "");

  const getMatchedHiddenCostOverProfit = useCallback((item) => {
    if (!item?.endTime) {
      return { matched: false, endTotalProfit: Number(item?.totalProfitHappened) || 0 };
    }
    const targetEndDate = new Date(item.endTime);
    if (Number.isNaN(targetEndDate.getTime())) {
      return { matched: false, endTotalProfit: Number(item.totalProfitHappened) || 0 };
    }
    const targetEndMinute = formatDateTimeLocal(targetEndDate);
    const targetProductIds = Array.isArray(item.products)
      ? item.products.map((p) => normalizeProductId(p.productId)).filter(Boolean)
      : [];

    // Collect sessions per product from MongoDB profiles and Hidden Cost Detector localStorage (deduplicated by productId)
    const sessionsByProduct = new Map();
    for (const mp of mongoProfiles || []) {
      const pid = normalizeProductId(mp.productId);
      if (targetProductIds.length === 0 || targetProductIds.includes(pid)) {
        if (Array.isArray(mp?.merchantTimingSessions) && mp.merchantTimingSessions.length > 0) {
          sessionsByProduct.set(pid, mp.merchantTimingSessions);
        }
      }
    }

    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem("mp_profit_calc_timing_v1");
        if (raw) {
          const localMap = JSON.parse(raw);
          for (const [key, entry] of Object.entries(localMap || {})) {
            const entryProductId = normalizeProductId(key.split("::")[0]);
            if (targetProductIds.length === 0 || targetProductIds.includes(entryProductId)) {
              if (
                Array.isArray(entry?.merchantTimingSessions) &&
                entry.merchantTimingSessions.length > 0
              ) {
                const existing = sessionsByProduct.get(entryProductId) || [];
                sessionsByProduct.set(entryProductId, [...existing, ...entry.merchantTimingSessions]);
              }
            }
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    let matched = false;
    let totalEndProfit = 0;

    for (const sessions of sessionsByProduct.values()) {
      const matchingSessions = sessions.filter((sess) => {
        if (!sess?.endTime) return false;
        const sessDate = new Date(sess.endTime);
        if (Number.isNaN(sessDate.getTime())) return false;
        return formatDateTimeLocal(sessDate) === targetEndMinute;
      });
      if (matchingSessions.length > 0) {
        const latestMatch = matchingSessions[matchingSessions.length - 1];
        const rawProfit =
          latestMatch.endTotalProfit !== null &&
            latestMatch.endTotalProfit !== undefined
            ? latestMatch.endTotalProfit
            : latestMatch.endProfit;
        if (
          rawProfit !== null &&
          rawProfit !== undefined &&
          Number.isFinite(Number(rawProfit))
        ) {
          matched = true;
          totalEndProfit += Number(rawProfit);
        }
      }
    }

    return {
      matched,
      endTotalProfit: matched ? Number(totalEndProfit.toFixed(2)) : Number(item.totalProfitHappened) || 0,
    };
  }, [mongoProfiles]);

  const getProfitComparisonStatus = (targetVal, happenedVal) => {
    if (targetVal < happenedVal) {
      return {
        tone: "success",
        badge: "Target < Total Profit",
        message: profitMessages.lessThan?.trim() || DEFAULT_PROFIT_MESSAGES.lessThan,
      };
    }
    if (targetVal > happenedVal) {
      return {
        tone: "critical",
        badge: "Target > Total Profit",
        message: profitMessages.greaterThan?.trim() || DEFAULT_PROFIT_MESSAGES.greaterThan,
      };
    }
    return {
      tone: "success",
      badge: "Target = Total Profit",
      message: profitMessages.equalTo?.trim() || DEFAULT_PROFIT_MESSAGES.equalTo,
    };
  };

  const profitTargetMetrics = useMemo(() => {
    const startMs = targetStartTime ? new Date(targetStartTime).getTime() : NaN;
    const endMs = targetEndTime ? new Date(targetEndTime).getTime() : NaN;
    const minimumStartMs = new Date(minimumTargetStartTime).getTime();
    const editingTarget = savedProfitTargets.find(
      (item) => item.id === editingProfitTargetId
    );
    const originalStartMs = editingTarget
      ? new Date(editingTarget.startTime).getTime()
      : NaN;
    const isStartDateValid =
      !Number.isNaN(startMs) &&
      (startMs >= minimumStartMs ||
        (Boolean(editingProfitTargetId) && startMs === originalStartMs));
    const isValidRange =
      isStartDateValid && !Number.isNaN(endMs) && endMs > startMs;

    let durationLabel = "Invalid time range";
    if (isValidRange) {
      const diffMinutes = Math.floor((endMs - startMs) / 60000);
      const days = Math.floor(diffMinutes / (60 * 24));
      const hours = Math.floor((diffMinutes % (60 * 24)) / 60);
      const mins = diffMinutes % 60;
      const parts = [];
      if (days > 0) parts.push(`${days}d`);
      if (hours > 0) parts.push(`${hours}h`);
      if (mins > 0 && days === 0) parts.push(`${mins}m`);
      durationLabel = parts.length > 0 ? parts.join(" ") : "0m";
    }

    const targetVal = Math.min(100000, Math.max(0, Number(targetProfitInput) || 0));
    const happenedVal = 0;
    const progressPct = 0;
    const remaining = targetVal;
    const surplus = 0;
    const isAchieved = false;

    return {
      isValidRange,
      isStartDateValid,
      durationLabel,
      targetVal,
      happenedVal,
      progressPct,
      remaining,
      surplus,
      isAchieved,
    };
  }, [
    targetStartTime,
    targetEndTime,
    targetProfitInput,
    minimumTargetStartTime,
    savedProfitTargets,
    editingProfitTargetId,
  ]);

  const todayDateStr = formatDateTimeLocal(new Date()).slice(0, 10);
  const startDateStr = (targetStartTime || "").slice(0, 10) || todayDateStr;
  const startTimeStr = (targetStartTime || "").slice(11, 16) || "00:00";
  const endDateStr = (targetEndTime || "").slice(0, 10) || todayDateStr;
  const endTimeStr = (targetEndTime || "").slice(11, 16) || "23:59";

  const buildTimeOptions = (selectedDate, minDateTimeStr) => {
    const options = [];
    for (let h = 0; h < 24; h += 1) {
      for (let m = 0; m < 60; m += 1) {
        const hh = String(h).padStart(2, "0");
        const mm = String(m).padStart(2, "0");
        const value = `${hh}:${mm}`;
        const period = h >= 12 ? "PM" : "AM";
        const displayHour = h % 12 === 0 ? 12 : h % 12;
        const formatted = `${displayHour}:${mm} ${period}`;
        const slotDateTime = `${selectedDate}T${value}`;
        const isPast = Boolean(minDateTimeStr) && slotDateTime < minDateTimeStr;
        options.push({
          label: isPast ? `${formatted} — Past Time (Disabled)` : formatted,
          value,
          disabled: isPast,
        });
      }
    }
    return options;
  };

  const nowLocalStr = formatDateTimeLocal(new Date());
  const startTimeOptions = useMemo(
    () => buildTimeOptions(startDateStr, nowLocalStr),
    [startDateStr, nowLocalStr]
  );
  const endMinDateTimeStr =
    targetStartTime && targetStartTime > nowLocalStr ? targetStartTime : nowLocalStr;
  const endTimeOptions = useMemo(
    () => buildTimeOptions(endDateStr, endMinDateTimeStr),
    [endDateStr, endMinDateTimeStr]
  );

  const handleToggleTargetProduct = (productId) => {
    setSelectedTargetProductIds((prev) =>
      prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : [...prev, productId]
    );
  };

  const handleSaveProfitTarget = () => {
    if (!profitTargetMetrics.isValidRange) return;
    const editingTarget = savedProfitTargets.find(
      (item) => item.id === editingProfitTargetId
    );
    if (editingProfitTargetId && !editingTarget) {
      setTargetSaveMessage("This saved profit duration could not be found. Please refresh and try again.");
      return;
    }

    const selectedProducts = analyzedCatalog
      .filter((p) => selectedTargetProductIds.includes(p.productId))
      .map((p) => ({
        productId: p.productId,
        title: p.title,
        sku: p.sku,
        imageUrl: p.imageUrl,
      }));
    const payload = {
      ...editingTarget,
      id: editingTarget?.id || `target-${Date.now()}`,
      startTime: targetStartTime,
      endTime: targetEndTime,
      durationLabel: profitTargetMetrics.durationLabel,
      targetProfit: profitTargetMetrics.targetVal,
      totalProfitHappened: profitTargetMetrics.happenedVal,
      products: selectedProducts,
      updatedAt: new Date().toISOString(),
    };
    const updatedList = editingProfitTargetId
      ? savedProfitTargets.map((item) =>
        item.id === editingProfitTargetId ? payload : item
      )
      : [payload, ...savedProfitTargets];
    setSavedProfitTargets(updatedList);
    try {
      localStorage.setItem(`marginpilot_inventory_profit_targets_${shop}`, JSON.stringify(updatedList));
    } catch {
      // Ignore storage errors
    }
    setEditingProfitTargetId(null);
    setTargetSaveMessage(
      editingTarget
        ? "Profit duration updated."
        : "Profit target and duration profit added to list."
    );
    setTimeout(() => setTargetSaveMessage(""), 3000);
  };

  const handleEditSavedTarget = (item) => {
    const parseDateTime = (value) => {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? "" : formatDateTimeLocal(date);
    };
    const startTime = parseDateTime(item.startTime);
    const endTime = parseDateTime(item.endTime);

    if (!startTime || !endTime) {
      setTargetSaveMessage("This saved duration has invalid dates and cannot be edited.");
      return;
    }

    setTargetStartTime(startTime);
    setTargetEndTime(endTime);
    setTargetProfitInput(String(Math.min(100000, Math.max(0, Number(item.targetProfit ?? 0)))));
    setSelectedTargetProductIds(
      Array.isArray(item.products)
        ? item.products.map((product) => product?.productId).filter(Boolean)
        : []
    );
    setEditingProfitTargetId(item.id);
    setTargetSaveMessage("");

    if (typeof document !== "undefined") {
      document.getElementById("profit-target-form")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  };

  const handleDeleteSavedTarget = (id) => {
    const updatedList = savedProfitTargets.filter((item) => item.id !== id);
    setSavedProfitTargets(updatedList);
    if (editingProfitTargetId === id) setEditingProfitTargetId(null);
    try {
      localStorage.setItem(`marginpilot_inventory_profit_targets_${shop}`, JSON.stringify(updatedList));
    } catch {
      // Ignore storage errors
    }
  };

  const handleResetProfitTarget = () => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setDate(end.getDate() + 7);
    end.setHours(23, 59, 0, 0);
    setTargetStartTime(formatDateTimeLocal(start));
    setTargetEndTime(formatDateTimeLocal(end));
    setTargetProfitInput("5000");
    setSelectedTargetProductIds([]);
    setEditingProfitTargetId(null);
    setTargetSaveMessage("");
  };

  // Default demo inventory products based on extracted_doc
  const defaultDemoInventory = useMemo(
    () => [
      {
        productId: "demo-1",
        title: "Ultra-Fast USB-C GaN Charger 100W",
        sku: "CHG-100W",
        category: "Electronics",
        vendor: "Shenzhen PowerTech Co.",
        imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
        salePrice: 69.99,
        cogs: 22.0,
        shippingCost: 6.5,
        gatewayFee: 2.33,
        adSpendPerUnit: 18.0,
        returnLoss: 0.75,
        monthlyVolume: 260,
        stockOnHand: 340, // 39 days supply -> Star Generator
      },
      {
        productId: "demo-2",
        title: "RGB Lightbar Screen Monitor Lamp",
        sku: "LAMP-RGB",
        category: "Accessories",
        vendor: "Dongguan Opto Electronics",
        imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
        salePrice: 54.99,
        cogs: 28.0,
        shippingCost: 8.5,
        gatewayFee: 1.89,
        adSpendPerUnit: 14.0,
        returnLoss: 1.2,
        monthlyVolume: 80,
        stockOnHand: 410, // 153 days supply with tiny margin -> Trapped Bleeder ($11,480 trapped!)
      },
      {
        productId: "demo-3",
        title: "Vegan Leather Desk Mat (Extended XXL)",
        sku: "MAT-XXL",
        category: "Office",
        vendor: "Hangzhou Craftsmen Ltd.",
        imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
        salePrice: 34.99,
        cogs: 12.0,
        shippingCost: 6.2,
        gatewayFee: 1.31,
        adSpendPerUnit: 8.0,
        returnLoss: 0.3,
        monthlyVolume: 120,
        stockOnHand: 220, // 55 days supply -> Cash Cow
      },
      {
        productId: "demo-4",
        title: "Anodized Aluminum Laptop Stand",
        sku: "ACC-STND",
        category: "Accessories",
        vendor: "Suzhou Precision Metals",
        imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
        salePrice: 49.99,
        cogs: 18.5,
        shippingCost: 5.5,
        gatewayFee: 1.75,
        adSpendPerUnit: 7.2,
        returnLoss: 0.24,
        monthlyVolume: 155,
        stockOnHand: 280, // 54 days supply -> Star Generator
      },
      {
        productId: "demo-5",
        title: "Mechanical Ergonomic Split Keyboard",
        sku: "KEY-MECH-01",
        category: "Electronics",
        vendor: "KeyPro Technology Co.",
        imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
        salePrice: 129.99,
        cogs: 42.0,
        shippingCost: 8.5,
        gatewayFee: 4.07,
        adSpendPerUnit: 14.5,
        returnLoss: 0.45,
        monthlyVolume: 140,
        stockOnHand: 180, // 38 days supply -> Star Generator
      },
      {
        productId: "demo-6",
        title: "Braided 4K DisplayPort to USB-C Cable",
        sku: "CBL-4K-02",
        category: "Accessories",
        vendor: "Shenzhen Wire & Cable",
        imageUrl: "",
        salePrice: 24.99,
        cogs: 6.8,
        shippingCost: 3.8,
        gatewayFee: 1.02,
        adSpendPerUnit: 4.8,
        returnLoss: 0.12,
        monthlyVolume: 200,
        stockOnHand: 520, // 78 days supply with healthy margin -> Cash Cow
      },
    ],
    []
  );

  // Raw Catalog Extraction
  const rawCatalog = useMemo(() => {
    let baseList = [];
    const savedProfiles = (mongoProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    if (savedProfiles.length > 0) {
      baseList = savedProfiles.map((sp, idx) => {
        const matchedShopify = shopifyProducts.find((p) => p.id === sp.productId);
        const matchedVariant =
          matchedShopify?.variants?.nodes?.find((v) => v.id === sp.variantId) ||
          matchedShopify?.variants?.nodes?.[0];
        const rawVariantTitle = matchedVariant?.title || "";
        const variantTitle =
          sp.variantTitle || (rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "");
        const salePrice = Number(sp.salePrice || 50);
        const cogs = Number(sp.cogs || 15);
        const shippingCost = Number(sp.shippingCost || 6);
        const adSpendPerUnit = Number(sp.adSpendPerUnit || 10);
        const returnLoss = Number(sp.amortizedReturnLoss || 0.7);
        const gatewayFee = Number(((salePrice * 0.029) + 0.3).toFixed(2));
        const volume = Number(sp.monthlyVolume || Math.max(30, Math.round(150 - idx * 15)));
        const stock =
          sp.inventoryQuantity !== undefined
            ? sp.inventoryQuantity
            : matchedVariant?.inventoryQuantity !== undefined
              ? matchedVariant.inventoryQuantity
              : idx === 1 ? 410 : 220;

        return {
          productId: sp.productId || `prod-${idx}`,
          variantId: sp.variantId || matchedVariant?.id || "",
          variantTitle,
          title: sp.title || matchedShopify?.title || "Product",
          sku: sp.sku || matchedVariant?.sku || "N/A",
          category: "Catalog",
          vendor: sp.vendor || matchedShopify?.vendor || "Direct Factory",
          imageUrl: sp.imageUrl || matchedVariant?.image?.url || matchedShopify?.featuredImage?.url || "",
          salePrice,
          cogs,
          stockOnHand: stock,
          shippingCost,
          gatewayFee,
          adSpendPerUnit,
          returnLoss,
          monthlyVolume: volume,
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
          const cogs = parseFloat(variant?.inventoryItem?.unitCost?.amount || "18");
          const stock = variant?.inventoryQuantity !== undefined ? variant.inventoryQuantity : (idx === 1 ? 410 : 200);
          const gateway = Number(((price * 0.029) + 0.3).toFixed(2));
          const volume = Math.max(40, 180 - idx * 20);

          return {
            productId: p.id,
            variantId: variant?.id || "",
            variantTitle,
            title: p.title,
            sku: variant?.sku || "N/A",
            category: "Shopify Catalog",
            vendor: p.vendor || "Primary Supplier",
            imageUrl: variant?.image?.url || p.featuredImage?.url || "",
            salePrice: price,
            cogs,
            stockOnHand: stock,
            shippingCost: 6.5,
            gatewayFee: gateway,
            adSpendPerUnit: Number((price * 0.20).toFixed(2)),
            returnLoss: 0.75,
            monthlyVolume: volume,
          };
        });
      });
    } else {
      baseList = defaultDemoInventory;
    }

    return baseList;
  }, [mongoProfiles, shopifyProducts, defaultDemoInventory]);

  // Compute Inventory Math, GMROI, and 4-Quadrant Matrix
  const analyzedCatalog = useMemo(() => {
    const clearanceDiscRate = (parseFloat(clearanceDiscountPct) || 15) / 100;

    return rawCatalog.map((item) => {
      const salePrice = Math.max(0.01, item.salePrice);
      const cogs = item.cogs || 15;
      const stockOnHand = item.stockOnHand || 100;
      const monthlyVolume = item.monthlyVolume || 80;
      const dailyVelocity = Math.max(0.1, Number((monthlyVolume / 30).toFixed(2)));
      const shippingCost = item.shippingCost || 6.5;
      const gatewayRate = 0.029;
      const gatewayFixed = 0.30;
      const gatewayFee = item.gatewayFee || Number(((salePrice * gatewayRate) + gatewayFixed).toFixed(2));
      const adSpendPerUnit = item.adSpendPerUnit || 12.0;
      const returnLoss = item.returnLoss || 0.75;

      // 1. Loaded Unit Cost & True Net Margin (Doc Section 3 Waterfall)
      const unitLoadedCost = Number((cogs + shippingCost + gatewayFee + adSpendPerUnit + returnLoss).toFixed(2));
      const unitNetProfit = Number((salePrice - unitLoadedCost).toFixed(2));
      const netMarginPercent = salePrice > 0 ? Number(((unitNetProfit / salePrice) * 100).toFixed(1)) : 0;

      // 2. Trapped Working Capital
      const trappedWholesaleCapital = Number((stockOnHand * cogs).toFixed(2));
      const trappedLoadedCapital = Number((stockOnHand * unitLoadedCost).toFixed(2));

      // 3. Days of Supply (DOS)
      const daysOfSupply = dailyVelocity > 0 ? Math.round(stockOnHand / dailyVelocity) : 999;

      // 4. Annual Profit & Bounded GMROI Return Score (0% to <100%)
      const annualNetProfitDollars = Number((unitNetProfit * (monthlyVolume * 12)).toFixed(2));
      const gmroi =
        annualNetProfitDollars > 0 && annualNetProfitDollars + trappedWholesaleCapital > 0
          ? Number(((annualNetProfitDollars / (annualNetProfitDollars + trappedWholesaleCapital)) * 100).toFixed(1))
          : 0;

      // 5. 4-Quadrant Categorization
      let quadrant = "CASH_COW";
      let quadrantLabel = "Cash Cow (Steady Profit)";
      let quadrantTone = "success";
      let recommendation = "Maintain baseline reorder buffer. Healthy turnover.";

      if (unitNetProfit <= 0 || netMarginPercent < 8) {
        if (daysOfSupply > 75) {
          quadrant = "TRAPPED_BLEEDER";
          quadrantLabel = "Trapped Capital Bleeder";
          quadrantTone = "critical";
          recommendation = `Capital Trap! $${trappedWholesaleCapital.toLocaleString()} frozen in ${stockOnHand} units with only ${netMarginPercent}% margin. Run clearance to unlock cash.`;
        } else {
          quadrant = "REPRICE_CANDIDATE";
          quadrantLabel = "Reprice Candidate (High Demand, Low Margin)";
          quadrantTone = "warning";
          recommendation = `High demand (${daysOfSupply} days supply) but leaving profit on table. Raise price in Smart Pricing Advisor to boost margin.`;
        }
      } else if (netMarginPercent >= 18 && daysOfSupply <= 70) {
        quadrant = "STAR_GENERATOR";
        quadrantLabel = "Star Generator (High Profit & Fast)";
        quadrantTone = "success";
        recommendation = `Top profit driver! Never stock out. Reallocate freed working capital here for highest GMROI (${gmroi}%).`;
      } else if (daysOfSupply > 120) {
        quadrant = "SLOW_ACCUMULATOR";
        quadrantLabel = "Slow Stock Accumulator";
        quadrantTone = "warning";
        recommendation = `Excess stock (${daysOfSupply} days of supply). Pause purchase orders to prevent inventory depreciation.`;
      }

      // 6. Working Capital Liberation Potential (at clearance discount)
      const clearancePrice = Number((salePrice * (1 - clearanceDiscRate)).toFixed(2));
      const clearanceGateway = Number(((clearancePrice * gatewayRate) + gatewayFixed).toFixed(2));
      const clearanceLoadedCost = Number((cogs + shippingCost + clearanceGateway + adSpendPerUnit + returnLoss).toFixed(2));
      const clearanceUnitProfit = Number((clearancePrice - clearanceLoadedCost).toFixed(2));
      const liberatedCashOnClearance = Number((clearancePrice * stockOnHand).toFixed(2));

      return {
        ...item,
        cogs,
        stockOnHand,
        dailyVelocity,
        daysOfSupply,
        unitLoadedCost,
        unitNetProfit,
        netMarginPercent,
        trappedWholesaleCapital,
        trappedLoadedCapital,
        annualNetProfitDollars,
        gmroi,
        quadrant,
        quadrantLabel,
        quadrantTone,
        recommendation,
        clearancePrice,
        clearanceUnitProfit,
        liberatedCashOnClearance,
        shippingCost,
        gatewayFee,
        adSpendPerUnit,
        returnLoss,
      };
    });
  }, [rawCatalog, clearanceDiscountPct]);

  // Aggregate Portfolio KPIs
  const savedProfitSummary = useMemo(() => {
    let totalTargetProfit = 0;
    let totalProfitHappened = 0;
    let achievedCount = 0;

    savedProfitTargets.forEach((item) => {
      const tVal = Number(item.targetProfit) || 0;
      const matchResult = getMatchedHiddenCostOverProfit(item);
      const hVal = matchResult.endTotalProfit;
      totalTargetProfit += tVal;
      totalProfitHappened += hVal;
      if (tVal > 0 && hVal >= tVal) {
        achievedCount++;
      }
    });

    const overallAchievementPct =
      totalTargetProfit > 0 ? (totalProfitHappened / totalTargetProfit) * 100 : 0;
    const profitVariance = totalProfitHappened - totalTargetProfit;

    return {
      totalCount: savedProfitTargets.length,
      totalTargetProfit,
      totalProfitHappened,
      achievedCount,
      overallAchievementPct,
      profitVariance,
    };
  }, [savedProfitTargets, getMatchedHiddenCostOverProfit]);

  const portfolioSummary = useMemo(() => {
    let totalStockOnHand = 0;
    let totalTrappedWholesaleCapital = 0;
    let totalTrappedLoadedCapital = 0;
    let totalAnnualProfit = 0;

    let trappedBleederCapital = 0;
    let starGeneratorCapital = 0;
    let totalLiberatedCash = 0;
    let bleederLiberatedCash = 0;
    let totalClearanceProfit = 0;
    let starCount = 0;
    let cowCount = 0;
    let repriceCount = 0;
    let bleederCount = 0;

    analyzedCatalog.forEach((item) => {
      totalStockOnHand += item.stockOnHand;
      totalTrappedWholesaleCapital += item.trappedWholesaleCapital;
      totalTrappedLoadedCapital += item.trappedLoadedCapital;
      totalAnnualProfit += item.annualNetProfitDollars;
      totalLiberatedCash += item.liberatedCashOnClearance;
      totalClearanceProfit += item.clearanceUnitProfit * item.stockOnHand;

      if (item.quadrant === "TRAPPED_BLEEDER" || item.quadrant === "SLOW_ACCUMULATOR") {
        trappedBleederCapital += item.trappedWholesaleCapital;
        bleederLiberatedCash += item.liberatedCashOnClearance;
        bleederCount++;
      } else if (item.quadrant === "STAR_GENERATOR") {
        starGeneratorCapital += item.trappedWholesaleCapital;
        starCount++;
      } else if (item.quadrant === "REPRICE_CANDIDATE") {
        repriceCount++;
      } else {
        cowCount++;
      }
    });

    const portfolioGmroi =
      totalAnnualProfit > 0 && totalAnnualProfit + totalTrappedWholesaleCapital > 0
        ? Number(((totalAnnualProfit / (totalAnnualProfit + totalTrappedWholesaleCapital)) * 100).toFixed(1))
        : 0;

    const trappedBleederPercent = totalTrappedWholesaleCapital > 0
      ? Number(((trappedBleederCapital / totalTrappedWholesaleCapital) * 100).toFixed(1))
      : 0;

    return {
      totalStockOnHand,
      totalTrappedWholesaleCapital,
      totalTrappedLoadedCapital,
      trappedBleederCapital,
      trappedBleederPercent,
      starGeneratorCapital,
      totalLiberatedCash: Math.round(totalLiberatedCash),
      bleederLiberatedCash: Math.round(bleederLiberatedCash),
      totalClearanceProfit: Math.round(totalClearanceProfit),
      portfolioGmroi,
      starCount,
      cowCount,
      repriceCount,
      bleederCount,
      totalCount: analyzedCatalog.length,
    };
  }, [analyzedCatalog]);

  return (
    <Page
      title="Inventory Profit Intelligence"
      subtitle="Connect inventory stock levels to true net profitability, highlight trapped working capital in low-ranking products, and calculate GMROI."
      compactTitle
      primaryAction={{
        content: "Smart Pricing Advisor",
        icon: ShieldCheckMarkIcon,
        onAction: () => navigate("/app/smart-pricing-advisor"),
      }}
      secondaryActions={[
        syncAction,
        refreshAction,
      ]}
    >
      {!pageReady ? (
        <PageLoadingState
          title="Loading Inventory Profit Intelligence..."
          description="Analyzing trapped working capital, GMROI, and stock turnover profitability."
        />
      ) : (
        <>
          <BlockStack gap="400">
            {/* Top 4 KPI Metric Cards — Saved Profit Durations */}
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Saved Profit Durations
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold">
                    {savedProfitSummary.totalCount}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    {savedProfitSummary.totalCount > 0
                      ? `${savedProfitSummary.achievedCount} achieved • ${savedProfitSummary.totalCount - savedProfitSummary.achievedCount} in progress`
                      : "No profit durations saved yet"}
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Total Target Profit
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold">
                    ${savedProfitSummary.totalTargetProfit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    Combined target across saved durations
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Total Profit Happened
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone={savedProfitSummary.overallAchievementPct >= 100 ? "success" : "caution"}>
                    ${savedProfitSummary.totalProfitHappened.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone={savedProfitSummary.overallAchievementPct >= 100 ? "success" : "subdued"} fontWeight="semibold">
                    {savedProfitSummary.overallAchievementPct.toFixed(1)}% of total target
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="h3" variant="headingSm" tone="subdued">
                    Net Profit Variance
                  </Text>
                  <Text as="p" variant="headingLg" fontWeight="bold" tone={savedProfitSummary.profitVariance >= 0 ? "success" : "critical"}>
                    {savedProfitSummary.profitVariance >= 0 ? "+" : "-"}${Math.abs(savedProfitSummary.profitVariance).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                  </Text>
                  <Text as="span" variant="bodySm" tone="subdued">
                    {savedProfitSummary.profitVariance >= 0 ? "Surplus above target" : "Remaining to reach target"}
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Set Profit Target & Time Duration Section */}
            <Card>
              <BlockStack gap="400" id="profit-target-form">
                <InlineStack align="space-between" blockAlign="center" wrap>
                  <BlockStack gap="100">
                    <InlineStack gap="200" blockAlign="center">
                      <Text as="h2" variant="headingMd">
                        Set Profit Target &amp; Time Duration
                      </Text>
                      {savedProfitTargets.length > 0 ? (
                        <Badge tone="info">
                          {savedProfitTargets.length} Saved
                        </Badge>
                      ) : (
                        <Badge tone="new">No Saved Targets</Badge>
                      )}
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Set a start time, end time, and target profit to track against Hidden Cost Detector Over timing.
                    </Text>
                  </BlockStack>
                  <InlineStack gap="200">
                    <Button variant="secondary" onClick={handleResetProfitTarget}>
                      {editingProfitTargetId ? "Cancel Edit" : "Reset"}
                    </Button>
                    <Button
                      variant="primary"
                      onClick={handleSaveProfitTarget}
                      disabled={!profitTargetMetrics.isValidRange}
                    >
                      {editingProfitTargetId ? "Update Profit Duration" : "Set Profit for Duration"}
                    </Button>
                  </InlineStack>
                </InlineStack>

                <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                  <BlockStack gap="200">
                    <TextField
                      label="Start Date"
                      type="date"
                      value={startDateStr}
                      min={todayDateStr}
                      onChange={(newDate) => {
                        if (!newDate) return;
                        setTargetStartTime(`${newDate}T${startTimeStr}`);
                      }}
                      error={
                        !profitTargetMetrics.isStartDateValid
                          ? "Start time cannot be before today"
                          : undefined
                      }
                      autoComplete="off"
                    />
                    <Select
                      label="Start Time"
                      options={startTimeOptions}
                      value={startTimeStr}
                      onChange={(newTime) => setTargetStartTime(`${startDateStr}T${newTime}`)}
                    />
                  </BlockStack>
                  <BlockStack gap="200">
                    <TextField
                      label="End Date"
                      type="date"
                      value={endDateStr}
                      min={startDateStr || todayDateStr}
                      onChange={(newDate) => {
                        if (!newDate) return;
                        setTargetEndTime(`${newDate}T${endTimeStr}`);
                      }}
                      autoComplete="off"
                    />
                    <Select
                      label="End Time"
                      options={endTimeOptions}
                      value={endTimeStr}
                      onChange={(newTime) => setTargetEndTime(`${endDateStr}T${newTime}`)}
                      error={
                        profitTargetMetrics.isStartDateValid && !profitTargetMetrics.isValidRange
                          ? "End time must be after start time"
                          : undefined
                      }
                    />
                  </BlockStack>
                  <DollarField
                    label="Target Profit ($)"
                    prefix="$"
                    value={targetProfitInput}
                    onChange={setTargetProfitInput}
                    min={0}
                    max={100000}
                    helpText="Max $100,000"
                  />
                </InlineGrid>

                {targetSaveMessage && (
                  <Banner tone="success" onDismiss={() => setTargetSaveMessage("")}>
                    <p>{targetSaveMessage}</p>
                  </Banner>
                )}

                {/* Select Product(s) for Profit Target */}
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <Text as="span" variant="bodySm" fontWeight="semibold">
                      Select Product(s) ({selectedTargetProductIds.length} selected)
                    </Text>
                    <InlineStack gap="200">
                      <Button
                        size="slim"
                        variant="plain"
                        onClick={() => setSelectedTargetProductIds(analyzedCatalog.map((p) => p.productId))}
                        disabled={analyzedCatalog.length === 0}
                      >
                        Select All
                      </Button>
                      <Button
                        size="slim"
                        variant="plain"
                        onClick={() => setSelectedTargetProductIds([])}
                        disabled={selectedTargetProductIds.length === 0}
                      >
                        Clear
                      </Button>
                    </InlineStack>
                  </InlineStack>
                  <Box padding="200" background="bg-surface-secondary" borderRadius="200">
                    {analyzedCatalog.length === 0 ? (
                      <Text as="p" variant="bodySm" tone="subdued">
                        No products available in app catalog.
                      </Text>
                    ) : (
                      <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="200">
                        {analyzedCatalog.map((product) => {
                          const isSelected = selectedTargetProductIds.includes(product.productId);
                          return (
                            <Box
                              key={product.productId}
                              padding="250"
                              borderRadius="200"
                              borderWidth={isSelected ? "050" : "025"}
                              borderColor={isSelected ? "border-emphasis" : "border"}
                              background={isSelected ? "bg-surface-selected" : "bg-surface"}
                            >
                              <InlineStack gap="200" blockAlign="center" wrap={false}>
                                <Checkbox
                                  label=""
                                  labelHidden
                                  checked={isSelected}
                                  onChange={() => handleToggleTargetProduct(product.productId)}
                                />
                                <Thumbnail
                                  source={product.imageUrl || ProductIcon}
                                  alt={product.title}
                                  size="small"
                                />
                                <Box minWidth="0">
                                  <Button
                                    variant="plain"
                                    textAlign="left"
                                    onClick={() => handleToggleTargetProduct(product.productId)}
                                  >
                                    {product.title}
                                  </Button>
                                  <Text as="p" variant="bodyXs" tone="subdued">
                                    SKU: {product.sku || "N/A"}
                                  </Text>
                                </Box>
                              </InlineStack>
                            </Box>
                          );
                        })}
                      </InlineGrid>
                    )}
                  </Box>
                </BlockStack>

                <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="span" variant="bodySm" fontWeight="semibold">
                        Duration: {profitTargetMetrics.durationLabel}
                      </Text>
                      <Text as="span" variant="bodySm" tone={profitTargetMetrics.isAchieved ? "success" : "subdued"} fontWeight="semibold">
                        ${profitTargetMetrics.happenedVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${profitTargetMetrics.targetVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({profitTargetMetrics.progressPct.toFixed(1)}%)
                      </Text>
                    </InlineStack>
                    <ProgressBar
                      progress={profitTargetMetrics.progressPct}
                      tone={profitTargetMetrics.isAchieved ? "success" : "primary"}
                      size="small"
                    />
                    <InlineStack align="space-between" wrap>
                      <Text as="span" variant="bodySm" tone="subdued">
                        {profitTargetMetrics.isAchieved
                          ? `Surplus achieved: +$${profitTargetMetrics.surplus.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : `Remaining to target: $${profitTargetMetrics.remaining.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                      </Text>
                      <Text
                        as="span"
                        variant="bodySm"
                        fontWeight="semibold"
                        tone={getProfitComparisonStatus(profitTargetMetrics.targetVal, profitTargetMetrics.happenedVal).tone}
                      >
                        {getProfitComparisonStatus(profitTargetMetrics.targetVal, profitTargetMetrics.happenedVal).message}
                      </Text>
                    </InlineStack>
                  </BlockStack>
                </Box>

                {/* Merchant Custom Outcome Messages */}
                <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center" wrap>
                      <Text as="span" variant="bodySm" fontWeight="semibold">
                        Custom Profit Outcome Messages (Merchant Manual Messages)
                      </Text>
                      <Button size="slim" variant="plain" onClick={handleResetProfitMessages}>
                        Reset Default Messages
                      </Button>
                    </InlineStack>
                    <InlineGrid columns={{ xs: 1, md: 3 }} gap="300">
                      <TextField
                        label="Target Profit < Total Profit"
                        value={profitMessages.lessThan}
                        onChange={(val) => handleProfitMessageChange("lessThan", val)}
                        helpText={`Max 15 words (${countWords(profitMessages.lessThan)}/15)`}
                        autoComplete="off"
                      />
                      <TextField
                        label="Target Profit > Total Profit"
                        value={profitMessages.greaterThan}
                        onChange={(val) => handleProfitMessageChange("greaterThan", val)}
                        helpText={`Max 15 words (${countWords(profitMessages.greaterThan)}/15)`}
                        autoComplete="off"
                      />
                      <TextField
                        label="Target Profit = Total Profit"
                        value={profitMessages.equalTo}
                        onChange={(val) => handleProfitMessageChange("equalTo", val)}
                        helpText={`Max 15 words (${countWords(profitMessages.equalTo)}/15)`}
                        autoComplete="off"
                      />
                    </InlineGrid>
                  </BlockStack>
                </Box>

                {(() => {
                  const nowMs = currentTimeMs || Date.now();
                  const startedProfitTargets = savedProfitTargets.filter((item) => {
                    const startMs = new Date(item.startTime).getTime();
                    return !Number.isNaN(startMs) && startMs <= nowMs;
                  });
                  if (startedProfitTargets.length === 0) return null;
                  return (
                    <BlockStack gap="200">
                      <Divider />
                      <Text as="h3" variant="headingSm">
                        Saved Profit Durations ({startedProfitTargets.length})
                      </Text>
                      <BlockStack gap="200">
                        {startedProfitTargets.map((item) => {
                        const tVal = Number(item.targetProfit) || 0;
                        const matchResult = getMatchedHiddenCostOverProfit(item);
                        const hVal = matchResult.endTotalProfit;
                        const pct = tVal > 0 ? Math.min(100, (hVal / tVal) * 100) : 0;
                        const achieved = tVal > 0 && hVal >= tVal;
                        const comparison = getProfitComparisonStatus(tVal, hVal);
                        const endMs = new Date(item.endTime).getTime();
                        const showOutcome = !Number.isNaN(endMs) && nowMs >= endMs;
                        return (
                          <Box
                            key={item.id}
                            padding="300"
                            background="bg-surface-secondary"
                            borderRadius="200"
                          >
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <BlockStack gap="100">
                                <InlineStack gap="200" blockAlign="center" wrap>
                                  <Text as="span" variant="bodySm" fontWeight="semibold">
                                    {new Date(item.startTime).toLocaleString()} → {new Date(item.endTime).toLocaleString()}
                                  </Text>
                                  {item.durationLabel && (
                                    <Badge tone="info">{item.durationLabel}</Badge>
                                  )}
                                  {matchResult.matched && (
                                    <Badge tone="info">Hidden Cost Over Matched</Badge>
                                  )}
                                  <Badge tone={achieved ? "success" : "attention"}>
                                    {achieved ? "Target Achieved" : `${pct.toFixed(1)}%`}
                                  </Badge>
                                  <Badge tone={comparison.tone}>{comparison.badge}</Badge>
                                </InlineStack>
                                <Text as="span" variant="bodySm" tone="subdued">
                                  Profit Happened: ${hVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / Target: ${tVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </Text>
                                <Text
                                  as="span"
                                  variant="bodySm"
                                  fontWeight="semibold"
                                  tone={showOutcome ? comparison.tone : "subdued"}
                                >
                                  {showOutcome ? comparison.message : "---"}
                                </Text>
                                {Array.isArray(item.products) && item.products.length > 0 ? (
                                  <InlineStack gap="200" blockAlign="center" wrap>
                                    {item.products.map((prod) => (
                                      <InlineStack key={prod.productId} gap="100" blockAlign="center">
                                        <Thumbnail
                                          source={prod.imageUrl || ProductIcon}
                                          alt={prod.title}
                                          size="extraSmall"
                                        />
                                        <Text as="span" variant="bodyXs" tone="subdued">
                                          {prod.title}
                                        </Text>
                                      </InlineStack>
                                    ))}
                                  </InlineStack>
                                ) : (
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    Scope: All Store Products
                                  </Text>
                                )}
                              </BlockStack>
                              <InlineStack gap="200" wrap={false}>
                                <Button
                                  size="slim"
                                  variant="plain"
                                  onClick={() => handleEditSavedTarget(item)}
                                >
                                  Edit
                                </Button>
                                <Button
                                  size="slim"
                                  tone="critical"
                                  variant="plain"
                                  onClick={() => handleDeleteSavedTarget(item.id)}
                                >
                                  Delete
                                </Button>
                              </InlineStack>
                            </InlineStack>
                          </Box>
                        );
                      })}
                      </BlockStack>
                    </BlockStack>
                  );
                })()}
              </BlockStack>
            </Card>

            {/* All Saved Profit Durations Table */}
            <Card padding="0">
              <BlockStack gap="0">
                <Box padding="400">
                  <InlineStack align="space-between" blockAlign="center" wrap>
                    <BlockStack gap="050">
                      <Text as="h2" variant="headingMd">
                        All Saved Profit Durations ({savedProfitTargets.length})
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued">
                        Complete schedule of all saved profit targets, durations, progress, and products.
                      </Text>
                    </BlockStack>
                    <Badge tone="info">{savedProfitTargets.length} Total</Badge>
                  </InlineStack>
                </Box>
                <Divider />
                {savedProfitTargets.length === 0 ? (
                  <Box padding="500">
                    <EmptyState
                      heading="No saved profit durations yet"
                      image=""
                    >
                      <p>
                        Set a profit target and time duration above, then click Save to track it here.
                      </p>
                    </EmptyState>
                  </Box>
                ) : (
                  <IndexTable
                    resourceName={{ singular: "profit duration", plural: "profit durations" }}
                    itemCount={savedProfitTargets.length}
                    selectable={false}
                    headings={[
                      { title: "Start Time" },
                      { title: "End Time" },
                      { title: "Duration" },
                      { title: "Target Profit" },
                      { title: "Profit Happened" },
                      { title: "Status" },
                      { title: "Products" },
                      { title: "Actions" },
                    ]}
                  >
                    {savedProfitTargets.map((item, index) => {
                      const tVal = Number(item.targetProfit) || 0;
                      const matchResult = getMatchedHiddenCostOverProfit(item);
                      const hVal = matchResult.endTotalProfit;
                      const pct = tVal > 0 ? Math.min(100, (hVal / tVal) * 100) : 0;
                      const achieved = tVal > 0 && hVal >= tVal;
                      const comparison = getProfitComparisonStatus(tVal, hVal);
                      const isStarted = new Date(item.startTime).getTime() <= (currentTimeMs || Date.now());

                      return (
                        <IndexTable.Row id={item.id} key={item.id} position={index}>
                          <IndexTable.Cell>
                            <BlockStack gap="050">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                {new Date(item.startTime).toLocaleString()}
                              </Text>
                              <Badge tone={isStarted ? "success" : "attention"}>
                                {isStarted ? "Started" : "Scheduled"}
                              </Badge>
                            </BlockStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm">
                              {new Date(item.endTime).toLocaleString()}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Badge tone="info">{item.durationLabel || "—"}</Badge>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm" fontWeight="semibold">
                              ${tVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <Text as="span" variant="bodySm">
                              ${hVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </Text>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <InlineStack gap="100" wrap>
                              <Badge tone={achieved ? "success" : "attention"}>
                                {achieved ? "Target Achieved" : `${pct.toFixed(1)}%`}
                              </Badge>
                              <Badge tone={comparison.tone}>{comparison.badge}</Badge>
                            </InlineStack>
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            {Array.isArray(item.products) && item.products.length > 0 ? (
                              <InlineStack gap="100" blockAlign="center" wrap>
                                {item.products.slice(0, 2).map((prod) => (
                                  <Badge key={prod.productId} tone="new">
                                    {prod.title}
                                  </Badge>
                                ))}
                                {item.products.length > 2 && (
                                  <Text as="span" variant="bodyXs" tone="subdued">
                                    +{item.products.length - 2} more
                                  </Text>
                                )}
                              </InlineStack>
                            ) : (
                              <Text as="span" variant="bodySm" tone="subdued">
                                All Products
                              </Text>
                            )}
                          </IndexTable.Cell>
                          <IndexTable.Cell>
                            <InlineStack gap="200">
                              <Button
                                size="slim"
                                variant="plain"
                                onClick={() => handleEditSavedTarget(item)}
                              >
                                Edit
                              </Button>
                              <Button
                                size="slim"
                                tone="critical"
                                variant="plain"
                                onClick={() => handleDeleteSavedTarget(item.id)}
                              >
                                Delete
                              </Button>
                            </InlineStack>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      );
                    })}
                  </IndexTable>
                )}
              </BlockStack>
            </Card>

            {/* Critical Working Capital Trap Banner */}
            {portfolioSummary.trappedBleederCapital > 0 && (
              <Banner
                title={`Working Capital Alert: $${portfolioSummary.trappedBleederCapital.toLocaleString()} is frozen in low-profit, slow-moving inventory!`}
                status="critical"
              >
                <p>
                  You have {portfolioSummary.bleederCount} product{portfolioSummary.bleederCount > 1 ? "s" : ""} ranking at the bottom of profitability with over 90 days of supply sitting in your warehouse.
                  Holding this stock incurs warehouse holding costs and ties up cash flow that could be funding reorders of your top-earning <strong>Star Generators</strong>.
                </p>
              </Banner>
            )}

          </BlockStack>

        </>
      )}
    </Page>
  );
}
