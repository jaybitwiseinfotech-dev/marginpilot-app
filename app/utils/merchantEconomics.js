/**
 * Canonical Merchant Unit Economics Helper
 * Ensures identical Total Cost, Net Profit ($), and Net Margin (%) across:
 * - Smart Pricing Advisor
 * - Competitor Price Intelligence
 * - Product Profitability Ranking
 * - Discount Impact Analyzer, Inventory Profit Intelligence, Sales Forecasting, Supplier Cost Tracker
 * - Profit Calculator, Hidden Cost Detector, Analytics, Dashboard, Automated Profit Reports
 */
function stripGid(val) {
  const s = String(val || "").trim();
  const m = s.match(/\/(\d+)$/);
  return m ? m[1] : s;
}

function findItemOverride(overrides, product, section = "merchant") {
  if (!overrides || typeof overrides !== "object") return {};
  if (product?.itemKey && overrides[product.itemKey]) return overrides[product.itemKey];
  if (section === "competitor") {
    if (product?.productId && product?.competitorId && overrides[`comp-${product.productId}-${product.competitorId}`]) {
      return overrides[`comp-${product.productId}-${product.competitorId}`];
    }
    if (product?.productId && overrides[`comp-${product.productId}`]) {
      return overrides[`comp-${product.productId}`];
    }
    return {};
  }
  if (product?.variantId && overrides[product.variantId]) return overrides[product.variantId];
  if (product?.productId && overrides[product.productId]) return overrides[product.productId];

  const targetVid = stripGid(product?.variantId);
  const targetPid = stripGid(product?.productId);
  if (!targetVid && !targetPid) return {};

  for (const [k, v] of Object.entries(overrides)) {
    if (k === "ALL" || !v || typeof v !== "object") continue;
    const normK = stripGid(k);
    if ((targetVid && normK === targetVid) || (targetPid && normK === targetPid)) {
      return v;
    }
  }
  return {};
}

export function resolveProfitLeakageDeductions(
  product,
  salePrice,
  profitLeakageSettings,
  section = "merchant"
) {
  const overrides =
    section === "competitor"
      ? profitLeakageSettings?.competitor || profitLeakageSettings?.competitorOverrides
      : profitLeakageSettings?.merchant || profitLeakageSettings?.merchantOverrides;

  if (!overrides || typeof overrides !== "object") {
    return {
      discountPercent: 0,
      discountAmount: 0,
      gatewayFee: 0,
      returnLoss: 0,
      totalDeduction: 0,
      hasOverride: false,
    };
  }

  const allOv = overrides["ALL"] || {};
  const itemOv = findItemOverride(overrides, product, section);

  const pickVal = (field) => {
    if (itemOv[field] !== undefined && String(itemOv[field]).trim() !== "") {
      return itemOv[field];
    }
    if (allOv[field] !== undefined && String(allOv[field]).trim() !== "") {
      return allOv[field];
    }
    return "";
  };

  const discStr = pickVal("discountPercent");
  const gwStr = pickVal("gatewayFee");
  const retStr = pickVal("returnLoss");

  const parsedDisc = parseFloat(discStr);
  const parsedGw = parseFloat(gwStr);
  const parsedRet = parseFloat(retStr);

  const safePrice = Math.max(0, Number(salePrice || 0));
  const discountPercent =
    discStr !== "" && Number.isFinite(parsedDisc)
      ? Math.max(0, Math.min(100, Number(parsedDisc.toFixed(1))))
      : 0;
  const discountAmount = Number(((safePrice * discountPercent) / 100).toFixed(2));
  const gatewayFee =
    gwStr !== "" && Number.isFinite(parsedGw) ? Math.max(0, Number(parsedGw.toFixed(2))) : 0;
  const returnLoss =
    retStr !== "" && Number.isFinite(parsedRet) ? Math.max(0, Number(parsedRet.toFixed(2))) : 0;
  const totalDeduction = Number((discountAmount + gatewayFee + returnLoss).toFixed(2));

  return {
    discountPercent,
    discountAmount,
    gatewayFee,
    returnLoss,
    totalDeduction,
    hasOverride: discStr !== "" || gwStr !== "" || retStr !== "",
  };
}

