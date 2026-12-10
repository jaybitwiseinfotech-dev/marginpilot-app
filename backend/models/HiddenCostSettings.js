const mongoose = require("mongoose");

const HiddenCostSettingsSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // Packaging & Material Defaults
    defaultPackagingCost: {
      type: Number,
      default: 1.80, // Average cost of box, poly mailer, tape, packing paper, flyer insert
    },
    defaultHandlingLabor: {
      type: Number,
      default: 1.20, // Fulfillment packing & labeling labor overhead per unit
    },
    // Shipping Gap / Deficit
    defaultCarrierDeficit: {
      type: Number,
      default: 2.50, // Gap between actual carrier cost and what customer paid (subsidized free shipping)
    },
    // Payment Gateway & Processor Fees
    defaultGatewayRate: {
      type: Number,
      default: 0.029, // 2.9%
    },
    defaultGatewayFixed: {
      type: Number,
      default: 0.30, // $0.30
    },
    // Returns & Restocking Drains
    defaultReturnRate: {
      type: Number,
      default: 0.06, // 6% industry average
    },
    defaultReturnProcessingCost: {
      type: Number,
      default: 14.50, // Return shipping label + inspection labor + lost packaging
    },
    // Selected Time Duration from Hidden Cost Detector (24h, 7d, 30d, 90d, all)
    merchantTimingRange: {
      type: String,
      default: "30d",
    },
    competitorTimingRange: {
      type: String,
      default: "30d",
    },
    // Custom SKU Overrides
    skuOverrides: [
      {
        productId: { type: String, required: true },
        variantId: { type: String, default: "" },
        sku: { type: String, default: "" },
        packagingCost: { type: Number, default: 0 },
        handlingLabor: { type: Number, default: 0 },
        carrierDeficit: { type: Number, default: 0 },
        gatewayRate: { type: Number, default: 0.029 },
        gatewayFixed: { type: Number, default: 0.30 },
        returnRate: { type: Number, default: 0.05 },
        returnCost: { type: Number, default: 0 },
        notes: { type: String, default: "" },
      },
    ],
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("HiddenCostSettings", HiddenCostSettingsSchema);
