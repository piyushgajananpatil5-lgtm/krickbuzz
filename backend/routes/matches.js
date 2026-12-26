const express = require("express");
const controller = require("../controller/matchController");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

router.get("/", controller.list);
router.get("/:id", controller.requireMatch, controller.getById);
router.get("/:id/balls", controller.requireMatch, controller.balls);
router.get("/:id/leaderboard", controller.requireMatch, controller.leaderboard);
router.get("/:id/chat", controller.requireMatch, controller.getChat);
router.post(
  "/:id/predictions",
  requireAuth,
  requireRole("fan"),
  controller.requireMatch,
  controller.predict,
);
router.post(
  "/:id/chat",
  requireAuth,
  requireRole("fan"),
  controller.requireMatch,
  controller.postChat,
);
router.post("/:id/ask", controller.requireMatch, controller.ask);
router.post(
  "/:id/simulate",
  requireAuth,
  requireRole("admin"),
  controller.requireMatch,
  controller.simulate,
);

module.exports = router;
