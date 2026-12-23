import { calculateMerchantEconomics } from "./merchantEconomics";
import { buildShopifyProductLookup, findShopifyMatch } from "./shopifyProductMatch";

function normalizeProductId(id) {
  const s = String(id || "").trim();
  const m = s.match(/(\d+)$/);
  return m ? m[1] : s;
}

function round2(n) {
  return Number(Number(n || 0).toFixed(2));
}

function round1(n) {
  return Number(Number(n || 0).toFixed(1));
}

export function buildReal5PillarRecommendations({
  shopifyProducts = [],
  mongoProfiles = [],
  hiddenCostSummary = null,
  orderSummary30d = null,
  saleCampaigns = [],
}) {
  const realOrdersMap = new Map();
  const orderProducts = orderSummary30d?.data?.products || orderSummary30d?.products || [];
  for (const op of orderProducts) {
    const key = normalizeProductId(op.productId);
    if (!key) continue;
    const prev = realOrdersMap.get(key) || { unitsSold: 0, netSales: 0, netProfit: 0 };
    realOrdersMap.set(key, {
      unitsSold: prev.unitsSold + Number(op.unitsSold || 0),
      netSales: prev.netSales + Number(op.netSales || 0),
      netProfit: prev.netProfit + Number(op.netProfit || 0),
    });
  }

  // Active or latest merchant sale campaigns per normalized productId
  const campaignByProduct = new Map();
  for (const camp of saleCampaigns || []) {
    if (camp.type === "competitor") continue;
    for (const sp of camp.selectedProducts || []) {
      const key = normalizeProductId(sp.productId);
      if (!key) continue;
      if (!campaignByProduct.has(key) || camp.status === "active") {
        campaignByProduct.set(key, camp);
      }
    }
  }

  const savedProfiles = (mongoProfiles || []).filter(
    (p) =>
      p.productId &&
      !String(p.productId).startsWith("comp-") &&
      !["SSD-01", "PLB-02", "MPC-03", "WNE-04", "OGT-05"].includes(p.sku)
  );

  const catalog = [];

  const shopifyLookup = buildShopifyProductLookup(shopifyProducts);

  if (savedProfiles.length > 0) {
    for (const sp of savedProfiles) {
      const { product: matchedShopify, variant: matchedVariant, imageUrl: shopifyImg } =
        findShopifyMatch(shopifyLookup, {
          productId: sp.productId,
          variantId: sp.variantId,
          sku: sp.sku,
          title: sp.title,
        });

      const savedSalePrice = Number(sp.salePrice);
      const liveVariantPrice = parseFloat(matchedVariant?.price);
      const eco = calculateMerchantEconomics(sp, {
        hiddenCostSummary,
        liveSalePrice:
          Number.isFinite(savedSalePrice) && savedSalePrice > 0
            ? savedSalePrice
            : Number.isFinite(liveVariantPrice) && liveVariantPrice > 0
              ? liveVariantPrice
              : null,
      });

      const stockOnHand =
        matchedVariant?.inventoryQuantity !== undefined &&
          matchedVariant?.inventoryQuantity !== null
          ? Math.max(0, Number(matchedVariant.inventoryQuantity))
          : Math.max(0, Number(sp.inventoryQuantity ?? sp.inventoryCount ?? 0));

      const ord = realOrdersMap.get(normalizeProductId(sp.productId));
      const units30d = ord ? ord.unitsSold : Number(sp.monthlyUnits ?? sp.monthlyVolume ?? 0);
      const realProfit30d = ord ? ord.netProfit : round2(eco.netProfit * units30d);

      const rawComps =
        Array.isArray(sp.competitors) && sp.competitors.length > 0
          ? sp.competitors
          : sp.competitor && (sp.competitor.salePrice > 0 || sp.competitor.storeName)
            ? [sp.competitor]
            : [];
      const firstComp = rawComps.find((c) => Number(c.salePrice) > 0) || null;

      catalog.push({
        productId: sp.productId,
        variantId: sp.variantId || matchedVariant?.id || "",
        title: sp.title || matchedShopify?.title || "Untitled Product",
        sku: sp.sku || matchedVariant?.sku || "N/A",
        vendor: sp.vendor || matchedShopify?.vendor || "Primary Supplier",
        imageUrl: sp.imageUrl || shopifyImg || "",
        eco,
        previousCost: Number(sp.previousCost || 0),
        stockOnHand,
        units30d,
        realProfit30d,
        competitor: firstComp
          ? {
            storeName: firstComp.storeName || firstComp.name || "Competitor",
            salePrice: Number(firstComp.salePrice),
          }
          : null,
        campaign: campaignByProduct.get(normalizeProductId(sp.productId)) || null,
      });
    }
  }

  const items = [];
  const seenRecIds = new Map();

  for (const item of catalog) {
    const normProdId = normalizeProductId(item.productId);
    const normVarId = item.variantId ? normalizeProductId(item.variantId) : "";
    const rawBaseId = `rec-product-${normProdId || item.sku || "item"}${normVarId ? `-${normVarId}` : ""}`;
    const seenCount = seenRecIds.get(rawBaseId) || 0;
    seenRecIds.set(rawBaseId, seenCount + 1);
    const recId = seenCount === 0 ? rawBaseId : `${rawBaseId}-${seenCount + 1}`;

    const productRecs = [];
    const { eco, stockOnHand, units30d, competitor, campaign } = item;
    const price = Math.max(0.01, eco.salePrice);
    const totalCost = eco.totalCost;
    const unitProfit = eco.netProfit;
    const margin = eco.netMarginPercent;
    const effectiveVolume = Math.max(units30d, stockOnHand > 0 ? Math.min(stockOnHand, 20) : 10);

    const nonGatewayCost = round2(totalCost - eco.gatewayFee);
    const breakEvenPrice = round2(
      (nonGatewayCost + eco.gatewayFixed) / Math.max(0.1, 1 - eco.gatewayRate)
    );
    const maxSafeDiscountPct =
      price > breakEvenPrice ? round1(((price - breakEvenPrice) / price) * 100) : 0;
    const trappedCapital = round2(stockOnHand * eco.cogs);

    const compGap = competitor ? round2(competitor.salePrice - price) : null;
    const signals5Pillar = {
      profit: `Unit profit $${unitProfit.toFixed(2)} (${margin}% margin) • 30d real profit: $${item.realProfit30d.toFixed(2)}`,
      cost: `Loaded cost $${totalCost.toFixed(2)} (COGS $${eco.cogs.toFixed(2)}, Ship $${eco.shippingCost.toFixed(2)}, Pkg $${eco.pkgLabor.toFixed(2)}, Fee $${eco.gatewayFee.toFixed(2)}, Ads $${eco.adSpendPerUnit.toFixed(2)}) • Capital tied: $${trappedCapital.toFixed(2)}`,
      pricing: `Current price $${price.toFixed(2)} vs break-even $${breakEvenPrice.toFixed(2)} • Max safe discount: ${maxSafeDiscountPct}%`,
      competitor: competitor
        ? `${competitor.storeName} at $${competitor.salePrice.toFixed(2)} (${compGap >= 0 ? `+$${compGap.toFixed(2)} above you` : `-$${Math.abs(compGap).toFixed(2)} below you`})`
        : "No competitor benchmark saved yet (add in Competitor Price Intelligence)",
      forecasting: `Live stock: ${stockOnHand} units • 30d orders: ${units30d} units${campaign ? ` • Sale "${campaign.saleName}" (${campaign.discountPercent}% OFF)` : ""}`,
    };

    const beforeEco = {
      price: round2(price),
      cost: round2(totalCost),
      profit: round2(unitProfit),
      margin: round1(margin),
    };

    // 1. Discontinue / Liquidate Dead Stock (losing money or trapped capital with poor margin)
    if (unitProfit <= 0 && stockOnHand > 0) {
      const clearPrice = round2(price * 0.85);
      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Discontinue Product",
        urgency: "CRITICAL_ACTION",
        urgencyLabel: "Critical Action",
        pillarLabel: "Profit · Cost · Inventory",
        pillars: ["Profit", "Cost", "Pricing", "Competitor", "Forecasting"],
        title: `Stop losing $${Math.abs(unitProfit).toFixed(2)}/unit on ${item.title} & free $${trappedCapital.toFixed(2)} capital`,
        summary: `Every unit sold loses $${Math.abs(unitProfit).toFixed(2)} (${margin}% margin) while ${stockOnHand} units trap $${trappedCapital.toFixed(2)} in COGS.`,
        projectedMonthlyProfitLift: round2(Math.abs(unitProfit) * Math.max(1, units30d)),
        projectedMarginLiftPoints: round1(Math.abs(margin)),
        trappedCapitalLiberated: trappedCapital,
        targetModule: "/app/inventory-profit-intelligence",
        targetModuleLabel: "Inventory Profit Intelligence",
        actionSteps: [
          `Pause all reorders from ${item.vendor} immediately.`,
          `Raise price above $${breakEvenPrice.toFixed(2)} break-even or run a clearance bundle at $${clearPrice.toFixed(2)} to recover cash.`,
          "Reinvest freed working capital into higher-margin Star SKUs.",
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: {
            price: breakEvenPrice,
            cost: round2(totalCost),
            profit: 0,
            margin: 0,
          },
        },
      });
    }

    // 2. Raise Price (when margin < 28% OR a real competitor is priced higher leaving free margin headroom)
    const compHasHeadroom = competitor && competitor.salePrice > price * 1.03;
    if (compHasHeadroom || margin < 20) {
      const target25Price = round2(
        (nonGatewayCost + eco.gatewayFixed) / Math.max(0.1, 0.75 - eco.gatewayRate)
      );
      const recommendedPrice = compHasHeadroom
        ? round2(Math.max(price * 1.03, Math.min(competitor.salePrice - 0.5, Math.max(price * 1.08, target25Price))))
        : round2(Math.max(price * 1.08, target25Price));

      if (recommendedPrice > price + 0.5) {
        const newGw = round2(recommendedPrice * eco.gatewayRate + eco.gatewayFixed);
        const newCost = round2(nonGatewayCost + newGw);
        const newProfit = round2(recommendedPrice - newCost);
        const newMargin = round1((newProfit / recommendedPrice) * 100);
        const liftPerUnit = round2(newProfit - unitProfit);

        productRecs.push({
          id: recId,
          productId: item.productId,
          sku: item.sku,
          productTitle: item.title,
          imageUrl: item.imageUrl,
          actionType: "Raise Price",
          urgency: unitProfit <= 0 ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
          urgencyLabel: unitProfit <= 0 ? "Critical Action" : "High Leverage",
          pillarLabel: "Profit · Pricing · Competitor",
          pillars: ["Profit", "Cost", "Pricing", "Competitor", "Forecasting"],
          title: `Raise ${item.title} from $${price.toFixed(2)} to $${recommendedPrice.toFixed(2)} (+$${liftPerUnit.toFixed(2)}/unit)`,
          summary: competitor
            ? `Looking only at unit margin (${margin}%) might tempt you to cut costs—but ${competitor.storeName} sells at $${competitor.salePrice.toFixed(2)}. Raising to $${recommendedPrice.toFixed(2)} adds +$${liftPerUnit.toFixed(2)}/unit while staying $${(competitor.salePrice - recommendedPrice).toFixed(2)} cheaper.`
            : `Current margin is ${margin}%. Raising price to $${recommendedPrice.toFixed(2)} lifts net margin to ${newMargin}%.`,
          projectedMonthlyProfitLift: round2(liftPerUnit * effectiveVolume),
          projectedMarginLiftPoints: round1(newMargin - margin),
          trappedCapitalLiberated: 0,
          targetModule: "/app/smart-pricing-advisor",
          targetModuleLabel: "Smart Pricing Advisor",
          actionSteps: [
            `Update selling price to $${recommendedPrice.toFixed(2)} in Smart Pricing Advisor.`,
            competitor
              ? `Keep $${(competitor.salePrice - recommendedPrice).toFixed(2)} price advantage below ${competitor.storeName} ($${competitor.salePrice.toFixed(2)}).`
              : "Monitor conversion rate over the next 7 days.",
          ],
          signals5Pillar,
          waterfall: {
            before: beforeEco,
            after: {
              price: recommendedPrice,
              cost: newCost,
              profit: newProfit,
              margin: newMargin,
            },
          },
        });
      }
    }

    // 2b. Beat Competitor Value (when a real competitor is priced lower than you)
    if (competitor && competitor.salePrice < price * 0.95) {
      const gapBelow = round2(price - competitor.salePrice);
      const targetMatchPrice = round2(Math.max(breakEvenPrice, competitor.salePrice));
      const newGw = round2(targetMatchPrice * eco.gatewayRate + eco.gatewayFixed);
      const newCost = round2(nonGatewayCost + newGw);
      const newProfit = round2(targetMatchPrice - newCost);
      const newMargin = targetMatchPrice > 0 ? round1((newProfit / targetMatchPrice) * 100) : 0;

      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Beat Competitor Value",
        urgency: "HIGH_LEVERAGE",
        urgencyLabel: "High Leverage",
        pillarLabel: "Competitor · Pricing · Profit",
        pillars: ["Profit", "Cost", "Pricing", "Competitor", "Forecasting"],
        title: `${competitor.storeName} undercuts ${item.title} by $${gapBelow.toFixed(2)} ($${competitor.salePrice.toFixed(2)} vs $${price.toFixed(2)})`,
        summary: `Rather than blindly matching $${competitor.salePrice.toFixed(2)} (which yields ${newMargin}% margin), verify your $${breakEvenPrice.toFixed(2)} break-even floor or offer a value bundle.`,
        projectedMonthlyProfitLift: round2(Math.max(0, newProfit) * effectiveVolume * 0.2),
        projectedMarginLiftPoints: 0,
        trappedCapitalLiberated: 0,
        targetModule: "/app/competitor-price-intelligence",
        targetModuleLabel: "Competitor Price Intelligence",
        actionSteps: [
          `Compare full loaded costs vs ${competitor.storeName} in Competitor Price Intelligence.`,
          `Avoid dropping below your $${breakEvenPrice.toFixed(2)} break-even floor.`,
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: {
            price: targetMatchPrice,
            cost: newCost,
            profit: newProfit,
            margin: newMargin,
          },
        },
      });
    }

    // 3. Exclude from Discounts (when maxSafeDiscountPct is low or active campaign exceeds safe discount)
    const unsafeCampaign = campaign && Number(campaign.discountPercent || 0) > maxSafeDiscountPct;
    if (maxSafeDiscountPct < 15 || unsafeCampaign) {
      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Exclude from Discounts",
        urgency: unsafeCampaign ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
        urgencyLabel: unsafeCampaign ? "Critical Action" : "High Leverage",
        pillarLabel: "Pricing · Forecasting",
        pillars: ["Profit", "Cost", "Pricing", "Forecasting"],
        title: unsafeCampaign
          ? `Cap "${campaign.saleName}" (${campaign.discountPercent}% OFF) — exceeds ${maxSafeDiscountPct}% safe ceiling`
          : `Cap discounts on ${item.title} at ${maxSafeDiscountPct}% max`,
        summary: `Break-even floor is $${breakEvenPrice.toFixed(2)}. Any discount above ${maxSafeDiscountPct}% turns unit profit negative.`,
        projectedMonthlyProfitLift: round2(Math.max(1, price * 0.1 * effectiveVolume)),
        projectedMarginLiftPoints: 5.0,
        trappedCapitalLiberated: 0,
        targetModule: "/app/discount-impact-analyzer",
        targetModuleLabel: "Discount Impact Analyzer",
        actionSteps: [
          `Cap promotional discounts at ${Math.max(0, Math.floor(maxSafeDiscountPct))}% in Discount Impact Analyzer.`,
          "Exclude this SKU from store-wide 15%–25% promo codes.",
        ],
        signals5Pillar,
        waterfall: {
          before: {
            price: round2(price * 0.8),
            cost: round2(totalCost),
            profit: round2(price * 0.8 - totalCost),
            margin: round1(((price * 0.8 - totalCost) / Math.max(0.01, price * 0.8)) * 100),
          },
          after: beforeEco,
        },
      });
    }

    // 4. Renegotiate Supplier (when COGS > 35% of price or COGS increased vs previousCost)
    const cogsIncreased = item.previousCost > 0 && eco.cogs > item.previousCost * 1.02;
    if (eco.cogs > 0 && (eco.cogs / price > 0.35 || cogsIncreased)) {
      const targetCogs = round2(eco.cogs * 0.9);
      const cogsSavings = round2(eco.cogs - targetCogs);
      const newCost = round2(totalCost - cogsSavings);
      const newProfit = round2(price - newCost);
      const newMargin = round1((newProfit / price) * 100);

      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Renegotiate Supplier",
        urgency: cogsIncreased ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
        urgencyLabel: cogsIncreased ? "Critical Action" : "High Leverage",
        pillarLabel: "Cost · Profit",
        pillars: ["Profit", "Cost", "Forecasting"],
        title: `Negotiate 10% COGS cut with ${item.vendor} on ${item.title} (-$${cogsSavings.toFixed(2)}/unit)`,
        summary: cogsIncreased
          ? `Supplier COGS rose from $${item.previousCost.toFixed(2)} to $${eco.cogs.toFixed(2)}/unit, squeezing margin.`
          : `COGS ($${eco.cogs.toFixed(2)}) consumes ${round1((eco.cogs / price) * 100)}% of selling price.`,
        projectedMonthlyProfitLift: round2(cogsSavings * effectiveVolume),
        projectedMarginLiftPoints: round1(newMargin - margin),
        trappedCapitalLiberated: round2(cogsSavings * stockOnHand),
        targetModule: "/app/supplier-cost-tracker",
        targetModuleLabel: "Supplier Cost Tracker",
        actionSteps: [
          `Request a 10% volume tier discount ($${targetCogs.toFixed(2)}/unit) from ${item.vendor}.`,
          "Compare backup supplier quotes in Supplier Cost Tracker.",
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: {
            price: round2(price),
            cost: newCost,
            profit: newProfit,
            margin: newMargin,
          },
        },
      });
    }

    // 5. Cut Ad CAC (when Ad Spend > 22% of price and margin < 25%)
    if (eco.adSpendPerUnit / price > 0.22 && margin < 25) {
      const targetAd = round2(eco.adSpendPerUnit * 0.75);
      const adSavings = round2(eco.adSpendPerUnit - targetAd);
      const newCost = round2(totalCost - adSavings);
      const newProfit = round2(price - newCost);
      const newMargin = round1((newProfit / price) * 100);

      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Cut Ad CAC",
        urgency: "HIGH_LEVERAGE",
        urgencyLabel: "High Leverage",
        pillarLabel: "Profit · Cost",
        pillars: ["Profit", "Cost", "Forecasting"],
        title: `Trim Ad CAC by 25% on ${item.title} (+$${adSavings.toFixed(2)}/unit)`,
        summary: `Ad spend ($${eco.adSpendPerUnit.toFixed(2)}/unit) is ${round1((eco.adSpendPerUnit / price) * 100)}% of revenue while net margin is ${margin}%.`,
        projectedMonthlyProfitLift: round2(adSavings * effectiveVolume),
        projectedMarginLiftPoints: round1(newMargin - margin),
        trappedCapitalLiberated: 0,
        targetModule: "/app/profit-leakage-detector",
        targetModuleLabel: "Profit Leakage Detector",
        actionSteps: [
          "Pause underperforming ad sets where CPA exceeds unit contribution.",
          "Shift budget toward higher-margin Star SKUs.",
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: {
            price: round2(price),
            cost: newCost,
            profit: newProfit,
            margin: newMargin,
          },
        },
      });
    }

    // 5b. Audit Hidden Costs (when Shipping + Pkg/Labor + Returns consume >= 15% of selling price)
    const hiddenDrain = round2(eco.pkgLabor + eco.shippingCost + eco.returnLoss);
    if (hiddenDrain >= price * 0.15) {
      const targetDrain = round2(hiddenDrain * 0.8);
      const savedPerUnit = round2(hiddenDrain - targetDrain);
      const newCost = round2(totalCost - savedPerUnit);
      const newProfit = round2(price - newCost);
      const newMargin = round1((newProfit / price) * 100);

      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Audit Hidden Costs",
        urgency: "HIGH_LEVERAGE",
        urgencyLabel: "High Leverage",
        pillarLabel: "Cost · Profit",
        pillars: ["Profit", "Cost", "Pricing"],
        title: `Cut hidden fulfillment & return drain on ${item.title} (-$${savedPerUnit.toFixed(2)}/unit)`,
        summary: `Shipping ($${eco.shippingCost.toFixed(2)}), packaging/labor ($${eco.pkgLabor.toFixed(2)}), and returns ($${eco.returnLoss.toFixed(2)}) eat ${round1((hiddenDrain / price) * 100)}% of selling price.`,
        projectedMonthlyProfitLift: round2(savedPerUnit * effectiveVolume),
        projectedMarginLiftPoints: round1(newMargin - margin),
        trappedCapitalLiberated: 0,
        targetModule: "/app/hidden-cost-detector",
        targetModuleLabel: "Hidden Cost Detector",
        actionSteps: [
          "Review packaging, handling labor, and carrier shipping rates in Hidden Cost Detector.",
          "Recover shipping deficits via flat-rate shipping or higher free-shipping threshold.",
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: {
            price: round2(price),
            cost: newCost,
            profit: newProfit,
            margin: newMargin,
          },
        },
      });
    }

    // 6. Scale & Reorder (Star SKU with strong margin >= 25% and low/healthy stock)
    if (margin >= 25 && unitProfit > 0) {
      const extraUnits = Math.max(10, Math.round(effectiveVolume * 0.25));
      productRecs.push({
        id: recId,
        productId: item.productId,
        sku: item.sku,
        productTitle: item.title,
        imageUrl: item.imageUrl,
        actionType: "Scale & Reorder",
        urgency: "GROWTH_OPPORTUNITY",
        urgencyLabel: "Growth Opportunity",
        pillarLabel: "Profit · Forecasting",
        pillars: ["Profit", "Cost", "Pricing", "Forecasting"],
        title: `Scale ${item.title} (${margin}% net margin • $${unitProfit.toFixed(2)}/unit profit)`,
        summary:
          stockOnHand <= 15
            ? `High-margin Star SKU only has ${stockOnHand} units left — reorder now to prevent stockouts.`
            : `Strong ${margin}% net margin with ${stockOnHand} units ready to scale via targeted promotions.`,
        projectedMonthlyProfitLift: round2(unitProfit * extraUnits),
        projectedMarginLiftPoints: 0,
        trappedCapitalLiberated: 0,
        targetModule: "/app/sales-forecasting",
        targetModuleLabel: "AI Sales Forecasting",
        actionSteps: [
          stockOnHand <= 15
            ? `Reorder inventory from ${item.vendor} before stock runs out.`
            : `Run a controlled ${Math.min(10, Math.floor(maxSafeDiscountPct))}% sale in AI Sales Forecasting to grow volume.`,
          "Allocate working capital freed from low-profit SKUs here.",
        ],
        signals5Pillar,
        waterfall: {
          before: beforeEco,
          after: beforeEco,
        },
      });
    }

    // Consolidate into ONE all-over recommendation card per product
    if (productRecs.length > 0) {
      const urgencyWeight = { CRITICAL_ACTION: 3, HIGH_LEVERAGE: 2, GROWTH_OPPORTUNITY: 1 };
      productRecs.sort((a, b) => {
        const uDiff = (urgencyWeight[b.urgency] || 0) - (urgencyWeight[a.urgency] || 0);
        if (uDiff !== 0) return uDiff;
        return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
      });

      const primary = productRecs[0];
      const mergedSteps = [...(primary.actionSteps || [])];
      for (const secondary of productRecs.slice(1)) {
        for (const step of secondary.actionSteps || []) {
          if (!mergedSteps.includes(step) && mergedSteps.length < 5) {
            mergedSteps.push(step);
          }
        }
      }

      items.push({
        ...primary,
        pillars: ["Profit", "Cost", "Pricing", "Competitor", "Forecasting"],
        actionSteps: mergedSteps,
      });
    }
  }

  // Sort by urgency weight then monthly profit lift
  const urgencyRank = { CRITICAL_ACTION: 3, HIGH_LEVERAGE: 2, GROWTH_OPPORTUNITY: 1 };
  items.sort((a, b) => {
    const uDiff = (urgencyRank[b.urgency] || 0) - (urgencyRank[a.urgency] || 0);
    if (uDiff !== 0) return uDiff;
    return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
  });

  const summary = {
    totalCount: items.length,
    criticalCount: items.filter((i) => i.urgency === "CRITICAL_ACTION").length,
    highLeverageCount: items.filter((i) => i.urgency === "HIGH_LEVERAGE").length,
    growthCount: items.filter((i) => i.urgency === "GROWTH_OPPORTUNITY").length,
    totalMonthlyProfitLift: round2(
      items.reduce((s, i) => s + Number(i.projectedMonthlyProfitLift || 0), 0)
    ),
    totalTrappedCapital: round2(
      items.reduce((s, i) => s + Number(i.trappedCapitalLiberated || 0), 0)
    ),
  };

  return { summary, items };
}
