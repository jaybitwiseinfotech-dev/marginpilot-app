const Order = require("../models/Order");
const ProductCostProfile = require("../models/ProductCostProfile");
const HiddenCostSettings = require("../models/HiddenCostSettings");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");
const { resolveProfitLeakageDeductions } = require("./profitLeakageHelper");

function round2(v) {
  return Number((Number(v) || 0).toFixed(2));
}

function round1(v) {
  return Number((Number(v) || 0).toFixed(1));
}

/**
 * Strip Shopify GID prefix if present (e.g. "gid://shopify/Order/12345" -> "12345").
 */
function normalizeId(rawId) {
  if (rawId === null || rawId === undefined) return "";
  const str = String(rawId).trim();
  if (!str) return "";
  const match = str.match(/\/(\d+)$/);
  return match ? match[1] : str;
}

function buildProfileMaps(profiles, hiddenSettings) {
  const profileMap = new Map();
  for (const p of profiles) {
    if (p.isCompetitorOnly) continue;
    const pid = normalizeId(p.productId);
    const vid = normalizeId(p.variantId);
    if (pid && vid) profileMap.set(`${pid}::${vid}`, p);
    if (pid && !profileMap.has(`${pid}::`)) profileMap.set(`${pid}::`, p);
  }

  const overrideMap = new Map();
  const overrides = Array.isArray(hiddenSettings?.skuOverrides)
    ? hiddenSettings.skuOverrides
    : [];
  for (const ov of overrides) {
    const pid = normalizeId(ov.productId);
    const vid = normalizeId(ov.variantId);
    if (pid && vid) overrideMap.set(`${pid}::${vid}`, ov);
    if (pid && !overrideMap.has(`${pid}::`)) overrideMap.set(`${pid}::`, ov);
  }

  return { profileMap, overrideMap };
}

function lookupCostData(productId, variantId, profileMap, overrideMap, hiddenSettings) {
  const pid = normalizeId(productId);
  const vid = normalizeId(variantId);

  const profile =
    (pid && vid ? profileMap.get(`${pid}::${vid}`) : null) ||
    (pid ? profileMap.get(`${pid}::`) : null) ||
    null;

  const override =
    (pid && vid ? overrideMap.get(`${pid}::${vid}`) : null) ||
    (pid ? overrideMap.get(`${pid}::`) : null) ||
    null;

  const unitCogs = Number(profile?.cogs ?? 0);
  const unitShippingCost = Number(profile?.shippingCost ?? 0);
  const unitPackagingCost = Math.max(
    0,
    Number(
      override?.packagingCost ??
      profile?.packagingCost ??
      hiddenSettings?.defaultPackagingCost ??
      1.8
    ) || 0
  );
  const unitHandlingCost = Math.max(
    0,
    Number(
      override?.handlingLabor ??
      profile?.handlingLabor ??
      hiddenSettings?.defaultHandlingLabor ??
      1.2
    ) || 0
  );
  const unitCarrierDeficit = Math.max(
    0,
    Number(override?.carrierDeficit ?? profile?.carrierDeficit ?? 0) || 0
  );
  const unitAdSpend = Number(profile?.adSpendPerUnit ?? 0);
  const unitDiscount = Math.max(0, Number(profile?.discountPerUnit ?? 0));
  const returnRate = Math.max(0, Number(profile?.returnRate ?? 0));
  const returnCostPerUnit = Math.max(0, Number(profile?.returnCostPerUnit ?? 0));
  const savedAmortized = Number(profile?.amortizedReturnLoss);
  const unitReturnLoss =
    profile?.amortizedReturnLoss !== undefined &&
      profile?.amortizedReturnLoss !== null &&
      Number.isFinite(savedAmortized) &&
      savedAmortized > 0
      ? round2(savedAmortized)
      : round2(returnRate * returnCostPerUnit);

  return {
    hasCostProfile: Boolean(profile && (Number(profile.cogs) > 0 || Number(profile.totalDeductions) > 0)),
    unitCogs,
    unitShippingCost,
    unitPackagingCost,
    unitHandlingCost,
    unitCarrierDeficit,
    unitAdSpend,
    unitDiscount,
    unitReturnLoss,
    gatewayRate: Number(
      profile?.paymentGatewayRate ??
      override?.gatewayRate ??
      hiddenSettings?.defaultGatewayRate ??
      0.029
    ),
    gatewayFixed: Number(
      profile?.paymentGatewayFixed ??
      override?.gatewayFixed ??
      hiddenSettings?.defaultGatewayFixed ??
      0.3
    ),
  };
}

/**
 * Compute all line-item and order-level costs and profits using the latest
 * ProductCostProfile (matching Interactive Unit Profit Simulator).
 */
