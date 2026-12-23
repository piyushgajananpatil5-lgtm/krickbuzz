const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { login, signup } = require("../controller/authController");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again later." },
});

router.post("/signup", authLimiter, signup);
router.post("/login", authLimiter, login);
router.get("/me", requireAuth, (req, res) => res.json({ user: req.user }));

module.exports = router;
