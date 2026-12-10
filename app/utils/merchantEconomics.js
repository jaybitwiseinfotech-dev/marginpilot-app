/**
 * Canonical Merchant Unit Economics Helper
 * Ensures identical Total Cost, Net Profit ($), and Net Margin (%) across:
 * - Smart Pricing Advisor
 * - Competitor Price Intelligence
 * - Product Profitability Ranking
 */
export function calculateMerchantEconomics(product, options = {}) {
  const { hiddenCostSummary = null, liveSalePrice = null } = options;
  const hiddenSettings = hiddenCostSummary?.settings || null;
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

  const totalCost = Number(rawTotalCost.toFixed(2));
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
    gatewayFee: Number(rawGatewayFee.toFixed(2)),
    adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
    discountPerUnit: Number(discountPerUnit.toFixed(2)),
    returnRate,
    returnCost: Number(returnCost.toFixed(2)),
    returnLoss: Number(rawReturnLoss.toFixed(2)),
    totalCost,
    netProfit,
    netMarginPercent,
  };
}
