import { authenticate } from "../shopify.server";
import db from "../db.server";
import { BACKEND_URL, backendFetch } from "../env.server";

export const action = async ({ request }) => {
  const { shop, session, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // Delete all sessions for this shop and purge shop data in the backend.
  if (session) {
    await db.session.deleteMany({ where: { shop } });
  }

  try {
    const res = await backendFetch(`${BACKEND_URL}/api/shops/cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop }),
    });
    if (!res.ok) {
      const text = await res.text();
      console.error(`[Webhook ${topic}] Backend cleanup error for ${shop}:`, res.status, text);
    }
  } catch (err) {
    console.error(`[Webhook ${topic}] Failed calling backend cleanup for ${shop}:`, err?.message || err);
  }

  return new Response();
};
