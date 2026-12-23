const express = require("express");
const asyncHandler = require("../middleware/asyncHandler");
const { sendSuccess } = require("../utils/apiResponse");
const AppError = require("../utils/AppError");
const { purgeShopData } = require("../services/shopCleanupService");

const router = express.Router();

/**
 * POST /api/shops/cleanup
 * Purges all MongoDB records for a shop (used by app/uninstalled and shop/redact).
 */
router.post(
  "/cleanup",
  asyncHandler(async (req, res) => {
    const shop = req.body?.shop || req.query?.shop;
    if (!shop) {
      throw new AppError("shop is required", 400);
    }
    const result = await purgeShopData(shop);
    return sendSuccess(res, result, "Shop data purged successfully");
  })
);

/**
 * DELETE /api/shops/:shop
 * Purges all MongoDB records for the specified shop.
 */
router.delete(
  "/:shop",
  asyncHandler(async (req, res) => {
    const { shop } = req.params;
    if (!shop) {
      throw new AppError("shop parameter is required", 400);
    }
    const result = await purgeShopData(shop);
    return sendSuccess(res, result, "Shop data purged successfully");
  })
);

module.exports = router;
