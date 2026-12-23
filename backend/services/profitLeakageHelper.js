function round2(val) {
  return Number((Number(val) || 0).toFixed(2));
}

function stripGid(val) {
  const s = String(val || "").trim();
  const m = s.match(/\/(\d+)$/);
  return m ? m[1] : s;
}

function findItemOverride(overrides, product) {
  if (!overrides || typeof overrides !== "object") return {};
  if (product?.itemKey && overrides[product.itemKey]) return overrides[product.itemKey];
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

/**
 * Resolve Manual Leakage Input Simulator deductions for a product from ProfitLeakageSettings.
 * Priority per field: itemKey -> variantId -> productId -> "ALL".
 */
function resolveProfitLeakageDeductions(product, salePrice, profitLeakageSettings, section = "merchant") {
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
  const itemOv = findItemOverride(overrides, product);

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
  const discountAmount = round2((safePrice * discountPercent) / 100);
  const gatewayFee =
    gwStr !== "" && Number.isFinite(parsedGw) ? Math.max(0, round2(parsedGw)) : 0;
  const returnLoss =
    retStr !== "" && Number.isFinite(parsedRet) ? Math.max(0, round2(parsedRet)) : 0;
  const totalDeduction = round2(discountAmount + gatewayFee + returnLoss);

  return {
    discountPercent,
    discountAmount,
    gatewayFee,
    returnLoss,
    totalDeduction,
    hasOverride: discStr !== "" || gwStr !== "" || retStr !== "",
  };
}

module.exports = {
  resolveProfitLeakageDeductions,
};