export function calculateMerchantEconomics(product, options = {}) {
  const {
    hiddenCostSummary = null,
    liveSalePrice = null,
    includeLeakage = true,
    profitLeakageSettings = null,
  } = options;
  const hiddenSettings = hiddenCostSummary?.settings || null;
  const effectiveLeakageSettings =
    profitLeakageSettings || hiddenCostSummary?.profitLeakageSettings || null;
  const hcOverride = hiddenSettings?.skuOverrides?.find(
    (o) => o.productId === product?.productId
  );

  const parsedLivePrice = Number(liveSalePrice);
  const rawSalePrice =
    Number.isFinite(parsedLivePrice) && parsedLivePrice > 0
      ? parsedLivePrice
      : Math.max(0, Number(product?.salePrice ?? 0) || 0);
  const salePrice = Number.isFinite(rawSalePrice) ? rawSalePrice : 0;

  const cogs = Math.max(0, Number(product?.cogs ?? 0) || 0);
  const packagingCost = Math.max(
    0,
    Number(
      hcOverride?.packagingCost ??
      product?.packagingCost ??
      hiddenSettings?.defaultPackagingCost ??
      1.8
    ) || 0
  );
  const handlingLabor = Math.max(
    0,
    Number(
      hcOverride?.handlingLabor ??
      product?.handlingLabor ??
      hiddenSettings?.defaultHandlingLabor ??
      1.2
    ) || 0
  );
  const carrierDeficit = Math.max(
    0,
    Number(hcOverride?.carrierDeficit ?? product?.carrierDeficit ?? 0) || 0
  );
  const pkgLabor = Number(
    (packagingCost + handlingLabor + carrierDeficit).toFixed(2)
  );
  const shippingCost = Math.max(0, Number(product?.shippingCost ?? 0) || 0);

  const rawGwRate = Number(
    product?.gatewayRate ?? product?.paymentGatewayRate ?? 0.029
  );
  const gatewayRate = Number.isFinite(rawGwRate) ? rawGwRate : 0.029;
  const rawGwFixed = Number(
    product?.gatewayFixed ?? product?.paymentGatewayFixed ?? 0.3
  );
  const gatewayFixed = Number.isFinite(rawGwFixed) ? rawGwFixed : 0.3;

  const rawGatewayFee =
    salePrice > 0 ? salePrice * gatewayRate + gatewayFixed : 0;

  const adSpendPerUnit = Math.max(
    0,
    Number(product?.adSpendPerUnit ?? 0) || 0
  );
  const discountPerUnit = Math.max(
    0,
    Number(product?.discountPerUnit ?? 0) || 0
  );

  const rawRetRate = Number(product?.returnRate ?? 0.06);
  const returnRate = Number.isFinite(rawRetRate)
    ? Math.max(0, rawRetRate)
    : 0.06;
  const rawRetCost = Number(
    product?.returnCost ?? product?.returnCostPerUnit ?? 15.0
  );
  const returnCost = Number.isFinite(rawRetCost)
    ? Math.max(0, rawRetCost)
    : 15.0;

  const savedAmortized = Number(product?.amortizedReturnLoss);
  const rawReturnLoss =
    product?.amortizedReturnLoss !== undefined &&
      product?.amortizedReturnLoss !== null &&
      Number.isFinite(savedAmortized) &&
      savedAmortized > 0
      ? savedAmortized
      : returnRate * returnCost;

  const rawTotalCost =
    cogs +
    packagingCost +
    handlingLabor +
    carrierDeficit +
    shippingCost +
    rawGatewayFee +
    adSpendPerUnit +
    discountPerUnit +
    rawReturnLoss;

  const leakage = includeLeakage
    ? resolveProfitLeakageDeductions(product, salePrice, effectiveLeakageSettings, "merchant")
    : {
      discountPercent: 0,
      discountAmount: 0,
      gatewayFee: 0,
      returnLoss: 0,
      totalDeduction: 0,
      hasOverride: false,
    };

  const totalCost = Number((rawTotalCost + leakage.totalDeduction).toFixed(2));
  const netProfit = Number((salePrice - totalCost).toFixed(2));
  const netMarginPercent =
    salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

  return {
    salePrice: Number(salePrice.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    packagingCost: Number(packagingCost.toFixed(2)),
    handlingLabor: Number(handlingLabor.toFixed(2)),
    carrierDeficit: Number(carrierDeficit.toFixed(2)),
    pkgLabor,
    shippingCost: Number(shippingCost.toFixed(2)),
    gatewayRate,
    gatewayFixed,
    gatewayFee: Number((rawGatewayFee + leakage.gatewayFee).toFixed(2)),
    adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
    discountPerUnit: Number((discountPerUnit + leakage.discountAmount).toFixed(2)),
    returnRate,
    returnCost: Number(returnCost.toFixed(2)),
    returnLoss: Number((rawReturnLoss + leakage.returnLoss).toFixed(2)),
    leakageDiscountPercent: leakage.discountPercent,
    leakageDiscountAmount: leakage.discountAmount,
    leakageGatewayFee: leakage.gatewayFee,
    leakageReturnLoss: leakage.returnLoss,
    leakageDeductionTotal: leakage.totalDeduction,
    totalCost,
    netProfit,
    netMarginPercent,
  };
}

/**
 * Canonical Competitor Unit Economics Helper
 * Matches Profit Leakage Detector Competitor Store calculations & leakage overrides.
 */
export function calculateCompetitorEconomics(comp, parentProduct = {}, options = {}) {
  const {
    hiddenCostSummary = null,
    compIdx = 0,
    includeLeakage = true,
    profitLeakageSettings = null,
  } = options;
  const hiddenSettings = hiddenCostSummary?.settings || null;
  const effectiveLeakageSettings =
    profitLeakageSettings || hiddenCostSummary?.profitLeakageSettings || null;

  const compId = comp?.competitorId || `comp-${compIdx + 1}`;
  const productId = parentProduct?.productId || "";
  const variantId = parentProduct?.variantId || "";
  const itemKey = `comp-${productId}::${variantId}::${compId}`;

  const salePrice = Math.max(0, Number(comp?.salePrice ?? 0) || 0);
  const cogs = Math.max(0, Number(comp?.cogs ?? 0) || 0);

  const hcOverride =
    hiddenSettings?.skuOverrides?.find(
      (o) => o.productId === `comp-${productId}-${compId}`
    ) ||
    hiddenSettings?.skuOverrides?.find(
      (o) => o.productId === `comp-${productId}` || o.productId === productId
    );

  const packagingCost = Math.max(
    0,
    Number(hcOverride?.packagingCost ?? comp?.packagingCost ?? hiddenSettings?.defaultPackagingCost ?? 1.8) || 0
  );
  const handlingLabor = Math.max(
    0,
    Number(hcOverride?.handlingLabor ?? comp?.handlingLabor ?? hiddenSettings?.defaultHandlingLabor ?? 1.2) || 0
  );
  const carrierDeficit = Math.max(
    0,
    Number(hcOverride?.carrierDeficit ?? comp?.carrierDeficit ?? 0) || 0
  );
  const pkgLabor = Number((packagingCost + handlingLabor + carrierDeficit).toFixed(2));
  const shippingCost = Math.max(0, Number(comp?.shippingCost ?? 0) || 0);

  const rawGwRate = Number(comp?.paymentGatewayRate ?? hiddenSettings?.defaultGatewayRate ?? 0.029);
  const gatewayRate = Number.isFinite(rawGwRate) ? rawGwRate : 0.029;
  const rawGwFixed = Number(comp?.paymentGatewayFixed ?? hiddenSettings?.defaultGatewayFixed ?? 0.3);
  const gatewayFixed = Number.isFinite(rawGwFixed) ? rawGwFixed : 0.3;
  const rawGatewayFee =
    comp?.gatewayFee !== undefined && comp?.gatewayFee !== null && !isNaN(Number(comp.gatewayFee))
      ? Number(comp.gatewayFee)
      : salePrice > 0
        ? salePrice * gatewayRate + gatewayFixed
        : 0;

  const adSpendPerUnit = Math.max(0, Number(comp?.adSpendPerUnit ?? 0) || 0);
  const baseDiscountPerUnit = Math.max(0, Number(comp?.discountPerUnit ?? 0) || 0);
  const rawRetRate = Number(comp?.returnRate ?? hiddenSettings?.defaultReturnRate ?? 0.05);
  const returnRate = Number.isFinite(rawRetRate) ? Math.max(0, rawRetRate) : 0.05;
  const rawRetCost = Number(
    comp?.returnCostPerUnit ?? comp?.returnCost ?? hiddenSettings?.defaultReturnProcessingCost ?? 15
  );
  const returnCost = Number.isFinite(rawRetCost) ? Math.max(0, rawRetCost) : 15;
  const rawReturnLoss =
    comp?.returnLoss !== undefined && comp?.returnLoss !== null && !isNaN(Number(comp.returnLoss))
      ? Number(comp.returnLoss)
      : returnRate * returnCost;

  const leakage = includeLeakage
    ? resolveProfitLeakageDeductions(
        { itemKey, productId, variantId, competitorId: compId },
        salePrice,
        effectiveLeakageSettings,
        "competitor"
      )
    : {
        discountPercent: 0,
        discountAmount: 0,
        gatewayFee: 0,
        returnLoss: 0,
        totalDeduction: 0,
        hasOverride: false,
      };

  const baseTotalCost =
    cogs +
    packagingCost +
    handlingLabor +
    carrierDeficit +
    shippingCost +
    rawGatewayFee +
    adSpendPerUnit +
    baseDiscountPerUnit +
    rawReturnLoss;

  const totalCost = Number((baseTotalCost + leakage.totalDeduction).toFixed(2));
  const netProfit = Number((salePrice - totalCost).toFixed(2));
  const netMarginPercent =
    salePrice > 0 ? Number(((netProfit / salePrice) * 100).toFixed(1)) : 0;

  return {
    itemKey,
    competitorId: compId,
    salePrice: Number(salePrice.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    packagingCost: Number(packagingCost.toFixed(2)),
    handlingLabor: Number(handlingLabor.toFixed(2)),
    carrierDeficit: Number(carrierDeficit.toFixed(2)),
    pkgLabor,
    shippingCost: Number(shippingCost.toFixed(2)),
    gatewayRate,
    gatewayFixed,
    gatewayFee: Number((rawGatewayFee + leakage.gatewayFee).toFixed(2)),
    adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
    discountPerUnit: Number((baseDiscountPerUnit + leakage.discountAmount).toFixed(2)),
    returnRate,
    returnCost: Number(returnCost.toFixed(2)),
    returnLoss: Number((rawReturnLoss + leakage.returnLoss).toFixed(2)),
    leakageDiscountPercent: leakage.discountPercent,
    leakageDiscountAmount: leakage.discountAmount,
    leakageGatewayFee: leakage.gatewayFee,
    leakageReturnLoss: leakage.returnLoss,
    leakageDeductionTotal: leakage.totalDeduction,
    totalCost,
    netProfit,
    netMarginPercent,
  };
}
