const competitorService = require("../services/competitorIntelligenceService");
const CompetitorTracker = require("../models/CompetitorTracker");
const asyncHandler = require("../middleware/asyncHandler");
const AppError = require("../utils/AppError");
const { sendSuccess } = require("../utils/apiResponse");

/**
 * GET /api/competitor-intelligence/summary
 */
exports.getSummary = asyncHandler(async (req, res) => {
  const data = await competitorService.getSummary(req.shop);
  return sendSuccess(res, data);
});

/**
 * POST /api/competitor-intelligence/sync
 */
exports.syncProducts = asyncHandler(async (req, res) => {
  const synced = await competitorService.syncFromSavedProfiles(req.shop);
  return sendSuccess(res, undefined, {
    count: synced.length,
    message: "Synced products successfully",
  });
});

/**
 * POST /api/competitor-intelligence/competitor
 * Body: { shop, productId, competitor: { id, name, url, price, shipping, inStock } }
 */
exports.saveCompetitor = asyncHandler(async (req, res) => {
  const { productId, competitor } = req.body;
  if (!productId || !competitor || !competitor.name || competitor.price === undefined) {
    throw new AppError("productId, competitor name, and price are required.", 400);
  }

  const updated = await competitorService.saveCompetitor(req.shop, productId, competitor);
  return sendSuccess(res, updated, { message: "Competitor saved successfully" });
});

/**
 * DELETE /api/competitor-intelligence/competitor
 * Query or Body: { shop, productId, competitorId }
 */
exports.deleteCompetitor = asyncHandler(async (req, res) => {
  const productId = req.body?.productId || req.query?.productId;
  const competitorId = req.body?.competitorId || req.query?.competitorId;

  if (!productId || !competitorId) {
    throw new AppError("productId and competitorId are required.", 400);
  }

  const updated = await competitorService.removeCompetitor(req.shop, productId, competitorId);
  return sendSuccess(res, updated, { message: "Competitor removed successfully" });
});

/**
 * POST /api/competitor-intelligence/notes
 * Body: { shop, productId, notes }
 */
exports.updateNotes = asyncHandler(async (req, res) => {
  const { productId, notes } = req.body;
  const tracker = await CompetitorTracker.findOneAndUpdate(
    { shop: req.shop, productId },
    { notes: notes || "" },
    { new: true }
  );
  return sendSuccess(res, tracker);
});

