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
import { BACKEND_URL } from "../env.server";

const PLANS = [
  {
    key: "free",
    name: "Free",
    tierRank: 0,
    shopifyPlan: null,
    badgeLabel: "Free Tier",
    badgeTone: "info",
    subtitle: "Essential profit tracking for store trial & catalog testing",
    price: "$0",
    period: "/ month",
    priceNote: "No credit card required • Forever free",
    limits: [
      { label: "Tracked Products", value: "Up to 10 SKUs" },
      { label: "Competitors / Product", value: "1 competitor" },
      { label: "Cost Waterfall", value: "Basic (COGS + Fees)" },
      { label: "Catalog Sync", value: "Every 8 hrs" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard Access",
        desc: "Basic store profit overview & alerts",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "True unit profit for up to 10 SKUs",
      },
      {
        included: true,
        title: "Product Profitability Ranking",
        desc: "Top & bottom margin visibility",
      },
      {
        included: true,
        title: "Store Analytics",
        desc: "Standard 7-day profit & margin snapshot",
      },
      {
        included: true,
        title: "Catalog Sync",
        desc: "Automated Shopify product & price sync",
      },
      {
        included: false,
        title: "Hidden Cost Detector",
        desc: "Shipping, packaging & return loss audits",
      },
      {
        included: false,
        title: "Smart Pricing Advisor",
        desc: "Target-margin & competitor price engine",
      },
      {
        included: false,
        title: "AI Sales Forecasting & Reports",
        desc: "Campaign forecasts & automated P&L",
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
    subtitle: "For growing stores uncovering hidden costs & margin leaks",
    price: "$9.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Up to 100 SKUs" },
      { label: "Competitors / Product", value: "Up to 3 competitors" },
      { label: "Cost Waterfall", value: "Full 6-Item Waterfall" },
      { label: "Catalog Sync", value: "Hourly (60m)" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard Access",
        desc: "Full unified profit dashboard & velocity",
      },
      {
        included: true,
        title: "AI Profit Calculator",
        desc: "Up to 100 SKUs with full cost matrix",
      },
      {
        included: true,
        title: "Hidden Cost Detector",
        desc: "Audit shipping deficits, fees & returns",
      },
      {
        included: true,
        title: "Profit Leakage Detector",
        desc: "Flag negative-margin & high-CAC SKUs",
      },
      {
        included: true,
        title: "Discount Impact Analyzer",
        desc: "Break-even promo & volume modeling",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Wholesale cost shift & drift alerts",
      },
      {
        included: true,
        title: "Store Analytics",
        desc: "90-day historical profit & margin trends",
      },
      {
        included: false,
        title: "AI Forecasting & Exec Reports",
        desc: "Sales forecasts & automated P&L exports",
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
      "For established stores needing AI pricing & inventory intelligence",
    price: "$19.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Up to 500 SKUs" },
      { label: "Competitors / Product", value: "Up to 10 competitors" },
      { label: "Cost Waterfall", value: "Full 6-Item + Custom" },
      { label: "Catalog Sync", value: "Every 30 mins" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard Access",
        desc: "Real-time profit telemetry & priority alerts",
      },
      {
        included: true,
        title: "Smart Pricing Advisor",
        desc: "AI target-margin pricing for 500 SKUs",
      },
      {
        included: true,
        title: "Competitor Price Intelligence",
        desc: "Track rival prices & market gaps",
      },
      {
        included: true,
        title: "Inventory Profit Intelligence",
        desc: "GMROI & trapped capital recovery",
      },
      {
        included: true,
        title: "AI Sales Forecasting",
        desc: "Campaign revenue & net profit projections",
      },
      {
        included: true,
        title: "Discount & Leakage Suite",
        desc: "Full promo guard & leakage audits",
      },
      {
        included: true,
        title: "Supplier Cost Tracker",
        desc: "Automated wholesale drift & margin alerts",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Scheduled weekly & monthly P&L reports",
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
      "Unlimited scale, priority sync & executive AI profit intelligence",
    price: "$39.99",
    period: "/ month",
    priceNote: "Consolidated on monthly Shopify invoice",
    limits: [
      { label: "Tracked Products", value: "Unlimited SKUs" },
      { label: "Competitors / Product", value: "Unlimited competitors" },
      { label: "Cost Waterfall", value: "Unlimited + API Sync" },
      { label: "Catalog Sync", value: "Every 15 mins" },
    ],
    capabilities: [
      {
        included: true,
        title: "Dashboard Access",
        desc: "Priority unified dashboard with live stream",
      },
      {
        included: true,
        title: "AI Profit & Pricing Suite",
        desc: "Unlimited SKUs across all 12 modules",
      },
      {
        included: true,
        title: "AI Business Recommendations",
        desc: "Executive cross-module profit actions",
      },
      {
        included: true,
        title: "Competitor Price Intelligence",
        desc: "Unlimited rival tracking & alerts",
      },
      {
        included: true,
        title: "Inventory & Sales Forecasting",
        desc: "Unlimited GMROI & campaign modeling",
      },
      {
        included: true,
        title: "Discount & Hidden Cost Guard",
        desc: "Full catalog cost & promo protection",
      },
      {
        included: true,
        title: "Automated Profit Reports",
        desc: "Daily, weekly & monthly P&L exports",
      },
      {
        included: true,
        title: "Priority Support & Onboarding",
        desc: "Dedicated profit analyst & SLA",
      },
    ],
  },
];

const COMPARISON_ROWS = [
  {
    feature: "Tracked Catalog SKUs",
    values: ["Up to 10 SKUs", "Up to 100 SKUs", "Up to 500 SKUs", "Unlimited SKUs"],
  },
  {
    feature: "Shopify Catalog Sync Frequency",
    values: ["Every 8 hrs", "Every 60 mins", "Every 30 mins", "Every 15 mins"],
  },
  {
    feature: "AI Profit Calculator & Cost Waterfall",
    values: ["Basic (COGS + Fees)", "Full 6-Item", "Full 6-Item + Custom", "Unlimited + API"],
  },
  {
    feature: "Hidden Cost & Profit Leakage Detector",
    values: [false, true, true, true],
  },
  {
    feature: "Discount Impact Analyzer",
    values: [false, true, true, true],
  },
  {
    feature: "Supplier Cost Tracker & Drift Alerts",
    values: [false, true, true, true],
  },
  {
    feature: "Smart Pricing Advisor",
    values: [false, false, "Up to 500 SKUs", "Unlimited SKUs"],
  },
  {
    feature: "Multi-Competitor Tracking per Product",
    values: ["1 per product", "Up to 3 per product", "Up to 10 per product", "Unlimited"],
  },
  {
    feature: "Competitor Price Intelligence",
    values: ["Basic (1 Rival)", "Up to 3 Rivals / SKU", "Up to 100 Rivals", "Unlimited Rivals"],
  },
  {
    feature: "Inventory Profit Intelligence (GMROI)",
    values: [false, false, true, true],
  },
  {
    feature: "AI Sales Forecasting",
    values: [false, false, true, true],
  },
  {
    feature: "Automated Profit Reports (P&L)",
    values: [false, false, "Weekly & Monthly", "Daily, Weekly & Monthly"],
  },
  {
    feature: "AI Business Recommendations & Priority SLA",
    values: [false, false, false, true],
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
    const pRes = await fetch(`${BACKEND_URL}/api/profit/products?shop=${encodeURIComponent(shop)}`);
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
              headings={[
                "Capability / Limit",
                "Free ($0)",
                "Starter ($9.99)",
                "Essential ($19.99)",
                "Professional ($39.99)",
              ]}
              rows={COMPARISON_ROWS.map((row) => [
                <Text key={`${row.feature}-label`} as="span" variant="bodySm" fontWeight="medium">
                  {row.feature}
                </Text>,
                ...row.values.map((val, idx) =>
                  val === true ? (
                    <CheckCircleIconView key={`${row.feature}-${idx}`} />
                  ) : val === false ? (
                    <CrossIconView key={`${row.feature}-${idx}`} />
                  ) : (
                    <Text key={`${row.feature}-${idx}`} as="span" variant="bodySm" fontWeight="medium">
                      {val}
                    </Text>
                  ),
                ),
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
                Your store will move to the Free tier (up to 10 SKUs, basic cost
                waterfall, 8-hour catalog sync). You can upgrade again at any time.
              </Text>
            </BlockStack>
            </Box>
          </Modal.Section>
        </Modal>
      </Box>
    </Page>
  );
}
