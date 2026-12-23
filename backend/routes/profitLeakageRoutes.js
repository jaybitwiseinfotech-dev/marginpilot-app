const express = require("express");
const router = express.Router();
const profitLeakageController = require("../controllers/profitLeakageController");

// Audit and list products with leakage metrics
router.get("/products", profitLeakageController.getLeakageProducts);

// Store-wide leakage KPI summary
router.get("/summary", profitLeakageController.getLeakageSummary);

// Simulate plug & margin recovery
router.post("/simulate-plug", profitLeakageController.simulatePlug);

// Saved Manual Leakage Input Simulator settings
router.get("/settings", profitLeakageController.getLeakageSettings);
router.post("/settings", profitLeakageController.saveLeakageSettings);
router.delete("/settings", profitLeakageController.clearLeakageSettings);

module.exports = router;
