const { getSalesForecast } = require("../services/salesForecastingService");

async function getForecast(req, res) {
  try {
    const shop = req.query.shop || "demo.myshopify.com";
    const horizonDays = parseInt(req.query.horizon, 10) || 30;
    const scenario = req.query.scenario || "expected";

    const result = await getSalesForecast(shop, horizonDays, scenario);
    return res.status(200).json(result);
  } catch (error) {
    console.error("Error in getForecast controller:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to calculate sales forecast",
      details: error.message,
    });
  }
}

module.exports = {
  getForecast,
};
