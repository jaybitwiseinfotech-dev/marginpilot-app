import { useState, useMemo, useEffect, useCallback } from "react";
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
  Tabs,
  Modal,
  EmptyState,
  Pagination,
  Icon,
} from "@shopify/polaris";
import {
  ProductIcon,
  SearchIcon,
  CheckIcon,
  ArrowRightIcon,
  LightbulbIcon,
  AlertTriangleIcon,
  ShieldCheckMarkIcon,
  ExportIcon,
  InfoIcon,
} from "@shopify/polaris-icons";
import PageLoadingState from "../components/PageLoadingState";

const PAGE_SIZE = 8;

const PILLAR_COLORS = {
  Profit: "success",
  Cost: "warning",
  Pricing: "info",
  Competitor: "attention",
  Forecasting: "magic",
};

const ROUTE_TO_TAB_ID = {
  "/app/smart-pricing-advisor": "smart-pricing-advisor",
  "/app/pricing-advisor": "smart-pricing-advisor",
  "/app/supplier-cost-tracker": "supplier-cost-tracker",
  "/app/supplier-tracker": "supplier-cost-tracker",
  "/app/inventory-profit-intelligence": "inventory-profit",
  "/app/inventory-intelligence": "inventory-profit",
  "/app/product-profitability-ranking": "profitability-ranking",
  "/app/profitability-ranking": "profitability-ranking",
  "/app/discount-impact-analyzer": "discount-impact-analyzer",
  "/app/discount-analyzer": "discount-impact-analyzer",
  "/app/sales-forecasting": "sales-forecasting",
  "/app/ai-sales-forecasting": "sales-forecasting",
  "/app/profit-leakage-detector": "profit-leakage-detector",
  "/app/profit-leakage": "profit-leakage-detector",
  "/app/competitor-price-intelligence": "competitor-pricing",
  "/app/competitor-pricing": "competitor-pricing",
  "/app/hidden-cost-detector": "hidden-cost-detector",
  "/app/automated-profit-reports": "profit-reports",
  "/app/profit-reports": "profit-reports",
};

const ACTION_TYPE_OPTIONS = [
  { label: "All Action Types", value: "ALL" },
  { label: "Raise Price", value: "Raise Price" },
  { label: "Discontinue Product", value: "Discontinue Product" },
  { label: "Renegotiate Supplier", value: "Renegotiate Supplier" },
  { label: "Exclude from Discounts", value: "Exclude from Discounts" },
  { label: "Liquidate Dead Stock", value: "Liquidate Dead Stock" },
  { label: "Scale & Reorder", value: "Scale & Reorder" },
  { label: "Cut Ad CAC", value: "Cut Ad CAC" },
  { label: "Beat Competitor Value", value: "Beat Competitor Value" },
  { label: "Capture Rival Stockout", value: "Capture Rival Stockout" },
  { label: "Audit Hidden Costs", value: "Audit Hidden Costs" },
];

const URGENCY_OPTIONS = [
  { label: "All Urgency Levels", value: "ALL" },
  { label: "Critical Action", value: "CRITICAL_ACTION" },
  { label: "High Leverage", value: "HIGH_LEVERAGE" },
  { label: "Growth Opportunity", value: "GROWTH_OPPORTUNITY" },
];

const SORT_OPTIONS = [
  { label: "Urgency + Monthly Profit Lift", value: "priority" },
  { label: "Highest Monthly Profit Lift", value: "profit_desc" },
  { label: "Highest Margin Lift (pts)", value: "margin_desc" },
  { label: "Trapped Capital Liberated", value: "capital_desc" },
];

