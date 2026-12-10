const ProductCost = require("../models/ProductCostProfile");
const { analyzeCatalogSupplierCosts } = require("../services/supplierCostService");
const { calculateProfit } = require("../services/profitCalculatorService");

// Default demo products with supplier cost histories
const DEMO_SUPPLIER_PRODUCTS = [
  {
    productId: "demo-1",
    title: "Ultra-Fast USB-C GaN Charger 100W",
    sku: "CHG-100W",
    category: "Electronics",
    supplierName: "Shenzhen PowerTech Co.",
    supplierLeadTimeDays: 14,
    minimumOrderQty: 100,
    imageUrl: "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?w=150&auto=format&fit=crop",
    salePrice: 69.99,
    previousCost: 18.5,
    currentCost: 22.0,
    shippingCost: 6.5,
    adSpendPerUnit: 18.0,
    returnLoss: 0.75,
    monthlyVolume: 260,
    history: [
      { date: "2026-03-10", cost: 18.5, note: "Spring Bulk Order PO-1049" },
      { date: "2026-09-01", cost: 22.0, note: "Semiconductor & GaN raw material price increase" },
    ],
  },
  {
    productId: "demo-2",
    title: "RGB Lightbar Screen Monitor Lamp",
    sku: "LAMP-RGB",
    category: "Accessories",
    supplierName: "Dongguan Opto Electronics",
    supplierLeadTimeDays: 21,
    minimumOrderQty: 50,
    imageUrl: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=150&auto=format&fit=crop",
    salePrice: 54.99,
    previousCost: 22.0,
    currentCost: 28.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.0,
    returnLoss: 1.2,
    monthlyVolume: 80,
    history: [
      { date: "2026-02-14", cost: 22.0, note: "Initial production batch PO-890" },
      { date: "2026-08-15", cost: 28.0, note: "Aluminum casing and LED chip price revision (+27.3%)" },
    ],
  },
  {
    productId: "demo-3",
    title: "Vegan Leather Desk Mat (Extended XXL)",
    sku: "MAT-XXL",
    category: "Office",
    supplierName: "Hangzhou Craftsmen Ltd.",
    supplierLeadTimeDays: 10,
    minimumOrderQty: 150,
    imageUrl: "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?w=150&auto=format&fit=crop",
    salePrice: 34.99,
    previousCost: 11.0,
    currentCost: 12.0,
    shippingCost: 6.2,
    adSpendPerUnit: 8.0,
    returnLoss: 0.3,
    monthlyVolume: 120,
    history: [
      { date: "2026-05-01", cost: 11.0, note: "Volume contract PO-202" },
      { date: "2026-10-10", cost: 12.0, note: "Packaging box and polyurethane cost adjustment (+9.1%)" },
    ],
  },
  {
    productId: "demo-4",
    title: "Anodized Aluminum Laptop Stand",
    sku: "ACC-STND",
    category: "Accessories",
    supplierName: "Suzhou Precision Metals",
    supplierLeadTimeDays: 15,
    minimumOrderQty: 80,
    imageUrl: "https://images.unsplash.com/photo-1580481077195-c22822a7f457?w=150&auto=format&fit=crop",
    salePrice: 49.99,
    previousCost: 18.5,
    currentCost: 18.5,
    shippingCost: 5.5,
    adSpendPerUnit: 7.2,
    returnLoss: 0.24,
    monthlyVolume: 155,
    history: [
      { date: "2026-04-12", cost: 18.5, note: "Annual locked contract PO-310 (Stable price)" },
    ],
  },
  {
    productId: "demo-5",
    title: "Mechanical Ergonomic Split Keyboard",
    sku: "KEY-MECH-01",
    category: "Electronics",
    supplierName: "KeyPro Technology Co.",
    supplierLeadTimeDays: 30,
    minimumOrderQty: 40,
    imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=150&auto=format&fit=crop",
    salePrice: 129.99,
    previousCost: 38.0,
    currentCost: 42.0,
    shippingCost: 8.5,
    adSpendPerUnit: 14.5,
    returnLoss: 0.45,
    monthlyVolume: 140,
    history: [
      { date: "2026-01-20", cost: 38.0, note: "Master PO-500" },
      { date: "2026-07-22", cost: 42.0, note: "Cherry MX compatible switch cost adjustment (+10.5%)" },
    ],
  },
  {
    productId: "demo-6",
    title: "Braided 4K DisplayPort to USB-C Cable",
    sku: "CBL-4K-02",
    category: "Accessories",
    supplierName: "Shenzhen Wire & Cable",
    supplierLeadTimeDays: 7,
    minimumOrderQty: 300,
    imageUrl: "",
    salePrice: 24.99,
    previousCost: 7.5,
    currentCost: 6.8,
    shippingCost: 3.8,
    adSpendPerUnit: 4.8,
    returnLoss: 0.12,
    monthlyVolume: 200,
    history: [
      { date: "2026-03-01", cost: 7.5, note: "Initial order PO-110" },
      { date: "2026-09-15", cost: 6.8, note: "Volume tier discount achieved (-9.3% cost reduction!)" },
    ],
  },
];

