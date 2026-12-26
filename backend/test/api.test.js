const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const { WebSocket } = require("ws");

process.env.JWT_SECRET = "test-secret-that-is-long-enough-to-be-secure";
process.env.DATABASE_FILE = ":memory:";
process.env.ADMIN_EMAIL = "admin@example.test";
process.env.ADMIN_PASSWORD = "TestAdminPassword123!";
process.env.WEB_ORIGIN = "http://localhost:5173,https://krickbuzz.vercel.app";

const { createRuntime } = require("../server");
const { addBall, db, getBalls, getLeaderboard, getMatch } = require("../models/matchStore");

test("API contract, roles, predictions, chat moderation, and WebSocket replay", async () => {
  const runtime = await createRuntime({ startSimulator: false });
  runtime.server.listen(0, "127.0.0.1");
  await once(runtime.server, "listening");
  const address = runtime.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function request(path, { token, method = "GET", body } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    assert.deepEqual(await request("/api/health"), {
      status: 200,
      body: { status: "ok" },
    });
    const crossOriginHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "https://krickbuzz.vercel.app" },
    });
    assert.equal(crossOriginHealth.status, 200);
    assert.equal(
      crossOriginHealth.headers.get("access-control-allow-origin"),
      "https://krickbuzz.vercel.app",
    );
    const loginPreflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: "OPTIONS",
      headers: {
        origin: "https://krickbuzz.vercel.app",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    assert.equal(loginPreflight.status, 204);
    assert.equal(
      loginPreflight.headers.get("access-control-allow-origin"),
      "https://krickbuzz.vercel.app",
    );
    assert.equal(
      (await request("/api/auth/signup", { method: "POST" })).status,
      400,
    );

    const signup = await request("/api/auth/signup", {
      method: "POST",
      body: { name: "Test Fan", email: "fan@example.test", password: "FanPassword123!" },
    });
    assert.equal(signup.status, 201);
    assert.equal(signup.body.user.role, "fan");
    const fanToken = signup.body.token;

    const duplicate = await request("/api/auth/signup", {
      method: "POST",
      body: { name: "Another Fan", email: "fan@example.test", password: "FanPassword123!" },
    });
    assert.equal(duplicate.status, 409);

    const adminLogin = await request("/api/auth/login", {
      method: "POST",
      body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.role, "admin");
    const adminToken = adminLogin.body.token;

    assert.equal((await request("/api/matches/demo/simulate", { method: "POST" })).status, 401);
    assert.equal(
      (await request("/api/matches/demo/simulate", { method: "POST", token: fanToken })).status,
      403,
    );

    const prediction = await request("/api/matches/demo/predictions", {
      method: "POST",
      token: fanToken,
      body: { innings: 1, over: 1, bucket: "6-10" },
    });
    assert.equal(prediction.status, 201);
    assert.equal(
      (await request("/api/matches/demo/predictions", {
        method: "POST",
        token: fanToken,
        body: { innings: 1, over: 1, bucket: "0-5" },
      })).status,
      409,
    );

    for (let index = 0; index < 6; index += 1) {
      addBall("demo", {
        batter: "V. Kohli",
        bowler: "P. Cummins",
        runs: 1,
        extras: 0,
        extraType: null,
        wicket: false,
        commentary: "One run.",
      });
    }

    const score = await request("/api/matches/demo");
    assert.equal(score.body.match.score.runs, 6);
    assert.equal(score.body.match.score.overs, "1.0");
    assert.equal(score.body.match.score.runRate, 6);
    assert.equal(score.body.match.latestSeq, 6);

    const replay = await request("/api/matches/demo/balls?since=3");
    assert.deepEqual(replay.body.balls.map((ball) => ball.seq), [4, 5, 6]);

    const leaderboard = await request("/api/matches/demo/leaderboard");
    assert.equal(leaderboard.body.leaderboard[0].points, 10);
    assert.equal(leaderboard.body.leaderboard[0].exactHits, 1);
    assert.equal(leaderboard.body.leaderboard[0].accuracy, 100);
    assert.equal(leaderboard.body.leaderboard[0].currentStreak, 1);
    assert.deepEqual(leaderboard.body.leaderboard[0].form, ["exact"]);

    const question = await request("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Who is the top scorer?" },
    });
    assert.equal(question.status, 200);
    assert.match(question.body.answer, /V\. Kohli.*6 batter runs/);
    const winningQuestion = await request("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Who is winning?" },
    });
    assert.match(winningQuestion.body.answer, /No winner is decided/);
    const unknownQuestion = await request("/api/matches/demo/ask", {
      method: "POST",
      token: fanToken,
      body: { question: "Who will win tomorrow?" },
    });
    assert.match(unknownQuestion.body.answer, /won't guess/);

    const chat = await request("/api/matches/demo/chat", {
      method: "POST",
      token: fanToken,
      body: { text: "Go India!" },
    });
    assert.equal(chat.status, 201);
    assert.equal(
      (await request("/api/matches/demo/chat", {
        method: "POST",
        token: fanToken,
        body: { text: "You are a shit fan." },
      })).status,
      422,
    );
    for (let index = 0; index < 4; index += 1) {
      assert.equal(
        (await request("/api/matches/demo/chat", {
          method: "POST",
          token: fanToken,
          body: { text: `Go India ${index}!` },
        })).status,
        201,
      );
    }
    assert.equal(
      (await request("/api/matches/demo/chat", {
        method: "POST",
        token: fanToken,
        body: { text: "One more message!" },
      })).status,
      429,
    );

    const secondFan = await request("/api/auth/signup", {
      method: "POST",
      body: { name: "Second Fan", email: "second@example.test", password: "FanPassword123!" },
    });
    const concurrentChat = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        request("/api/matches/demo/chat", {
          method: "POST",
          token: secondFan.body.token,
          body: { text: `Concurrent fan message ${index}` },
        }),
      ),
    );
    assert.equal(concurrentChat.filter((result) => result.status === 201).length, 5);
    assert.equal(concurrentChat.filter((result) => result.status === 429).length, 1);

    const secondPrediction = await request("/api/matches/demo/predictions", {
      method: "POST",
      token: secondFan.body.token,
      body: { innings: 1, over: 2, bucket: "11+" },
    });
    assert.equal(secondPrediction.status, 201);
    for (let index = 0; index < 6; index += 1) {
      addBall("demo", {
        batter: "V. Kohli",
        bowler: "P. Cummins",
        runs: 1,
        extras: 0,
        extraType: null,
        wicket: false,
        commentary: "One run.",
      });
    }
    const updatedLeaderboard = await request("/api/matches/demo/leaderboard");
    assert.equal(updatedLeaderboard.body.leaderboard[1].points, 3);

    const moderationQueue = await request("/api/admin/matches/demo/chat", { token: adminToken });
    const chatMessage = moderationQueue.body.messages.find((item) => item.id === chat.body.message.id);
    assert.equal(chatMessage.status, "visible");
    assert.equal(
      (await request(`/api/admin/matches/demo/chat/${chatMessage.id}/block`, {
        method: "PATCH",
        token: adminToken,
        body: { reason: "Manual review." },
      })).status,
      200,
    );
    assert.equal(
      (await request("/api/matches/demo/chat")).body.messages.some(
        (item) => item.id === chatMessage.id,
      ),
      false,
    );

    const simulated = await request("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
    });
    assert.equal(simulated.status, 201);
    assert.equal(simulated.body.ball.seq, 13);

    const liveSocket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`);
    const received = [];
    liveSocket.on("message", (data) => received.push(JSON.parse(data.toString())));
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("WebSocket replay timed out.")), 2000);
      const check = setInterval(() => {
        if (received.filter((message) => message.type === "ball").length >= 13) {
          clearTimeout(timeout);
          clearInterval(check);
          resolve();
        }
      }, 10);
      liveSocket.once("error", reject);
    });
    liveSocket.close();
    assert.deepEqual(
      received.filter((message) => message.type === "ball").map((message) => message.seq),
      Array.from({ length: 13 }, (_, index) => index + 1),
    );

    const fans = Array.from(
      { length: 50 },
      () => new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=13`),
    );
    await Promise.all(
      fans.map(
        (fan) =>
          new Promise((resolve, reject) => {
            fan.once("open", resolve);
            fan.once("error", reject);
          }),
      ),
    );
    const fanDeliveries = fans.map(
      (fan) =>
        new Promise((resolve) => {
          fan.once("message", (data) => resolve(JSON.parse(data.toString())));
        }),
    );
    const fanoutStartedAt = Date.now();
    const fanoutBall = await request("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
    });
    const fanMessages = await Promise.all(fanDeliveries);
    assert.equal(fanoutBall.body.ball.seq, 14);
    assert.ok(Date.now() - fanoutStartedAt < 1000);
    assert.ok(fanMessages.every((message) => message.type === "ball" && message.seq === 14));
    fans.forEach((fan) => fan.close());

    db.prepare(
      `INSERT INTO matches (id, home_team, away_team, status, innings, cycle, updated_at)
       VALUES (?, ?, ?, 'live', 1, 1, ?)`,
    ).run("scoring-test", "INDIA", "AUSTRALIA", new Date().toISOString());
    addBall("scoring-test", {
      batter: "R. Sharma",
      bowler: "P. Cummins",
      runs: 0,
      extras: 2,
      extraType: "wide",
      wicket: false,
      commentary: "",
    });
    addBall("scoring-test", {
      batter: "R. Sharma",
      bowler: "P. Cummins",
      runs: 4,
      extras: 1,
      extraType: "no-ball",
      wicket: false,
      commentary: "",
    });
    addBall("scoring-test", {
      batter: "R. Sharma",
      bowler: "P. Cummins",
      runs: 0,
      extras: 2,
      extraType: "bye",
      wicket: false,
      commentary: "",
    });
    addBall("scoring-test", {
      batter: "R. Sharma",
      bowler: "P. Cummins",
      runs: 0,
      extras: 1,
      extraType: "leg-bye",
      wicket: false,
      commentary: "",
    });
    assert.throws(
      () =>
        addBall("scoring-test", {
          batter: "R. Sharma",
          bowler: "P. Cummins",
          runs: 0,
          extras: 7,
          extraType: "wide",
          wicket: false,
          commentary: "",
        }),
      /Delivery data is invalid/,
    );
    assert.throws(
      () =>
        addBall("scoring-test", {
          batter: "R. Sharma",
          bowler: "P. Cummins",
          runs: 1,
          extras: 1,
          extraType: "bye",
          wicket: false,
          commentary: "",
        }),
      /cricket scoring rules/,
    );
    const extrasScore = getMatch("scoring-test").score;
    assert.equal(extrasScore.runs, 10);
    assert.equal(extrasScore.legalBalls, 2);
    assert.equal(extrasScore.overs, "0.2");
    assert.equal(extrasScore.runRate, 30);
    assert.deepEqual(
      getBalls("scoring-test").map((ball) => ball.ball),
      [1, 1, 1, 2],
    );

    db.prepare(
      `INSERT INTO matches (id, home_team, away_team, status, innings, cycle, updated_at)
       VALUES (?, ?, ?, 'live', 1, 1, ?)`,
    ).run("innings-test", "INDIA", "AUSTRALIA", new Date().toISOString());
    const earlyOverPrediction = await request("/api/matches/innings-test/predictions", {
      method: "POST",
      token: fanToken,
      body: { innings: 1, over: 1, bucket: "0-5" },
    });
    assert.equal(earlyOverPrediction.status, 201);
    for (let index = 0; index < 6; index += 1) {
      addBall("innings-test", {
        batter: "R. Sharma",
        bowler: "P. Cummins",
        runs: 0,
        extras: 0,
        extraType: null,
        wicket: true,
        commentary: "",
      });
    }
    const lastOverPrediction = await request("/api/matches/innings-test/predictions", {
      method: "POST",
      token: fanToken,
      body: { innings: 1, over: 2, bucket: "0-5" },
    });
    assert.equal(lastOverPrediction.status, 201);
    for (let index = 0; index < 4; index += 1) {
      addBall("innings-test", {
        batter: "S. Gill",
        bowler: "M. Starc",
        runs: 0,
        extras: 0,
        extraType: null,
        wicket: true,
        commentary: "",
      });
    }
    assert.equal(getMatch("innings-test").innings, 2);
    assert.deepEqual(
      [getLeaderboard("innings-test")[0].scoredPredictions, getLeaderboard("innings-test")[0].points],
      [2, 20],
    );

    db.prepare(
      `INSERT INTO matches (id, home_team, away_team, status, innings, cycle, updated_at)
       VALUES (?, ?, ?, 'live', 1, 1, ?)`,
    ).run("cycle-test", "INDIA", "AUSTRALIA", new Date().toISOString());
    for (let index = 0; index < 120; index += 1) {
      addBall("cycle-test", {
        batter: "R. Sharma",
        bowler: "P. Cummins",
        runs: 0,
        extras: 0,
        extraType: null,
        wicket: false,
        commentary: "",
      });
    }
    assert.equal(getMatch("cycle-test").innings, 2);
    assert.equal(getMatch("cycle-test").cycle, 1);
    const winningBall = addBall("cycle-test", {
      batter: "S. Gill",
      bowler: "M. Starc",
      runs: 1,
      extras: 0,
      extraType: null,
      wicket: false,
      commentary: "",
    });
    assert.equal(winningBall.seq, 121);
    assert.equal(getMatch("cycle-test").cycle, 2);
    assert.equal(getMatch("cycle-test").innings, 1);
    assert.match(getMatch("cycle-test").lastResult, /AUSTRALIA won by 10 wickets/);
  } finally {
    await runtime.close();
    db.close();
  }
});