const FALLBACK_DEMO_ITEMS = [
  {
    id: "rec-discontinue-demo-2",
    productId: "demo-2",
    sku: "LAMP-RGB",
    productTitle: "RGB Lightbar Screen Monitor Lamp",
    imageUrl:
      "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    actionType: "Discontinue Product",
    pillar: "DISCONTINUE_PRODUCT",
    pillarLabel: "Catalog Rationalization",
    urgency: "CRITICAL_ACTION",
    urgencyLabel: "Critical Action",
    urgencyTone: "critical",
    title: "Discontinue RGB Lightbar Screen Monitor Lamp & liquidate 410 remaining units",
    summary:
      "This SKU loses money (-$1.50/unit, -2.7% net margin) while supplier COGS rose to $28.00. Raising price to break-even ($58.18) would exceed competitor pricing ($54.99), and 30-day demand is declining -16%.",
    signals5Pillar: {
      profit: "-2.7% margin (-$120/mo on $4,399 rev)",
      cost: "COGS $28.00 (+$6.00 hike), loaded $56.49",
      pricing: "Retail $54.99 vs break-even $58.18",
      competitor: "Market Rival $54.99",
      forecasting: "-16% demand trend (67 units/30d, 154d stock)",
    },
    actionSteps: [
      "Pause all paid ad spend ($16.00/unit) on LAMP-RGB immediately to stop negative-ROAS cash burn.",
      "Run a final 20% clearance markdown ($43.99) to convert 410 units into ~$18,036 cash.",
      "Archive SKU in Shopify once stock hits zero and reallocate budget to top-tier profit winners.",
    ],
    projectedMonthlyProfitLift: 1442.88,
    projectedMarginLiftPoints: 7.2,
    trappedCapitalLiberated: 11480,
    targetModule: "/app/product-profitability-ranking",
    targetModuleLabel: "Product Profitability Ranking",
    ctaText: "Review in Profitability Ranking",
    crossSignals: [
      { module: "Profit", signal: "-2.7% margin (-$1.50/u)" },
      { module: "Cost", signal: "COGS $28.00 (+$6.00)" },
      { module: "Pricing", signal: "Break-even $58.18" },
      { module: "Competitor", signal: "Rival $54.99" },
      { module: "Forecasting", signal: "-16% trend, 154d stock" },
    ],
    waterfallBefore: {
      price: 54.99,
      cogs: 28.0,
      shipping: 8.5,
      gateway: 1.89,
      adSpend: 16.0,
      returnLoss: 2.1,
      profit: -1.5,
      margin: -2.7,
    },
    waterfallAfter: {
      price: 54.99,
      cogs: 28.0,
      shipping: 8.5,
      gateway: 1.89,
      adSpend: 0,
      returnLoss: 2.1,
      profit: 14.5,
      margin: 26.4,
    },
  },
  {
    id: "rec-price-demo-1",
    productId: "demo-1",
    sku: "CHG-100W",
    productTitle: "Ultra-Fast USB-C GaN Charger 100W",
    imageUrl:
      "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    actionType: "Raise Price",
    pillar: "PRICE_OPTIMIZATION",
    pillarLabel: "Pricing Optimization",
    urgency: "HIGH_LEVERAGE",
    urgencyLabel: "High Leverage",
    urgencyTone: "warning",
    title: "Raise price from $69.99 to $73.89 (+$3.90/unit)",
    summary:
      "You are underpriced by $5.00 vs. competitors ($74.99) while carrying a 29.2% net margin. With +12% rising demand (291 units/mo), raising price to $73.89 still undercuts rivals and adds +$1,089/mo.",
    signals5Pillar: {
      profit: "29.2% margin ($5,307/mo on $18,197 rev)",
      cost: "COGS $22.00 (+$3.50 hike), loaded $49.58",
      pricing: "Retail $69.99 vs break-even $51.06",
      competitor: "Market Rival $74.99",
      forecasting: "+12% demand trend (291 units/30d, 39d stock)",
    },
    actionSteps: [
      "Update retail price for CHG-100W from $69.99 to $73.89.",
      "Monitor conversion rate for 7 days; you remain $1.10 below the competitor ceiling ($74.99).",
      "Expands net margin from 29.2% to 32.7% (+3.5 pts).",
    ],
    projectedMonthlyProfitLift: 1089.5,
    projectedMarginLiftPoints: 3.5,
    targetModule: "/app/smart-pricing-advisor",
    targetModuleLabel: "Smart Pricing Advisor",
    ctaText: "Apply in Smart Pricing Advisor",
    crossSignals: [
      { module: "Profit", signal: "29.2% → 32.7% margin" },
      { module: "Cost", signal: "Loaded cost $49.58" },
      { module: "Pricing", signal: "Target $73.89" },
      { module: "Competitor", signal: "Rival at $74.99" },
      { module: "Forecasting", signal: "291 units/30d (+12%)" },
    ],
    waterfallBefore: {
      price: 69.99,
      cogs: 22.0,
      shipping: 6.5,
      gateway: 2.33,
      adSpend: 18.0,
      returnLoss: 0.75,
      profit: 20.41,
      margin: 29.2,
    },
    waterfallAfter: {
      price: 73.89,
      cogs: 22.0,
      shipping: 6.5,
      gateway: 2.44,
      adSpend: 18.0,
      returnLoss: 0.75,
      profit: 24.2,
      margin: 32.7,
    },
  },
  {
    id: "rec-supplier-demo-1",
    productId: "demo-1",
    sku: "CHG-100W",
    productTitle: "Ultra-Fast USB-C GaN Charger 100W",
    imageUrl:
      "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    actionType: "Renegotiate Supplier",
    pillar: "SUPPLIER_RENEGOTIATION",
    pillarLabel: "Supplier Cost Defense",
    urgency: "CRITICAL_ACTION",
    urgencyLabel: "Critical Action",
    urgencyTone: "critical",
    title: "Renegotiate +$3.50/unit wholesale hike with Shenzhen PowerTech Co.",
    summary:
      "Supplier raised COGS from $18.50 to $22.00 (+18.9%), draining $910/mo. Forecast projects 873 units over 90 days—use that PO volume to lock a lower tier rate instead of absorbing the hike.",
    signals5Pillar: {
      profit: "29.2% margin ($5,307/mo on $18,197 rev)",
      cost: "COGS $22.00 (+$3.50 hike), loaded $49.58",
      pricing: "Retail $69.99 vs break-even $51.06",
      competitor: "Market Rival $74.99",
      forecasting: "+12% demand trend (291 units/30d, 39d stock)",
    },
    actionSteps: [
      "Commit to a 90-day Purchase Order of 873 units (based on AI Sales Forecast) to negotiate COGS back toward $18.50.",
      "Request dual-source quotes if Shenzhen PowerTech Co. refuses to roll back at least 50% of the +$3.50 increase.",
      "If wholesale stays at $22.00, pair with a $73.49 retail adjustment.",
    ],
    negotiationScript:
      "Hi Shenzhen PowerTech Co., our 90-day demand forecast for Ultra-Fast USB-C GaN Charger 100W (CHG-100W) is 873 units. At the new $22.00 unit cost, our retail margin compresses against the $74.99 market ceiling. If we lock a 873-unit PO commitment today, can you revert our tier price to $18.50?",
    projectedMonthlyProfitLift: 910,
    projectedMarginLiftPoints: 5.0,
    targetModule: "/app/supplier-cost-tracker",
    targetModuleLabel: "Supplier Cost Tracker",
    ctaText: "Audit in Supplier Cost Tracker",
    crossSignals: [
      { module: "Profit", signal: "29.2% net margin" },
      { module: "Cost", signal: "+$3.50 COGS creep" },
      { module: "Pricing", signal: "Retail $69.99" },
      { module: "Competitor", signal: "Rival $74.99" },
      { module: "Forecasting", signal: "873 units / 90d PO leverage" },
    ],
    waterfallBefore: {
      price: 69.99,
      cogs: 22.0,
      shipping: 6.5,
      gateway: 2.33,
      adSpend: 18.0,
      returnLoss: 0.75,
      profit: 20.41,
      margin: 29.2,
    },
    waterfallAfter: {
      price: 69.99,
      cogs: 18.5,
      shipping: 6.5,
      gateway: 2.33,
      adSpend: 18.0,
      returnLoss: 0.75,
      profit: 23.91,
      margin: 34.2,
    },
  },
];

