/* eslint-disable react/prop-types */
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
  ButtonGroup,
  Banner,
  Box,
  Divider,
  Icon,
  Select,
  TextField,
  IndexTable,
  Thumbnail,
  ProgressBar,
  Tooltip,
  EmptyState,
  useBreakpoints,
} from "@shopify/polaris";
import {
  ChartVerticalIcon,
  ExportIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  InfoIcon,
  SearchIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ImageIcon,
  RefreshIcon,
  LockIcon,
} from "@shopify/polaris-icons";
import { getActivePlanKey } from "../utils/billingPlan.server";
import { getPlanEntitlements, applyProductLimit } from "../utils/planLimits";
import { PlanLockOverlay } from "../components/PlanLockOverlay";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { handlePageSyncAction } from "../utils/pageSync.server";
import {
  fetchAllShopifyProducts,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "../utils/shopifyCatalog.server";
import { usePageSyncAndRefresh } from "../hooks/usePageSyncAndRefresh";
import PageLoadingState from "../components/PageLoadingState";
import { resolveProfitLeakageDeductions } from "../utils/merchantEconomics";
import ListPagination, { usePagination } from "../components/ListPagination";

const RANGE_OPTIONS = [
  { key: "today", label: "Today", days: 1, buckets: 6, prevFactor: 0.94 },
  { key: "7d", label: "Last 7 Days", days: 7, buckets: 7, prevFactor: 0.91 },
  { key: "30d", label: "Last 30 Days", days: 30, buckets: 10, prevFactor: 0.88 },
  { key: "90d", label: "Last 90 Days", days: 90, buckets: 12, prevFactor: 0.85 },
];

function round2(v) {
  return Number((Number(v) || 0).toFixed(2));
}

function round1(v) {
  return Number((Number(v) || 0).toFixed(1));
}

function fmtMoney(v) {
  const num = Number(v) || 0;
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function classifyTier(marginPercent) {
  if (marginPercent < 0) return "loss";
  if (marginPercent < 10) return "at_risk";
  if (marginPercent < 25) return "moderate";
  return "healthy";
}

function computeClientAnalytics(products, { range = "30d", vendor = "all", tier = "all" } = {}) {
  const rangeMeta = RANGE_OPTIONS.find((r) => r.key === range) || RANGE_OPTIONS[2];

  const normalized = products.map((p, idx) => {
    const salePrice = Number(p.salePrice ?? p.price ?? 49.99);
    const cogs = Number(p.cogs ?? round2(salePrice * 0.32));
    const shippingCost = Number(p.shippingCost ?? 5.95);
    const adSpendPerUnit = Number(p.adSpendPerUnit ?? round2(salePrice * 0.18));
    const returnLoss = Number(p.amortizedReturnLoss ?? p.returnLoss ?? round2(salePrice * 0.02));
    const monthlyVolume = Math.max(1, Number(p.monthlyVolume ?? 90));
    const discountRate = Number(p.discountRate ?? 0.08);
    const inventoryQuantity = Math.max(0, Number(p.inventoryQuantity ?? 65));

    const unitsSold = Math.max(1, Math.round((monthlyVolume / 30) * rangeMeta.days));
    const grossSales = round2(salePrice * unitsSold);
    const discounts = round2(
      p.leakageHasOverride ? Number(p.leakageDiscountAmount || 0) * unitsSold : grossSales * discountRate
    );
    const netSales = round2(grossSales - discounts);

    const totalCogs = round2(cogs * unitsSold);
    const totalShipping = round2(shippingCost * unitsSold);
    const totalGatewayFees = round2(
      netSales * 0.029 + unitsSold * 0.3 + Number(p.leakageGatewayFee || 0) * unitsSold
    );
    const totalAdSpend = round2(adSpendPerUnit * unitsSold);
    const totalReturnLoss = round2((returnLoss + Number(p.leakageReturnLoss || 0)) * unitsSold);
    const totalLoadedCost = round2(
      totalCogs + totalShipping + totalGatewayFees + totalAdSpend + totalReturnLoss
    );
    const netProfit = round2(netSales - totalLoadedCost);
    const netMarginPercent = netSales > 0 ? round1((netProfit / netSales) * 100) : 0;
    const profitPerUnit = round2(netProfit / unitsSold);
    const marginTier = classifyTier(netMarginPercent);
    const inventoryValue = round2(inventoryQuantity * cogs);
    const annualizedProfit = netProfit * (365 / rangeMeta.days);
    const gmroi = inventoryValue > 0 ? round2(annualizedProfit / inventoryValue) : 0;

    return {
      productId: p.productId || p.id || `prod-${idx + 1}`,
      variantId: p.variantId || "",
      variantTitle: p.variantTitle || "",
      title: p.title || `Product ${idx + 1}`,
      sku: p.sku || `SKU-${idx + 1}`,
      vendor: p.vendor || "Store Catalog",
      imageUrl: p.imageUrl || "",
      salePrice: round2(salePrice),
      cogs: round2(cogs),
      unitsSold,
      grossSales,
      discounts,
      netSales,
      totalCogs,
      totalShipping,
      totalGatewayFees,
      totalAdSpend,
      totalReturnLoss,
      totalLoadedCost,
      netProfit,
      netMarginPercent,
      profitPerUnit,
      marginTier,
      inventoryQuantity,
      inventoryValue,
      gmroi,
    };
  });

  const vendors = Array.from(new Set(normalized.map((p) => p.vendor).filter(Boolean))).sort();
  const filtered = normalized.filter((p) => {
    if (vendor !== "all" && p.vendor !== vendor) return false;
    if (tier !== "all" && p.marginTier !== tier) return false;
    return true;
  });

  let grossSales = 0;
  let discounts = 0;
  let netSales = 0;
  let totalCogs = 0;
  let totalShipping = 0;
  let totalGatewayFees = 0;
  let totalAdSpend = 0;
  let totalReturnLoss = 0;
  let totalLoadedCost = 0;
  let trueNetProfit = 0;
  let totalUnitsSold = 0;
  let totalInventoryValue = 0;
  let trappedCapital = 0;

  const healthDistribution = {
    healthy: { count: 0, netSales: 0, netProfit: 0 },
    moderate: { count: 0, netSales: 0, netProfit: 0 },
    at_risk: { count: 0, netSales: 0, netProfit: 0 },
    loss: { count: 0, netSales: 0, netProfit: 0 },
  };

  for (const p of filtered) {
    grossSales += p.grossSales;
    discounts += p.discounts;
    netSales += p.netSales;
    totalCogs += p.totalCogs;
    totalShipping += p.totalShipping;
    totalGatewayFees += p.totalGatewayFees;
    totalAdSpend += p.totalAdSpend;
    totalReturnLoss += p.totalReturnLoss;
    totalLoadedCost += p.totalLoadedCost;
    trueNetProfit += p.netProfit;
    totalUnitsSold += p.unitsSold;
    totalInventoryValue += p.inventoryValue;

    if (p.marginTier === "at_risk" || p.marginTier === "loss") {
      trappedCapital += p.inventoryValue;
    }

    const bucket = healthDistribution[p.marginTier];
    bucket.count += 1;
    bucket.netSales = round2(bucket.netSales + p.netSales);
    bucket.netProfit = round2(bucket.netProfit + p.netProfit);
  }

  grossSales = round2(grossSales);
  discounts = round2(discounts);
  netSales = round2(netSales);
  totalCogs = round2(totalCogs);
  totalShipping = round2(totalShipping);
  totalGatewayFees = round2(totalGatewayFees);
  totalAdSpend = round2(totalAdSpend);
  totalReturnLoss = round2(totalReturnLoss);
  totalLoadedCost = round2(totalLoadedCost);
  trueNetProfit = round2(trueNetProfit);
  totalInventoryValue = round2(totalInventoryValue);
  trappedCapital = round2(trappedCapital);

  const netMarginPercent = netSales > 0 ? round1((trueNetProfit / netSales) * 100) : 0;
  const hiddenLeakage = round2(discounts + totalShipping + totalGatewayFees + totalReturnLoss);
  const roas = totalAdSpend > 0 ? round2(netSales / totalAdSpend) : 0;
  const merPercent = netSales > 0 ? round1((totalAdSpend / netSales) * 100) : 0;
  const avgProfitPerUnit = totalUnitsSold > 0 ? round2(trueNetProfit / totalUnitsSold) : 0;
  const annualizedProfit = trueNetProfit * (365 / rangeMeta.days);
  const gmroi = totalInventoryValue > 0 ? round2(annualizedProfit / totalInventoryValue) : 0;

  const prevNetSales = round2(netSales * rangeMeta.prevFactor);
  const prevNetProfit = round2(trueNetProfit * (rangeMeta.prevFactor - 0.03));
  const netSalesDeltaPercent =
    prevNetSales > 0 ? round1(((netSales - prevNetSales) / prevNetSales) * 100) : 0;
  const netProfitDeltaPercent =
    prevNetProfit !== 0
      ? round1(((trueNetProfit - prevNetProfit) / Math.abs(prevNetProfit)) * 100)
      : 0;

  const now = new Date();
  const labels =
    rangeMeta.key === "today"
      ? ["8 AM", "10 AM", "12 PM", "2 PM", "4 PM", "6 PM"]
      : Array.from({ length: rangeMeta.buckets }, (_, idx) => {
        const offset = (rangeMeta.buckets - 1 - idx) * (rangeMeta.key === "7d" ? 1 : rangeMeta.key === "30d" ? 3 : 7);
        const d = new Date(now);
        d.setDate(now.getDate() - offset);
        return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      });

  const weights = labels.map((_, idx) => {
    const angle = ((idx + 1) / Math.max(1, labels.length)) * Math.PI * 2;
    return 0.88 + 0.14 * Math.sin(angle) + (idx / Math.max(1, labels.length)) * 0.12;
  });
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  const trendSeries = labels.map((label, idx) => {
    const share = weights[idx] / weightSum;
    const bGross = round2(grossSales * share);
    const bNet = round2(netSales * share);
    const bCosts = round2(totalLoadedCost * share);
    const bProfit = round2(bNet - bCosts);
    return {
      label,
      grossSales: bGross,
      netSales: bNet,
      totalCosts: bCosts,
      netProfit: bProfit,
      marginPercent: bNet > 0 ? round1((bProfit / bNet) * 100) : 0,
    };
  });

  const pctOfGross = (amt) => (grossSales > 0 ? round1((amt / grossSales) * 100) : 0);
  const waterfall = [
    { key: "grossSales", label: "Gross Revenue", amount: grossSales, percent: grossSales > 0 ? 100 : 0, type: "positive" },
    { key: "discounts", label: "Discounts & Promos", amount: discounts, percent: pctOfGross(discounts), type: "deduction" },
    { key: "cogs", label: "Product COGS", amount: totalCogs, percent: pctOfGross(totalCogs), type: "deduction" },
    { key: "shipping", label: "Shipping & Fulfillment", amount: totalShipping, percent: pctOfGross(totalShipping), type: "deduction" },
    { key: "gateway", label: "Payment Gateway Fees", amount: totalGatewayFees, percent: pctOfGross(totalGatewayFees), type: "deduction" },
    { key: "adSpend", label: "Ad Spend / CAC", amount: totalAdSpend, percent: pctOfGross(totalAdSpend), type: "deduction" },
    { key: "returns", label: "Return & Refund Loss", amount: totalReturnLoss, percent: pctOfGross(totalReturnLoss), type: "deduction" },
    { key: "netProfit", label: "True Net Profit", amount: trueNetProfit, percent: pctOfGross(trueNetProfit), type: trueNetProfit >= 0 ? "profit" : "loss" },
  ];

  const alerts = [];
  if (healthDistribution.loss.count > 0) {
    alerts.push({
      id: "loss-skus",
      severity: "critical",
      title: `${healthDistribution.loss.count} SKU${healthDistribution.loss.count > 1 ? "s are" : " is"} losing money after full cost waterfall`,
      description: `Net loss of ${fmtMoney(Math.abs(healthDistribution.loss.netProfit))} in ${rangeMeta.label.toLowerCase()}. Adjust retail pricing or reduce ad spend.`,
      actionLabel: "Fix in Smart Pricing Advisor",
      route: "/app/smart-pricing-advisor",
    });
  }
  if (merPercent > 22) {
    alerts.push({
      id: "high-cac",
      severity: "warning",
      title: `Ad Spend consumes ${merPercent}% of Net Sales (ROAS ${roas}x)`,
      description: "Acquisition costs are compressing unit margins. Review high-CAC SKUs in Profit Leakage Detector.",
      actionLabel: "Audit Profit Leakage",
      route: "/app/profit-leakage-detector",
    });
  }
  if (trappedCapital > 0) {
    alerts.push({
      id: "trapped-capital",
      severity: "warning",
      title: `${fmtMoney(trappedCapital)} tied up in low-margin inventory`,
      description: "Working capital is locked in At-Risk or Loss-Making SKUs. Rebalance stock with Inventory Intelligence.",
      actionLabel: "Open Inventory Intelligence",
      route: "/app/inventory-profit-intelligence",
    });
  }
  if (discounts > 0 && grossSales > 0 && (discounts / grossSales) * 100 >= 7) {
    alerts.push({
      id: "discount-erosion",
      severity: "info",
      title: `Discounts surrendered ${fmtMoney(discounts)} (${pctOfGross(discounts)}% of Gross)`,
      description: "Simulate break-even volume surges before launching your next store-wide promotion.",
      actionLabel: "Simulate in Discount Analyzer",
      route: "/app/discount-impact-analyzer",
    });
  }
  if (alerts.length === 0) {
    alerts.push({
      id: "healthy-store",
      severity: "success",
      title: "Store margins are healthy across the selected period",
      description: "No critical margin leaks detected. Review Smart Pricing Advisor for scaling opportunities.",
      actionLabel: "Open Pricing Advisor",
      route: "/app/smart-pricing-advisor",
    });
  }

  return {
    range: rangeMeta.key,
    rangeLabel: rangeMeta.label,
    days: rangeMeta.days,
    filters: { vendor, tier, vendors },
    kpis: {
      grossSales,
      discounts,
      netSales,
      trueNetProfit,
      netMarginPercent,
      totalLoadedCost,
      hiddenLeakage,
      totalAdSpend,
      roas,
      merPercent,
      totalUnitsSold,
      avgProfitPerUnit,
      totalInventoryValue,
      trappedCapital,
      gmroi,
      netSalesDeltaPercent,
      netProfitDeltaPercent,
      productCount: filtered.length,
    },
    trendSeries,
    waterfall,
    healthDistribution,
    alerts,
    products: [...filtered].sort((a, b) => b.netProfit - a.netProfit),
  };
}

function computeClientCompetitorAnalytics(trackers = []) {
  const list = Array.isArray(trackers) ? trackers : [];
  const items = [];
  const storeSet = new Set();

  for (const tracker of list) {
    const competitors = Array.isArray(tracker.competitors) ? tracker.competitors : [];
    const myPrice = round2(tracker.myPrice || 0);
    const totalCost = round2(tracker.totalCost || tracker.cogs || 0);
    const myMarginPercent = round1(tracker.marginPercent || 0);

    for (const comp of competitors) {
      const compName = comp.name || "Competitor Store";
      const compPrice = round2(comp.price || 0);
      const compShipping = round2(comp.shipping || 0);
      const compLanded = round2(compPrice + compShipping);
      const priceDiffDollar = round2(myPrice - compPrice);
      const priceDiffPercent = compPrice > 0 ? round1((priceDiffDollar / compPrice) * 100) : 0;
      const matchProfit = round2(compPrice - totalCost);
      const matchMarginPercent = compPrice > 0 ? round1((matchProfit / compPrice) * 100) : 0;

      let position = "at_market";
      if (compPrice < myPrice - 0.5) position = "cheaper_than_us";
      else if (compPrice > myPrice + 0.5) position = "pricier_than_us";

      let safetyStatus = "safe_to_match";
      if (matchMarginPercent < 0) safetyStatus = "loss_risk";
      else if (matchMarginPercent < 12) safetyStatus = "risk_low_margin";

      storeSet.add(compName);

      items.push({
        id: `${tracker.productId || tracker._id}-${tracker.variantId || "base"}-${comp._id || compName}`,
        productId: tracker.productId || "",
        variantId: tracker.variantId || "",
        variantTitle: tracker.variantTitle || "",
        productTitle: tracker.title || "Tracked Product",
        sku: tracker.sku || "",
        imageUrl: tracker.imageUrl || "",
        competitorStore: compName,
        competitorUrl: comp.url || "",
        competitorPrice: compPrice,
        competitorShipping: compShipping,
        competitorLandedPrice: compLanded,
        myPrice,
        myMarginPercent,
        priceDiffDollar,
        priceDiffPercent,
        matchProfit,
        matchMarginPercent,
        position,
        safetyStatus,
        inStock: comp.inStock !== false,
        lastChecked: comp.lastChecked || tracker.updatedAt || null,
      });
    }
  }

  return {
    summary: {
      trackedProductsCount: list.length,
      totalCompetitorListings: items.length,
      uniqueCompetitorStores: storeSet.size,
      avgCompetitorPrice:
        items.length > 0
          ? round2(items.reduce((sum, i) => sum + i.competitorPrice, 0) / items.length)
          : 0,
      cheaperThanUsCount: items.filter((i) => i.position === "cheaper_than_us").length,
      safeToMatchCount: items.filter((i) => i.safetyStatus === "safe_to_match").length,
    },
    stores: Array.from(storeSet).sort(),
    items,
  };
}

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo.myshopify.com";
  const { activePlanKey } = await getActivePlanKey({ admin, billing });

  // 1. Fetch live Shopify catalog ONLY to enrich app-worked products (inventory, vendor, image)
  let shopifyProducts = [];
  try {
    shopifyProducts = await fetchAllShopifyProducts(admin, {
      includeHandle: true,
      includeVendor: true,
      variantsFirst: 50,
    });
  } catch (err) {
    console.warn("[Analytics] Shopify GraphQL catalog fetch warning:", err.message);
  }

  // 2. Fetch ONLY Merchant Own Store products worked on / saved in MarginPilot (MongoDB)
  let mongoProfiles = [];
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.success && Array.isArray(data.data)) {
        mongoProfiles = data.data;
      }
    }
  } catch (err) {
    console.warn("[Analytics] Backend MongoDB profiles fetch warning:", err.message);
  }

  // 3. Fetch ONLY Competitor Store products tracked in Competitor Price Intelligence (MongoDB)
  let competitorTrackers = [];
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/competitor-intelligence/summary?shop=${encodeURIComponent(shop)}`
    );
    if (res.ok) {
      const data = await res.json();
      if (data?.success && Array.isArray(data.data)) {
        competitorTrackers = data.data;
      }
    }
  } catch (err) {
    console.warn("[Analytics] Competitor trackers fetch warning:", err.message);
  }

  // 3b. Fetch Profit Leakage Settings
  let profitLeakageSettings = null;
  try {
    const hcRes = await backendFetch(`${BACKEND_URL}/api/hidden-costs/summary?shop=${encodeURIComponent(shop)}`);
    if (hcRes.ok) {
      const hcData = await hcRes.json();
      profitLeakageSettings = hcData?.data?.profitLeakageSettings || null;
    }
  } catch (err) {
    console.warn("[Analytics] Profit leakage settings fetch warning:", err.message);
  }

  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  // Enrich ONLY app-worked mongoProfiles with live Shopify inventory/vendor/image
  const appWorkedProducts = mongoProfiles.map((mp) => {
    const { product: matchedSp, variant: matchedVariant, imageUrl: shopifyImg } =
      findShopifyMatch(shopifyLookup, {
        productId: mp.productId,
        variantId: mp.variantId,
        sku: mp.sku,
        title: mp.title,
      });

    const rawVariantTitle = mp.variantTitle || matchedVariant?.title || "";
    const variantTitle = rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";

    const rawComps =
      Array.isArray(mp.competitors) && mp.competitors.length > 0
        ? mp.competitors
        : mp.competitor && (mp.competitor.storeName || mp.competitor.salePrice > 0 || mp.competitor.title)
          ? [mp.competitor]
          : [];

    const rawSalePrice = Number(mp.salePrice ?? matchedVariant?.price ?? 0);
    const leakage = resolveProfitLeakageDeductions(mp, rawSalePrice, profitLeakageSettings, "merchant");
    const effectiveTotalDeductions = Number(mp.totalDeductions ?? 0) + leakage.totalDeduction;
    const effectiveMarginPercent = leakage.hasOverride
      ? rawSalePrice > 0
        ? Number((((rawSalePrice - effectiveTotalDeductions) / rawSalePrice) * 100).toFixed(1))
        : 0
      : mp.netMarginPercent;

    return {
      productId: mp.productId,
      variantId: mp.variantId || matchedVariant?.id || "",
      variantTitle,
      title: mp.title || matchedSp?.title || "Tracked Product",
      sku: mp.sku || matchedVariant?.sku || "SKU",
      vendor: matchedSp?.vendor || mp.vendor || "Own Store",
      imageUrl: mp.imageUrl || shopifyImg || "",
      salePrice: rawSalePrice,
      cogs: Number(mp.cogs ?? matchedVariant?.inventoryItem?.unitCost?.amount ?? 0),
      shippingCost: Number(mp.shippingCost ?? 0),
      adSpendPerUnit: Number(mp.adSpendPerUnit ?? 0),
      returnLoss: Number(mp.amortizedReturnLoss ?? mp.returnLoss ?? 0),
      monthlyVolume: Number(mp.monthlyVolume ?? 30),
      inventoryQuantity: Number(matchedVariant?.inventoryQuantity ?? mp.inventoryQuantity ?? 0),
      totalDeductions: Number(effectiveTotalDeductions.toFixed(2)),
      netMarginPercent: effectiveMarginPercent,
      leakageHasOverride: leakage.hasOverride,
      leakageDiscountAmount: leakage.discountAmount,
      leakageGatewayFee: leakage.gatewayFee,
      leakageReturnLoss: leakage.returnLoss,
      competitors: rawComps,
    };
  });

  // Enrich competitorTrackers with variantTitle & imageUrl from Shopify catalog if missing
  const enrichedTrackers = competitorTrackers.map((ct) => {
    const { variant: matchedVariant, imageUrl: shopifyImg } = findShopifyMatch(shopifyLookup, {
      productId: ct.productId,
      variantId: ct.variantId,
      sku: ct.sku,
      title: ct.productTitle || ct.title,
    });
    const rawVariantTitle = ct.variantTitle || matchedVariant?.title || "";
    const variantTitle = rawVariantTitle && rawVariantTitle !== "Default Title" ? rawVariantTitle : "";
    return {
      ...ct,
      imageUrl: ct.imageUrl || shopifyImg || "",
      variantTitle,
    };
  });

  // Also merge all competitors saved in AI Profit Calculator & Hidden Cost Detector (mongoProfiles)
  const trackerByProductId = new Map();
  for (const t of enrichedTrackers) {
    if (t?.productId) trackerByProductId.set(t.productId, t);
  }
  for (const mp of appWorkedProducts) {
    const comps = Array.isArray(mp.competitors) ? mp.competitors : [];
    if (comps.length === 0) continue;
    const myPrice = Number(mp.salePrice || 0);
    const totalCost = Number(
      mp.totalDeductions ||
      (mp.cogs + mp.shippingCost + mp.adSpendPerUnit + mp.returnLoss + (myPrice > 0 ? myPrice * 0.029 + 0.3 : 0))
    );
    const myMarginPercent =
      mp.netMarginPercent !== undefined
        ? Number(mp.netMarginPercent)
        : myPrice > 0
          ? Number((((myPrice - totalCost) / myPrice) * 100).toFixed(1))
          : 0;
    const mappedComps = comps.map((c, idx) => ({
      _id: c.competitorId || `comp-${idx + 1}`,
      name: c.storeName || c.name || `Competitor ${idx + 1}`,
      price: Number(c.salePrice || 0),
      shipping: Number(c.shippingCost || 0),
      url: c.url || "",
      inStock: c.inStock !== false,
      lastChecked: c.savedAt || null,
    }));

    const existing = trackerByProductId.get(mp.productId);
    if (existing) {
      const existingList = Array.isArray(existing.competitors) ? [...existing.competitors] : [];
      const seen = new Set(existingList.map((ec) => `${(ec.name || "").toLowerCase()}::${Number(ec.price || 0)}`));
      for (const mc of mappedComps) {
        const key = `${mc.name.toLowerCase()}::${mc.price}`;
        if (!seen.has(key)) {
          existingList.push(mc);
          seen.add(key);
        }
      }
      existing.competitors = existingList;
    } else {
      const newTracker = {
        _id: `prof-track-${mp.productId}`,
        productId: mp.productId,
        variantId: mp.variantId || "",
        variantTitle: mp.variantTitle || "",
        title: mp.title,
        sku: mp.sku,
        imageUrl: mp.imageUrl,
        myPrice,
        totalCost,
        marginPercent: myMarginPercent,
        competitors: mappedComps,
      };
      enrichedTrackers.push(newTracker);
      trackerByProductId.set(mp.productId, newTracker);
    }
  }

  let backendAnalytics = null;
  let backendCompetitorAnalytics = null;
  try {
    const res = await backendFetch(`${BACKEND_URL}/api/analytics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shop,
        products: appWorkedProducts,
        competitorTrackers: enrichedTrackers,
        range: "30d",
      }),
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.success) {
        backendAnalytics = json.data || null;
        backendCompetitorAnalytics = json.competitorAnalytics || null;
      }
    }
  } catch (err) {
    console.warn("[Analytics] Backend POST /api/analytics fallback to local:", err.message);
  }

  return {
    shop,
    appWorkedProducts,
    competitorTrackers: enrichedTrackers,
    initialAnalytics: backendAnalytics,
    initialCompetitorAnalytics: backendCompetitorAnalytics,
    activePlanKey,
  };
};