/**
 * GET /api/supplier-costs
 * Retrieves supplier cost analysis across products for a given shop
 */
async function getSupplierCosts(req, res) {
  try {
    const { shop } = req.query;

    let products = [];
    if (shop) {
      try {
        const stored = await ProductCost.find({ shop });
        if (stored && stored.length > 0) {
          products = stored.map((p) => ({
            productId: p.productId,
            title: p.title,
            sku: p.sku,
            category: "General",
            supplierName: p.vendor || "Default Supplier",
            supplierLeadTimeDays: 14,
            minimumOrderQty: 50,
            imageUrl: p.imageUrl || "",
            salePrice: p.salePrice || 50,
            previousCost: p.previousCost || (p.cogs ? p.cogs * 0.9 : 15),
            currentCost: p.cogs || 16,
            shippingCost: p.shippingCost || 6.5,
            adSpendPerUnit: p.adSpendPerUnit || 10,
            returnLoss: p.amortizedReturnLoss || 0.75,
            monthlyVolume: p.monthlyVolume || 100,
            history: p.costHistory || [
              { date: "2026-05-01", cost: p.previousCost || (p.cogs ? p.cogs * 0.9 : 15), note: "Prior Contract" },
              { date: "2026-10-01", cost: p.cogs || 16, note: "Current Logged COGS" },
            ],
          }));
        }
      } catch (dbErr) {
        console.warn("[SupplierCost] DB query fallback:", dbErr.message);
      }
    }

    if (!products.length) {
      products = DEMO_SUPPLIER_PRODUCTS;
    }

    const result = analyzeCatalogSupplierCosts(products);
    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    console.error("[SupplierCost] Error in getSupplierCosts:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to evaluate supplier costs: " + err.message,
    });
  }
}

/**
 * POST /api/supplier-costs/update
 * Updates a product's supplier cost and logs the audit record
 */
async function updateProductSupplierCost(req, res) {
  try {
    const { shop, productId, newCost, supplierName, note, effectiveDate } = req.body;

    if (!productId || newCost === undefined) {
      return res.status(400).json({ success: false, error: "productId and newCost are required" });
    }

    const costNum = parseFloat(newCost);
    if (isNaN(costNum) || costNum < 0) {
      return res.status(400).json({ success: false, error: "newCost must be a valid non-negative number" });
    }

    let updatedDoc = null;
    if (shop) {
      const existing = await ProductCost.findOne({ shop, productId });
      if (existing) {
        const priorCost = existing.cogs || 0;
        existing.previousCost = priorCost;
        existing.cogs = costNum;
        if (supplierName) existing.vendor = supplierName;
        if (!existing.costHistory) existing.costHistory = [];
        existing.costHistory.push({
          date: effectiveDate || new Date().toISOString().split("T")[0],
          cost: costNum,
          note: note || "Supplier Price Revision via MarginPilot",
        });
        await existing.save();
        updatedDoc = existing;
      }
    }

    return res.json({
      success: true,
      message: "Supplier cost updated successfully",
      data: updatedDoc,
    });
  } catch (err) {
    console.error("[SupplierCost] Error updating product supplier cost:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to update supplier cost: " + err.message,
    });
  }
}

/**
 * POST /api/supplier-costs/apply-bulk
 * Persists simulated/custom supplier cost updates for one, multiple, or all products
 * so every page reading ProductCostProfile reflects the new COGS and recalculated profit/margin.
 */
