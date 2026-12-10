const express = require("express");
const router = express.Router();
const hiddenCostController = require("../controllers/hiddenCostController");

// Store-wide summary & product vulnerability audit
router.get("/summary", hiddenCostController.getHiddenCostSummary);

// Single SKU simulation audit
router.post("/audit", hiddenCostController.auditSKU);

// Store-wide settings save
router.post("/settings", hiddenCostController.saveSettings);

// SKU-level fee override
router.post("/sku-override", hiddenCostController.saveSkuOverride);
router.delete("/sku-override", hiddenCostController.deleteSkuOverride);
router.post("/sku-override/delete", hiddenCostController.deleteSkuOverride);

module.exports = router;
