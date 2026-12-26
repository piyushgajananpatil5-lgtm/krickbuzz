const { addBall, db, getInningsScore, getMatch } = require("../models/matchStore");
const { generateCommentary, localCommentary } = require("./ai");

const batters = [
  "R. Sharma",
  "S. Gill",
  "V. Kohli",
  "S. Iyer",
  "H. Pandya",
  "R. Jadeja",
  "KL Rahul",
  "A. Patel",
  "J. Bumrah",
  "K. Yadav",
  "M. Siraj",
];
const bowlers = ["P. Cummins", "M. Starc", "J. Hazlewood", "A. Zampa", "G. Maxwell"];

function createDelivery(random = Math.random, players = {}) {
  const pick = (items) => items[Math.floor(random() * items.length)];
  const batter = players.striker || pick(batters);
  const bowler = players.bowler || pick(bowlers);
  const outcome = random();

  if (outcome < 0.07) {
    return {
      batter,
      bowler,
      runs: 0,
      extras: 1 + Math.floor(random() * 3),
      extraType: "wide",
      wicket: false,
    };
  }
  if (outcome < 0.1) {
    return {
      batter,
      bowler,
      runs: Math.floor(random() * 2),
      extras: 1,
      extraType: "no-ball",
      wicket: false,
    };
  }
  if (outcome < 0.14) {
    return {
      batter,
      bowler,
      runs: 0,
      extras: 1 + Math.floor(random() * 3),
      extraType: random() < 0.5 ? "bye" : "leg-bye",
      wicket: false,
    };
  }

  const result = random();
  const wicket = random() < 0.035;
  const runs = wicket
    ? 0
    : result < 0.38
      ? 0
      : result < 0.67
        ? 1
        : result < 0.8
          ? 2
          : result < 0.86
            ? 3
            : result < 0.97
              ? 4
              : 6;
  return {
    batter,
    bowler,
    runs,
    extras: 0,
    extraType: null,
    wicket,
  };
}

function getBattingState(match) {
  let state = db
    .prepare(
      `SELECT striker, non_striker, next_batter_index AS nextBatterIndex
       FROM batting_state WHERE match_id = ? AND cycle = ? AND innings = ?`,
    )
    .get(match.id, match.cycle, match.innings);
  if (state) return state;

  state = { striker: batters[0], nonStriker: batters[1], nextBatterIndex: 2 };
  db.prepare(
    `INSERT INTO batting_state (match_id, cycle, innings, striker, non_striker, next_batter_index)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    match.id,
    match.cycle,
    match.innings,
    state.striker,
    state.nonStriker,
    state.nextBatterIndex,
  );
  return state;
}

function advanceBattingState(matchId, ball) {
  const match = getMatch(matchId);
  if (!match || match.cycle !== ball.cycle || match.innings !== ball.innings) return;
  const state = db
    .prepare(
      `SELECT striker, non_striker AS nonStriker, next_batter_index AS nextBatterIndex
       FROM batting_state WHERE match_id = ? AND cycle = ? AND innings = ?`,
    )
    .get(matchId, ball.cycle, ball.innings);
  if (!state) return;

  let { striker, nonStriker, nextBatterIndex } = state;
  if (ball.wicket && nextBatterIndex < batters.length) {
    striker = batters[nextBatterIndex];
    nextBatterIndex += 1;
  }
  const completedRuns =
    ball.extraType === "wide"
      ? Math.max(0, ball.extras - 1)
      : ball.extraType === "bye" || ball.extraType === "leg-bye"
        ? ball.extras
        : ball.runs;
  const overEnded = ball.extraType !== "wide" && ball.extraType !== "no-ball" && ball.scoreAfter.legalBalls % 6 === 0;
  if (completedRuns % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  if (overEnded) [striker, nonStriker] = [nonStriker, striker];

  db.prepare(
    `UPDATE batting_state SET striker = ?, non_striker = ?, next_batter_index = ?
     WHERE match_id = ? AND cycle = ? AND innings = ?`,
  ).run(striker, nonStriker, nextBatterIndex, matchId, ball.cycle, ball.innings);
}

function simulateBall(matchId) {
  const match = getMatch(matchId);
  if (!match || match.status !== "live") return null;
  const state = getBattingState(match);
  const over = Math.floor(getInningsScore(matchId, match.cycle, match.innings).legal_balls / 6);
  const delivery = createDelivery(Math.random, {
    striker: state.striker,
    bowler: bowlers[over % bowlers.length],
  });
  const ball = addBall(matchId, { ...delivery, commentary: "" });
  if (!ball) return null;
  advanceBattingState(matchId, ball);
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
