import { graphqlWithRetry } from "./shopifyGraphql.server";

/**
 * Creates a real Shopify Automatic Basic Discount on the merchant's store
 * using the `write_discounts` scope so the sale runs live on the storefront
 * between `startsAt` and `endsAt` for the selected products.
 */
export async function createShopifyAutomaticSaleDiscount(
  admin,
  { saleName, discountPercent, startsAtIso, endsAtIso, productIds = [] }
) {
  const uniqueProductGids = Array.from(
    new Set(
      (productIds || [])
        .map((id) => {
          const s = String(id || "").trim();
          if (!s) return "";
          return s.startsWith("gid://") ? s : `gid://shopify/Product/${s}`;
        })
        .filter(Boolean)
    )
  );

  if (uniqueProductGids.length === 0) {
    throw new Error("Please select at least one product for the sale.");
  }

  const pct = Math.min(100, Math.max(0.01, Number(discountPercent || 0)));

  const mutation = `#graphql
    mutation CreateAutomaticSaleDiscount($automaticBasicDiscount: DiscountAutomaticBasicInput!) {
      discountAutomaticBasicCreate(automaticBasicDiscount: $automaticBasicDiscount) {
        automaticDiscountNode {
          id
          automaticDiscount {
            ... on DiscountAutomaticBasic {
              title
              startsAt
              endsAt
              status
            }
          }
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const variables = {
    automaticBasicDiscount: {
      title: `${saleName} (${pct}% OFF)`,
      startsAt: startsAtIso,
      endsAt: endsAtIso,
      combinesWith: {
        orderDiscounts: false,
        productDiscounts: false,
        shippingDiscounts: true,
      },
      customerGets: {
        value: {
          percentage: Number((pct / 100).toFixed(4)),
        },
        items: {
          products: {
            productsToAdd: uniqueProductGids,
          },
        },
      },
    },
  };

  const json = await graphqlWithRetry(admin, mutation, { variables });

  if (json.errors?.length) {
    throw new Error(json.errors.map((e) => e.message).join("; "));
  }

  const payload = json?.data?.discountAutomaticBasicCreate;
  if (payload?.userErrors?.length) {
    throw new Error(payload.userErrors.map((e) => e.message).join("; "));
  }

  return payload?.automaticDiscountNode?.id || "";
}

/**
 * Deletes a Shopify Automatic Discount by GID when a merchant deletes a campaign.
 */
export async function deleteShopifyAutomaticSaleDiscount(admin, discountId) {
  if (!discountId) return;
  const mutation = `#graphql
    mutation DeleteAutomaticSaleDiscount($id: ID!) {
      discountAutomaticDelete(id: $id) {
        deletedAutomaticDiscountId
        userErrors {
          field
          message
        }
      }
    }
  `;

  try {
    await graphqlWithRetry(admin, mutation, { variables: { id: discountId } });
  } catch (err) {
    console.warn("[ShopifyDiscount] Delete automatic discount skipped:", err?.message || err);
  }
}
