const mongoose = require("mongoose");

const OrderLineItemSchema = new mongoose.Schema(
  {
    lineItemId: { type: String, default: "" },
    productId: { type: String, default: "", index: true },
    variantId: { type: String, default: "" },
    title: { type: String, default: "Untitled Product" },
    variantTitle: { type: String, default: "" },
    sku: { type: String, default: "" },
    quantity: { type: Number, default: 0 },
    refundedQuantity: { type: Number, default: 0 },
    netQuantity: { type: Number, default: 0 },
    unitPrice: { type: Number, default: 0 },
    actualUnitSellingPrice: { type: Number, default: 0 },
    lineDiscount: { type: Number, default: 0 },
    lineGrossSales: { type: Number, default: 0 },
    lineRefundedAmount: { type: Number, default: 0 },
    lineNetSales: { type: Number, default: 0 },
    unitCogs: { type: Number, default: 0 },
    unitShippingCost: { type: Number, default: 0 },
    unitPackagingCost: { type: Number, default: 0 },
    unitHandlingCost: { type: Number, default: 0 },
    unitCarrierDeficit: { type: Number, default: 0 },
    unitAdSpend: { type: Number, default: 0 },
    unitReturnLoss: { type: Number, default: 0 },
    lineGatewayFee: { type: Number, default: 0 },
    lineReturnLoss: { type: Number, default: 0 },
    lineAdSpend: { type: Number, default: 0 },
    lineTotalCost: { type: Number, default: 0 },
    lineNetProfit: { type: Number, default: 0 },
    lineMarginPercent: { type: Number, default: 0 },
    hasCostProfile: { type: Boolean, default: false },
  },
  { _id: false }
);

const OrderSchema = new mongoose.Schema(
  {
    shop: {
      type: String,
      required: true,
      index: true,
    },
    shopifyOrderId: {
      type: String,
      required: true,
    },
    orderName: {
      type: String,
      default: "",
    },
    orderNumber: {
      type: Number,
      default: 0,
    },
    processedAt: {
      type: Date,
      required: true,
      index: true,
    },
    createdAtShopify: {
      type: Date,
      default: Date.now,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    isCancelled: {
      type: Boolean,
      default: false,
    },
    financialStatus: {
      type: String,
      default: "paid",
    },
    fulfillmentStatus: {
      type: String,
      default: "unfulfilled",
    },
    currency: {
      type: String,
      default: "USD",
    },
    // Revenue & Refunds
    grossSales: { type: Number, default: 0 },
    totalDiscounts: { type: Number, default: 0 },
    refundedAmount: { type: Number, default: 0 },
    netSales: { type: Number, default: 0 },
    shippingCharged: { type: Number, default: 0 },
    taxes: { type: Number, default: 0 },

    // Cost Breakdown
    totalCogs: { type: Number, default: 0 },
    totalShippingCost: { type: Number, default: 0 },
    totalPackagingCost: { type: Number, default: 0 },
    totalHandlingCost: { type: Number, default: 0 },
    totalCarrierDeficit: { type: Number, default: 0 },
    totalGatewayFee: { type: Number, default: 0 },
    totalReturnCost: { type: Number, default: 0 },
    totalAdSpendAllocated: { type: Number, default: 0 },
    totalAllCosts: { type: Number, default: 0 },

    // Profit
    netProfit: { type: Number, default: 0 },
    marginPercent: { type: Number, default: 0 },
    unitsSold: { type: Number, default: 0 },
    missingCostProfileCount: { type: Number, default: 0 },

    lineItems: {
      type: [OrderLineItemSchema],
      default: [],
    },
    processedRefundIds: {
      type: [String],
      default: [],
    },
    source: {
      type: String,
      enum: ["webhook", "sync"],
      default: "sync",
    },
    lastSyncedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

OrderSchema.index({ shop: 1, shopifyOrderId: 1 }, { unique: true });
OrderSchema.index({ shop: 1, processedAt: -1 });

module.exports = mongoose.model("Order", OrderSchema);
