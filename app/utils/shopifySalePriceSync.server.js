import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { BACKEND_URL } from "../env.server";

const syncingShops = new Set();

function toProductGid(id) {
  const s = String(id || "").trim();
  if (!s) return "";
  return s.startsWith("gid://shopify/Product/")
    ? s
    : `gid://shopify/Product/${s}`;
}

function toVariantNumericId(id) {
  const s = String(id || "").trim();
  if (!s) return "";
  const m = s.match(/\/(\d+)$/);
  return m ? m[1] : s;
}

export async function snapshotVariantsForProducts(
  admin,
  productEntries,
  discountPercent
) {
  const snapshots = [];
  const discPct = Math.min(99, Math.max(0, Number(discountPercent || 0)));

  // Group requested variants per productId; null means "all variants of this product"
  const requestedByProduct = new Map();
  for (const entry of productEntries || []) {
    const rawPid = typeof entry === "string" ? entry : entry?.productId;
    const rawVid = typeof entry === "string" ? "" : entry?.variantId;
    const productGid = toProductGid(rawPid);
    if (!productGid) continue;

    const cleanVid = toVariantNumericId(rawVid);
    if (!requestedByProduct.has(productGid)) {
      requestedByProduct.set(productGid, cleanVid ? new Set([cleanVid]) : null);
    } else {
      const existing = requestedByProduct.get(productGid);
      if (existing !== null) {
        if (cleanVid) existing.add(cleanVid);
        else requestedByProduct.set(productGid, null);
      }
    }
  }

  for (const [productGid, allowedVariantIds] of requestedByProduct.entries()) {
    const res = await admin.graphql(
      `#graphql
      query GetProductVariantsForSale($id: ID!) {
        product(id: $id) {
          id
          variants(first: 100) {
            nodes {
              id
              price
              compareAtPrice
            }
          }
        }
      }`,
      { variables: { id: productGid } }
    );
    const json = await res.json();
    const nodes = json?.data?.product?.variants?.nodes || [];

    for (const v of nodes) {
      if (allowedVariantIds && !allowedVariantIds.has(toVariantNumericId(v.id))) {
        continue;
      }
      const origNum = Number.parseFloat(v.price || "0");
      if (!Number.isFinite(origNum) || origNum <= 0) continue;

      const saleNum = Math.max(0.01, origNum * (1 - discPct / 100));
      const origCompare =
        v.compareAtPrice !== null && v.compareAtPrice !== undefined
          ? Number.parseFloat(v.compareAtPrice).toFixed(2)
          : null;

      snapshots.push({
        productId: productGid,
        variantId: v.id,
        originalPrice: origNum.toFixed(2),
        originalCompareAtPrice: origCompare,
        salePrice: saleNum.toFixed(2),
      });
    }
  }

  return snapshots;
}

async function bulkUpdateVariants(admin, productId, variantsPayload) {
  if (!productId || !variantsPayload.length) return false;

  const res = await admin.graphql(
    `#graphql
    mutation SaleCampaignVariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        productVariants {
          id
          price
          compareAtPrice
        }
        userErrors {
          field
          message
        }
      }
    }`,
    {
      variables: {
        productId,
        variants: variantsPayload,
      },
    }
  );

  const json = await res.json();
  const userErrors = json?.data?.productVariantsBulkUpdate?.userErrors || [];
  if (userErrors.length > 0) {
    console.error(
      `[SalePriceSync] productVariantsBulkUpdate errors for ${productId}:`,
      userErrors
    );
    return false;
  }
  return true;
}

function groupSnapshotsByProduct(variantSnapshots = []) {
  const map = new Map();
  for (const snap of variantSnapshots) {
    if (!snap?.productId || !snap?.variantId) continue;
    if (!map.has(snap.productId)) map.set(snap.productId, []);
    map.get(snap.productId).push(snap);
  }
  return map;
}

export async function applyCampaignPricesToStore(admin, campaign) {
  const grouped = groupSnapshotsByProduct(campaign?.variantSnapshots);
  if (grouped.size === 0) return false;

  let allOk = true;
  for (const [productId, snaps] of grouped.entries()) {
    const variants = snaps.map((s) => ({
      id: s.variantId,
      price: String(s.salePrice),
      compareAtPrice: String(s.originalPrice),
    }));
    const ok = await bulkUpdateVariants(admin, productId, variants);
    if (!ok) allOk = false;
  }
  return allOk;
}

export async function restoreCampaignPricesInStore(admin, campaign) {
  const grouped = groupSnapshotsByProduct(campaign?.variantSnapshots);
  if (grouped.size === 0) return false;

  let allOk = true;
  for (const [productId, snaps] of grouped.entries()) {
    const variants = snaps.map((s) => ({
      id: s.variantId,
      price: String(s.originalPrice),
      compareAtPrice:
        s.originalCompareAtPrice !== null &&
        s.originalCompareAtPrice !== undefined &&
        s.originalCompareAtPrice !== ""
          ? String(s.originalCompareAtPrice)
          : null,
    }));
    const ok = await bulkUpdateVariants(admin, productId, variants);
    if (!ok) allOk = false;
  }
  return allOk;
}

async function patchCampaignPriceState(campaignId, updates) {
  const res = await fetch(
    `${BACKEND_URL}/api/sales-campaigns/${encodeURIComponent(campaignId)}/price-state`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    }
  );
  if (!res.ok) {
    throw new Error(`Failed to patch price-state for ${campaignId}: ${res.status}`);
  }
}

