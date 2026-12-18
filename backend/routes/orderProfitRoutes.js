const express = require("express");
const router = express.Router();
const {
  handleOrderWebhook,
  syncOrders,
  getProfitSummary,
  listOrders,
  getProductHistory,
} = require("../controllers/orderProfitController");

router.post("/webhook", handleOrderWebhook);
router.post("/sync", syncOrders);
router.get("/profit-summary", getProfitSummary);
router.get("/product-history", getProductHistory);
router.get("/", listOrders);

module.exports = router;
