const express = require("express");
const router = express.Router();
const { getProfitReport } = require("../controllers/profitReportsController");

// GET /api/profit-reports - Get compiled automated profit report for cadence
router.get("/", getProfitReport);

module.exports = router;
