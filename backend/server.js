require("dotenv").config();

const http = require("node:http");
const { bootstrapAdmin } = require("./controller/authController");
const { createApp } = require("./app");
const { getMatch } = require("./models/matchStore");
const { attachWebSocketHub } = require("./websocket");
const { enrichCommentary, simulateBall } = require("./services/simulator");

async function createRuntime({ startSimulator = true } = {}) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must be set to a random value of at least 32 characters.");
  }

  await bootstrapAdmin();
  const app = createApp();
  const server = http.createServer(app);
  const hub = attachWebSocketHub(server);
  app.locals.hub = hub;

  let simulator = null;
  if (startSimulator) {
    const configuredInterval = Number(process.env.SIMULATOR_INTERVAL_MS || 2000);
    const interval = Number.isFinite(configuredInterval)
      ? Math.min(Math.max(configuredInterval, 500), 3000)
      : 2000;
    simulator = setInterval(() => {
      if (!getMatch("demo")) return;
      const ball = simulateBall("demo");
      if (!ball) return;
      hub.broadcast("demo", { type: "ball", ...ball });
      enrichCommentary("demo", ball, (update) => hub.broadcast("demo", update));
    }, interval);
    simulator.unref();
  }

  return {
    server,
    async close() {
      if (simulator) clearInterval(simulator);
      await hub.close();
      await new Promise((resolve, reject) => {
        if (!server.listening) return resolve();
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

if (require.main === module) {
  createRuntime()
    .then(({ server }) => {
      const port = Number(process.env.PORT || 4000);
      server.listen(port, "0.0.0.0", () => {
        console.log(`Krikbuzz API listening on port ${port}`);
      });
    })
    .catch((error) => {
      console.error("Krikbuzz API failed to start:", error);
      process.exitCode = 1;
    });
}

module.exports = { createRuntime };
