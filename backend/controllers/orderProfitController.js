const Order = require("../models/Order");
const {
  computeAndUpsertOrder,
  syncOrdersBatch,
  applyRefundWebhook,
  getRealTimeProfitSummary,
  getProductOrderHistory,
} = require("../services/orderProfitService");

/**
 * POST /api/orders/webhook
 * Receives real-time order or refund webhook payloads from the Shopify app server.
 */
async function handleOrderWebhook(req, res, next) {
  try {
    const { shop, topic, payload } = req.body || {};
    if (!shop || !payload) {
      return res.status(400).json({ error: "shop and payload are required" });
    }

    const cleanTopic = String(topic || "").toLowerCase();
    let orderDoc = null;

    if (cleanTopic.includes("refund")) {
      orderDoc = await applyRefundWebhook(shop, payload);
    } else {
      orderDoc = await computeAndUpsertOrder(shop, payload, "webhook");
    }

    return res.json({
      ok: true,
      topic: cleanTopic,
      orderId: orderDoc?.shopifyOrderId || null,
      netProfit: orderDoc?.netProfit ?? null,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orders/sync
 * Syncs a batch of historical orders fetched via Shopify Admin GraphQL.
 */
async function syncOrders(req, res, next) {
  try {
    const { shop, orders } = req.body || {};
    if (!shop) {
      return res.status(400).json({ error: "shop is required" });
    }

    const result = await syncOrdersBatch(shop, orders || [], "sync");
    return res.json({
      ok: true,
      syncedCount: result.syncedCount,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orders/profit-summary?shop=...&period=today|7d|30d|90d|year|custom|all&startDate=...&endDate=...
 */
async function getProfitSummary(req, res, next) {
  try {
    const shop = String(req.query.shop || "").trim();
    if (!shop) {
      return res.status(400).json({ error: "shop query parameter is required" });
    }

    const period = String(req.query.period || "30d").trim();
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;

    const data = await getRealTimeProfitSummary(shop, {
      period,
      startDate,
      endDate,
    });

    return res.json({ ok: true, ...data });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orders?shop=...&limit=50&page=1
 */
async function listOrders(req, res, next) {
  try {
    const shop = String(req.query.shop || "").trim();
    if (!shop) {
      return res.status(400).json({ error: "shop query parameter is required" });
    }

    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const page = Math.max(1, Number(req.query.page || 1));
    const skip = (page - 1) * limit;

    const [orders, total] = await Promise.all([
      Order.find({ shop })
        .sort({ processedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Order.countDocuments({ shop }),
    ]);

    return res.json({
      ok: true,
      orders,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orders/product-history?shop=...&productId=...&variantId=...&title=...
 */
async function getProductHistory(req, res, next) {
  try {
    const shop = String(req.query.shop || "").trim();
    if (!shop) {
      return res.status(400).json({ error: "shop query parameter is required" });
    }
    const productId = String(req.query.productId || "").trim();
    const variantId = String(req.query.variantId || "").trim();
    const title = String(req.query.title || "").trim();

    const data = await getProductOrderHistory(shop, {
      productId,
      variantId,
      title,
    });
    return res.json({ ok: true, ...data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  handleOrderWebhook,
  syncOrders,
  getProfitSummary,
  listOrders,
  getProductHistory,
};
