const { addBall, db } = require("../models/matchStore");
const { generateCommentary, localCommentary } = require("./ai");

const batters = ["R. Sharma", "S. Gill", "V. Kohli", "S. Iyer", "H. Pandya"];
const bowlers = ["P. Cummins", "M. Starc", "J. Hazlewood", "A. Zampa"];

function createDelivery(random = Math.random) {
  const pick = (items) => items[Math.floor(random() * items.length)];
  const outcome = random();

  if (outcome < 0.07) {
    return {
      batter: pick(batters),
      bowler: pick(bowlers),
      runs: 0,
      extras: 1,
      extraType: "wide",
      wicket: false,
    };
  }
  if (outcome < 0.1) {
    return {
      batter: pick(batters),
      bowler: pick(bowlers),
      runs: Math.floor(random() * 2),
      extras: 1,
      extraType: "no-ball",
      wicket: false,
    };
  }

  const result = random();
  const runs = result < 0.38 ? 0 : result < 0.67 ? 1 : result < 0.8 ? 2 : result < 0.86 ? 3 : result < 0.97 ? 4 : 6;
  return {
    batter: pick(batters),
    bowler: pick(bowlers),
    runs,
    extras: 0,
    extraType: null,
    wicket: random() < 0.035,
  };
}

function simulateBall(matchId) {
  const delivery = createDelivery();
  const ball = addBall(matchId, { ...delivery, commentary: "" });
  if (!ball) return null;
  const commentary = localCommentary(ball);
  db.prepare("UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?").run(
    commentary,
    matchId,
    ball.seq,
  );
  return { ...ball, commentary };
}

function enrichCommentary(matchId, ball, onUpdated) {
  if (!ball) return;
  void generateCommentary(ball)
    .then((commentary) => {
      if (!commentary) return;
      db.prepare("UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?").run(
        commentary,
        matchId,
        ball.seq,
      );
      onUpdated({ type: "commentary", seq: ball.seq, commentary });
    })
    .catch((error) => {
      console.error(`AI commentary unavailable for ball ${ball.seq}:`, error.message);
    });
}

module.exports = { createDelivery, enrichCommentary, simulateBall };
