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
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import PercentageRateField from "../components/PercentageRateField";
import DollarField from "../components/DollarField";

const BACKEND_URL = "http://localhost:5000";

const DEFAULT_MERCHANT_SEEDS = [
  {
    productId: "merch-seed-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    packagingCost: 1.8,
    handlingLabor: 1.2,
    carrierDeficit: 2.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 24.0,
    discountPerUnit: 12.0,
    returnRate: 0.075,
    returnCost: 15.0,
  },
  {
    productId: "merch-seed-2",
    title: 'Minimalist Matte Laptop Sleeve 14"',
    sku: "SLV-MATTE-14",
    imageUrl: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=150&auto=format&fit=crop",
    salePrice: 34.5,
    cogs: 8.5,
    packagingCost: 1.4,
    handlingLabor: 1.0,
    carrierDeficit: 1.6,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 9.5,
    discountPerUnit: 6.0,
    returnRate: 0.045,
    returnCost: 12.0,
  },
  {
    productId: "merch-seed-3",
    title: "Magnetic Wireless MagSafe Battery Pack",
    sku: "MAG-PWR-10K",
    imageUrl: "https://images.unsplash.com/photo-1609592807664-88484e55e42d?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 19.5,
    packagingCost: 2.0,
    handlingLabor: 1.4,
    carrierDeficit: 2.4,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 18.0,
    discountPerUnit: 15.0,
    returnRate: 0.08,
    returnCost: 16.0,
  },
  {
    productId: "merch-seed-4",
    title: "Ergonomic Memory Foam Wrist Rest",
    sku: "WR-PAD-01",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 19.99,
    cogs: 4.2,
    packagingCost: 1.1,
    handlingLabor: 0.8,
    carrierDeficit: 1.2,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 5.2,
    discountPerUnit: 3.0,
    returnRate: 0.02,
    returnCost: 10.0,
  },
  {
    productId: "merch-seed-5",
    title: "Multi-Angle Aluminium Laptop Stand",
    sku: "ALU-STND-05",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 59.0,
    cogs: 16.0,
    packagingCost: 2.4,
    handlingLabor: 1.5,
    carrierDeficit: 2.8,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 11.0,
    discountPerUnit: 4.0,
    returnRate: 0.03,
    returnCost: 14.0,
  },
];

