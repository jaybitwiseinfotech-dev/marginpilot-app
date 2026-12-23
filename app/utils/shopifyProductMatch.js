/**
 * Pure (client & server safe) helpers for matching saved records / order items
 * to live Shopify products and resolving their product/variant image URLs.
 */

export function stripShopifyGid(id) {
  const s = String(id || "").trim();
  if (!s) return "";
  const match = s.match(/\/(\d+)$/);
  return match ? match[1] : s;
}

export function getShopifyProductImageUrl(product, variant = null) {
  if (!product && !variant) return "";
  const variantImg = variant?.image?.url;
  if (variantImg) return variantImg;

  const featuredImg = product?.featuredImage?.url;
  if (featuredImg) return featuredImg;

  const firstProductImg = product?.images?.nodes?.[0]?.url;
  if (firstProductImg) return firstProductImg;

  const anyVariantImg = product?.variants?.nodes?.find((v) => v?.image?.url)?.image?.url;
  if (anyVariantImg) return anyVariantImg;

  return "";
}

const GENERIC_SKUS = new Set(["", "N/A", "SKU", "SKU-PROD"]);

export function buildShopifyProductLookup(shopifyProducts = []) {
  const byProductId = new Map();
  const byVariantId = new Map();
  const bySku = new Map();
  const byTitle = new Map();

  for (const sp of shopifyProducts) {
    if (!sp) continue;
    if (sp.id) {
      byProductId.set(sp.id, sp);
      const strippedPid = stripShopifyGid(sp.id);
      if (strippedPid) byProductId.set(strippedPid, sp);
    }
    const normTitle = String(sp.title || "").trim().toLowerCase();
    if (normTitle && !byTitle.has(normTitle)) {
      byTitle.set(normTitle, sp);
    }
    for (const v of sp.variants?.nodes || []) {
      if (v?.id) {
        byVariantId.set(v.id, { product: sp, variant: v });
        const strippedVid = stripShopifyGid(v.id);
        if (strippedVid) byVariantId.set(strippedVid, { product: sp, variant: v });
      }
      const normSku = String(v?.sku || "").trim().toUpperCase();
      if (normSku && !GENERIC_SKUS.has(normSku) && !bySku.has(normSku)) {
        bySku.set(normSku, { product: sp, variant: v });
      }
    }
  }

  return { byProductId, byVariantId, bySku, byTitle };
}

export function findShopifyMatch(lookup, { productId, variantId, sku, title } = {}) {
  if (!lookup) return { product: null, variant: null, imageUrl: "" };

  const pid = String(productId || "").trim();
  const strippedPid = stripShopifyGid(pid);
  const vid = String(variantId || "").trim();
  const strippedVid = stripShopifyGid(vid);
  const normSku = String(sku || "").trim().toUpperCase();
  const normTitle = String(title || "").trim().toLowerCase();

  let product =
    (pid ? lookup.byProductId.get(pid) : null) ||
    (strippedPid ? lookup.byProductId.get(strippedPid) : null) ||
    null;

  let variant = null;

  if (!product && vid) {
    const vMatch = lookup.byVariantId.get(vid) || (strippedVid ? lookup.byVariantId.get(strippedVid) : null);
    if (vMatch) {
      product = vMatch.product;
      variant = vMatch.variant;
    }
  }

  if (!product && normSku && !GENERIC_SKUS.has(normSku)) {
    const sMatch = lookup.bySku.get(normSku);
    if (sMatch) {
      product = sMatch.product;
      variant = sMatch.variant;
    }
  }

  if (!product && normTitle) {
    product = lookup.byTitle.get(normTitle) || null;
  }

  if (product && !variant) {
    const variants = product.variants?.nodes || [];
    if (vid) {
      variant =
        variants.find((v) => v.id === vid || (strippedVid && stripShopifyGid(v.id) === strippedVid)) ||
        null;
    }
    if (!variant && normSku && !GENERIC_SKUS.has(normSku)) {
      variant = variants.find((v) => String(v?.sku || "").trim().toUpperCase() === normSku) || null;
    }
    if (!variant) {
      variant = variants[0] || null;
    }
  }

  const imageUrl = getShopifyProductImageUrl(product, variant);
  return { product, variant, imageUrl };
}
