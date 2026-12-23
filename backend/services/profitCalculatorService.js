const { roundCurrency, roundPercent, safeNumber } = require("../utils/mathUtils");

/**
 * Core AI Profit Calculation Engine
 * Calculates fully-loaded net profit and margin for products/variants.
 */
function calculateProfit(params = {}) {
  const salePrice = Math.max(0, safeNumber(params.salePrice, 0));
  const cogs = Math.max(0, safeNumber(params.cogs, 0));
  const shippingCost = Math.max(0, safeNumber(params.shippingCost, 0));
  const paymentGatewayRate = Math.max(0, safeNumber(params.paymentGatewayRate ?? 0.029, 0.029));
  const paymentGatewayFixed = Math.max(0, safeNumber(params.paymentGatewayFixed ?? 0.30, 0.30));
  const adSpendPerUnit = Math.max(0, safeNumber(params.adSpendPerUnit, 0));
  const discountPerUnit = Math.max(0, safeNumber(params.discountPerUnit, 0));
  const returnRate = Math.max(0, safeNumber(params.returnRate ?? 0.05, 0.05));

  const hasExplicitReturnCost =
    params.returnCostPerUnit !== undefined &&
    params.returnCostPerUnit !== null &&
    params.returnCostPerUnit !== "" &&
    Number.isFinite(Number(params.returnCostPerUnit));
  const returnCostPerUnit = hasExplicitReturnCost
    ? Math.max(0, Number(params.returnCostPerUnit))
    : (shippingCost * 1.5 + cogs * 0.2);

  // 1. Payment Gateway Fee
  const gatewayFee = salePrice > 0 ? (salePrice * paymentGatewayRate) + paymentGatewayFixed : 0;

  // 2. Amortized return loss per unit sold
  const amortizedReturnLoss = returnRate * returnCostPerUnit;

  // 3. Total deductions
  const totalDeductions = cogs + shippingCost + gatewayFee + adSpendPerUnit + discountPerUnit + amortizedReturnLoss;

  // 4. Net Profit & Margin
  const netProfit = salePrice - totalDeductions;
  const netMarginPercent = salePrice > 0 ? (netProfit / salePrice) * 100 : 0;

  // 5. Health status
  let status = "healthy";
  if (netProfit <= 0) {
    status = "losing";
  } else if (netMarginPercent < 15) {
    status = "warning";
  }

  // 6. Waterfall Percentage Breakdown
  const percentageOfSale = (amount) => (salePrice > 0 ? roundPercent((amount / salePrice) * 100) : 0);

  const breakdown = {
    cogs: {
      amount: roundCurrency(cogs),
      percent: percentageOfSale(cogs),
    },
    shipping: {
      amount: roundCurrency(shippingCost),
      percent: percentageOfSale(shippingCost),
    },
    gatewayFee: {
      amount: roundCurrency(gatewayFee),
      percent: percentageOfSale(gatewayFee),
    },
    adSpend: {
      amount: roundCurrency(adSpendPerUnit),
      percent: percentageOfSale(adSpendPerUnit),
    },
    discounts: {
      amount: roundCurrency(discountPerUnit),
      percent: percentageOfSale(discountPerUnit),
    },
    returns: {
      amount: roundCurrency(amortizedReturnLoss),
      percent: percentageOfSale(amortizedReturnLoss),
    },
    netProfit: {
      amount: roundCurrency(netProfit),
      percent: roundPercent(netMarginPercent),
    },
  };

  // 7. AI Diagnostic Insights
  const insights = [];
  if (salePrice <= 0) {
    insights.push("Product has no selling price configured.");
  } else {
    if (netProfit <= 0) {
      insights.push(`🚨 CRITICAL: You are losing $${Math.abs(netProfit).toFixed(2)} on every sale of this product.`);
    } else if (netMarginPercent < 10) {
      insights.push(`⚠️ Low Net Margin (${netMarginPercent.toFixed(1)}%): Dangerously close to breaking even after unexpected costs.`);
    }

    if (breakdown.adSpend.percent >= 20) {
      insights.push(`Marketing CAC is consuming ${breakdown.adSpend.percent}% of your sale price ($${adSpendPerUnit.toFixed(2)}). Consider optimizing ad targeting.`);
    }
    if (breakdown.cogs.percent >= 45) {
      insights.push(`Supplier cost is high (${breakdown.cogs.percent}% of price). Supplier renegotiation or bundle packaging is recommended.`);
    }
    if (breakdown.shipping.percent >= 15) {
      insights.push(`Shipping accounts for ${breakdown.shipping.percent}% of price. Consider a minimum order threshold for free shipping.`);
    }
    if (breakdown.returns.percent >= 5) {
      insights.push(`Return rate is causing an amortized loss of $${amortizedReturnLoss.toFixed(2)}/unit. Inspect quality control or sizing.`);
    }
    if (insights.length === 0 && status === "healthy") {
      insights.push(`✅ Strong margins! This product returns a solid ${netMarginPercent.toFixed(1)}% ($${netProfit.toFixed(2)}) net profit.`);
    }
  }

  return {
    salePrice: Number(salePrice.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    shippingCost: Number(shippingCost.toFixed(2)),
    paymentGatewayRate,
    paymentGatewayFixed,
    gatewayFee: Number(gatewayFee.toFixed(2)),
    adSpendPerUnit: Number(adSpendPerUnit.toFixed(2)),
    discountPerUnit: Number(discountPerUnit.toFixed(2)),
    returnRate,
    returnCostPerUnit: Number(returnCostPerUnit.toFixed(2)),
    amortizedReturnLoss: Number(amortizedReturnLoss.toFixed(2)),
    totalDeductions: Number(totalDeductions.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMarginPercent: Number(netMarginPercent.toFixed(1)),
    status,
    breakdown,
    insights,
  };
}

module.exports = {
  calculateProfit,
};

