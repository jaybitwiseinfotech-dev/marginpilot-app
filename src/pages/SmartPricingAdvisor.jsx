import { useState, useEffect, useMemo } from "react";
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
  Divider,
  Icon,
  EmptyState,
} from "@shopify/polaris";
import { SearchIcon } from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";
import DollarField from "../components/DollarField";
import PercentageField from "../components/PercentageField";

const BACKEND_URL = "http://localhost:5000";

async function fetchPricingAdvisorData(shop) {
  // 1. Fetch saved products from AI Profit Calculator
  const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
  let savedItems = [];
  if (pRes.ok) {
    const pData = await pRes.json();
    savedItems = (pData.data || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );
  }

  // 2. Fetch pricing advisor summary & settings
  const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/summary?shop=${encodeURIComponent(shop)}`);
  let loadedSettings = null;
  let recs = [];
  if (res.ok) {
    const data = await res.json();
    loadedSettings = data.data?.settings || null;
    recs = data.data?.recommendations || [];
  }

  // 3. Map saved items into catalog
  const formatted = savedItems.map((sp) => {
    const rec = recs.find((r) => r.productId === sp.productId);
    const rawSalePrice =
      sp.salePrice !== undefined && sp.salePrice !== null && Number(sp.salePrice) > 0
        ? Number(sp.salePrice)
        : rec?.currentPrice !== undefined && rec?.currentPrice !== null && Number(rec.currentPrice) > 0
          ? Number(rec.currentPrice)
          : Number(sp.price ?? sp.salePrice ?? 0);
    const salePrice = Number.isFinite(rawSalePrice) ? rawSalePrice : 0;
    const cogs = sp.cogs !== undefined && sp.cogs !== null ? Number(sp.cogs) : 0;
    const targetMargin = rec?.targetMarginPercent || 25.0;
    const hasCompetitorProfile = Boolean(
      sp.hasCompetitorProfile ||
      (sp.competitor && (sp.competitor.storeName || sp.competitor.salePrice > 0 || sp.competitor.title))
    );
    const compPrice = hasCompetitorProfile
      ? Number(
        (sp.competitor?.salePrice > 0 ? sp.competitor.salePrice : null) ??
        (sp.competitorPrice > 0 ? sp.competitorPrice : 0)
      )
      : 0;
    const hasCompetitorData = hasCompetitorProfile && compPrice > 0;

    const resolvedCompDeductions = hasCompetitorData
      ? Number(
        (sp.competitor?.totalDeductions > 0 ? sp.competitor.totalDeductions : null) ??
        (sp.competitor?.totalDeliveredCost > 0 ? sp.competitor.totalDeliveredCost : null) ??
        Number(
          (
            Number(sp.competitor?.cogs ?? cogs) +
            Number(sp.competitor?.shippingCost ?? 0) +
            Number(sp.competitor?.adSpendPerUnit ?? 0) +
            Number(sp.competitor?.discountPerUnit ?? 0) +
            Number(sp.competitor?.returnLoss ?? 0) +
            Number(((compPrice * 0.029) + 0.30).toFixed(2)) +
            3.00
          ).toFixed(2)
        )
      )
      : 0;
    const resolvedCompProfit = hasCompetitorData
      ? (sp.competitor?.netProfit !== undefined
        ? Number(parseFloat(sp.competitor.netProfit).toFixed(2))
        : Number((compPrice - resolvedCompDeductions).toFixed(2)))
      : 0;
    const resolvedCompMargin = hasCompetitorData
      ? (sp.competitor?.netMarginPercent !== undefined
        ? Number(parseFloat(sp.competitor.netMarginPercent).toFixed(1))
        : Number((((compPrice - resolvedCompDeductions) / (compPrice || 1)) * 100).toFixed(1)))
      : 0;

    return {
      productId: sp.productId,
      variantId: sp.variantId || "",
      title: sp.title,
      sku: sp.sku || "N/A",
      imageUrl: sp.imageUrl || "",
      salePrice,
      cogs,
      packagingCost: rec?.packagingCost || 1.80,
      handlingLabor: rec?.handlingLabor || 1.20,
      carrierDeficit: rec?.carrierDeficit || (sp.shippingCost ? Math.max(0, sp.shippingCost - 5.0) : 2.50),
      gatewayRate: sp.paymentGatewayRate || 0.029,
      gatewayFixed: sp.paymentGatewayFixed || 0.30,
      adSpendPerUnit: sp.adSpendPerUnit || 0,
      discountPerUnit: sp.discountPerUnit || 0,
      returnRate: sp.returnRate || 0.06,
      returnCost: sp.returnCostPerUnit || 14.50,
      targetMarginPercent: targetMargin,
      merchantTimingSessions: Array.isArray(sp.merchantTimingSessions) ? sp.merchantTimingSessions : [],
      competitorTimingSessions: Array.isArray(sp.competitorTimingSessions) ? sp.competitorTimingSessions : [],
      durationMetrics: rec?.durationMetrics || null,
      hasCompetitorData,
      competitorPrice: compPrice,
      competitorDeductions: resolvedCompDeductions,
      competitorNetProfit: resolvedCompProfit,
      competitorMarginPercent: resolvedCompMargin,
      competitor: hasCompetitorData ? (sp.competitor || null) : null,
      currentLoadedCost: rec?.currentLoadedCost || (cogs + 8.50),
      currentNetProfit: rec?.currentNetProfit || (salePrice - cogs - 8.50),
      currentMarginPercent: rec?.currentMarginPercent || (salePrice > 0 ? Number((((salePrice - cogs - 8.50) / salePrice) * 100).toFixed(1)) : 0),
      recommendedPrice: rec?.recommendedPrice || Number((salePrice * 1.15).toFixed(2)),
      recommendedNetProfit: rec?.recommendedNetProfit || 12.50,
      recommendedMarginPercent: rec?.recommendedMarginPercent || 25.0,
      unitProfitLift: rec?.unitProfitLift || 5.00,
      monthlyProfitLift: rec?.monthlyProfitLift || 150.00,
      marketRisk: rec?.marketRisk || "safe",
      marketPosition: rec?.marketPosition || "MARKET_ALIGNED",
    };
  });

  return { formatted, loadedSettings };
}

export default function SmartPricingAdvisor() {
  const [shop] = useState("test-demo-store.myshopify.com");
  const [loading, setLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [catalog, setCatalog] = useState([]);
  const [selectedProductId, setSelectedProductId] = useState("");

  // Store Settings
  const [settings, setSettings] = useState({
    defaultTargetMarginPercent: "25.0",
    minimumMarginFloorPercent: "15.0",
    roundingStrategy: "99",
    maxCompetitorPremiumPercent: "10.0",
  });

  // Active product inputs for simulator
  const activeProduct = useMemo(
    () =>
      catalog.find((p) => p.productId === selectedProductId) ||
      catalog[0] || {
        productId: "",
        title: "No Saved Product Selected",
        sku: "N/A",
        salePrice: 0,
        cogs: 0,
        packagingCost: 1.80,
        handlingLabor: 1.20,
        carrierDeficit: 2.50,
        gatewayRate: 0.029,
        gatewayFixed: 0.30,
        adSpendPerUnit: 0,
        discountPerUnit: 0,
        returnRate: 0.06,
        returnCost: 14.50,
        targetMarginPercent: 25.0,
        hasCompetitorData: false,
        competitorPrice: 0,
        competitorDeductions: 0,
      },
    [catalog, selectedProductId]
  );

  const [targetMarginInputByProductId, setTargetMarginInputByProductId] = useState({});
  const [competitorPriceInputByProductId, setCompetitorPriceInputByProductId] = useState({});
  const [competitorCostInputByProductId, setCompetitorCostInputByProductId] = useState({});
  const [roundingStrategyInput, setRoundingStrategyInput] = useState("99");

  // Derive active input values from per-product maps; fall back to product defaults
  const targetMarginInput =
    targetMarginInputByProductId[activeProduct.productId] ??
    String(activeProduct.targetMarginPercent || 25.0);
  const competitorPriceInput =
    competitorPriceInputByProductId[activeProduct.productId] ??
    (activeProduct.competitorPrice > 0 ? String(activeProduct.competitorPrice) : "");
  const competitorCostInput =
    competitorCostInputByProductId[activeProduct.productId] ??
    (activeProduct.competitorPrice > 0 && activeProduct.competitorDeductions > 0
      ? String(activeProduct.competitorDeductions)
      : "");

  const setTargetMarginInput = (val) =>
    setTargetMarginInputByProductId((prev) => ({ ...prev, [activeProduct.productId]: val }));
  const setCompetitorPriceInput = (val) =>
    setCompetitorPriceInputByProductId((prev) => ({ ...prev, [activeProduct.productId]: val }));
  const setCompetitorCostInput = (val) =>
    setCompetitorCostInputByProductId((prev) => ({ ...prev, [activeProduct.productId]: val }));

  useEffect(() => {
    let isMounted = true;
    fetchPricingAdvisorData(shop)
      .then(({ formatted, loadedSettings }) => {
        if (!isMounted) return;
        if (loadedSettings) {
          setSettings({
            defaultTargetMarginPercent: String(loadedSettings.defaultTargetMarginPercent || 25.0),
            minimumMarginFloorPercent: String(loadedSettings.minimumMarginFloorPercent || 15.0),
            roundingStrategy: loadedSettings.roundingStrategy || "99",
            maxCompetitorPremiumPercent: String(loadedSettings.maxCompetitorPremiumPercent || 10.0),
          });
          setRoundingStrategyInput(loadedSettings.roundingStrategy || "99");
        }
        setCatalog(formatted);
        if (formatted.length > 0) {
          setSelectedProductId(formatted[0].productId);
        }
      })
      .catch((e) => {
        if (isMounted) console.warn("Backend not reachable or error:", e.message);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [shop]);

  // Refresh helper for user-triggered actions (apply price, save settings)
  const refreshSummary = () => {
    setLoading(true);
    fetchPricingAdvisorData(shop)
      .then(({ formatted, loadedSettings }) => {
        if (loadedSettings) {
          setSettings({
            defaultTargetMarginPercent: String(loadedSettings.defaultTargetMarginPercent || 25.0),
            minimumMarginFloorPercent: String(loadedSettings.minimumMarginFloorPercent || 15.0),
            roundingStrategy: loadedSettings.roundingStrategy || "99",
            maxCompetitorPremiumPercent: String(loadedSettings.maxCompetitorPremiumPercent || 10.0),
          });
          setRoundingStrategyInput(loadedSettings.roundingStrategy || "99");
        }
        setCatalog(formatted);
        if (formatted.length > 0) {
          setSelectedProductId(formatted[0].productId);
        }
      })
      .catch((e) => console.warn("Backend not reachable or error:", e.message))
      .finally(() => setLoading(false));
  };

  // Live Inspector Simulator Calculation
  const sim = useMemo(() => {
    const currentP = Math.max(0, parseFloat(activeProduct.salePrice) || 0);
    const cogs = Math.max(0, parseFloat(activeProduct.cogs) || 0);
    const pkg = Math.max(0, parseFloat(activeProduct.packagingCost) || 1.80);
    const labor = Math.max(0, parseFloat(activeProduct.handlingLabor) || 1.20);
    const shipDeficit = Math.max(0, parseFloat(activeProduct.carrierDeficit) || 2.50);
    const gwRate = parseFloat(activeProduct.gatewayRate) || 0.029;
    const gwFixed = parseFloat(activeProduct.gatewayFixed) || 0.30;
    const adSpend = Math.max(0, parseFloat(activeProduct.adSpendPerUnit) || 0);
    const discount = Math.max(0, parseFloat(activeProduct.discountPerUnit) || 0);
    const retRate = Math.max(0, parseFloat(activeProduct.returnRate) || 0.06);
    const retCost = Math.max(0, parseFloat(activeProduct.returnCost) || 14.50);

    const targetMargin = Math.max(1, Math.min(85, parseFloat(targetMarginInput) || 25.0));
    const targetMarginDecimal = targetMargin / 100;
    const compPrice = Math.max(0, parseFloat(competitorPriceInput) || 0);
    const compCost = Math.max(0, parseFloat(competitorCostInput) || 0);

    // Current Economics
    const currentGwFee = currentP > 0 ? (currentP * gwRate) + gwFixed : 0;
    const returnLoss = retRate * retCost;
    const nonPriceLoadedCosts = cogs + pkg + labor + shipDeficit + adSpend + discount + returnLoss;
    const currentLoadedCost = nonPriceLoadedCosts + currentGwFee;
    const currentNetProfit = currentP - currentLoadedCost;
    const currentMarginPercent = currentP > 0 ? (currentNetProfit / currentP) * 100 : 0;

    // Smart Price Recommendation Formula
    const denom = Math.max(0.05, 1 - gwRate - targetMarginDecimal);
    const rawRecommended = (nonPriceLoadedCosts + gwFixed) / denom;

    // Rounding helper
    const applyRounding = (raw) => {
      if (roundingStrategyInput === "99") {
        const floor = Math.floor(raw);
        return raw > floor + 0.99 ? floor + 1.99 : floor + 0.99;
      }
      if (roundingStrategyInput === "95") {
        const floor = Math.floor(raw);
        return raw > floor + 0.95 ? floor + 1.95 : floor + 0.95;
      }
      if (roundingStrategyInput === "round") {
        return Math.round(raw);
      }
      return Number(raw.toFixed(2));
    };

    const finalRecommended = applyRounding(rawRecommended);

    // Recommended Economics
    const recGwFee = (finalRecommended * gwRate) + gwFixed;
    const recLoadedCost = nonPriceLoadedCosts + recGwFee;
    const recNetProfit = finalRecommended - recLoadedCost;
    const recMarginPercent = finalRecommended > 0 ? (recNetProfit / finalRecommended) * 100 : 0;

    // Competitor Unit Economics
    const compNetProfit = compPrice > 0 ? compPrice - compCost : 0;
    const compMarginPercent = compPrice > 0 ? (compNetProfit / compPrice) * 100 : 0;

    // Lift Metrics
    const unitProfitLift = recNetProfit - currentNetProfit;
    const marginLiftPoints = recMarginPercent - currentMarginPercent;
    const monthlyProfitLift = unitProfitLift * 30; // 30 sales/mo baseline
    const annualProfitLift = monthlyProfitLift * 12;

    // Head-to-Head Comparisons (AI Recommended vs Competitor)
    const compDelta = finalRecommended - compPrice;
    const compDeltaPercent = compPrice > 0 ? (compDelta / compPrice) * 100 : 0;
    const priceDiffVsComp = finalRecommended - compPrice;
    const profitDiffVsComp = recNetProfit - compNetProfit;
    const marginDiffVsComp = recMarginPercent - compMarginPercent;

    // Competitor positioning
    let marketPosition = "NO_COMPETITOR_DATA";
    let marketRisk = "safe";

    if (compPrice > 0) {
      if (finalRecommended <= compPrice * 0.95) {
        marketPosition = "COMPETITIVE_ADVANTAGE";
        marketRisk = "advantage";
      } else if (finalRecommended <= compPrice * 1.05) {
        marketPosition = "MARKET_ALIGNED";
        marketRisk = "safe";
      } else if (finalRecommended <= compPrice * 1.10) {
        marketPosition = "SLIGHT_PREMIUM";
        marketRisk = "moderate";
      } else {
        marketPosition = "UNCOMPETITIVE_RISK";
        marketRisk = "risk";
      }
    }

    // 1. Profit & Margin Schedule Suggestion (from Completed Start -> End Timing Sessions in Hidden Cost Detector Saved Timing)
    const rawSessions = Array.isArray(activeProduct.merchantTimingSessions)
      ? activeProduct.merchantTimingSessions
      : [];
    const completedSessions = rawSessions
      .filter((s) => s && (s.endTime || s.endProfit !== undefined || s.endMargin !== undefined))
      .slice()
      .sort((a, b) => new Date(b.endTime || b.startTime || 0) - new Date(a.endTime || a.startTime || 0));

    const hasSessions = completedSessions.length > 0;
    const avgSessionProfit = hasSessions
      ? completedSessions.reduce((sum, s) => sum + Number(s.endProfit ?? s.startProfit ?? 0), 0) / completedSessions.length
      : 0;
    const avgSessionMargin = hasSessions
      ? completedSessions.reduce((sum, s) => sum + Number(s.endMargin ?? s.startMargin ?? 0), 0) / completedSessions.length
      : 0;
    const latestSessionProfit = hasSessions ? Number(completedSessions[0].endProfit ?? completedSessions[0].startProfit ?? 0) : 0;
    const latestSessionMargin = hasSessions ? Number(completedSessions[0].endMargin ?? completedSessions[0].startMargin ?? 0) : 0;

    const scheduleTargetMargin = hasSessions
      ? Math.min(85, Math.max(targetMargin, latestSessionMargin > 0 ? latestSessionMargin : avgSessionMargin))
      : targetMargin;
    const scheduleDenom = Math.max(0.05, 1 - gwRate - scheduleTargetMargin / 100);
    const scheduleSuggestedPrice = applyRounding((nonPriceLoadedCosts + gwFixed) / scheduleDenom);
    const scheduleGwFee = scheduleSuggestedPrice * gwRate + gwFixed;
    const scheduleSuggestedProfit = scheduleSuggestedPrice - (nonPriceLoadedCosts + scheduleGwFee);
    const scheduleSuggestedMargin = scheduleSuggestedPrice > 0 ? (scheduleSuggestedProfit / scheduleSuggestedPrice) * 100 : 0;

    // 2. Competitor-Based Suggestion (according to Competitor Price, Profit & Margin)
    const maxPremiumPct = Math.max(0, parseFloat(settings.maxCompetitorPremiumPercent) || 10.0);
    const minFloorPct = Math.max(1, parseFloat(settings.minimumMarginFloorPercent) || 15.0);
    const minFloorPrice = (nonPriceLoadedCosts + gwFixed) / Math.max(0.05, 1 - gwRate - minFloorPct / 100);
    const maxAllowedCompPrice = compPrice > 0 ? compPrice * (1 + maxPremiumPct / 100) : 0;

    let compSuggestedRaw = finalRecommended;
    if (compPrice > 0) {
      if (finalRecommended <= compPrice) {
        compSuggestedRaw = finalRecommended;
      } else if (compPrice * 0.99 >= minFloorPrice) {
        compSuggestedRaw = compPrice * 0.99;
      } else {
        compSuggestedRaw = Math.max(minFloorPrice, Math.min(finalRecommended, maxAllowedCompPrice));
      }
    }
    const compSuggestedPrice = compPrice > 0 ? applyRounding(compSuggestedRaw) : 0;
    const compSuggestedGwFee = compSuggestedPrice > 0 ? compSuggestedPrice * gwRate + gwFixed : 0;
    const compSuggestedProfit = compSuggestedPrice > 0 ? compSuggestedPrice - (nonPriceLoadedCosts + compSuggestedGwFee) : 0;
    const compSuggestedMargin = compSuggestedPrice > 0 ? (compSuggestedProfit / compSuggestedPrice) * 100 : 0;

    return {
      currentPrice: currentP,
      currentLoadedCost: Number(currentLoadedCost.toFixed(2)),
      currentNetProfit: Number(currentNetProfit.toFixed(2)),
      currentMarginPercent: Number(currentMarginPercent.toFixed(1)),

      targetMargin: Number(targetMargin.toFixed(1)),
      recommendedPrice: Number(finalRecommended.toFixed(2)),
      recLoadedCost: Number(recLoadedCost.toFixed(2)),
      recNetProfit: Number(recNetProfit.toFixed(2)),
      recMarginPercent: Number(recMarginPercent.toFixed(1)),

      scheduleSuggestion: {
        hasSessions,
        sessionCount: completedSessions.length,
        avgSessionProfit: Number(avgSessionProfit.toFixed(2)),
        avgSessionMargin: Number(avgSessionMargin.toFixed(1)),
        latestSessionProfit: Number(latestSessionProfit.toFixed(2)),
        latestSessionMargin: Number(latestSessionMargin.toFixed(1)),
        suggestedPrice: Number(scheduleSuggestedPrice.toFixed(2)),
        suggestedProfit: Number(scheduleSuggestedProfit.toFixed(2)),
        suggestedMargin: Number(scheduleSuggestedMargin.toFixed(1)),
      },

      competitorSuggestion: {
        hasCompetitor: compPrice > 0,
        compPrice: Number(compPrice.toFixed(2)),
        compProfit: Number(compNetProfit.toFixed(2)),
        compMargin: Number(compMarginPercent.toFixed(1)),
        suggestedPrice: Number(compSuggestedPrice.toFixed(2)),
        suggestedProfit: Number(compSuggestedProfit.toFixed(2)),
        suggestedMargin: Number(compSuggestedMargin.toFixed(1)),
      },

      unitProfitLift: Number(unitProfitLift.toFixed(2)),
      marginLiftPoints: Number(marginLiftPoints.toFixed(1)),
      monthlyProfitLift: Number(monthlyProfitLift.toFixed(2)),
      annualProfitLift: Number(annualProfitLift.toFixed(2)),

      compPrice,
      compCost: Number(compCost.toFixed(2)),
      compNetProfit: Number(compNetProfit.toFixed(2)),
      compMarginPercent: Number(compMarginPercent.toFixed(1)),

      compDelta: Number(compDelta.toFixed(2)),
      compDeltaPercent: Number(compDeltaPercent.toFixed(1)),
      priceDiffVsComp: Number(priceDiffVsComp.toFixed(2)),
      profitDiffVsComp: Number(profitDiffVsComp.toFixed(2)),
      marginDiffVsComp: Number(marginDiffVsComp.toFixed(1)),
      marketPosition,
      marketRisk,
    };
  }, [
    activeProduct,
    targetMarginInput,
    competitorPriceInput,
    competitorCostInput,
    roundingStrategyInput,
    settings.maxCompetitorPremiumPercent,
    settings.minimumMarginFloorPercent,
  ]);

  // Summary Metrics
  const summary = useMemo(() => {
    let totalAnnualLift = 0;
    let underpriced = 0;
    let optimal = 0;
    let competitiveAdvantage = 0;
    let totalCurrentMargin = 0;
    let totalRecMargin = 0;

    catalog.forEach((p) => {
      const lift = Math.max(0, p.unitProfitLift * 30 * 12);
      totalAnnualLift += lift;
      totalCurrentMargin += p.currentMarginPercent;
      totalRecMargin += p.recommendedMarginPercent;

      if (p.currentMarginPercent < p.targetMarginPercent) underpriced++;
      else optimal++;

      if (p.marketRisk === "advantage" || p.marketRisk === "safe") competitiveAdvantage++;
    });

    const avgCurrent = catalog.length > 0 ? Number((totalCurrentMargin / catalog.length).toFixed(1)) : 0;
    const avgRec = catalog.length > 0 ? Number((totalRecMargin / catalog.length).toFixed(1)) : 0;

    return {
      totalCatalog: catalog.length,
      totalAnnualLift: Number(totalAnnualLift.toFixed(2)),
      avgCurrentMargin: avgCurrent,
      avgRecMargin: avgRec,
      underpriced,
      optimal,
      competitiveAdvantage,
    };
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    return catalog.filter((p) => {
      const matchSearch =
        p.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        p.sku.toLowerCase().includes(searchTerm.toLowerCase());
      const matchStatus =
        statusFilter === "all" ||
        (statusFilter === "underpriced" && p.currentMarginPercent < p.targetMarginPercent) ||
        (statusFilter === "optimal" && p.currentMarginPercent >= p.targetMarginPercent) ||
        (statusFilter === "risk" && p.marketRisk === "risk");
      return matchSearch && matchStatus;
    });
  }, [catalog, searchTerm, statusFilter]);

  // Apply Price Action (Mock / Backend Sync)
  const handleApplyPrice = async (prod, priceToApply) => {
    try {
      setStatusMessage(`Updating price for "${prod.title}" to $${priceToApply}...`);
      const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/apply-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          productId: prod.productId,
          newPrice: parseFloat(priceToApply),
        }),
      });

      if (res.ok) {
        setStatusMessage(`Price updated to $${priceToApply} for "${prod.title}"!`);
        refreshSummary();
      } else {
        setStatusMessage("Error applying price.");
      }
    } catch (e) {
      setStatusMessage("Failed: " + e.message);
    }
    setTimeout(() => setStatusMessage(""), 4000);
  };

  // Save Store Defaults
  const handleSaveStoreDefaults = async () => {
    try {
      setStatusMessage("Saving store pricing rules...");
      const res = await fetch(`${BACKEND_URL}/api/pricing-advisor/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop,
          defaultTargetMarginPercent: parseFloat(settings.defaultTargetMarginPercent) || 25.0,
          minimumMarginFloorPercent: parseFloat(settings.minimumMarginFloorPercent) || 15.0,
          roundingStrategy: settings.roundingStrategy || "99",
          maxCompetitorPremiumPercent: parseFloat(settings.maxCompetitorPremiumPercent) || 10.0,
        }),
      });

      if (res.ok) {
        setStatusMessage("Pricing defaults saved!");
        setIsSettingsOpen(false);
        refreshSummary();
      }
    } catch (e) {
      setStatusMessage("Failed: " + e.message);
    }
    setTimeout(() => setStatusMessage(""), 4000);
  };

  const productSelectOptions = catalog.map((p) => ({
    label: `${p.title} (${p.sku})`,
    value: p.productId,
  }));

  const roundingOptions = [
    { label: "Psychological Charm Ending ($X.99)", value: "99" },
    { label: "High-Value Ending ($X.95)", value: "95" },
    { label: "Nearest Whole Dollar ($X.00)", value: "round" },
    { label: "Exact Calculated Price", value: "exact" },
  ];

  const statusFilterOptions = [
    { label: "All Products", value: "all" },
    { label: "Underpriced Only", value: "underpriced" },
    { label: "Optimal Margin Only", value: "optimal" },
    { label: "Competitor Price Risk", value: "risk" },
  ];

  const marketRiskBadgeTone = (risk) => {
    if (risk === "advantage") return "success";
    if (risk === "safe") return "info";
    if (risk === "moderate") return "warning";
    return "critical";
  };

  return (
    <Page
      fullWidth
      title="MarginPilot AI - Smart Pricing Advisor"
      subtitle="Recommends the best selling price based on fully loaded costs and target margins, cross-checked with competitor intelligence."
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        {loading ? (
          <PageLoadingState
            title="Loading Smart Pricing Advisor..."
            description="Computing target margin recommendations, loaded costs, and competitor intelligence."
          />
        ) : (
          <BlockStack gap="500">
            {/* Doc Concept Banner */}
            <Banner
              tone="info"
              title="What Smart Pricing Advisor Does (From App Specification)"
            >
              <Text as="p" variant="bodyMd">
                Recommends the best selling price based on fully loaded costs and target margins - turning profit calculations into concrete pricing actions. Combines internal cost reality with external competitor market intelligence (Feature #4) so pricing decisions reflect both what the business needs and what the market supports.
              </Text>
            </Banner>

            {/* Top Audit KPI Cards */}
            <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    ANNUAL PROFIT LIFT POTENTIAL
                  </Text>
                  <Text as="p" variant="headingLg" tone="success">
                    +${summary.totalAnnualLift.toFixed(2)}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    By aligning underpriced SKUs to target margins
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    AVERAGE MARGIN LIFT
                  </Text>
                  <InlineStack gap="200" blockAlign="baseline">
                    <Text as="span" variant="headingMd" tone="subdued">
                      {summary.avgCurrentMargin}%
                    </Text>
                    <Text as="span" variant="bodyMd" tone="subdued">
                      →
                    </Text>
                    <Text as="span" variant="headingLg" tone="success">
                      {summary.avgRecMargin}%
                    </Text>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Store-wide net margin improvement
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    UNDERPRICED SKUS
                  </Text>
                  <Text as="p" variant="headingLg" tone="critical">
                    {summary.underpriced}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Products currently below target margin
                  </Text>
                </BlockStack>
              </Card>

              <Card>
                <BlockStack gap="100">
                  <Text as="span" variant="bodySm" fontWeight="semibold" tone="subdued">
                    MARKET COMPETITIVE SKUS
                  </Text>
                  <Text as="p" variant="headingLg" tone="info">
                    {summary.competitiveAdvantage}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Prices equal or below competitor benchmark
                  </Text>
                </BlockStack>
              </Card>
            </InlineGrid>

            {/* Worked Example from Spec Section 3 */}
            <Card>
              <BlockStack gap="400">
                <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                  <Text as="h2" variant="headingMd">
                    The Pricing Solution: How Smart Pricing Fixes the $3 Profit Problem
                  </Text>
                  <Badge tone="info">Spec Worked Example ($50 Price → $47 Loaded Cost)</Badge>
                </InlineStack>

                <Box background="bg-surface-secondary" padding="400" borderRadius="200">
                  <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                    <BlockStack gap="200">
                      <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                        1. CURRENT PROBLEM (UNDERPRICED)
                      </Text>
                      <Text as="p" variant="bodySm">
                        Selling Price: <Text as="span" fontWeight="bold">$50.00</Text>
                      </Text>
                      <Text as="p" variant="bodySm">
                        Total Loaded Cost (COGS + Hidden): <Text as="span" fontWeight="bold">$47.00</Text>
                      </Text>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodyMd" fontWeight="bold">
                          Actual Net Profit:
                        </Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="critical">
                          $3.00 (6% Margin)
                        </Text>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Merchant loses money on ad variance or return spikes.
                      </Text>
                    </BlockStack>

                    <BlockStack gap="200">
                      <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                        2. SMART PRICING ADVICE (25% TARGET)
                      </Text>
                      <Text as="p" variant="bodySm">
                        Target Desired Net Margin: <Text as="span" fontWeight="bold">25.0%</Text>
                      </Text>
                      <Text as="p" variant="bodySm">
                        Required Selling Price: <Text as="span" fontWeight="bold">$59.99</Text>
                      </Text>
                      <Text as="p" variant="bodySm">
                        Competitor Benchmark Price: <Text as="span" fontWeight="bold">$62.00</Text>
                      </Text>
                      <Divider />
                      <InlineStack align="space-between">
                        <Text as="span" variant="bodyMd" fontWeight="bold">
                          New Net Profit:
                        </Text>
                        <Text as="span" variant="bodyMd" fontWeight="bold" tone="success">
                          $12.95 (21.6% Net)
                        </Text>
                      </InlineStack>
                    </BlockStack>

                    <BlockStack gap="200">
                      <Text as="h3" variant="bodySm" fontWeight="bold" tone="subdued">
                        3. PROFIT LIFT &amp; MARKET SAFETY
                      </Text>
                      <Text as="p" variant="bodySm">
                        Unit Profit Lift: <Text as="span" fontWeight="bold">+$9.95 per order</Text>
                      </Text>
                      <Text as="p" variant="bodySm">
                        Monthly Lift (30 sales): <Text as="span" fontWeight="bold">+$298.50/mo</Text>
                      </Text>
                      <Banner tone="success">
                        <Text as="p" variant="bodySm" fontWeight="semibold">
                          Competitive Advantage: $59.99 is still $2.01 cheaper than competitor ($62.00) while capturing +331% more profit!
                        </Text>
                      </Banner>
                    </BlockStack>
                  </InlineGrid>
                </Box>
              </BlockStack>
            </Card>

            {/* Interactive Simulator */}
            <Box id="simulator-section">
              <Card>
                <BlockStack gap="400">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <BlockStack gap="100">
                      <InlineStack gap="200" blockAlign="center" wrap>
                        <Text as="h2" variant="headingMd">
                          Interactive Smart Pricing Simulator &amp; Fee Optimizer
                        </Text>
                        {activeProduct?.productId && (
                          <Badge tone="success">ACTIVE SIMULATION</Badge>
                        )}
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        Test custom margin targets and competitor price ceilings for any saved product in your store.
                      </Text>
                    </BlockStack>

                    {catalog.length > 0 && (
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="span" variant="bodySm" fontWeight="semibold">
                          Select Saved SKU:
                        </Text>
                        <Select
                          label="Select Saved SKU"
                          labelHidden
                          options={productSelectOptions}
                          value={selectedProductId}
                          onChange={(val) => {
                            setSelectedProductId(val);
                            document.getElementById("simulator-section")?.scrollIntoView({ behavior: "smooth" });
                          }}
                        />
                      </InlineStack>
                    )}
                  </InlineStack>

                  {catalog.length === 0 ? (
                    <Box background="bg-surface-secondary" padding="500" borderRadius="200">
                      <Text as="p" variant="bodyMd" tone="subdued" alignment="center">
                        No saved products available to simulate. Please save a product profile in the AI Profit Calculator first.
                      </Text>
                    </Box>
                  ) : (
                    <BlockStack gap="400">
                      {/* Active product banner */}
                      <Box background="bg-surface-info" padding="300" borderRadius="200">
                        <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                          <BlockStack gap="100">
                            <InlineStack gap="200" blockAlign="center" wrap>
                              <Text as="span" variant="bodyMd" fontWeight="bold" tone="info">
                                Selected for Simulation: {activeProduct.title}
                              </Text>
                              <Badge>{`SKU: ${activeProduct.sku}`}</Badge>
                            </InlineStack>
                            <Text as="p" variant="bodySm" tone="subdued">
                              Current Price: <Text as="span" fontWeight="bold">${sim.currentPrice.toFixed(2)}</Text> | Loaded Cost:{" "}
                              <Text as="span" fontWeight="bold">${sim.currentLoadedCost.toFixed(2)}</Text> | Current Profit:{" "}
                              <Text as="span" fontWeight="bold">
                                ${sim.currentNetProfit.toFixed(2)} ({sim.currentMarginPercent}%)
                              </Text>
                            </Text>
                          </BlockStack>
                          <Badge tone={marketRiskBadgeTone(sim.marketRisk)}>
                            {sim.marketPosition.replace(/_/g, " ")}
                          </Badge>
                        </InlineStack>
                      </Box>

                      <InlineGrid columns={{ xs: 1, md: 2 }} gap="500">
                        {/* Left: Input Levers */}
                        <BlockStack gap="300">
                          <Text as="h3" variant="headingSm">
                            Pricing Parameters &amp; Market Intelligence
                          </Text>

                          <PercentageField
                            label="Target Desired Net Margin (%)"
                            min={0}
                            max={100}
                            value={targetMarginInput}
                            onChange={setTargetMarginInput}
                            helpText="The net margin % you want to guarantee after all costs"
                            autoComplete="off"
                          />

                          <InlineGrid columns={2} gap="300">
                            <DollarField
                              label="Competitor Benchmark Price ($)"
                              step={0.5}
                              value={competitorPriceInput}
                              onChange={setCompetitorPriceInput}
                              helpText="Rival store selling price"
                              autoComplete="off"
                            />
                            <DollarField
                              label="Competitor Est. Deductions ($)"
                              step={0.5}
                              value={competitorCostInput}
                              onChange={setCompetitorCostInput}
                              helpText="Est. rival cost & fees"
                              autoComplete="off"
                            />
                          </InlineGrid>

                          <Select
                            label="Price Rounding Strategy"
                            options={roundingOptions}
                            value={roundingStrategyInput}
                            onChange={setRoundingStrategyInput}
                          />

                          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                            <BlockStack gap="100">
                              <Text as="p" variant="bodySm" fontWeight="bold">
                                Underlying Fully Loaded Cost Structure:
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                • Supplier COGS: ${activeProduct.cogs?.toFixed(2) || "0.00"}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                • Packaging &amp; Labor: ${(activeProduct.packagingCost + activeProduct.handlingLabor)?.toFixed(2) || "3.00"}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                • Carrier Shipping Gap: ${activeProduct.carrierDeficit?.toFixed(2) || "2.50"}
                              </Text>
                              <Text as="p" variant="bodySm" tone="subdued">
                                • Payment Gateway: {(activeProduct.gatewayRate * 100).toFixed(1)}% + ${activeProduct.gatewayFixed?.toFixed(2)}
                              </Text>
                              <Divider />
                              <Text as="p" variant="bodySm">
                                • Competitor Est. Profit:{" "}
                                {sim.compPrice > 0 ? (
                                  <>
                                    <Text as="span" fontWeight="bold">${sim.compNetProfit.toFixed(2)}</Text> ({sim.compMarginPercent.toFixed(1)}% margin)
                                  </>
                                ) : (
                                  <Text as="span" fontWeight="bold">---</Text>
                                )}
                              </Text>
                            </BlockStack>
                          </Box>
                        </BlockStack>

                        {/* Right: Side-by-Side Comparison */}
                        <Box
                          background={sim.unitProfitLift > 0 ? "bg-surface-success" : "bg-surface-secondary"}
                          padding="400"
                          borderRadius="200"
                        >
                          <BlockStack gap="400">
                            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                              <Text as="h3" variant="headingSm">
                                Recommended Price &amp; Profit Lift Outcome
                              </Text>
                              <Badge tone="success">
                                {sim.unitProfitLift > 0 ? `+${sim.marginLiftPoints}% MARGIN LIFT` : "OPTIMAL"}
                              </Badge>
                            </InlineStack>

                            {/* 3-Way Side-by-side cards: Current vs Recommended vs Competitor */}
                            <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                              <Box background="bg-surface" padding="300" borderRadius="200">
                                <BlockStack gap="100">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    CURRENT PRICE
                                  </Text>
                                  <Text as="p" variant="headingMd">
                                    ${sim.currentPrice.toFixed(2)}
                                  </Text>
                                  <Text
                                    as="p"
                                    variant="bodySm"
                                    tone={sim.currentNetProfit > 0 ? "subdued" : "critical"}
                                  >
                                    Profit: ${sim.currentNetProfit.toFixed(2)}
                                  </Text>
                                  <Text as="p" variant="bodySm" tone="subdued">
                                    ({sim.currentMarginPercent}% Margin)
                                  </Text>
                                </BlockStack>
                              </Box>

                              <Box background="bg-surface" padding="300" borderRadius="200">
                                <BlockStack gap="100">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                                    AI RECOMMENDED
                                  </Text>
                                  <Text as="p" variant="headingMd" tone="success">
                                    ${sim.recommendedPrice.toFixed(2)}
                                  </Text>
                                  <Text as="p" variant="bodySm" fontWeight="semibold" tone="success">
                                    Profit: ${sim.recNetProfit.toFixed(2)}
                                  </Text>
                                  <Text as="p" variant="bodySm" tone="success">
                                    ({sim.recMarginPercent}% / Target: {sim.targetMargin}%)
                                  </Text>
                                </BlockStack>
                              </Box>

                              <Box background="bg-surface" padding="300" borderRadius="200">
                                <BlockStack gap="100">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="info">
                                    COMPETITOR STORE
                                  </Text>
                                  {sim.compPrice > 0 ? (
                                    <>
                                      <Text as="p" variant="headingMd" tone="info">
                                        ${sim.compPrice.toFixed(2)}
                                      </Text>
                                      <Text as="p" variant="bodySm">
                                        Est. Profit: ${sim.compNetProfit.toFixed(2)}
                                      </Text>
                                      <Text
                                        as="p"
                                        variant="bodySm"
                                        tone={sim.compMarginPercent >= 15 ? "subdued" : "critical"}
                                      >
                                        ({sim.compMarginPercent.toFixed(1)}% Est. Margin)
                                      </Text>
                                    </>
                                  ) : (
                                    <>
                                      <Text as="p" variant="headingMd" tone="subdued">
                                        ---
                                      </Text>
                                      <Text as="p" variant="bodySm" tone="subdued">
                                        Est. Profit: ---
                                      </Text>
                                      <Text as="p" variant="bodySm" tone="subdued">
                                        (Not set in Calculator / Hidden Cost)
                                      </Text>
                                    </>
                                  )}
                                </BlockStack>
                              </Box>
                            </InlineGrid>

                            {/* Schedule & Competitor-Based Recommended / Suggested Price Breakdown */}
                            <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                              <Box background="bg-surface" padding="300" borderRadius="200">
                                <BlockStack gap="150">
                                  <InlineStack align="space-between" blockAlign="center">
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone="success">
                                      TIMING SCHEDULE SUGGESTION
                                    </Text>
                                    <Badge tone={sim.scheduleSuggestion.hasSessions ? "success" : "info"}>
                                      {sim.scheduleSuggestion.hasSessions
                                        ? `${sim.scheduleSuggestion.sessionCount} Completed Session${sim.scheduleSuggestion.sessionCount > 1 ? "s" : ""}`
                                        : "Target Fallback"}
                                    </Badge>
                                  </InlineStack>
                                  <Text as="p" variant="headingMd" tone="success">
                                    ${sim.scheduleSuggestion.suggestedPrice.toFixed(2)}
                                  </Text>
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    Suggested Profit: ${sim.scheduleSuggestion.suggestedProfit.toFixed(2)} ({sim.scheduleSuggestion.suggestedMargin}% Margin)
                                  </Text>
                                  {sim.scheduleSuggestion.hasSessions ? (
                                    <Text as="p" variant="bodySm" tone="subdued">
                                      Based on Saved Timing (Start → End): Avg ${sim.scheduleSuggestion.avgSessionProfit.toFixed(2)} ({sim.scheduleSuggestion.avgSessionMargin}%) | Latest ${sim.scheduleSuggestion.latestSessionProfit.toFixed(2)} ({sim.scheduleSuggestion.latestSessionMargin}%)
                                    </Text>
                                  ) : (
                                    <Text as="p" variant="bodySm" tone="subdued">
                                      No completed Start → End timing sessions yet in Hidden Cost Detector. Using target margin ({sim.targetMargin}%).
                                    </Text>
                                  )}
                                </BlockStack>
                              </Box>

                              <Box background="bg-surface" padding="300" borderRadius="200">
                                <BlockStack gap="150">
                                  <InlineStack align="space-between" blockAlign="center">
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone="info">
                                      COMPETITOR-ALIGNED SUGGESTION
                                    </Text>
                                    <Badge tone={sim.competitorSuggestion.hasCompetitor ? "info" : "warning"}>
                                      {sim.competitorSuggestion.hasCompetitor ? "Market Calibrated" : "No Competitor"}
                                    </Badge>
                                  </InlineStack>
                                  {sim.competitorSuggestion.hasCompetitor ? (
                                    <>
                                      <Text as="p" variant="headingMd" tone="info">
                                        ${sim.competitorSuggestion.suggestedPrice.toFixed(2)}
                                      </Text>
                                      <Text as="p" variant="bodySm" fontWeight="semibold">
                                        Suggested Profit: ${sim.competitorSuggestion.suggestedProfit.toFixed(2)} ({sim.competitorSuggestion.suggestedMargin}% Margin)
                                      </Text>
                                      <Text as="p" variant="bodySm" tone="subdued">
                                        Based on Competitor: ${sim.competitorSuggestion.compPrice.toFixed(2)} | Profit ${sim.competitorSuggestion.compProfit.toFixed(2)} ({sim.competitorSuggestion.compMargin}% Margin)
                                      </Text>
                                    </>
                                  ) : (
                                    <>
                                      <Text as="p" variant="headingMd" tone="subdued">
                                        ---
                                      </Text>
                                      <Text as="p" variant="bodySm" tone="subdued">
                                        Enter a Competitor Benchmark Price above to generate a competitor-aligned price, profit &amp; margin suggestion.
                                      </Text>
                                    </>
                                  )}
                                </BlockStack>
                              </Box>
                            </InlineGrid>

                            {/* Head-to-Head Comparison Bar vs Competitor */}
                            <Box background="bg-surface" padding="300" borderRadius="200">
                              <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
                                <BlockStack gap="050">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    PRICE ADVANTAGE
                                  </Text>
                                  {sim.compPrice > 0 ? (
                                    <Text
                                      as="span"
                                      variant="bodySm"
                                      fontWeight="bold"
                                      tone={sim.priceDiffVsComp <= 0 ? "success" : "critical"}
                                    >
                                      {sim.priceDiffVsComp <= 0
                                        ? `-$${Math.abs(sim.priceDiffVsComp).toFixed(2)} (${Math.abs(sim.compDeltaPercent).toFixed(1)}% Cheaper)`
                                        : `+$${sim.priceDiffVsComp.toFixed(2)} (${sim.compDeltaPercent.toFixed(1)}% Higher)`}
                                    </Text>
                                  ) : (
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                      ---
                                    </Text>
                                  )}
                                </BlockStack>

                                <BlockStack gap="050">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    PROFIT EDGE / UNIT
                                  </Text>
                                  {sim.compPrice > 0 ? (
                                    <Text
                                      as="span"
                                      variant="bodySm"
                                      fontWeight="bold"
                                      tone={sim.profitDiffVsComp >= 0 ? "success" : "caution"}
                                    >
                                      {sim.profitDiffVsComp >= 0
                                        ? `+$${sim.profitDiffVsComp.toFixed(2)} More Profit`
                                        : `-$${Math.abs(sim.profitDiffVsComp).toFixed(2)} Less Profit`}
                                    </Text>
                                  ) : (
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                      ---
                                    </Text>
                                  )}
                                </BlockStack>

                                <BlockStack gap="050">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    MARGIN SPREAD
                                  </Text>
                                  {sim.compPrice > 0 ? (
                                    <Text
                                      as="span"
                                      variant="bodySm"
                                      fontWeight="bold"
                                      tone={sim.marginDiffVsComp >= 0 ? "success" : "subdued"}
                                    >
                                      {sim.marginDiffVsComp >= 0
                                        ? `+${sim.marginDiffVsComp.toFixed(1)}% Margin Lead`
                                        : `${sim.marginDiffVsComp.toFixed(1)}% Margin Gap`}
                                    </Text>
                                  ) : (
                                    <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                      ---
                                    </Text>
                                  )}
                                </BlockStack>
                              </InlineGrid>
                            </Box>

                            {/* Lift metrics bar */}
                            <Box background="bg-surface" padding="300" borderRadius="200">
                              <InlineGrid columns={3} gap="200">
                                <BlockStack gap="050" inlineAlign="center">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    UNIT PROFIT LIFT
                                  </Text>
                                  <Text as="span" variant="headingSm" tone="success">
                                    {sim.unitProfitLift > 0 ? `+$${sim.unitProfitLift.toFixed(2)}` : "$0.00"}
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050" inlineAlign="center">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    MONTHLY (30 sales)
                                  </Text>
                                  <Text as="span" variant="headingSm" tone="success">
                                    {sim.monthlyProfitLift > 0 ? `+$${sim.monthlyProfitLift.toFixed(2)}` : "$0.00"}
                                  </Text>
                                </BlockStack>
                                <BlockStack gap="050" inlineAlign="center">
                                  <Text as="span" variant="bodySm" fontWeight="bold" tone="subdued">
                                    ANNUAL POTENTIAL
                                  </Text>
                                  <Text as="span" variant="headingSm" tone="success">
                                    {sim.annualProfitLift > 0 ? `+$${sim.annualProfitLift.toFixed(2)}` : "$0.00"}
                                  </Text>
                                </BlockStack>
                              </InlineGrid>
                            </Box>

                            {/* Competitor Positioning Alert */}
                            {sim.compPrice > 0 && (
                              <Banner
                                tone={
                                  sim.marketRisk === "risk"
                                    ? "critical"
                                    : sim.marketRisk === "moderate"
                                      ? "warning"
                                      : "info"
                                }
                              >
                                {sim.marketRisk === "advantage" && (
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    Strong Market Advantage: Recommended price (${sim.recommendedPrice.toFixed(2)}) is ${Math.abs(sim.compDelta).toFixed(2)} ({Math.abs(sim.compDeltaPercent).toFixed(1)}%) CHEAPER than competitor (${sim.compPrice.toFixed(2)}) while achieving your {sim.targetMargin}% margin!
                                  </Text>
                                )}
                                {sim.marketRisk === "safe" && (
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    Market Aligned: Recommended price (${sim.recommendedPrice.toFixed(2)}) closely matches competitor benchmark (${sim.compPrice.toFixed(2)}).
                                  </Text>
                                )}
                                {sim.marketRisk === "moderate" && (
                                  <Text as="p" variant="bodySm">
                                    Slight Premium: Recommended price is {sim.compDeltaPercent.toFixed(1)}% above competitor benchmark. Ensure your product offers premium packaging or faster delivery.
                                  </Text>
                                )}
                                {sim.marketRisk === "risk" && (
                                  <Text as="p" variant="bodySm">
                                    Price Resistance Warning: Recommended price (${sim.recommendedPrice.toFixed(2)}) is {sim.compDeltaPercent.toFixed(1)}% above competitor benchmark. Consider lowering supplier costs rather than over-pricing.
                                  </Text>
                                )}
                              </Banner>
                            )}

                            <Button
                              variant="primary"
                              fullWidth
                              onClick={() => handleApplyPrice(activeProduct, sim.recommendedPrice)}
                            >
                              {`Apply Recommended Price ($${sim.recommendedPrice.toFixed(2)})`}
                            </Button>

                            {statusMessage && (
                              <Banner tone="success" onDismiss={() => setStatusMessage("")}>
                                <Text as="p" variant="bodySm">
                                  {statusMessage}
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
                      All Saved Products Pricing Opportunities Matrix
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Displays only saved products from the AI Profit Calculator ({catalog.length} saved).
                    </Text>
                  </BlockStack>

                  <InlineStack gap="300" wrap>
                    <Box minWidth="200px">
                      <TextField
                        label="Search saved products"
                        labelHidden
                        placeholder="Search saved products..."
                        value={searchTerm}
                        onChange={setSearchTerm}
                        prefix={<Icon source={SearchIcon} />}
                        clearButton
                        onClearButtonClick={() => setSearchTerm("")}
                        autoComplete="off"
                      />
                    </Box>
                    <Select
                      label="Filter status"
                      labelHidden
                      options={statusFilterOptions}
                      value={statusFilter}
                      onChange={setStatusFilter}
                    />
                  </InlineStack>
                </InlineStack>
              </Box>

              {filteredCatalog.length === 0 ? (
                <Box padding="600">
                  <EmptyState heading="No saved products found" image="">
                    <Text as="p" variant="bodyMd" tone="subdued">
                      {catalog.length === 0
                        ? "No saved products found in AI Profit Calculator. Save a product profile in the AI Profit Calculator first."
                        : "No saved products match the search filter."}
                    </Text>
                  </EmptyState>
                </Box>
              ) : (
                <IndexTable
                  resourceName={{ singular: "product", plural: "products" }}
                  itemCount={filteredCatalog.length}
                  selectable={false}
                  headings={[
                    { title: "Product / SKU" },
                    { title: "Price" },
                    { title: "Loaded Cost" },
                    { title: "Current Margin" },
                    { title: "Target" },
                    { title: "Rec. Price" },
                    { title: "Competitor" },
                    { title: "Unit Lift" },
                    { title: "Market Position" },
                    { title: "Status" },
                    { title: "Action" },
                  ]}
                >
                  {filteredCatalog.map((p, index) => {
                    const isUnderpriced = p.currentMarginPercent < p.targetMarginPercent;
                    const isSelected = activeProduct.productId === p.productId;

                    return (
                      <IndexTable.Row
                        id={p.productId}
                        key={p.productId}
                        position={index}
                        selected={isSelected}
                        onClick={() => {
                          setSelectedProductId(p.productId);
                          document.getElementById("simulator-section")?.scrollIntoView({ behavior: "smooth" });
                        }}
                      >
                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text
                              as="span"
                              variant="bodyMd"
                              fontWeight="bold"
                              tone={isSelected ? "info" : undefined}
                            >
                              {p.title}
                            </Text>
                            <Text as="span" variant="bodySm" tone="subdued">
                              SKU: {p.sku}
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>${p.salePrice.toFixed(2)}</IndexTable.Cell>
                        <IndexTable.Cell>${p.currentLoadedCost.toFixed(2)}</IndexTable.Cell>

                        <IndexTable.Cell>
                          <Text
                            as="span"
                            fontWeight="bold"
                            tone={p.currentMarginPercent > 15 ? "success" : "critical"}
                          >
                            {p.currentMarginPercent}%
                          </Text>
                        </IndexTable.Cell>

                        <IndexTable.Cell>{p.targetMarginPercent}%</IndexTable.Cell>

                        <IndexTable.Cell>
                          <BlockStack gap="050">
                            <Text as="span" fontWeight="bold" tone="info">
                              ${p.recommendedPrice.toFixed(2)}
                            </Text>
                            <Text as="span" variant="bodySm" tone="subdued">
                              Profit: ${p.recommendedNetProfit.toFixed(2)} ({p.recommendedMarginPercent}%)
                            </Text>
                          </BlockStack>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          {p.competitorPrice > 0 ? (
                            <BlockStack gap="050">
                              <Text as="span" variant="bodySm" fontWeight="semibold">
                                ${p.competitorPrice.toFixed(2)}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                Est. {p.competitorMarginPercent}% margin
                              </Text>
                            </BlockStack>
                          ) : (
                            "-"
                          )}
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <Text
                            as="span"
                            fontWeight="bold"
                            tone={p.unitProfitLift > 0 ? "success" : "subdued"}
                          >
                            {p.unitProfitLift > 0 ? `+$${p.unitProfitLift.toFixed(2)}` : "$0.00"}
                          </Text>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <Badge tone={marketRiskBadgeTone(p.marketRisk)}>
                            {p.marketRisk === "advantage"
                              ? "ADVANTAGE"
                              : p.marketRisk === "safe"
                                ? "ALIGNED"
                                : "PREMIUM"}
                          </Badge>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <Badge tone={isUnderpriced ? "critical" : "success"}>
                            {isUnderpriced ? "UNDERPRICED" : "OPTIMAL"}
                          </Badge>
                        </IndexTable.Cell>

                        <IndexTable.Cell>
                          <Box onClick={(e) => e.stopPropagation()}>
                            <InlineStack gap="200" wrap={false}>
                              <Button
                                size="slim"
                                variant={isSelected ? "primary" : "secondary"}
                                onClick={() => {
                                  setSelectedProductId(p.productId);
                                  document.getElementById("simulator-section")?.scrollIntoView({ behavior: "smooth" });
                                }}
                              >
                                {isSelected ? "Simulating" : "Select Product"}
                              </Button>
                              {isUnderpriced && (
                                <Button
                                  size="slim"
                                  onClick={() => handleApplyPrice(p, p.recommendedPrice)}
                                >
                                  Apply
                                </Button>
                              )}
                            </InlineStack>
                          </Box>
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
              title="Store-wide Smart Pricing Strategy Settings"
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
                      Configure baseline target margins and psychological pricing rules for your store.
                    </Text>

                    <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                      <PercentageField
                        label="Default Target Net Margin (%)"
                        min={0}
                        max={100}
                        value={settings.defaultTargetMarginPercent}
                        onChange={(val) => setSettings({ ...settings, defaultTargetMarginPercent: val })}
                        autoComplete="off"
                      />
                      <PercentageField
                        label="Minimum Margin Floor (%)"
                        max={100}
                        value={settings.minimumMarginFloorPercent}
                        onChange={(val) => setSettings({ ...settings, minimumMarginFloorPercent: val })}
                        autoComplete="off"
                      />
                      <Select
                        label="Default Rounding Rule"
                        options={roundingOptions}
                        value={settings.roundingStrategy}
                        onChange={(val) => setSettings({ ...settings, roundingStrategy: val })}
                      />
                      <PercentageField
                        label="Max Competitor Premium (%)"
                        min={0}
                        max={100}
                        value={settings.maxCompetitorPremiumPercent}
                        onChange={(val) => setSettings({ ...settings, maxCompetitorPremiumPercent: val })}
                        autoComplete="off"
                      />
                    </InlineGrid>
                  </BlockStack>
                </Box>
              </Modal.Section>
            </Modal>
          </BlockStack>
        )}
      </Box>
    </Page>
  );
}
