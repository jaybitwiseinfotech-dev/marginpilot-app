const mongoose = require("mongoose");

const AppActivitySchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      index: true,
    },
    module: {
      type: String,
      required: true,
      default: "dashboard",
      index: true,
    },
    moduleLabel: {
      type: String,
      required: true,
      default: "MarginPilot AI",
    },
    action: {
      type: String,
      required: true,
      default: "activity",
    },
    title: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      default: "",
    },
    severity: {
      type: String,
      enum: ["info", "success", "warning", "critical"],
      default: "info",
    },
    route: {
      type: String,
      default: "/app/dashboard",
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

AppActivitySchema.index({ shop: 1, createdAt: -1 });

module.exports = mongoose.model("AppActivity", AppActivitySchema);
