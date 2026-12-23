const dotenv = require("dotenv");
dotenv.config();

const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");
const internalAuth = require("./middleware/internalAuth");
const requestLogger = require("./middleware/requestLogger");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");
const profitCalculatorRoutes = require("./routes/profitCalculatorRoutes");
const hiddenCostRoutes = require("./routes/hiddenCostRoutes");
const pricingAdvisorRoutes = require("./routes/pricingAdvisorRoutes");
const competitorIntelligenceRoutes = require("./routes/competitorIntelligenceRoutes");
const profitabilityRankingRoutes = require("./routes/profitabilityRankingRoutes");
const profitLeakageRoutes = require("./routes/profitLeakageRoutes");
const salesForecastingRoutes = require("./routes/salesForecastingRoutes");
const discountImpactRoutes = require("./routes/discountImpactRoutes");
const supplierCostRoutes = require("./routes/supplierCostRoutes");
const inventoryProfitRoutes = require("./routes/inventoryProfitRoutes");
const businessRecommendationsRoutes = require("./routes/businessRecommendationsRoutes");
const profitReportsRoutes = require("./routes/profitReportsRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const orderProfitRoutes = require("./routes/orderProfitRoutes");
const saleCampaignRoutes = require("./routes/saleCampaignRoutes");
const shopLifecycleRoutes = require("./routes/shopLifecycleRoutes");

const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.SHOPIFY_APP_URL || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Enable CORS for Shopify App and local dev frontends
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.length === 0 && process.env.NODE_ENV !== "production") {
      return callback(null, true);
    }
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error("Not allowed by CORS"));
  },
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "x-internal-secret"]
}));

app.use(express.json());
app.use("/api", internalAuth);
app.use("/api", requestLogger);

// Basic health check route
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    app: "MarginPilot AI Backend",
    version: "1.0.0",
    modules: ["AI Profit Calculator", "Hidden Cost Detector"]
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "healthy", timestamp: new Date().toISOString() });
});

// Profit Calculator & Functional Modules API Routes
app.use("/api/profit", profitCalculatorRoutes);
app.use("/api/hidden-costs", hiddenCostRoutes);
app.use("/api/pricing-advisor", pricingAdvisorRoutes);
app.use("/api/competitor-intelligence", competitorIntelligenceRoutes);
app.use("/api/profitability-ranking", profitabilityRankingRoutes);
app.use("/api/profit-leakage", profitLeakageRoutes);
app.use("/api/sales-forecasting", salesForecastingRoutes);
app.use("/api/discount-impact", discountImpactRoutes);
app.use("/api/supplier-costs", supplierCostRoutes);
app.use("/api/inventory-profit", inventoryProfitRoutes);
app.use("/api/business-recommendations", businessRecommendationsRoutes);
app.use("/api/profit-reports", profitReportsRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/orders", orderProfitRoutes);
app.use("/api/sales-campaigns", saleCampaignRoutes);
app.use("/api/shops", shopLifecycleRoutes);

// 404 & centralized error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Connect to MongoDB and start server
async function startServer() {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`===============================================`);
      console.log(`🚀 MarginPilot Backend Server running on port ${PORT}`);
      console.log(`📡 URL: http://localhost:${PORT}`);
      console.log(`✅ Module 1: AI Profit Calculator API ready`);
      console.log(`===============================================`);
    });
  } catch (error) {
    console.error("❌ Failed to start server:", error.message);
    process.exit(1);
  }
}

startServer();
