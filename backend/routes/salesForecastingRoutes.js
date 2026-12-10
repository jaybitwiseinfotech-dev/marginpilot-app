const express = require("express");
const router = express.Router();
const { getForecast } = require("../controllers/salesForecastingController");

// GET /api/sales-forecasting?shop=...&horizon=30&scenario=expected
router.get("/", getForecast);

module.exports = router;