async function applyBulkSupplierCostUpdates(req, res) {
  try {
    const { shop, updates } = req.body;
    if (!shop || !Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: "shop and non-empty updates array are required",
      });
    }

    const updatedDocs = [];
    const today = new Date().toISOString().split("T")[0];

    for (const item of updates) {
      if (!item || !item.productId || item.newCost === undefined) continue;
      const costNum = Number(parseFloat(item.newCost).toFixed(2));
      if (isNaN(costNum) || costNum < 0) continue;

      const variantId = item.variantId || "";
      let existing = await ProductCost.findOne({ shop, productId: item.productId, variantId });
      if (!existing && !variantId) {
        existing = await ProductCost.findOne({ shop, productId: item.productId });
      }

      if (existing) {
        const priorCost = Number(existing.cogs ?? item.previousCost ?? costNum);
        const calc = calculateProfit({
          salePrice: existing.salePrice,
          cogs: costNum,
          shippingCost: existing.shippingCost,
          paymentGatewayRate: existing.paymentGatewayRate,
          paymentGatewayFixed: existing.paymentGatewayFixed,
          adSpendPerUnit: existing.adSpendPerUnit,
          discountPerUnit: existing.discountPerUnit,
          returnRate: existing.returnRate,
          returnCostPerUnit: existing.returnCostPerUnit,
        });

        existing.previousCost = priorCost;
        existing.cogs = costNum;
        existing.totalDeductions = calc.totalDeductions;
        existing.netProfit = calc.netProfit;
        existing.netMarginPercent = calc.netMarginPercent;
        existing.status = calc.status;
        if (item.supplierName) existing.vendor = item.supplierName;
        if (!Array.isArray(existing.costHistory)) existing.costHistory = [];
        existing.costHistory.push({
          date: today,
          cost: costNum,
          note: item.note || "Supplier Cost Inflation Applied via Supplier Cost Tracker",
        });
        await existing.save();
        updatedDocs.push(existing);
      } else {
        const salePrice = Number(item.salePrice ?? 50);
        const shippingCost = Number(item.shippingCost ?? 0);
        const adSpendPerUnit = Number(item.adSpendPerUnit ?? 0);
        const discountPerUnit = Number(item.discountPerUnit ?? 0);
        const returnLoss = Number(item.returnLoss ?? 0);
        const calc = calculateProfit({
          salePrice,
          cogs: costNum,
          shippingCost,
          paymentGatewayRate: 0.029,
          paymentGatewayFixed: 0.30,
          adSpendPerUnit,
          discountPerUnit,
          returnRate: 0.05,
          returnCostPerUnit: Number((returnLoss / 0.05).toFixed(2)),
        });

        const created = await ProductCost.create({
          shop,
          productId: item.productId,
          variantId,
          variantTitle: item.variantTitle || "",
          title: item.title || "Product",
          sku: item.sku || "",
          imageUrl: item.imageUrl || "",
          salePrice: calc.salePrice,
          cogs: costNum,
          previousCost: Number(item.previousCost ?? costNum),
          shippingCost: calc.shippingCost,
          paymentGatewayRate: calc.paymentGatewayRate,
          paymentGatewayFixed: calc.paymentGatewayFixed,
          gatewayFee: calc.gatewayFee,
          adSpendPerUnit: calc.adSpendPerUnit,
          discountPerUnit: calc.discountPerUnit,
          returnRate: calc.returnRate,
          returnCostPerUnit: calc.returnCostPerUnit,
          amortizedReturnLoss: calc.amortizedReturnLoss,
          totalDeductions: calc.totalDeductions,
          netProfit: calc.netProfit,
          netMarginPercent: calc.netMarginPercent,
          status: calc.status,
          costHistory: [
            {
              date: today,
              cost: costNum,
              note: item.note || "Supplier Cost Inflation Applied via Supplier Cost Tracker",
            },
          ],
        });
        updatedDocs.push(created);
      }
    }

    return res.json({
      success: true,
      updatedCount: updatedDocs.length,
      message: `Updated supplier cost for ${updatedDocs.length} product(s)`,
      data: updatedDocs,
    });
  } catch (err) {
    console.error("[SupplierCost] Error in applyBulkSupplierCostUpdates:", err.message);
    return res.status(500).json({
      success: false,
      error: "Failed to apply bulk supplier cost updates: " + err.message,
    });
  }
}

module.exports = {
  getSupplierCosts,
  updateProductSupplierCost,
  applyBulkSupplierCostUpdates,
  DEMO_SUPPLIER_PRODUCTS,
};
