import { authenticate } from "../shopify.server";
import db from "../db.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { clearShopTimers } from "../utils/shopifySalePriceSync.server";

/**
 * Mandatory Shopify GDPR / Privacy Compliance webhook handler:
 * - customers/data_request
 * - customers/redact
 * - shop/redact
 */
export const action = async ({ request }) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const normalizedTopic = String(topic || "").toUpperCase();

  if (normalizedTopic === "SHOP_REDACT" || topic === "shop/redact") {
    clearShopTimers(shop);

    try {
      await db.session.deleteMany({ where: { shop } });
    } catch (err) {
      console.error(`[GDPR ${topic}] Failed deleting Prisma sessions for ${shop}:`, err?.message || err);
    }

    try {
      const res = await backendFetch(`${BACKEND_URL}/api/shops/cleanup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shop }),
      });
      if (!res.ok) {
        console.error(`[GDPR ${topic}] Backend cleanup error for ${shop}: status ${res.status}`);
      }
    } catch (err) {
      console.error(`[GDPR ${topic}] Failed calling backend cleanup for ${shop}:`, err?.message || err);
    }
  } else if (normalizedTopic === "CUSTOMERS_REDACT" || topic === "customers/redact") {
    // Redact any matching online user session records if present.
    const customerId = payload?.customer?.id;
    const customerEmail = payload?.customer?.email;
    const orFilters = [];
    if (customerId) {
      try {
        orFilters.push({ userId: BigInt(customerId) });
      } catch {
        // ignore non-numeric IDs
      }
    }
    if (customerEmail) {
      orFilters.push({ email: String(customerEmail) });
    }
    if (orFilters.length > 0) {
      try {
        await db.session.deleteMany({ where: { shop, OR: orFilters } });
      } catch (err) {
        console.error(`[GDPR ${topic}] Failed redacting session PII for ${shop}:`, err?.message || err);
      }
    }
  }

  // MarginPilot does not store customer PII (names, emails, addresses, or phone numbers)
  // in its Order or analytics models, so customers/data_request and customers/redact
  // acknowledge receipt cleanly after HMAC verification.
  return new Response(null, { status: 200 });
};
