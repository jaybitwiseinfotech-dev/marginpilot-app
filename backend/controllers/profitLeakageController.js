const ProductCostProfile = require("../models/ProductCostProfile");
const {
  analyzeProductLeakage,
  calculateCatalogSummary,
  simulatePlugMargin,
} = require("../services/profitLeakageService");

// Fallback seeds when merchant store has not yet saved any product profiles
const defaultSeeds = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    shippingCost: 6.5,
    gatewayFee: 2.33,
    discountPerUnit: 12.0,
    returnRate: 0.075,
    returnCostPerUnit: 15.0,
    adSpendPerUnit: 24.0,
    monthlyVolume: 1650,
  },
  {
    productId: "demo-2",
    title: "Minimalist Matte Laptop Sleeve 14\"",
    sku: "SLV-MATTE-14",
    imageUrl: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=150&auto=format&fit=crop",
    salePrice: 34.50,
    cogs: 8.5,
    shippingCost: 4.8,
    gatewayFee: 1.30,
    discountPerUnit: 6.0,
    returnRate: 0.045,
    returnCostPerUnit: 12.0,
    adSpendPerUnit: 9.5,
    monthlyVolume: 1240,
  },
  {
    productId: "demo-3",
    title: "Magnetic Wireless MagSafe Battery Pack",
    sku: "MAG-PWR-10K",
    imageUrl: "https://images.unsplash.com/photo-1609592807664-88484e55e42d?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 19.5,
    shippingCost: 5.5,
    gatewayFee: 1.75,
    discountPerUnit: 15.0,
    returnRate: 0.08,
    returnCostPerUnit: 16.0,
    adSpendPerUnit: 18.0,
    monthlyVolume: 2100,
  },
  {
    productId: "demo-4",
    title: "Ergonomic Memory Foam Wrist Rest",
    sku: "WR-PAD-01",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 19.99,
    cogs: 4.2,
    shippingCost: 4.2,
    gatewayFee: 0.88,
    discountPerUnit: 3.0,
    returnRate: 0.02,
    returnCostPerUnit: 10.0,
    adSpendPerUnit: 5.2,
    monthlyVolume: 950,
  },
  {
    productId: "demo-5",
    title: "Multi-Angle Aluminium Laptop Stand",
    sku: "ALU-STND-05",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 59.00,
    cogs: 16.0,
    shippingCost: 7.0,
    gatewayFee: 2.01,
    discountPerUnit: 4.0,
    returnRate: 0.03,
    returnCostPerUnit: 14.0,
    adSpendPerUnit: 11.0,
    monthlyVolume: 820,
  },
];

/**
 * GET /api/profit-leakage/products
 * Returns all audited catalog products with unit & monthly leakage metrics
 */
async function getLeakageProducts(req, res) {
  try {
    const shop = req.query.shop || "default-shop.myshopify.com";

    const dbProfiles = await ProductCostProfile.find({ shop }).lean();
    const filtered = (dbProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    const sourceList = filtered.length > 0 ? filtered : defaultSeeds;
    const analyzed = sourceList.map((prod, idx) => analyzeProductLeakage(prod, idx));

    return res.json({
      success: true,
      shop,
      count: analyzed.length,
      data: analyzed,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] getLeakageProducts error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to audit profit leakage",
      error: error.message,
    });
  }
}

/**
 * GET /api/profit-leakage/summary
 * Returns store-wide KPI aggregates and distribution of profit leakage
 */
async function getLeakageSummary(req, res) {
  try {
    const shop = req.query.shop || "default-shop.myshopify.com";

    const dbProfiles = await ProductCostProfile.find({ shop }).lean();
    const filtered = (dbProfiles || []).filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    const sourceList = filtered.length > 0 ? filtered : defaultSeeds;
    const analyzed = sourceList.map((prod, idx) => analyzeProductLeakage(prod, idx));
    const summary = calculateCatalogSummary(analyzed);

    return res.json({
      success: true,
      shop,
      summary,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] getLeakageSummary error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to generate leakage summary",
      error: error.message,
    });
  }
}

/**
 * POST /api/profit-leakage/simulate-plug
 * Simulates recovering lost margins by adjusting discount caps or return rates
 */
async function simulatePlug(req, res) {
  try {
    const simulationResult = simulatePlugMargin(req.body || {});
    return res.json({
      success: true,
      data: simulationResult,
    });
  } catch (error) {
    console.error("[ProfitLeakageController] simulatePlug error:", error);
    return res.status(500).json({
      success: false,
      message: "Simulation failed",
      error: error.message,
    });
  }
}

module.exports = {
  getLeakageProducts,
  getLeakageSummary,
  simulatePlug,
};
