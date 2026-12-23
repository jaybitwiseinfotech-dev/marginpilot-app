import { BACKEND_URL, backendFetch } from "../env.server";
import { graphqlWithRetry } from "./shopifyGraphql.server";

const ORDERS_GRAPHQL_QUERY = `#graphql
  query FetchStoreOrders($first: Int!, $after: String) {
    orders(first: $first, after: $after, sortKey: PROCESSED_AT, reverse: true) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        name
        createdAt
        processedAt
        cancelledAt
        displayFinancialStatus
        displayFulfillmentStatus
        currencyCode
        totalDiscountsSet {
          shopMoney {
            amount
          }
        }
        totalTaxSet {
          shopMoney {
            amount
          }
        }
        totalShippingPriceSet {
          shopMoney {
            amount
          }
        }
        totalRefundedSet {
          shopMoney {
            amount
          }
        }
        lineItems(first: 50) {
          edges {
            node {
              id
              title
              variantTitle
              sku
              quantity
              product {
                id
              }
              variant {
                id
                title
                sku
              }
              originalUnitPriceSet {
                shopMoney {
                  amount
                }
              }
              discountedTotalSet {
                shopMoney {
                  amount
                }
              }
            }
          }
        }
        refunds(first: 20) {
          id
          refundLineItems(first: 50) {
            edges {
              node {
                quantity
                lineItem {
                  id
                }
                subtotalSet {
                  shopMoney {
                    amount
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

/**
 * Fetch real orders from Shopify Admin GraphQL API and sync them to the backend.
 * Caps at `maxPages` (default 5 pages = up to 250 recent orders) per manual/auto sync.
 */
export async function syncShopifyOrdersToBackend(admin, shop, { maxPages = 5 } = {}) {
  const allOrders = [];
  let hasNextPage = true;
  let after = null;
  let pageCount = 0;

  while (hasNextPage && pageCount < maxPages) {
    const json = await graphqlWithRetry(admin, ORDERS_GRAPHQL_QUERY, {
      variables: { first: 50, after },
    });

    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }

    const connection = json?.data?.orders;
    const nodes = connection?.nodes || [];
    allOrders.push(...nodes);

    hasNextPage = Boolean(connection?.pageInfo?.hasNextPage);
    after = connection?.pageInfo?.endCursor || null;
    pageCount += 1;
  }

  if (allOrders.length === 0) {
    return { ok: true, fetchedCount: 0, syncedCount: 0 };
  }

  const backendRes = await backendFetch(`${BACKEND_URL}/api/orders/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shop, orders: allOrders }),
  });

  if (!backendRes.ok) {
    const errText = await backendRes.text();
    throw new Error(`Backend order sync failed (${backendRes.status}): ${errText}`);
  }

  const data = await backendRes.json();
  return {
    ok: true,
    fetchedCount: allOrders.length,
    syncedCount: data.syncedCount || allOrders.length,
  };
}
