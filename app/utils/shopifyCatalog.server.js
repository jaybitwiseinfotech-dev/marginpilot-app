/**
 * Shared Shopify Admin GraphQL catalog fetcher and product/image matching helpers.
 * Ensures all products across the store are fetched (via cursor pagination) and
 * resolves product/variant images reliably with multi-level fallbacks.
 */

export {
  stripShopifyGid,
  getShopifyProductImageUrl,
  buildShopifyProductLookup,
  findShopifyMatch,
} from "./shopifyProductMatch";
import { graphqlWithRetry } from "./shopifyGraphql.server";

/**
 * Fetches all products from Shopify Admin GraphQL API using cursor pagination.
 * Also optionally fetches collections in the first page query.
 */
export async function fetchAllShopifyProducts(
  admin,
  {
    includeCollections = false,
    includeVendor = false,
    includeHandle = false,
    includeInventory = true,
    variantsFirst = 100,
    maxPages = 20,
  } = {}
) {
  const products = [];
  let collections = [];
  let hasNextPage = true;
  let cursor = null;
  let pageCount = 0;

  while (hasNextPage && pageCount < maxPages) {
    const fetchColsThisPage = includeCollections && pageCount === 0;
    const query = `#graphql
      query getAllStoreProducts($first: Int!, $after: String) {
        ${
          fetchColsThisPage
            ? `collections(first: 50) {
          nodes {
            id
            title
            handle
            productsCount {
              count
            }
          }
        }`
            : ""
        }
        products(first: $first, after: $after) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            id
            title
            ${includeHandle ? "handle" : ""}
            ${includeVendor ? "vendor" : ""}
            featuredImage {
              url
            }
            images(first: 1) {
              nodes {
                url
              }
            }
            ${
              includeCollections
                ? `collections(first: 10) {
              nodes {
                id
                title
              }
            }`
                : ""
            }
            variants(first: ${variantsFirst}) {
              nodes {
                id
                title
                price
                sku
                ${includeInventory ? "inventoryQuantity" : ""}
                image {
                  url
                }
                inventoryItem {
                  unitCost {
                    amount
                  }
                }
              }
            }
          }
        }
      }`;

    const json = await graphqlWithRetry(admin, query, {
      variables: { first: 250, after: cursor },
    });

    if (fetchColsThisPage) {
      collections = json?.data?.collections?.nodes || [];
    }

    const conn = json?.data?.products;
    const nodes = conn?.nodes || [];
    products.push(...nodes);

    hasNextPage = Boolean(conn?.pageInfo?.hasNextPage);
    cursor = conn?.pageInfo?.endCursor || null;
    if (!cursor) hasNextPage = false;
    pageCount += 1;
  }

  return includeCollections ? { products, collections } : products;
}
