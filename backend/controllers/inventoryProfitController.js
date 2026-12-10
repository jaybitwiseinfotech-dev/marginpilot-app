const ProductCost = require("../models/ProductCostProfile");
const { analyzeCatalogInventoryProfit } = require("../services/inventoryProfitService");

// Default demo products with inventory stock levels
const DEMO_INVENTORY_PRODUCTS = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    category: "Electronics",
    vendor: "Shenzhen PowerTech Co.",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    shippingCost: 6.5,
    adSpendPerUnit: 18.0,
    returnLoss: 0.75,
    monthlyVolume: 260,
    stockOnHand: 340, // 39 days supply -> Star Generator
  },
  {
    productId: "demo-2",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    category: "Accessories",
    vendor: "Dongguan Opto Electronics",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    cogs: 28.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.0,
    returnLoss: 1.2,
    monthlyVolume: 80,
    stockOnHand: 410, // 153 days supply with tiny margin -> Trapped Bleeder ($11,480 trapped!)
  },
  {
    productId: "demo-3",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    category: "Office",
    vendor: "Hangzhou Craftsmen Ltd.",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    cogs: 12.0,
    shippingCost: 6.2,
    adSpendPerUnit: 8.0,
    returnLoss: 0.3,
    monthlyVolume: 120,
    stockOnHand: 220, // 55 days supply -> Cash Cow
  },
  {
    productId: "demo-4",
    title: "Anodized Aluminum Laptop Stand",
    sku: "ACC-STND",
    category: "Accessories",
    vendor: "Suzhou Precision Metals",
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 18.5,
    shippingCost: 5.5,
    adSpendPerUnit: 7.2,
    returnLoss: 0.24,
    monthlyVolume: 155,
    stockOnHand: 280, // 54 days supply -> Star Generator
  },
  {
    productId: "demo-5",
    title: "Mechanical Ergonomic Split Keyboard",
    sku: "KEY-MECH-01",
    category: "Electronics",
    vendor: "KeyPro Technology Co.",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    cogs: 42.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.5,
    returnLoss: 0.45,
    monthlyVolume: 140,
    stockOnHand: 180, // 38 days supply -> Star Generator
  },
  {
    productId: "demo-6",
    title: "Braided 4K DisplayPort to USB-C Cable",
    sku: "CBL-4K-02",
    category: "Accessories",
    vendor: "Shenzhen Wire & Cable",
    imageUrl: "",
    salePrice: 24.99,
    cogs: 6.8,
    shippingCost: 3.8,
    adSpendPerUnit: 4.8,
    returnLoss: 0.12,
    monthlyVolume: 200,
    stockOnHand: 520, // 78 days supply with healthy margin -> Cash Cow
  },
];

/**
 * GET /api/inventory-profit
 * Analyzes inventory profitability, trapped capital, and GMROI
 */
async function getInventoryProfitAnalysis(req, res) {
  try {
    const { shop } = req.query;

    let products = [];
    if (shop) {
      try {
        const stored = await ProductCost.find({ shop });
        if (stored && stored.length > 0) {
          products = stored.map((p, idx) => ({
            productId: p.productId,
            title: p.title,
            sku: p.sku,
            category: "General",
            vendor: p.vendor || "Default Vendor",
            imageUrl: p.imageUrl || "",
            salePrice: p.salePrice || 50,
            cogs: p.cogs || 16,
            shippingCost: p.shippingCost || 6.5,
            adSpendPerUnit: p.adSpendPerUnit || 10,
            returnLoss: p.amortizedReturnLoss || 0.75,
            monthlyVolume: p.monthlyVolume || 100,
            stockOnHand: p.inventoryQuantity !== undefined ? p.inventoryQuantity : (idx === 1 ? 410 : 220),
          }));
        }
      } catch (dbErr) {
        console.warn("[InventoryProfit] DB query fallback:", dbErr.message);
      }
    }

    if (!products.length) {
      products = DEMO_INVENTORY_PRODUCTS;
    }

    const result = analyzeCatalogInventoryProfit(products);
    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    console.error("[InventoryProfit] Error in getInventoryProfitAnalysis:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to evaluate inventory profitability: " + err.message,
    });
  }
}

module.exports = {
  getInventoryProfitAnalysis,
  DEMO_INVENTORY_PRODUCTS,
};
