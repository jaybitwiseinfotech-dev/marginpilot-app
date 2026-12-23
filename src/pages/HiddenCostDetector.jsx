import { useState, useEffect, useMemo, useRef, useCallback } from "react";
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
  TextField,
  Select,
  IndexTable,
  Modal,
  ProgressBar,
  Divider,
  Tabs,
  Icon,
  Thumbnail,
  EmptyState,
} from "@shopify/polaris";
import {
  StoreIcon,
  ProductIcon,
  PackageIcon,
  SettingsIcon,
  SearchIcon,
  EditIcon,
  DeleteIcon,
  RefreshIcon,
  ViewIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import PercentageRateField from "../components/PercentageRateField";
import DollarField from "../components/DollarField";

const BACKEND_URL = "http://localhost:5000";

const DEFAULT_MERCHANT_SEEDS = [];

const DEFAULT_COMPETITOR_SEEDS = [];

async function fetchHiddenCostSummaryData(shop) {
  let savedItems = [];
  try {
    const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (pRes.ok) {
      const pData = await pRes.json();
      savedItems = (pData.data || []).filter(
        (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
      );
    }
  } catch (err) {
    console.warn("Could not fetch profit products:", err.message);
  }

  let loadedSettings = null;
  try {
    const res = await fetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      loadedSettings = data.data?.settings || null;
    }
  } catch (err) {
    console.warn("Could not fetch hidden cost settings:", err.message);
  }

  // Section 1: Merchant Own Store Products
  const merchantSaved = savedItems.filter((p) => !p.isCompetitorOnly);
  let formattedMerchant = merchantSaved.map((sp) => {
    const override = loadedSettings?.skuOverrides?.find((o) => o.productId === sp.productId);
    const pkg = override?.packagingCost ?? parseFloat(loadedSettings?.defaultPackagingCost || 1.8);
    const labor = override?.handlingLabor ?? parseFloat(loadedSettings?.defaultHandlingLabor || 1.2);
    const deficit = override?.carrierDeficit ?? (sp.shippingCost ? Math.max(0, sp.shippingCost - 5) : parseFloat(loadedSettings?.defaultCarrierDeficit || 2.5));

    return {
      productId: sp.productId,
      title: sp.title,
      sku: sp.sku || "N/A",
      imageUrl: sp.imageUrl || "",
      salePrice: Number(sp.salePrice || 50),
      cogs: Number(sp.cogs || 18),
      packagingCost: pkg,
      handlingLabor: labor,
      carrierDeficit: deficit,
      gatewayRate: sp.paymentGatewayRate || 0.029,
      gatewayFixed: sp.paymentGatewayFixed || 0.3,
      adSpendPerUnit: sp.adSpendPerUnit || 0,
      discountPerUnit: sp.discountPerUnit || 0,
      returnRate: sp.returnRate || 0.06,
      returnCost: sp.returnCostPerUnit || 15.0,
    };
  });

  if (formattedMerchant.length === 0) {
    formattedMerchant = DEFAULT_MERCHANT_SEEDS;
  }

  // Section 2: Competitor Store Products
  const competitorSaved = savedItems.filter(
    (p) =>
      p.hasCompetitorProfile ||
      (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
  );

  let formattedCompetitor = competitorSaved.map((sp) => {
    const comp = sp.competitor || {};
    const override = loadedSettings?.skuOverrides?.find(
      (o) => o.productId === `comp-${sp.productId}` || o.productId === sp.productId
    );
    const pkg = override?.packagingCost ?? parseFloat(loadedSettings?.defaultPackagingCost || 1.8);
    const labor = override?.handlingLabor ?? parseFloat(loadedSettings?.defaultHandlingLabor || 1.2);
    const deficit = override?.carrierDeficit ?? (comp.shippingCost ? Math.max(0, comp.shippingCost - 5) : parseFloat(loadedSettings?.defaultCarrierDeficit || 2.5));

    return {
      productId: `comp-${sp.productId}`,
      originalProductId: sp.productId,
      competitorStore: comp.storeName || "Competitor Store",
      title: comp.title || `${sp.title} (Competitor)`,
      merchantTitle: sp.title,
      merchantSku: sp.sku || "N/A",
      sku: sp.sku ? `${sp.sku}-COMP` : "COMP-SKU",
      imageUrl: comp.imageUrl || sp.imageUrl || "",
      salePrice: Number(comp.salePrice || 48),
      cogs: Number(comp.cogs || 17),
      packagingCost: pkg,
      handlingLabor: labor,
      carrierDeficit: deficit,
      gatewayRate: parseFloat(loadedSettings?.defaultGatewayRate || 0.029),
      gatewayFixed: parseFloat(loadedSettings?.defaultGatewayFixed || 0.3),
      adSpendPerUnit: Number(comp.adSpendPerUnit || 0),
      discountPerUnit: Number(comp.discountPerUnit || 0),
      returnRate: Number(comp.returnRate || parseFloat(loadedSettings?.defaultReturnRate || 0.06)),
      returnCost: Number(comp.returnCostPerUnit || parseFloat(loadedSettings?.defaultReturnProcessingCost || 15.0)),
    };
  });

  if (formattedCompetitor.length === 0) {
    formattedCompetitor = DEFAULT_COMPETITOR_SEEDS;
  }

  return { formattedMerchant, formattedCompetitor, loadedSettings };
}

export default function HiddenCostDetector() {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Tab State: 0 = Merchant Own Store Calculation, 1 = Competitor Store Calculation, 2 = Comparison Product Calculation
  const [selectedTab, setSelectedTab] = useState(0);

  // Comparison Tab State
  const [comparisonMerchantId, setComparisonMerchantId] = useState(DEFAULT_MERCHANT_SEEDS[0]?.productId || "");
  const [comparisonCompetitorId, setComparisonCompetitorId] = useState(DEFAULT_COMPETITOR_SEEDS[0]?.productId || "");

  // Real-Time Order Hidden Cost State
  const [orderPeriod, setOrderPeriod] = useState("30d");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [realTimeProfit, setRealTimeProfit] = useState(null);
  const [rtLoading, setRtLoading] = useState(false);
  const [rtCostModalItem, setRtCostModalItem] = useState(null);
  const [rtCostForm, setRtCostForm] = useState({
    salePrice: "0",
    cogs: "0",
    shippingCost: "0",
    packagingCost: "1.80",
    handlingLabor: "1.20",
    carrierDeficit: "0",
    gatewayRate: "0.029",
    gatewayFixed: "0.30",
    adSpendPerUnit: "0",
    discountPerUnit: "0",
    returnRate: "0.05",
    returnCost: "15.00",
  });
  const [rtDetailProduct, setRtDetailProduct] = useState(null);
  const [rtHistoryGranularity, setRtHistoryGranularity] = useState("daily");
  const [rtHistoryData, setRtHistoryData] = useState(null);
  const [rtHistoryLoading, setRtHistoryLoading] = useState(false);
  const [rtHistoryError, setRtHistoryError] = useState("");

  const fmtMoney = (n) => {
    const num = Number(n || 0);
    return num < 0 ? `-$${Math.abs(num).toFixed(2)}` : `$${num.toFixed(2)}`;
  };

  const fetchRealTimeOrdersProfit = useCallback(async (periodVal = orderPeriod, startVal = customStart, endVal = customEnd) => {
    try {
      setRtLoading(true);
      const params = new URLSearchParams({ shop, period: periodVal });
      if (periodVal === "custom" && startVal) params.set("startDate", startVal);
      if (periodVal === "custom" && endVal) params.set("endDate", endVal);
      const res = await fetch(`${BACKEND_URL}/api/orders/profit-summary?${params.toString()}`);
      if (res.ok) {
        const json = await res.json();
        setRealTimeProfit(json);
      }
    } catch (err) {
      console.warn("Could not fetch real-time order profit:", err.message);
    } finally {
      setRtLoading(false);
    }
  }, [shop, orderPeriod, customStart, customEnd]);

  useEffect(() => {
    if (orderPeriod === "custom") return;
    let cancelled = false;
    const controller = new AbortController();

    async function loadRealTimeOrdersProfit() {
      try {
        await Promise.resolve();
        if (cancelled) return;
        setRtLoading(true);
        const params = new URLSearchParams({ shop, period: orderPeriod });
        const res = await fetch(`${BACKEND_URL}/api/orders/profit-summary?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!cancelled && res.ok) {
          const json = await res.json();
          setRealTimeProfit(json);
        }
      } catch (err) {
        if (err?.name !== "AbortError") {
          console.warn("Could not fetch real-time order profit:", err.message);
        }
      } finally {
        if (!cancelled) {
          setRtLoading(false);
        }
      }
    }

    loadRealTimeOrdersProfit();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [shop, orderPeriod]);

  // Catalogs
  const [merchantCatalog, setMerchantCatalog] = useState(DEFAULT_MERCHANT_SEEDS);
  const [competitorCatalog, setCompetitorCatalog] = useState(DEFAULT_COMPETITOR_SEEDS);

  // Selected Product IDs for both sections
  const [selectedMerchantProductId, setSelectedMerchantProductId] = useState(DEFAULT_MERCHANT_SEEDS[0]?.productId || "");
  const [selectedCompetitorProductId, setSelectedCompetitorProductId] = useState(DEFAULT_COMPETITOR_SEEDS[0]?.productId || "");

  // Ref to the Hidden Cost Inspector card for auto-scrolling
  const inspectorRef = useRef(null);

  // Settings State
  const [settings, setSettings] = useState({
    defaultPackagingCost: "1.80",
    defaultHandlingLabor: "1.20",
    defaultCarrierDeficit: "2.50",
    defaultGatewayRate: "0.029",
    defaultGatewayFixed: "0.30",
    defaultReturnRate: "0.06",
    defaultReturnProcessingCost: "15.00",
  });

  // Current active catalog based on selectedTab
  const currentCatalog = selectedTab === 0 ? merchantCatalog : competitorCatalog;

  // Active product inputs for inspector
  const activeProduct = useMemo(() => {
    const list = selectedTab === 0 ? merchantCatalog : competitorCatalog;
    const selectedId = selectedTab === 0 ? selectedMerchantProductId : selectedCompetitorProductId;
    return (
      list.find((p) => p.productId === selectedId) ||
      list[0] ||
      null
    );
  }, [selectedTab, merchantCatalog, competitorCatalog, selectedMerchantProductId, selectedCompetitorProductId]);

  const getInputsFromProduct = (product) => ({
    salePrice: String(product?.salePrice ?? 50),
    cogs: String(product?.cogs ?? 18),
    packagingCost: String(product?.packagingCost ?? 1.8),
    handlingLabor: String(product?.handlingLabor ?? 1.2),
    carrierDeficit: String(product?.carrierDeficit ?? 2.5),
    gatewayRate: String(product?.gatewayRate ?? 0.029),
    gatewayFixed: String(product?.gatewayFixed ?? 0.3),
    adSpendPerUnit: String(product?.adSpendPerUnit ?? 0),
    discountPerUnit: String(product?.discountPerUnit ?? 0),
    returnRate: String(product?.returnRate ?? 0.06),
    returnCost: String(product?.returnCost ?? 15.0),
  });

  // User manual edits to SKU inputs, keyed by productId
  const [skuInputsByProductId, setSkuInputsByProductId] = useState({});
  const [costInputErrors, setCostInputErrors] = useState({});

  const skuInputs = useMemo(() => {
    const base = getInputsFromProduct(activeProduct);
    const overrides = activeProduct?.productId ? skuInputsByProductId[activeProduct.productId] : null;
    return overrides ? { ...base, ...overrides } : base;
  }, [activeProduct, skuInputsByProductId]);

  const computeMetrics = useCallback((rawInputs) => {
    const parseNonNeg = (val) => {
      const n = parseFloat(val);
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    };
    const price = parseNonNeg(rawInputs.salePrice);
    const cogs = parseNonNeg(rawInputs.cogs);
    const pkg = parseNonNeg(rawInputs.packagingCost);
    const labor = parseNonNeg(rawInputs.handlingLabor);
    const shipDeficit = parseNonNeg(rawInputs.carrierDeficit);
    const gwRate = parseNonNeg(rawInputs.gatewayRate);
    const gwFixed = parseNonNeg(rawInputs.gatewayFixed);
    const adSpend = parseNonNeg(rawInputs.adSpendPerUnit);
    const discount = parseNonNeg(rawInputs.discountPerUnit);
    const retRate = parseNonNeg(rawInputs.returnRate);
    const retFee = parseNonNeg(rawInputs.returnCost);

    const apparentProfit = price - cogs;
    const apparentMarginPercent = price > 0 ? (apparentProfit / price) * 100 : 0;

    const gatewayFee = price > 0 ? (price * gwRate) + gwFixed : 0;
    const returnLoss = retRate * retFee;
    const packagingAndHandling = pkg + labor;

    const totalHidden = packagingAndHandling + shipDeficit + gatewayFee + adSpend + discount + returnLoss;
    const totalLoaded = cogs + totalHidden;
    const trueProfit = price - totalLoaded;
    const trueMargin = price > 0 ? (trueProfit / price) * 100 : 0;
    const hiddenRatio = price > 0 ? (totalHidden / price) * 100 : 0;
    const profitErosion = apparentProfit > 0 ? Math.min(100, Math.max(0, (totalHidden / apparentProfit) * 100)) : 100;

    return {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      retRate,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    };
  }, []);

  const updateSkuInput = (field, value) => {
    if (!activeProduct?.productId) return;

    if (value !== "") {
      const candidate = { ...skuInputs, [field]: value };
      const currentMetrics = computeMetrics(skuInputs);
      const nextMetrics = computeMetrics(candidate);
      const oldNum = parseFloat(skuInputs[field]) || 0;
      const newNum = parseFloat(value) || 0;
      const worsensProfit = field === "salePrice" ? newNum < oldNum : newNum > oldNum;

      if (nextMetrics.trueProfit < 0 && (currentMetrics.trueProfit >= 0 || worsensProfit)) {
        setCostInputErrors((prev) => ({
          ...prev,
          [field]: "Not a valid value: total costs exceed selling price and would cause negative profit.",
        }));
        return;
      }

      if (nextMetrics.trueProfit >= 0) {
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

    setSkuInputsByProductId((prev) => ({
      ...prev,
      [activeProduct.productId]: {
        ...(prev[activeProduct.productId] || {}),
        [field]: value,
      },
    }));
  };

  // Edit & Delete Modal States
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editData, setEditData] = useState(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteItem, setDeleteItem] = useState(null);

  // Live calculation inside Edit Modal
  const editModalCalc = useMemo(() => {
    if (!editData) return null;
    const price = Math.max(0, parseFloat(editData.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(editData.cogs) || 0);
    const pkg = Math.max(0, parseFloat(editData.packagingCost) || 0);
    const labor = Math.max(0, parseFloat(editData.handlingLabor) || 0);
    const deficit = Math.max(0, parseFloat(editData.carrierDeficit) || 0);
    const gwRate = parseFloat(editData.gatewayRate) || 0.029;
    const gwFixed = parseFloat(editData.gatewayFixed) || 0.3;
    const ads = Math.max(0, parseFloat(editData.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(editData.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(editData.returnRate) || 0.06);
    const retCost = Math.max(0, parseFloat(editData.returnCost) || 15);

    const apparentProfit = Number((price - cogs).toFixed(2));
    const apparentMarginPercent = price > 0 ? Number(((apparentProfit / price) * 100).toFixed(1)) : 0;
    const gatewayFee = Number((price > 0 ? price * gwRate + gwFixed : 0).toFixed(2));
    const returnLoss = Number((retRate * retCost).toFixed(2));
    const totalHidden = Number((pkg + labor + deficit + gatewayFee + ads + discount + returnLoss).toFixed(2));
    const trueNetProfit = Number((price - cogs - totalHidden).toFixed(2));
    const trueMarginPercent = price > 0 ? Number(((trueNetProfit / price) * 100).toFixed(1)) : 0;
    const hiddenRatio = price > 0 ? Number(((totalHidden / price) * 100).toFixed(1)) : 0;

    let riskLevel = "low";
    if (trueNetProfit <= 0 || hiddenRatio > 25) riskLevel = "critical";
    else if (hiddenRatio >= 15 || trueMarginPercent < 15) riskLevel = "moderate";

    return {
      price,
      cogs,
      pkg,
      labor,
      deficit,
      gatewayFee,
      ads,
      discount,
      returnLoss,
      totalHidden,
      apparentProfit,
      apparentMarginPercent,
      trueNetProfit,
      trueMarginPercent,
      hiddenRatio,
      riskLevel,
    };
  }, [editData]);

  const handleOpenEdit = (product) => {
    setEditData({
      productId: product.productId,
      title: product.title,
      sku: product.sku || "",
      competitorStore: product.competitorStore || "",
      isCompetitor: selectedTab === 1 || Boolean(product.competitorStore),
      salePrice: String(product.salePrice ?? 50),
      cogs: String(product.cogs ?? 18),
      packagingCost: String(product.packagingCost ?? 1.8),
      handlingLabor: String(product.handlingLabor ?? 1.2),
      carrierDeficit: String(product.carrierDeficit ?? 2.5),
      gatewayRate: String(product.gatewayRate ?? 0.029),
      gatewayFixed: String(product.gatewayFixed ?? 0.3),
      adSpendPerUnit: String(product.adSpendPerUnit ?? 0),
      discountPerUnit: String(product.discountPerUnit ?? 0),
      returnRate: String(product.returnRate ?? 0.06),
      returnCost: String(product.returnCost ?? 15.0),
    });
    setEditModalOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!editData || !editModalCalc) return;

    const updatedItem = {
      ...editData,
      salePrice: editModalCalc.price,
      cogs: editModalCalc.cogs,
      packagingCost: editModalCalc.pkg,
      handlingLabor: editModalCalc.labor,
      carrierDeficit: editModalCalc.deficit,
      gatewayFee: editModalCalc.gatewayFee,
      gatewayRate: parseFloat(editData.gatewayRate) || 0.029,
      gatewayFixed: parseFloat(editData.gatewayFixed) || 0.3,
      adSpendPerUnit: editModalCalc.ads,
      discountPerUnit: editModalCalc.discount,
      amortizedReturnLoss: editModalCalc.returnLoss,
      returnRate: parseFloat(editData.returnRate) || 0.06,
      returnCost: parseFloat(editData.returnCost) || 15.0,
      totalHiddenCost: editModalCalc.totalHidden,
      apparentProfit: editModalCalc.apparentProfit,
      apparentMarginPercent: editModalCalc.apparentMarginPercent,
      trueNetProfit: editModalCalc.trueNetProfit,
      trueMarginPercent: editModalCalc.trueMarginPercent,
      hiddenRatio: editModalCalc.hiddenRatio,
      riskLevel: editModalCalc.riskLevel,
    };

    if (editData.isCompetitor) {
      setCompetitorCatalog((prev) =>
        prev.map((c) => (c.productId === updatedItem.productId ? { ...c, ...updatedItem } : c))
      );
    } else {
      setMerchantCatalog((prev) =>
        prev.map((m) => (m.productId === updatedItem.productId ? { ...m, ...updatedItem } : m))
      );
    }

    // Update SKU inputs cache if actively selected
    setSkuInputsByProductId((prev) => ({
      ...prev,
      [updatedItem.productId]: {
        salePrice: String(updatedItem.salePrice),
        cogs: String(updatedItem.cogs),
        packagingCost: String(updatedItem.packagingCost),
        handlingLabor: String(updatedItem.handlingLabor),
        carrierDeficit: String(updatedItem.carrierDeficit),
        gatewayRate: String(updatedItem.gatewayRate),
        gatewayFixed: String(updatedItem.gatewayFixed),
        adSpendPerUnit: String(updatedItem.adSpendPerUnit),
        discountPerUnit: String(updatedItem.discountPerUnit),
        returnRate: String(updatedItem.returnRate),
        returnCost: String(updatedItem.returnCost),
      },
    }));

    // Submit to backend
    try {
      const overrideKey = editData.isCompetitor ? `comp-${editData.productId}` : editData.productId;
      await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          productId: overrideKey,
          packagingCost: editModalCalc.pkg,
          handlingLabor: editModalCalc.labor,
          carrierDeficit: editModalCalc.deficit,
          gatewayRate: parseFloat(editData.gatewayRate) || 0.029,
          gatewayFixed: parseFloat(editData.gatewayFixed) || 0.3,
          returnRate: parseFloat(editData.returnRate) || 0.06,
          returnCost: parseFloat(editData.returnCost) || 15.0,
        }),
      });

      if (!editData.isCompetitor) {
        await fetch(`${BACKEND_URL}/api/profit/product-cost`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shop,
            productId: editData.productId,
            title: editData.title,
            sku: editData.sku,
            salePrice: editModalCalc.price,
            cogs: editModalCalc.cogs,
            shippingCost: editModalCalc.deficit,
            paymentGatewayRate: parseFloat(editData.gatewayRate) || 0.029,
            paymentGatewayFixed: parseFloat(editData.gatewayFixed) || 0.3,
            adSpendPerUnit: editModalCalc.ads,
            discountPerUnit: editModalCalc.discount,
            returnRate: parseFloat(editData.returnRate) || 0.06,
            returnCostPerUnit: parseFloat(editData.returnCost) || 15.0,
          }),
        });
      }
    } catch (e) {
      console.warn("Could not save edit to backend:", e.message);
    }

    setEditModalOpen(false);
  };

  const handleOpenDelete = (product) => {
    setDeleteItem(product);
    setDeleteModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!deleteItem) return;
    const isComp = selectedTab === 1 || Boolean(deleteItem.competitorStore);
    const targetId = deleteItem.productId;

    if (isComp) {
      setCompetitorCatalog((prev) => {
        const next = prev.filter((p) => p.productId !== targetId);
        if (selectedCompetitorProductId === targetId && next.length > 0) {
          setSelectedCompetitorProductId(next[0].productId);
        }
        return next;
      });
    } else {
      setMerchantCatalog((prev) => {
        const next = prev.filter((p) => p.productId !== targetId);
        if (selectedMerchantProductId === targetId && next.length > 0) {
          setSelectedMerchantProductId(next[0].productId);
        }
        return next;
      });
    }

    try {
      await fetch(
        `${BACKEND_URL}/api/profit/product-cost?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(targetId)}&target=${isComp ? "competitor" : "all"}`,
        { method: "DELETE" }
      );
      await fetch(
        `${BACKEND_URL}/api/hidden-costs/sku-override?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(targetId)}`,
        { method: "DELETE" }
      );
    } catch (e) {
      console.warn("Could not delete product from backend:", e.message);
    }

    setDeleteModalOpen(false);
    setDeleteItem(null);
  };

  // Handler when user clicks on any product in the Real-Time Actual Orders list
  const handleSelectRealTimeProduct = (item) => {
    if (!item) return;
    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };
    const targetPid = normId(item.productId);
    const targetVid = normId(item.variantId);

    const matched =
      item.matchedProfile ||
      merchantCatalog.find(
        (m) =>
          normId(m.productId) === targetPid &&
          targetVid &&
          normId(m.variantId) === targetVid
      ) ||
      merchantCatalog.find((m) => targetPid && normId(m.productId) === targetPid) ||
      merchantCatalog.find((m) => m.sku && item.sku && m.sku === item.sku) ||
      merchantCatalog.find((m) => m.title && item.title && m.title === item.title);

    if (matched) {
      setSelectedTab(0);
      setSelectedMerchantProductId(matched.productId);
    } else {
      const newEntry = {
        productId: targetPid ? `gid://shopify/Product/${targetPid}` : `rt-${item.title || item.sku || "untitled"}`,
        variantId: targetVid ? `gid://shopify/ProductVariant/${targetVid}` : "",
        title: item.title || "Untitled Product",
        sku: item.sku || "N/A",
        imageUrl: "",
        salePrice: Number(item.avgSellingPrice || 0),
        cogs: Number(item.unitCogs || 0),
        packagingCost: parseFloat(settings.defaultPackagingCost || "1.80") || 1.8,
        handlingLabor: parseFloat(settings.defaultHandlingLabor || "1.20") || 1.2,
        carrierDeficit: parseFloat(settings.defaultCarrierDeficit || "0") || 0,
        gatewayRate: parseFloat(settings.defaultGatewayRate || "0.029") || 0.029,
        gatewayFixed: parseFloat(settings.defaultGatewayFixed || "0.30") || 0.3,
        adSpendPerUnit: Number(item.unitAdSpend || 0),
        discountPerUnit: 0,
        returnRate: parseFloat(settings.defaultReturnRate || "0.06") || 0.06,
        returnCost: parseFloat(settings.defaultReturnProcessingCost || "15.00") || 15.0,
      };
      setMerchantCatalog((prev) => [newEntry, ...prev]);
      setSelectedTab(0);
      setSelectedMerchantProductId(newEntry.productId);
    }

    setTimeout(() => {
      if (inspectorRef.current) {
        inspectorRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 40);
  };

  const handleOpenRtCostModal = (item) => {
    setRtCostModalItem(item);
    setRtCostForm({
      salePrice: String(Number(item.avgSellingPrice || 0).toFixed(2)),
      cogs: "0",
      shippingCost: "0",
      packagingCost: String(settings.defaultPackagingCost || "1.80"),
      handlingLabor: String(settings.defaultHandlingLabor || "1.20"),
      carrierDeficit: String(settings.defaultCarrierDeficit || "0"),
      gatewayRate: String(settings.defaultGatewayRate || "0.029"),
      gatewayFixed: String(settings.defaultGatewayFixed || "0.30"),
      adSpendPerUnit: "0",
      discountPerUnit: "0",
      returnRate: String(settings.defaultReturnRate || "0.05"),
      returnCost: String(settings.defaultReturnProcessingCost || "15.00"),
    });
  };

  const handleSaveRtProductCosts = async () => {
    if (!rtCostModalItem) return;
    const rawPid = String(rtCostModalItem.productId || "").trim();
    const rawVid = String(rtCostModalItem.variantId || "").trim();
    const productId = rawPid.startsWith("gid://")
      ? rawPid
      : rawPid
        ? `gid://shopify/Product/${rawPid}`
        : `rt-${rtCostModalItem.title || rtCostModalItem.sku || "untitled"}`;
    const variantId = rawVid.startsWith("gid://")
      ? rawVid
      : rawVid
        ? `gid://shopify/ProductVariant/${rawVid}`
        : "";

    try {
      setSaveStatus("Saving product costs...");
      await Promise.all([
        fetch(`${BACKEND_URL}/api/profit/product-cost`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shop,
            productId,
            variantId,
            variantTitle: rtCostModalItem.variantTitle || "",
            title: rtCostModalItem.title || "Untitled Product",
            sku: rtCostModalItem.sku || "",
            salePrice: parseFloat(rtCostForm.salePrice) || 0,
            cogs: parseFloat(rtCostForm.cogs) || 0,
            shippingCost: parseFloat(rtCostForm.shippingCost) || 0,
            paymentGatewayRate: parseFloat(rtCostForm.gatewayRate) || 0.029,
            paymentGatewayFixed: parseFloat(rtCostForm.gatewayFixed) || 0.3,
            adSpendPerUnit: parseFloat(rtCostForm.adSpendPerUnit) || 0,
            discountPerUnit: parseFloat(rtCostForm.discountPerUnit) || 0,
            returnRate: parseFloat(rtCostForm.returnRate) || 0.05,
            returnCostPerUnit: parseFloat(rtCostForm.returnCost) || 15,
            saveTarget: "merchant",
          }),
        }),
        fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shop,
            productId,
            packagingCost: parseFloat(rtCostForm.packagingCost) || 0,
            handlingLabor: parseFloat(rtCostForm.handlingLabor) || 0,
            carrierDeficit: parseFloat(rtCostForm.carrierDeficit) || 0,
            gatewayRate: parseFloat(rtCostForm.gatewayRate) || 0.029,
            gatewayFixed: parseFloat(rtCostForm.gatewayFixed) || 0.3,
            returnRate: parseFloat(rtCostForm.returnRate) || 0.05,
            returnCost: parseFloat(rtCostForm.returnCost) || 15,
          }),
        }),
      ]);
      setRtCostModalItem(null);
      setSaveStatus(`Saved costs for ${rtCostModalItem.title}!`);
      await fetchSummary();
      await fetchRealTimeOrdersProfit(orderPeriod, customStart, customEnd);
    } catch (e) {
      setSaveStatus("Failed: " + e.message);
    }
    setTimeout(() => setSaveStatus(""), 3500);
  };

  const handleOpenRtProductModal = async (item) => {
    setRtDetailProduct(item);
    setRtHistoryGranularity("daily");
    setRtHistoryData(null);
    setRtHistoryError("");
    setRtHistoryLoading(true);
    try {
      const params = new URLSearchParams({
        shop,
        productId: item.productId || "",
        variantId: item.variantId || "",
        title: item.title || "",
      });
      const res = await fetch(`${BACKEND_URL}/api/orders/product-history?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) {
        setRtHistoryError(json?.error || "Failed to load product history.");
      } else {
        setRtHistoryData(json);
      }
    } catch (err) {
      setRtHistoryError(err?.message || "Failed to load product history.");
    } finally {
      setRtHistoryLoading(false);
    }
  };

  // Handler when user clicks on any product in the list in EITHER section
  const handleSelectProduct = (product) => {
    if (selectedTab === 0) {
      setSelectedMerchantProductId(product.productId);
    } else {
      setSelectedCompetitorProductId(product.productId);
    }

    // Smoothly scroll to the Hidden Cost Inspector above
    setTimeout(() => {
      if (inspectorRef.current) {
        inspectorRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 40);
  };

  // Fetch summary data from backend
  const fetchSummary = async () => {
    try {
      setLoading(true);
      const { formattedMerchant, formattedCompetitor, loadedSettings } = await fetchHiddenCostSummaryData(shop);
      if (loadedSettings) {
        setSettings({
          defaultPackagingCost: String(loadedSettings.defaultPackagingCost || 1.8),
          defaultHandlingLabor: String(loadedSettings.defaultHandlingLabor || 1.2),
          defaultCarrierDeficit: String(loadedSettings.defaultCarrierDeficit || 2.5),
          defaultGatewayRate: String(loadedSettings.defaultGatewayRate || 0.029),
          defaultGatewayFixed: String(loadedSettings.defaultGatewayFixed || 0.3),
          defaultReturnRate: String(loadedSettings.defaultReturnRate || 0.06),
          defaultReturnProcessingCost: String(loadedSettings.defaultReturnProcessingCost || 15.0),
        });
      }
      setMerchantCatalog(formattedMerchant);
      setCompetitorCatalog(formattedCompetitor);

      if (formattedMerchant.length > 0 && !selectedMerchantProductId) {
        setSelectedMerchantProductId(formattedMerchant[0].productId);
      }
      if (formattedCompetitor.length > 0 && !selectedCompetitorProductId) {
        setSelectedCompetitorProductId(formattedCompetitor[0].productId);
      }
    } catch (e) {
      console.warn("Backend not reachable or error:", e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    fetchHiddenCostSummaryData(shop)
      .then(({ formattedMerchant, formattedCompetitor, loadedSettings }) => {
        if (!isMounted) return;
        if (loadedSettings) {
          setSettings({
            defaultPackagingCost: String(loadedSettings.defaultPackagingCost || 1.8),
            defaultHandlingLabor: String(loadedSettings.defaultHandlingLabor || 1.2),
            defaultCarrierDeficit: String(loadedSettings.defaultCarrierDeficit || 2.5),
            defaultGatewayRate: String(loadedSettings.defaultGatewayRate || 0.029),
            defaultGatewayFixed: String(loadedSettings.defaultGatewayFixed || 0.3),
            defaultReturnRate: String(loadedSettings.defaultReturnRate || 0.06),
            defaultReturnProcessingCost: String(loadedSettings.defaultReturnProcessingCost || 15.0),
          });
        }
        setMerchantCatalog(formattedMerchant);
        setCompetitorCatalog(formattedCompetitor);

        if (formattedMerchant.length > 0) {
          setSelectedMerchantProductId(formattedMerchant[0].productId);
        }
        if (formattedCompetitor.length > 0) {
          setSelectedCompetitorProductId(formattedCompetitor[0].productId);
        }
      })
      .catch((e) => {
        console.warn("Backend not reachable or error:", e.message);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [shop]);

  // Live Inspector Calculation
  const calc = useMemo(() => {
    const {
      price,
      cogs,
      pkg,
      labor,
      shipDeficit,
      gatewayFee,
      adSpend,
      discount,
      retRate,
      returnLoss,
      packagingAndHandling,
      apparentProfit,
      apparentMarginPercent,
      totalHidden,
      totalLoaded,
      trueProfit,
      trueMargin,
      hiddenRatio,
      profitErosion,
    } = computeMetrics(skuInputs);

    let riskLevel = "low";
    if (trueProfit <= 0 || hiddenRatio > 25) {
      riskLevel = "critical";
    } else if (hiddenRatio >= 15 || trueMargin < 15) {
      riskLevel = "moderate";
    }

    const pct = (val) => (price > 0 ? ((val / price) * 100).toFixed(1) : "0");

    const diagnosticAlerts = [];
    if (shipDeficit > 0 && price > 0 && (shipDeficit / price) >= 0.08) {
      diagnosticAlerts.push(
        `Shipping Deficit Leak: Carrier cost exceeds shipping collected by $${shipDeficit.toFixed(2)} (${pct(shipDeficit)}% of sale price).`
      );
    }
    if (packagingAndHandling > 0 && price > 0 && (packagingAndHandling / price) >= 0.06) {
      diagnosticAlerts.push(
        `Packaging & Handling Drain: Materials ($${pkg.toFixed(2)}) + labor ($${labor.toFixed(2)}) consume $${packagingAndHandling.toFixed(2)} per order.`
      );
    }
    if (adSpend > 0 && price > 0 && (adSpend / price) >= 0.15) {
      diagnosticAlerts.push(
        `High Customer Acquisition Cost (CAC): Ad spend of $${adSpend.toFixed(2)} (${pct(adSpend)}% of price) leaves very little cushion for fulfillment.`
      );
    }
    if (discount > 0 && price > 0 && (discount / price) >= 0.10) {
      diagnosticAlerts.push(
        `Promotional Discount Drain: Discounts reduce price by $${discount.toFixed(2)} (${pct(discount)}%) before operational overhead is settled.`
      );
    }
    if (returnLoss > 0 && price > 0 && (returnLoss / price) >= 0.03) {
      diagnosticAlerts.push(
        `Return Loss Amortization: Customer returns quietly siphon $${returnLoss.toFixed(2)} per unit at ${(retRate * 100).toFixed(0)}% return rate.`
      );
    }

    return {
      price,
      cogs,
      apparentProfit: Number(apparentProfit.toFixed(2)),
      apparentMarginPercent: Number(apparentMarginPercent.toFixed(1)),
      pkg,
      labor,
      packagingAndHandling: Number(packagingAndHandling.toFixed(2)),
      shipDeficit,
      gatewayFee: Number(gatewayFee.toFixed(2)),
      adSpend,
      discount,
      returnLoss: Number(returnLoss.toFixed(2)),
      totalHidden: Number(totalHidden.toFixed(2)),
      totalLoaded: Number(totalLoaded.toFixed(2)),
      trueProfit: Number(trueProfit.toFixed(2)),
      trueMargin: Number(trueMargin.toFixed(1)),
      hiddenRatio: Number(hiddenRatio.toFixed(1)),
      profitErosion: Number(profitErosion.toFixed(1)),
      riskLevel,
      pct,
      diagnosticAlerts,
    };
  }, [skuInputs, computeMetrics]);

  // Audited catalog items based on current active catalog
  const auditedCatalog = useMemo(() => {
    return currentCatalog.map((p) => {
      const gw = (p.salePrice * (p.gatewayRate || 0.029)) + (p.gatewayFixed || 0.3);
      const ret = (p.returnRate || 0.06) * (p.returnCost || 15.0);
      const pkgLabor = (p.packagingCost || 1.8) + (p.handlingLabor || 1.2);
      const hidden = pkgLabor + (p.carrierDeficit || 2.5) + gw + (p.adSpendPerUnit || 0) + (p.discountPerUnit || 0) + ret;
      const apparent = p.salePrice - p.cogs;
      const apparentMargin = p.salePrice > 0 ? (apparent / p.salePrice) * 100 : 0;
      const trueProfit = p.salePrice - p.cogs - hidden;
      const trueMargin = p.salePrice > 0 ? (trueProfit / p.salePrice) * 100 : 0;
      const hiddenRatio = p.salePrice > 0 ? (hidden / p.salePrice) * 100 : 0;

      let riskLevel = "low";
      if (trueProfit <= 0 || hiddenRatio > 25) riskLevel = "critical";
      else if (hiddenRatio >= 15 || trueMargin < 15) riskLevel = "moderate";

      return {
        ...p,
        apparentProfit: Number(apparent.toFixed(2)),
        apparentMarginPercent: Number(apparentMargin.toFixed(1)),
        gatewayFee: Number(gw.toFixed(2)),
        amortizedReturnLoss: Number(ret.toFixed(2)),
        totalHiddenCost: Number(hidden.toFixed(2)),
        trueNetProfit: Number(trueProfit.toFixed(2)),
        trueMarginPercent: Number(trueMargin.toFixed(1)),
        hiddenRatio: Number(hiddenRatio.toFixed(1)),
        riskLevel,
      };
    });
  }, [currentCatalog]);

  // Summary Metrics for the current section
  const summary = useMemo(() => {
    let totalHidden = 0;
    let totalApparent = 0;
    let totalTrue = 0;
    let totalRevenue = 0;
    let critical = 0;
    let moderate = 0;
    let low = 0;
    let shipTotal = 0;
    let pkgTotal = 0;
    let gwTotal = 0;
    let adTotal = 0;
    let retTotal = 0;

    auditedCatalog.forEach((p) => {
      totalRevenue += p.salePrice;
      totalApparent += p.apparentProfit;
      totalTrue += p.trueNetProfit;
      totalHidden += p.totalHiddenCost;
      shipTotal += p.carrierDeficit || 0;
      pkgTotal += (p.packagingCost || 0) + (p.handlingLabor || 0);
      gwTotal += p.gatewayFee;
      adTotal += (p.adSpendPerUnit || 0) + (p.discountPerUnit || 0);
      retTotal += p.amortizedReturnLoss;

      if (p.riskLevel === "critical") critical++;
      else if (p.riskLevel === "moderate") moderate++;
      else low++;
    });

    const avgHidden = auditedCatalog.length > 0 ? Number((totalHidden / auditedCatalog.length).toFixed(2)) : 0;
    const avgApparentMargin = totalRevenue > 0 ? Number(((totalApparent / totalRevenue) * 100).toFixed(1)) : 0;
    const avgTrueMargin = totalRevenue > 0 ? Number(((totalTrue / totalRevenue) * 100).toFixed(1)) : 0;
    const profitErosion = totalApparent > 0 ? Number(((totalHidden / totalApparent) * 100).toFixed(1)) : 0;

    const culprits = [
      { name: "Shipping Deficit", total: shipTotal },
      { name: "Packaging & Labor", total: pkgTotal },
      { name: "Payment Processor Fees", total: gwTotal },
      { name: "Advertising (CAC)", total: adTotal },
      { name: "Return Losses", total: retTotal },
    ].sort((a, b) => b.total - a.total);

    const largest = culprits[0] || { name: "Shipping Deficit", total: 0 };
    const largestPct = totalHidden > 0 ? Number(((largest.total / totalHidden) * 100).toFixed(0)) : 0;

    return {
      totalCatalog: auditedCatalog.length,
      totalHiddenDrain: Number(totalHidden.toFixed(2)),
      avgHiddenPerUnit: avgHidden,
      avgApparentMargin,
      avgTrueMargin,
      profitErosion,
      criticalCount: critical,
      moderateCount: moderate,
      lowCount: low,
      largestCulprit: `${largest.name} (${largestPct}%)`,
    };
  }, [auditedCatalog]);

  const auditCatalogItem = (item) => {
    if (!item) {
      return {
        salePrice: 0,
        apparentProfit: 0,
        totalHiddenCost: 0,
        trueNetProfit: 0,
        trueMarginPercent: 0,
      };
    }
    const price = Number(item.salePrice || 0);
    const cogs = Number(item.cogs || 0);
    const pkg = Number(item.packagingCost || 0) + Number(item.handlingLabor || 0);
    const ship = Number(item.carrierDeficit || 0);
    const gw = price > 0 ? price * Number(item.gatewayRate || 0.029) + Number(item.gatewayFixed || 0.3) : 0;
    const adAndPromo = Number(item.adSpendPerUnit || 0) + Number(item.discountPerUnit || 0);
    const ret = Number(item.returnRate || 0) * Number(item.returnCost || 0);
    const totalHiddenCost = pkg + ship + gw + adAndPromo + ret;
    const apparentProfit = price - cogs;
    const trueNetProfit = apparentProfit - totalHiddenCost;
    const trueMarginPercent = price > 0 ? (trueNetProfit / price) * 100 : 0;
    return { salePrice: price, apparentProfit, totalHiddenCost, trueNetProfit, trueMarginPercent };
  };

  const selectedCompMerchant = useMemo(
    () => merchantCatalog.find((p) => p.productId === comparisonMerchantId) || merchantCatalog[0] || null,
    [merchantCatalog, comparisonMerchantId]
  );

  const selectedCompRival = useMemo(
    () => competitorCatalog.find((c) => c.productId === comparisonCompetitorId) || competitorCatalog[0] || null,
    [competitorCatalog, comparisonCompetitorId]
  );

  const comparisonPairs = useMemo(() => {
    return competitorCatalog.map((c) => {
      const m = merchantCatalog.find((p) => p.productId === c.originalProductId) || merchantCatalog[0] || null;
      const mAudit = auditCatalogItem(m);
      const cAudit = auditCatalogItem(c);
      return {
        id: `${m?.productId || "none"}__${c.productId}`,
        merchant: m,
        competitor: c,
        mAudit,
        cAudit,
        profitEdge: mAudit.trueNetProfit - cAudit.trueNetProfit,
      };
    });
  }, [merchantCatalog, competitorCatalog]);

  const activeComparisonAudit = useMemo(() => {
    const mAudit = auditCatalogItem(selectedCompMerchant);
    const cAudit = auditCatalogItem(selectedCompRival);
    const hiddenGap = mAudit.totalHiddenCost - cAudit.totalHiddenCost;
    const profitEdge = mAudit.trueNetProfit - cAudit.trueNetProfit;
    const marginDiff = mAudit.trueMarginPercent - cAudit.trueMarginPercent;
    let verdict = "Select a Merchant product and a Competitor product to compare their hidden cost drain.";
    if (selectedCompMerchant && selectedCompRival) {
      if (cAudit.trueNetProfit <= 0 && mAudit.trueNetProfit > 0) {
        verdict = `${selectedCompRival.competitorStore} is bleeding $${Math.abs(cAudit.trueNetProfit).toFixed(2)}/unit after $${cAudit.totalHiddenCost.toFixed(2)} in hidden costs. Hold your price!`;
      } else if (hiddenGap > 1) {
        verdict = `Your store carries $${hiddenGap.toFixed(2)} more hidden cost drain per unit than ${selectedCompRival.competitorStore}.`;
      } else if (profitEdge >= 0) {
        verdict = `You hold a +$${profitEdge.toFixed(2)}/unit true net profit advantage (${marginDiff >= 0 ? "+" : ""}${marginDiff.toFixed(1)}% margin).`;
      } else {
        verdict = `${selectedCompRival.competitorStore} nets $${Math.abs(profitEdge).toFixed(2)}/unit more true profit.`;
      }
    }
    return { mAudit, cAudit, hiddenGap, profitEdge, marginDiff, verdict };
  }, [selectedCompMerchant, selectedCompRival]);

  const realTimeHiddenAudit = useMemo(() => {
    if (!realTimeProfit?.summary) return null;
    const s = realTimeProfit.summary;
    const breakdown = Array.isArray(realTimeProfit.productBreakdown) ? realTimeProfit.productBreakdown : [];
    const defaultPkg = parseFloat(settings.defaultPackagingCost || 1.8) || 0;
    const defaultLabor = parseFloat(settings.defaultHandlingLabor || 1.2) || 0;
    const defaultDeficit = parseFloat(settings.defaultCarrierDeficit || 0) || 0;
    const normId = (val) => {
      const str = String(val || "").trim();
      const match = str.match(/\/(\d+)$/);
      return match ? match[1] : str;
    };

    let totalPkgAndLabor = 0;
    let totalCarrierDeficit = 0;

    const enrichedBreakdown = breakdown.map((item) => {
      const targetPid = normId(item.productId);
      const targetVid = normId(item.variantId);
      const matched =
        merchantCatalog.find((m) => normId(m.productId) === targetPid && targetVid && normId(m.variantId) === targetVid) ||
        merchantCatalog.find((m) => targetPid && normId(m.productId) === targetPid) ||
        merchantCatalog.find((m) => m.sku && item.sku && m.sku === item.sku) ||
        merchantCatalog.find((m) => m.title && item.title && m.title === item.title);

      const units = Number(item.unitsSold || 0);
      const pkgLaborPerUnit = matched ? Number(matched.packagingCost || 0) + Number(matched.handlingLabor || 0) : defaultPkg + defaultLabor;
      const deficitPerUnit = matched ? Number(matched.carrierDeficit || 0) : defaultDeficit;
      const itemPkgLabor = pkgLaborPerUnit * units;
      const itemDeficit = deficitPerUnit * units;
      totalPkgAndLabor += itemPkgLabor;
      totalCarrierDeficit += itemDeficit;

      const netSales = Number(item.netSales || 0);
      const itemExtraHidden = itemPkgLabor + itemDeficit;
      const itemTrueNetProfit = Number(item.netProfit || 0) - itemExtraHidden;
      const itemTrueMargin = netSales > 0 ? Number(((itemTrueNetProfit / netSales) * 100).toFixed(1)) : 0;

      return {
        ...item,
        matchedProfile: matched || null,
        itemExtraHidden: Number(itemExtraHidden.toFixed(2)),
        itemAllCosts: Number((Number(item.totalCost || 0) + itemExtraHidden).toFixed(2)),
        itemTrueNetProfit: Number(itemTrueNetProfit.toFixed(2)),
        itemTrueMargin,
      };
    });

    const netSales = Number(s.netSales || 0);
    const totalCogs = Number(s.totalCogs || 0);
    const apparentProfit = netSales - totalCogs;
    const totalHiddenDrains =
      Number(s.totalShippingCost || 0) +
      Number(s.totalGatewayFee || 0) +
      Number(s.totalAdSpendAllocated || 0) +
      Number(s.totalSimDiscount || 0) +
      Number(s.totalReturnCost || 0) +
      totalPkgAndLabor +
      totalCarrierDeficit;
    const trueNetProfit = Number(s.netProfit || 0) - totalPkgAndLabor - totalCarrierDeficit;
    const trueMarginPercent = netSales > 0 ? Number(((trueNetProfit / netSales) * 100).toFixed(1)) : 0;
    const hiddenRatioPercent = netSales > 0 ? Number(((totalHiddenDrains / netSales) * 100).toFixed(1)) : 0;
    const avgHiddenPerOrder = Number(s.orderCount || 0) > 0 ? totalHiddenDrains / Number(s.orderCount) : 0;

    return {
      summary: {
        ...s,
        apparentProfit: Number(apparentProfit.toFixed(2)),
        totalPkgAndLabor: Number(totalPkgAndLabor.toFixed(2)),
        totalCarrierDeficit: Number(totalCarrierDeficit.toFixed(2)),
        totalHiddenDrains: Number(totalHiddenDrains.toFixed(2)),
        trueNetProfit: Number(trueNetProfit.toFixed(2)),
        trueMarginPercent,
        hiddenRatioPercent,
        avgHiddenPerOrder: Number(avgHiddenPerOrder.toFixed(2)),
      },
      productBreakdown: enrichedBreakdown,
    };
  }, [realTimeProfit, merchantCatalog, settings]);

  const filteredCatalog = useMemo(() => {
    return auditedCatalog.filter((p) => {
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        p.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (p.competitorStore && p.competitorStore.toLowerCase().includes(searchTerm.toLowerCase()));
      const matchRisk = riskFilter === "all" || p.riskLevel === riskFilter;
      return matchSearch && matchRisk;
    });
  }, [auditedCatalog, searchTerm, riskFilter]);

  // Save SKU fee override to MongoDB
  const handleSaveSkuOverride = async () => {
    if (!activeProduct.productId) return;
    try {
      setSaveStatus("Saving hidden cost profile...");
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/sku-override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          productId: activeProduct.productId,
          packagingCost: parseFloat(skuInputs.packagingCost) || 0,
          handlingLabor: parseFloat(skuInputs.handlingLabor) || 0,
          carrierDeficit: parseFloat(skuInputs.carrierDeficit) || 0,
          gatewayRate: parseFloat(skuInputs.gatewayRate) || 0.029,
          gatewayFixed: parseFloat(skuInputs.gatewayFixed) || 0.30,
          returnRate: parseFloat(skuInputs.returnRate) || 0.05,
          returnCost: parseFloat(skuInputs.returnCost) || 0,
        }),
      });
      if (res.ok) {
        setSaveStatus(
          selectedTab === 0
            ? "Saved SKU hidden cost profile!"
            : "Saved competitor hidden cost profile!"
        );
        fetchSummary();
      } else {
        setSaveStatus("Error saving.");
      }
    } catch (e) {
      setSaveStatus("Failed: " + e.message);
    }
    setTimeout(() => setSaveStatus(""), 3500);
  };

  // Save Store Defaults
  const handleSaveStoreDefaults = async () => {
    try {
      setSaveStatus("Saving store defaults...");
      const res = await fetch(`${BACKEND_URL}/api/hidden-costs/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          defaultPackagingCost: parseFloat(settings.defaultPackagingCost) || 1.80,
          defaultHandlingLabor: parseFloat(settings.defaultHandlingLabor) || 1.20,
          defaultCarrierDeficit: parseFloat(settings.defaultCarrierDeficit) || 2.50,
          defaultGatewayRate: parseFloat(settings.defaultGatewayRate) || 0.029,
          defaultGatewayFixed: parseFloat(settings.defaultGatewayFixed) || 0.30,
          defaultReturnRate: parseFloat(settings.defaultReturnRate) || 0.06,
          defaultReturnProcessingCost: parseFloat(settings.defaultReturnProcessingCost) || 15.00,
        }),
      });
      if (res.ok) {
        setSaveStatus("Store defaults saved!");
        setIsSettingsOpen(false);
        fetchSummary();
      }
    } catch (e) {
      setSaveStatus("Failed: " + e.message);
    }
    setTimeout(() => setSaveStatus(""), 3500);
  };

  const tabs = [
    {
      id: "merchant-own-store",
      content: `Merchant Own Store Calculation (${merchantCatalog.length})`,
      panelID: "merchant-own-store-panel",
    },
    {
      id: "competitor-store",
      content: `Competitor Store Calculation (${competitorCatalog.length})`,
      panelID: "competitor-store-panel",
    },
    {
      id: "comparison-product-calc",
      content: `Comparison Product Calculation (${comparisonPairs.length})`,
      panelID: "comparison-product-calc-panel",
    },
  ];

  const productSelectOptions = currentCatalog.map((p) => ({
    label: `${p.competitorStore ? `[${p.competitorStore}] ` : ""}${p.title} (${p.sku})`,
    value: p.productId,
  }));

  const riskFilterOptions = [
    { label: "All Vulnerabilities", value: "all" },
    { label: "Critical Leak (>25%)", value: "critical" },
    { label: "Moderate Drain (15-25%)", value: "moderate" },
    { label: "Low Impact (<15%)", value: "low" },
  ];

  const riskBadgeTone = (riskLevel) => {
    if (riskLevel === "low") return "success";
    if (riskLevel === "moderate") return "warning";
    return "critical";
  };

  const riskBadgeLabel = (riskLevel, criticalText = "CRITICAL LEAK") => {
    if (riskLevel === "critical") return criticalText;
    if (riskLevel === "moderate") return "MODERATE DRAIN";
    return "HEALTHY";
  };

  return (
    <Page
      fullWidth
      title="MarginPilot AI - Hidden Cost Detector"
      subtitle="Surfaces invisible shipping deficits, packaging, processor take-rates, ad CAC, and return losses for Merchant Own Store and Competitor Store products."
      secondaryActions={[
        {
          content: "Store Defaults",
          icon: SettingsIcon,
          onAction: () => setIsSettingsOpen(true),
        },
      ]}
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {loading ? (
          <PageLoadingState
            title="Loading Hidden Cost Detector..."
            description="Auditing invisible shipping deficits, processor take-rates, ad CAC, and return losses."
          />
        ) : (
          <BlockStack gap="500">
            {/* Real-Time Store Hidden Costs & Profit (Actual Orders) */}
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap>
                  <BlockStack gap="100">
                    <InlineStack gap="200" blockAlign="center">
                      <Text as="h2" variant="headingMd">
                        Real-Time Store Hidden Costs &amp; Profit (Actual Orders)
                      </Text>
                      <Badge tone={realTimeProfit?.totalSyncedOrdersInStore > 0 ? "success" : "info"}>
                        {`${realTimeProfit?.totalSyncedOrdersInStore || 0} Orders Synced`}
                      </Badge>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Actual units sold, shipping deficits, payment fees, ad CAC, discounts, refunds, and packaging/handling drains across your selected time period.
                    </Text>
                  </BlockStack>
                  <Button
                    variant="primary"
                    icon={RefreshIcon}
                    loading={rtLoading}
                    onClick={() => fetchRealTimeOrdersProfit(orderPeriod, customStart, customEnd)}
                  >
                    Refresh Order Audit
                  </Button>
                </InlineStack>

                <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                  <ButtonGroup variant="segmented">
                    {[
                      { id: "today", label: "Today" },
                      { id: "yesterday", label: "Yesterday" },
                      { id: "7d", label: "7 Days" },
                      { id: "30d", label: "30 Days" },
                      { id: "90d", label: "90 Days" },
                      { id: "year", label: "This Year" },
                      { id: "all", label: "All Time" },
                      { id: "custom", label: "Custom" },
                    ].map((opt) => (
                      <Button
                        key={opt.id}
                        pressed={orderPeriod === opt.id}
                        onClick={() => setOrderPeriod(opt.id)}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </ButtonGroup>

                  {orderPeriod === "custom" && (
                    <InlineStack gap="200" blockAlign="end" wrap>
                      <TextField
                        label="Start Date"
                        type="date"
                        value={customStart}
                        onChange={setCustomStart}
                        autoComplete="off"
                      />
                      <TextField
                        label="End Date"
                        type="date"
                        value={customEnd}
                        onChange={setCustomEnd}
                        autoComplete="off"
                      />
                      <Button onClick={() => fetchRealTimeOrdersProfit("custom", customStart, customEnd)}>
                        Apply Range
                      </Button>
                    </InlineStack>
                  )}
                </InlineStack>

                {realTimeHiddenAudit?.summary ? (
                  <BlockStack gap="400">
                    <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="100">
                          <InlineStack align="space-between">
                            <Text as="p" variant="bodySm" tone="subdued">Real Hidden Cost Drain</Text>
                            <Badge tone={realTimeHiddenAudit.summary.hiddenRatioPercent > 25 ? "critical" : "warning"}>
                              {`${realTimeHiddenAudit.summary.hiddenRatioPercent}% of sales`}
                            </Badge>
                          </InlineStack>
                          <Text as="p" variant="headingLg" tone="critical">
                            {fmtMoney(realTimeHiddenAudit.summary.totalHiddenDrains)}
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Avg {fmtMoney(realTimeHiddenAudit.summary.avgHiddenPerOrder)} hidden / order
                          </Text>
                        </BlockStack>
                      </Box>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="100">
                          <InlineStack align="space-between">
                            <Text as="p" variant="bodySm" tone="subdued">True Net Profit (After Hidden)</Text>
                            <Badge tone={realTimeHiddenAudit.summary.trueMarginPercent >= 15 ? "success" : "warning"}>
                              {`${realTimeHiddenAudit.summary.trueMarginPercent}% margin`}
                            </Badge>
                          </InlineStack>
                          <Text
                            as="p"
                            variant="headingLg"
                            tone={realTimeHiddenAudit.summary.trueNetProfit >= 0 ? "success" : "critical"}
                          >
                            {fmtMoney(realTimeHiddenAudit.summary.trueNetProfit)}
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Apparent Profit: {fmtMoney(realTimeHiddenAudit.summary.apparentProfit)}
                          </Text>
                        </BlockStack>
                      </Box>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="100">
                          <Text as="p" variant="bodySm" tone="subdued">Hidden Drain Breakdown</Text>
                          <Text as="p" variant="headingLg">
                            {fmtMoney(realTimeHiddenAudit.summary.netSales)}
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Ship {fmtMoney(realTimeHiddenAudit.summary.totalShippingCost + realTimeHiddenAudit.summary.totalCarrierDeficit)} · Fees {fmtMoney(realTimeHiddenAudit.summary.totalGatewayFee)} · Ads {fmtMoney(realTimeHiddenAudit.summary.totalAdSpendAllocated)} · Pkg/Lab {fmtMoney(realTimeHiddenAudit.summary.totalPkgAndLabor)} · Ret {fmtMoney(realTimeHiddenAudit.summary.totalReturnCost)}
                          </Text>
                        </BlockStack>
                      </Box>

                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="100">
                          <Text as="p" variant="bodySm" tone="subdued">Orders &amp; Units Audited</Text>
                          <Text as="p" variant="headingLg">
                            {realTimeHiddenAudit.summary.unitsSold} units
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Across {realTimeHiddenAudit.summary.orderCount} orders (AOV {fmtMoney(realTimeHiddenAudit.summary.avgOrderValue)})
                          </Text>
                        </BlockStack>
                      </Box>
                    </InlineGrid>

                    {realTimeHiddenAudit.productBreakdown?.length > 0 ? (
                      <IndexTable
                        resourceName={{ singular: "sold product", plural: "sold products" }}
                        itemCount={realTimeHiddenAudit.productBreakdown.slice(0, 10).length}
                        selectable={false}
                        headings={[
                          { title: "Product" },
                          { title: "Units Sold" },
                          { title: "Net Sales" },
                          { title: "Pkg &amp; Labor + Deficit" },
                          { title: "Total All Costs" },
                          { title: "True Net Profit" },
                          { title: "True Margin" },
                          { title: "Action" },
                        ]}
                      >
                        {realTimeHiddenAudit.productBreakdown.slice(0, 10).map((item, idx) => (
                          <IndexTable.Row id={`rt-hc-src-${item.productId}-${idx}`} key={`rt-hc-src-${item.productId}-${idx}`} position={idx}>
                            <IndexTable.Cell>
                              <Button
                                variant="plain"
                                textAlign="left"
                                onClick={() => handleSelectRealTimeProduct(item)}
                              >
                                <Text as="span" variant="bodyMd" fontWeight="semibold">
                                  {item.title}
                                </Text>
                              </Button>
                            </IndexTable.Cell>
                            <IndexTable.Cell>{item.unitsSold}</IndexTable.Cell>
                            <IndexTable.Cell>{fmtMoney(item.netSales)}</IndexTable.Cell>
                            <IndexTable.Cell>{fmtMoney(item.itemExtraHidden)}</IndexTable.Cell>
                            <IndexTable.Cell>{item.hasCostProfile ? fmtMoney(item.itemAllCosts) : "-"}</IndexTable.Cell>
                            <IndexTable.Cell>{item.hasCostProfile ? fmtMoney(item.itemTrueNetProfit) : "-"}</IndexTable.Cell>
                            <IndexTable.Cell>{item.hasCostProfile ? `${item.itemTrueMargin}%` : "-"}</IndexTable.Cell>
                            <IndexTable.Cell>
                              <InlineStack gap="150" wrap={false}>
                                <Button
                                  size="slim"
                                  icon={ViewIcon}
                                  onClick={() => handleOpenRtProductModal(item)}
                                >
                                  View
                                </Button>
                                {item.matchedProfile ? (
                                  <Button
                                    size="slim"
                                    onClick={() => {
                                      setSelectedTab(0);
                                      setSelectedMerchantProductId(item.matchedProfile.productId);
                                    }}
                                  >
                                    Inspect SKU
                                  </Button>
                                ) : (
                                  <Button
                                    size="slim"
                                    variant="primary"
                                    onClick={() => handleOpenRtCostModal(item)}
                                  >
                                    Set Costs
                                  </Button>
                                )}
                              </InlineStack>
                            </IndexTable.Cell>
                          </IndexTable.Row>
                        ))}
                      </IndexTable>
                    ) : (
                      <Banner tone="info">
                        No orders found in this time range.
                      </Banner>
                    )}
                  </BlockStack>
                ) : (
                  <Banner tone="warning">
                    Backend real-time order service unavailable. Ensure the backend server is running.
                  </Banner>
                )}
              </BlockStack>
            </Card>

            {/* Three-Tab Navigation: Merchant vs Competitor vs Comparison */}
            <Card padding="0">
              <Tabs
                tabs={tabs}
                selected={selectedTab}
                onSelect={(idx) => {
                  setSelectedTab(idx);
                  setSearchTerm("");
                }}
                fitted
              />
            </Card>

            {/* Doc Concept Banner */}
            <Banner
              tone="info"
              title="What Hidden Cost Detector Does (From App Specification)"
            >
              <Text as="p" variant="bodyMd">
                Identifies shipping deficits, transaction fees, packaging, labor, ad CAC, discounts, and return costs - the hidden drains that rarely appear on standard Shopify sales reports. Inspects the true margin gap for{" "}
                <Text as="span" fontWeight="bold">
                  {selectedTab === 0
                    ? "Merchant Own Store Calculation"
                    : selectedTab === 1
                      ? "Competitor Store Calculation"
                      : "Comparison Product Calculation"}
                </Text>
                .
              </Text>
            </Banner>

            {selectedTab === 2 ? (
              <BlockStack gap="500">
                <Card>
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                      <BlockStack gap="100">
                        <Text as="h2" variant="headingMd">
                          Comparison Product Calculation (Hidden Cost Arbitrage)
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Compare a Merchant Own Store product and a Competitor Store product head-to-head on hidden cost drain and true net profit.
                        </Text>
                      </BlockStack>
                      <Badge tone="info">Arbitrage Engine</Badge>
                    </InlineStack>

                    <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                      <Select
                        label="Select Merchant Own Store Product"
                        options={merchantCatalog.map((p) => ({
                          label: `${p.title} (${p.sku} • $${Number(p.salePrice || 0).toFixed(2)})`,
                          value: p.productId,
                        }))}
                        value={selectedCompMerchant?.productId || ""}
                        onChange={(val) => setComparisonMerchantId(val)}
                      />
                      <Select
                        label="Select Competitor Store Product"
                        options={competitorCatalog.map((c) => ({
                          label: `${c.competitorStore} - ${c.title} ($${Number(c.salePrice || 0).toFixed(2)})`,
                          value: c.productId,
                        }))}
                        value={selectedCompRival?.productId || ""}
                        onChange={(val) => setComparisonCompetitorId(val)}
                      />
                    </InlineGrid>

                    <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                      <Card>
                        <BlockStack gap="200">
                          <InlineStack align="space-between" blockAlign="center">
                            <Text as="h3" variant="headingSm">Merchant Store Product</Text>
                            <Badge tone="info">Your Store</Badge>
                          </InlineStack>
                          <Text as="p" variant="bodyMd" fontWeight="bold">
                            {selectedCompMerchant?.title || "No Merchant Product"}
                          </Text>
                          <Text as="p" variant="bodySm">
                            Price: <strong>${activeComparisonAudit.mAudit.salePrice.toFixed(2)}</strong> | Hidden Drain:{" "}
                            <Text as="span" tone="critical" fontWeight="bold">
                              -${activeComparisonAudit.mAudit.totalHiddenCost.toFixed(2)}
                            </Text>{" "}
                            | True Net:{" "}
                            <Text as="span" tone={activeComparisonAudit.mAudit.trueNetProfit >= 0 ? "success" : "critical"} fontWeight="bold">
                              ${activeComparisonAudit.mAudit.trueNetProfit.toFixed(2)} ({activeComparisonAudit.mAudit.trueMarginPercent.toFixed(1)}%)
                            </Text>
                          </Text>
                        </BlockStack>
                      </Card>

                      <Card>
                        <BlockStack gap="200">
                          <InlineStack align="space-between" blockAlign="center">
                            <Text as="h3" variant="headingSm">Competitor Target Product</Text>
                            <Badge tone="magic">{selectedCompRival?.competitorStore || "Competitor Store"}</Badge>
                          </InlineStack>
                          <Text as="p" variant="bodyMd" fontWeight="bold">
                            {selectedCompRival?.title || "No Competitor Product"}
                          </Text>
                          <Text as="p" variant="bodySm">
                            Price: <strong>${activeComparisonAudit.cAudit.salePrice.toFixed(2)}</strong> | Hidden Drain:{" "}
                            <Text as="span" tone="critical" fontWeight="bold">
                              -${activeComparisonAudit.cAudit.totalHiddenCost.toFixed(2)}
                            </Text>{" "}
                            | True Net:{" "}
                            <Text as="span" tone={activeComparisonAudit.cAudit.trueNetProfit >= 0 ? "success" : "critical"} fontWeight="bold">
                              ${activeComparisonAudit.cAudit.trueNetProfit.toFixed(2)} ({activeComparisonAudit.cAudit.trueMarginPercent.toFixed(1)}%)
                            </Text>
                          </Text>
                        </BlockStack>
                      </Card>
                    </InlineGrid>

                    <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                      <BlockStack gap="200">
                        <Text as="h3" variant="headingSm">AI Strategic Verdict</Text>
                        <Text as="p" variant="bodySm">{activeComparisonAudit.verdict}</Text>
                      </BlockStack>
                    </Box>
                  </BlockStack>
                </Card>

                <Card padding="0">
                  <Box padding="400">
                    <Text as="h3" variant="headingMd">
                      Comparison Hidden Cost Matrix ({comparisonPairs.length} pairs)
                    </Text>
                  </Box>
                  {comparisonPairs.length === 0 ? (
                    <Box padding="600">
                      <Text as="p" tone="subdued" alignment="center">
                        No paired Merchant and Competitor products found yet.
                      </Text>
                    </Box>
                  ) : (
                    <IndexTable
                      resourceName={{ singular: "comparison pair", plural: "comparison pairs" }}
                      itemCount={comparisonPairs.length}
                      headings={[
                        { title: "Your Product" },
                        { title: "Competitor Target" },
                        { title: "Hidden Drain (You vs Rival)" },
                        { title: "Your True Net" },
                        { title: "Rival True Net" },
                        { title: "Profit Edge" },
                        { title: "Action" },
                      ]}
                      selectable={false}
                    >
                      {comparisonPairs.map((pair, idx) => (
                        <IndexTable.Row id={pair.id} key={pair.id} position={idx}>
                          <IndexTable.Cell>{pair.merchant?.title || "N/A"}</IndexTable.Cell>
                          <IndexTable.Cell>{pair.competitor?.title} ({pair.competitor?.competitorStore})</IndexTable.Cell>
                          <IndexTable.Cell>${pair.mAudit.totalHiddenCost.toFixed(2)} vs ${pair.cAudit.totalHiddenCost.toFixed(2)}</IndexTable.Cell>
                          <IndexTable.Cell>${pair.mAudit.trueNetProfit.toFixed(2)} ({pair.mAudit.trueMarginPercent.toFixed(1)}%)</IndexTable.Cell>
                          <IndexTable.Cell>${pair.cAudit.trueNetProfit.toFixed(2)} ({pair.cAudit.trueMarginPercent.toFixed(1)}%)</IndexTable.Cell>
                          <IndexTable.Cell>{pair.profitEdge >= 0 ? `+$${pair.profitEdge.toFixed(2)}` : `-$${Math.abs(pair.profitEdge).toFixed(2)}`}</IndexTable.Cell>
                          <IndexTable.Cell>
                            <Button
                              size="slim"
                              onClick={() => {
                                if (pair.merchant?.productId) setComparisonMerchantId(pair.merchant.productId);
                                if (pair.competitor?.productId) setComparisonCompetitorId(pair.competitor.productId);
                              }}
                            >
                              Compare
                            </Button>
                          </IndexTable.Cell>
                        </IndexTable.Row>
                      ))}
                    </IndexTable>
                  )}
                </Card>
              </BlockStack>
            ) : (
              <>

                {/* Top Audit KPI Cards (Reflective of Active Section) */}
                <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                  <Card>
                    <BlockStack gap="100">
                      <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                        {selectedTab === 0 ? "TOTAL HIDDEN DRAIN (OWN STORE)" : "TOTAL COMPETITOR HIDDEN DRAIN"}
                      </Text>
                      <Text as="p" variant="headingLg" tone="critical">
                        ${summary.totalHiddenDrain.toFixed(2)}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Eats {summary.profitErosion}% of apparent profit across {summary.totalCatalog}{" "}
                        {selectedTab === 0 ? "saved SKUs" : "competitor items"}
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                        {selectedTab === 0 ? "REPORTED VS TRUE MARGIN" : "COMPETITOR APPARENT VS TRUE MARGIN"}
                      </Text>
                      <InlineStack gap="200" blockAlign="baseline">
                        <Text as="span" variant="headingMd" tone="subdued">
                          {summary.avgApparentMargin}%
                        </Text>
                        <Text as="span" variant="bodyMd" tone="subdued">
                          →
                        </Text>
                        <Text
                          as="span"
                          variant="headingLg"
                          tone={summary.avgTrueMargin > 15 ? "success" : "critical"}
                        >
                          {summary.avgTrueMargin}%
                        </Text>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        {selectedTab === 0
                          ? "Shopify apparent margin vs. true net margin"
                          : "Rival apparent margin vs. true pocketed net"}
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                        {selectedTab === 0 ? "CRITICAL LEAKAGE SKUS" : "CRITICAL LEAKAGE COMPETITORS"}
                      </Text>
                      <Text as="p" variant="headingLg" tone="critical">
                        {summary.criticalCount}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        &gt;25% hidden drain or negative true profit
                      </Text>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="100">
                      <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                        {selectedTab === 0 ? "LARGEST DRAIN CULPRIT" : "LARGEST COMPETITOR DRAIN"}
                      </Text>
                      <Text as="p" variant="headingMd" tone="info">
                        {summary.largestCulprit}
                      </Text>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Dominant hidden cost category
                      </Text>
                    </BlockStack>
                  </Card>
                </InlineGrid>

                {/* Worked Example from Spec Section 3 */}
                <Card>
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                      <Text as="h2" variant="headingMd">
                        The Margin Illusion: Where Does the Profit Actually Go?
                      </Text>
                      <Badge tone="info">Spec Worked Example ($50 Sale Price)</Badge>
                    </InlineStack>

                    <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                      <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                        <BlockStack gap="200">
                          <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                            1. SHOPIFY REPORT (WHAT YOU SEE)
                          </Text>
                          <Text as="p" variant="bodySm">
                            Sale Price: <Text as="span" fontWeight="bold">$50.00</Text>
                          </Text>
                          <Text as="p" variant="bodySm">
                            Less Product Cost (COGS): <Text as="span" fontWeight="bold">-$18.00</Text>
                          </Text>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              Apparent Profit:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold" tone="info">
                              $32.00 (64% Gross)
                            </Text>
                          </InlineStack>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Standard sales reports make this product look highly profitable.
                          </Text>
                        </BlockStack>

                        <BlockStack gap="150">
                          <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                            2. HIDDEN COSTS (WHAT IS HIDDEN)
                          </Text>
                          <Text as="p" variant="bodySm">
                            • Shipping deficit (carrier vs charged): <Text as="span" fontWeight="bold">-$9.50</Text>
                          </Text>
                          <Text as="p" variant="bodySm">
                            • Payment transaction fees: <Text as="span" fontWeight="bold">-$1.75</Text>
                          </Text>
                          <Text as="p" variant="bodySm">
                            • Packaging &amp; handling labor: <Text as="span" fontWeight="bold">-$3.00</Text>
                          </Text>
                          <Text as="p" variant="bodySm">
                            • Advertising CAC expense: <Text as="span" fontWeight="bold">-$12.00</Text>
                          </Text>
                          <Text as="p" variant="bodySm">
                            • Promo discounts &amp; returns: <Text as="span" fontWeight="bold">-$2.75</Text>
                          </Text>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              Total Hidden Leak:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">
                              -$29.00
                            </Text>
                          </InlineStack>
                        </BlockStack>

                        <BlockStack gap="200">
                          <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                            3. TRUE NET PROFIT (WHAT YOU KEEP)
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Apparent Profit: $32.00
                          </Text>
                          <Text as="p" variant="bodySm" tone="critical">
                            Less Hidden Costs: -$29.00
                          </Text>
                          <Divider />
                          <InlineStack align="space-between">
                            <Text as="span" variant="bodyMd" fontWeight="bold">
                              True Net Profit:
                            </Text>
                            <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">
                              $3.00 (6% Net)
                            </Text>
                          </InlineStack>
                          <Banner tone="critical">
                            <Text as="p" variant="bodySm" fontWeight="semibold">
                              $29.00 Hidden Profit Gap (90.6% of apparent profit evaporated!)
                            </Text>
                          </Banner>
                        </BlockStack>
                      </InlineGrid>
                    </Box>
                  </BlockStack>
                </Card>

                {/* Interactive Hidden Cost Inspector & Fee Breakdown */}
                <Box ref={inspectorRef} id="hidden-cost-inspector">
                  <Card>
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                        <BlockStack gap="100">
                          <InlineStack gap="200" blockAlign="center" wrap>
                            <Badge
                              tone={selectedTab === 0 ? "info" : "warning"}
                              icon={selectedTab === 0 ? StoreIcon : ProductIcon}
                            >
                              {selectedTab === 0 ? "Merchant Own Store" : "Competitor Store"}
                            </Badge>
                            <Text as="h2" variant="headingMd">
                              {selectedTab === 0
                                ? "Merchant SKU Hidden Cost Inspector & Fee Breakdown"
                                : "Competitor Store Hidden Cost Inspector & Fee Breakdown"}
                            </Text>
                          </InlineStack>
                          <Text as="p" variant="bodySm" tone="subdued">
                            {selectedTab === 0
                              ? "Inspect the invisible cost footprint for any saved product in your store based on Merchant Own Store Calculation."
                              : "Simulate and inspect the hidden operational fee burden of competitor store products configured in Competitor Store Calculation."}
                          </Text>
                        </BlockStack>

                        {currentCatalog.length > 0 && (
                          <InlineStack gap="200" blockAlign="center">
                            <Text as="span" variant="bodySm" fontWeight="semibold">
                              {selectedTab === 0 ? "Select Saved SKU:" : "Select Competitor SKU:"}
                            </Text>
                            <Select
                              label="Select SKU"
                              labelHidden
                              options={productSelectOptions}
                              value={activeProduct.productId}
                              onChange={(val) => {
                                const found = currentCatalog.find((p) => p.productId === val);
                                if (found) handleSelectProduct(found);
                              }}
                            />
                          </InlineStack>
                        )}
                      </InlineStack>

                      {currentCatalog.length === 0 ? (
                        <Box background="bg-surface-secondary" padding="500" borderRadius="200">
                          <Text as="p" variant="bodyMd" tone="subdued" alignment="center">
                            {selectedTab === 0
                              ? "No saved products available to audit. Please save a product profile in the AI Profit Calculator first."
                              : "No competitor store products found. Add a competitor profile under Competitor Store Calculation in the AI Profit Calculator."}
                          </Text>
                        </Box>
                      ) : (
                        <BlockStack gap="400">
                          {/* Active product banner */}
                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                              <InlineStack gap="300" blockAlign="center" wrap={false}>
                                {activeProduct.imageUrl ? (
                                  <Thumbnail source={activeProduct.imageUrl} alt={activeProduct.title} size="small" />
                                ) : (
                                  <Box background="bg-surface" padding="200" borderRadius="200">
                                    <Icon source={selectedTab === 0 ? PackageIcon : ProductIcon} tone="subdued" />
                                  </Box>
                                )}
                                <BlockStack gap="050">
                                  <InlineStack gap="200" blockAlign="center" wrap>
                                    <Text as="span" variant="bodyMd" fontWeight="bold">
                                      Auditing: {activeProduct.title}
                                    </Text>
                                    {activeProduct.competitorStore && (
                                      <Badge tone="warning">{activeProduct.competitorStore}</Badge>
                                    )}
                                    <Badge>{`SKU: ${activeProduct.sku}`}</Badge>
                                    <Badge tone={selectedTab === 0 ? "success" : "warning"}>
                                      {selectedTab === 0 ? "Merchant Own Store" : "Competitor Store"}
                                    </Badge>
                                  </InlineStack>
                                  {activeProduct.merchantTitle && (
                                    <Text as="p" variant="bodySm" tone="subdued">
                                      Benchmarked against Own SKU:{" "}
                                      <Text as="span" fontWeight="bold">
                                        {activeProduct.merchantSku}
                                      </Text>{" "}
                                      ({activeProduct.merchantTitle})
                                    </Text>
                                  )}
                                  <Text as="p" variant="bodySm" tone="subdued">
                                    Sale Price: <Text as="span" fontWeight="bold">${calc.price.toFixed(2)}</Text> | Base COGS:{" "}
                                    <Text as="span" fontWeight="bold">${calc.cogs.toFixed(2)}</Text> | Apparent Profit:{" "}
                                    <Text as="span" fontWeight="bold">
                                      ${calc.apparentProfit.toFixed(2)} ({calc.apparentMarginPercent}%)
                                    </Text>
                                  </Text>
                                </BlockStack>
                              </InlineStack>

                              <Badge tone={riskBadgeTone(calc.riskLevel)}>
                                {riskBadgeLabel(calc.riskLevel, "CRITICAL RISK")}
                              </Badge>
                            </InlineStack>
                          </Box>

                          <InlineGrid columns={{ xs: 1, md: 2 }} gap="500">
                            {/* Left: Input Levers */}
                            <BlockStack gap="300">
                              <Text as="h3" variant="headingSm">
                                Itemized Operational Costs (Per Unit)
                              </Text>
                              <InlineGrid columns={2} gap="300">
                                <DollarField
                                  label="Box & Packaging ($)"
                                  step={0.1}
                                  value={skuInputs.packagingCost}
                                  onChange={(val) => updateSkuInput("packagingCost", val)}
                                  error={costInputErrors.packagingCost}
                                  helpText="Box, mailer, tape"
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Packing Labor ($)"
                                  step={0.1}
                                  value={skuInputs.handlingLabor}
                                  onChange={(val) => updateSkuInput("handlingLabor", val)}
                                  error={costInputErrors.handlingLabor}
                                  helpText="Fulfillment labor"
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Carrier Deficit ($)"
                                  step={0.1}
                                  value={skuInputs.carrierDeficit}
                                  onChange={(val) => updateSkuInput("carrierDeficit", val)}
                                  error={costInputErrors.carrierDeficit}
                                  helpText="Carrier minus charged"
                                  autoComplete="off"
                                />
                                <PercentageRateField
                                  label="Gateway Rate (%)"
                                  step={0.1}
                                  value={skuInputs.gatewayRate}
                                  onChange={(val) => updateSkuInput("gatewayRate", val)}
                                  error={costInputErrors.gatewayRate}
                                  helpText="Processor % fee (e.g. 2.9 for 2.9%)"
                                />
                                <DollarField
                                  label="Ad CAC Expense ($)"
                                  step={0.5}
                                  value={skuInputs.adSpendPerUnit}
                                  onChange={(val) => updateSkuInput("adSpendPerUnit", val)}
                                  error={costInputErrors.adSpendPerUnit}
                                  helpText="Marketing CAC per unit"
                                  autoComplete="off"
                                />
                                <DollarField
                                  label="Discounts & Promo ($)"
                                  step={0.5}
                                  value={skuInputs.discountPerUnit}
                                  onChange={(val) => updateSkuInput("discountPerUnit", val)}
                                  error={costInputErrors.discountPerUnit}
                                  helpText="Average markdown"
                                  autoComplete="off"
                                />
                                <PercentageRateField
                                  label="Return Rate (%)"
                                  step={0.1}
                                  value={skuInputs.returnRate}
                                  onChange={(val) => updateSkuInput("returnRate", val)}
                                  error={costInputErrors.returnRate}
                                  helpText="Return / refund rate (e.g. 6 for 6%)"
                                />
                                <DollarField
                                  label="Return Cost ($)"
                                  step={1}
                                  value={skuInputs.returnCost}
                                  onChange={(val) => updateSkuInput("returnCost", val)}
                                  error={costInputErrors.returnCost}
                                  helpText="Processing cost / unit"
                                  autoComplete="off"
                                />
                              </InlineGrid>
                            </BlockStack>

                            {/* Right: Outcome Card */}
                            <Box
                              background={
                                calc.riskLevel === "low"
                                  ? "bg-surface-success"
                                  : calc.riskLevel === "moderate"
                                    ? "bg-surface-warning"
                                    : "bg-surface-critical"
                              }
                              padding="400"
                              borderRadius="200"
                            >
                              <BlockStack gap="400">
                                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                                  <Text as="h3" variant="headingSm">
                                    True Loaded Profit Outcome
                                  </Text>
                                  <Badge tone={riskBadgeTone(calc.riskLevel)}>
                                    {`${calc.hiddenRatio}% HIDDEN DRAIN`}
                                  </Badge>
                                </InlineStack>

                                <InlineStack gap="200" blockAlign="baseline" wrap>
                                  <Text
                                    as="span"
                                    variant="headingXl"
                                    tone={calc.trueProfit > 0 ? "success" : "critical"}
                                  >
                                    ${Math.max(0, calc.trueProfit).toFixed(2)}
                                  </Text>
                                  <Text
                                    as="span"
                                    variant="headingSm"
                                    tone={calc.trueProfit > 0 ? "success" : "critical"}
                                  >
                                    ({Math.max(0, calc.trueMargin)}% Net Margin)
                                  </Text>
                                </InlineStack>

                                <Text as="p" variant="bodySm" tone="subdued">
                                  Apparent Profit: <Text as="span" fontWeight="bold">${calc.apparentProfit.toFixed(2)}</Text> | Hidden Leak:{" "}
                                  <Text as="span" fontWeight="bold">-${calc.totalHidden.toFixed(2)}</Text> ({calc.profitErosion}% eroded)
                                </Text>

                                {/* Waterfall absorption bar */}
                                <BlockStack gap="200">
                                  <Text as="span" variant="bodySm" fontWeight="semibold">
                                    Revenue Absorption Waterfall ({calc.hiddenRatio}% Hidden Drain)
                                  </Text>
                                  <ProgressBar
                                    progress={Math.min(100, Math.max(0, calc.hiddenRatio))}
                                    tone={calc.riskLevel === "low" ? "success" : "critical"}
                                    size="medium"
                                  />
                                  <InlineStack gap="150" wrap>
                                    <Badge tone="info">{`COGS ${calc.pct(calc.cogs)}%`}</Badge>
                                    <Badge>{`Packaging ${calc.pct(calc.packagingAndHandling)}%`}</Badge>
                                    <Badge tone="warning">{`Shipping Gap ${calc.pct(calc.shipDeficit)}%`}</Badge>
                                    <Badge>{`Gateway ${calc.pct(calc.gatewayFee)}%`}</Badge>
                                    <Badge tone="critical">{`Returns ${calc.pct(calc.returnLoss)}%`}</Badge>
                                  </InlineStack>
                                </BlockStack>

                                {/* Diagnostic Alerts */}
                                {calc.diagnosticAlerts.length > 0 && (
                                  <Box background="bg-surface" padding="300" borderRadius="200">
                                    <BlockStack gap="100">
                                      <Text as="p" variant="bodySm" fontWeight="bold">
                                        Detected Leakage Points:
                                      </Text>
                                      {calc.diagnosticAlerts.map((msg, i) => (
                                        <Text key={i} as="p" variant="bodySm" tone="subdued">
                                          • {msg}
                                        </Text>
                                      ))}
                                    </BlockStack>
                                  </Box>
                                )}

                                <Button variant="primary" fullWidth onClick={handleSaveSkuOverride}>
                                  {selectedTab === 0
                                    ? "Save SKU Hidden Cost Profile"
                                    : "Save Competitor Hidden Cost Profile"}
                                </Button>

                                {saveStatus && (
                                  <Banner tone="success" onDismiss={() => setSaveStatus("")}>
                                    <Text as="p" variant="bodySm">
                                      {saveStatus}
                                    </Text>
                                  </Banner>
                                )}
                              </BlockStack>
                            </Box>
                          </InlineGrid>
                        </BlockStack>
                      )}
                    </BlockStack>
                  </Card>
                </Box>

                {/* Catalog Matrix */}
                <Card padding="0">
                  <Box padding="400">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                      <BlockStack gap="050">
                        <Text as="h2" variant="headingMd">
                          {selectedTab === 0
                            ? "Catalog Hidden Cost Vulnerability Matrix - Merchant Own Store Products"
                            : "Competitor Hidden Cost Vulnerability Matrix - Competitor Store Product"}
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          {selectedTab === 0
                            ? `Displays saved products from the AI Profit Calculator (${auditedCatalog.length} products). Click any product in the list to load it into the inspector above.`
                            : `Displays competitor products evaluated by loaded hidden costs (${auditedCatalog.length} products). Click any product in the list to load it into the inspector above.`}
                        </Text>
                      </BlockStack>

                      <InlineStack gap="300" wrap>
                        <Box minWidth="210px">
                          <TextField
                            label="Search products"
                            labelHidden
                            placeholder={
                              selectedTab === 0 ? "Search saved products..." : "Search competitor store or SKU..."
                            }
                            value={searchTerm}
                            onChange={setSearchTerm}
                            prefix={<Icon source={SearchIcon} />}
                            clearButton
                            onClearButtonClick={() => setSearchTerm("")}
                            autoComplete="off"
                          />
                        </Box>
                        <Select
                          label="Vulnerability filter"
                          labelHidden
                          options={riskFilterOptions}
                          value={riskFilter}
                          onChange={setRiskFilter}
                        />
                      </InlineStack>
                    </InlineStack>
                  </Box>

                  {filteredCatalog.length === 0 ? (
                    <Box padding="600">
                      <EmptyState heading="No products found" image="">
                        <Text as="p" variant="bodyMd" tone="subdued">
                          {auditedCatalog.length === 0
                            ? selectedTab === 0
                              ? "No saved products found in AI Profit Calculator. Save a product profile in the AI Profit Calculator first."
                              : "No competitor store products found. Add a competitor profile under Competitor Store Calculation in the AI Profit Calculator."
                            : "No products match the search filter."}
                        </Text>
                      </EmptyState>
                    </Box>
                  ) : (
                    <IndexTable
                      resourceName={{ singular: "product", plural: "products" }}
                      itemCount={filteredCatalog.length}
                      selectable={false}
                      headings={[
                        { title: selectedTab === 0 ? "Product / SKU" : "Competitor Product & Store" },
                        { title: "Price" },
                        { title: "COGS" },
                        { title: "Apparent Profit" },
                        { title: "Packaging" },
                        { title: "Shipping Gap" },
                        { title: "Gateway" },
                        { title: "Ad & Promo" },
                        { title: "Returns" },
                        { title: "Hidden Drain" },
                        { title: "True Net Profit" },
                        { title: "Status" },
                        { title: "Action" },
                      ]}
                    >
                      {filteredCatalog.map((p, index) => {
                        const isSelected = p.productId === activeProduct.productId;
                        return (
                          <IndexTable.Row
                            id={p.productId}
                            key={p.productId}
                            position={index}
                            selected={isSelected}
                            onClick={() => handleSelectProduct(p)}
                          >
                            <IndexTable.Cell>
                              <InlineStack gap="300" blockAlign="center" wrap={false}>
                                {p.imageUrl ? (
                                  <Thumbnail source={p.imageUrl} alt={p.title} size="small" />
                                ) : (
                                  <Box background="bg-surface-secondary" padding="200" borderRadius="200">
                                    <Icon source={selectedTab === 0 ? PackageIcon : ProductIcon} tone="subdued" />
                                  </Box>
                                )}
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodyMd" fontWeight="bold">
                                    {p.title}
                                  </Text>
                                  <Text as="span" variant="bodySm" tone="subdued">
                                    {p.competitorStore ? (
                                      <Text as="span" fontWeight="bold" tone="caution">
                                        {p.competitorStore} •{" "}
                                      </Text>
                                    ) : null}
                                    SKU: {p.sku}
                                    {p.merchantSku ? ` (vs ${p.merchantSku})` : ""}
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                            </IndexTable.Cell>

                            <IndexTable.Cell>
                              <Text as="span" fontWeight="semibold">
                                ${p.salePrice.toFixed(2)}
                              </Text>
                            </IndexTable.Cell>

                            <IndexTable.Cell>${p.cogs.toFixed(2)}</IndexTable.Cell>

                            <IndexTable.Cell>
                              <Text as="span" tone="subdued" fontWeight="semibold">
                                ${p.apparentProfit.toFixed(2)} ({p.apparentMarginPercent}%)
                              </Text>
                            </IndexTable.Cell>

                            <IndexTable.Cell>${(p.packagingCost + p.handlingLabor).toFixed(2)}</IndexTable.Cell>
                            <IndexTable.Cell>${p.carrierDeficit.toFixed(2)}</IndexTable.Cell>
                            <IndexTable.Cell>${p.gatewayFee.toFixed(2)}</IndexTable.Cell>
                            <IndexTable.Cell>${((p.adSpendPerUnit || 0) + (p.discountPerUnit || 0)).toFixed(2)}</IndexTable.Cell>
                            <IndexTable.Cell>${p.amortizedReturnLoss.toFixed(2)}</IndexTable.Cell>

                            <IndexTable.Cell>
                              <Text
                                as="span"
                                fontWeight="bold"
                                tone={p.hiddenRatio > 25 ? "critical" : p.hiddenRatio > 15 ? "caution" : "subdued"}
                              >
                                ${p.totalHiddenCost.toFixed(2)} ({p.hiddenRatio}%)
                              </Text>
                            </IndexTable.Cell>

                            <IndexTable.Cell>
                              <Text
                                as="span"
                                fontWeight="bold"
                                tone={p.trueNetProfit > 0 ? "success" : "critical"}
                              >
                                ${p.trueNetProfit.toFixed(2)} ({p.trueMarginPercent}%)
                              </Text>
                            </IndexTable.Cell>

                            <IndexTable.Cell>
                              <Badge tone={riskBadgeTone(p.riskLevel)}>
                                {riskBadgeLabel(p.riskLevel, "CRITICAL LEAK")}
                              </Badge>
                            </IndexTable.Cell>

                            <IndexTable.Cell>
                              <Box onClick={(e) => e.stopPropagation()}>
                                <InlineStack gap="150" wrap={false}>
                                  <Button
                                    size="slim"
                                    icon={EditIcon}
                                    onClick={() => handleOpenEdit(p)}
                                  >
                                    Edit
                                  </Button>
                                  <Button
                                    size="slim"
                                    tone="critical"
                                    icon={DeleteIcon}
                                    onClick={() => handleOpenDelete(p)}
                                  >
                                    Delete
                                  </Button>
                                  <Button
                                    size="slim"
                                    variant={isSelected ? "primary" : "secondary"}
                                    onClick={() => handleSelectProduct(p)}
                                  >
                                    {isSelected
                                      ? "Inspecting"
                                      : selectedTab === 0
                                        ? "Inspect SKU"
                                        : "Inspect Competitor"}
                                  </Button>
                                </InlineStack>
                              </Box>
                            </IndexTable.Cell>
                          </IndexTable.Row>
                        );
                      })}
                    </IndexTable>
                  )}
                </Card>
              </>
            )}

            {/* Settings Modal */}
            <Modal
              open={isSettingsOpen}
              onClose={() => setIsSettingsOpen(false)}
              title="Store-wide Hidden Cost Default Rates"
              primaryAction={{
                content: "Save Defaults",
                onAction: handleSaveStoreDefaults,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setIsSettingsOpen(false),
                },
              ]}
            >
              <Modal.Section>
                <Box paddingInline={{ xs: "300", sm: "0" }}>
                  <BlockStack gap="400">
                    <Text as="p" variant="bodySm" tone="subdued">
                      Configure baseline defaults for operational expenses that do not appear in product supplier invoices.
                    </Text>

                    <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                      <DollarField
                        label="Default Packaging ($)"
                        step={0.1}
                        value={settings.defaultPackagingCost}
                        onChange={(val) => setSettings({ ...settings, defaultPackagingCost: val })}
                        autoComplete="off"
                      />
                      <DollarField
                        label="Default Handling Labor ($)"
                        step={0.1}
                        value={settings.defaultHandlingLabor}
                        onChange={(val) => setSettings({ ...settings, defaultHandlingLabor: val })}
                        autoComplete="off"
                      />
                      <DollarField
                        label="Carrier Deficit ($)"
                        step={0.1}
                        value={settings.defaultCarrierDeficit}
                        onChange={(val) => setSettings({ ...settings, defaultCarrierDeficit: val })}
                        autoComplete="off"
                      />
                      <PercentageRateField
                        label="Gateway Rate (%)"
                        step={0.1}
                        value={settings.defaultGatewayRate}
                        onChange={(val) => setSettings({ ...settings, defaultGatewayRate: val })}
                        helpText="e.g. 2.9 for 2.9%"
                      />
                      <PercentageRateField
                        label="Return Rate (%)"
                        step={0.1}
                        value={settings.defaultReturnRate}
                        onChange={(val) => setSettings({ ...settings, defaultReturnRate: val })}
                        helpText="e.g. 6 for 6%"
                      />
                      <DollarField
                        label="Return Processing Cost ($)"
                        step={1}
                        value={settings.defaultReturnProcessingCost}
                        onChange={(val) => setSettings({ ...settings, defaultReturnProcessingCost: val })}
                        autoComplete="off"
                      />
                    </InlineGrid>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>

            {/* Edit Product / Competitor Modal */}
            <Modal
              open={Boolean(editModalOpen && editData && editModalCalc)}
              onClose={() => setEditModalOpen(false)}
              title={
                editData
                  ? editData.isCompetitor
                    ? `Edit Competitor Hidden Costs - ${editData.title}`
                    : `Edit Hidden Cost Profile - ${editData.title}`
                  : "Edit Hidden Cost Profile"
              }
              size="large"
              primaryAction={{
                content: "Save Changes",
                onAction: handleSaveEdit,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setEditModalOpen(false),
                },
              ]}
            >
              {editData && editModalCalc && (
                <Modal.Section>
                  <Box paddingInline={{ xs: "300", sm: "0" }}>
                    <BlockStack gap="400">
                      <Text as="p" variant="bodySm" tone="subdued">
                        Adjust unit price, supplier cost, and hidden fee factors for this SKU. MarginPilot recalculates true net pocket margin in real-time.
                      </Text>

                      {/* Live Real-Time Recalculated Metric Strip */}
                      <Banner tone={riskBadgeTone(editModalCalc.riskLevel)}>
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodySm" fontWeight="bold">
                              STATUS: {editModalCalc.riskLevel.toUpperCase()}
                            </Text>
                            <Text as="span" variant="headingSm">
                              True Net: ${editModalCalc.trueNetProfit.toFixed(2)} ({editModalCalc.trueMarginPercent}%)
                            </Text>
                          </BlockStack>
                          <BlockStack gap="050" inlineAlign="end">
                            <Text as="span" variant="bodySm">
                              Apparent: <Text as="span" fontWeight="bold">${editModalCalc.apparentProfit.toFixed(2)}</Text> ({editModalCalc.apparentMarginPercent}%)
                            </Text>
                            <Text as="span" variant="bodySm">
                              Hidden Drain: <Text as="span" fontWeight="bold">${editModalCalc.totalHidden.toFixed(2)}</Text> ({editModalCalc.hiddenRatio}%)
                            </Text>
                          </BlockStack>
                        </InlineStack>
                      </Banner>

                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        {editData.isCompetitor ? (
                          <>
                            <TextField
                              label="Competitor Store"
                              value={editData.competitorStore}
                              onChange={(val) => setEditData({ ...editData, competitorStore: val })}
                              autoComplete="off"
                            />
                            <TextField
                              label="Product Title"
                              value={editData.title}
                              onChange={(val) => setEditData({ ...editData, title: val })}
                              autoComplete="off"
                            />
                          </>
                        ) : (
                          <>
                            <TextField
                              label="Product Title"
                              value={editData.title}
                              onChange={(val) => setEditData({ ...editData, title: val })}
                              autoComplete="off"
                            />
                            <TextField
                              label="SKU"
                              value={editData.sku}
                              onChange={(val) => setEditData({ ...editData, sku: val })}
                              autoComplete="off"
                            />
                          </>
                        )}

                        <DollarField
                          label="Sale Price ($)"
                          step={0.01}
                          value={editData.salePrice}
                          onChange={(val) => setEditData({ ...editData, salePrice: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="COGS / Supplier Cost ($)"
                          step={0.01}
                          value={editData.cogs}
                          onChange={(val) => setEditData({ ...editData, cogs: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Packaging Material ($)"
                          step={0.1}
                          value={editData.packagingCost}
                          onChange={(val) => setEditData({ ...editData, packagingCost: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Handling Labor ($)"
                          step={0.1}
                          value={editData.handlingLabor}
                          onChange={(val) => setEditData({ ...editData, handlingLabor: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Shipping Deficit / Gap ($)"
                          step={0.1}
                          value={editData.carrierDeficit}
                          onChange={(val) => setEditData({ ...editData, carrierDeficit: val })}
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Gateway Rate (%)"
                          step={0.1}
                          value={editData.gatewayRate}
                          onChange={(val) => setEditData({ ...editData, gatewayRate: val })}
                          helpText="e.g. 2.9 for 2.9%"
                        />
                        <DollarField
                          label="Ad Spend / CAC Per Unit ($)"
                          step={0.5}
                          value={editData.adSpendPerUnit}
                          onChange={(val) => setEditData({ ...editData, adSpendPerUnit: val })}
                          autoComplete="off"
                        />
                        <DollarField
                          label="Discount / Promo Per Unit ($)"
                          step={0.5}
                          value={editData.discountPerUnit}
                          onChange={(val) => setEditData({ ...editData, discountPerUnit: val })}
                          autoComplete="off"
                        />
                        <PercentageRateField
                          label="Return Rate (%)"
                          step={0.1}
                          value={editData.returnRate}
                          onChange={(val) => setEditData({ ...editData, returnRate: val })}
                          helpText="e.g. 6 for 6%"
                        />
                        <DollarField
                          label="Return Processing Cost ($)"
                          step={1}
                          value={editData.returnCost}
                          onChange={(val) => setEditData({ ...editData, returnCost: val })}
                          autoComplete="off"
                        />
                      </InlineGrid>
                    </BlockStack>
                  </Box>
                </Modal.Section>
              )}
            </Modal>

            {/* Delete Confirmation Modal */}
            <Modal
              open={Boolean(deleteModalOpen && deleteItem)}
              onClose={() => {
                setDeleteModalOpen(false);
                setDeleteItem(null);
              }}
              title="Delete Hidden Cost Profile"
              primaryAction={{
                content: "Delete Profile",
                destructive: true,
                onAction: handleConfirmDelete,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => {
                    setDeleteModalOpen(false);
                    setDeleteItem(null);
                  },
                },
              ]}
            >
              {deleteItem && (
                <Modal.Section>
                  <Box paddingInline={{ xs: "300", sm: "0" }}>
                    <BlockStack gap="300">
                      <Banner tone="critical">
                        <BlockStack gap="100">
                          <Text as="p" variant="bodyMd" fontWeight="bold">
                            Are you sure you want to delete {deleteItem.title}?
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            {deleteItem.competitorStore
                              ? `Competitor store: ${deleteItem.competitorStore}`
                              : `SKU: ${deleteItem.sku || "N/A"}`}
                          </Text>
                        </BlockStack>
                      </Banner>
                      <Text as="p" variant="bodySm" tone="subdued">
                        This will remove the product and all associated SKU-level hidden cost overrides from the Hidden Cost Detector.
                      </Text>
                    </BlockStack>
                  </Box>
                </Modal.Section>
              )}
            </Modal>

            {/* Set Costs & Hidden Costs Modal */}
            <Modal
              open={Boolean(rtCostModalItem)}
              onClose={() => setRtCostModalItem(null)}
              title={`Set Costs & Hidden Costs — ${rtCostModalItem?.title || ""}`}
              primaryAction={{
                content: "Save Costs & Audit",
                onAction: handleSaveRtProductCosts,
              }}
              secondaryActions={[
                {
                  content: "Cancel",
                  onAction: () => setRtCostModalItem(null),
                },
              ]}
            >
              <Modal.Section>
                <BlockStack gap="400">
                  <Text as="p" variant="bodySm" tone="subdued">
                    Set the COGS and hidden operational costs for <strong>{rtCostModalItem?.title}</strong> so real-time synced orders compute true net profit and hidden drain.
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <DollarField label="Sale Price ($)" value={rtCostForm.salePrice} onChange={(val) => setRtCostForm((prev) => ({ ...prev, salePrice: val }))} autoComplete="off" />
                    <DollarField label="Product Cost / COGS ($)" value={rtCostForm.cogs} onChange={(val) => setRtCostForm((prev) => ({ ...prev, cogs: val }))} autoComplete="off" />
                    <DollarField label="Base Shipping Cost ($)" value={rtCostForm.shippingCost} onChange={(val) => setRtCostForm((prev) => ({ ...prev, shippingCost: val }))} autoComplete="off" />
                    <DollarField label="Carrier Shipping Deficit ($)" value={rtCostForm.carrierDeficit} onChange={(val) => setRtCostForm((prev) => ({ ...prev, carrierDeficit: val }))} autoComplete="off" />
                    <DollarField label="Box & Packaging ($)" value={rtCostForm.packagingCost} onChange={(val) => setRtCostForm((prev) => ({ ...prev, packagingCost: val }))} autoComplete="off" />
                    <DollarField label="Handling / Packing Labor ($)" value={rtCostForm.handlingLabor} onChange={(val) => setRtCostForm((prev) => ({ ...prev, handlingLabor: val }))} autoComplete="off" />
                    <PercentageRateField label="Payment Gateway Rate (%)" value={rtCostForm.gatewayRate} onChange={(val) => setRtCostForm((prev) => ({ ...prev, gatewayRate: val }))} />
                    <DollarField label="Payment Fixed Fee ($)" value={rtCostForm.gatewayFixed} onChange={(val) => setRtCostForm((prev) => ({ ...prev, gatewayFixed: val }))} autoComplete="off" />
                    <DollarField label="Ad Spend / CAC ($)" value={rtCostForm.adSpendPerUnit} onChange={(val) => setRtCostForm((prev) => ({ ...prev, adSpendPerUnit: val }))} autoComplete="off" />
                    <DollarField label="Discount / Promo ($)" value={rtCostForm.discountPerUnit} onChange={(val) => setRtCostForm((prev) => ({ ...prev, discountPerUnit: val }))} autoComplete="off" />
                    <PercentageRateField label="Return Rate (%)" value={rtCostForm.returnRate} onChange={(val) => setRtCostForm((prev) => ({ ...prev, returnRate: val }))} />
                    <DollarField label="Return Processing Cost ($)" value={rtCostForm.returnCost} onChange={(val) => setRtCostForm((prev) => ({ ...prev, returnCost: val }))} autoComplete="off" />
                  </InlineGrid>
                </BlockStack>
              </Modal.Section>
            </Modal>

            {/* Real-Time Product Day-wise, Month-wise, Year-wise Hidden Cost & Profit Modal */}
            <Modal
              open={Boolean(rtDetailProduct)}
              onClose={() => setRtDetailProduct(null)}
              title={rtDetailProduct ? `${rtDetailProduct.title} — Hidden Cost, Profit & Margin Breakdown` : "Product Profit Breakdown"}
              size="large"
              secondaryActions={[
                {
                  content: "Close",
                  onAction: () => setRtDetailProduct(null),
                },
              ]}
            >
              <Modal.Section>
                {rtHistoryLoading ? (
                  <Box padding="600">
                    <Text as="p" alignment="center" tone="subdued">
                      Loading day-to-day, month-wise, and year-wise hidden cost &amp; profit breakdown...
                    </Text>
                  </Box>
                ) : rtHistoryError ? (
                  <Banner tone="critical">{rtHistoryError}</Banner>
                ) : rtHistoryData ? (() => {
                  const defaultPkg = parseFloat(settings.defaultPackagingCost || "1.80") || 0;
                  const defaultLabor = parseFloat(settings.defaultHandlingLabor || "1.20") || 0;
                  const defaultDeficit = parseFloat(settings.defaultCarrierDeficit || "0") || 0;
                  const mp = rtDetailProduct?.matchedProfile;
                  const pkgLaborPerUnit = mp ? (Number(mp.packagingCost || 0) + Number(mp.handlingLabor || 0)) : (defaultPkg + defaultLabor);
                  const deficitPerUnit = mp ? Number(mp.carrierDeficit || 0) : defaultDeficit;
                  const extraHiddenPerUnit = pkgLaborPerUnit + deficitPerUnit;

                  const sumUnits = Number(rtHistoryData.summary.unitsSold || 0);
                  const sumNetSales = Number(rtHistoryData.summary.netSales || 0);
                  const sumExtraPkgLabor = pkgLaborPerUnit * sumUnits;
                  const sumExtraDeficit = deficitPerUnit * sumUnits;
                  const sumExtraHidden = extraHiddenPerUnit * sumUnits;
                  const sumTotalCost = Number(rtHistoryData.summary.totalCost || 0) + sumExtraHidden;
                  const sumTrueProfit = Number(rtHistoryData.summary.netProfit || 0) - sumExtraHidden;
                  const sumTrueMargin = sumNetSales > 0 ? Number(((sumTrueProfit / sumNetSales) * 100).toFixed(1)) : 0;
                  const hasProfile = Boolean(rtDetailProduct?.hasCostProfile || mp);

                  const rowsRaw =
                    rtHistoryGranularity === "monthly"
                      ? rtHistoryData.monthly
                      : rtHistoryGranularity === "yearly"
                        ? rtHistoryData.yearly
                        : rtHistoryData.daily;

                  const rows = (rowsRaw || []).map((row) => {
                    const u = Number(row.unitsSold || 0);
                    const ns = Number(row.netSales || 0);
                    const extra = extraHiddenPerUnit * u;
                    const totalCost = Number(row.totalCost || 0) + extra;
                    const trueProfit = Number(row.netProfit || 0) - extra;
                    const trueMargin = ns > 0 ? Number(((trueProfit / ns) * 100).toFixed(1)) : 0;
                    return {
                      ...row,
                      extraHidden: extra,
                      trueTotalCost: totalCost,
                      trueNetProfit: trueProfit,
                      trueMarginPercent: trueMargin,
                    };
                  });

                  const periodHeading =
                    rtHistoryGranularity === "monthly"
                      ? "Month"
                      : rtHistoryGranularity === "yearly"
                        ? "Year"
                        : "Date";

                  return (
                    <BlockStack gap="400">
                      <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">Total Units Sold</Text>
                            <Text as="p" variant="headingMd">{rtHistoryData.summary.unitsSold}</Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Across {rtHistoryData.summary.orders} order(s)
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Net Sales</Text>
                            <Text as="p" variant="headingMd">{fmtMoney(sumNetSales)}</Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Avg {fmtMoney(rtHistoryData.summary.avgSellingPrice)} / unit
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time Hidden + Total Cost</Text>
                            <Text as="p" variant="headingMd" tone={hasProfile ? "critical" : "subdued"}>
                              {hasProfile ? fmtMoney(sumTotalCost) : "-"}
                            </Text>
                            <Text as="p" variant="bodySm" tone="subdued">
                              {hasProfile
                                ? `Pkg/Labor ${fmtMoney(sumExtraPkgLabor)} · Deficit ${fmtMoney(sumExtraDeficit)}`
                                : "Missing COGS / Costs"}
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                          <BlockStack gap="050">
                            <Text as="p" variant="bodySm" tone="subdued">All-Time True Net Profit</Text>
                            {hasProfile ? (
                              <>
                                <Text
                                  as="p"
                                  variant="headingMd"
                                  tone={sumTrueProfit >= 0 ? "success" : "critical"}
                                >
                                  {fmtMoney(sumTrueProfit)}
                                </Text>
                                <Badge tone={sumTrueMargin >= 25 ? "success" : sumTrueMargin >= 15 ? "info" : sumTrueMargin >= 0 ? "warning" : "critical"}>
                                  {`${sumTrueMargin}% true margin`}
                                </Badge>
                              </>
                            ) : (
                              <>
                                <Text as="p" variant="headingMd" tone="subdued">-</Text>
                                <Badge tone="warning">Missing COGS &amp; Costs</Badge>
                              </>
                            )}
                          </BlockStack>
                        </Box>
                      </InlineGrid>

                      <Divider />

                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <Text as="h3" variant="headingSm">
                          Hidden Cost, Profit &amp; Margin Timeline
                        </Text>
                        <ButtonGroup variant="segmented">
                          <Button
                            pressed={rtHistoryGranularity === "daily"}
                            onClick={() => setRtHistoryGranularity("daily")}
                          >
                            Day-to-Day
                          </Button>
                          <Button
                            pressed={rtHistoryGranularity === "monthly"}
                            onClick={() => setRtHistoryGranularity("monthly")}
                          >
                            Month-wise
                          </Button>
                          <Button
                            pressed={rtHistoryGranularity === "yearly"}
                            onClick={() => setRtHistoryGranularity("yearly")}
                          >
                            Year-wise
                          </Button>
                        </ButtonGroup>
                      </InlineStack>

                      {rows.length === 0 ? (
                        <Banner tone="info">
                          No synced order history found for this product.
                        </Banner>
                      ) : (
                        <IndexTable
                          resourceName={{ singular: "period", plural: "periods" }}
                          itemCount={rows.length}
                          selectable={false}
                          headings={[
                            { title: periodHeading },
                            { title: "Orders" },
                            { title: "Units Sold" },
                            { title: "Net Sales" },
                            { title: "Pkg &amp; Labor + Deficit" },
                            { title: "Total Cost" },
                            { title: "True Net Profit" },
                            { title: "True Margin" },
                          ]}
                        >
                          {rows.map((row, idx) => (
                            <IndexTable.Row id={`rth-hc-src-${row.key}-${idx}`} key={`rth-hc-src-${row.key}-${idx}`} position={idx}>
                              <IndexTable.Cell>{row.label}</IndexTable.Cell>
                              <IndexTable.Cell>{row.orders}</IndexTable.Cell>
                              <IndexTable.Cell>{row.unitsSold}</IndexTable.Cell>
                              <IndexTable.Cell>{fmtMoney(row.netSales)}</IndexTable.Cell>
                              <IndexTable.Cell>{fmtMoney(row.extraHidden)}</IndexTable.Cell>
                              <IndexTable.Cell>{hasProfile ? fmtMoney(row.trueTotalCost) : "-"}</IndexTable.Cell>
                              <IndexTable.Cell>{hasProfile ? fmtMoney(row.trueNetProfit) : "-"}</IndexTable.Cell>
                              <IndexTable.Cell>{hasProfile ? `${row.trueMarginPercent}%` : "-"}</IndexTable.Cell>
                            </IndexTable.Row>
                          ))}
                        </IndexTable>
                      )}
                    </BlockStack>
                  );
                })() : null}
              </Modal.Section>
            </Modal>
          </BlockStack>
        )}
      </Box>
    </Page>
  );
}
