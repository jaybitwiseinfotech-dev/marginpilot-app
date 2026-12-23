import { authenticate } from "../shopify.server";
import db from "../db.server";
import { BACKEND_URL, backendFetch } from "../env.server";

/**
 * Mandatory Shopify GDPR / Privacy Compliance webhook handler:
 * - customers/data_request
 * - customers/redact
 * - shop/redact
 */
export const action = async ({ request }) => {
  const { shop, topic } = await authenticate.webhook(request);

  if (topic === "SHOP_REDACT" || topic === "shop/redact") {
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
        const text = await res.text();
        console.error(`[GDPR ${topic}] Backend cleanup error for ${shop}:`, res.status, text);
      }
    } catch (err) {
      console.error(`[GDPR ${topic}] Failed calling backend cleanup for ${shop}:`, err?.message || err);
    }
  }

  // MarginPilot does not store customer PII (names, emails, addresses, or phone numbers)
  // in its Order or analytics models, so customers/data_request and customers/redact
  // acknowledge receipt cleanly after HMAC verification.
  return new Response(null, { status: 200 });
};
