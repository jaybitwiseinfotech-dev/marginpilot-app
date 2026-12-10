const express = require("express");
const router = express.Router();
const pricingController = require("../controllers/pricingAdvisorController");

router.get("/summary", pricingController.getPricingSummary);
router.post("/simulate", pricingController.simulatePrice);
router.post("/settings", pricingController.saveSettings);
router.post("/sku-override", pricingController.saveSkuOverride);
router.post("/apply-price", pricingController.applyPriceToProfile);

module.exports = router;

