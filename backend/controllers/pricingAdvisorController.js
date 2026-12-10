const PricingStrategySettings = require("../models/PricingStrategySettings");
const HiddenCostSettings = require("../models/HiddenCostSettings");
const ProductCostProfile = require("../models/ProductCostProfile");
const { calculateSmartPrice } = require("../services/pricingAdvisorService");

// 1. Get Store-wide Pricing Advisor Summary & Opportunities
exports.getPricingSummary = async (req, res) => {
  try {
    const { shop } = req.query;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop query parameter is required" });
    }

    let settings = await PricingStrategySettings.findOne({ shop });
    if (!settings) {
      settings = await PricingStrategySettings.create({ shop });
    }

    const hiddenSettings = await HiddenCostSettings.findOne({ shop });
    const activeTimingRange = hiddenSettings?.merchantTimingRange || "30d";

    // Strictly saved products from AI Profit Calculator
    const rawProducts = await ProductCostProfile.find({ shop });
    const products = rawProducts.filter(
      (p) => !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
    );

    let totalMonthlyLift = 0;
    let underpricedCount = 0;
    let optimalCount = 0;
    let competitiveAdvantageCount = 0;
    let competitorRiskCount = 0;

    const recommendations = products.map((p) => {
      // Check for SKU override in pricing strategy settings
      const pricingOverride = settings.skuOverrides?.find((o) => o.productId === p.productId);
      const targetMargin = pricingOverride?.targetMarginPercent ?? settings.defaultTargetMarginPercent;
      const hasCompetitor = Boolean(
        p.hasCompetitorProfile ||
        (p.competitor && (p.competitor.storeName || p.competitor.salePrice > 0 || p.competitor.title))
      );
      const compPrice = (hasCompetitor && p.competitor?.salePrice > 0)
        ? p.competitor.salePrice
        : (hasCompetitor && p.competitorPrice > 0
          ? p.competitorPrice
          : 0);

      // Hidden cost overrides
      const hiddenOverride = hiddenSettings?.skuOverrides?.find((o) => o.productId === p.productId);
      const pkg = hiddenOverride?.packagingCost ?? hiddenSettings?.defaultPackagingCost ?? 1.80;
      const labor = hiddenOverride?.handlingLabor ?? hiddenSettings?.defaultHandlingLabor ?? 1.20;
      const shipDeficit = hiddenOverride?.carrierDeficit ?? hiddenSettings?.defaultCarrierDeficit ?? (p.shippingCost ? Math.max(0, p.shippingCost - 5.0) : 2.50);
      const gwRate = hiddenOverride?.gatewayRate ?? p.paymentGatewayRate ?? hiddenSettings?.defaultGatewayRate ?? 0.029;
      const gwFixed = hiddenOverride?.gatewayFixed ?? p.paymentGatewayFixed ?? hiddenSettings?.defaultGatewayFixed ?? 0.30;
      const retRate = hiddenOverride?.returnRate ?? p.returnRate ?? hiddenSettings?.defaultReturnRate ?? 0.06;
      const retCost = hiddenOverride?.returnCost ?? p.returnCostPerUnit ?? hiddenSettings?.defaultReturnProcessingCost ?? 14.50;

      const smartCalc = calculateSmartPrice({
        currentPrice: p.salePrice,
        cogs: p.cogs,
        packagingCost: pkg,
        handlingLabor: labor,
        carrierDeficit: shipDeficit,
        gatewayRate: gwRate,
        gatewayFixed: gwFixed,
        adSpendPerUnit: p.adSpendPerUnit || 0,
        discountPerUnit: p.discountPerUnit || 0,
        returnRate: retRate,
        returnCost: retCost,
        targetMarginPercent: targetMargin,
        minimumMarginFloorPercent: settings.minimumMarginFloorPercent || 15.0,
        competitorPrice: compPrice,
        roundingStrategy: settings.roundingStrategy || "99",
        maxCompetitorPremiumPercent: settings.maxCompetitorPremiumPercent || 10.0,
        monthlySalesVolume: 30,
        timingRange: activeTimingRange,
        savedHistory: p.merchantSavedHistory || [],
        timingSessions: p.merchantTimingSessions || [],
        lastSavedAt: p.merchantLastSavedAt || "",
      });

      if (smartCalc.unitProfitLift > 0) {
        totalMonthlyLift += smartCalc.monthlyProfitLift;
      }

      if (smartCalc.pricingVerdict === "UNDERPRICED") underpricedCount++;
      else optimalCount++;

      if (smartCalc.marketRisk === "advantage" || smartCalc.marketRisk === "safe") competitiveAdvantageCount++;
      else if (smartCalc.marketRisk === "risk") competitorRiskCount++;

      return {
        productId: p.productId,
        variantId: p.variantId,
        title: p.title,
        sku: p.sku,
        imageUrl: p.imageUrl,
        ...smartCalc,
      };
    });

    const totalAnnualLift = totalMonthlyLift * 12;

    return res.status(200).json({
      success: true,
      data: {
        totalAuditedProducts: recommendations.length,
        totalMonthlyProfitLiftOpportunity: Number(totalMonthlyLift.toFixed(2)),
        totalAnnualProfitLiftOpportunity: Number(totalAnnualLift.toFixed(2)),
        underpricedCount,
        optimalCount,
        competitiveAdvantageCount,
        competitorRiskCount,
        hiddenCostTimingRange: activeTimingRange,
        settings,
        recommendations,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 2. Simulate smart price for specific parameters
exports.simulatePrice = (req, res) => {
  try {
    const calculation = calculateSmartPrice(req.body);
    return res.status(200).json({ success: true, data: calculation });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 3. Save store-wide pricing strategy settings
exports.saveSettings = async (req, res) => {
  try {
    const { shop, ...updates } = req.body;
    if (!shop) {
      return res.status(400).json({ success: false, error: "Shop is required" });
    }

    const settings = await PricingStrategySettings.findOneAndUpdate(
      { shop },
      { $set: updates },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );

    return res.status(200).json({ success: true, data: settings });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 4. Save SKU-level pricing strategy override
exports.saveSkuOverride = async (req, res) => {
  try {
    const { shop, productId, ...overrideData } = req.body;
    if (!shop || !productId) {
      return res.status(400).json({ success: false, error: "Shop and productId are required" });
    }

    let settings = await PricingStrategySettings.findOne({ shop });
    if (!settings) {
      settings = await PricingStrategySettings.create({ shop });
    }

    const existingIdx = settings.skuOverrides.findIndex((o) => o.productId === productId);
    if (existingIdx >= 0) {
      settings.skuOverrides[existingIdx] = { productId, ...overrideData };
    } else {
      settings.skuOverrides.push({ productId, ...overrideData });
    }

    await settings.save();

    return res.status(200).json({ success: true, data: settings });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 5. Apply Recommended Price to Product Profile in MongoDB
exports.applyPriceToProfile = async (req, res) => {
  try {
    const { shop, productId, newPrice } = req.body;
    if (!shop || !productId || newPrice === undefined) {
      return res.status(400).json({ success: false, error: "Shop, productId, and newPrice are required" });
    }

    const updatedProfile = await ProductCostProfile.findOneAndUpdate(
      { shop, productId },
      { $set: { salePrice: parseFloat(newPrice) } },
      { returnDocument: "after" }
    );

    return res.status(200).json({ success: true, data: updatedProfile });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};
