const mongoose = require("mongoose");

const BusinessRecommendationStateSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      index: true,
    },
    recommendationId: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["done", "dismissed"],
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

BusinessRecommendationStateSchema.index(
  { shop: 1, recommendationId: 1 },
  { unique: true }
);

module.exports = mongoose.model(
  "BusinessRecommendationState",
  BusinessRecommendationStateSchema
);

