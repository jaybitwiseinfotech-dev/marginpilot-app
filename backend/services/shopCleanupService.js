const Order = require("../models/Order");
const StoreSettings = require("../models/StoreSettings");
const ProductCostProfile = require("../models/ProductCostProfile");
const SaleCampaign = require("../models/SaleCampaign");
const CompetitorTracker = require("../models/CompetitorTracker");
const HiddenCostSettings = require("../models/HiddenCostSettings");
const PricingStrategySettings = require("../models/PricingStrategySettings");
const AppActivity = require("../models/AppActivity");
const BusinessRecommendationState = require("../models/BusinessRecommendationState");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");

/**
 * Permanently deletes all MongoDB records belonging to a Shopify store.
 * Called on app/uninstalled and GDPR shop/redact webhooks.
 */
async function purgeShopData(shop) {
  const cleanShop = String(shop || "").trim().toLowerCase();
  if (!cleanShop) {
    throw new Error("shop is required for cleanup");
  }

  const filter = { shop: cleanShop };

  const [
    orders,
    storeSettings,
    productCostProfiles,
    saleCampaigns,
    competitorTrackers,
    hiddenCostSettings,
    pricingStrategySettings,
    appActivities,
    businessRecommendations,
    profitLeakageSettings,
  ] = await Promise.all([
    Order.deleteMany(filter),
    StoreSettings.deleteMany(filter),
    ProductCostProfile.deleteMany(filter),
    SaleCampaign.deleteMany(filter),
    CompetitorTracker.deleteMany(filter),
    HiddenCostSettings.deleteMany(filter),
    PricingStrategySettings.deleteMany(filter),
    AppActivity.deleteMany(filter),
    BusinessRecommendationState.deleteMany(filter),
    ProfitLeakageSettings.deleteMany(filter),
  ]);

  return {
    shop: cleanShop,
    deleted: {
      orders: orders.deletedCount || 0,
      storeSettings: storeSettings.deletedCount || 0,
      productCostProfiles: productCostProfiles.deletedCount || 0,
      saleCampaigns: saleCampaigns.deletedCount || 0,
      competitorTrackers: competitorTrackers.deletedCount || 0,
      hiddenCostSettings: hiddenCostSettings.deletedCount || 0,
      pricingStrategySettings: pricingStrategySettings.deletedCount || 0,
      appActivities: appActivities.deletedCount || 0,
      businessRecommendations: businessRecommendations.deletedCount || 0,
      profitLeakageSettings: profitLeakageSettings.deletedCount || 0,
    },
  };
}

module.exports = {
  purgeShopData,
};
