const express = require("express");
const controller = require("../controller/matchController");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth, requireRole("admin"));
router.get("/matches/:id/chat", controller.requireMatch, controller.adminChat);
router.patch(
  "/matches/:id/chat/:messageId/block",
  controller.requireMatch,
  controller.blockChatMessage,
);

module.exports = router;
