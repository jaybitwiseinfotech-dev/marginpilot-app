const express = require("express");
const router = express.Router();
const rankingController = require("../controllers/profitabilityRankingController");

router.get("/", rankingController.getProfitabilityRanking);
router.get("/summary", rankingController.getRankingSummary);
router.post("/export", rankingController.exportRankingReport);

module.exports = router;
