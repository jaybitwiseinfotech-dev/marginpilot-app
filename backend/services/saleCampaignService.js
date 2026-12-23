const SaleCampaign = require("../models/SaleCampaign");
const Order = require("../models/Order");
const ProductCostProfile = require("../models/ProductCostProfile");
const HiddenCostSettings = require("../models/HiddenCostSettings");

function round2(v) {
  return Number((Number(v) || 0).toFixed(2));
}

function round1(v) {
  return Number((Number(v) || 0).toFixed(1));
}

function normalizeId(rawId) {
  if (rawId === null || rawId === undefined) return "";
  const str = String(rawId).trim();
  if (!str) return "";
  const match = str.match(/\/(\d+)$/);
  return match ? match[1] : str;
}

function getCampaignStatus(startsAt, endsAt) {
  const now = Date.now();
  const s = new Date(startsAt).getTime();
  const e = new Date(endsAt).getTime();
  if (now < s) return "scheduled";
  if (now > e) return "ended";
  return "active";
}

/**
 * Create a new Merchant or Competitor sale campaign.
 */
async function createSaleCampaign(payload) {
  const {
    shop,
    type = "merchant",
    saleName,
    competitorStoreName = "",
    discountPercent = 0,
    startDate,
    startTime = "00:00",
    endDate,
    endTime = "23:59",
    startsAt,
    endsAt,
    shopifyDiscountId = "",
    selectedProducts = [],
    manualUnitsSold = 0,
    variantSnapshots = [],
    priceApplied = false,
    priceRestored = false,
  } = payload;

  const cleanShop = String(shop || "").trim();
  if (!cleanShop) throw new Error("shop is required");
  if (!saleName) throw new Error("saleName is required");

  const startDt = startsAt ? new Date(startsAt) : new Date(`${startDate}T${startTime}:00`);
  const endDt = endsAt ? new Date(endsAt) : new Date(`${endDate}T${endTime}:59`);

  let manualRevenue = 0;
  let manualTotalCost = 0;
  let manualNetProfit = 0;
  let manualMarginPercent = 0;

  if (type === "competitor") {
    const units = Math.max(0, Number(manualUnitsSold || 0));
    const discPct = Math.min(100, Math.max(0, Number(discountPercent || 0)));
    const count = Math.max(1, selectedProducts.length);
    const avgOrigPrice =
      selectedProducts.reduce((s, p) => s + Number(p.originalPrice || 0), 0) / count;
    const avgUnitCost =
      selectedProducts.reduce((s, p) => s + Number(p.unitCost || 0), 0) / count;

    const discountedPrice = avgOrigPrice * (1 - discPct / 100);
    manualRevenue = round2(discountedPrice * units);
    manualTotalCost = round2(avgUnitCost * units);
    manualNetProfit = round2(manualRevenue - manualTotalCost);
    manualMarginPercent =
      manualRevenue > 0 ? round1((manualNetProfit / manualRevenue) * 100) : 0;
  }

  const doc = await SaleCampaign.create({
    shop: cleanShop,
    type,
    saleName: String(saleName).trim(),
    competitorStoreName: String(competitorStoreName || "").trim(),
    discountPercent: Number(discountPercent || 0),
    startDate,
    startTime,
    endDate,
    endTime,
    startsAt: startDt,
    endsAt: endDt,
    shopifyDiscountId,
    selectedProducts,
    variantSnapshots: Array.isArray(variantSnapshots) ? variantSnapshots : [],
    priceApplied: Boolean(priceApplied),
    priceRestored: Boolean(priceRestored),
    manualUnitsSold: Number(manualUnitsSold || 0),
    manualRevenue,
    manualTotalCost,
    manualNetProfit,
    manualMarginPercent,
  });

  return doc.toObject();
}

/**
 * List all sale campaigns for a shop, computing live storefront order metrics
 * for every merchant campaign during its exact [startsAt, endsAt] window.
 */
