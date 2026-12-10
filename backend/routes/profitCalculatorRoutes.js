const express = require("express");
const router = express.Router();
const profitController = require("../controllers/profitCalculatorController");
const { requireShop } = require("../middleware/shopContext");

// Simulator calculation on the fly
router.post("/simulate", profitController.simulateProfit);

// Products profit list
router.get("/products", requireShop, profitController.getProductsProfit);

// Store profit summary KPI
router.get("/summary", requireShop, profitController.getProfitSummary);

// Save/update product cost profile
router.post("/product-cost", requireShop, profitController.saveProductCost);

// Delete product cost profile or competitor benchmark
router.delete("/product-cost", requireShop, profitController.deleteProductCost);
router.post("/product-cost/delete", requireShop, profitController.deleteProductCost);

// Seed sample data for testing/onboarding
router.post("/seed", requireShop, profitController.seedSampleProducts);

module.exports = router;

