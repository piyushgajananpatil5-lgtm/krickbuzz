const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");

process.env.JWT_SECRET = "simulator-test-secret-that-is-long-enough";
process.env.DATABASE_FILE = ":memory:";
process.env.SIMULATOR_INTERVAL_MS = "500";

const { createRuntime } = require("../server");
const { db } = require("../models/matchStore");

test("the always-live simulator stores its first ball within three seconds", async () => {
  const runtime = await createRuntime({ startSimulator: true });
  runtime.server.listen(0, "127.0.0.1");
  await once(runtime.server, "listening");
  const baseUrl = `http://127.0.0.1:${runtime.server.address().port}`;
  const startedAt = Date.now();

  try {
    const webResponse = await fetch(`${baseUrl}/`);
    const webContent = await webResponse.text();
    assert.equal(webResponse.status, 200);
    assert.match(webContent, /<div id="root"><\/div>/);

    let match;
    do {
      const response = await fetch(`${baseUrl}/api/matches`);
      const result = await response.json();
      match = result.matches.find((item) => item.id === "demo");
      if (!match.latestSeq) await new Promise((resolve) => setTimeout(resolve, 30));
    } while (!match.latestSeq && Date.now() - startedAt < 2800);

    assert.ok(match.latestSeq >= 1);
    assert.ok(Date.now() - startedAt < 3000);
    const response = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
    const result = await response.json();
    assert.equal(result.balls[0].seq, 1);
    assert.equal(typeof result.balls[0].commentary, "string");
  } finally {
    await runtime.close();
    db.close();
  }
});
