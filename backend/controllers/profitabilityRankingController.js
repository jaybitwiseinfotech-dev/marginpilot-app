const ProductCostProfile = require("../models/ProductCostProfile");
const { rankProducts } = require("../services/profitabilityRankingService");

/**
 * GET /api/profitability-ranking
 * Retrieves full product profitability rankings and catalog summary for a store.
 */
exports.getProfitabilityRanking = async (req, res) => {
  try {
    const { shop, sortBy = "profit_desc", tier = "ALL", search = "", minMargin, maxMargin } = req.query;

    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop query parameter is required" });
    }

    // Fetch stored cost profiles from MongoDB
    const storedProducts = await ProductCostProfile.find({ shop });

    const rankingData = rankProducts(storedProducts, {
      sortBy,
      tierFilter: tier,
      search,
      minMargin,
      maxMargin,
    });

    return res.status(200).json({
      success: true,
      data: rankingData,
    });
  } catch (error) {
    console.error("[ProfitabilityRankingController] Error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/profitability-ranking/summary
 * Retrieves high-level KPI metrics for the store's profitability ranking
 */
exports.getRankingSummary = async (req, res) => {
  try {
    const { shop } = req.query;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop query parameter is required" });
    }

    const storedProducts = await ProductCostProfile.find({ shop });
    const rankingData = rankProducts(storedProducts);

    return res.status(200).json({
      success: true,
      data: rankingData.summary,
    });
  } catch (error) {
    console.error("[ProfitabilityRankingController] Summary error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/profitability-ranking/export
 * Exports ranking data in JSON / CSV format for merchants
 */
exports.exportRankingReport = async (req, res) => {
  try {
    const { shop } = req.body;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop is required in request body" });
    }

    const storedProducts = await ProductCostProfile.find({ shop });
    const rankingData = rankProducts(storedProducts);

    // Return structured report
    return res.status(200).json({
      success: true,
      exportDate: new Date().toISOString(),
      shop,
      summary: rankingData.summary,
      rankings: rankingData.rankings,
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};
