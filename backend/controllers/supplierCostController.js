const ProductCost = require("../models/ProductCostProfile");
const { analyzeCatalogSupplierCosts } = require("../services/supplierCostService");
const { calculateProfit } = require("../services/profitCalculatorService");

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
};
