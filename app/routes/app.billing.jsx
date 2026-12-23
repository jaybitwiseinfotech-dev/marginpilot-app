import { useState, useEffect } from "react";
import {
  useLoaderData,
  useNavigation,
  useSubmit,
  useFetcher,
  redirect,
} from "react-router";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  Text,
  Badge,
  Button,
  Box,
  Divider,
  Banner,
  Modal,
  InlineGrid,
  Icon,
  DataTable,
} from "@shopify/polaris";
import { CheckCircleIcon, XSmallIcon } from "@shopify/polaris-icons";
import { authenticate } from "../shopify.server";
import { BACKEND_URL, backendFetch } from "../env.server";

const PLANS = [
  {
    key: "free",
    name: "Free",
    tierRank: 0,
    shopifyPlan: null,
    badgeLabel: "Free Tier",
    badgeTone: "info",
    subtitle: "Essential profit tracking for One Day across up to 2 products per module",
    price: "$0",
    period: "/ month",
    priceNote: "No credit card required • Forever free",
    limits: [
      { label: "Tracked Products", value: "Up to 2 / section" },
      { label: "Order Window", value: "One Day (max 5 units)" },
      { label: "Report Cadence", value: "Daily Flash only" },
      { label: "Catalog Sync", value: "Every 8 hrs" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard",
        desc: "Today's profit for 2 products, margin recovery & AI modules",
      },
      {
        included: true,
        title: "Analytics",
        desc: "Today's metrics & Margin Matrix for 2 own + 2 competitor products",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "Today's sales (2 products, up to 5 units) & store vs. rival profiles",
      },
      {
        included: true,
        title: "Hidden Cost Detector",
        desc: "Today's cost audit (2 products, up to 5 units) & fee breakdown",
      },
      {
        included: true,
        title: "Profit Leakage Detector",
        desc: "Today's leakage scan (2 products, up to 5 units) & store audit",
      },
      {
        included: true,
        title: "Smart Pricing Advisor",
        desc: "Today's storefront data (2 products, up to 5 units) & price matrix",
      },
      {
        included: true,
        title: "Product Profitability Ranking",
        desc: "Today's top & bottom rankings for 2 products (up to 5 units)",
      },
      {
        included: true,
        title: "Discount Impact Analyzer",
        desc: "Preset discount simulations for up to 2 products",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Preset cost-hike impact modeling for up to 2 products",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Daily Flash profit summary cadence",
      },
      {
        included: true,
        title: "Inventory Profit Intelligence",
        desc: "Working capital & GMROI cash-release intelligence",
      },
      {
        included: false,
        title: "Competitor Price Intelligence",
        desc: "Real-time rival pricing & deep-dive store economics",
      },
      {
        included: false,
        title: "AI Sales Forecasting",
        desc: "Campaign demand & net profit scenario simulator",
      },
      {
        included: false,
        title: "AI Business Recommendations",
        desc: "5-pillar AI margin & growth action plan",
      },
    ],
  },
  {
    key: "starter",
    name: "Starter",
    tierRank: 1,
    shopifyPlan: "Starter",
    badgeLabel: "Tier 2",
    badgeTone: "new",
    subtitle: "7-day profit tracking, summary KPIs & up to 5 products per section",
    price: "$9.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Up to 5 / section" },
      { label: "Order Window", value: "Up to 7 Days (10 units)" },
      { label: "Report Cadence", value: "Daily + Weekly Brief" },
      { label: "Catalog Sync", value: "Hourly (60m)" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard",
        desc: "7-day profit for 5 products, summary KPIs & margin distribution",
      },
      {
        included: true,
        title: "Analytics",
        desc: "7-day 6-Item Cost Waterfall & Margin Matrix (5 own + 5 rival)",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "7-day sales (5 products, up to 10 units) & store vs. rival profiles",
      },
      {
        included: true,
        title: "Hidden Cost Detector",
        desc: "7-day hidden cost audit (5 products, up to 10 units) & breakdown",
      },
      {
        included: true,
        title: "Profit Leakage Detector",
        desc: "7-day leakage scan (5 products, up to 10 units) & store audit",
      },
      {
        included: true,
        title: "Smart Pricing Advisor",
        desc: "7-day storefront data (5 products, up to 10 units) & price matrix",
      },
      {
        included: true,
        title: "Product Profitability Ranking",
        desc: "7-day rankings & bottom performers for 5 products (up to 10 units)",
      },
      {
        included: true,
        title: "Discount Impact Analyzer",
        desc: "Summary KPIs & preset discount simulations for up to 5 products",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Preset cost-hike impact modeling for up to 5 products",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Daily Flash + Weekly Brief & executive KPI cards",
      },
      {
        included: true,
        title: "Competitor Price Intelligence",
        desc: "7-day deep dive & your store unit economics",
      },
      {
        included: true,
        title: "Inventory Profit Intelligence",
        desc: "Working capital & GMROI cash-release intelligence",
      },
      {
        included: false,
        title: "AI Sales Forecasting",
        desc: "Campaign demand & net profit scenario simulator",
      },
      {
        included: false,
        title: "AI Business Recommendations",
        desc: "5-pillar AI margin & growth action plan",
      },
    ],
  },
  {
    key: "essential",
    name: "Essential",
    tierRank: 2,
    shopifyPlan: "Essential",
    badgeLabel: "Tier 3",
    badgeTone: "new",
    subtitle:
      "30-day profit tracking, cost breakdown, custom inputs & up to 15 products per section",
    price: "$19.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Up to 15 / section" },
      { label: "Order Window", value: "Up to 30 Days (20 units)" },
      { label: "Report Cadence", value: "Daily + Weekly Brief" },
      { label: "Catalog Sync", value: "Every 30 mins" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard",
        desc: "30-day profit (15 products), KPIs, cost breakdown & margin distribution",
      },
      {
        included: true,
        title: "Analytics",
        desc: "30-day Profit Trend, 6-Item Waterfall & Margin Matrix (15 each)",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "30-day sales (15 products, up to 20 units), KPIs & rival comparison",
      },
      {
        included: true,
        title: "Hidden Cost Detector",
        desc: "30-day breakdown (15 products, up to 20 units), KPIs & comparison",
      },
      {
        included: true,
        title: "Profit Leakage Detector",
        desc: "30-day leakage (15 products, up to 20 units), distribution & comparison",
      },
      {
        included: true,
        title: "Smart Pricing Advisor",
        desc: "30-day storefront (15 products, up to 20 units), KPIs & price matrix",
      },
      {
        included: true,
        title: "Product Profitability Ranking",
        desc: "30-day rankings (15 products, up to 20 units) & profitability tiers",
      },
      {
        included: true,
        title: "Discount Impact Analyzer",
        desc: "Summary KPIs, custom %/$ discounts & up to 15 products",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Custom hike & supplier cost simulation for up to 15 products",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Daily Flash, Weekly Brief, executive KPIs & profit trend",
      },
      {
        included: true,
        title: "Competitor Price Intelligence",
        desc: "30-day deep dive, store editing & rival economics",
      },
      {
        included: true,
        title: "Inventory Profit Intelligence",
        desc: "Working capital & GMROI cash-release intelligence",
      },
      {
        included: true,
        title: "AI Sales Forecasting",
        desc: "Campaign forecasts & profit simulator for up to 15 products",
      },
      {
        included: false,
        title: "AI Business Recommendations",
        desc: "5-pillar AI margin & growth action plan",
      },
    ],
  },
  {
    key: "professional",
    name: "Professional",
    tierRank: 3,
    shopifyPlan: "Professional",
    badgeLabel: "Most Popular",
    badgeTone: "warning",
    subtitle:
      "Unlimited products, all date ranges & full AI intelligence across every page",
    price: "$39.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Unlimited" },
      { label: "Order Window", value: "All Time + Custom (Unlimited)" },
      { label: "Report Cadence", value: "Daily + Weekly + Monthly" },
      { label: "Catalog Sync", value: "Every 15 mins" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard",
        desc: "All-time profit, KPIs, cost breakdown & live app activity stream",
      },
      {
        included: true,
        title: "Analytics",
        desc: "All-time trends, 6-Item Waterfall, health alerts & full matrix",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "Unlimited products & units, KPIs & full arbitrage comparison",
      },
      {
        included: true,
        title: "Hidden Cost Detector",
        desc: "Unlimited cost audits, KPIs & head-to-head comparison",
      },
      {
        included: true,
        title: "Profit Leakage Detector",
        desc: "Unlimited leakage scans, distribution & rival comparison",
      },
      {
        included: true,
        title: "Smart Pricing Advisor",
        desc: "Unlimited storefront sales, KPIs, fee optimizer & price matrix",
      },
      {
        included: true,
        title: "Product Profitability Ranking",
        desc: "Unlimited rankings, tiers, marketing investment & margin drag",
      },
      {
        included: true,
        title: "Discount Impact Analyzer",
        desc: "Summary KPIs, custom %/$, unlimited SKUs & sales winners",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Custom hike & supplier cost simulation across unlimited SKUs",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Daily, Weekly & Monthly P&L + trend & top/bottom drivers",
      },
      {
        included: true,
        title: "Competitor Price Intelligence",
        desc: "All-time deep dive, rival economics, variance & strategic takeaway",
      },
      {
        included: true,
        title: "Inventory Profit Intelligence",
        desc: "Working capital & GMROI cash-release intelligence",
      },
      {
        included: true,
        title: "AI Sales Forecasting",
        desc: "Unlimited campaign forecasts, simulator & rival comparisons",
      },
      {
        included: true,
        title: "AI Business Recommendations",
        desc: "Full 5-pillar AI business recommendations & action tracking",
      },
    ],
  },
];