function formatCurrency(value, decimals = 2) {
  const num = Number(value || 0);
  const abs = Math.abs(num).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return num < 0 ? `-$${abs}` : `$${abs}`;
}

function buildCsvContent(items = [], stateMap = {}) {
  const headers = [
    "Status",
    "Urgency",
    "Action Type",
    "Pillar",
    "SKU",
    "Product Title",
    "Recommendation Title",
    "Monthly Profit Lift ($)",
    "Margin Lift (pts)",
    "Trapped Capital Liberated ($)",
    "Profit Signal",
    "Cost Signal",
    "Pricing Signal",
    "Competitor Signal",
    "Forecasting Signal",
    "Action Steps",
    "Target Module",
  ];

  const escapeCell = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

  const rows = items.map((rec) => {
    const status = stateMap[rec.id] || "active";
    const s = rec.signals5Pillar || {};
    return [
      status,
      rec.urgencyLabel || rec.urgency,
      rec.actionType,
      rec.pillarLabel,
      rec.sku,
      rec.productTitle,
      rec.title,
      Number(rec.projectedMonthlyProfitLift || 0).toFixed(2),
      Number(rec.projectedMarginLiftPoints || 0).toFixed(1),
      Number(rec.trappedCapitalLiberated || 0).toFixed(2),
      s.profit || "",
      s.cost || "",
      s.pricing || "",
      s.competitor || "",
      s.forecasting || "",
      (rec.actionSteps || []).join(" | "),
      rec.targetModuleLabel || rec.targetModule || "",
    ]
      .map(escapeCell)
      .join(",");
  });

  return [headers.map(escapeCell).join(","), ...rows].join("\n");
}

function PillarSignalsRow({ signals5Pillar, crossSignals }) {
  const pillars = useMemo(() => {
    if (Array.isArray(crossSignals) && crossSignals.length > 0) {
      return crossSignals;
    }
    if (!signals5Pillar) return [];
    return [
      { module: "Profit", signal: signals5Pillar.profit },
      { module: "Cost", signal: signals5Pillar.cost },
      { module: "Pricing", signal: signals5Pillar.pricing },
      { module: "Competitor", signal: signals5Pillar.competitor },
      { module: "Forecasting", signal: signals5Pillar.forecasting },
    ].filter((p) => Boolean(p.signal));
  }, [signals5Pillar, crossSignals]);

  if (!pillars.length) return null;

  return (
    <Box
      background="bg-surface-secondary"
      padding="300"
      borderRadius="200"
      borderWidth="025"
      borderColor="border"
    >
      <BlockStack gap="200">
        <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
          5-PILLAR INTELLIGENCE GROUNDING
        </Text>
        <InlineGrid columns={{ xs: 1, sm: 2, md: 5 }} gap="200">
          {pillars.map((p) => (
            <Box
              key={p.module}
              background="bg-surface"
              padding="200"
              borderRadius="150"
              borderWidth="025"
              borderColor="border"
            >
              <BlockStack gap="100">
                <Badge tone={PILLAR_COLORS[p.module] || "info"} size="small">
                  {p.module}
                </Badge>
                <Text as="p" variant="bodyXs" fontWeight="medium">
                  {p.signal}
                </Text>
              </BlockStack>
            </Box>
          ))}
        </InlineGrid>
      </BlockStack>
    </Box>
  );
}

