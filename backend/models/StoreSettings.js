const mongoose = require("mongoose");

const StoreSettingsSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    defaultShippingCost: {
      type: Number,
      default: 5.0,
    },
    defaultPaymentGatewayRate: {
      type: Number,
      default: 0.029,
    },
    defaultPaymentGatewayFixed: {
      type: Number,
      default: 0.30,
    },
    defaultReturnRate: {
      type: Number,
      default: 0.05,
    },
    targetMarginPercent: {
      type: Number,
      default: 25.0,
    },
    currency: {
      type: String,
      default: "USD",
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("StoreSettings", StoreSettingsSchema);