const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;

function getExactTimersMap() {
  if (!globalThis.__marginPilotExactSaleTimers) {
    globalThis.__marginPilotExactSaleTimers = new Map();
  }
  return globalThis.__marginPilotExactSaleTimers;
}

export function clearCampaignTimers(campaignId) {
  const timers = getExactTimersMap();
  for (const suffix of ["start", "end"]) {
    const key = `${campaignId}:${suffix}`;
    if (timers.has(key)) {
      clearTimeout(timers.get(key));
      timers.delete(key);
    }
  }
}

export function scheduleExactTimersForShop(shop, campaigns = []) {
  if (!shop || !Array.isArray(campaigns)) return;
  const timers = getExactTimersMap();
  const now = Date.now();

  for (const camp of campaigns) {
    if (!camp?._id || camp.type !== "merchant") continue;
    if (!Array.isArray(camp.variantSnapshots) || camp.variantSnapshots.length === 0) {
      continue;
    }

    const startsAt = new Date(camp.startsAt).getTime();
    const endsAt = new Date(camp.endsAt).getTime();
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) continue;

    // Schedule exact start timer
    const startKey = `${camp._id}:start`;
    if (!camp.priceApplied && !camp.priceRestored && startsAt > now) {
      const delay = startsAt - now;
      if (delay <= MAX_TIMEOUT_MS && !timers.has(startKey)) {
        const handle = setTimeout(async () => {
          timers.delete(startKey);
          try {
            const { admin } = await unauthenticated.admin(shop);
            await syncScheduledSalePrices(admin, shop);
          } catch (err) {
            console.error(`[SalePriceSync] Exact start timer failed for ${shop}:`, err?.message || err);
          }
        }, delay + 50);
        timers.set(startKey, handle);
      }
    } else if (timers.has(startKey)) {
      clearTimeout(timers.get(startKey));
      timers.delete(startKey);
    }

    // Schedule exact end timer
    const endKey = `${camp._id}:end`;
    if (!camp.priceRestored && endsAt > now) {
      const delay = endsAt - now;
      if (delay <= MAX_TIMEOUT_MS && !timers.has(endKey)) {
        const handle = setTimeout(async () => {
          timers.delete(endKey);
          try {
            const { admin } = await unauthenticated.admin(shop);
            await syncScheduledSalePrices(admin, shop);
          } catch (err) {
            console.error(`[SalePriceSync] Exact end timer failed for ${shop}:`, err?.message || err);
          }
        }, delay + 50);
        timers.set(endKey, handle);
      }
    } else if (timers.has(endKey)) {
      clearTimeout(timers.get(endKey));
      timers.delete(endKey);
    }
  }
}

export async function syncScheduledSalePrices(admin, shop) {
  if (!shop || syncingShops.has(shop)) return;
  syncingShops.add(shop);

  try {
    const res = await fetch(
      `${BACKEND_URL}/api/sales-campaigns?shop=${encodeURIComponent(shop)}`
    );
    if (!res.ok) return;
    const data = await res.json();
    const campaigns = Array.isArray(data?.data)
      ? data.data
      : data?.campaigns || [];
    const now = Date.now();

    for (const camp of campaigns) {
      if (camp.type !== "merchant") continue;
      if (!Array.isArray(camp.variantSnapshots) || camp.variantSnapshots.length === 0) {
        continue;
      }

      const startsAt = new Date(camp.startsAt).getTime();
      const endsAt = new Date(camp.endsAt).getTime();
      if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) continue;

      // 1. Sale window is active and storefront prices not yet applied
      if (!camp.priceApplied && !camp.priceRestored && now >= startsAt && now < endsAt) {
        const applied = await applyCampaignPricesToStore(admin, camp);
        if (applied) {
          camp.priceApplied = true;
          await patchCampaignPriceState(camp._id, { priceApplied: true });
        }
      }
      // 2. Sale window has ended and storefront prices were not yet restored -> restore original prices
      else if (!camp.priceRestored && now >= endsAt) {
        const restored = await restoreCampaignPricesInStore(admin, camp);
        if (restored) {
          camp.priceRestored = true;
          await patchCampaignPriceState(camp._id, { priceRestored: true });
        }
      }
    }

    scheduleExactTimersForShop(shop, campaigns);
  } catch (err) {
    console.error(`[SalePriceSync] Error syncing shop ${shop}:`, err.message);
  } finally {
    syncingShops.delete(shop);
  }
}

export function startSalePriceScheduler() {
  if (globalThis.__marginPilotSalePriceSchedulerStarted) return;
  globalThis.__marginPilotSalePriceSchedulerStarted = true;

  const runTick = async () => {
    try {
      const sessions = await prisma.session.findMany({
        distinct: ["shop"],
        select: { shop: true },
      });
      for (const { shop } of sessions) {
        if (!shop) continue;
        try {
          const { admin } = await unauthenticated.admin(shop);
          await syncScheduledSalePrices(admin, shop);
        } catch (shopErr) {
          console.error(
            `[SalePriceSync] Scheduler failed for ${shop}:`,
            shopErr?.message || shopErr
          );
        }
      }
    } catch (err) {
      console.error("[SalePriceSync] Scheduler tick error:", err?.message || err);
    }
  };

  runTick();
  setInterval(runTick, 10_000);
}