function WaterfallComparison({ before, after }) {
  if (!before || !after) return null;
  const profitDelta = Number(((after.profit || 0) - (before.profit || 0)).toFixed(2));
  const marginDelta = Number(((after.margin || 0) - (before.margin || 0)).toFixed(1));

  return (
    <Box
      background="bg-surface-secondary"
      padding="300"
      borderRadius="200"
      borderWidth="025"
      borderColor="border"
    >
      <BlockStack gap="200">
        <InlineStack align="space-between" blockAlign="center" wrap>
          <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
            UNIT ECONOMICS: BEFORE VS. AFTER ACTION
          </Text>
          <InlineStack gap="200">
            <Badge tone={profitDelta >= 0 ? "success" : "info"}>
              {`${profitDelta >= 0 ? "+" : ""}${formatCurrency(profitDelta)}/unit profit`}
            </Badge>
            <Badge tone={marginDelta >= 0 ? "success" : "info"}>
              {`${marginDelta >= 0 ? "+" : ""}${marginDelta} pts margin`}
            </Badge>
          </InlineStack>
        </InlineStack>
        <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
          <Box
            background="bg-surface"
            padding="250"
            borderRadius="150"
            borderWidth="025"
            borderColor="border"
          >
            <BlockStack gap="100">
              <InlineStack align="space-between">
                <Text as="span" variant="bodyXs" tone="subdued" fontWeight="semibold">
                  CURRENT STATE
                </Text>
                <Badge tone={before.margin < 5 ? "critical" : "attention"}>
                  {`${before.margin}% margin`}
                </Badge>
              </InlineStack>
              <Text as="p" variant="bodySm" fontWeight="semibold">
                Price {formatCurrency(before.price)} → Net {formatCurrency(before.profit)}/unit
              </Text>
              <Text as="p" variant="bodyXs" tone="subdued">
                COGS {formatCurrency(before.cogs)} · Ship {formatCurrency(before.shipping)} · Fee{" "}
                {formatCurrency(before.gateway)} · Ad {formatCurrency(before.adSpend)} · Ret{" "}
                {formatCurrency(before.returnLoss)}
              </Text>
            </BlockStack>
          </Box>
          <Box
            background="bg-surface"
            padding="250"
            borderRadius="150"
            borderWidth="025"
            borderColor="border-success"
          >
            <BlockStack gap="100">
              <InlineStack align="space-between">
                <Text as="span" variant="bodyXs" tone="success" fontWeight="semibold">
                  PROJECTED AFTER ACTION
                </Text>
                <Badge tone="success">{`${after.margin}% margin`}</Badge>
              </InlineStack>
              <Text as="p" variant="bodySm" fontWeight="semibold">
                Price {formatCurrency(after.price)} → Net {formatCurrency(after.profit)}/unit
              </Text>
              <Text as="p" variant="bodyXs" tone="subdued">
                COGS {formatCurrency(after.cogs)} · Ship {formatCurrency(after.shipping)} · Fee{" "}
                {formatCurrency(after.gateway)} · Ad {formatCurrency(after.adSpend)} · Ret{" "}
                {formatCurrency(after.returnLoss)}
              </Text>
            </BlockStack>
          </Box>
        </InlineGrid>
      </BlockStack>
    </Box>
  );
}

