const ProductCostProfile = require("../models/ProductCostProfile");
const { calculateProfit } = require("../services/profitCalculatorService");
const { recalculateOrdersForShop } = require("../services/orderProfitService");
const asyncHandler = require("../middleware/asyncHandler");
const AppError = require("../utils/AppError");
const { sendSuccess } = require("../utils/apiResponse");
const { roundCurrency, roundPercent } = require("../utils/mathUtils");

// 1. Calculate / Simulate profit on the fly
exports.simulateProfit = asyncHandler(async (req, res) => {
  const calculation = calculateProfit(req.body);
  return sendSuccess(res, calculation);
});

// 2. Get all products with cost profiles and profit metrics
exports.getProductsProfit = asyncHandler(async (req, res) => {
  const shop = req.shop;
  const { status, search, sort = "netProfit_desc" } = req.query;

  const query = { shop };
  if (status && ["healthy", "warning", "losing"].includes(status)) {
    query.status = status;
  }
  if (search) {
    query.$or = [
      { title: { $regex: search, $options: "i" } },
      { variantTitle: { $regex: search, $options: "i" } },
      { sku: { $regex: search, $options: "i" } },
    ];
  }

  let sortOptions = { netProfit: -1 };
  if (sort === "netProfit_asc") sortOptions = { netProfit: 1 };
  if (sort === "margin_desc") sortOptions = { netMarginPercent: -1 };
  if (sort === "margin_asc") sortOptions = { netMarginPercent: 1 };
  if (sort === "price_desc") sortOptions = { salePrice: -1 };

  const products = await ProductCostProfile.find(query).sort(sortOptions);
  return sendSuccess(res, products, { count: products.length });
});

// 3. Get profit summary KPI metrics
exports.getProfitSummary = asyncHandler(async (req, res) => {
  const shop = req.shop;
  const products = await ProductCostProfile.find({ shop });

  if (!products.length) {
    return sendSuccess(res, {
      totalProducts: 0,
      avgNetMargin: 0,
      totalNetProfitPerBatch: 0,
      healthyCount: 0,
      warningCount: 0,
      losingCount: 0,
    });
  }

  const totalProducts = products.length;
  let totalMarginSum = 0;
  let totalNetProfitPerBatch = 0;
  let healthyCount = 0;
  let warningCount = 0;
  let losingCount = 0;

  products.forEach((p) => {
    totalMarginSum += p.netMarginPercent;
    totalNetProfitPerBatch += p.netProfit;
    if (p.status === "healthy") healthyCount++;
    if (p.status === "warning") warningCount++;
    if (p.status === "losing") losingCount++;
  });

  return sendSuccess(res, {
    totalProducts,
    avgNetMargin: roundPercent(totalMarginSum / totalProducts),
    totalNetProfitPerBatch: roundCurrency(totalNetProfitPerBatch),
    healthyCount,
    warningCount,
    losingCount,
  });
});

