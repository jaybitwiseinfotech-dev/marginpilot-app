const mongoose = require("mongoose");

const ProductCostProfileSchema = new mongoose.Schema(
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
    variantTitle: {
      type: String,
      default: "",
    },
    title: {
      type: String,
      required: true,
    },
    sku: {
      type: String,
      default: "",
    },
    imageUrl: {
      type: String,
      default: "",
    },
    salePrice: {
      type: Number,
      required: true,
      default: 0,
    },
    monthlyUnits: {
      type: Number,
      default: 100,
    },
    cogs: {
      type: Number,
      required: true,
      default: 0, // Product / Supplier cost
    },
    shippingCost: {
      type: Number,
      default: 0, // Shipping & packaging cost
    },
    paymentGatewayRate: {
      type: Number,
      default: 0.029, // e.g. 2.9%
    },
    paymentGatewayFixed: {
      type: Number,
      default: 0.30, // $0.30 fixed per transaction
    },
    adSpendPerUnit: {
      type: Number,
      default: 0, // Attributed marketing CAC
    },
    discountPerUnit: {
      type: Number,
      default: 0, // Average discount deduction
    },
    returnRate: {
      type: Number,
      default: 0.05, // 5% return rate
    },
    returnCostPerUnit: {
      type: Number,
      default: 0, // Cost to process a return
    },
    // Calculated values cached for fast querying and filtering
    amortizedReturnLoss: {
      type: Number,
      default: 0,
    },
    gatewayFee: {
      type: Number,
      default: 0,
    },
    totalDeductions: {
      type: Number,
      default: 0,
    },
    netProfit: {
      type: Number,
      default: 0,
    },
    netMarginPercent: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ["healthy", "warning", "losing"],
      default: "healthy",
      index: true,
    },
    notes: {
      type: String,
      default: "",
    },
    merchantLastSavedAt: {
      type: String,
      default: "",
    },
    merchantSavedHistory: [
      {
        savedAt: { type: String, default: "" },
        salePrice: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        netProfit: { type: Number, default: 0 },
        netMarginPercent: { type: Number, default: 0 },
        discountPerUnit: { type: Number },
        gatewayFee: { type: Number },
        amortizedReturnLoss: { type: Number },
        status: { type: String, default: "healthy" },
      },
    ],
    competitorLastSavedAt: {
      type: String,
      default: "",
    },
    competitorSavedHistory: [
      {
        savedAt: { type: String, default: "" },
        storeName: { type: String, default: "" },
        title: { type: String, default: "" },
        salePrice: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        netProfit: { type: Number, default: 0 },
        netMarginPercent: { type: Number, default: 0 },
        status: { type: String, default: "healthy" },
      },
    ],
    merchantTimingSessions: [
      {
        startTime: { type: String, default: "" },
        endTime: { type: String, default: "" },
        durationMs: { type: Number, default: 0 },
        startProfit: { type: Number, default: 0 },
        startMargin: { type: Number, default: 0 },
        endProfit: { type: Number, default: 0 },
        endMargin: { type: Number, default: 0 },
        startStockOnHand: { type: Number },
        endStockOnHand: { type: Number },
        startTotalProfit: { type: Number },
        endTotalProfit: { type: Number },
        salePrice: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        status: { type: String, default: "healthy" },
      },
    ],
    competitorTimingSessions: [
      {
        startTime: { type: String, default: "" },
        endTime: { type: String, default: "" },
        durationMs: { type: Number, default: 0 },
        startProfit: { type: Number, default: 0 },
        startMargin: { type: Number, default: 0 },
        endProfit: { type: Number, default: 0 },
        endMargin: { type: Number, default: 0 },
        salePrice: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        status: { type: String, default: "healthy" },
      },
    ],
    // Primary Competitor Store Benchmark Data (kept for backward compatibility across modules)
    competitor: {
      competitorId: { type: String, default: "" },
      storeName: { type: String, default: "" },
      title: { type: String, default: "" },
      imageUrl: { type: String, default: "" },
      salePrice: { type: Number, default: 0 },
      dailyUnits: { type: Number, default: 3 },
      weeklyUnits: { type: Number, default: 25 },
      monthlyUnits: { type: Number, default: 100 },
      yearlyUnits: { type: Number, default: 1200 },
      previousSalePrice: { type: Number, default: 0 },
      lastPriceChangeAt: { type: String, default: "" },
      priceHistory: [
        {
          date: { type: String, default: "" },
          price: { type: Number, default: 0 },
          note: { type: String, default: "" },
        },
      ],
      cogs: { type: Number, default: 0 },
      packagingCost: { type: Number, default: 0 },
      handlingLabor: { type: Number, default: 0 },
      pkgLabor: { type: Number, default: 0 },
      shippingCost: { type: Number, default: 0 },
      paymentGatewayRate: { type: Number, default: 0.029 },
      paymentGatewayFixed: { type: Number, default: 0.30 },
      gatewayFee: { type: Number, default: 0 },
      adSpendPerUnit: { type: Number, default: 0 },
      discountPerUnit: { type: Number, default: 0 },
      returnRate: { type: Number, default: 0.06 },
      returnCostPerUnit: { type: Number, default: 15.00 },
      returnLoss: { type: Number, default: 0 },
      totalDeductions: { type: Number, default: 0 },
      totalDeliveredCost: { type: Number, default: 0 },
      netProfit: { type: Number, default: 0 },
      netMarginPercent: { type: Number, default: 0 },
      status: { type: String, default: "healthy" },
      savedAt: { type: String, default: "" },
    },
    // Multiple Competitors Selling the Same Product (each with its own price & cost structure)
    competitors: [
      {
        competitorId: { type: String, default: "" },
        storeName: { type: String, default: "" },
        title: { type: String, default: "" },
        imageUrl: { type: String, default: "" },
        salePrice: { type: Number, default: 0 },
        dailyUnits: { type: Number, default: 3 },
        weeklyUnits: { type: Number, default: 25 },
        monthlyUnits: { type: Number, default: 100 },
        yearlyUnits: { type: Number, default: 1200 },
        previousSalePrice: { type: Number, default: 0 },
        lastPriceChangeAt: { type: String, default: "" },
        priceHistory: [
          {
            date: { type: String, default: "" },
            price: { type: Number, default: 0 },
            note: { type: String, default: "" },
          },
        ],
        cogs: { type: Number, default: 0 },
        packagingCost: { type: Number, default: 0 },
        handlingLabor: { type: Number, default: 0 },
        pkgLabor: { type: Number, default: 0 },
        shippingCost: { type: Number, default: 0 },
        paymentGatewayRate: { type: Number, default: 0.029 },
        paymentGatewayFixed: { type: Number, default: 0.30 },
        gatewayFee: { type: Number, default: 0 },
        adSpendPerUnit: { type: Number, default: 0 },
        discountPerUnit: { type: Number, default: 0 },
        returnRate: { type: Number, default: 0.06 },
        returnCostPerUnit: { type: Number, default: 15.00 },
        returnLoss: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        totalDeliveredCost: { type: Number, default: 0 },
        netProfit: { type: Number, default: 0 },
        netMarginPercent: { type: Number, default: 0 },
        status: { type: String, default: "healthy" },
        savedAt: { type: String, default: "" },
      },
    ],
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

ProductCostProfileSchema.virtual("competitorPrice").get(function () {
  return this.competitor?.salePrice || 0;
});

ProductCostProfileSchema.index({ shop: 1, productId: 1, variantId: 1 }, { unique: true });

module.exports = mongoose.model("ProductCostProfile", ProductCostProfileSchema);
