const mongoose = require("mongoose");

const PricingStrategySettingsSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // Store-wide Target Margin Goal (e.g. 25%)
    defaultTargetMarginPercent: {
      type: Number,
      default: 25.0,
    },
    // Minimum Acceptable Margin Floor (e.g. 15%)
    minimumMarginFloorPercent: {
      type: Number,
      default: 15.0,
    },
    // Price Rounding Strategy: "99" ($X.99), "95" ($X.95), "round" (integer), "exact"
    roundingStrategy: {
      type: String,
      enum: ["99", "95", "round", "exact"],
      default: "99",
    },
    // Competitor Price Ceiling Tolerance (% above competitor before flagging risk)
    maxCompetitorPremiumPercent: {
      type: Number,
      default: 10.0,
    },
    // SKU-level target margin overrides
    skuOverrides: [
      {
        productId: { type: String, required: true },
        variantId: { type: String, default: "" },
        sku: { type: String, default: "" },
        targetMarginPercent: { type: Number, default: 25.0 },
        customCompetitorPrice: { type: Number, default: null },
        notes: { type: String, default: "" },
      },
    ],
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("PricingStrategySettings", PricingStrategySettingsSchema);
