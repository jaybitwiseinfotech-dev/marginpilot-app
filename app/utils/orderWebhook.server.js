import { authenticate } from "../shopify.server";
import { BACKEND_URL } from "../env.server";

/**
 * Shared Shopify webhook forwarder for order & refund topics.
 */
export async function handleOrderWebhookRequest(request) {
  const { shop, topic, payload } = await authenticate.webhook(request);

  try {
    const res = await fetch(`${BACKEND_URL}/api/orders/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop, topic, payload }),
    });

    if (!res.ok) {
      const text = await res.text();
      console.error(`[Webhook ${topic}] Backend error for ${shop}:`, res.status, text);
    }
  } catch (err) {
    console.error(`[Webhook ${topic}] Failed forwarding to backend for ${shop}:`, err?.message || err);
  }

  return new Response(null, { status: 200 });
}