async function getSaleCampaignsWithMetrics(shop) {
  const cleanShop = String(shop || "").trim();
  if (!cleanShop) throw new Error("shop is required");

  const [campaigns, profiles, hiddenSettings] = await Promise.all([
    SaleCampaign.find({ shop: cleanShop }).sort({ createdAt: -1 }).lean(),
    ProductCostProfile.find({ shop: cleanShop }).lean(),
    HiddenCostSettings.findOne({ shop: cleanShop }).lean(),
  ]);

  const profileMap = new Map();
  for (const p of profiles) {
    const pid = normalizeId(p.productId);
    const vid = normalizeId(p.variantId);
    if (pid && vid) profileMap.set(`${pid}::${vid}`, p);
    if (pid && !profileMap.has(`${pid}::`)) profileMap.set(`${pid}::`, p);
  }

  const enriched = await Promise.all(
    campaigns.map(async (camp) => {
      const status = getCampaignStatus(camp.startsAt, camp.endsAt);

      if (camp.type === "competitor") {
        return {
          ...camp,
          status,
          metrics: {
            unitsSold: camp.manualUnitsSold || 0,
            grossSales: round2(camp.manualRevenue || 0),
            discountsGiven: round2(
              ((camp.manualRevenue || 0) / Math.max(0.01, 1 - (camp.discountPercent || 0) / 100)) *
              ((camp.discountPercent || 0) / 100)
            ),
            netSales: round2(camp.manualRevenue || 0),
            totalCogs: 0,
            totalShippingCost: 0,
            totalGatewayFee: 0,
            totalAdSpend: 0,
            totalReturnLoss: 0,
            totalAllCosts: round2(camp.manualTotalCost || 0),
            netProfit: round2(camp.manualNetProfit || 0),
            marginPercent: round1(camp.manualMarginPercent || 0),
          },
        };
      }

      // Merchant real store sale: query orders inside [startsAt, endsAt]
      const orders = await Order.find({
        shop: cleanShop,
        isCancelled: false,
        processedAt: { $gte: camp.startsAt, $lte: camp.endsAt },
      }).lean();

      const selectedProductIds = new Set();
      const selectedVariantKeys = new Set();
      const wholeProductIds = new Set();
      for (const sp of camp.selectedProducts || []) {
        const spid = normalizeId(sp.productId);
        const svid = normalizeId(sp.variantId);
        if (!spid) continue;
        selectedProductIds.add(spid);
        if (svid) {
          selectedVariantKeys.add(`${spid}::${svid}`);
        } else {
          wholeProductIds.add(spid);
        }
      }

      let unitsSold = 0;
      let grossSales = 0;
      let discountsGiven = 0;
      let netSales = 0;
      let totalCogs = 0;
      let totalShippingCost = 0;
      let totalGatewayFee = 0;
      let totalAdSpend = 0;
      let totalReturnLoss = 0;
      let totalAllCosts = 0;
      let netProfit = 0;

      for (const ord of orders) {
        for (const li of ord.lineItems || []) {
          const pid = normalizeId(li.productId);
          const vid = normalizeId(li.variantId);
          if (selectedProductIds.size > 0) {
            const matchesWhole = wholeProductIds.has(pid);
            const matchesVariant = vid && selectedVariantKeys.has(`${pid}::${vid}`);
            if (!matchesWhole && !matchesVariant) {
              continue;
            }
          }
          const qty = Number(li.netQuantity || 0);
          const prof =
            (pid && vid ? profileMap.get(`${pid}::${vid}`) : null) ||
            (pid ? profileMap.get(`${pid}::`) : null);

          const unitCogs = prof ? Number(prof.cogs || 0) : Number(li.unitCogs || 0);
          const unitShip = prof ? Number(prof.shippingCost || 0) : Number(li.unitShippingCost || 0);
          const unitAds = prof ? Number(prof.adSpendPerUnit || 0) : Number(li.lineAdSpend || 0) / Math.max(1, qty);
          const gwRate = prof
            ? Number(prof.paymentGatewayRate ?? 0.029)
            : Number(hiddenSettings?.defaultGatewayRate ?? 0.029);
          const gwFixed = prof
            ? Number(prof.paymentGatewayFixed ?? 0.3)
            : Number(hiddenSettings?.defaultGatewayFixed ?? 0.3);
          const retRate = prof ? Number(prof.returnRate ?? 0) : 0;
          const retCost = prof ? Number(prof.returnCostPerUnit ?? 0) : 0;

          const lineNet = Number(li.lineNetSales || 0);
          const lineCogs = round2(unitCogs * qty);
          const lineShip = round2(unitShip * qty);
          const lineAds = round2(unitAds * qty);
          const lineGw = lineNet > 0 && qty > 0 ? round2(lineNet * gwRate + gwFixed * qty) : 0;
          const lineRet = round2(retRate * retCost * qty);
          const lineCost = round2(lineCogs + lineShip + lineAds + lineGw + lineRet);
          const lineProfit = round2(lineNet - lineCost);

          unitsSold += qty;
          grossSales += Number(li.lineGrossSales || 0);
          discountsGiven += Number(li.lineDiscount || 0);
          netSales += lineNet;
          totalCogs += lineCogs;
          totalShippingCost += lineShip;
          totalGatewayFee += lineGw;
          totalAdSpend += lineAds;
          totalReturnLoss += lineRet;
          totalAllCosts += lineCost;
          netProfit += lineProfit;
        }
      }

      const marginPercent = netSales > 0 ? round1((netProfit / netSales) * 100) : 0;

      return {
        ...camp,
        status,
        metrics: {
          unitsSold,
          grossSales: round2(grossSales),
          discountsGiven: round2(discountsGiven),
          netSales: round2(netSales),
          totalCogs: round2(totalCogs),
          totalShippingCost: round2(totalShippingCost),
          totalGatewayFee: round2(totalGatewayFee),
          totalAdSpend: round2(totalAdSpend),
          totalReturnLoss: round2(totalReturnLoss),
          totalAllCosts: round2(totalAllCosts),
          netProfit: round2(netProfit),
          marginPercent,
        },
      };
    })
  );

  return enriched;
}

