const express = require("express");
const router = express.Router();
const { getInventoryProfitAnalysis } = require("../controllers/inventoryProfitController");

// GET /api/inventory-profit - Get inventory profit intelligence & trapped capital metrics
router.get("/", getInventoryProfitAnalysis);

module.exports = router;
