const HiddenCostSettings = require("../models/HiddenCostSettings");
const ProfitLeakageSettings = require("../models/ProfitLeakageSettings");
const ProductCostProfile = require("../models/ProductCostProfile");
const { auditHiddenCost } = require("../services/hiddenCostService");
const { recalculateOrdersForShop } = require("../services/orderProfitService");

// 1. Get store-wide hidden cost audit summary & settings
exports.getHiddenCostSummary = async (req, res) => {
  try {
    const { shop } = req.query;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop query parameter is required" });
    }

    let settings = await HiddenCostSettings.findOne({ shop });
    if (!settings) {
      settings = await HiddenCostSettings.create({ shop });
    }
    const leakageSettingsDoc = await ProfitLeakageSettings.findOne({ shop }).lean();

    // Query saved product profiles to calculate store-wide leakage (strictly saved products)
    const rawProducts = await ProductCostProfile.find({ shop });
    const products = rawProducts.filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    let totalHiddenDrain = 0;
    let totalApparentProfit = 0;
    let totalTrueProfit = 0;
    let criticalCount = 0;
    let moderateCount = 0;
    let lowCount = 0;
    let totalPackaging = 0;
    let totalShippingDeficit = 0;
    let totalGateway = 0;
    let totalAdSpend = 0;
    let totalDiscounts = 0;
    let totalReturnLoss = 0;

    const auditedProducts = products.map((p) => {
      // Check for SKU override
      const override = settings.skuOverrides?.find((o) => o.productId === p.productId);

      const pkg = override?.packagingCost ?? settings.defaultPackagingCost;
      const labor = override?.handlingLabor ?? settings.defaultHandlingLabor;
      const shipDeficit = override?.carrierDeficit ?? settings.defaultCarrierDeficit;
      const gwRate = override?.gatewayRate ?? p.paymentGatewayRate ?? settings.defaultGatewayRate;
      const gwFixed = override?.gatewayFixed ?? p.paymentGatewayFixed ?? settings.defaultGatewayFixed;
      const retRate = override?.returnRate ?? p.returnRate ?? settings.defaultReturnRate;
      const retCost = override?.returnCost ?? p.returnCostPerUnit ?? settings.defaultReturnProcessingCost;
      const adSpend = p.adSpendPerUnit || 0;
      const discount = p.discountPerUnit || 0;

      const audit = auditHiddenCost({
        salePrice: p.salePrice,
        cogs: p.cogs,
        packagingCost: pkg,
        handlingLabor: labor,
        carrierDeficit: shipDeficit,
        gatewayRate: gwRate,
        gatewayFixed: gwFixed,
        adSpendPerUnit: adSpend,
        discountPerUnit: discount,
        returnRate: retRate,
        returnCost: retCost,
      });

      totalHiddenDrain += audit.totalHiddenCost;
      totalApparentProfit += audit.apparentProfit;
      totalTrueProfit += audit.trueNetProfit;
      totalPackaging += audit.packagingCost + audit.handlingLabor;
      totalShippingDeficit += audit.carrierDeficit;
      totalGateway += audit.gatewayFee;
      totalAdSpend += audit.adSpendPerUnit;
      totalDiscounts += audit.discountPerUnit;
      totalReturnLoss += audit.amortizedReturnLoss;

      if (audit.riskLevel === "critical") criticalCount++;
      else if (audit.riskLevel === "moderate") moderateCount++;
      else lowCount++;

      return {
        productId: p.productId,
        variantId: p.variantId,
        title: p.title,
        sku: p.sku,
        imageUrl: p.imageUrl,
        ...audit,
      };
    });

    const totalCount = auditedProducts.length;
    const avgHiddenCost = totalCount > 0 ? Number((totalHiddenDrain / totalCount).toFixed(2)) : 0;
    const avgApparentMargin = totalCount > 0 && products.reduce((acc, p) => acc + p.salePrice, 0) > 0
      ? Number(((totalApparentProfit / products.reduce((acc, p) => acc + p.salePrice, 0)) * 100).toFixed(1))
      : 0;
    const avgTrueMargin = totalCount > 0 && products.reduce((acc, p) => acc + p.salePrice, 0) > 0
      ? Number(((totalTrueProfit / products.reduce((acc, p) => acc + p.salePrice, 0)) * 100).toFixed(1))
      : 0;
    const storeProfitErosionPercent = totalApparentProfit > 0
      ? Number(((totalHiddenDrain / totalApparentProfit) * 100).toFixed(1))
      : 0;

    // Determine largest hidden cost culprit
    const categories = [
      { name: "Shipping Deficit", total: totalShippingDeficit },
      { name: "Packaging & Labor", total: totalPackaging },
      { name: "Payment Processing Fees", total: totalGateway },
      { name: "Advertising (CAC)", total: totalAdSpend },
      { name: "Discounts & Promo", total: totalDiscounts },
      { name: "Return Losses", total: totalReturnLoss },
    ].sort((a, b) => b.total - a.total);

    const largestCulprit = categories[0] || { name: "Shipping Deficit", total: 0 };
    const largestPercent = totalHiddenDrain > 0
      ? Number(((largestCulprit.total / totalHiddenDrain) * 100).toFixed(0))
      : 0;

    return res.status(200).json({
      success: true,
      data: {
        totalAuditedProducts: totalCount,
        totalHiddenDrain: Number(totalHiddenDrain.toFixed(2)),
        totalApparentProfit: Number(totalApparentProfit.toFixed(2)),
        totalTrueProfit: Number(totalTrueProfit.toFixed(2)),
        avgHiddenCostPerUnit: avgHiddenCost,
        avgApparentMargin,
        avgTrueMargin,
        storeProfitErosionPercent,
        criticalCount,
        moderateCount,
        lowCount,
        largestCulprit: `${largestCulprit.name} (${largestPercent}%)`,
        categories,
        settings,
        profitLeakageSettings: {
          merchant: leakageSettingsDoc?.merchantOverrides || {},
          competitor: leakageSettingsDoc?.competitorOverrides || {},
        },
        auditedProducts,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 2. Audit a specific SKU or custom fee set
exports.auditSKU = (req, res) => {
  try {
    const calculation = auditHiddenCost(req.body);
    return res.status(200).json({ success: true, data: calculation });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 3. Save store-wide hidden cost settings
exports.saveSettings = async (req, res) => {
  try {
    const { shop, ...updates } = req.body;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop is required" });
    }

    const settings = await HiddenCostSettings.findOneAndUpdate(
      { shop },
      { $set: updates },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );

    await recalculateOrdersForShop(shop);

    return res.status(200).json({ success: true, data: settings });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 4. Save SKU-level hidden cost override
exports.saveSkuOverride = async (req, res) => {
  try {
    const { shop, productId, ...overrideData } = req.body;
    if (!shop || !productId) {
      return res.status(400).json({ success: false, error: "Shop and productId are required" });
    }

    let settings = await HiddenCostSettings.findOne({ shop });
    if (!settings) {
      settings = await HiddenCostSettings.create({ shop });
    }

    const existingIdx = settings.skuOverrides.findIndex((o) => o.productId === productId);
    if (existingIdx >= 0) {
      settings.skuOverrides[existingIdx] = { productId, ...overrideData };
    } else {
      settings.skuOverrides.push({ productId, ...overrideData });
    }

    await settings.save();
    await recalculateOrdersForShop(shop);

    return res.status(200).json({ success: true, data: settings });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 5. Delete SKU-level hidden cost override
exports.deleteSkuOverride = async (req, res) => {
  try {
    const shop = req.query?.shop || req.body?.shop;
    const productId = req.query?.productId || req.body?.productId;
    if (!shop || !productId) {
      return res.status(400).json({ success: false, error: "Shop and productId are required" });
    }

    let settings = await HiddenCostSettings.findOne({ shop });
    if (settings && settings.skuOverrides) {
      settings.skuOverrides = settings.skuOverrides.filter(
        (o) => o.productId !== productId && o.productId !== `comp-${productId}`
      );
      await settings.save();
      await recalculateOrdersForShop(shop);
    }

    return res.status(200).json({ success: true, message: "Override deleted successfully", data: settings });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};
