/**
 * AI Business Recommendations Service
 * Implements Module #11 (AI Business Recommendations) from MarginPilot AI.
 * Synthesizes all 5 core intelligence pillars together:
 *   1. Profit (True net unit profit, margin %, return loss, ad CAC)
 *   2. Cost (COGS, supplier cost hikes, shipping, gateway fees, trapped inventory)
 *   3. Pricing (Current price vs smart target price, break-even floor, discount safety)
 *   4. Competitor (Competitor selling price, price gap, market ceiling)
 *   5. Forecasting (Demand velocity trend, 30/90-day projected units, stockout runway)
 *
 * Produces concrete, prioritized actions: Raise Price, Discontinue Product,
 * Renegotiate Supplier Cost, Exclude from Discounts, Liquidate Dead Stock, and Scale & Reorder.
 */

function generateBusinessRecommendations(products = []) {
  const recommendations = [];
  const list = Array.isArray(products) ? products : [];

  list.forEach((p) => {
    const salePrice = Number(p.salePrice || 50);
    const cogs = Number(p.cogs || 15);
    const prevCogs = Number(p.previousCost || cogs * 0.9);
    const shipping = Number(p.shippingCost || 6.5);
    const gateway = Number((salePrice * 0.029 + 0.3).toFixed(2));
    const adSpend = Number(p.adSpendPerUnit || 12);
    const returnLoss = Number(p.amortizedReturnLoss || p.returnLoss || 0.75);
    const volume = Number(p.monthlyVolume || 100);
    const stock = Number(p.stockOnHand !== undefined ? p.stockOnHand : 150);

    // Forecasting signals
    const trendVelocity = Number(p.trendVelocity || 1.0); // e.g. 1.15 = +15%, 0.82 = -18%
    const forecastTrendPct = Number(((trendVelocity - 1) * 100).toFixed(1));
    const projected30dUnits = Math.max(1, Math.round(volume * trendVelocity));
    const projected90dUnits = Math.max(1, Math.round(projected30dUnits * 3));
    const daysOfSupply = volume > 0 ? Math.round(stock / (volume / 30)) : 999;

    // Profit & Cost calculations
    const unitLoadedCost = Number((cogs + shipping + gateway + adSpend + returnLoss).toFixed(2));
    const unitNetProfit = Number((salePrice - unitLoadedCost).toFixed(2));
    const netMargin = salePrice > 0 ? Number(((unitNetProfit / salePrice) * 100).toFixed(1)) : 0;
    const trappedWholesale = Number((stock * cogs).toFixed(2));
    const breakEvenPrice = Number((unitLoadedCost / 0.971).toFixed(2));

    // Competitor signals (aggregated across ALL saved competitors for this product)
    const rawCompetitors =
      Array.isArray(p.competitors) && p.competitors.length > 0
        ? p.competitors
        : p.competitor && (p.competitor.salePrice > 0 || p.competitor.storeName || p.competitor.name)
          ? [p.competitor]
          : [{ storeName: "Market Rival", salePrice: Number((salePrice * 1.08).toFixed(2)) }];

    const allCompetitors = rawCompetitors
      .map((c, idx) => {
        const cPrice = Number(c.salePrice || salePrice * 1.08);
        const cName = c.storeName || c.name || `Competitor ${idx + 1}`;
        const pRatio = cPrice > 0 ? salePrice / cPrice : 1;
        const eFactor = Math.max(0.7, Math.min(1.45, Math.pow(pRatio, 1.35)));
        const cVol = Number(c.monthlyUnits || Math.max(10, Math.round(volume * eFactor)));
        const cRev = Number((cPrice * cVol).toFixed(2));
        const cGw = Number((cPrice * Number(c.paymentGatewayRate ?? 0.029) + Number(c.paymentGatewayFixed ?? 0.3)).toFixed(2));
        const explicitCost =
          c.totalDeductions !== undefined && Number(c.totalDeductions) > 0
            ? Number(c.totalDeductions)
            : c.totalDeliveredCost !== undefined && Number(c.totalDeliveredCost) > 0
              ? Number(c.totalDeliveredCost)
              : null;
        const cUnitCost =
          explicitCost !== null
            ? explicitCost
            : Number((cogs * 0.94 + shipping * 0.95 + cGw + adSpend * 0.92 + returnLoss).toFixed(2));
        const cUnitProfit =
          c.netProfit !== undefined && !isNaN(Number(c.netProfit))
            ? Number(parseFloat(c.netProfit).toFixed(2))
            : Number((cPrice - cUnitCost).toFixed(2));
        const cMonthlyProfit = Number((cUnitProfit * cVol).toFixed(2));
        const cMargin =
          c.netMarginPercent !== undefined && !isNaN(Number(c.netMarginPercent))
            ? Number(parseFloat(c.netMarginPercent).toFixed(1))
            : cPrice > 0
              ? Number(((cUnitProfit / cPrice) * 100).toFixed(1))
              : 0;
        return {
          competitorId: c.competitorId || `comp-${idx + 1}`,
          storeName: cName,
          salePrice: Number(cPrice.toFixed(2)),
          units: cVol,
          revenue: cRev,
          unitCost: cUnitCost,
          unitProfit: cUnitProfit,
          monthlyProfit: cMonthlyProfit,
          margin: cMargin,
        };
      })
      .filter((c) => c.salePrice > 0);

    const sortedByPrice = [...allCompetitors].sort((a, b) => a.salePrice - b.salePrice);
    const lowestComp = sortedByPrice[0] || { storeName: "Market Rival", salePrice: salePrice * 1.08 };
    const highestComp = sortedByPrice[sortedByPrice.length - 1] || lowestComp;
    const avgCompPrice =
      allCompetitors.length > 0
        ? Number((allCompetitors.reduce((s, c) => s + c.salePrice, 0) / allCompetitors.length).toFixed(2))
        : Number((salePrice * 1.08).toFixed(2));

    const compPrice = avgCompPrice;
    const minCompPrice = lowestComp.salePrice;
    const maxCompPrice = highestComp.salePrice;
    const compGap = Number((compPrice - salePrice).toFixed(2)); // >0 means we are cheaper than rival average
    const compName =
      allCompetitors.length > 1
        ? `${allCompetitors.length} Rivals (${allCompetitors.map((c) => c.storeName).slice(0, 3).join(", ")}${allCompetitors.length > 3 ? "…" : ""})`
        : lowestComp.storeName;
    const compOutOfStockCount = Number(p.competitor?.outOfStockCount || 0);

    // Our Sales, Revenue & Profit Metrics
    const monthlyRevenue = Number((salePrice * volume).toFixed(2));
    const monthlyNetProfit = Number((unitNetProfit * volume).toFixed(2));
    const adSpendRatio = salePrice > 0 ? Number(((adSpend / salePrice) * 100).toFixed(1)) : 0;
    const hiddenCostRatio = salePrice > 0 ? Number((((shipping + gateway + returnLoss) / salePrice) * 100).toFixed(1)) : 0;

    // Competitor Selling, Revenue & Profit Benchmark (averaged across all competitors)
    const estCompMonthlyVolume =
      allCompetitors.length > 0
        ? Math.round(allCompetitors.reduce((s, c) => s + c.units, 0) / allCompetitors.length)
        : volume;
    const estCompMonthlyRevenue =
      allCompetitors.length > 0
        ? Number((allCompetitors.reduce((s, c) => s + c.revenue, 0) / allCompetitors.length).toFixed(2))
        : 0;
    const estCompMonthlyProfit =
      allCompetitors.length > 0
        ? Number((allCompetitors.reduce((s, c) => s + c.monthlyProfit, 0) / allCompetitors.length).toFixed(2))
        : 0;
    const estCompMargin =
      allCompetitors.length > 0
        ? Number((allCompetitors.reduce((s, c) => s + c.margin, 0) / allCompetitors.length).toFixed(1))
        : 0;
    const revenueGapVsComp = Number((estCompMonthlyRevenue - monthlyRevenue).toFixed(2));
    const profitGapVsComp = Number((estCompMonthlyProfit - monthlyNetProfit).toFixed(2));

    const salesComparison = {
      ourUnits: volume,
      ourRevenue: monthlyRevenue,
      ourProfit: monthlyNetProfit,
      ourMargin: netMargin,
      compName,
      compPrice,
      minCompPrice,
      maxCompPrice,
      compUnits: estCompMonthlyVolume,
      compRevenue: estCompMonthlyRevenue,
      compProfit: estCompMonthlyProfit,
      compMargin: estCompMargin,
      revenueGap: revenueGapVsComp,
      profitGap: profitGapVsComp,
      competitors: allCompetitors,
    };

    // Helper: 5-Pillar Context attached to every recommendation
    const build5PillarSignals = () => ({
      profit: `${netMargin}% margin ($${monthlyNetProfit.toLocaleString()}/mo on $${monthlyRevenue.toLocaleString()} rev)`,
      cost: `COGS $${cogs.toFixed(2)} (${cogs > prevCogs ? `+$${(cogs - prevCogs).toFixed(2)} hike` : "stable"}), loaded $${unitLoadedCost.toFixed(2)}`,
      pricing: `Retail $${salePrice.toFixed(2)} vs break-even $${breakEvenPrice.toFixed(2)}`,
      competitor:
        allCompetitors.length > 1
          ? `${allCompetitors.length} rivals: $${minCompPrice.toFixed(2)}–$${maxCompPrice.toFixed(2)} (avg $${compPrice.toFixed(2)}, ${estCompMargin}% avg margin)`
          : `${compName} $${compPrice.toFixed(2)} (~$${estCompMonthlyRevenue.toLocaleString()} rev, ${estCompMargin}% margin)`,
      forecasting: `${forecastTrendPct >= 0 ? "+" : ""}${forecastTrendPct}% demand trend (${projected30dUnits} units/30d, ${daysOfSupply}d stock)`,
    });

    // 1. DISCONTINUE / SUNSET UNPROFITABLE PRODUCT
    // Triggered when profit is negative or near-zero (<3%), competitor ceiling blocks raising price, and forecast is declining or dead stock is high
    if (netMargin < 3 && (compPrice <= salePrice + 1 || forecastTrendPct < 0)) {
      const monthlyLossPrevented = Number(
        (Math.abs(Math.min(0, unitNetProfit)) * volume + (stock * cogs * 0.02)).toFixed(2)
      );
      const liquidationPrice = Number((salePrice * 0.8).toFixed(2));
      const cashRecovered = Number((liquidationPrice * stock).toFixed(2));
      const effectiveLift = Math.max(monthlyLossPrevented, Number((cashRecovered * 0.08).toFixed(2)));

      recommendations.push({
        id: `rec-discontinue-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Discontinue Product",
        pillar: "DISCONTINUE_PRODUCT",
        pillarLabel: "Catalog Rationalization",
        urgency: "CRITICAL_ACTION",
        urgencyLabel: "Critical Action",
        urgencyTone: "critical",
        title: `Discontinue ${p.title} & liquidate ${stock} remaining units`,
        summary: `This SKU loses money or barely breaks even (${netMargin}% net margin, $${unitNetProfit.toFixed(2)}/unit) while supplier COGS rose to $${cogs.toFixed(2)}. Raising price to break-even ($${breakEvenPrice.toFixed(2)}) would exceed competitor pricing ($${compPrice.toFixed(2)}), and 30-day demand is ${forecastTrendPct >= 0 ? "flat" : `declining ${forecastTrendPct}%`}.`,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Pause all paid ad spend ($${adSpend.toFixed(2)}/unit) on ${p.sku} immediately to stop negative-ROAS cash burn.`,
          `Run a final 20% clearance markdown ($${liquidationPrice.toFixed(2)}) to convert ${stock} units into ~$${cashRecovered.toLocaleString()} cash.`,
          `Archive SKU in Shopify once stock hits zero and reallocate budget to top-tier profit winners.`,
        ],
        projectedMonthlyProfitLift: effectiveLift,
        projectedMarginLiftPoints: Number(Math.abs(Math.min(0, netMargin)) + 4.5),
        trappedCapitalLiberated: trappedWholesale,
        targetModule: "/app/product-profitability-ranking",
        targetModuleLabel: "Product Profitability Ranking",
        ctaText: "Review in Profitability Ranking",
        crossSignals: [
          { module: "Profit", signal: `${netMargin}% margin ($${unitNetProfit.toFixed(2)}/u)` },
          { module: "Cost", signal: `COGS $${cogs.toFixed(2)} (+$${(cogs - prevCogs).toFixed(2)})` },
          { module: "Pricing", signal: `Break-even $${breakEvenPrice.toFixed(2)}` },
          { module: "Competitor", signal: `Rival $${compPrice.toFixed(2)}` },
          { module: "Forecasting", signal: `${forecastTrendPct}% trend, ${daysOfSupply}d stock` },
        ],
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend: 0, returnLoss, profit: Number((unitNetProfit + adSpend).toFixed(2)), margin: Number((((unitNetProfit + adSpend) / salePrice) * 100).toFixed(1)) },
      });
    }

    // 2. SUPPLIER COST HIKE RENEGOTIATION
    const cogsDiff = Number((cogs - prevCogs).toFixed(2));
    if (cogsDiff > 1.0 && volume >= 50) {
      const monthlySacrificed = Number((cogsDiff * volume).toFixed(2));
      recommendations.push({
        id: `rec-supplier-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Renegotiate Supplier",
        pillar: "SUPPLIER_RENEGOTIATION",
        pillarLabel: "Supplier Cost Defense",
        urgency: cogsDiff > 3.0 ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
        urgencyLabel: cogsDiff > 3.0 ? "Critical Action" : "High Leverage",
        urgencyTone: cogsDiff > 3.0 ? "critical" : "warning",
        title: `Renegotiate +$${cogsDiff.toFixed(2)}/unit wholesale hike with ${p.vendor || "Supplier"}`,
        summary: `Supplier raised COGS from $${prevCogs.toFixed(2)} to $${cogs.toFixed(2)} (+${((cogsDiff / Math.max(1, prevCogs)) * 100).toFixed(1)}%), draining $${monthlySacrificed.toLocaleString()}/mo. Forecast projects ${projected90dUnits} units over 90 days—use that PO volume to lock a lower tier rate instead of absorbing the hike.`,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Commit to a 90-day Purchase Order of ${projected90dUnits} units (based on AI Sales Forecast) to negotiate COGS back toward $${prevCogs.toFixed(2)}.`,
          `Request dual-source quotes if ${p.vendor || "the supplier"} refuses to roll back at least 50% of the +$${cogsDiff.toFixed(2)} increase.`,
          `If wholesale stays at $${cogs.toFixed(2)}, pair with a $${Math.min(compPrice - 0.01, salePrice + cogsDiff).toFixed(2)} retail adjustment.`,
        ],
        negotiationScript: `Hi ${p.vendor || "Team"}, our 90-day demand forecast for ${p.title} (${p.sku}) is ${projected90dUnits} units. At the new $${cogs.toFixed(2)} unit cost, our retail margin compresses against the $${compPrice.toFixed(2)} market ceiling. If we lock a ${projected90dUnits}-unit PO commitment today, can you revert our tier price to $${prevCogs.toFixed(2)}?`,
        projectedMonthlyProfitLift: monthlySacrificed,
        projectedMarginLiftPoints: Number(((cogsDiff / salePrice) * 100).toFixed(1)),
        targetModule: "/app/supplier-cost-tracker",
        targetModuleLabel: "Supplier Cost Tracker",
        ctaText: "Audit in Supplier Cost Tracker",
        crossSignals: [
          { module: "Profit", signal: `${netMargin}% net margin` },
          { module: "Cost", signal: `+$${cogsDiff.toFixed(2)} COGS creep` },
          { module: "Pricing", signal: `Retail $${salePrice.toFixed(2)}` },
          { module: "Competitor", signal: `Rival $${compPrice.toFixed(2)}` },
          { module: "Forecasting", signal: `${projected90dUnits} units / 90d PO leverage` },
        ],
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs: prevCogs, shipping, gateway, adSpend, returnLoss, profit: Number((unitNetProfit + cogsDiff).toFixed(2)), margin: Number((((unitNetProfit + cogsDiff) / salePrice) * 100).toFixed(1)) },
      });
    }

    // 3. RAISE PRICE (COMPETITOR HEADROOM + FORECAST DEMAND)
    if (compGap > 1.5 && netMargin >= 3 && (netMargin < 20 || forecastTrendPct >= 0)) {
      const targetPrice = Number(Math.min(compPrice - 0.01, salePrice + compGap * 0.78).toFixed(2));
      const delta = Number((targetPrice - salePrice).toFixed(2));
      if (delta >= 1.0) {
        const monthlyGain = Number((delta * projected30dUnits * 0.96).toFixed(2));
        const newGateway = Number((targetPrice * 0.029 + 0.3).toFixed(2));
        const newProfit = Number((targetPrice - (cogs + shipping + newGateway + adSpend + returnLoss)).toFixed(2));
        const newMargin = Number(((newProfit / targetPrice) * 100).toFixed(1));

        recommendations.push({
          id: `rec-price-${p.productId || p.sku}`,
          productId: p.productId,
          sku: p.sku,
          productTitle: p.title,
          imageUrl: p.imageUrl || "",
          actionType: "Raise Price",
          pillar: "PRICE_OPTIMIZATION",
          pillarLabel: "Pricing Optimization",
          urgency: delta >= 5.0 ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
          urgencyLabel: delta >= 5.0 ? "Critical Action" : "High Leverage",
          urgencyTone: delta >= 5.0 ? "critical" : "warning",
          title: `Raise price from $${salePrice.toFixed(2)} to $${targetPrice.toFixed(2)} (+$${delta.toFixed(2)}/unit)`,
          summary: `You are underpriced by $${compGap.toFixed(2)} vs. competitors ($${compPrice.toFixed(2)}) while carrying a ${netMargin}% net margin. With ${forecastTrendPct >= 0 ? `+${forecastTrendPct}% rising` : "steady"} demand (${projected30dUnits} units/mo), raising price to $${targetPrice.toFixed(2)} still undercuts rivals and adds +$${monthlyGain.toLocaleString()}/mo.`,
          signals5Pillar: build5PillarSignals(),
          actionSteps: [
            `Update Shopify retail price for ${p.sku} from $${salePrice.toFixed(2)} to $${targetPrice.toFixed(2)}.`,
            `Monitor conversion rate for 7 days; you remain $${(compPrice - targetPrice).toFixed(2)} below the competitor ceiling ($${compPrice.toFixed(2)}).`,
            `Expands net margin from ${netMargin}% to ${newMargin}% (+${(newMargin - netMargin).toFixed(1)} pts).`,
          ],
          projectedMonthlyProfitLift: monthlyGain,
          projectedMarginLiftPoints: Number((newMargin - netMargin).toFixed(1)),
          targetModule: "/app/smart-pricing-advisor",
          targetModuleLabel: "Smart Pricing Advisor",
          ctaText: "Apply in Smart Pricing Advisor",
          crossSignals: [
            { module: "Profit", signal: `${netMargin}% → ${newMargin}% margin` },
            { module: "Cost", signal: `Loaded cost $${unitLoadedCost.toFixed(2)}` },
            { module: "Pricing", signal: `Target $${targetPrice.toFixed(2)}` },
            { module: "Competitor", signal: `Rival at $${compPrice.toFixed(2)}` },
            { module: "Forecasting", signal: `${projected30dUnits} units/30d (${forecastTrendPct >= 0 ? "+" : ""}${forecastTrendPct}%)` },
          ],
          waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
          waterfallAfter: { price: targetPrice, cogs, shipping, gateway: newGateway, adSpend, returnLoss, profit: newProfit, margin: newMargin },
        });
      }
    }

    // 4. TRAPPED WORKING CAPITAL CLEARANCE (OVERSTOCK + LOW MARGIN + SLOW FORECAST)
    if (daysOfSupply > 85 && netMargin >= 3 && netMargin < 15 && trappedWholesale > 3500) {
      const clearancePrice = Number((salePrice * 0.85).toFixed(2));
      const cashLiberated = Number((clearancePrice * stock).toFixed(2));
      const newGateway = Number((clearancePrice * 0.029 + 0.3).toFixed(2));
      const newProfit = Number((clearancePrice - (cogs + shipping + newGateway + adSpend + returnLoss)).toFixed(2));

      recommendations.push({
        id: `rec-inventory-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Liquidate Dead Stock",
        pillar: "WORKING_CAPITAL_CLEARANCE",
        pillarLabel: "Working Capital Liberation",
        urgency: "HIGH_LEVERAGE",
        urgencyLabel: "High Leverage",
        urgencyTone: "warning",
        title: `Unlock $${trappedWholesale.toLocaleString()} trapped in ${stock} slow-moving units`,
        summary: `At ${projected30dUnits} forecasted units/month, ${stock} units equals ${daysOfSupply} days of supply at just ${netMargin}% margin. Liquidate excess stock and redeploy capital into faster, higher-margin winners.`,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Launch a 15% bundle/clearance promo at $${clearancePrice.toFixed(2)} to clear excess inventory within 45 days.`,
          `Frees up ~$${cashLiberated.toLocaleString()} in working capital.`,
          `Reinvest proceeds into high-GMROI SKUs facing upcoming stockouts.`,
        ],
        projectedMonthlyProfitLift: Number((cashLiberated * 0.06).toFixed(2)),
        projectedMarginLiftPoints: 2.5,
        trappedCapitalLiberated: trappedWholesale,
        targetModule: "/app/inventory-profit-intelligence",
        targetModuleLabel: "Inventory Profit Intelligence",
        ctaText: "Simulate in Inventory Intelligence",
        crossSignals: [
          { module: "Profit", signal: `${netMargin}% low margin` },
          { module: "Cost", signal: `$${trappedWholesale.toLocaleString()} tied in COGS` },
          { module: "Pricing", signal: `Clearance $${clearancePrice.toFixed(2)}` },
          { module: "Competitor", signal: `Rival $${compPrice.toFixed(2)}` },
          { module: "Forecasting", signal: `${daysOfSupply} days of supply` },
        ],
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: clearancePrice, cogs, shipping, gateway: newGateway, adSpend, returnLoss, profit: newProfit, margin: Number(((newProfit / clearancePrice) * 100).toFixed(1)) },
      });
    }

    // 5. DISCOUNT LEAKAGE DEFENSE
    if (netMargin >= 3 && netMargin < 12 && volume >= 50) {
      const protectedProfit = Number((salePrice * 0.15 * projected30dUnits * 0.5).toFixed(2));
      recommendations.push({
        id: `rec-discount-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Exclude from Discounts",
        pillar: "DISCOUNT_LEAKAGE_DEFENSE",
        pillarLabel: "Discount & Leakage Defense",
        urgency: "CRITICAL_ACTION",
        urgencyLabel: "Critical Action",
        urgencyTone: "critical",
        title: `Block sitewide 15–20% coupons on ${p.sku} (${netMargin}% margin floor)`,
        summary: `With ${netMargin}% net margin after $${unitLoadedCost.toFixed(2)} loaded cost, a 15% promo code flips this product negative (-$${Math.abs(unitNetProfit - salePrice * 0.15).toFixed(2)}/unit). Protecting forecasted volume saves $${protectedProfit.toLocaleString()}/mo.`,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Exclude ${p.sku} from automatic & sitewide percentage-off discount codes in Shopify.`,
          `Use a $75+ Minimum Order Value threshold instead of flat % off.`,
          `Preserves ~$${protectedProfit.toLocaleString()}/mo in net take-home profit.`,
        ],
        projectedMonthlyProfitLift: protectedProfit,
        projectedMarginLiftPoints: 8.5,
        targetModule: "/app/discount-impact-analyzer",
        targetModuleLabel: "Discount Impact Analyzer",
        ctaText: "Inspect in Discount Analyzer",
        crossSignals: [
          { module: "Profit", signal: `${netMargin}% thin margin` },
          { module: "Cost", signal: `Loaded $${unitLoadedCost.toFixed(2)}/unit` },
          { module: "Pricing", signal: `Max safe discount: ${Math.max(0, netMargin - 2).toFixed(0)}%` },
          { module: "Competitor", signal: `Rival $${compPrice.toFixed(2)}` },
          { module: "Forecasting", signal: `${projected30dUnits} units/30d exposed` },
        ],
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
      });
    }

    // 6. SCALE & REORDER WINNER BEFORE STOCKOUT
    if (netMargin >= 18 && forecastTrendPct >= 5 && daysOfSupply < 45) {
      const reorderUnits = Math.max(100, Math.round(projected30dUnits * 2));
      const incrementalMonthlyProfit = Number((unitNetProfit * projected30dUnits * 0.25).toFixed(2));
      recommendations.push({
        id: `rec-scale-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Scale & Reorder",
        pillar: "SCALE_WINNER",
        pillarLabel: "Growth & Reorder",
        urgency: "GROWTH_OPPORTUNITY",
        urgencyLabel: "Growth Opportunity",
        urgencyTone: "success",
        title: `Reorder ${reorderUnits} units & scale ads on high-margin winner (${netMargin}% margin)`,
        summary: `${p.title} delivers $${unitNetProfit.toFixed(2)}/unit net profit (${netMargin}% margin) with +${forecastTrendPct}% forecasted demand growth, but only ${daysOfSupply} days of stock remain. Reorder now to avoid a costly stockout.`,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Place a replenishment PO for ${reorderUnits} units (${Math.round(reorderUnits / (projected30dUnits / 30))} days cover) at $${cogs.toFixed(2)}/unit.`,
          `Increase daily ad budget by 20–25% while maintaining CAC below $${(adSpend + unitNetProfit * 0.4).toFixed(2)}.`,
          `Captures +$${incrementalMonthlyProfit.toLocaleString()}/mo in incremental net profit.`,
        ],
        projectedMonthlyProfitLift: incrementalMonthlyProfit,
        projectedMarginLiftPoints: 2.0,
        targetModule: "/app/sales-forecasting",
        targetModuleLabel: "AI Sales Forecasting",
        ctaText: "View Demand in Sales Forecasting",
        crossSignals: [
          { module: "Profit", signal: `$${unitNetProfit.toFixed(2)}/u (${netMargin}%)` },
          { module: "Cost", signal: `COGS $${cogs.toFixed(2)}` },
          { module: "Pricing", signal: `Strong $${salePrice.toFixed(2)} price` },
          { module: "Competitor", signal: `Rival $${compPrice.toFixed(2)}` },
          { module: "Forecasting", signal: `+${forecastTrendPct}% surge, ${daysOfSupply}d runway` },
        ],
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
      });
    }

    // 7. REVENUE TRAP: HIGH SALES REVENUE, HIGH AD CAC BLEED
    if (monthlyRevenue >= 2000 && adSpendRatio >= 22 && netMargin >= 3 && netMargin < 20) {
      const targetAdSpend = Number((adSpend * 0.8).toFixed(2));
      const adSavingsPerUnit = Number((adSpend - targetAdSpend).toFixed(2));
      const monthlyGain = Number((adSavingsPerUnit * projected30dUnits).toFixed(2));
      const newProfit = Number((unitNetProfit + adSavingsPerUnit).toFixed(2));
      const newMargin = Number(((newProfit / salePrice) * 100).toFixed(1));

      recommendations.push({
        id: `rec-adcac-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Cut Ad CAC",
        pillar: "REVENUE_TRAP_AD_CAC",
        pillarLabel: "Sales Profit & Ad Efficiency",
        urgency: adSpendRatio >= 28 ? "CRITICAL_ACTION" : "HIGH_LEVERAGE",
        urgencyLabel: adSpendRatio >= 28 ? "Critical Action" : "High Leverage",
        urgencyTone: adSpendRatio >= 28 ? "critical" : "warning",
        title: `Fix revenue trap: Cut $${adSpend.toFixed(2)}/u ad CAC (${adSpendRatio}% of revenue)`,
        summary: `${p.title} drives $${monthlyRevenue.toLocaleString()}/mo in sales revenue (${volume} units/mo), but $${adSpend.toFixed(2)}/unit ad spend eats ${adSpendRatio}% of every sale, leaving $${monthlyNetProfit.toLocaleString()}/mo net profit (${netMargin}% margin).`,
        salesComparison,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Shift 20% of cold ad budget on ${p.sku} to email/SMS repeat-buyer flows.`,
          `Reduce target CPA from $${adSpend.toFixed(2)} to $${targetAdSpend.toFixed(2)}/unit.`,
          `Lifts net margin from ${netMargin}% to ${newMargin}% (+$${monthlyGain.toLocaleString()}/mo profit).`,
        ],
        projectedMonthlyProfitLift: monthlyGain,
        projectedMarginLiftPoints: Number((newMargin - netMargin).toFixed(1)),
        targetModule: "/app/profit-leakage-detector",
        targetModuleLabel: "Profit Leakage Detector",
        ctaText: "Inspect in Profit Leakage Detector",
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend: targetAdSpend, returnLoss, profit: newProfit, margin: newMargin },
      });
    }

    // 8. COMPETITOR REVENUE & PROFIT OUTPERFORMANCE DEFENSE
    if ((minCompPrice < salePrice - 1 || compPrice < salePrice - 1 || profitGapVsComp > 300 || revenueGapVsComp > 500) && netMargin >= 3) {
      const bundlePrice = Number((salePrice * 1.65).toFixed(2));
      const bundleGain = Number((Math.max(250, Math.abs(profitGapVsComp) * 0.45, monthlyNetProfit * 0.18)).toFixed(2));
      const improvedAdSpend = Number((adSpend * 0.88).toFixed(2));
      const newProfit = Number((unitNetProfit + (adSpend - improvedAdSpend)).toFixed(2));
      const newMargin = Number(((newProfit / salePrice) * 100).toFixed(1));
      const rivalBreakdownText =
        allCompetitors.length > 1
          ? allCompetitors.map((c) => `${c.storeName} ($${c.salePrice.toFixed(2)}, ${c.margin}% margin)`).join(", ")
          : `${compName} at $${compPrice.toFixed(2)}`;

      recommendations.push({
        id: `rec-comp-defense-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Beat Competitor Value",
        pillar: "COMPETITOR_OUTPERFORM_DEFENSE",
        pillarLabel: "Competitor Revenue & Profit Defense",
        urgency: profitGapVsComp > 800 ? "HIGH_LEVERAGE" : "GROWTH_OPPORTUNITY",
        urgencyLabel: profitGapVsComp > 800 ? "High Leverage" : "Growth Opportunity",
        urgencyTone: profitGapVsComp > 800 ? "warning" : "info",
        title: `Out-earn ${compName} (avg $${estCompMonthlyRevenue.toLocaleString()}/mo rev) via 2-pack bundles`,
        summary: `Tracked competitors (${rivalBreakdownText}) average $${compPrice.toFixed(2)} (~$${estCompMonthlyRevenue.toLocaleString()}/mo rev, $${estCompMonthlyProfit.toLocaleString()}/mo profit) vs. your $${monthlyRevenue.toLocaleString()} rev and $${monthlyNetProfit.toLocaleString()} profit. Use bundles & value-adds to win higher profit per order.`,
        salesComparison,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Launch a 2-pack or accessory bundle at $${bundlePrice.toFixed(2)} to raise AOV while sharing one $${shipping.toFixed(2)} shipping cost.`,
          `Highlight warranty and fast dispatch instead of cutting your $${salePrice.toFixed(2)} retail price.`,
          `Recaptures +$${bundleGain.toLocaleString()}/mo in net profit against competitor pressure.`,
        ],
        projectedMonthlyProfitLift: bundleGain,
        projectedMarginLiftPoints: Number(Math.max(1.8, newMargin - netMargin).toFixed(1)),
        targetModule: "/app/competitor-price-intelligence",
        targetModuleLabel: "Competitor Price Intelligence",
        ctaText: "Compare in Competitor Intelligence",
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend: improvedAdSpend, returnLoss, profit: newProfit, margin: newMargin },
      });
    }

    // 9. COMPETITOR STOCKOUT DEMAND CAPTURE
    if (compOutOfStockCount > 0 && stock > 30 && netMargin >= 5) {
      const extraUnits = Math.max(15, Math.round(volume * 0.22));
      const monthlyGain = Number((extraUnits * unitNetProfit).toFixed(2));
      recommendations.push({
        id: `rec-comp-stockout-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Capture Rival Stockout",
        pillar: "COMPETITOR_STOCKOUT_CAPTURE",
        pillarLabel: "Competitor Stockout Opportunity",
        urgency: "GROWTH_OPPORTUNITY",
        urgencyLabel: "Growth Opportunity",
        urgencyTone: "success",
        title: `Capture diverted demand while ${compName} is out of stock`,
        summary: `${compOutOfStockCount} tracked competitor listing(s) for ${p.title} are out of stock, while you hold ${stock} units at ${netMargin}% net margin ($${unitNetProfit.toFixed(2)}/unit).`,
        salesComparison,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Pause any active promo codes on ${p.sku} while ${compName} is out of stock.`,
          `Increase shopping/search bid cap by 15% for 14 days to capture displaced shoppers.`,
          `Adds an estimated +${extraUnits} units/mo (+$${monthlyGain.toLocaleString()}/mo net profit).`,
        ],
        projectedMonthlyProfitLift: monthlyGain,
        projectedMarginLiftPoints: 1.5,
        targetModule: "/app/competitor-price-intelligence",
        targetModuleLabel: "Competitor Price Intelligence",
        ctaText: "View Rival Status in Competitor Intel",
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
      });
    }

    // 10. HIDDEN COST & RETURN LOSS BLEED
    if ((returnLoss >= 1.5 || hiddenCostRatio >= 22) && volume >= 50) {
      const returnReduction = Number((returnLoss * 0.35).toFixed(2));
      const shippingSavings = Number((shipping * 0.1).toFixed(2));
      const unitSaved = Number((returnReduction + shippingSavings).toFixed(2));
      const monthlyGain = Number((unitSaved * projected30dUnits).toFixed(2));
      const newProfit = Number((unitNetProfit + unitSaved).toFixed(2));
      const newMargin = Number(((newProfit / salePrice) * 100).toFixed(1));

      recommendations.push({
        id: `rec-hiddencost-${p.productId || p.sku}`,
        productId: p.productId,
        sku: p.sku,
        productTitle: p.title,
        imageUrl: p.imageUrl || "",
        actionType: "Audit Hidden Costs",
        pillar: "HIDDEN_COST_RETURN_BLEED",
        pillarLabel: "Hidden Cost & Return Defense",
        urgency: returnLoss >= 2.0 ? "HIGH_LEVERAGE" : "GROWTH_OPPORTUNITY",
        urgencyLabel: returnLoss >= 2.0 ? "High Leverage" : "Growth Opportunity",
        urgencyTone: returnLoss >= 2.0 ? "warning" : "info",
        title: `Cut $${(returnLoss * volume).toLocaleString()}/mo return bleed & fulfillment fees`,
        summary: `Shipping ($${shipping.toFixed(2)}), gateway ($${gateway.toFixed(2)}), and return loss ($${returnLoss.toFixed(2)}/unit) consume ${hiddenCostRatio}% of ${p.sku}'s selling price.`,
        salesComparison,
        signals5Pillar: build5PillarSignals(),
        actionSteps: [
          `Add clearer sizing/compatibility specs on the ${p.sku} PDP to cut return loss by 35% (-$${returnReduction.toFixed(2)}/unit).`,
          `Audit dimensional-weight shipping tiers in Hidden Cost Detector to trim $${shippingSavings.toFixed(2)}/unit.`,
          `Improves net profit from $${unitNetProfit.toFixed(2)} to $${newProfit.toFixed(2)}/unit (+$${monthlyGain.toLocaleString()}/mo).`,
        ],
        projectedMonthlyProfitLift: monthlyGain,
        projectedMarginLiftPoints: Number((newMargin - netMargin).toFixed(1)),
        targetModule: "/app/hidden-cost-detector",
        targetModuleLabel: "Hidden Cost Detector",
        ctaText: "Audit in Hidden Cost Detector",
        waterfallBefore: { price: salePrice, cogs, shipping, gateway, adSpend, returnLoss, profit: unitNetProfit, margin: netMargin },
        waterfallAfter: { price: salePrice, cogs, shipping: Number((shipping - shippingSavings).toFixed(2)), gateway, adSpend, returnLoss: Number((returnLoss - returnReduction).toFixed(2)), profit: newProfit, margin: newMargin },
      });
    }
  });

  // Sort by urgency weight then projectedMonthlyProfitLift descending
  const urgencyRank = { CRITICAL_ACTION: 3, HIGH_LEVERAGE: 2, GROWTH_OPPORTUNITY: 1 };
  recommendations.sort((a, b) => {
    const rankDiff = (urgencyRank[b.urgency] || 0) - (urgencyRank[a.urgency] || 0);
    if (rankDiff !== 0) return rankDiff;
    return (b.projectedMonthlyProfitLift || 0) - (a.projectedMonthlyProfitLift || 0);
  });

  let totalMonthlyRecoverableProfit = 0;
  let totalTrappedCapitalToLiberate = 0;
  let criticalCount = 0;
  let highLeverageCount = 0;
  let growthCount = 0;
  let marginLiftSum = 0;

  recommendations.forEach((r) => {
    totalMonthlyRecoverableProfit += r.projectedMonthlyProfitLift || 0;
    if (r.trappedCapitalLiberated) {
      totalTrappedCapitalToLiberate += r.trappedCapitalLiberated;
    }
    marginLiftSum += r.projectedMarginLiftPoints || 0;
    if (r.urgency === "CRITICAL_ACTION") criticalCount++;
    else if (r.urgency === "HIGH_LEVERAGE") highLeverageCount++;
    else growthCount++;
  });

  return {
    summary: {
      totalRecommendations: recommendations.length,
      totalMonthlyRecoverableProfit: Number(totalMonthlyRecoverableProfit.toFixed(2)),
      totalAnnualRecoverableProfit: Number((totalMonthlyRecoverableProfit * 12).toFixed(2)),
      totalTrappedCapitalToLiberate: Number(totalTrappedCapitalToLiberate.toFixed(2)),
      criticalCount,
      highLeverageCount,
      growthCount,
      averageMarginLiftPoints: recommendations.length
        ? Number((marginLiftSum / recommendations.length).toFixed(1))
        : 0,
    },
    items: recommendations,
  };
}

module.exports = {
  generateBusinessRecommendations,
};