const COMPARISON_ROWS = [
  {
    feature: "Tracked Products / Section",
    values: ["Up to 2", "Up to 5", "Up to 15", "Unlimited"],
  },
  {
    feature: "Order Window & Unit Cap",
    values: [
      "Today (max 5 units)",
      "Up to 7 Days (10 units)",
      "Up to 30 Days (20 units)",
      "All Time + Custom (Unlimited)",
    ],
  },
  {
    feature: "Catalog Sync Frequency",
    values: ["Every 8 hrs", "Hourly (60m)", "Every 30 mins", "Every 15 mins"],
  },
  {
    feature: "Dashboard",
    values: [
      "Today (2 products)",
      "7 Days + KPIs (5 products)",
      "30 Days + Breakdown (15 products)",
      "All Time + Live Activity",
    ],
  },
  {
    feature: "Analytics",
    values: [
      "Today + Matrix (2 each)",
      "7 Days + 6-Item Waterfall (5 each)",
      "30 Days + Profit Trend (15 each)",
      "All Time + Health Alerts",
    ],
  },
  {
    feature: "AI Profit Calculator",
    values: [
      "Today (2 products, 5u)",
      "7 Days (5 products, 10u)",
      "30 Days + Comparison (15 each)",
      "Unlimited + Arbitrage",
    ],
  },
  {
    feature: "Hidden Cost Detector",
    values: [
      "Today (2 products, 5u)",
      "7 Days (5 products, 10u)",
      "30 Days + Comparison (15 each)",
      "Unlimited + Audit Comparison",
    ],
  },
  {
    feature: "Profit Leakage Detector",
    values: [
      "Today (2 products, 5u)",
      "7 Days (5 products, 10u)",
      "30 Days + Distribution (15 each)",
      "Unlimited + Comparison",
    ],
  },
  {
    feature: "Smart Pricing Advisor",
    values: [
      "Today + Matrix (2 products)",
      "7 Days + Matrix (5 products)",
      "30 Days + KPIs (15 products)",
      "Unlimited + Fee Optimizer",
    ],
  },
  {
    feature: "Product Profitability Ranking",
    values: [
      "Today (2 products, 5u)",
      "7 Days (5 products, 10u)",
      "30 Days + Tiers (15 products)",
      "Unlimited + Marketing Drag",
    ],
  },
  {
    feature: "Discount Impact Analyzer",
    values: [
      "Presets (2 products)",
      "KPIs + Presets (5 products)",
      "Custom %/$ (15 products)",
      "Unlimited + Sales Winners",
    ],
  },
  {
    feature: "Supplier Cost Tracker",
    values: [
      "Presets (2 products)",
      "Presets (5 products)",
      "Custom Hike (15 products)",
      "Unlimited + Custom Hike",
    ],
  },
  {
    feature: "Automated Profit Reports",
    values: [
      "Daily Flash",
      "Daily + Weekly Brief",
      "Daily + Weekly + Trend",
      "Daily, Weekly & Monthly P&L",
    ],
  },
  {
    feature: "Competitor Price Intelligence",
    values: [
      false,
      "7-Day Deep Dive & Store Econ",
      "30-Day + Edit & Rival Econ",
      "All Time + Variance & Takeaway",
    ],
  },
  {
    feature: "Inventory Profit Intelligence (GMROI)",
    values: [true, true, true, true],
  },
  {
    feature: "AI Sales Forecasting",
    values: [false, false, "Up to 15 products", "Unlimited + Comparisons"],
  },
  {
    feature: "AI Business Recommendations",
    values: [false, false, false, "Full 5-Pillar AI Actions"],
  },
];

