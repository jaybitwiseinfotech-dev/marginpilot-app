const express = require("express");
const router = express.Router();
const {
  getBusinessRecommendations,
  getRecommendationStates,
  updateRecommendationState,
} = require("../controllers/businessRecommendationsController");

// GET /api/business-recommendations - Get synthesized AI business recommendations
router.get("/", getBusinessRecommendations);

// GET /api/business-recommendations/states - Get persisted done/dismissed states
router.get("/states", getRecommendationStates);

// POST /api/business-recommendations/states - Persist or clear done/dismissed state
router.post("/states", updateRecommendationState);

module.exports = router;
