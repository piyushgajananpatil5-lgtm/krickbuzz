const db = require("./database");

const stamp = () => new Date().toISOString();

function getInningsScore(matchId, innings) {
  const score = db
    .prepare(
      `SELECT
        COALESCE(SUM(runs + extras), 0) AS runs,
        COALESCE(SUM(wicket), 0) AS wickets,
        COALESCE(SUM(CASE WHEN extra_type IN ('wide', 'no-ball') THEN 0 ELSE 1 END), 0) AS legal_balls
       FROM balls WHERE match_id = ? AND innings = ?`,
    )
    .get(matchId, innings);
  const overs = `${Math.floor(score.legal_balls / 6)}.${score.legal_balls % 6}`;
  const runRate = score.legal_balls
    ? Number(((score.runs * 6) / score.legal_balls).toFixed(2))
    : 0;

  return { ...score, overs, runRate };
}

function getMatch(matchId) {
  const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId);
  if (!match) return null;
  const score = getInningsScore(matchId, match.innings);
  const latest = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM balls WHERE match_id = ?")
    .get(matchId);
  const inningsScores = {};
  for (const innings of [1, 2]) {
    const inningsScore = getInningsScore(matchId, innings);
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
    innings: match.innings,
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

function addBall(matchId, delivery) {
  return db.transaction(() => {
    const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId);
    if (!match) return null;

    const innings = match.innings;
    const before = getInningsScore(matchId, innings);
    const overNumber = Math.floor(before.legal_balls / 6) + 1;
    const ballNumber = (before.legal_balls % 6) + 1;
    const legal = delivery.extraType !== "wide" && delivery.extraType !== "no-ball";
    const runs = delivery.runs;
    const extras = delivery.extras;
    const totalRuns = before.runs + runs + extras;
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
        match_id, seq, innings, over_number, ball_number, batter, bowler,
        runs, extras, extra_type, wicket, commentary, total_runs, wickets,
        legal_balls, run_rate, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      matchId,
      seq,
      innings,
      overNumber,
      ballNumber,
      delivery.batter,
      delivery.bowler,
      runs,
      extras,
      delivery.extraType,
      delivery.wicket ? 1 : 0,
      delivery.commentary,
      totalRuns,
      wickets,
      legalBalls,
      runRate,
      createdAt,
    );

    if (legal && legalBalls % 6 === 0) {
      scorePredictions(matchId, innings, overNumber);
    }

    const nextInnings = legalBalls >= 120 ? (innings === 1 ? 2 : 1) : innings;
    db.prepare("UPDATE matches SET innings = ?, updated_at = ? WHERE id = ?").run(
      nextInnings,
      createdAt,
      matchId,
    );

    return toBall(
      db.prepare("SELECT * FROM balls WHERE match_id = ? AND seq = ?").get(matchId, seq),
    );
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

function scorePredictions(matchId, innings, overNumber) {
  const overScore = db
    .prepare(
      `SELECT COALESCE(SUM(runs + extras), 0) AS runs
       FROM balls WHERE match_id = ? AND innings = ? AND over_number = ?`,
    )
    .get(matchId, innings, overNumber).runs;
  const actual = overScore <= 5 ? "0-5" : overScore <= 10 ? "6-10" : "11+";
  const buckets = ["0-5", "6-10", "11+"];

  for (const prediction of db
    .prepare(
      `SELECT id, bucket FROM predictions
       WHERE match_id = ? AND innings = ? AND over_number = ? AND points IS NULL`,
    )
    .all(matchId, innings, overNumber)) {
    const distance = Math.abs(buckets.indexOf(prediction.bucket) - buckets.indexOf(actual));
    const points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    db.prepare("UPDATE predictions SET points = ? WHERE id = ?").run(points, prediction.id);
  }
}

function getLeaderboard(matchId) {
  return db
    .prepare(
      `SELECT u.id AS userId, u.name,
        COALESCE(SUM(p.points), 0) AS points,
        COUNT(p.points) AS scoredPredictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id
       ORDER BY points DESC, u.name COLLATE NOCASE ASC
       LIMIT 50`,
    )
    .all(matchId)
    .map((row, index) => ({ rank: index + 1, ...row }));
}

module.exports = {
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
