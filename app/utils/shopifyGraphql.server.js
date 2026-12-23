const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isThrottledGraphQLError(errors) {
  if (!Array.isArray(errors)) return false;
  return errors.some((err) => {
    const code = err?.extensions?.code;
    const msg = String(err?.message || "").toLowerCase();
    return code === "THROTTLED" || msg.includes("throttled");
  });
}

/**
 * Executes a Shopify Admin GraphQL query/mutation with automatic rate-limit
 * handling:
 * - Retries on HTTP 429 or GraphQL THROTTLED errors using Retry-After / exponential backoff.
 * - Pauses briefly when `extensions.cost.throttleStatus.currentlyAvailable` is low.
 *
 * Returns the parsed JSON payload (`await response.json()`).
 */
export async function graphqlWithRetry(
  admin,
  query,
  options = {},
  { maxRetries = 4, baseDelayMs = 800, minAvailablePoints = 100 } = {}
) {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let response;
    try {
      response = await admin.graphql(query, options);
    } catch (err) {
      if (attempt < maxRetries && Number(err?.status) === 429) {
        const delayMs = baseDelayMs * 2 ** attempt;
        await sleep(delayMs);
        continue;
      }
      throw err;
    }

    if (response.status === 429 && attempt < maxRetries) {
      const retryAfterSec = Number(response.headers?.get?.("Retry-After") || 0);
      const delayMs =
        retryAfterSec > 0 ? retryAfterSec * 1000 : baseDelayMs * 2 ** attempt;
      await sleep(delayMs);
      continue;
    }

    const json = await response.json();

    if (isThrottledGraphQLError(json?.errors) && attempt < maxRetries) {
      const delayMs = baseDelayMs * 2 ** attempt;
      await sleep(delayMs);
      continue;
    }

    const throttle = json?.extensions?.cost?.throttleStatus;
    if (
      throttle &&
      typeof throttle.currentlyAvailable === "number" &&
      throttle.currentlyAvailable < minAvailablePoints
    ) {
      const restoreRate = Number(throttle.restoreRate) || 50;
      const deficit = minAvailablePoints - throttle.currentlyAvailable;
      const waitMs = Math.min(2000, Math.ceil((deficit / restoreRate) * 1000));
      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }

    return json;
  }
}