// 4. Save or update a product cost profile
exports.saveProductCost = asyncHandler(async (req, res) => {
  const shop = req.shop;
  const {
    productId,
    variantId = "",
    variantTitle = "",
    title,
    sku,
    imageUrl,
    salePrice,
    monthlyUnits,
    cogs,
    shippingCost,
    paymentGatewayRate,
    paymentGatewayFixed,
    adSpendPerUnit,
    discountPerUnit,
    returnRate,
    returnCostPerUnit,
    notes,
    competitor,
    saveTarget,
    timingSession,
  } = req.body;

  if (!productId || !title) {
    throw new AppError("shop, productId, and title are required", 400);
  }

  const calc = calculateProfit({
    salePrice,
    monthlyUnits,
    cogs,
    shippingCost,
    paymentGatewayRate,
    paymentGatewayFixed,
    adSpendPerUnit,
    discountPerUnit,
    returnRate,
    returnCostPerUnit,
  });

  const updatePayload = {
    shop,
    productId,
    variantId,
    variantTitle: variantTitle || "",
    title,
    sku: sku || "",
    imageUrl: imageUrl || "",
    salePrice: calc.salePrice,
    ...(monthlyUnits !== undefined ? { monthlyUnits: Math.max(0, Number(monthlyUnits) || 0) } : {}),
    cogs: calc.cogs,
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
    notes: notes || "",
  };

  const nowIso = new Date().toISOString();
  const pushUpdate = {};

  if (competitor) {
    const existingProfile = await ProductCostProfile.findOne({ shop, productId, variantId }).lean();
    const existingCompetitors = Array.isArray(existingProfile?.competitors) && existingProfile.competitors.length > 0
      ? existingProfile.competitors
      : existingProfile?.competitor &&
        (existingProfile.competitor.storeName || existingProfile.competitor.salePrice > 0 || existingProfile.competitor.title)
        ? [{ ...existingProfile.competitor, competitorId: existingProfile.competitor.competitorId || "comp-primary" }]
        : [];

    const compId =
      competitor.competitorId ||
      `comp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const normalizedCompetitor = {
      ...competitor,
      competitorId: compId,
      savedAt: competitor.savedAt || nowIso,
    };

    const existingCompIndex = existingCompetitors.findIndex((c) => c.competitorId === compId);
    const updatedCompetitors =
      existingCompIndex >= 0
        ? existingCompetitors.map((c, i) => (i === existingCompIndex ? normalizedCompetitor : c))
        : [...existingCompetitors, normalizedCompetitor];

    updatePayload.competitors = updatedCompetitors;
    updatePayload.competitor = normalizedCompetitor;
  }

  if (timingSession && saveTarget === "competitor") {
    pushUpdate.competitorTimingSessions = {
      $each: [timingSession],
      $slice: -50,
    };
  } else if (timingSession) {
    pushUpdate.merchantTimingSessions = {
      $each: [timingSession],
      $slice: -50,
    };
  } else if (saveTarget === "competitor" && competitor) {
    updatePayload.competitorLastSavedAt = nowIso;
    pushUpdate.competitorSavedHistory = {
      $each: [
        {
          savedAt: nowIso,
          storeName: competitor.storeName || "",
          title: competitor.title || "",
          salePrice: Number(competitor.salePrice || 0),
          totalDeductions: Number(competitor.totalDeductions || 0),
          netProfit: Number(competitor.netProfit || 0),
          netMarginPercent: Number(competitor.netMarginPercent || 0),
          status: competitor.status || "healthy",
        },
      ],
      $slice: -100,
    };
  } else {
    updatePayload.merchantLastSavedAt = nowIso;
    pushUpdate.merchantSavedHistory = {
      $each: [
        {
          savedAt: nowIso,
          salePrice: calc.salePrice,
          totalDeductions: calc.totalDeductions,
          netProfit: calc.netProfit,
          netMarginPercent: calc.netMarginPercent,
          discountPerUnit: calc.discountPerUnit,
          gatewayFee: calc.gatewayFee,
          amortizedReturnLoss: calc.amortizedReturnLoss,
          status: calc.status,
        },
      ],
      $slice: -100,
    };
  }

  const updateQuery =
    Object.keys(pushUpdate).length > 0
      ? { $set: updatePayload, $push: pushUpdate }
      : { $set: updatePayload };

  const profile = await ProductCostProfile.findOneAndUpdate(
    { shop, productId, variantId },
    updateQuery,
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );

  if (saveTarget !== "competitor") {
    await recalculateOrdersForShop(shop);
  }

  return sendSuccess(res, profile, { calculation: calc });
});

// 5. Bulk sync or seed sample products for the shop
exports.seedSampleProducts = asyncHandler(async (req, res) => {
  return sendSuccess(res, [], { count: 0 });
});

// 6. Delete a product cost profile or competitor benchmark
exports.deleteProductCost = asyncHandler(async (req, res) => {
  const shop = req.shop;
  const productId = req.query?.productId || req.body?.productId;
  const variantId = req.query?.variantId ?? req.body?.variantId;
  const target = req.query?.target || req.body?.target || "all";
  const competitorId = req.query?.competitorId || req.body?.competitorId || "";

  if (!productId) {
    throw new AppError("shop and productId are required", 400);
  }

  const filter = { shop, productId };
  if (variantId !== undefined) {
    filter.variantId = variantId;
  }

  if (target === "competitor") {
    if (competitorId) {
      const existing = await ProductCostProfile.findOne(filter).lean();
      if (existing) {
        const currentList =
          Array.isArray(existing.competitors) && existing.competitors.length > 0
            ? existing.competitors
            : existing.competitor && (existing.competitor.storeName || existing.competitor.salePrice > 0 || existing.competitor.title)
              ? [{ ...existing.competitor, competitorId: existing.competitor.competitorId || "comp-primary" }]
              : [];
        const remaining = currentList.filter((c) => c.competitorId !== competitorId);
        const updateOp =
          remaining.length > 0
            ? { $set: { competitors: remaining, competitor: remaining[0] } }
            : { $set: { competitors: [] }, $unset: { competitor: 1 } };
        const updated = await ProductCostProfile.findOneAndUpdate(filter, updateOp, { new: true });
        return sendSuccess(res, updated, { message: "Competitor benchmark deleted successfully" });
      }
    }
    const updated = await ProductCostProfile.findOneAndUpdate(
      filter,
      { $set: { competitors: [] }, $unset: { competitor: 1 } },
      { new: true }
    );
    return sendSuccess(res, updated, { message: "Competitor benchmark deleted successfully" });
  }

  await ProductCostProfile.findOneAndDelete(filter);
  await recalculateOrdersForShop(shop);
  return sendSuccess(res, undefined, { message: "Product profile deleted successfully" });
});