export default function AIBusinessRecommendations({ onNavigate }) {
  const backendUrl = import.meta.env.VITE_BACKEND_URL || "http://localhost:5000";
  const defaultShop = import.meta.env.VITE_DEFAULT_SHOP || "demo.myshopify.com";

  const [pageReady, setPageReady] = useState(false);
  const [items, setItems] = useState([]);
  const [stateMap, setStateMap] = useState({});
  const [backendNotice, setBackendNotice] = useState(null);
  const [actionBanner, setActionBanner] = useState(null);

  const [selectedTab, setSelectedTab] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [urgencyFilter, setUrgencyFilter] = useState("ALL");
  const [actionTypeFilter, setActionTypeFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("priority");
  const [page, setPage] = useState(1);
  const [inspectRec, setInspectRec] = useState(null);

  useEffect(() => {
    let active = true;
    async function loadRecommendations() {
      try {
        const [recRes, stateRes] = await Promise.all([
          fetch(`${backendUrl}/api/business-recommendations?shop=${encodeURIComponent(defaultShop)}`),
          fetch(
            `${backendUrl}/api/business-recommendations/states?shop=${encodeURIComponent(defaultShop)}`
          ),
        ]);

        if (recRes.ok) {
          const recJson = await recRes.json();
          if (active && recJson?.success && Array.isArray(recJson?.data?.items)) {
            setItems(recJson.data.items);
          } else if (active) {
            setItems(FALLBACK_DEMO_ITEMS);
          }
        } else if (active) {
          setItems(FALLBACK_DEMO_ITEMS);
          setBackendNotice(`Backend returned status ${recRes.status}; showing demo recommendations.`);
        }

        if (stateRes.ok) {
          const stateJson = await stateRes.json();
          if (active && stateJson?.success && stateJson?.data) {
            setStateMap(stateJson.data);
          }
        }
      } catch {
        if (active) {
          setItems(FALLBACK_DEMO_ITEMS);
          setBackendNotice("Backend offline; showing synthesized demo recommendations.");
        }
      } finally {
        if (active) setPageReady(true);
      }
    }
    loadRecommendations();
    return () => {
      active = false;
    };
  }, [backendUrl, defaultShop]);

  useEffect(() => {
    if (!actionBanner) return;
    const t = setTimeout(() => setActionBanner(null), 3500);
    return () => clearTimeout(t);
  }, [actionBanner]);

  const handleUpdateState = useCallback(
    async (recommendationId, nextStatus) => {
      setStateMap((prev) => {
        const copy = { ...prev };
        if (nextStatus === "done" || nextStatus === "dismissed") {
          copy[recommendationId] = nextStatus;
        } else {
          delete copy[recommendationId];
        }
        return copy;
      });

      setActionBanner({
        tone: "success",
        message:
          nextStatus === "done"
            ? "Recommendation marked as completed."
            : nextStatus === "dismissed"
              ? "Recommendation dismissed."
              : "Recommendation reopened.",
      });

      try {
        await fetch(`${backendUrl}/api/business-recommendations/states`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shop: defaultShop, recommendationId, status: nextStatus }),
        });
      } catch {
        // Local optimistic state already updated
      }
    },
    [backendUrl, defaultShop]
  );

  const handleCopyScript = useCallback(async (scriptText) => {
    try {
      await navigator.clipboard.writeText(scriptText);
      setActionBanner({
        tone: "success",
        message: "Supplier negotiation script copied to clipboard.",
      });
    } catch {
      setActionBanner({
        tone: "warning",
        message: "Copy failed — please select and copy the script manually.",
      });
    }
  }, []);

  const handleExportCsv = useCallback(() => {
    const csv = buildCsvContent(items, stateMap);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `marginpilot-ai-business-recommendations-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setActionBanner({ tone: "success", message: "Action plan exported as CSV." });
  }, [items, stateMap]);

  const handleNavigateModule = useCallback(
    (targetModule) => {
      if (!onNavigate || !targetModule) return;
      const tabId = ROUTE_TO_TAB_ID[targetModule];
      if (tabId) {
        onNavigate(tabId);
      }
    },
    [onNavigate]
  );

  const metrics = useMemo(() => {
    let activeCount = 0;
    let doneCount = 0;
    let dismissedCount = 0;
    let activeMonthlyProfit = 0;
    let capturedMonthlyProfit = 0;
    let activeCritical = 0;
    let activeHighLeverage = 0;
    let activeGrowth = 0;
    let activeTrappedCapital = 0;
    let activeMarginLiftSum = 0;

    items.forEach((rec) => {
      const st = stateMap[rec.id];
      const lift = Number(rec.projectedMonthlyProfitLift || 0);
      if (st === "done") {
        doneCount++;
        capturedMonthlyProfit += lift;
      } else if (st === "dismissed") {
        dismissedCount++;
      } else {
        activeCount++;
        activeMonthlyProfit += lift;
        activeTrappedCapital += Number(rec.trappedCapitalLiberated || 0);
        activeMarginLiftSum += Number(rec.projectedMarginLiftPoints || 0);
        if (rec.urgency === "CRITICAL_ACTION") activeCritical++;
        else if (rec.urgency === "HIGH_LEVERAGE") activeHighLeverage++;
        else activeGrowth++;
      }
    });

    const totalActionable = activeCount + doneCount;
    const completionPct = totalActionable > 0 ? Math.round((doneCount / totalActionable) * 100) : 0;

    return {
      total: items.length,
      activeCount,
      doneCount,
      dismissedCount,
      activeMonthlyProfit,
      activeAnnualProfit: activeMonthlyProfit * 12,
      capturedMonthlyProfit,
      activeCritical,
      activeHighLeverage,
      activeGrowth,
      activeTrappedCapital,
      avgMarginLift: activeCount > 0 ? (activeMarginLiftSum / activeCount).toFixed(1) : "0.0",
      completionPct,
    };
  }, [items, stateMap]);

  const tabs = useMemo(
    () => [
      { id: "active", content: `Active (${metrics.activeCount})` },
      { id: "done", content: `Completed (${metrics.doneCount})` },
      { id: "dismissed", content: `Dismissed (${metrics.dismissedCount})` },
      { id: "all", content: `All (${metrics.total})` },
    ],
    [metrics]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const urgencyRank = { CRITICAL_ACTION: 3, HIGH_LEVERAGE: 2, GROWTH_OPPORTUNITY: 1 };

    const list = items.filter((rec) => {
      const st = stateMap[rec.id];
      if (selectedTab === 0 && (st === "done" || st === "dismissed")) return false;
      if (selectedTab === 1 && st !== "done") return false;
      if (selectedTab === 2 && st !== "dismissed") return false;

      if (urgencyFilter !== "ALL" && rec.urgency !== urgencyFilter) return false;
      if (actionTypeFilter !== "ALL" && rec.actionType !== actionTypeFilter) return false;

      if (q) {
        const hay = `${rec.title} ${rec.productTitle} ${rec.sku} ${rec.actionType} ${rec.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return list.slice().sort((a, b) => {
      if (sortBy === "profit_desc") {
        return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
      }
      if (sortBy === "margin_desc") {
        return (b.projectedMarginLiftPoints || 0) - (a.projectedMarginLiftPoints || 0);
      }
      if (sortBy === "capital_desc") {
        return (b.trappedCapitalLiberated || 0) - (a.trappedCapitalLiberated || 0);
      }
      const rankDiff = (urgencyRank[b.urgency] || 0) - (urgencyRank[a.urgency] || 0);
      if (rankDiff !== 0) return rankDiff;
      return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
    });
  }, [items, stateMap, selectedTab, urgencyFilter, actionTypeFilter, searchQuery, sortBy]);

  const totalItems = filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * PAGE_SIZE;
  const paginatedItems = filteredItems.slice(startIndex, startIndex + PAGE_SIZE);

  if (!pageReady) {
    return (
      <Page
        title="AI Business Recommendations"
        subtitle="Turns everything MarginPilot has calculated — Profit, Cost, Pricing, Competitor, and Forecasting — into prioritized actions you can execute right now."
      >
        <PageLoadingState
          title="Synthesizing 5-Pillar Business Recommendations..."
          description="Combining profit margins, cost hikes, pricing floors, competitor benchmarks, and demand forecasts."
        />
      </Page>
    );
  }

  return (
    <Page
      title="AI Business Recommendations"
      subtitle="Turns everything MarginPilot has calculated — Profit, Cost, Pricing, Competitor, and Forecasting — into prioritized actions you can execute right now."
      secondaryActions={[
        {
          content: "Export Action Plan (CSV)",
          icon: ExportIcon,
          onAction: handleExportCsv,
          disabled: items.length === 0,
        },
      ]}
    >
      <BlockStack gap="500">
        {backendNotice && (
          <Banner tone="info" title="Standalone Demo Mode" onDismiss={() => setBackendNotice(null)}>
            <p>{backendNotice}</p>
          </Banner>
        )}

        {actionBanner && (
          <Banner
            tone={actionBanner.tone}
            title={actionBanner.message}
            onDismiss={() => setActionBanner(null)}
          />
        )}

        {/* 5-Pillar Synthesis Banner */}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center" wrap>
              <InlineStack gap="200" blockAlign="center">
                <Icon source={LightbulbIcon} tone="info" />
                <Text as="h2" variant="headingMd">
                  Full-Picture Decision Engine (No Single-Metric Guesswork)
                </Text>
              </InlineStack>
              <Badge tone="info">5 Pillars Connected</Badge>
            </InlineStack>
            <Text as="p" variant="bodySm" tone="subdued">
              Every recommendation cross-checks all five intelligence modules before suggesting a
              price hike, supplier renegotiation, discount block, stockout reorder, or SKU sunset.
            </Text>
            <InlineGrid columns={{ xs: 1, sm: 2, md: 5 }} gap="200">
              {[
                { name: "1. Profit", desc: "Net unit profit, margin %, ad CAC, return loss", tone: "success" },
                { name: "2. Cost", desc: "COGS, supplier hikes, shipping, gateway, trapped cash", tone: "warning" },
                { name: "3. Pricing", desc: "Retail vs. break-even floor & max safe discount", tone: "info" },
                { name: "4. Competitor", desc: "Rival price ceiling, margin gap & stockouts", tone: "attention" },
                { name: "5. Forecasting", desc: "30/90-day demand velocity & stockout runway", tone: "magic" },
              ].map((pillar) => (
                <Box
                  key={pillar.name}
                  background="bg-surface-secondary"
                  padding="250"
                  borderRadius="200"
                >
                  <BlockStack gap="100">
                    <Badge tone={pillar.tone}>{pillar.name}</Badge>
                    <Text as="p" variant="bodyXs" tone="subdued">
                      {pillar.desc}
                    </Text>
                  </BlockStack>
                </Box>
              ))}
            </InlineGrid>
          </BlockStack>
        </Card>

        {/* Executive KPI Grid */}
        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="400">
          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Recoverable Monthly Profit
              </Text>
              <Text as="p" variant="headingXl" tone="success">
                +{formatCurrency(metrics.activeMonthlyProfit, 0)}/mo
              </Text>
              <Text as="span" variant="bodyXs" tone="subdued">
                Annualized: +{formatCurrency(metrics.activeAnnualProfit, 0)}/yr
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Critical Actions Pending
              </Text>
              <InlineStack gap="200" blockAlign="center">
                <Text
                  as="p"
                  variant="headingXl"
                  tone={metrics.activeCritical > 0 ? "critical" : "success"}
                >
                  {metrics.activeCritical}
                </Text>
                {metrics.activeCritical > 0 && <Badge tone="critical">Immediate</Badge>}
              </InlineStack>
              <Text as="span" variant="bodyXs" tone="subdued">
                {metrics.activeHighLeverage} high-leverage · {metrics.activeGrowth} growth
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="span" variant="bodySm" tone="subdued">
                Trapped Capital & Margin Lift
              </Text>
              <Text as="p" variant="headingXl">
                {formatCurrency(metrics.activeTrappedCapital, 0)}
              </Text>
              <Text as="span" variant="bodyXs" tone="subdued">
                Avg. projected lift: +{metrics.avgMarginLift} margin pts
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="150">
              <InlineStack align="space-between">
                <Text as="span" variant="bodySm" tone="subdued">
                  Execution Progress
                </Text>
                <Text as="span" variant="bodySm" fontWeight="semibold">
                  {metrics.completionPct}%
                </Text>
              </InlineStack>
              <ProgressBar progress={metrics.completionPct} tone="success" size="small" />
              <Text as="span" variant="bodyXs" tone="subdued">
                {metrics.doneCount} completed (+{formatCurrency(metrics.capturedMonthlyProfit, 0)}
                /mo captured)
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        {/* Filter & Tab Controls */}
        <Card padding="0">
          <Tabs
            tabs={tabs}
            selected={selectedTab}
            onSelect={(idx) => {
              setSelectedTab(idx);
              setPage(1);
            }}
          />
          <Divider />
          <Box padding="400">
            <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
              <TextField
                label="Search recommendations"
                labelHidden
                placeholder="Search SKU, product, or action..."
                value={searchQuery}
                onChange={(val) => {
                  setSearchQuery(val);
                  setPage(1);
                }}
                prefix={<Icon source={SearchIcon} />}
                clearButton
                onClearButtonClick={() => {
                  setSearchQuery("");
                  setPage(1);
                }}
                autoComplete="off"
              />
              <Select
                label="Urgency"
                labelHidden
                options={URGENCY_OPTIONS}
                value={urgencyFilter}
                onChange={(val) => {
                  setUrgencyFilter(val);
                  setPage(1);
                }}
              />
              <Select
                label="Action Type"
                labelHidden
                options={ACTION_TYPE_OPTIONS}
                value={actionTypeFilter}
                onChange={(val) => {
                  setActionTypeFilter(val);
                  setPage(1);
                }}
              />
              <Select
                label="Sort by"
                labelHidden
                options={SORT_OPTIONS}
                value={sortBy}
                onChange={setSortBy}
              />
            </InlineGrid>
          </Box>
        </Card>

        {/* Recommendation Cards List */}
        {paginatedItems.length === 0 ? (
          <Card>
            <EmptyState
              heading="No recommendations match your current filters"
              image=""
              action={{
                content: "Reset Filters",
                onAction: () => {
                  setSearchQuery("");
                  setUrgencyFilter("ALL");
                  setActionTypeFilter("ALL");
                  setSelectedTab(3);
                  setPage(1);
                },
              }}
            >
              <p>
                Try switching tabs or clearing your search and urgency filters to view all
                synthesized profitability actions.
              </p>
            </EmptyState>
          </Card>
        ) : (
          <BlockStack gap="400">
            {paginatedItems.map((rec) => {
              const currentStatus = stateMap[rec.id];
              const isDone = currentStatus === "done";
              const isDismissed = currentStatus === "dismissed";

              return (
                <Card key={rec.id}>
                  <BlockStack gap="400">
                    <InlineStack align="space-between" blockAlign="start" gap="400" wrap>
                      <InlineStack gap="300" blockAlign="start" wrap={false}>
                        <Thumbnail
                          source={rec.imageUrl || ProductIcon}
                          alt={rec.productTitle || rec.title}
                          size="medium"
                        />
                        <BlockStack gap="150">
                          <InlineStack gap="150" wrap>
                            <Badge tone={rec.urgencyTone || "info"}>
                              {rec.urgencyLabel || rec.urgency}
                            </Badge>
                            <Badge tone="info">{rec.actionType}</Badge>
                            {rec.sku && <Badge>{`SKU: ${rec.sku}`}</Badge>}
                            {isDone && (
                              <Badge tone="success" icon={CheckIcon}>
                                Completed
                              </Badge>
                            )}
                            {isDismissed && <Badge tone="subdued">Dismissed</Badge>}
                          </InlineStack>
                          <Text as="h3" variant="headingMd">
                            {rec.title}
                          </Text>
                          <Text as="span" variant="bodySm" tone="subdued">
                            {rec.productTitle} · {rec.pillarLabel}
                          </Text>
                        </BlockStack>
                      </InlineStack>

                      <Box
                        background="bg-surface-secondary"
                        padding="250"
                        borderRadius="200"
                        minWidth="170px"
                      >
                        <BlockStack gap="050" inlineAlign="end">
                          <Text as="span" variant="bodyXs" tone="subdued">
                            Projected Profit Lift
                          </Text>
                          <Text as="p" variant="headingLg" tone="success">
                            +{formatCurrency(rec.projectedMonthlyProfitLift, 0)}/mo
                          </Text>
                          <Text as="span" variant="bodyXs" tone="subdued">
                            +{Number(rec.projectedMarginLiftPoints || 0).toFixed(1)} margin pts
                            {rec.trappedCapitalLiberated
                              ? ` · ${formatCurrency(rec.trappedCapitalLiberated, 0)} cash`
                              : ""}
                          </Text>
                        </BlockStack>
                      </Box>
                    </InlineStack>

                    <Text as="p" variant="bodyMd">
                      {rec.summary}
                    </Text>

                    <PillarSignalsRow
                      signals5Pillar={rec.signals5Pillar}
                      crossSignals={rec.crossSignals}
                    />

                    <WaterfallComparison
                      before={rec.waterfallBefore}
                      after={rec.waterfallAfter}
                    />

                    {Array.isArray(rec.actionSteps) && rec.actionSteps.length > 0 && (
                      <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                        <BlockStack gap="150">
                          <InlineStack gap="150" blockAlign="center">
                            <Icon source={ShieldCheckMarkIcon} tone="success" />
                            <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
                              RECOMMENDED EXECUTION STEPS
                            </Text>
                          </InlineStack>
                          <BlockStack gap="100">
                            {rec.actionSteps.map((step, idx) => (
                              <Text key={idx} as="p" variant="bodySm">
                                {`${idx + 1}. ${step}`}
                              </Text>
                            ))}
                          </BlockStack>
                        </BlockStack>
                      </Box>
                    )}

                    {rec.negotiationScript && (
                      <Banner
                        tone="info"
                        title="Ready-to-send Supplier Negotiation Script"
                        action={{
                          content: "Copy Script",
                          onAction: () => handleCopyScript(rec.negotiationScript),
                        }}
                      >
                        <p>{rec.negotiationScript}</p>
                      </Banner>
                    )}

                    <Divider />

                    <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                      <InlineStack gap="200" wrap>
                        {rec.targetModule && (
                          <Button
                            variant="primary"
                            icon={ArrowRightIcon}
                            onClick={() => handleNavigateModule(rec.targetModule)}
                          >
                            {rec.ctaText || `Open ${rec.targetModuleLabel}`}
                          </Button>
                        )}
                        <Button icon={InfoIcon} onClick={() => setInspectRec(rec)}>
                          Full Breakdown
                        </Button>
                      </InlineStack>

                      <InlineStack gap="200">
                        {isDone ? (
                          <Button onClick={() => handleUpdateState(rec.id, null)}>
                            Reopen Action
                          </Button>
                        ) : (
                          <Button
                            tone="success"
                            icon={CheckIcon}
                            onClick={() => handleUpdateState(rec.id, "done")}
                          >
                            Mark as Done
                          </Button>
                        )}

                        {isDismissed ? (
                          <Button onClick={() => handleUpdateState(rec.id, null)}>Restore</Button>
                        ) : (
                          <Button
                            tone="critical"
                            variant="tertiary"
                            onClick={() => handleUpdateState(rec.id, "dismissed")}
                          >
                            Dismiss
                          </Button>
                        )}
                      </InlineStack>
                    </InlineStack>
                  </BlockStack>
                </Card>
              );
            })}

            {totalPages > 1 && (
              <Card padding="300">
                <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
                  <Text as="span" variant="bodySm" tone="subdued">
                    Showing {startIndex + 1}-{Math.min(currentPage * PAGE_SIZE, totalItems)} of{" "}
                    {totalItems}
                  </Text>
                  <Pagination
                    hasPrevious={currentPage > 1}
                    onPrevious={() => setPage(currentPage - 1)}
                    hasNext={currentPage < totalPages}
                    onNext={() => setPage(currentPage + 1)}
                    accessibilityLabels={{ previous: "Previous page", next: "Next page" }}
                  />
                </InlineStack>
              </Card>
            )}
          </BlockStack>
        )}

        <Modal
          open={Boolean(inspectRec)}
          onClose={() => setInspectRec(null)}
          title={inspectRec ? `${inspectRec.actionType}: ${inspectRec.productTitle}` : ""}
          primaryAction={
            inspectRec?.targetModule
              ? {
                  content: inspectRec.ctaText || "Open Target Module",
                  onAction: () => {
                    const target = inspectRec.targetModule;
                    setInspectRec(null);
                    handleNavigateModule(target);
                  },
                }
              : undefined
          }
          secondaryActions={[{ content: "Close", onAction: () => setInspectRec(null) }]}
          size="large"
        >
          {inspectRec && (
            <Modal.Section>
              <BlockStack gap="400">
                <InlineStack gap="200" wrap>
                  <Badge tone={inspectRec.urgencyTone || "info"}>
                    {inspectRec.urgencyLabel}
                  </Badge>
                  <Badge>{`SKU: ${inspectRec.sku}`}</Badge>
                  <Badge tone="success">
                    {`+${formatCurrency(inspectRec.projectedMonthlyProfitLift, 0)}/mo`}
                  </Badge>
                </InlineStack>

                <Text as="p" variant="bodyMd">
                  {inspectRec.summary}
                </Text>

                <PillarSignalsRow
                  signals5Pillar={inspectRec.signals5Pillar}
                  crossSignals={inspectRec.crossSignals}
                />

                <WaterfallComparison
                  before={inspectRec.waterfallBefore}
                  after={inspectRec.waterfallAfter}
                />

                {inspectRec.salesComparison && (
                  <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                    <BlockStack gap="200">
                      <InlineStack gap="150" blockAlign="center">
                        <Icon source={AlertTriangleIcon} tone="warning" />
                        <Text as="span" variant="bodyXs" fontWeight="semibold" tone="subdued">
                          COMPETITOR REVENUE & PROFIT BENCHMARK
                        </Text>
                      </InlineStack>
                      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                        <Box background="bg-surface" padding="250" borderRadius="150">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodyXs" tone="subdued">
                              YOUR STORE
                            </Text>
                            <Text as="p" variant="bodySm" fontWeight="semibold">
                              {inspectRec.salesComparison.ourUnits} units/mo ·{" "}
                              {formatCurrency(inspectRec.salesComparison.ourRevenue, 0)} rev
                            </Text>
                            <Text as="p" variant="bodyXs">
                              Net Profit: {formatCurrency(inspectRec.salesComparison.ourProfit, 0)}
                              /mo ({inspectRec.salesComparison.ourMargin}%)
                            </Text>
                          </BlockStack>
                        </Box>
                        <Box background="bg-surface" padding="250" borderRadius="150">
                          <BlockStack gap="050">
                            <Text as="span" variant="bodyXs" tone="subdued">
                              {inspectRec.salesComparison.compName?.toUpperCase()} (EST.)
                            </Text>
                            <Text as="p" variant="bodySm" fontWeight="semibold">
                              {inspectRec.salesComparison.compUnits} units/mo @{" "}
                              {formatCurrency(inspectRec.salesComparison.compPrice)} ·{" "}
                              {formatCurrency(inspectRec.salesComparison.compRevenue, 0)} rev
                            </Text>
                            <Text as="p" variant="bodyXs">
                              Net Profit:{" "}
                              {formatCurrency(inspectRec.salesComparison.compProfit, 0)}/mo (
                              {inspectRec.salesComparison.compMargin}%)
                            </Text>
                          </BlockStack>
                        </Box>
                      </InlineGrid>
                    </BlockStack>
                  </Box>
                )}
              </BlockStack>
            </Modal.Section>
          )}
        </Modal>
      </BlockStack>
    </Page>
  );
}
