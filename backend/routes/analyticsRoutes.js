const express = require("express");
const router = express.Router();
const {
  getAnalytics,
  computeAnalyticsFromCatalog,
} = require("../controllers/analyticsController");

// GET /api/analytics - Store analytics from MongoDB profiles (or demo fallback)
router.get("/", getAnalytics);

// POST /api/analytics - Compute analytics from live merged Shopify + MongoDB catalog
router.post("/", computeAnalyticsFromCatalog);

module.exports = router;
