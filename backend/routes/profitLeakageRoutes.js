const express = require("express");
const router = express.Router();
const profitLeakageController = require("../controllers/profitLeakageController");

// Audit and list products with leakage metrics
router.get("/products", profitLeakageController.getLeakageProducts);

// Store-wide leakage KPI summary
router.get("/summary", profitLeakageController.getLeakageSummary);

// Simulate plug & margin recovery
router.post("/simulate-plug", profitLeakageController.simulatePlug);

module.exports = router;