async function deleteSaleCampaign(shop, id) {
  const cleanShop = String(shop || "").trim();
  const doc = await SaleCampaign.findOneAndDelete({ _id: id, shop: cleanShop }).lean();
  return doc;
}

async function updateCampaignPriceState(id, updates) {
  const allowed = {};
  if (typeof updates.priceApplied === "boolean") {
    allowed.priceApplied = updates.priceApplied;
  }
  if (typeof updates.priceRestored === "boolean") {
    allowed.priceRestored = updates.priceRestored;
  }
  if (Array.isArray(updates.variantSnapshots)) {
    allowed.variantSnapshots = updates.variantSnapshots;
  }
  const campaign = await SaleCampaign.findByIdAndUpdate(
    id,
    { $set: allowed },
    { new: true }
  ).lean();
  if (!campaign) {
    const err = new Error("Sale campaign not found");
    err.statusCode = 404;
    throw err;
  }
  return campaign;
}

async function getPendingSyncCampaigns(shop) {
  const cleanShop = String(shop || "").trim();
  if (!cleanShop) throw new Error("shop is required");
  return SaleCampaign.find({
    shop: cleanShop,
    type: "merchant",
    priceRestored: { $ne: true },
    "variantSnapshots.0": { $exists: true },
  })
    .select("_id shop type startsAt endsAt priceApplied priceRestored variantSnapshots")
    .lean();
}

module.exports = {
  createSaleCampaign,
  getSaleCampaignsWithMetrics,
  getPendingSyncCampaigns,
  deleteSaleCampaign,
  updateCampaignPriceState,
};
