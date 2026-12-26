const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const cors = require("cors");
const helmet = require("helmet");
const authRoutes = require("./routes/auth");
const adminRoutes = require("./routes/admin");
const matchRoutes = require("./routes/matches");

function allowedOrigins() {
  const configured = process.env.WEB_ORIGIN || "http://localhost:5173,http://127.0.0.1:5173";
  return [...new Set([...configured.split(","), "https://krickbuzz.vercel.app"])]
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  const crossOriginCors = cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins().includes(origin)) return callback(null, true);
      return callback(new Error("This web origin is not allowed."));
    },
  });
  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (!origin) return next();
    try {
      if (new URL(origin).host === req.get("host")) return next();
    } catch {
      return res.status(403).json({ error: "This web origin is not allowed." });
    }
    return crossOriginCors(req, res, next);
  });
  app.use(express.json({ limit: "16kb" }));
  app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });

  app.get("/api/health", (req, res) => res.json({ status: "ok" }));
  app.use("/api/auth", authRoutes);
  app.use("/api/matches", matchRoutes);
  app.use("/api/admin", adminRoutes);
  const frontendDist = path.resolve(__dirname, "..", "frontend", "dist");
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist, { index: false }));
    app.get(/^(?!\/api(?:\/|$)|\/ws(?:\/|$)).*/, (req, res) => {
      res.sendFile(path.join(frontendDist, "index.html"));
    });
  }
  app.use((req, res) => res.status(404).json({ error: "Route not found." }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.parse.failed") {
      return res.status(400).json({ error: "Request body must be valid JSON." });
    }
    if (error.message === "This web origin is not allowed.") {
      return res.status(403).json({ error: error.message });
    }
    if (error.statusCode === 503) {
      return res.status(503).json({ error: error.message });
    }
    console.error("Unhandled API error:", error);
    return res.status(500).json({ error: "An unexpected server error occurred." });
  });
  return app;
}

module.exports = { allowedOrigins, createApp };
