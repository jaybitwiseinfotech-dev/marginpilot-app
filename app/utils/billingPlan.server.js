const SHOPIFY_PLANS = [
  { key: "starter", shopifyPlan: "Starter" },
  { key: "essential", shopifyPlan: "Essential" },
  { key: "professional", shopifyPlan: "Professional" },
];

/**
 * Resolve the merchant's active MarginPilot plan key ("free" | "starter" | "essential" | "professional")
 * using Shopify's billing.check API.
 */
export async function getActivePlanKey({ admin, billing }) {
  // eslint-disable-next-line no-undef
  let isTest = process.env.NODE_ENV !== "production";
  if (!isTest && admin) {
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
      const matched = SHOPIFY_PLANS.find((p) => p.shopifyPlan === sub.name);
      if (matched) {
        activePlanKey = matched.key;
      }
    }
  } catch (err) {
    console.warn("[Billing] Could not check Shopify subscriptions:", err?.message || err);
  }

  return { activePlanKey, activeSubscription, isTest };
}
