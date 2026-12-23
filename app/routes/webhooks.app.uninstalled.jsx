import { authenticate } from "../shopify.server";
import db from "../db.server";
import { BACKEND_URL, backendFetch } from "../env.server";
import { clearShopTimers } from "../utils/shopifySalePriceSync.server";

export const action = async ({ request }) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Stop any pending in-memory scheduled sale timers for this shop.
  clearShopTimers(shop);

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // Always delete all sessions for this shop and purge shop data in the backend.
  try {
    await db.session.deleteMany({ where: { shop } });
  } catch (err) {
    console.error(`[Webhook ${topic}] Failed deleting sessions for ${shop}:`, err?.message || err);
  }

  try {
    const res = await backendFetch(`${BACKEND_URL}/api/shops/cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop }),
    });
    if (!res.ok) {
      console.error(`[Webhook ${topic}] Backend cleanup error for ${shop}: status ${res.status}`);
    }
  } catch (err) {
    console.error(`[Webhook ${topic}] Failed calling backend cleanup for ${shop}:`, err?.message || err);
  }

  return new Response();
};
