const db = require("./database");

const MAX_OVERS = 20;
const MAX_LEGAL_BALLS = MAX_OVERS * 6;
const MAX_WICKETS = 10;
const stamp = () => new Date().toISOString();

function getInningsScore(matchId, cycle, innings) {
  const score = db
    .prepare(
      `SELECT
        COALESCE(SUM(runs + extras), 0) AS runs,
        COALESCE(SUM(wicket), 0) AS wickets,
        COALESCE(SUM(CASE WHEN extra_type IN ('wide', 'no-ball') THEN 0 ELSE 1 END), 0) AS legal_balls
       FROM balls WHERE match_id = ? AND cycle = ? AND innings = ?`,
    )
    .get(matchId, cycle, innings);
  const overs = `${Math.floor(score.legal_balls / 6)}.${score.legal_balls % 6}`;
  const runRate = score.legal_balls
    ? Number(((score.runs * 6) / score.legal_balls).toFixed(2))
    : 0;

  return { ...score, overs, runRate };
}

function getMatch(matchId) {
  const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId);
  if (!match) return null;
  const score = getInningsScore(matchId, match.cycle, match.innings);
  const latest = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM balls WHERE match_id = ?")
    .get(matchId);
  const inningsScores = {};
  for (const innings of [1, 2]) {
    const inningsScore = getInningsScore(matchId, match.cycle, innings);
    inningsScores[innings] = {
      runs: inningsScore.runs,
      wickets: inningsScore.wickets,
      legalBalls: inningsScore.legal_balls,
      overs: inningsScore.overs,
      runRate: inningsScore.runRate,
    };
  }

  return {
    id: match.id,
    homeTeam: match.home_team,
    awayTeam: match.away_team,
    status: match.status,
    cycle: match.cycle,
    innings: match.innings,
    lastResult: match.last_result,
    score: {
      runs: score.runs,
      wickets: score.wickets,
      legalBalls: score.legal_balls,
      overs: score.overs,
      runRate: score.runRate,
    },
    inningsScores,
    latestSeq: latest.latest_seq,
    updatedAt: match.updated_at,
  };
}

function listMatches() {
  return db
    .prepare("SELECT id FROM matches ORDER BY id")
    .all()
    .map(({ id }) => getMatch(id));
}

function toBall(row) {
  if (!row) return null;
  return {
    seq: row.seq,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over_number,
    ball: row.ball_number,
    batter: row.batter,
    bowler: row.bowler,
    runs: row.runs,
    extras: row.extras,
    extraType: row.extra_type,
    wicket: Boolean(row.wicket),
    commentary: row.commentary,
    createdAt: row.created_at,
    scoreAfter: {
      cycle: row.cycle,
      runs: row.total_runs,
      wickets: row.wickets,
      legalBalls: row.legal_balls,
      overs: `${Math.floor(row.legal_balls / 6)}.${row.legal_balls % 6}`,
      runRate: row.run_rate,
    },
  };
}

function getBalls(matchId, since = 0) {
  return db
    .prepare("SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq")
    .all(matchId, since)
    .map(toBall);
}

function validateDelivery(delivery) {
  const extraTypes = [null, "wide", "no-ball", "bye", "leg-bye"];
  if (
    !Number.isInteger(delivery.runs) ||
    delivery.runs < 0 ||
    delivery.runs > 6 ||
    !Number.isInteger(delivery.extras) ||
    delivery.extras < 0 ||
    delivery.extras > 6 ||
    !extraTypes.includes(delivery.extraType) ||
    typeof delivery.wicket !== "boolean" ||
    !delivery.batter ||
    !delivery.bowler
  ) {
    throw new TypeError("Delivery data is invalid.");
  }
  if (
    (delivery.extraType === "wide" && (delivery.extras < 1 || delivery.runs > 0)) ||
    (delivery.extraType === "no-ball" && delivery.extras < 1) ||
    (["bye", "leg-bye"].includes(delivery.extraType) && delivery.runs > 0) ||
    (!delivery.extraType && delivery.extras > 0)
  ) {
    throw new TypeError("Delivery runs and extras do not follow cricket scoring rules.");
  }
}

