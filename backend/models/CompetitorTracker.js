const mongoose = require("mongoose");

const CompetitorItemSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  url: {
    type: String,
    default: "",
    trim: true,
  },
  price: {
    type: Number,
    required: true,
    min: 0,
  },
  shipping: {
    type: Number,
    default: 0,
    min: 0,
  },
  inStock: {
    type: Boolean,
    default: true,
  },
  isSample: {
    type: Boolean,
    default: undefined,
  },
  lastChecked: {
    type: Date,
    default: Date.now,
  },
});

const PriceHistorySchema = new mongoose.Schema({
  date: {
    type: Date,
    default: Date.now,
  },
  competitorName: {
    type: String,
    required: true,
  },
  oldPrice: {
    type: Number,
    required: true,
  },
  newPrice: {
    type: Number,
    required: true,
  },
  changeAmount: {
    type: Number,
    required: true,
  },
  changeType: {
    type: String,
    enum: ["drop", "increase"],
    required: true,
  },
});

const CompetitorTrackerSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      index: true,
    },
    productId: {
      type: String,
      required: true,
      index: true,
    },
    variantId: {
      type: String,
      default: "",
    },
    sku: {
      type: String,
      default: "",
    },
    title: {
      type: String,
      required: true,
    },
    imageUrl: {
      type: String,
      default: "",
    },
    myPrice: {
      type: Number,
      required: true,
      default: 0,
    },
    cogs: {
      type: Number,
      default: 0,
    },
    totalCost: {
      type: Number,
      default: 0,
    },
    netProfit: {
      type: Number,
      default: 0,
    },
    marginPercent: {
      type: Number,
      default: 0,
    },
    competitors: [CompetitorItemSchema],
    priceHistory: [PriceHistorySchema],
    benchmark: {
      lowestPrice: { type: Number, default: 0 },
      highestPrice: { type: Number, default: 0 },
      avgPrice: { type: Number, default: 0 },
      priceGapDollar: { type: Number, default: 0 },
      priceGapPercent: { type: Number, default: 0 },
      position: {
        type: String,
        enum: ["under_market", "at_market", "above_market", "no_data"],
        default: "no_data",
      },
      matchCompetitorProfit: { type: Number, default: 0 },
      matchCompetitorMargin: { type: Number, default: 0 },
      safetyStatus: {
        type: String,
        enum: ["safe_to_match", "risk_low_margin", "loss_risk", "no_data"],
        default: "no_data",
      },
    },
    notes: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  }
);

CompetitorTrackerSchema.index({ shop: 1, productId: 1 }, { unique: true });

module.exports = mongoose.model("CompetitorTracker", CompetitorTrackerSchema);