function CheckCircleIconView() {
  return <Icon source={CheckCircleIcon} tone="success" />;
}

function CrossIconView() {
  return <Icon source={XSmallIcon} tone="subdued" />;
}

export const loader = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const shop = session.shop || "demo-store.myshopify.com";
  const url = new URL(request.url);
  const chargeId = url.searchParams.get("charge_id");
  const downgraded = url.searchParams.get("downgraded");

  // eslint-disable-next-line no-undef
  let isTest = process.env.NODE_ENV !== "production";
  if (!isTest) {
    try {
      const shopRes = await admin.graphql(
        `#graphql
        query ShopPlanCheckLoader {
          shop {
            plan {
              partnerDevelopment
            }
          }
        }`
      );
      const shopJson = await shopRes.json();
      if (shopJson?.data?.shop?.plan?.partnerDevelopment) {
        isTest = true;
      }
    } catch {
      // ignore and keep isTest as-is
    }
  }

  let activePlanKey = "free";
  let activeSubscription = null;

  try {
    const billingCheck = await billing.check({
      plans: ["Starter", "Essential", "Professional"],
      isTest,
    });

    const subs = billingCheck?.appSubscriptions || [];
    if (subs.length > 0) {
      const sub = subs[0];
      activeSubscription = {
        id: sub.id,
        name: sub.name,
        status: sub.status,
        test: Boolean(sub.test),
        currentPeriodEnd: sub.currentPeriodEnd || null,
      };
      const matched = PLANS.find((p) => p.shopifyPlan === sub.name);
      if (matched) {
        activePlanKey = matched.key;
      }
    }
  } catch (err) {
    console.warn("[Billing] Could not check Shopify subscriptions:", err?.message || err);
  }

  let competitorUsage = {
    trackedProductsCount: 0,
    totalCompetitorsTracked: 0,
    uniqueCompetitorStores: 0,
    maxCompetitorsPerProduct: 0,
    recommendedPlanKey: "free",
  };

  try {
    const pRes = await backendFetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
    if (pRes.ok) {
      const pJson = await pRes.json();
      const profiles = Array.isArray(pJson?.data) ? pJson.data : [];
      const storeSet = new Set();
      let totalComps = 0;
      let maxPerProd = 0;

      for (const p of profiles) {
        const comps =
          Array.isArray(p.competitors) && p.competitors.length > 0
            ? p.competitors
            : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
              ? [p.competitor]
              : [];
        totalComps += comps.length;
        if (comps.length > maxPerProd) maxPerProd = comps.length;
        for (const c of comps) {
          if (c.storeName) storeSet.add(c.storeName.trim().toLowerCase());
        }
      }

      let recommendedPlanKey = "free";
      if (profiles.length > 500 || maxPerProd > 10 || totalComps > 100) {
        recommendedPlanKey = "professional";
      } else if (profiles.length > 100 || maxPerProd > 3) {
        recommendedPlanKey = "essential";
      } else if (profiles.length > 10 || maxPerProd > 1) {
        recommendedPlanKey = "starter";
      }

      competitorUsage = {
        trackedProductsCount: profiles.length,
        totalCompetitorsTracked: totalComps,
        uniqueCompetitorStores: storeSet.size,
        maxCompetitorsPerProduct: maxPerProd,
        recommendedPlanKey,
      };
    }
  } catch (err) {
    console.warn("[Billing] Could not fetch competitor usage:", err?.message || err);
  }

  return {
    shop,
    activePlanKey,
    activeSubscription,
    chargeApproved: Boolean(chargeId),
    downgradedToFree: downgraded === "free",
    competitorUsage,
  };
};