function computeOrderFinancials(
  orderLike,
  profileMap,
  overrideMap,
  hiddenSettings,
  profitLeakageSettings = null
) {
  const isCancelled = Boolean(orderLike.isCancelled);
  const financialStatus = String(orderLike.financialStatus || "paid").toLowerCase();
  const isPaidOrPartial =
    !isCancelled && !["voided", "refunded"].includes(financialStatus);
  const shippingCharged = Number(orderLike.shippingCharged || 0);

  let grossSales = 0;
  let lineDiscountsSum = 0;
  let totalCogs = 0;
  let totalShippingCost = 0;
  let totalPackagingCost = 0;
  let totalHandlingCost = 0;
  let totalCarrierDeficit = 0;
  let totalAdSpendAllocated = 0;
  let totalSimDiscount = 0;
  let totalLineGatewayFee = 0;
  let totalLineReturnLoss = 0;
  let unitsSold = 0;
  let missingCostProfileCount = 0;
  let weightedGatewayRate = Number(hiddenSettings?.defaultGatewayRate ?? 0.029);

  const rawLines = Array.isArray(orderLike.lineItems) ? orderLike.lineItems : [];
  const computedLineItems = rawLines.map((li) => {
    const cost = lookupCostData(
      li.productId,
      li.variantId,
      profileMap,
      overrideMap,
      hiddenSettings
    );

    if (!cost.hasCostProfile) missingCostProfileCount += 1;

    const quantity = Number(li.quantity || 0);
    const refundedQuantity = Number(li.refundedQuantity || 0);
    const unitPrice = Number(li.unitPrice || 0);
    const lineDiscount = Number(li.lineDiscount || 0);
    const lineRefundedAmount = Number(li.lineRefundedAmount || 0);

    const netQuantity = isCancelled ? 0 : Math.max(0, quantity - refundedQuantity);
    const lineGrossSales = round2(unitPrice * quantity);
    const lineNetBeforeRefund = Math.max(0, lineGrossSales - lineDiscount);
    const lineNetSales = isCancelled
      ? 0
      : round2(Math.max(0, lineNetBeforeRefund - lineRefundedAmount));

    const actualUnitSellingPrice =
      quantity > 0 ? round2(lineNetBeforeRefund / quantity) : round2(unitPrice);

    const leakage =
      netQuantity > 0
        ? resolveProfitLeakageDeductions(
            { productId: li.productId, variantId: li.variantId },
            actualUnitSellingPrice,
            profitLeakageSettings,
            "merchant"
          )
        : { discountAmount: 0, gatewayFee: 0, returnLoss: 0 };

    const lineCogs = round2(cost.unitCogs * netQuantity);
    const lineShip = round2(cost.unitShippingCost * netQuantity);
    const linePack = round2(cost.unitPackagingCost * netQuantity);
    const lineHandle = round2(cost.unitHandlingCost * netQuantity);
    const lineCarrierDeficit = round2(cost.unitCarrierDeficit * netQuantity);
    const lineAds = round2(cost.unitAdSpend * netQuantity);
    const lineReturnLoss = round2((cost.unitReturnLoss + leakage.returnLoss) * netQuantity);
    const lineSimDiscount = round2(
      (lineDiscount === 0 && cost.unitDiscount > 0 ? cost.unitDiscount * netQuantity : 0) +
        leakage.discountAmount * netQuantity
    );
    const lineGatewayFee =
      isPaidOrPartial && lineNetSales > 0 && netQuantity > 0
        ? round2(
            lineNetSales * cost.gatewayRate +
              cost.gatewayFixed * netQuantity +
              leakage.gatewayFee * netQuantity
          )
        : 0;

    const lineTotalCost = round2(
      lineCogs +
      lineShip +
      linePack +
      lineHandle +
      lineCarrierDeficit +
      lineAds +
      lineGatewayFee +
      lineReturnLoss +
      lineSimDiscount
    );
    const lineNetProfit = round2(lineNetSales - lineTotalCost);
    const lineMarginPercent =
      lineNetSales > 0 ? round1((lineNetProfit / lineNetSales) * 100) : 0;

    grossSales += lineGrossSales;
    lineDiscountsSum += lineDiscount;
    totalCogs += lineCogs;
    totalShippingCost += lineShip;
    totalPackagingCost += linePack;
    totalHandlingCost += lineHandle;
    totalCarrierDeficit += lineCarrierDeficit;
    totalAdSpendAllocated += lineAds;
    totalSimDiscount += lineSimDiscount;
    totalLineGatewayFee += lineGatewayFee;
    totalLineReturnLoss += lineReturnLoss;
    unitsSold += netQuantity;

    if (cost.hasCostProfile) {
      weightedGatewayRate = cost.gatewayRate;
    }

    return {
      lineItemId: li.lineItemId || "",
      productId: li.productId || "",
      variantId: li.variantId || "",
      title: li.title || "Untitled Product",
      variantTitle: li.variantTitle || "",
      sku: li.sku || "",
      quantity,
      refundedQuantity,
      netQuantity,
      unitPrice,
      actualUnitSellingPrice,
      lineDiscount,
      lineGrossSales,
      lineRefundedAmount,
      lineNetSales,
      unitCogs: round2(cost.unitCogs),
      unitShippingCost: round2(cost.unitShippingCost),
      unitPackagingCost: round2(cost.unitPackagingCost),
      unitHandlingCost: round2(cost.unitHandlingCost),
      unitCarrierDeficit: round2(cost.unitCarrierDeficit),
      unitAdSpend: round2(cost.unitAdSpend),
      unitReturnLoss: round2(cost.unitReturnLoss),
      lineGatewayFee,
      lineReturnLoss,
      lineAdSpend: lineAds,
      lineTotalCost,
      lineNetProfit,
      lineMarginPercent,
      hasCostProfile: cost.hasCostProfile,
    };
  });

  const totalDiscounts = round2(
    Math.max(Number(orderLike.totalDiscounts || 0), lineDiscountsSum)
  );
  const refundedAmount = round2(Number(orderLike.refundedAmount || 0));
  const netSales = isCancelled
    ? 0
    : round2(Math.max(0, grossSales - totalDiscounts - refundedAmount));

  const shippingGatewayFee =
    isPaidOrPartial && shippingCharged > 0
      ? round2(shippingCharged * weightedGatewayRate)
      : 0;
  const totalGatewayFee = round2(totalLineGatewayFee + shippingGatewayFee);

  const hasRefunds = refundedAmount > 0 && !isCancelled;
  const totalReturnCost = hasRefunds
    ? round2(Number(hiddenSettings?.defaultReturnProcessingCost ?? 14.5))
    : round2(totalLineReturnLoss);

  const totalAllCosts = round2(
    totalCogs +
    totalShippingCost +
    totalPackagingCost +
    totalHandlingCost +
    totalCarrierDeficit +
    totalGatewayFee +
    totalReturnCost +
    totalAdSpendAllocated +
    totalSimDiscount
  );

  const totalRevenueWithShipping = round2(
    netSales + (isCancelled ? 0 : shippingCharged)
  );
  const netProfit = round2(totalRevenueWithShipping - totalAllCosts);
  const marginPercent =
    totalRevenueWithShipping > 0
      ? round1((netProfit / totalRevenueWithShipping) * 100)
      : 0;

  return {
    grossSales: round2(grossSales),
    totalDiscounts,
    refundedAmount,
    netSales,
    shippingCharged: round2(shippingCharged),
    totalCogs: round2(totalCogs),
    totalShippingCost: round2(totalShippingCost),
    totalPackagingCost: round2(totalPackagingCost),
    totalHandlingCost: round2(totalHandlingCost),
    totalCarrierDeficit: round2(totalCarrierDeficit),
    totalGatewayFee,
    totalReturnCost,
    totalAdSpendAllocated: round2(totalAdSpendAllocated),
    totalSimDiscount: round2(totalSimDiscount),
    totalAllCosts,
    netProfit,
    marginPercent,
    unitsSold,
    missingCostProfileCount,
    lineItems: computedLineItems,
  };
}