const DEFAULT_COMPETITOR_SEEDS = [
  {
    productId: "comp-seed-1",
    title: "GaN Fast Charger 100W",
    competitorStore: "VoltTech Direct",
    merchantTitle: "Ultra-Fast USB-C GaN Charger 100W",
    merchantSku: "CHG-100W",
    sku: "COMP-CHG-100W",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 64.99,
    cogs: 24.0,
    packagingCost: 1.8,
    handlingLabor: 1.2,
    carrierDeficit: 2.0,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 19.5,
    discountPerUnit: 9.0,
    returnRate: 0.08,
    returnCost: 15.0,
  },
  {
    productId: "comp-seed-2",
    title: 'Minimalist Matte Laptop Sleeve 14"',
    competitorStore: "CaseCraft Co.",
    merchantTitle: 'Minimalist Matte Laptop Sleeve 14"',
    merchantSku: "SLV-MATTE-14",
    sku: "COMP-SLV-14",
    imageUrl: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=150&auto=format&fit=crop",
    salePrice: 38.0,
    cogs: 9.5,
    packagingCost: 1.5,
    handlingLabor: 1.0,
    carrierDeficit: 1.8,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 10.5,
    discountPerUnit: 4.5,
    returnRate: 0.05,
    returnCost: 12.0,
  },
  {
    productId: "comp-seed-3",
    title: "MagSafe 10K Battery Bank",
    competitorStore: "PowerCore Direct",
    merchantTitle: "Magnetic Wireless MagSafe Battery Pack",
    merchantSku: "MAG-PWR-10K",
    sku: "COMP-MAG-10K",
    imageUrl: "https://images.unsplash.com/photo-1609592807664-88484e55e42d?w=150&auto=format&fit=crop",
    salePrice: 44.99,
    cogs: 18.0,
    packagingCost: 2.2,
    handlingLabor: 1.5,
    carrierDeficit: 2.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 14.0,
    discountPerUnit: 8.0,
    returnRate: 0.06,
    returnCost: 16.0,
  },
  {
    productId: "comp-seed-4",
    title: "Foam Wrist Support Pad",
    competitorStore: "ErgoComfort Co",
    merchantTitle: "Ergonomic Memory Foam Wrist Rest",
    merchantSku: "WR-PAD-01",
    sku: "COMP-WR-PAD",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 22.0,
    cogs: 5.0,
    packagingCost: 1.2,
    handlingLabor: 0.8,
    carrierDeficit: 1.5,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 6.0,
    discountPerUnit: 2.5,
    returnRate: 0.02,
    returnCost: 10.0,
  },
  {
    productId: "comp-seed-5",
    title: "Aluminum Laptop Elevator",
    competitorStore: "ErgoGear Prime",
    merchantTitle: "Multi-Angle Aluminium Laptop Stand",
    merchantSku: "ALU-STND-05",
    sku: "COMP-ALU-STND",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 52.0,
    cogs: 19.0,
    packagingCost: 2.5,
    handlingLabor: 1.5,
    carrierDeficit: 3.2,
    gatewayRate: 0.029,
    gatewayFixed: 0.3,
    adSpendPerUnit: 9.0,
    discountPerUnit: 4.0,
    returnRate: 0.04,
    returnCost: 14.0,
  },
];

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

  // Tab State: 0 = Merchant Own Store Products, 1 = Competitor Store Product
  const [selectedTab, setSelectedTab] = useState(0);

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
      (selectedTab === 0 ? DEFAULT_MERCHANT_SEEDS[0] : DEFAULT_COMPETITOR_SEEDS[0])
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
      content: `Merchant Own Store Products (${merchantCatalog.length})`,
      panelID: "merchant-own-store-panel",
    },
    {
      id: "competitor-store",
      content: `Competitor Store Product (${competitorCatalog.length})`,
      panelID: "competitor-store-panel",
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
      title="MarginPilot AI — Hidden Cost Detector"
      subtitle="Surfaces invisible shipping deficits, packaging, processor take-rates, ad CAC, and return losses for Merchant Own Store and Competitor Store products."
      secondaryActions={[
        {
          content: "Store Defaults",
          icon: SettingsIcon,
          onAction: () => setIsSettingsOpen(true),
        },
      ]}
    >
      {loading ? (
        <PageLoadingState
          title="Loading Hidden Cost Detector..."
          description="Auditing invisible shipping deficits, processor take-rates, ad CAC, and return losses."
        />
      ) : (
        <BlockStack gap="500">
          {/* Dual-Tab Navigation: Merchant Own Store Products vs Competitor Store Product */}
          <Card padding="0">
            <Tabs
              tabs={tabs}
              selected={selectedTab}
              onSelect={(idx) => {
                setSelectedTab(idx);
                setSearchTerm("");
              }}
            />
          </Card>

          {/* Doc Concept Banner */}
          <Banner
            tone="info"
            title="What Hidden Cost Detector Does (From App Specification)"
          >
            <Text as="p" variant="bodyMd">
              Identifies shipping deficits, transaction fees, packaging, labor, ad CAC, discounts, and return costs — the hidden drains that rarely appear on standard Shopify sales reports. Inspects the true margin gap for{" "}
              <Text as="span" fontWeight="bold">
                {selectedTab === 0 ? "Merchant Own Store Products" : "Competitor Store Products"}
              </Text>
              . Click any product in the list below to load its full profile into the inspector.
            </Text>
          </Banner>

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
          <div ref={inspectorRef} id="hidden-cost-inspector">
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
          </div>

          {/* Catalog Matrix */}
          <Card padding="0">
            <Box padding="400">
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="050">
                  <Text as="h2" variant="headingMd">
                    {selectedTab === 0
                      ? "Catalog Hidden Cost Vulnerability Matrix — Merchant Own Store Products"
                      : "Competitor Hidden Cost Vulnerability Matrix — Competitor Store Product"}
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
                        <div onClick={(e) => e.stopPropagation()}>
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
                        </div>
                      </IndexTable.Cell>
                    </IndexTable.Row>
                  );
                })}
              </IndexTable>
            )}
          </Card>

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
            </Modal.Section>
          </Modal>

          {/* Edit Product / Competitor Modal */}
          <Modal
            open={Boolean(editModalOpen && editData && editModalCalc)}
            onClose={() => setEditModalOpen(false)}
            title={
              editData
                ? editData.isCompetitor
                  ? `Edit Competitor Hidden Costs — ${editData.title}`
                  : `Edit Hidden Cost Profile — ${editData.title}`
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
              </Modal.Section>
            )}
          </Modal>
        </BlockStack>
      )}
    </Page>
  );
}
