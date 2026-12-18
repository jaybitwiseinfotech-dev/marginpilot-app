const express = require("express");
const router = express.Router();
const {
  listCampaigns,
  createCampaign,
  removeCampaign,
  updateCampaignPriceState,
} = require("../controllers/saleCampaignController");

router.get("/", listCampaigns);
router.post("/", createCampaign);
router.patch("/:id/price-state", updateCampaignPriceState);
router.delete("/:id", removeCampaign);

module.exports = router;