/**
 * Normalize either a Shopify REST webhook order or a Shopify GraphQL order node
 * into a common shape before computing profit.
 */
function normalizeRawShopifyOrder(raw) {
  // Detect GraphQL vs REST
  const isGraphQL = Boolean(raw.id && String(raw.id).startsWith("gid://"));

  if (!isGraphQL) {
    // REST webhook payload
    const refunds = Array.isArray(raw.refunds) ? raw.refunds : [];
    const refundedByLineId = new Map();
    let totalRefundedFromRefunds = 0;

    for (const ref of refunds) {
      const refLines = Array.isArray(ref.refund_line_items) ? ref.refund_line_items : [];
      for (const rl of refLines) {
        const lid = normalizeId(rl.line_item_id);
        const prev = refundedByLineId.get(lid) || { qty: 0, amount: 0 };
        const amt = Number(rl.subtotal ?? rl.subtotal_set?.shop_money?.amount ?? 0);
        const qty = Number(rl.quantity || 0);
        refundedByLineId.set(lid, {
          qty: prev.qty + qty,
          amount: prev.amount + amt,
        });
        totalRefundedFromRefunds += amt;
      }
      const transactions = Array.isArray(ref.transactions) ? ref.transactions : [];
      if (refLines.length === 0 && transactions.length > 0) {
        for (const tx of transactions) {
          if (tx.kind === "refund" && tx.status === "success") {
            totalRefundedFromRefunds += Number(tx.amount || 0);
          }
        }
      }
    }

    const rawLineItems = Array.isArray(raw.line_items) ? raw.line_items : [];
    const lineItems = rawLineItems.map((li) => {
      const lid = normalizeId(li.id);
      const qty = Number(li.quantity || 0);
      const unitPrice = Number(li.price || 0);
      let lineDiscount = 0;
      if (Array.isArray(li.discount_allocations) && li.discount_allocations.length > 0) {
        for (const da of li.discount_allocations) {
          lineDiscount += Number(da.amount || 0);
        }
      } else {
        lineDiscount = Number(li.total_discount || 0);
      }
      const refInfo = refundedByLineId.get(lid) || { qty: 0, amount: 0 };
      return {
        lineItemId: lid,
        productId: normalizeId(li.product_id),
        variantId: normalizeId(li.variant_id),
        title: li.title || li.name || "Untitled Product",
        variantTitle: li.variant_title || "",
        sku: li.sku || "",
        quantity: qty,
        refundedQuantity: refInfo.qty,
        unitPrice,
        lineDiscount,
        lineRefundedAmount: refInfo.amount,
      };
    });

    const shippingLines = Array.isArray(raw.shipping_lines) ? raw.shipping_lines : [];
    const shippingCharged = shippingLines.reduce(
      (sum, sl) => sum + Number(sl.price || 0),
      0
    );

    return {
      shopifyOrderId: normalizeId(raw.id),
      orderName: raw.name || `#${raw.order_number || ""}`,
      orderNumber: Number(raw.order_number || 0),
      processedAt: new Date(raw.processed_at || raw.created_at || Date.now()),
      createdAtShopify: new Date(raw.created_at || Date.now()),
      cancelledAt: raw.cancelled_at ? new Date(raw.cancelled_at) : null,
      isCancelled: Boolean(raw.cancelled_at),
      financialStatus: String(raw.financial_status || "paid").toLowerCase(),
      fulfillmentStatus: String(raw.fulfillment_status || "unfulfilled").toLowerCase(),
      currency: raw.currency || raw.presentment_currency || "USD",
      totalDiscounts: Number(raw.total_discounts || 0),
      taxes: Number(raw.total_tax || 0),
      shippingCharged,
      refundedAmount: totalRefundedFromRefunds,
      lineItems,
    };
  }

  // GraphQL Admin API order node
  const refundedByLineId = new Map();
  let totalRefunded = Number(raw.totalRefundedSet?.shopMoney?.amount ?? 0);
  const refunds = Array.isArray(raw.refunds) ? raw.refunds : [];
  for (const ref of refunds) {
    const refEdges = ref.refundLineItems?.edges || ref.refundLineItems?.nodes || [];
    for (const edge of refEdges) {
      const rl = edge.node || edge;
      const lid = normalizeId(rl.lineItem?.id);
      const prev = refundedByLineId.get(lid) || { qty: 0, amount: 0 };
      const amt = Number(rl.subtotalSet?.shopMoney?.amount ?? 0);
      const qty = Number(rl.quantity || 0);
      refundedByLineId.set(lid, {
        qty: prev.qty + qty,
        amount: prev.amount + amt,
      });
    }
  }

  const rawLines = raw.lineItems?.edges
    ? raw.lineItems.edges.map((e) => e.node)
    : Array.isArray(raw.lineItems)
      ? raw.lineItems
      : [];

  const lineItems = rawLines.map((li) => {
    const lid = normalizeId(li.id);
    const qty = Number(li.quantity || 0);
    const unitPrice = Number(
      li.originalUnitPriceSet?.shopMoney?.amount ?? li.originalUnitPrice ?? 0
    );
    const totalAfterDiscount = Number(
      li.discountedTotalSet?.shopMoney?.amount ?? unitPrice * qty
    );
    const lineGross = unitPrice * qty;
    const lineDiscount = Math.max(0, lineGross - totalAfterDiscount);
    const refInfo = refundedByLineId.get(lid) || { qty: 0, amount: 0 };

    return {
      lineItemId: lid,
      productId: normalizeId(li.product?.id),
      variantId: normalizeId(li.variant?.id),
      title: li.title || li.name || "Untitled Product",
      variantTitle: li.variantTitle || li.variant?.title || "",
      sku: li.sku || li.variant?.sku || "",
      quantity: qty,
      refundedQuantity: refInfo.qty,
      unitPrice,
      lineDiscount,
      lineRefundedAmount: refInfo.amount,
    };
  });

  const shippingCharged = Number(
    raw.totalShippingPriceSet?.shopMoney?.amount ?? 0
  );

  return {
    shopifyOrderId: normalizeId(raw.id),
    orderName: raw.name || "",
    orderNumber: Number(String(raw.name || "").replace(/\D/g, "") || 0),
    processedAt: new Date(raw.processedAt || raw.createdAt || Date.now()),
    createdAtShopify: new Date(raw.createdAt || Date.now()),
    cancelledAt: raw.cancelledAt ? new Date(raw.cancelledAt) : null,
    isCancelled: Boolean(raw.cancelledAt),
    financialStatus: String(raw.displayFinancialStatus || "PAID").toLowerCase(),
    fulfillmentStatus: String(raw.displayFulfillmentStatus || "UNFULFILLED").toLowerCase(),
    currency: raw.currencyCode || "USD",
    totalDiscounts: Number(raw.totalDiscountsSet?.shopMoney?.amount ?? 0),
    taxes: Number(raw.totalTaxSet?.shopMoney?.amount ?? 0),
    shippingCharged,
    refundedAmount: totalRefunded,
    lineItems,
  };
}

