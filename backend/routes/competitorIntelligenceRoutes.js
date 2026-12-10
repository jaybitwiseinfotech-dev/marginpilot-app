const express = require("express");
const router = express.Router();
const controller = require("../controllers/competitorIntelligenceController");
const { attachShop } = require("../middleware/shopContext");

router.use(attachShop("demo.myshopify.com"));

router.get("/summary", controller.getSummary);
router.post("/sync", controller.syncProducts);
router.post("/competitor", controller.saveCompetitor);
router.delete("/competitor", controller.deleteCompetitor);
router.post("/notes", controller.updateNotes);

module.exports = router;