export const action = async ({ request }) => {
  const { admin, billing, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const planKey = String(formData.get("planKey") || "");
  const subscriptionId = String(formData.get("subscriptionId") || "");

  // Determine test mode: true in non-production or on Partner Development stores
  // eslint-disable-next-line no-undef
  let isTest = process.env.NODE_ENV !== "production";
  if (!isTest) {
    try {
      const shopRes = await admin.graphql(
        `#graphql
        query ShopPlanCheck {
          shop {
            plan {
              partnerDevelopment
            }
          }
        }`
      );
      const shopJson = await shopRes.json();
      if (shopJson?.data?.shop?.plan?.partnerDevelopment) {
        isTest = true;
      }
    } catch {
      // ignore and keep isTest as-is
    }
  }

  try {
    if (planKey === "free") {
      if (subscriptionId) {
        await billing.cancel({
          subscriptionId,
          isTest,
          prorate: true,
        });
      }
      return redirect("/app/billing?downgraded=free");
    }

    const targetPlan = PLANS.find((p) => p.key === planKey);
    if (!targetPlan || !targetPlan.shopifyPlan) {
      return { error: "Invalid subscription plan selected." };
    }

    const cleanShop = (session?.shop || "").replace(".myshopify.com", "");
    // eslint-disable-next-line no-undef
    const apiKey = process.env.SHOPIFY_API_KEY;
    const returnUrl =
      cleanShop && apiKey
        ? `https://admin.shopify.com/store/${cleanShop}/apps/${apiKey}/app/billing`
        : undefined;

    await billing.request({
      plan: targetPlan.shopifyPlan,
      isTest,
      ...(returnUrl ? { returnUrl } : {}),
    });
  } catch (error) {
    // billing.request throws a 401/302 Response for App Bridge top-level redirects.
    // In React Router v7 Single Fetch, rethrowing a 401 Response triggers ErrorBoundary
    // ("Handling response") instead of navigating the top window. Extract the URL and
    // return it to the client so App Bridge can open it in "_top".
    if (error instanceof Response) {
      const reauthUrl = error.headers.get("X-Shopify-API-Request-Failure-Reauthorize-Url");
      if (reauthUrl) {
        return { confirmationUrl: reauthUrl };
      }
      const location = error.headers.get("Location");
      if (location) {
        try {
          const parsed = new URL(location, "https://localhost");
          const exitIframe = parsed.searchParams.get("exitIframe");
          if (exitIframe) {
            return { confirmationUrl: exitIframe };
          }
        } catch {
          // fall through to returning location directly
        }
        return { confirmationUrl: location };
      }
      throw error;
    }

    const userErrors = Array.isArray(error?.errorData)
      ? error.errorData.map((e) => e?.message).filter(Boolean)
      : [];
    const detail =
      userErrors.length > 0
        ? userErrors.join(" • ")
        : error?.message || "Unable to initiate Shopify billing request.";

    console.error("[Billing] billing.request/cancel error:", {
      message: error?.message,
      errorData: error?.errorData,
    });

    return { error: detail };
  }

  return null;
};

export const shouldRevalidate = ({ actionResult, defaultShouldRevalidate }) => {
  if (actionResult?.confirmationUrl) {
    return false;
  }
  return defaultShouldRevalidate;
};

export default function BillingAndPlansPage() {
  const {
    activePlanKey,
    activeSubscription,
    chargeApproved,
    downgradedToFree,
    competitorUsage,
  } = useLoaderData();
  const navigation = useNavigation();
  const submit = useSubmit();
  const planFetcher = useFetcher();

  const [downgradeModalOpen, setDowngradeModalOpen] = useState(false);

  const confirmationUrl = planFetcher.data?.confirmationUrl;
  const actionError = planFetcher.data?.error;

  useEffect(() => {
    if (!confirmationUrl || typeof window === "undefined") return;
    if (window.top && window.top !== window.self) {
      window.open(confirmationUrl, "_top");
    } else {
      window.location.assign(confirmationUrl);
    }
  }, [planFetcher.data, confirmationUrl]);

  const isRedirectingToApproval = Boolean(confirmationUrl);
  const isSubmitting =
    navigation.state === "submitting" ||
    planFetcher.state !== "idle" ||
    isRedirectingToApproval;
  const submittingPlan =
    planFetcher.formData?.get("planKey") ||
    navigation.formData?.get("planKey") ||
    "";

  const currentPlan = PLANS.find((p) => p.key === activePlanKey) || PLANS[0];

  const handlePlanSelect = (plan) => {
    if (plan.key === activePlanKey) return;

    if (plan.key === "free") {
      setDowngradeModalOpen(true);
      return;
    }

    const formData = new FormData();
    formData.append("planKey", plan.key);
    if (activeSubscription?.id) {
      formData.append("subscriptionId", activeSubscription.id);
    }
    planFetcher.submit(formData, { method: "post" });
  };

  const confirmDowngradeToFree = () => {
    setDowngradeModalOpen(false);
    const formData = new FormData();
    formData.append("planKey", "free");
    if (activeSubscription?.id) {
      formData.append("subscriptionId", activeSubscription.id);
    }
    submit(formData, { method: "post" });
  };

  return (
    <Page
      title="Billing & Plans"
      subtitle="Choose the MarginPilot AI plan that fits your catalog size, profit intelligence needs, and growth stage."
      fullWidth
    >
      <Box paddingInline={{ xs: "400", sm: "0" }}>
        <BlockStack gap="500">
          {chargeApproved && (
            <Banner
              tone="success"
              title={`Subscription activated: ${currentPlan.name} Plan`}
            >
              <p>
                Your MarginPilot AI plan is now active and consolidated on your
                monthly Shopify invoice.
              </p>
            </Banner>
          )}

          {downgradedToFree && (
            <Banner tone="info" title="Switched to Free Plan">
              <p>
                Your paid subscription has been cancelled with automatic prorated
                Shopify invoice adjustments.
              </p>
            </Banner>
          )}

          {actionError && (
            <Banner tone="critical" title="Billing Update Error">
              <p>{actionError}</p>
            </Banner>
          )}

          {/* Store & Multi-Competitor Usage Recommendation */}
          {competitorUsage && (
            <Card>
              <InlineStack align="space-between" blockAlign="center" wrap gap="300">
                <BlockStack gap="100">
                  <InlineStack gap="200" blockAlign="center" wrap>
                    <Text as="h2" variant="headingSm" fontWeight="semibold">
                      Current Store &amp; Multi-Competitor Usage
                    </Text>
                    <Badge tone="magic">
                      {`Recommended: ${PLANS.find((p) => p.key === competitorUsage.recommendedPlanKey)?.name || "Free"}`}
                    </Badge>
                  </InlineStack>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Tracking <strong>{competitorUsage.trackedProductsCount}</strong> profiled product
                    {competitorUsage.trackedProductsCount === 1 ? "" : "s"} and{" "}
                    <strong>{competitorUsage.totalCompetitorsTracked}</strong> competitor benchmark
                    {competitorUsage.totalCompetitorsTracked === 1 ? "" : "s"} across{" "}
                    <strong>{competitorUsage.uniqueCompetitorStores}</strong> unique competitor store
                    {competitorUsage.uniqueCompetitorStores === 1 ? "" : "s"} (up to{" "}
                    <strong>{competitorUsage.maxCompetitorsPerProduct}</strong> competitor
                    {competitorUsage.maxCompetitorsPerProduct === 1 ? "" : "s"} on a single product).
                  </Text>
                </BlockStack>
                {competitorUsage.recommendedPlanKey !== activePlanKey && (
                  <Badge tone="attention">
                    {`Plan Suggestion: ${PLANS.find((p) => p.key === competitorUsage.recommendedPlanKey)?.name}`}
                  </Badge>
                )}
              </InlineStack>
            </Card>
          )}

          {/* 4-Column Pricing Cards */}
          <InlineGrid columns={{ xs: 1, sm: 2, lg: 4 }} gap="400">
            {PLANS.map((plan) => {
              const isCurrent = plan.key === activePlanKey;
              const isUpgrade = plan.tierRank > currentPlan.tierRank;
              const isThisSubmitting = isSubmitting && submittingPlan === plan.key;

              const ctaLabel = isCurrent
                ? "Current Active Plan"
                : isUpgrade
                  ? `Upgrade to ${plan.name}`
                  : `Downgrade to ${plan.name}`;

              return (
                <Box
                  key={plan.key}
                  background="bg-surface"
                  borderWidth={isCurrent ? "050" : "025"}
                  borderColor={
                    isCurrent
                      ? "border-emphasis"
                      : plan.key === "professional"
                        ? "border-warning"
                        : "border"
                  }
                  borderRadius="300"
                  padding="500"
                  shadow="100"
                >
                  <BlockStack gap="400">
                    {/* Card Header */}
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="center" gap="200">
                        <Text as="h3" variant="headingLg" fontWeight="bold">
                          {plan.name}
                        </Text>
                        {isCurrent ? (
                          <Badge tone="success">Current Plan</Badge>
                        ) : (
                          <Badge tone={plan.badgeTone}>{plan.badgeLabel}</Badge>
                        )}
                      </InlineStack>
                      <Box minHeight="38px">
                        <Text as="p" variant="bodySm" tone="subdued">
                          {plan.subtitle}
                        </Text>
                      </Box>
                    </BlockStack>

                    {/* Price */}
                    <BlockStack gap="100">
                      <InlineStack gap="150" blockAlign="baseline">
                        <Text as="span" variant="heading2xl" fontWeight="bold">
                          {plan.price}
                        </Text>
                        <Text as="span" variant="bodyMd" tone="subdued">
                          {plan.period}
                        </Text>
                      </InlineStack>
                      <Text as="p" variant="bodyXs" tone="subdued">
                        {plan.priceNote}
                      </Text>
                    </BlockStack>

                    {/* CTA Button */}
                    <Button
                      fullWidth
                      variant={isCurrent ? "secondary" : "primary"}
                      disabled={isCurrent || isSubmitting}
                      loading={isThisSubmitting}
                      onClick={() => handlePlanSelect(plan)}
                    >
                      {ctaLabel}
                    </Button>

                    {/* Summary Limits Box */}
                    <Box
                      background="bg-surface-secondary"
                      borderWidth="025"
                      borderColor="border"
                      borderRadius="200"
                      padding="300"
                    >
                      <BlockStack gap="150">
                        {plan.limits.map((lim) => (
                          <InlineStack
                            key={lim.label}
                            align="space-between"
                            blockAlign="center"
                          >
                            <Text as="span" variant="bodySm" tone="subdued">
                              {lim.label}:
                            </Text>
                            <Text as="span" variant="bodySm" fontWeight="semibold">
                              {lim.value}
                            </Text>
                          </InlineStack>
                        ))}
                      </BlockStack>
                    </Box>

                    {/* Included Capabilities */}
                    <BlockStack gap="250">
                      <Text
                        as="h4"
                        variant="bodyXs"
                        fontWeight="semibold"
                        tone="subdued"
                      >
                        INCLUDED CAPABILITIES
                      </Text>

                      <BlockStack gap="200">
                        {plan.capabilities.map((cap) => (
                          <InlineStack
                            key={cap.title}
                            gap="200"
                            blockAlign="start"
                            wrap={false}
                          >
                            <Box paddingBlockStart="050">
                              {cap.included ? <CheckCircleIconView /> : <CrossIconView />}
                            </Box>
                            <Text
                              as="p"
                              variant="bodySm"
                              tone={cap.included ? undefined : "subdued"}
                            >
                              <Text
                                as="span"
                                variant="bodySm"
                                fontWeight={cap.included ? "semibold" : "regular"}
                                tone={cap.included ? undefined : "subdued"}
                              >
                                {cap.title}:
                              </Text>{" "}
                              {cap.desc}
                            </Text>
                          </InlineStack>
                        ))}
                      </BlockStack>
                    </BlockStack>
                  </BlockStack>
                </Box>
              );
            })}
          </InlineGrid>

          {/* Comprehensive Plan Feature Comparison */}
          <Card padding="0">
            <Box padding="400">
              <BlockStack gap="100">
                <Text as="h2" variant="headingMd" fontWeight="semibold">
                  Comprehensive Plan Feature Comparison
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Compare module access, SKU capacity, and sync intervals across
                  all MarginPilot AI tiers.
                </Text>
              </BlockStack>
            </Box>
            <Divider />
            <DataTable
              columnContentTypes={["text", "text", "text", "text", "text"]}
              verticalAlign="middle"
              hasZebraStripingOnData
              headings={[
                "Capability / Limit",
                ...[
                  "Free ($0)",
                  "Starter ($9.99)",
                  "Essential ($19.99)",
                  "Professional ($39.99)",
                ].map((title) => (
                  <Box
                    key={title}
                    style={{ textAlign: "center", width: "100%" }}
                  >
                    {title}
                  </Box>
                )),
              ]}
              rows={COMPARISON_ROWS.map((row) => [
                <Text
                  key={`${row.feature}-label`}
                  as="span"
                  variant="bodySm"
                  fontWeight="medium"
                >
                  {row.feature}
                </Text>,
                ...row.values.map((val, idx) => (
                  <Box
                    key={`${row.feature}-${idx}`}
                    style={{
                      display: "flex",
                      justifyContent: "center",
                      alignItems: "center",
                      textAlign: "center",
                      width: "100%",
                    }}
                  >
                    {val === true ? (
                      <CheckCircleIconView />
                    ) : val === false ? (
                      <CrossIconView />
                    ) : (
                      <Text as="span" variant="bodySm" fontWeight="medium">
                        {val}
                      </Text>
                    )}
                  </Box>
                )),
              ])}
            />
          </Card>
        </BlockStack>

        {/* Downgrade Confirmation Modal */}
        <Modal
          open={downgradeModalOpen}
          onClose={() => setDowngradeModalOpen(false)}
          title="Downgrade to Free Plan?"
          primaryAction={{
            content: "Confirm Downgrade",
            destructive: true,
            loading: isSubmitting && submittingPlan === "free",
            onAction: confirmDowngradeToFree,
          }}
          secondaryActions={[
            {
              content: "Keep Current Plan",
              onAction: () => setDowngradeModalOpen(false),
            },
          ]}
        >
          <Modal.Section>
            <Box paddingInline={{ xs: "300", sm: "0" }}>
              <BlockStack gap="200">
                <Text as="p" variant="bodyMd">
                  Your active <strong>{currentPlan.name}</strong> subscription will
                  be cancelled immediately, and Shopify will apply a prorated credit
                  to your next monthly invoice.
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Your store will move to the Free tier (up to 2 products per
                  section, Today order window, 8-hour catalog sync). You can
                  upgrade again at any time.
                </Text>
              </BlockStack>
            </Box>
          </Modal.Section>
        </Modal>
      </Box>
    </Page>
  );
}
