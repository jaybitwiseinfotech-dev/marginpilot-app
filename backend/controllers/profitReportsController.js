const ProductCost = require("../models/ProductCostProfile");
const { compileProfitReport } = require("../services/profitReportsService");

// Default demo product catalog with multi-period cost waterfalls
const DEMO_REPORT_PRODUCTS = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    vendor: "Shenzhen PowerTech Co.",
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    cogs: 22.0,
    shippingCost: 6.5,
    adSpendPerUnit: 18.0,
    returnLoss: 0.75,
    monthlyVolume: 260,
  },
  {
    productId: "demo-2",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    vendor: "Dongguan Opto Electronics",
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    cogs: 28.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.0,
    returnLoss: 1.2,
    monthlyVolume: 80,
  },
  {
    productId: "demo-3",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    vendor: "Hangzhou Craftsmen Ltd.",
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    cogs: 12.0,
    shippingCost: 6.2,
    adSpendPerUnit: 8.0,
    returnLoss: 0.3,
    monthlyVolume: 120,
  },
  {
    productId: "demo-4",
    title: "Anodized Aluminum Laptop Stand",
    sku: "ACC-STND",
    vendor: "Suzhou Precision Metals",
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    cogs: 18.5,
    shippingCost: 5.5,
    adSpendPerUnit: 7.2,
    returnLoss: 0.24,
    monthlyVolume: 155,
  },
  {
    productId: "demo-5",
    title: "Mechanical Ergonomic Split Keyboard",
    sku: "KEY-MECH-01",
    vendor: "KeyPro Technology Co.",
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    cogs: 42.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.5,
    returnLoss: 0.45,
    monthlyVolume: 140,
  },
  {
    productId: "demo-6",
    title: "Braided 4K DisplayPort to USB-C Cable",
    sku: "CBL-4K-02",
    vendor: "Shenzhen Wire & Cable",
    imageUrl: "",
    salePrice: 24.99,
    cogs: 6.8,
    shippingCost: 3.8,
    adSpendPerUnit: 4.8,
    returnLoss: 0.12,
    monthlyVolume: 200,
  },
];

/**
 * GET /api/profit-reports
 * Returns compiled profitability report statement
 */
async function getProfitReport(req, res) {
  try {
    const { shop, cadence = "weekly" } = req.query;

    let products = [];
    if (shop) {
      try {
        const stored = await ProductCost.find({ shop });
        if (stored && stored.length > 0) {
          products = stored.map((p) => {
            const rawComps =
              Array.isArray(p.competitors) && p.competitors.length > 0
                ? p.competitors
                : p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title)
                  ? [p.competitor]
                  : [];
            return {
              productId: p.productId,
              title: p.title,
              sku: p.sku,
              vendor: p.vendor || "Default Vendor",
              imageUrl: p.imageUrl || "",
              salePrice: p.salePrice || 50,
              cogs: p.cogs || 16,
              shippingCost: p.shippingCost || 6.5,
              adSpendPerUnit: p.adSpendPerUnit || 10,
              returnLoss: p.amortizedReturnLoss || 0.75,
              monthlyVolume: p.monthlyVolume || 100,
              competitors: rawComps,
            };
          });
        }
      } catch (dbErr) {
        console.warn("[ProfitReports] DB query fallback:", dbErr.message);
      }
    }

    if (!products.length) {
      products = DEMO_REPORT_PRODUCTS;
    }

    const report = compileProfitReport(products, cadence);
    return res.json({
      success: true,
      data: report,
    });
  } catch (err) {
    console.error("[ProfitReports] Error compiling profit report:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to compile profit report: " + err.message,
    });
  }
}

module.exports = {
  getProfitReport,
  DEMO_REPORT_PRODUCTS,
};
