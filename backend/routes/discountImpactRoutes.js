const express = require("express");
const router = express.Router();
const { getDiscountAnalysis, simulateSingleProductDiscount } = require("../controllers/discountImpactController");

router.get("/", getDiscountAnalysis);
router.post("/simulate", simulateSingleProductDiscount);

module.exports = router;
