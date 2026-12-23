const {
  createSaleCampaign,
  getSaleCampaignsWithMetrics,
  getPendingSyncCampaigns,
  deleteSaleCampaign,
  updateCampaignPriceState: updateCampaignPriceStateService,
} = require("../services/saleCampaignService");

async function listCampaigns(req, res, next) {
  try {
    const shop = String(req.query.shop || "").trim();
    if (!shop) {
      return res.status(400).json({ ok: false, error: "shop is required" });
    }
    if (req.query.syncOnly === "1" || req.query.syncOnly === "true") {
      const campaigns = await getPendingSyncCampaigns(shop);
      return res.json({ ok: true, data: campaigns });
    }
    const campaigns = await getSaleCampaignsWithMetrics(shop);
    return res.json({ ok: true, data: campaigns });
  } catch (err) {
    next(err);
  }
}

async function createCampaign(req, res, next) {
  try {
    const doc = await createSaleCampaign(req.body || {});
    return res.status(201).json({ ok: true, data: doc });
  } catch (err) {
    next(err);
  }
}

async function removeCampaign(req, res, next) {
  try {
    const shop = String(req.query.shop || req.body?.shop || "").trim();
    const id = String(req.params.id || req.query.id || "").trim();
    if (!shop || !id) {
      return res.status(400).json({ ok: false, error: "shop and id are required" });
    }
    const deleted = await deleteSaleCampaign(shop, id);
    return res.json({ ok: true, deleted });
  } catch (err) {
    next(err);
  }
}

async function updateCampaignPriceState(req, res, next) {
  try {
    const campaign = await updateCampaignPriceStateService(
      req.params.id,
      req.body
    );
    res.json({ ok: true, data: campaign });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listCampaigns,
  createCampaign,
  removeCampaign,
  updateCampaignPriceState,
};