/**
 * Compute all costs and profits for a normalized order and upsert into MongoDB.
 */
async function computeAndUpsertOrder(shop, rawOrder, source = "sync", context = null) {
  const cleanShop = String(shop || "").trim();
  if (!cleanShop) throw new Error("shop is required");

  const normalized = normalizeRawShopifyOrder(rawOrder);
  if (!normalized.shopifyOrderId) {
    throw new Error("shopifyOrderId is required");
  }

  let profiles, hiddenSettings, profitLeakageSettings;
  if (context) {
    profiles = context.profiles;
    hiddenSettings = context.hiddenSettings;
    profitLeakageSettings = context.profitLeakageSettings || null;
  } else {
    [profiles, hiddenSettings, profitLeakageSettings] = await Promise.all([
      ProductCostProfile.find({ shop: cleanShop }).lean(),
      HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
      ProfitLeakageSettings.findOne({ shop: cleanShop }).lean(),
    ]);
  }

  const { profileMap, overrideMap } = buildProfileMaps(profiles, hiddenSettings);
  const computed = computeOrderFinancials(
    normalized,
    profileMap,
    overrideMap,
    hiddenSettings,
    profitLeakageSettings
  );

  const doc = await Order.findOneAndUpdate(
    { shop: cleanShop, shopifyOrderId: normalized.shopifyOrderId },
    {
      $set: {
        shop: cleanShop,
        shopifyOrderId: normalized.shopifyOrderId,
        orderName: normalized.orderName,
        orderNumber: normalized.orderNumber,
        processedAt: normalized.processedAt,
        createdAtShopify: normalized.createdAtShopify,
        cancelledAt: normalized.cancelledAt,
        isCancelled: normalized.isCancelled,
        financialStatus: normalized.financialStatus,
        fulfillmentStatus: normalized.fulfillmentStatus,
        currency: normalized.currency,
        taxes: round2(normalized.taxes),
        ...computed,
        source,
        lastSyncedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  );

  return doc;
}

/**
 * Recalculate all stored orders for a shop using the latest ProductCostProfiles.
 * Called when product costs are saved or deleted in the simulator.
 */
async function recalculateOrdersForShop(shop) {
  const cleanShop = String(shop || "").trim();
  if (!cleanShop) return { updatedCount: 0 };

  const [orders, profiles, hiddenSettings, profitLeakageSettings] = await Promise.all([
    Order.find({ shop: cleanShop }).lean(),
    ProductCostProfile.find({ shop: cleanShop }).lean(),
    HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
    ProfitLeakageSettings.findOne({ shop: cleanShop }).lean(),
  ]);

  if (!orders.length) return { updatedCount: 0 };

  const { profileMap, overrideMap } = buildProfileMaps(profiles, hiddenSettings);
  const bulkOps = orders.map((ord) => {
    const computed = computeOrderFinancials(
      ord,
      profileMap,
      overrideMap,
      hiddenSettings,
      profitLeakageSettings
    );
    return {
      updateOne: {
        filter: { _id: ord._id },
        update: { $set: computed },
      },
    };
  });

  await Order.bulkWrite(bulkOps);
  return { updatedCount: bulkOps.length };
}

/**
 * Sync an array of Shopify orders in batch.
 */
async function syncOrdersBatch(shop, orders = [], source = "sync") {
  const cleanShop = String(shop || "").trim();
  if (!cleanShop) throw new Error("shop is required");
  if (!Array.isArray(orders) || orders.length === 0) {
    return { syncedCount: 0, orders: [] };
  }

  const [profiles, hiddenSettings, profitLeakageSettings] = await Promise.all([
    ProductCostProfile.find({ shop: cleanShop }).lean(),
    HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
    ProfitLeakageSettings.findOne({ shop: cleanShop }).lean(),
  ]);

  const context = { profiles, hiddenSettings, profitLeakageSettings };
  const results = [];
  for (const rawOrder of orders) {
    const saved = await computeAndUpsertOrder(cleanShop, rawOrder, source, context);
    results.push(saved);
  }

  return { syncedCount: results.length, orders: results };
}

/**
 * Handle a `refunds/create` webhook payload by updating the existing order
 * or recording the refund amount.
 */
async function applyRefundWebhook(shop, refundPayload) {
  const cleanShop = String(shop || "").trim();
  const orderId = normalizeId(refundPayload?.order_id);
  const refundId = normalizeId(refundPayload?.id);
  if (!cleanShop || !orderId) return null;

  const existing = await Order.findOne({ shop: cleanShop, shopifyOrderId: orderId });
  if (!existing) {
    return null;
  }

  // Idempotency guard: ignore retried refunds/create webhooks already applied to this order.
  if (
    refundId &&
    Array.isArray(existing.processedRefundIds) &&
    existing.processedRefundIds.includes(refundId)
  ) {
    return existing;
  }

  const refLines = Array.isArray(refundPayload.refund_line_items)
    ? refundPayload.refund_line_items
    : [];
  const refundedByLine = new Map();
  let extraRefundAmount = 0;

  for (const rl of refLines) {
    const lid = normalizeId(rl.line_item_id);
    const amt = Number(rl.subtotal ?? rl.subtotal_set?.shop_money?.amount ?? 0);
    const qty = Number(rl.quantity || 0);
    const prev = refundedByLine.get(lid) || { qty: 0, amount: 0 };
    refundedByLine.set(lid, { qty: prev.qty + qty, amount: prev.amount + amt });
    extraRefundAmount += amt;
  }

  if (refLines.length === 0 && Array.isArray(refundPayload.transactions)) {
    for (const tx of refundPayload.transactions) {
      if (tx.kind === "refund" && tx.status === "success") {
        extraRefundAmount += Number(tx.amount || 0);
      }
    }
  }

  const hiddenSettings = await HiddenCostSettings.findOne({ shop: cleanShop }).lean();

  let newTotalCogs = 0;
  let newTotalShipping = 0;
  let newTotalPackaging = 0;
  let newTotalHandling = 0;
  let newUnitsSold = 0;

  const updatedLineItems = existing.lineItems.map((li) => {
    const addRef = refundedByLine.get(li.lineItemId);
    const refundedQty = Math.min(li.quantity, li.refundedQuantity + (addRef?.qty || 0));
    const lineRefundedAmount = round2(li.lineRefundedAmount + (addRef?.amount || 0));
    const netQty = Math.max(0, li.quantity - refundedQty);
    const lineNetSales = round2(
      Math.max(0, li.lineGrossSales - li.lineDiscount - lineRefundedAmount)
    );

    const lineCogs = round2(li.unitCogs * netQty);
    const lineShip = round2(li.unitShippingCost * netQty);
    const linePack = round2(li.unitPackagingCost * netQty);
    const lineHandle = round2(li.unitHandlingCost * netQty);
    const lineTotalCost = round2(lineCogs + lineShip + linePack + lineHandle);
    const lineNetProfit = round2(lineNetSales - lineTotalCost);
    const lineMarginPercent =
      lineNetSales > 0 ? round1((lineNetProfit / lineNetSales) * 100) : 0;

    newTotalCogs += lineCogs;
    newTotalShipping += lineShip;
    newTotalPackaging += linePack;
    newTotalHandling += lineHandle;
    newUnitsSold += netQty;

    return {
      ...li.toObject(),
      refundedQuantity: refundedQty,
      netQuantity: netQty,
      lineRefundedAmount,
      lineNetSales,
      lineTotalCost,
      lineNetProfit,
      lineMarginPercent,
    };
  });

  const newRefundedAmount = round2(existing.refundedAmount + extraRefundAmount);
  const newNetSales = round2(
    Math.max(0, existing.grossSales - existing.totalDiscounts - newRefundedAmount)
  );
  const newReturnCost = round2(
    Number(hiddenSettings?.defaultReturnProcessingCost ?? 14.5)
  );

  const newAllCosts = round2(
    newTotalCogs +
    newTotalShipping +
    newTotalPackaging +
    newTotalHandling +
    existing.totalGatewayFee +
    newReturnCost +
    existing.totalAdSpendAllocated
  );
  const totalRevenueWithShipping = round2(newNetSales + existing.shippingCharged);
  const newNetProfit = round2(totalRevenueWithShipping - newAllCosts);
  const newMarginPercent =
    totalRevenueWithShipping > 0
      ? round1((newNetProfit / totalRevenueWithShipping) * 100)
      : 0;

  existing.refundedAmount = newRefundedAmount;
  existing.netSales = newNetSales;
  existing.totalCogs = round2(newTotalCogs);
  existing.totalShippingCost = round2(newTotalShipping);
  existing.totalPackagingCost = round2(newTotalPackaging);
  existing.totalHandlingCost = round2(newTotalHandling);
  existing.totalReturnCost = newReturnCost;
  existing.totalAllCosts = newAllCosts;
  existing.netProfit = newNetProfit;
  existing.marginPercent = newMarginPercent;
  existing.unitsSold = newUnitsSold;
  existing.financialStatus = newNetSales <= 0 ? "refunded" : "partially_refunded";
  existing.lineItems = updatedLineItems;
  if (refundId) {
    existing.processedRefundIds = [...(existing.processedRefundIds || []), refundId];
  }
  existing.source = "webhook";
  existing.lastSyncedAt = new Date();

  await existing.save();
  return existing;
}

/**
 * Resolve start/end Date bounds for day, week, month, year, or custom range.
 */
function getDateRangeBounds({ period = "30d", startDate, endDate }) {
  const now = new Date();
  let start = null;
  let end = new Date(now);
  let bucketGranularity = "day";

  switch (period) {
    case "today": {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      bucketGranularity = "hour";
      break;
    }
    case "yesterday": {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
      start = y;
      end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
      bucketGranularity = "hour";
      break;
    }
    case "week":
    case "7d": {
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      bucketGranularity = "day";
      break;
    }
    case "month":
    case "30d": {
      start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      bucketGranularity = "day";
      break;
    }
    case "90d": {
      start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      bucketGranularity = "day";
      break;
    }
    case "year":
    case "365d": {
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      bucketGranularity = "month";
      break;
    }
    case "custom": {
      if (startDate) start = new Date(startDate);
      if (endDate) {
        end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
      }
      const spanDays = start ? (end - start) / (1000 * 60 * 60 * 24) : 30;
      if (spanDays <= 2) bucketGranularity = "hour";
      else if (spanDays > 120) bucketGranularity = "month";
      else bucketGranularity = "day";
      break;
    }
    case "all":
    default: {
      start = null;
      bucketGranularity = "month";
      break;
    }
  }

  return { start, end, bucketGranularity };
}

function formatBucketKey(date, granularity) {
  const d = new Date(date);
  if (granularity === "hour") {
    return `${String(d.getHours()).padStart(2, "0")}:00`;
  }
  if (granularity === "month") {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  return d.toISOString().slice(0, 10);
}

function getWeekStartDate(date) {
  const d = new Date(date);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = utc.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  utc.setUTCDate(utc.getUTCDate() + diffToMonday);
  return utc;
}

function getPeriodBucketMeta(date) {
  const d = new Date(date || Date.now());
  const dayKey = d.toISOString().slice(0, 10);
  const dayLabel = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const weekStart = getWeekStartDate(d);
  const weekKey = weekStart.toISOString().slice(0, 10);
  const weekLabel = `Week of ${weekStart.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  })}`;

  const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const monthLabel = d.toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
  });

  return { dayKey, dayLabel, weekKey, weekLabel, monthKey, monthLabel };
}

/**
 * Build real-time store profit summary for any time duration.
 */
async function getRealTimeProfitSummary(shop, options = {}) {
  const cleanShop = String(shop || "").trim();
  const { period = "30d", startDate, endDate } = options;
  const { start, end, bucketGranularity } = getDateRangeBounds({
    period,
    startDate,
    endDate,
  });

  const query = { shop: cleanShop };
  if (start || end) {
    query.processedAt = {};
    if (start) query.processedAt.$gte = start;
    if (end) query.processedAt.$lte = end;
  }

  const [rawOrders, profiles, hiddenSettings, profitLeakageSettings] = await Promise.all([
    Order.find(query).sort({ processedAt: -1 }).lean(),
    ProductCostProfile.find({ shop: cleanShop }).lean(),
    HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
    ProfitLeakageSettings.findOne({ shop: cleanShop }).lean(),
  ]);

  const { profileMap, overrideMap } = buildProfileMaps(profiles, hiddenSettings);
  const orders = rawOrders.map((ord) => ({
    ...ord,
    ...computeOrderFinancials(ord, profileMap, overrideMap, hiddenSettings, profitLeakageSettings),
  }));

  let orderCount = 0;
  let cancelledCount = 0;
  let unitsSold = 0;
  let grossSales = 0;
  let totalDiscounts = 0;
  let refundedAmount = 0;
  let netSales = 0;
  let shippingCharged = 0;
  let totalCogs = 0;
  let totalShippingCost = 0;
  let totalPackagingCost = 0;
  let totalHandlingCost = 0;
  let totalCarrierDeficit = 0;
  let totalGatewayFee = 0;
  let totalReturnCost = 0;
  let totalAdSpendAllocated = 0;
  let totalSimDiscount = 0;
  let totalAllCosts = 0;
  let netProfit = 0;
  let missingCostOrders = 0;

  const seriesMap = new Map();
  const dailyBreakdownMap = new Map();
  const weeklyBreakdownMap = new Map();
  const monthlyBreakdownMap = new Map();
  const productMap = new Map();

  const addOrderToPeriodMap = (map, key, label, ord) => {
    const existing = map.get(key) || {
      key,
      label,
      orders: 0,
      unitsSold: 0,
      grossSales: 0,
      netSales: 0,
      totalRevenue: 0,
      totalCosts: 0,
      netProfit: 0,
    };
    existing.orders += 1;
    existing.unitsSold += Number(ord.unitsSold || 0);
    existing.grossSales = round2(existing.grossSales + Number(ord.grossSales || 0));
    existing.netSales = round2(existing.netSales + Number(ord.netSales || 0));
    existing.totalRevenue = round2(
      existing.totalRevenue + Number(ord.netSales || 0) + Number(ord.shippingCharged || 0)
    );
    existing.totalCosts = round2(existing.totalCosts + Number(ord.totalAllCosts || 0));
    existing.netProfit = round2(existing.netProfit + Number(ord.netProfit || 0));
    map.set(key, existing);
  };

  for (const ord of orders) {
    if (ord.isCancelled) {
      cancelledCount += 1;
      continue;
    }
    orderCount += 1;
    unitsSold += Number(ord.unitsSold || 0);
    grossSales += Number(ord.grossSales || 0);
    totalDiscounts += Number(ord.totalDiscounts || 0);
    refundedAmount += Number(ord.refundedAmount || 0);
    netSales += Number(ord.netSales || 0);
    shippingCharged += Number(ord.shippingCharged || 0);
    totalCogs += Number(ord.totalCogs || 0);
    totalShippingCost += Number(ord.totalShippingCost || 0);
    totalPackagingCost += Number(ord.totalPackagingCost || 0);
    totalHandlingCost += Number(ord.totalHandlingCost || 0);
    totalCarrierDeficit += Number(ord.totalCarrierDeficit || 0);
    totalGatewayFee += Number(ord.totalGatewayFee || 0);
    totalReturnCost += Number(ord.totalReturnCost || 0);
    totalAdSpendAllocated += Number(ord.totalAdSpendAllocated || 0);
    totalSimDiscount += Number(ord.totalSimDiscount || 0);
    totalAllCosts += Number(ord.totalAllCosts || 0);
    netProfit += Number(ord.netProfit || 0);
    if (ord.missingCostProfileCount > 0) missingCostOrders += 1;

    // Time-series bucket
    const bKey = formatBucketKey(ord.processedAt, bucketGranularity);
    const bucket = seriesMap.get(bKey) || {
      bucket: bKey,
      orders: 0,
      unitsSold: 0,
      netSales: 0,
      totalCosts: 0,
      netProfit: 0,
    };
    bucket.orders += 1;
    bucket.unitsSold += Number(ord.unitsSold || 0);
    bucket.netSales = round2(bucket.netSales + Number(ord.netSales || 0));
    bucket.totalCosts = round2(bucket.totalCosts + Number(ord.totalAllCosts || 0));
    bucket.netProfit = round2(bucket.netProfit + Number(ord.netProfit || 0));
    seriesMap.set(bKey, bucket);

    const meta = getPeriodBucketMeta(ord.processedAt || ord.createdAtShopify || Date.now());
    addOrderToPeriodMap(dailyBreakdownMap, meta.dayKey, meta.dayLabel, ord);
    addOrderToPeriodMap(weeklyBreakdownMap, meta.weekKey, meta.weekLabel, ord);
    addOrderToPeriodMap(monthlyBreakdownMap, meta.monthKey, meta.monthLabel, ord);

    // Per-product breakdown
    for (const li of ord.lineItems || []) {
      const pKey = `${li.productId || li.title}::${li.variantId || ""}`;
      const prod = productMap.get(pKey) || {
        productId: li.productId,
        variantId: li.variantId,
        title: li.title,
        variantTitle: li.variantTitle,
        sku: li.sku,
        unitsSold: 0,
        grossSales: 0,
        discounts: 0,
        refundedAmount: 0,
        netSales: 0,
        gatewayFee: 0,
        adSpend: 0,
        returnLoss: 0,
        totalCost: 0,
        netProfit: 0,
        hasCostProfile: li.hasCostProfile,
      };
      prod.unitsSold += Number(li.netQuantity || 0);
      prod.grossSales = round2(prod.grossSales + Number(li.lineGrossSales || 0));
      prod.discounts = round2(prod.discounts + Number(li.lineDiscount || 0));
      prod.refundedAmount = round2(
        prod.refundedAmount + Number(li.lineRefundedAmount || 0)
      );
      prod.netSales = round2(prod.netSales + Number(li.lineNetSales || 0));
      prod.gatewayFee = round2(prod.gatewayFee + Number(li.lineGatewayFee || 0));
      prod.adSpend = round2(prod.adSpend + Number(li.lineAdSpend || 0));
      prod.returnLoss = round2(prod.returnLoss + Number(li.lineReturnLoss || 0));
      prod.totalCost = round2(prod.totalCost + Number(li.lineTotalCost || 0));
      prod.netProfit = round2(prod.netProfit + Number(li.lineNetProfit || 0));
      if (li.hasCostProfile) prod.hasCostProfile = true;
      productMap.set(pKey, prod);
    }
  }

  const totalRevenueWithShipping = round2(netSales + shippingCharged);
  const marginPercent =
    totalRevenueWithShipping > 0
      ? round1((netProfit / totalRevenueWithShipping) * 100)
      : 0;

  const finalizePeriodBreakdown = (map) =>
    Array.from(map.values())
      .map((b) => ({
        ...b,
        avgUnitPrice: b.unitsSold > 0 ? round2(b.netSales / b.unitsSold) : 0,
        marginPercent: b.totalRevenue > 0 ? round1((b.netProfit / b.totalRevenue) * 100) : 0,
      }))
      .sort((a, b) => b.key.localeCompare(a.key));

  const timeSeries = Array.from(seriesMap.values()).sort((a, b) =>
    a.bucket.localeCompare(b.bucket)
  );

  const productBreakdown = Array.from(productMap.values())
    .map((p) => ({
      ...p,
      avgSellingPrice: p.unitsSold > 0 ? round2(p.netSales / p.unitsSold) : 0,
      unitNetProfit: p.unitsSold > 0 ? round2(p.netProfit / p.unitsSold) : 0,
      marginPercent: p.netSales > 0 ? round1((p.netProfit / p.netSales) * 100) : 0,
    }))
    .sort((a, b) => b.netProfit - a.netProfit);

  const totalOrderDocsInStore = await Order.countDocuments({ shop: cleanShop });

  return {
    period,
    granularity: bucketGranularity,
    startDate: start ? start.toISOString() : null,
    endDate: end ? end.toISOString() : null,
    totalSyncedOrdersInStore: totalOrderDocsInStore,
    summary: {
      orderCount,
      cancelledCount,
      unitsSold,
      grossSales: round2(grossSales),
      totalDiscounts: round2(totalDiscounts),
      refundedAmount: round2(refundedAmount),
      netSales: round2(netSales),
      shippingCharged: round2(shippingCharged),
      totalRevenueWithShipping,
      totalCogs: round2(totalCogs),
      totalShippingCost: round2(totalShippingCost),
      totalPackagingCost: round2(totalPackagingCost),
      totalHandlingCost: round2(totalHandlingCost),
      totalCarrierDeficit: round2(totalCarrierDeficit),
      totalGatewayFee: round2(totalGatewayFee),
      totalReturnCost: round2(totalReturnCost),
      totalAdSpendAllocated: round2(totalAdSpendAllocated),
      totalSimDiscount: round2(totalSimDiscount),
      totalAllCosts: round2(totalAllCosts),
      netProfit: round2(netProfit),
      marginPercent,
      avgOrderValue: orderCount > 0 ? round2(netSales / orderCount) : 0,
      avgProfitPerOrder: orderCount > 0 ? round2(netProfit / orderCount) : 0,
      missingCostOrders,
    },
    timeSeries,
    breakdowns: {
      daily: finalizePeriodBreakdown(dailyBreakdownMap),
      weekly: finalizePeriodBreakdown(weeklyBreakdownMap),
      monthly: finalizePeriodBreakdown(monthlyBreakdownMap),
    },
    productBreakdown,
    recentOrders: orders.slice(0, 20).map((o) => ({
      shopifyOrderId: o.shopifyOrderId,
      orderName: o.orderName,
      processedAt: o.processedAt,
      financialStatus: o.financialStatus,
      isCancelled: o.isCancelled,
      unitsSold: o.unitsSold,
      netSales: o.netSales,
      totalAllCosts: o.totalAllCosts,
      netProfit: o.netProfit,
      marginPercent: o.marginPercent,
      currency: o.currency,
    })),
  };
}

/**
 * Build day-to-day, month-wise, and year-wise profit & margin breakdown
 * for a single product across all synced orders.
 */
async function getProductOrderHistory(shop, { productId, variantId = "", title = "" } = {}) {
  const cleanShop = String(shop || "").trim();
  const targetPid = normalizeId(productId);
  const targetVid = normalizeId(variantId);

  const [rawOrders, profiles, hiddenSettings] = await Promise.all([
    Order.find({ shop: cleanShop, isCancelled: { $ne: true } })
      .sort({ processedAt: -1 })
      .lean(),
    ProductCostProfile.find({ shop: cleanShop }).lean(),
    HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
  ]);

  const { profileMap, overrideMap } = buildProfileMaps(profiles, hiddenSettings);

  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();
  const yearlyMap = new Map();

  const orderIdsAll = new Set();
  let unitsSold = 0;
  let netSales = 0;
  let totalCost = 0;
  let netProfit = 0;
  let cogs = 0;
  let shipping = 0;
  let gatewayFee = 0;
  let ads = 0;
  let simDiscount = 0;
  let returnLoss = 0;
  let resolvedTitle = title || "Product";
  let resolvedSku = "";

  const addToBucket = (map, key, label, li, orderId) => {
    const existing = map.get(key) || {
      key,
      label,
      orderIds: new Set(),
      unitsSold: 0,
      netSales: 0,
      totalCost: 0,
      netProfit: 0,
    };
    existing.orderIds.add(orderId);
    existing.unitsSold += Number(li.netQuantity || 0);
    existing.netSales = round2(existing.netSales + Number(li.lineNetSales || 0));
    existing.totalCost = round2(existing.totalCost + Number(li.lineTotalCost || 0));
    existing.netProfit = round2(existing.netProfit + Number(li.lineNetProfit || 0));
    map.set(key, existing);
  };

  for (const ord of rawOrders) {
    const computed = computeOrderFinancials(ord, profileMap, overrideMap, hiddenSettings);
    const matchingLines = (computed.lineItems || []).filter((li) => {
      const pid = normalizeId(li.productId);
      const vid = normalizeId(li.variantId);
      if (targetPid) {
        if (pid !== targetPid) return false;
        if (targetVid && vid && vid !== targetVid) return false;
        return true;
      }
      return title && li.title === title;
    });

    if (matchingLines.length === 0) continue;

    const d = new Date(ord.processedAt || ord.createdAtShopify || Date.now());
    const { dayKey, dayLabel, weekKey, weekLabel, monthKey, monthLabel } = getPeriodBucketMeta(d);
    const yearKey = String(d.getFullYear());
    const orderId = ord.shopifyOrderId || String(ord._id);

    for (const li of matchingLines) {
      if (li.title) resolvedTitle = li.title;
      if (li.sku && !resolvedSku) resolvedSku = li.sku;

      orderIdsAll.add(orderId);
      unitsSold += Number(li.netQuantity || 0);
      netSales = round2(netSales + Number(li.lineNetSales || 0));
      totalCost = round2(totalCost + Number(li.lineTotalCost || 0));
      netProfit = round2(netProfit + Number(li.lineNetProfit || 0));
      cogs = round2(cogs + Number(li.unitCogs || 0) * Number(li.netQuantity || 0));
      shipping = round2(shipping + Number(li.unitShippingCost || 0) * Number(li.netQuantity || 0));
      gatewayFee = round2(gatewayFee + Number(li.lineGatewayFee || 0));
      ads = round2(ads + Number(li.lineAdSpend || 0));
      returnLoss = round2(returnLoss + Number(li.lineReturnLoss || 0));

      const lineDirectCosts =
        Number(li.unitCogs || 0) * Number(li.netQuantity || 0) +
        Number(li.unitShippingCost || 0) * Number(li.netQuantity || 0) +
        Number(li.lineGatewayFee || 0) +
        Number(li.lineAdSpend || 0) +
        Number(li.lineReturnLoss || 0);
      const lineSimDisc = Math.max(0, round2(Number(li.lineTotalCost || 0) - lineDirectCosts));
      simDiscount = round2(simDiscount + lineSimDisc);

      addToBucket(dailyMap, dayKey, dayLabel, li, orderId);
      addToBucket(weeklyMap, weekKey, weekLabel, li, orderId);
      addToBucket(monthlyMap, monthKey, monthLabel, li, orderId);
      addToBucket(yearlyMap, yearKey, yearKey, li, orderId);
    }
  }

  const finalizeBuckets = (map) =>
    Array.from(map.values())
      .map((b) => ({
        key: b.key,
        label: b.label,
        orders: b.orderIds.size,
        unitsSold: b.unitsSold,
        netSales: b.netSales,
        totalCost: b.totalCost,
        netProfit: b.netProfit,
        marginPercent: b.netSales > 0 ? round1((b.netProfit / b.netSales) * 100) : 0,
      }))
      .sort((a, b) => b.key.localeCompare(a.key));

  return {
    product: {
      productId: targetPid,
      variantId: targetVid,
      title: resolvedTitle,
      sku: resolvedSku,
    },
    summary: {
      orders: orderIdsAll.size,
      unitsSold,
      avgSellingPrice: unitsSold > 0 ? round2(netSales / unitsSold) : 0,
      netSales,
      totalCost,
      netProfit,
      marginPercent: netSales > 0 ? round1((netProfit / netSales) * 100) : 0,
      cogs,
      shipping,
      gatewayFee,
      ads,
      simDiscount,
      returnLoss,
    },
    daily: finalizeBuckets(dailyMap),
    weekly: finalizeBuckets(weeklyMap),
    monthly: finalizeBuckets(monthlyMap),
    yearly: finalizeBuckets(yearlyMap),
  };
}

module.exports = {
  computeAndUpsertOrder,
  syncOrdersBatch,
  applyRefundWebhook,
  recalculateOrdersForShop,
  getRealTimeProfitSummary,
  getProductOrderHistory,
};
