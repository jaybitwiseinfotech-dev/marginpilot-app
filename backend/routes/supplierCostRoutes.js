const express = require("express");
const router = express.Router();
const {
  getSupplierCosts,
  updateProductSupplierCost,
  applyBulkSupplierCostUpdates,
} = require("../controllers/supplierCostController");

// GET /api/supplier-costs - Get catalog supplier cost analysis & metrics
router.get("/", getSupplierCosts);

// POST /api/supplier-costs/update - Update supplier cost and log audit entry
router.post("/update", updateProductSupplierCost);

// POST /api/supplier-costs/apply-bulk - Persist supplier cost updates across all/selected products
router.post("/apply-bulk", applyBulkSupplierCostUpdates);

module.exports = router;