function TrendChart({ series, metricView }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);

  if (!series || series.length === 0) {
    return (
      <Box padding="400">
        <Text as="p" tone="subdued">
          No trend data available for the selected filters.
        </Text>
      </Box>
    );
  }

  const width = 640;
  const height = 220;
  const padLeft = 56;
  const padRight = 20;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const allValues = series.flatMap((d) => {
    if (metricView === "profit") return [d.netProfit, 0];
    return [d.netSales, d.totalCosts, d.netProfit, 0];
  });
  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(100, ...allValues);
  const span = maxVal - minVal || 1;

  const xFor = (i) =>
    series.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (series.length - 1)) * plotW;
  const yFor = (val) => padTop + plotH - ((val - minVal) / span) * plotH;

  const buildPath = (getter) =>
    series
      .map((d, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(getter(d)).toFixed(1)}`)
      .join(" ");

  const buildArea = (getter) => {
    const line = buildPath(getter);
    const baseY = yFor(0).toFixed(1);
    return `${line} L ${xFor(series.length - 1).toFixed(1)} ${baseY} L ${xFor(0).toFixed(1)} ${baseY} Z`;
  };

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minVal + span * t);
  const activePoint = hoveredIdx !== null ? series[hoveredIdx] : null;

  return (
    <BlockStack gap="300">
      <Box position="relative" width="100%">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          overflow="visible"
        >
          {gridTicks.map((tick, idx) => {
            const y = yFor(tick);
            return (
              <g key={idx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#E4E5E7"
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                  strokeWidth={tick === 0 ? 1.2 : 1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="10"
                  fill="#6D7175"
                >
                  ${Math.round(tick).toLocaleString("en-US")}
                </text>
              </g>
            );
          })}

          {metricView !== "profit" && (
            <>
              <path d={buildArea((d) => d.netSales)} fill="rgba(0, 128, 96, 0.08)" />
              <path
                d={buildPath((d) => d.netSales)}
                fill="none"
                stroke="#008060"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
              <path
                d={buildPath((d) => d.totalCosts)}
                fill="none"
                stroke="#D72C0D"
                strokeWidth="2"
                strokeDasharray="5 4"
                strokeLinecap="round"
              />
            </>
          )}

          {metricView === "profit" && (
            <path d={buildArea((d) => d.netProfit)} fill="rgba(44, 110, 203, 0.12)" />
          )}
          <path
            d={buildPath((d) => d.netProfit)}
            fill="none"
            stroke="#2C6ECB"
            strokeWidth="2.5"
            strokeLinecap="round"
          />

          {series.map((d, i) => {
            const cx = xFor(i);
            return (
              <g key={d.label}>
                {(i === 0 || i === series.length - 1 || i % Math.ceil(series.length / 6) === 0) && (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#6D7175"
                  >
                    {d.label}
                  </text>
                )}

                {hoveredIdx === i && (
                  <line
                    x1={cx}
                    y1={padTop}
                    x2={cx}
                    y2={height - padBottom}
                    stroke="#8C9196"
                    strokeDasharray="2 2"
                  />
                )}

                {metricView !== "profit" && (
                  <circle
                    cx={cx}
                    cy={yFor(d.netSales)}
                    r={hoveredIdx === i ? 5 : 3}
                    fill="#008060"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                )}
                <circle
                  cx={cx}
                  cy={yFor(d.netProfit)}
                  r={hoveredIdx === i ? 5 : 3}
                  fill="#2C6ECB"
                  stroke="#FFFFFF"
                  strokeWidth="1.5"
                />

                <rect
                  x={cx - plotW / (series.length * 2)}
                  y={padTop}
                  width={plotW / Math.max(1, series.length)}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoveredIdx(i)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              </g>
            );
          })}
        </svg>
      </Box>

      <InlineStack align="space-between" blockAlign="center" wrap>
        <InlineStack gap="400">
          {metricView !== "profit" && (
            <>
              <InlineStack gap="150" blockAlign="center">
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <rect width="10" height="10" rx="2" fill="#008060" />
                </svg>
                <Text as="span" variant="bodySm" tone="subdued">Net Sales</Text>
              </InlineStack>
              <InlineStack gap="150" blockAlign="center">
                <svg width="10" height="2" viewBox="0 0 10 2" aria-hidden="true">
                  <rect width="10" height="2" fill="#D72C0D" />
                </svg>
                <Text as="span" variant="bodySm" tone="subdued">Total Loaded Costs</Text>
              </InlineStack>
            </>
          )}
          <InlineStack gap="150" blockAlign="center">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect width="10" height="10" rx="2" fill="#2C6ECB" />
            </svg>
            <Text as="span" variant="bodySm" tone="subdued">True Net Profit</Text>
          </InlineStack>
        </InlineStack>

        {activePoint ? (
          <InlineStack gap="300">
            <Badge tone="info">{activePoint.label}</Badge>
            <Text as="span" variant="bodySm" fontWeight="semibold">
              Sales: {fmtMoney(activePoint.netSales)}
            </Text>
            <Text as="span" variant="bodySm" tone="critical">
              Costs: {fmtMoney(activePoint.totalCosts)}
            </Text>
            <Text as="span" variant="bodySm" fontWeight="semibold" tone={activePoint.netProfit >= 0 ? "success" : "critical"}>
              Profit: {fmtMoney(activePoint.netProfit)} ({activePoint.marginPercent}%)
            </Text>
          </InlineStack>
        ) : (
          <Text as="span" variant="bodySm" tone="subdued">
            Hover over chart points to inspect period breakdown
          </Text>
        )}
      </InlineStack>
    </BlockStack>
  );
}

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  if (formData.get("intent") === "log_sync") {
    return handlePageSyncAction({
      shop,
      module: "analytics",
      moduleLabel: "Store Profit Analytics",
      title: "Synced store catalog & analytics",
      description: "Refreshed 6-item cost waterfall and margin health analytics.",
      route: "/app/analytics",
    });
  }

  return { ok: true };
};

export default function AnalyticsPage() {
  const {
    appWorkedProducts = [],
    competitorTrackers = [],
    initialAnalytics,
    initialCompetitorAnalytics,
    activePlanKey = "free",
  } = useLoaderData();
  const planLimits = useMemo(() => getPlanEntitlements(activePlanKey), [activePlanKey]);
  const navigate = useNavigate();
  const { mdUp } = useBreakpoints({ defaults: { mdUp: true } });

  const [pageReady, setPageReady] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPageReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const [range, setRange] = useState(planLimits.defaultPeriod);
  const [vendorFilter, setVendorFilter] = useState("all");
  const [tierFilter, setTierFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [metricView, setMetricView] = useState("all");
  const [sortBy, setSortBy] = useState("profit_desc");
  const { mdDown } = useBreakpoints();
  const [matrixSection, setMatrixSection] = useState("both");

  const analytics = useMemo(() => {
    if (
      initialAnalytics &&
      range === "30d" &&
      vendorFilter === "all" &&
      tierFilter === "all"
    ) {
      return initialAnalytics;
    }
    return computeClientAnalytics(appWorkedProducts, {
      range,
      vendor: vendorFilter,
      tier: tierFilter,
    });
  }, [initialAnalytics, appWorkedProducts, range, vendorFilter, tierFilter]);

  const competitorAnalytics = useMemo(() => {
    if (initialCompetitorAnalytics) return initialCompetitorAnalytics;
    return computeClientCompetitorAnalytics(competitorTrackers);
  }, [initialCompetitorAnalytics, competitorTrackers]);

  const { kpis, trendSeries, waterfall, healthDistribution, alerts, products, filters } = analytics;

  const visibleProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? products.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.vendor.toLowerCase().includes(q)
      )
      : products;

    const sorted = [...filtered];
    if (sortBy === "profit_desc") sorted.sort((a, b) => b.netProfit - a.netProfit);
    else if (sortBy === "profit_asc") sorted.sort((a, b) => a.netProfit - b.netProfit);
    else if (sortBy === "margin_desc") sorted.sort((a, b) => b.netMarginPercent - a.netMarginPercent);
    else if (sortBy === "margin_asc") sorted.sort((a, b) => a.netMarginPercent - b.netMarginPercent);
    else if (sortBy === "sales_desc") sorted.sort((a, b) => b.netSales - a.netSales);
    return sorted;
  }, [products, searchQuery, sortBy]);

  const visibleCompetitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = competitorAnalytics?.items || [];
    if (!q) return list;
    return list.filter(
      (c) =>
        c.productTitle.toLowerCase().includes(q) ||
        c.sku.toLowerCase().includes(q) ||
        c.competitorStore.toLowerCase().includes(q)
    );
  }, [competitorAnalytics, searchQuery]);

  const ownProductsPagination = usePagination(applyProductLimit(visibleProducts, planLimits.productLimit));
  const competitorProductsPagination = usePagination(applyProductLimit(visibleCompetitors, planLimits.productLimit));

  const handleExportCsv = () => {
    const headers = [
      "Section",
      "Store / Vendor",
      "Product",
      "SKU",
      "Units Sold",
      "Your Price / Net Sales",
      "Competitor Price / Loaded Cost",
      "Net Profit / Match Profit",
      "Margin %",
      "Stock",
    ];
    const ownRows = visibleProducts.map((p) => [
      '"Merchant Own Store"',
      `"${String(p.vendor).replace(/"/g, '""')}"`,
      `"${String(p.title).replace(/"/g, '""')}"`,
      `"${String(p.sku).replace(/"/g, '""')}"`,
      p.unitsSold,
      p.netSales,
      p.totalLoadedCost,
      p.netProfit,
      p.netMarginPercent,
      p.inventoryQuantity,
    ]);
    const compRows = visibleCompetitors.map((c) => [
      '"Competitor Store"',
      `"${String(c.competitorStore).replace(/"/g, '""')}"`,
      `"${String(c.productTitle).replace(/"/g, '""')}"`,
      `"${String(c.sku).replace(/"/g, '""')}"`,
      "-",
      c.myPrice,
      c.competitorLandedPrice,
      c.matchProfit,
      c.matchMarginPercent,
      c.inStock ? "In Stock" : "Out of Stock",
    ]);
    const csv = [headers.join(","), ...ownRows.map((r) => r.join(",")), ...compRows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `marginpilot-analytics-${range}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const vendorOptions = [
    { label: "All Vendors", value: "all" },
    ...filters.vendors.map((v) => ({ label: v, value: v })),
  ];

  const tierOptions = [
    { label: "All Margin Tiers", value: "all" },
    { label: "Healthy (>= 25%)", value: "healthy" },
    { label: "Moderate (10% - 25%)", value: "moderate" },
    { label: "At-Risk (0% - 10%)", value: "at_risk" },
    { label: "Loss-Making (< 0%)", value: "loss" },
  ];

  const sortOptions = [
    { label: "Sort: Highest Net Profit", value: "profit_desc" },
    { label: "Sort: Lowest Net Profit", value: "profit_asc" },
    { label: "Sort: Highest Margin %", value: "margin_desc" },
    { label: "Sort: Lowest Margin %", value: "margin_asc" },
    { label: "Sort: Highest Net Sales", value: "sales_desc" },
  ];

  const totalTierCount =
    healthDistribution.healthy.count +
    healthDistribution.moderate.count +
    healthDistribution.at_risk.count +
    healthDistribution.loss.count;

  const tierBadge = (tier) => {
    if (tier === "healthy") return <Badge tone="success">Healthy</Badge>;
    if (tier === "moderate") return <Badge tone="info">Moderate</Badge>;
    if (tier === "at_risk") return <Badge tone="warning">At-Risk</Badge>;
    return <Badge tone="critical">Loss</Badge>;
  };

  const renderDeltaBadge = (delta) => {
    const isUp = delta >= 0;
    return (
      <Badge tone={isUp ? "success" : "critical"} icon={isUp ? ArrowUpIcon : ArrowDownIcon}>
        {isUp ? "+" : ""}
        {delta}% vs prev period
      </Badge>
    );
  };

  const { syncAction, refreshAction } = usePageSyncAndRefresh({
    syncToast: "Store analytics synced & refreshed",
    refreshToast: "Analytics data refreshed",
  });

  return (
    <>
      <style>{`
        @media (max-width: 767px) {
          .mp-mobile-segmented-wrap {
            width: 100%;
            max-width: 100%;
          }
          .mp-mobile-segmented-wrap .Polaris-ButtonGroup--variantSegmented {
            flex-wrap: wrap !important;
            gap: 6px !important;
          }
          .mp-mobile-segmented-wrap .Polaris-ButtonGroup__Item {
            margin-left: 0 !important;
          }
          .mp-mobile-segmented-wrap .Polaris-Button {
            border-radius: 8px !important;
            border-left-width: 1px !important;
          }
        }
      `}</style>
      <Page
        title="Store Profit Analytics"
        subtitle="Executive profit, cost waterfall, and margin health intelligence across your Shopify catalog."
        primaryAction={{
          content: "Export CSV",
          icon: ExportIcon,
          onAction: handleExportCsv,
        }}
        secondaryActions={[
          syncAction,
          refreshAction,
          {
            content: "Automated Profit Reports",
            icon: ChartVerticalIcon,
            onAction: () => navigate("/app/automated-profit-reports"),
          },
          {
            content: "Reset Filters",
            icon: RefreshIcon,
            onAction: () => {
              setRange("30d");
              setVendorFilter("all");
              setTierFilter("all");
              setSearchQuery("");
            },
          },
        ]}
      >
        <Box paddingInline={{ xs: "400", sm: "0" }}>
          {!pageReady ? (
            <PageLoadingState
              title="Loading Store Profit Analytics..."
              description="Aggregating profit margins, cost waterfall metrics, and catalog analytics."
            />
          ) : (
            <BlockStack gap="500">
              {appWorkedProducts.length === 0 && (competitorAnalytics?.items?.length || 0) === 0 && (
                <Banner
                  title="No App-Tracked Products Yet"
                  tone="info"
                  action={{
                    content: "Open AI Profit Calculator",
                    onAction: () => navigate("/app/profit-calculator"),
                  }}
                  secondaryAction={{
                    content: "Track Competitor Products",
                    onAction: () => navigate("/app/competitor-price-intelligence"),
                  }}
                >
                  <p>
                    Store Analytics only displays products you are actively working on inside MarginPilot AI.
                    Save a product cost profile in AI Profit Calculator or add competitor listings in Competitor Price Intelligence to see live analytics here.
                  </p>
                </Banner>
              )}

              {/* Top Control & Filter Bar */}
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                    <InlineStack gap="200" blockAlign="center" wrap>
                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                        Date Range:
                      </Text>
                      <Box width={mdUp ? undefined : "100%"}>
                        {mdUp ? (
                          <ButtonGroup variant="segmented">
                            {RANGE_OPTIONS.map((opt) => (
                              <Button
                                key={opt.key}
                                pressed={range === opt.key}
                                disabled={!planLimits.allowedPeriods.includes(opt.key)}
                                icon={!planLimits.allowedPeriods.includes(opt.key) ? LockIcon : undefined}
                                onClick={() => {
                                  if (!planLimits.allowedPeriods.includes(opt.key)) return;
                                  setRange(opt.key);
                                }}
                              >
                                {opt.label}
                              </Button>
                            ))}
                          </ButtonGroup>
                        ) : (
                          <InlineGrid columns={2} gap="200">
                            {RANGE_OPTIONS.map((opt) => (
                              <Button
                                key={opt.key}
                                fullWidth
                                size="slim"
                                variant={range === opt.key ? "primary" : "secondary"}
                                disabled={!planLimits.allowedPeriods.includes(opt.key)}
                                icon={!planLimits.allowedPeriods.includes(opt.key) ? LockIcon : undefined}
                                onClick={() => {
                                  if (!planLimits.allowedPeriods.includes(opt.key)) return;
                                  setRange(opt.key);
                                }}
                              >
                                {opt.label}
                              </Button>
                            ))}
                          </InlineGrid>
                        )}
                      </Box>
                    </InlineStack>

                    <InlineStack gap="200" blockAlign="center" wrap>
                      <Badge tone={appWorkedProducts.length > 0 ? "success" : "attention"}>
                        {appWorkedProducts.length} Own Store SKUs in App
                      </Badge>
                      <Badge tone={(competitorAnalytics?.items?.length || 0) > 0 ? "info" : "new"}>
                        {competitorAnalytics?.items?.length || 0} Competitor Listings Tracked
                      </Badge>
                    </InlineStack>
                  </InlineStack>

                  <Divider />

                  <InlineGrid columns={{ xs: 1, sm: 2, md: 3 }} gap="300">
                    <Select
                      label="Vendor"
                      labelInline
                      options={vendorOptions}
                      value={vendorFilter}
                      onChange={setVendorFilter}
                    />
                    <Select
                      label="Margin Tier"
                      labelInline
                      options={tierOptions}
                      value={tierFilter}
                      onChange={setTierFilter}
                    />
                    <Select
                      label="Product Sort"
                      labelInline
                      options={sortOptions}
                      value={sortBy}
                      onChange={setSortBy}
                    />
                  </InlineGrid>
                </BlockStack>
              </Card>

              {/* Executive KPI Strip */}
              <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h3" variant="headingSm" tone="subdued">
                        Net Sales ({analytics.rangeLabel})
                      </Text>
                      {renderDeltaBadge(kpis.netSalesDeltaPercent)}
                    </InlineStack>
                    <Text as="p" variant="headingXl">
                      {fmtMoney(kpis.netSales)}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Gross: {fmtMoney(kpis.grossSales)} · Discounts: -{fmtMoney(kpis.discounts)}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h3" variant="headingSm" tone="subdued">
                        True Net Profit
                      </Text>
                      {renderDeltaBadge(kpis.netProfitDeltaPercent)}
                    </InlineStack>
                    <Text
                      as="p"
                      variant="headingXl"
                      tone={kpis.trueNetProfit >= 0 ? "success" : "critical"}
                    >
                      {fmtMoney(kpis.trueNetProfit)}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Net Margin: <strong>{kpis.netMarginPercent}%</strong> · {fmtMoney(kpis.avgProfitPerUnit)}/unit
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h3" variant="headingSm" tone="subdued">
                        Total Costs & Leakage
                      </Text>
                      <Tooltip content="Combined COGS, Shipping, Payment Fees, Ad Spend, and Return Losses">
                        <Badge tone="warning">MER {kpis.merPercent}%</Badge>
                      </Tooltip>
                    </InlineStack>
                    <Text as="p" variant="headingXl">
                      {fmtMoney(kpis.totalLoadedCost)}
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      Hidden Leakage: {fmtMoney(kpis.hiddenLeakage)} · ROAS: {kpis.roas}x
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="200">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h3" variant="headingSm" tone="subdued">
                        Inventory Capital & GMROI
                      </Text>
                      <Badge tone={kpis.gmroi >= 2 ? "success" : "attention"}>
                        {kpis.gmroi}x GMROI
                      </Badge>
                    </InlineStack>
                    <Text as="p" variant="headingXl">
                      {fmtMoney(kpis.totalInventoryValue)}
                    </Text>
                    <Text
                      as="p"
                      variant="bodySm"
                      tone={kpis.trappedCapital > 0 ? "critical" : "subdued"}
                    >
                      Trapped in Low-Margin SKUs: {fmtMoney(kpis.trappedCapital)}
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              {/* Trend Chart + 6-Item Cost Waterfall */}
              <InlineGrid columns={{ xs: 1, lg: "2fr 1fr" }} gap="400">
                <PlanLockOverlay
                  isLocked={planLimits.lockAnalyticsTrend}
                  title="Profit Trend Locked"
                  description="Revenue, Costs & True Net Profit Trend requires Essential or Professional plan. Upgrade to unlock."
                >
                  <Card>
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                        <BlockStack gap="050">
                          <Text as="h2" variant="headingMd">
                            Revenue, Costs & True Net Profit Trend
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            {analytics.rangeLabel} performance across {kpis.productCount} active SKUs ({kpis.totalUnitsSold.toLocaleString("en-US")} units)
                          </Text>
                        </BlockStack>
                        <ButtonGroup variant="segmented">
                          <Button pressed={metricView === "all"} onClick={() => setMetricView("all")}>
                            Sales vs Costs
                          </Button>
                          <Button pressed={metricView === "profit"} onClick={() => setMetricView("profit")}>
                            Net Profit Only
                          </Button>
                        </ButtonGroup>
                      </InlineStack>

                      <TrendChart series={trendSeries} metricView={metricView} />
                    </BlockStack>
                  </Card>
                </PlanLockOverlay>

                <PlanLockOverlay
                  isLocked={planLimits.lockAnalyticsWaterfall}
                  title="6-Item Cost Waterfall Locked"
                  description="6-Item Cost Waterfall is not available on the Free plan. Upgrade to unlock."
                >
                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          6-Item Cost Waterfall
                        </Text>
                        <Badge tone="info">% of Gross</Badge>
                      </InlineStack>
                      <Text as="p" variant="bodySm" tone="subdued">
                        How Gross Revenue converts into True Net Profit
                      </Text>
                      <Divider />

                      <BlockStack gap="250">
                        {waterfall.map((item) => {
                          const isNet = item.key === "netProfit";
                          const isGross = item.key === "grossSales";
                          const barTone = isGross
                            ? "highlight"
                            : isNet
                              ? item.amount >= 0
                                ? "success"
                                : "critical"
                              : "primary";
                          return (
                            <BlockStack key={item.key} gap="100">
                              <InlineStack align="space-between" blockAlign="center">
                                <Text
                                  as="span"
                                  variant="bodySm"
                                  fontWeight={isNet || isGross ? "bold" : "regular"}
                                >
                                  {item.label}
                                </Text>
                                <Text
                                  as="span"
                                  variant="bodySm"
                                  fontWeight={isNet || isGross ? "bold" : "semibold"}
                                  tone={
                                    isNet
                                      ? item.amount >= 0
                                        ? "success"
                                        : "critical"
                                      : item.type === "deduction"
                                        ? "subdued"
                                        : "base"
                                  }
                                >
                                  {item.type === "deduction" ? "-" : ""}
                                  {fmtMoney(item.amount)} ({item.percent}%)
                                </Text>
                              </InlineStack>
                              <ProgressBar
                                progress={item.amount === 0 ? 0 : Math.min(100, Math.max(0, Math.abs(item.percent)))}
                                size="small"
                                tone={barTone}
                              />
                            </BlockStack>
                          );
                        })}
                      </BlockStack>
                    </BlockStack>
                  </Card>
                </PlanLockOverlay>
              </InlineGrid>

              {/* Margin Health Distribution + Actionable Alerts */}
              <PlanLockOverlay
                isLocked={planLimits.lockAnalyticsHealthAlerts}
                title="Margin Health & Alerts Locked"
                description="Catalog Margin Health Distribution and Actionable Profit Alerts require Essential or Professional plan. Upgrade to unlock."
              >
                <InlineGrid columns={{ xs: 1, lg: "3fr 2fr" }} gap="400">
                  <Card>
                    <BlockStack gap="400">
                      <InlineStack align="space-between" blockAlign="center">
                        <BlockStack gap="050">
                          <Text as="h2" variant="headingMd">
                            Catalog Margin Health Distribution
                          </Text>
                          <Text as="p" variant="bodySm" tone="subdued">
                            Click any tier card to filter the SKU matrix below
                          </Text>
                        </BlockStack>
                        {tierFilter !== "all" && (
                          <Button variant="plain" onClick={() => setTierFilter("all")}>
                            Clear tier filter
                          </Button>
                        )}
                      </InlineStack>

                      <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
                        {[
                          { key: "healthy", label: "Healthy", sub: ">= 25%", tone: "success" },
                          { key: "moderate", label: "Moderate", sub: "10% - 25%", tone: "info" },
                          { key: "at_risk", label: "At-Risk", sub: "0% - 10%", tone: "warning" },
                          { key: "loss", label: "Losing", sub: "< 0%", tone: "critical" },
                        ].map((t) => {
                          const stat = healthDistribution[t.key];
                          const isSelected = tierFilter === t.key;
                          const sharePct = totalTierCount > 0 ? Math.round((stat.count / totalTierCount) * 100) : 0;
                          return (
                            <Box
                              key={t.key}
                              borderColor={isSelected ? "border-info" : "border"}
                              borderWidth={isSelected ? "050" : "025"}
                              borderRadius="200"
                              padding="300"
                              background={isSelected ? "bg-surface-info" : "bg-surface"}
                            >
                              <Button
                                variant="plain"
                                onClick={() => setTierFilter(isSelected ? "all" : t.key)}
                                textAlign="left"
                                fullWidth
                              >
                                <BlockStack gap="150">
                                  <Badge tone={t.tone}>{t.label}</Badge>
                                  <Text as="p" variant="headingLg">
                                    {stat.count} SKUs
                                  </Text>
                                  <Text as="p" variant="bodySm" tone="subdued">
                                    {t.sub} ({sharePct}%)
                                  </Text>
                                  <Text as="p" variant="bodySm" fontWeight="semibold">
                                    {fmtMoney(stat.netProfit)}
                                  </Text>
                                </BlockStack>
                              </Button>
                            </Box>
                          );
                        })}
                      </InlineGrid>
                    </BlockStack>
                  </Card>

                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="h2" variant="headingMd">
                          Actionable Profit Alerts
                        </Text>
                      </InlineStack>

                      <BlockStack gap="250">
                        {alerts.map((alert) => {
                          const iconSource =
                            alert.severity === "critical" || alert.severity === "warning"
                              ? AlertTriangleIcon
                              : alert.severity === "success"
                                ? CheckCircleIcon
                                : InfoIcon;
                          const badgeTone =
                            alert.severity === "critical"
                              ? "critical"
                              : alert.severity === "warning"
                                ? "warning"
                                : alert.severity === "success"
                                  ? "success"
                                  : "info";

                          return (
                            <Box
                              key={alert.id}
                              padding="300"
                              background="bg-surface-secondary"
                              borderRadius="200"
                            >
                              <InlineStack align="space-between" blockAlign="start" gap="300" wrap>
                                <InlineStack gap="200" blockAlign="start" wrap={false}>
                                  <Box paddingBlockStart="050">
                                    <Icon source={iconSource} tone={badgeTone} />
                                  </Box>
                                  <BlockStack gap="100">
                                    <Text as="p" variant="bodyMd" fontWeight="semibold">
                                      {alert.title}
                                    </Text>
                                    <Text as="p" variant="bodySm" tone="subdued">
                                      {alert.description}
                                    </Text>
                                  </BlockStack>
                                </InlineStack>
                                <Button size="slim" onClick={() => navigate(alert.route)}>
                                  {alert.actionLabel}
                                </Button>
                              </InlineStack>
                            </Box>
                          );
                        })}
                      </BlockStack>
                    </BlockStack>
                  </Card>
                </InlineGrid>
              </PlanLockOverlay>

              {/* Product Profitability & Margin Matrix (Own Store + Competitor Store) */}
              <Card padding="0">
                <Box padding="400">
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                      <BlockStack gap="050">
                        <Text as="h2" variant="headingMd">
                          Product Profitability & Margin Matrix
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Showing only products actively worked on in MarginPilot AI across your store & tracked competitors
                        </Text>
                      </BlockStack>
                      <InlineStack gap="200" blockAlign="center" wrap>
                        {mdUp ? (
                          <ButtonGroup variant="segmented">
                            <Button pressed={matrixSection === "both"} onClick={() => setMatrixSection("both")}>
                              Both Sections ({visibleProducts.length + visibleCompetitors.length})
                            </Button>
                            <Button pressed={matrixSection === "own"} onClick={() => setMatrixSection("own")}>
                              Merchant Own Store ({visibleProducts.length})
                            </Button>
                            <Button pressed={matrixSection === "competitor"} onClick={() => setMatrixSection("competitor")}>
                              Competitor Store ({visibleCompetitors.length})
                            </Button>
                          </ButtonGroup>
                        ) : (
                          <Box width="100%">
                            <BlockStack gap="200">
                              <Button
                                fullWidth
                                size="slim"
                                variant={matrixSection === "both" ? "primary" : "secondary"}
                                onClick={() => setMatrixSection("both")}
                              >
                                Both Sections ({visibleProducts.length + visibleCompetitors.length})
                              </Button>
                              <Button
                                fullWidth
                                size="slim"
                                variant={matrixSection === "own" ? "primary" : "secondary"}
                                onClick={() => setMatrixSection("own")}
                              >
                                Merchant Own Store ({visibleProducts.length})
                              </Button>
                              <Button
                                fullWidth
                                size="slim"
                                variant={matrixSection === "competitor" ? "primary" : "secondary"}
                                onClick={() => setMatrixSection("competitor")}
                              >
                                Competitor Store ({visibleCompetitors.length})
                              </Button>
                            </BlockStack>
                          </Box>
                        )}
                        <Box minWidth="240px">
                          <TextField
                            label="Search SKUs"
                            labelHidden
                            placeholder="Search product, SKU, or store..."
                            prefix={<Icon source={SearchIcon} />}
                            value={searchQuery}
                            onChange={setSearchQuery}
                            clearButton
                            onClearButtonClick={() => setSearchQuery("")}
                            autoComplete="off"
                          />
                        </Box>
                      </InlineStack>
                    </InlineStack>
                  </BlockStack>
                </Box>

                {/* Section 1: Merchant Own Store Products */}
                {(matrixSection === "both" || matrixSection === "own") && (
                  <>
                    <Divider />
                    <Box padding="400" background="bg-surface-secondary">
                      <InlineStack align="space-between" blockAlign="center" wrap>
                        <InlineStack gap="200" blockAlign="center">
                          <Text as="h3" variant="headingSm">
                            Merchant Own Store Product Analytics
                          </Text>
                          <Badge tone="success">{visibleProducts.length} Active in App</Badge>
                        </InlineStack>
                        <Button size="slim" variant="plain" onClick={() => navigate("/app/profit-calculator")}>
                          Manage in AI Profit Calculator
                        </Button>
                      </InlineStack>
                    </Box>

                    {visibleProducts.length === 0 ? (
                      <Box padding="500">
                        <EmptyState
                          heading="No Merchant Own Store products worked on yet"
                          action={{
                            content: "Calculate & Save a Product",
                            onAction: () => navigate("/app/profit-calculator"),
                          }}
                          image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                        >
                          <p>
                            Only products saved or worked on in MarginPilot AI appear here. Open the AI Profit Calculator to analyze and save your first product.
                          </p>
                        </EmptyState>
                      </Box>
                    ) : (
                      <>
                        {!mdDown ? (
                          <IndexTable
                            resourceName={{ singular: "own store product", plural: "own store products" }}
                            itemCount={ownProductsPagination.totalItems}
                            selectable={false}
                            headings={[
                              { title: "Product" },
                              { title: "Units" },
                              { title: "Net Sales" },
                              { title: "Loaded Cost" },
                              { title: "Net Profit" },
                              { title: "Margin" },
                              { title: "Stock" },
                              { title: "Action" },
                            ]}
                          >
                            {ownProductsPagination.paginatedItems.map((p, index) => {
                              const rowKey = `own-${p.productId}-${p.variantId || index}`;
                              const hasVariant = Boolean(p.variantTitle && p.variantTitle !== "Default Title");
                              return (
                                <IndexTable.Row id={rowKey} key={rowKey} position={index}>
                                  <IndexTable.Cell>
                                    <InlineStack gap="300" blockAlign="center" wrap={false}>
                                      <Thumbnail source={p.imageUrl || ImageIcon} alt={p.title} size="small" />
                                      <BlockStack gap="050">
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {p.title}
                                          </Text>
                                          {hasVariant && <Badge tone="attention" size="small">{p.variantTitle}</Badge>}
                                        </InlineStack>
                                        <Text as="span" variant="bodySm" tone="subdued">
                                          {p.sku} · {p.vendor}
                                        </Text>
                                      </BlockStack>
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd">{p.unitsSold.toLocaleString("en-US")}</Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd">{fmtMoney(p.netSales)}</Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd" tone="subdued">
                                      {fmtMoney(p.totalLoadedCost)}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text
                                      as="span"
                                      variant="bodyMd"
                                      fontWeight="semibold"
                                      tone={p.netProfit >= 0 ? "success" : "critical"}
                                    >
                                      {fmtMoney(p.netProfit)}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150" blockAlign="center" wrap={false}>
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {p.netMarginPercent}%
                                      </Text>
                                      {tierBadge(p.marginTier)}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd">{p.inventoryQuantity}</Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Button
                                      size="slim"
                                      onClick={() =>
                                        navigate(
                                          p.marginTier === "loss" || p.marginTier === "at_risk"
                                            ? "/app/smart-pricing-advisor"
                                            : "/app/profit-calculator"
                                        )
                                      }
                                    >
                                      {p.marginTier === "loss" || p.marginTier === "at_risk"
                                        ? "Optimize Price"
                                        : "Inspect"}
                                    </Button>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              );
                            })}
                          </IndexTable>
                        ) : (
                          <BlockStack gap="300">
                            {ownProductsPagination.paginatedItems.map((p, index) => {
                              const hasVariant = Boolean(p.variantTitle && p.variantTitle !== "Default Title");
                              return (
                                <Box
                                  key={`own-mobile-${p.productId}-${p.variantId || index}`}
                                  padding="300"
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="200"
                                  background="bg-surface"
                                >
                                  <BlockStack gap="300">
                                    <InlineStack align="space-between" blockAlign="center" gap="200" wrap={false}>
                                      <InlineStack gap="200" blockAlign="center" wrap={false}>
                                        <Thumbnail source={p.imageUrl || ImageIcon} alt={p.title} size="small" />
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">{p.title}</Text>
                                          <Text as="span" variant="bodySm" tone="subdued">{p.sku} · {p.vendor}</Text>
                                        </BlockStack>
                                      </InlineStack>
                                      {tierBadge(p.marginTier)}
                                    </InlineStack>
                                    {hasVariant && <Badge tone="attention" size="small">{p.variantTitle}</Badge>}
                                    <Divider />
                                    <InlineGrid columns={2} gap="300">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Units</Text>
                                        <Text as="span" variant="bodyMd">{p.unitsSold.toLocaleString("en-US")}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Net Sales</Text>
                                        <Text as="span" variant="bodyMd">{fmtMoney(p.netSales)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Loaded Cost</Text>
                                        <Text as="span" variant="bodyMd" tone="subdued">{fmtMoney(p.totalLoadedCost)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Net Profit</Text>
                                        <Text
                                          as="span"
                                          variant="bodyMd"
                                          fontWeight="semibold"
                                          tone={p.netProfit >= 0 ? "success" : "critical"}
                                        >
                                          {fmtMoney(p.netProfit)}
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Margin</Text>
                                        <Text as="span" variant="bodyMd" fontWeight="semibold">
                                          {p.netMarginPercent}%
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Stock</Text>
                                        <Text as="span" variant="bodyMd">{p.inventoryQuantity}</Text>
                                      </BlockStack>
                                    </InlineGrid>
                                    <Button
                                      size="slim"
                                      onClick={() =>
                                        navigate(
                                          p.marginTier === "loss" || p.marginTier === "at_risk"
                                            ? "/app/smart-pricing-advisor"
                                            : "/app/profit-calculator"
                                        )
                                      }
                                    >
                                      {p.marginTier === "loss" || p.marginTier === "at_risk"
                                        ? "Optimize Price"
                                        : "Inspect"}
                                    </Button>
                                  </BlockStack>
                                </Box>
                              );
                            })}
                          </BlockStack>
                        )}
                      </>
                    )}
                    <ListPagination
                      page={ownProductsPagination.page}
                      totalPages={ownProductsPagination.totalPages}
                      totalItems={ownProductsPagination.totalItems}
                      onPageChange={ownProductsPagination.setPage}
                    />
                  </>
                )}

                {/* Section 2: Competitor Store Products */}
                {(matrixSection === "both" || matrixSection === "competitor") && (
                  <>
                    <Divider />
                    <Box padding="400" background="bg-surface-secondary">
                      <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                        <InlineStack gap="200" blockAlign="center" wrap>
                          <Text as="h3" variant="headingSm">
                            Competitor Store Product Analytics
                          </Text>
                          <Badge tone="info">{visibleCompetitors.length} Tracked Listings</Badge>
                          <Badge tone="new">
                            {competitorAnalytics?.summary?.uniqueCompetitorStores || 0} Competitor Stores
                          </Badge>
                          {(competitorAnalytics?.summary?.cheaperThanUsCount || 0) > 0 && (
                            <Badge tone="warning">
                              {competitorAnalytics.summary.cheaperThanUsCount} Undercutting Us
                            </Badge>
                          )}
                        </InlineStack>
                        <Button
                          size="slim"
                          variant="plain"
                          onClick={() => navigate("/app/competitor-price-intelligence")}
                        >
                          Manage in Competitor Price Intelligence
                        </Button>
                      </InlineStack>
                    </Box>

                    {visibleCompetitors.length === 0 ? (
                      <Box padding="500">
                        <EmptyState
                          heading="No Competitor Store products tracked yet"
                          action={{
                            content: "Track Competitors",
                            onAction: () => navigate("/app/competitor-price-intelligence"),
                          }}
                          image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                        >
                          <p>
                            Add competitor store URLs and prices in Competitor Price Intelligence to compare market positioning and match-price margins here.
                          </p>
                        </EmptyState>
                      </Box>
                    ) : (
                      <>
                        {!mdDown ? (
                          <IndexTable
                            resourceName={{ singular: "competitor listing", plural: "competitor listings" }}
                            itemCount={competitorProductsPagination.totalItems}
                            selectable={false}
                            headings={[
                              { title: "Product" },
                              { title: "Competitor Store" },
                              { title: "Competitor Price" },
                              { title: "Your Price" },
                              { title: "Price Gap" },
                              { title: "Match Margin" },
                              { title: "Stock" },
                              { title: "Action" },
                            ]}
                          >
                            {competitorProductsPagination.paginatedItems.map((c, index) => {
                              const safetyBadge =
                                c.safetyStatus === "safe_to_match" ? (
                                  <Badge tone="success">Safe to Match</Badge>
                                ) : c.safetyStatus === "risk_low_margin" ? (
                                  <Badge tone="warning">Low Margin</Badge>
                                ) : (
                                  <Badge tone="critical">Loss Risk</Badge>
                                );

                              return (
                                <IndexTable.Row id={`comp-${c.id}`} key={`comp-${c.id}`} position={index}>
                                  <IndexTable.Cell>
                                    <InlineStack gap="300" blockAlign="center" wrap={false}>
                                      <Thumbnail
                                        source={c.imageUrl || ImageIcon}
                                        alt={c.productTitle}
                                        size="small"
                                      />
                                      <BlockStack gap="050">
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {c.productTitle}
                                          </Text>
                                          {c.variantTitle && c.variantTitle !== "Default Title" && (
                                            <Badge tone="attention" size="small">{c.variantTitle}</Badge>
                                          )}
                                        </InlineStack>
                                        <Text as="span" variant="bodySm" tone="subdued">
                                          {c.sku || "Tracked SKU"}
                                        </Text>
                                      </BlockStack>
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {c.competitorStore}
                                      </Text>
                                      <Badge
                                        tone={
                                          c.position === "cheaper_than_us"
                                            ? "critical"
                                            : c.position === "pricier_than_us"
                                              ? "success"
                                              : "info"
                                        }
                                      >
                                        {c.position === "cheaper_than_us"
                                          ? "Cheaper than us"
                                          : c.position === "pricier_than_us"
                                            ? "Pricier than us"
                                            : "At market"}
                                      </Badge>
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {fmtMoney(c.competitorLandedPrice)}
                                      </Text>
                                      {c.competitorShipping > 0 && (
                                        <Text as="span" variant="bodySm" tone="subdued">
                                          ({fmtMoney(c.competitorPrice)} + {fmtMoney(c.competitorShipping)} ship)
                                        </Text>
                                      )}
                                    </BlockStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text as="span" variant="bodyMd">
                                      {fmtMoney(c.myPrice)}
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Text
                                      as="span"
                                      variant="bodyMd"
                                      fontWeight="semibold"
                                      tone={c.priceDiffDollar > 0 ? "critical" : "success"}
                                    >
                                      {c.priceDiffDollar > 0 ? "+" : ""}
                                      {fmtMoney(c.priceDiffDollar)} ({c.priceDiffPercent > 0 ? "+" : ""}
                                      {c.priceDiffPercent}%)
                                    </Text>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <InlineStack gap="150" blockAlign="center" wrap={false}>
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">
                                        {c.matchMarginPercent}%
                                      </Text>
                                      {safetyBadge}
                                    </InlineStack>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Badge tone={c.inStock ? "success" : "critical"}>
                                      {c.inStock ? "In Stock" : "Out of Stock"}
                                    </Badge>
                                  </IndexTable.Cell>
                                  <IndexTable.Cell>
                                    <Button
                                      size="slim"
                                      onClick={() => navigate("/app/competitor-price-intelligence")}
                                    >
                                      Compare
                                    </Button>
                                  </IndexTable.Cell>
                                </IndexTable.Row>
                              );
                            })}
                          </IndexTable>
                        ) : (
                          <BlockStack gap="300">
                            {competitorProductsPagination.paginatedItems.map((c) => {
                              const safetyBadge =
                                c.safetyStatus === "safe_to_match" ? (
                                  <Badge tone="success">Safe to Match</Badge>
                                ) : c.safetyStatus === "risk_low_margin" ? (
                                  <Badge tone="warning">Low Margin</Badge>
                                ) : (
                                  <Badge tone="critical">Loss Risk</Badge>
                                );
                              const positionTone =
                                c.position === "cheaper_than_us"
                                  ? "critical"
                                  : c.position === "pricier_than_us"
                                    ? "success"
                                    : "info";
                              const positionLabel =
                                c.position === "cheaper_than_us"
                                  ? "Cheaper than us"
                                  : c.position === "pricier_than_us"
                                    ? "Pricier than us"
                                    : "At market";

                              return (
                                <Box
                                  key={`comp-mobile-${c.id}`}
                                  padding="300"
                                  borderWidth="025"
                                  borderColor="border"
                                  borderRadius="200"
                                  background="bg-surface"
                                >
                                  <BlockStack gap="300">
                                    <InlineStack align="space-between" blockAlign="center" gap="200" wrap={false}>
                                      <InlineStack gap="200" blockAlign="center" wrap={false}>
                                        <Thumbnail source={c.imageUrl || ImageIcon} alt={c.productTitle} size="small" />
                                        <BlockStack gap="050">
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">{c.productTitle}</Text>
                                          <Text as="span" variant="bodySm" tone="subdued">{c.sku || "Tracked SKU"}</Text>
                                        </BlockStack>
                                      </InlineStack>
                                      <Badge tone={positionTone}>{positionLabel}</Badge>
                                    </InlineStack>
                                    {c.variantTitle && c.variantTitle !== "Default Title" && (
                                      <Badge tone="attention" size="small">{c.variantTitle}</Badge>
                                    )}
                                    <BlockStack gap="050">
                                      <Text as="span" variant="bodySm" tone="subdued">Competitor Store</Text>
                                      <Text as="span" variant="bodyMd" fontWeight="semibold">{c.competitorStore}</Text>
                                    </BlockStack>
                                    <Divider />
                                    <InlineGrid columns={2} gap="300">
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Competitor Price</Text>
                                        <Text as="span" variant="bodyMd" fontWeight="semibold">{fmtMoney(c.competitorLandedPrice)}</Text>
                                        {c.competitorShipping > 0 && (
                                          <Text as="span" variant="bodySm" tone="subdued">
                                            {fmtMoney(c.competitorPrice)} + {fmtMoney(c.competitorShipping)} ship
                                          </Text>
                                        )}
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Your Price</Text>
                                        <Text as="span" variant="bodyMd">{fmtMoney(c.myPrice)}</Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Price Gap</Text>
                                        <Text
                                          as="span"
                                          variant="bodyMd"
                                          fontWeight="semibold"
                                          tone={c.priceDiffDollar > 0 ? "critical" : "success"}
                                        >
                                          {c.priceDiffDollar > 0 ? "+" : ""}
                                          {fmtMoney(c.priceDiffDollar)} ({c.priceDiffPercent > 0 ? "+" : ""}
                                          {c.priceDiffPercent}%)
                                        </Text>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Match Margin</Text>
                                        <InlineStack gap="150" blockAlign="center" wrap>
                                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                                            {c.matchMarginPercent}%
                                          </Text>
                                          {safetyBadge}
                                        </InlineStack>
                                      </BlockStack>
                                      <BlockStack gap="050">
                                        <Text as="span" variant="bodySm" tone="subdued">Stock</Text>
                                        <Badge tone={c.inStock ? "success" : "critical"}>
                                          {c.inStock ? "In Stock" : "Out of Stock"}
                                        </Badge>
                                      </BlockStack>
                                    </InlineGrid>
                                    <Button size="slim" onClick={() => navigate("/app/competitor-price-intelligence")}>
                                      Compare
                                    </Button>
                                  </BlockStack>
                                </Box>
                              );
                            })}
                          </BlockStack>
                        )}
                      </>
                    )}
                    <ListPagination
                      page={competitorProductsPagination.page}
                      totalPages={competitorProductsPagination.totalPages}
                      totalItems={competitorProductsPagination.totalItems}
                      onPageChange={competitorProductsPagination.setPage}
                    />
                  </>
                )}
              </Card>
            </BlockStack>
          )}
        </Box>
      </Page>
    </>
  );
}
