const ProductCostProfile = require("../models/ProductCostProfile");
const { analyzeCatalogDiscount, analyzeProductDiscount } = require("../services/discountImpactService");

// Default demo seed products if database is empty
const defaultSeeds = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    shippingCost: 6.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 18.0,
    returnRate: 0.05,
    returnCostPerUnit: 15.0,
    monthlyVolume: 260,
  },
  {
    productId: "demo-2",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    cogs: 28.0,
    shippingCost: 8.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 14.0,
    returnRate: 0.06,
    returnCostPerUnit: 20.0,
    monthlyVolume: 80,
  },
  {
    productId: "demo-3",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    cogs: 12.0,
    shippingCost: 6.2,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 8.0,
    returnRate: 0.03,
    returnCostPerUnit: 10.0,
    monthlyVolume: 120,
  },
  {
    productId: "demo-4",
    title: "Anodized Aluminum Laptop Stand",
    sku: "ACC-STND",
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 18.5,
    shippingCost: 5.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 7.2,
    returnRate: 0.02,
    returnCostPerUnit: 12.0,
    monthlyVolume: 155,
  },
  {
    productId: "demo-5",
    title: "Wireless Ergonomic Mechanical Keyboard",
    sku: "KB-WL-01",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    cogs: 42.0,
    shippingCost: 8.5,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 14.5,
    returnRate: 0.025,
    returnCostPerUnit: 18.0,
    monthlyVolume: 140,
  },
  {
    productId: "demo-6",
    title: "Braided 4K DisplayPort to USB-C Cable",
    sku: "CBL-4K-02",
    imageUrl: "",
    salePrice: 24.99,
    cogs: 6.8,
    shippingCost: 3.8,
    paymentGatewayRate: 0.029,
    paymentGatewayFixed: 0.3,
    adSpendPerUnit: 4.8,
    returnRate: 0.015,
    returnCostPerUnit: 8.0,
    monthlyVolume: 200,
  },
];

/**
 * GET /api/discount-impact
 * Evaluates catalog discount impact with query params (?shop=&discountPercent=&discountDollar=)
 */
async function getDiscountAnalysis(req, res) {
  try {
    const shop = req.query.shop || "demo.myshopify.com";
    const discountPercent = req.query.discountPercent !== undefined ? parseFloat(req.query.discountPercent) : 15.0;
    const discountDollar = req.query.discountDollar !== undefined ? parseFloat(req.query.discountDollar) : 0;

    let catalog = [];
    try {
      const dbProducts = await ProductCostProfile.find({ shop });
      const valid = (dbProducts || []).filter(
        (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
      );
      if (valid.length > 0) {
        catalog = valid;
      } else {
        catalog = defaultSeeds;
      }
    } catch {
      catalog = defaultSeeds;
    }

    const result = analyzeCatalogDiscount(catalog, { discountPercent, discountDollar });

    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

/**
 * POST /api/discount-impact/simulate
 * Simulates custom discount options on a provided product profile
 */
async function simulateSingleProductDiscount(req, res) {
  try {
    const { product, discountPercent, discountDollar } = req.body;
    if (!product) {
      return res.status(400).json({ success: false, error: "Product payload required" });
    }

    const analyzed = analyzeProductDiscount(product, { discountPercent, discountDollar });
    res.json({
      success: true,
      data: analyzed,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

module.exports = {
  getDiscountAnalysis,
  simulateSingleProductDiscount,
};
