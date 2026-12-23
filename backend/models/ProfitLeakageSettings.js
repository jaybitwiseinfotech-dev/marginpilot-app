const mongoose = require("mongoose");

const ProfitLeakageSettingsSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // Map of itemKey ("ALL", variantId, or productId) -> { discountPercent, gatewayFee, returnLoss }
    merchantOverrides: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    // Map of itemKey ("ALL" or comp-...) -> { discountPercent, gatewayFee, returnLoss }
    competitorOverrides: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("ProfitLeakageSettings", ProfitLeakageSettingsSchema);
