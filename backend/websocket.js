const { WebSocketServer, WebSocket } = require("ws");
const { getBalls, getMatch } = require("./models/matchStore");
const { allowedOrigins } = require("./app");

function attachWebSocketHub(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const subscribers = new Map();

  function send(socket, payload) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload), (error) => {
      if (error) console.error("WebSocket delivery failed:", error.message);
    });
  }

  function broadcast(matchId, payload) {
    const clients = subscribers.get(matchId);
    if (!clients) return;
    for (const client of clients) {
      if (client.bufferedAmount > 1024 * 1024) {
        client.close(1013, "Client is too far behind.");
        continue;
      }
      send(client, payload);
    }
  }

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const origin = request.headers.origin;
    let sameHost = false;
    if (origin) {
      try {
        sameHost = new URL(origin).host === request.headers.host;
      } catch {
        sameHost = false;
      }
    }
    if (origin && !allowedOrigins().includes(origin) && !sameHost) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const matchId = url.searchParams.get("matchId");
    const since = url.searchParams.has("since") ? Number(url.searchParams.get("since")) : 0;
    if (!matchId || !getMatch(matchId)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!Number.isSafeInteger(since) || since < 0) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (client) => {
      wss.emit("connection", client, request, { matchId, since });
    });
  });

  wss.on("connection", (socket, request, { matchId, since }) => {
    for (const ball of getBalls(matchId, since)) {
      send(socket, { type: "ball", ...ball });
      if (socket.readyState !== WebSocket.OPEN) return;
    }

    if (!subscribers.has(matchId)) subscribers.set(matchId, new Set());
    subscribers.get(matchId).add(socket);
    socket.on("close", () => {
      const clients = subscribers.get(matchId);
      clients?.delete(socket);
      if (clients?.size === 0) subscribers.delete(matchId);
    });
    socket.on("error", (error) => {
      console.error("WebSocket connection error:", error.message);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, 30_000);
  heartbeat.unref();
  wss.on("connection", (socket) => {
    socket.isAlive = true;
    socket.on("pong", () => {
      socket.isAlive = true;
    });
  });

  return {
    broadcast,
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        for (const client of wss.clients) client.close(1001, "Server shutting down.");
        wss.close(() => resolve());
      }),
  };
}

module.exports = { attachWebSocketHub };