function addBall(matchId, delivery) {
  validateDelivery(delivery);
  return db.transaction(() => {
    const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId);
    if (!match || match.status !== "live") return null;

    const { innings, cycle } = match;
    const before = getInningsScore(matchId, cycle, innings);
    if (before.wickets >= MAX_WICKETS || before.legal_balls >= MAX_LEGAL_BALLS) {
      return null;
    }

    const overNumber = Math.floor(before.legal_balls / 6) + 1;
    const ballNumber = (before.legal_balls % 6) + 1;
    const legal = delivery.extraType !== "wide" && delivery.extraType !== "no-ball";
    const totalRuns = before.runs + delivery.runs + delivery.extras;
    const legalBalls = before.legal_balls + (legal ? 1 : 0);
    const wickets = before.wickets + (delivery.wicket ? 1 : 0);
    const runRate = legalBalls
      ? Number(((totalRuns * 6) / legalBalls).toFixed(2))
      : 0;
    const seq =
      db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM balls WHERE match_id = ?")
        .get(matchId).seq;
    const createdAt = stamp();

    db.prepare(
      `INSERT INTO balls (
        match_id, seq, cycle, innings, over_number, ball_number, batter, bowler,
        runs, extras, extra_type, wicket, commentary, total_runs, wickets,
        legal_balls, run_rate, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      matchId,
      seq,
      cycle,
      innings,
      overNumber,
      ballNumber,
      delivery.batter,
      delivery.bowler,
      delivery.runs,
      delivery.extras,
      delivery.extraType,
      delivery.wicket ? 1 : 0,
      delivery.commentary,
      totalRuns,
      wickets,
      legalBalls,
      runRate,
      createdAt,
    );

    const firstInnings = innings === 2 ? getInningsScore(matchId, cycle, 1) : null;
    const targetReached = innings === 2 && totalRuns >= firstInnings.runs + 1;
    const inningsEnded =
      wickets >= MAX_WICKETS || legalBalls >= MAX_LEGAL_BALLS || targetReached;

    if ((legal && legalBalls % 6 === 0) || inningsEnded) {
      scorePredictions(matchId, cycle, innings, overNumber);
    }

    let nextCycle = cycle;
    let nextInnings = innings;
    let lastResult = match.last_result;

    if (inningsEnded) {
      if (innings === 1) {
        nextInnings = 2;
      } else {
        if (targetReached) {
          const wicketsRemaining = MAX_WICKETS - wickets;
          lastResult = `${match.away_team} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? "" : "s"}.`;
        } else if (totalRuns === firstInnings.runs) {
          lastResult = "The match was tied.";
        } else {
          const runMargin = firstInnings.runs - totalRuns;
          lastResult = `${match.home_team} won by ${runMargin} run${runMargin === 1 ? "" : "s"}.`;
        }
        nextCycle += 1;
        nextInnings = 1;
      }
    }

    db.prepare(
      "UPDATE matches SET cycle = ?, innings = ?, last_result = ?, updated_at = ? WHERE id = ?",
    ).run(nextCycle, nextInnings, lastResult, createdAt, matchId);

    const ball = toBall(
      db.prepare("SELECT * FROM balls WHERE match_id = ? AND seq = ?").get(matchId, seq),
    );
    ball.matchState = getMatch(matchId);
    return ball;
  })();
}

function reserveChatSlot(userId, now = Date.now()) {
  return db.transaction(() => {
    db.prepare("DELETE FROM chat_rate_events WHERE user_id = ? AND created_at_ms <= ?").run(
      userId,
      now - 10_000,
    );
    const count = db
      .prepare("SELECT COUNT(*) AS count FROM chat_rate_events WHERE user_id = ?")
      .get(userId).count;
    if (count >= 5) return false;
    db.prepare("INSERT INTO chat_rate_events (user_id, created_at_ms) VALUES (?, ?)").run(
      userId,
      now,
    );
    return true;
  })();
}

function scorePredictions(matchId, cycle, innings, overNumber) {
  const overScore = db
    .prepare(
      `SELECT COALESCE(SUM(runs + extras), 0) AS runs
       FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ?`,
    )
    .get(matchId, cycle, innings, overNumber).runs;
  const actual = overScore <= 5 ? "0-5" : overScore <= 10 ? "6-10" : "11+";
  const buckets = ["0-5", "6-10", "11+"];

  for (const prediction of db
    .prepare(
      `SELECT id, bucket FROM predictions
       WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ? AND points IS NULL`,
    )
    .all(matchId, cycle, innings, overNumber)) {
    const distance = Math.abs(buckets.indexOf(prediction.bucket) - buckets.indexOf(actual));
    const points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    db.prepare("UPDATE predictions SET points = ? WHERE id = ?").run(points, prediction.id);
  }
}

function getLeaderboard(matchId) {
  const entries = db
    .prepare(
      `SELECT u.id AS userId, u.name,
        COALESCE(SUM(p.points), 0) AS points,
        COUNT(p.id) AS totalPredictions,
        COUNT(p.points) AS scoredPredictions,
        COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exactHits,
        COALESCE(SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END), 0) AS closeCalls,
        CASE WHEN COUNT(p.points) = 0 THEN 0
          ELSE ROUND(100.0 * SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) / COUNT(p.points))
        END AS accuracy
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id
       ORDER BY points DESC, exactHits DESC, accuracy DESC, u.name COLLATE NOCASE ASC
       LIMIT 50`,
    )
    .all(matchId);

  return entries.map((entry, index) => {
    const recent = db
      .prepare(
        `SELECT points FROM predictions
         WHERE match_id = ? AND user_id = ? AND points IS NOT NULL
         ORDER BY cycle DESC, innings DESC, over_number DESC LIMIT 5`,
      )
      .all(matchId, entry.userId);
    let currentStreak = 0;
    for (const result of recent) {
      if (result.points === 0) break;
      currentStreak += 1;
    }

    let bestStreak = 0;
    let streak = 0;
    const history = db
      .prepare(
        `SELECT points FROM predictions
         WHERE match_id = ? AND user_id = ? AND points IS NOT NULL
         ORDER BY cycle, innings, over_number`,
      )
      .all(matchId, entry.userId);
    for (const result of history) {
      streak = result.points > 0 ? streak + 1 : 0;
      bestStreak = Math.max(bestStreak, streak);
    }

    return {
      rank: index + 1,
      ...entry,
      currentStreak,
      bestStreak,
      form: recent.reverse().map(({ points }) => (points === 10 ? "exact" : points === 3 ? "close" : "miss")),
    };
  });
}

module.exports = {
  MAX_LEGAL_BALLS,
  MAX_OVERS,
  MAX_WICKETS,
  addBall,
  db,
  getBalls,
  getInningsScore,
  getLeaderboard,
  getMatch,
  listMatches,
  reserveChatSlot,
  stamp,
};
