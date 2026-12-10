const express = require("express");
const router = express.Router();
const {
  getDashboard,
  computeDashboard,
  getActivityFeed,
  createActivityEvent,
} = require("../controllers/dashboardController");

// GET /api/dashboard - Dashboard summary from MongoDB models
router.get("/", getDashboard);

// POST /api/dashboard - Dashboard summary merged with live Shopify catalog
router.post("/", computeDashboard);

// GET /api/dashboard/activity - Recent app activity feed
router.get("/activity", getActivityFeed);

// POST /api/dashboard/activity - Log an app activity event
router.post("/activity", createActivityEvent);

module.exports = router;
