const mongoose = require("mongoose");

const SaleProductItemSchema = new mongoose.Schema(
  {
    productId: { type: String, required: true },
    variantId: { type: String, default: "" },
    title: { type: String, default: "Product" },
    sku: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    originalPrice: { type: Number, default: 0 },
    unitCost: { type: Number, default: 0 },
  },
  { _id: false }
);

const SaleCampaignSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["merchant", "competitor"],
      default: "merchant",
      index: true,
    },
    saleName: {
      type: String,
      required: true,
    },
    competitorStoreName: {
      type: String,
      default: "",
    },
    discountPercent: {
      type: Number,
      required: true,
      default: 0,
    },
    startDate: { type: String, required: true },
    startTime: { type: String, default: "00:00" },
    endDate: { type: String, required: true },
    endTime: { type: String, default: "23:59" },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    shopifyDiscountId: {
      type: String,
      default: "",
    },
    selectedProducts: {
      type: [SaleProductItemSchema],
      default: [],
    },
    // Manual fields for Competitor Store Sale
    manualUnitsSold: { type: Number, default: 0 },
    manualRevenue: { type: Number, default: 0 },
    manualTotalCost: { type: Number, default: 0 },
    manualNetProfit: { type: Number, default: 0 },
    manualMarginPercent: { type: Number, default: 0 },
    // Storefront variant price snapshots & sync state
    variantSnapshots: [
      {
        productId: { type: String, required: true },
        variantId: { type: String, required: true },
        originalPrice: { type: String, required: true },
        originalCompareAtPrice: { type: String, default: null },
        salePrice: { type: String, required: true },
      },
    ],
    priceApplied: { type: Boolean, default: false },
    priceRestored: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

SaleCampaignSchema.index({ shop: 1, type: 1, createdAt: -1 });

module.exports = mongoose.model("SaleCampaign", SaleCampaignSchema);
