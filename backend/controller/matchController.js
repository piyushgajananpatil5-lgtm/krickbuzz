const { db, getBalls, getLeaderboard, getMatch, listMatches, reserveChatSlot, stamp } = require("../models/matchStore");
const { answerFromMatchData, moderateChat } = require("../services/ai");
const { enrichCommentary, simulateBall } = require("../services/simulator");

function publishBall(matchId, ball, hub) {
  if (!ball) return;
  hub.broadcast(matchId, { type: "ball", ...ball });
  enrichCommentary(matchId, ball, (update) => hub.broadcast(matchId, update));
}

function requireMatch(req, res, next) {
  if (!getMatch(req.params.id)) {
    return res.status(404).json({ error: "Match not found." });
  }
  return next();
}

function list(req, res) {
  return res.json({ matches: listMatches() });
}

function getById(req, res) {
  return res.json({ match: getMatch(req.params.id) });
}

function balls(req, res) {
  const since = req.query.since === undefined ? 0 : Number(req.query.since);
  if (!Number.isSafeInteger(since) || since < 0) {
    return res.status(400).json({ error: "since must be a non-negative integer." });
  }
  return res.json({ balls: getBalls(req.params.id, since) });
}

function leaderboard(req, res) {
  return res.json({ leaderboard: getLeaderboard(req.params.id) });
}

async function predict(req, res) {
  const { innings, over, bucket } = req.body;
  if (
    !Number.isSafeInteger(innings) ||
    innings < 1 ||
    !Number.isSafeInteger(over) ||
    over < 1 ||
    !["0-5", "6-10", "11+"].includes(bucket)
  ) {
    return res.status(400).json({ error: "Provide innings, over and a valid runs bucket." });
  }

  const match = getMatch(req.params.id);
  const nextOver = Math.floor(match.score.legalBalls / 6) + 1;
  if (innings !== match.innings || over !== nextOver) {
    return res.status(409).json({ error: "Predictions are only open for the next over." });
  }
  const hasStarted = db
    .prepare(
      "SELECT 1 FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_number = ? LIMIT 1",
    )
    .get(req.params.id, match.cycle, innings, over);
  if (hasStarted) {
    return res.status(409).json({ error: "That over has already started." });
  }

  try {
    const result = db
      .prepare(
        `INSERT INTO predictions (match_id, user_id, cycle, innings, over_number, bucket, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(req.params.id, req.user.id, match.cycle, innings, over, bucket, stamp());
    return res.status(201).json({
      prediction: {
        id: result.lastInsertRowid,
        cycle: match.cycle,
        innings,
        over,
        bucket,
        points: null,
      },
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "You already predicted this over." });
    }
    throw error;
  }
}

function getChat(req, res) {
  const messages = db
    .prepare(
      `SELECT id, user_id AS userId, user_name AS name, text, created_at AS createdAt
       FROM chat_messages
       WHERE match_id = ? AND status = 'visible'
       ORDER BY id DESC LIMIT 60`,
    )
    .all(req.params.id)
    .reverse();
  return res.json({ messages });
}

async function postChat(req, res) {
  const text = typeof req.body.text === "string" ? req.body.text.trim() : "";
  if (!text || text.length > 500) {
    return res.status(400).json({ error: "Chat text must be between 1 and 500 characters." });
  }

  const moderationReason = await moderateChat(text);
  if (moderationReason) {
    return res.status(422).json({ error: moderationReason });
  }
  if (!reserveChatSlot(req.user.id)) {
    return res.status(429).json({ error: "Chat limit reached. Try again in a few seconds." });
  }

  const createdAt = stamp();
  const result = db
    .prepare(
      `INSERT INTO chat_messages (match_id, user_id, user_name, text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(req.params.id, req.user.id, req.user.name, text, createdAt);
  const message = {
    id: result.lastInsertRowid,
    userId: req.user.id,
    name: req.user.name,
    text,
    createdAt,
  };
  req.app.locals.hub.broadcast(req.params.id, { type: "chat", message });
  return res.status(201).json({ message });
}

function ask(req, res) {
  const question = typeof req.body.question === "string" ? req.body.question.trim() : "";
  if (!question || question.length > 500) {
    return res.status(400).json({ error: "Question must be between 1 and 500 characters." });
  }
  return res.json({ answer: answerFromMatchData(req.params.id, question) });
}

function simulate(req, res) {
  const ball = simulateBall(req.params.id);
  publishBall(req.params.id, ball, req.app.locals.hub);
  return res.status(201).json({ ball });
}

function adminChat(req, res) {
  const messages = db
    .prepare(
      `SELECT id, user_id AS userId, user_name AS name, text, status,
        moderation_reason AS moderationReason, created_at AS createdAt
       FROM chat_messages WHERE match_id = ?
       ORDER BY id DESC LIMIT 100`,
    )
    .all(req.params.id);
  return res.json({ messages });
}

function blockChatMessage(req, res) {
  const reason =
    typeof req.body.reason === "string" && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 200)
      : "Hidden by a match admin.";
  const result = db
    .prepare(
      "UPDATE chat_messages SET status = 'blocked', moderation_reason = ? WHERE id = ? AND match_id = ?",
    )
    .run(reason, Number(req.params.messageId), req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Chat message not found." });

  req.app.locals.hub.broadcast(req.params.id, {
    type: "chat_removed",
    messageId: Number(req.params.messageId),
  });
  return res.json({ messageId: Number(req.params.messageId), status: "blocked" });
}

module.exports = {
  adminChat,
  ask,
  balls,
  blockChatMessage,
  getById,
  getChat,
  leaderboard,
  list,
  postChat,
  predict,
  requireMatch,
  simulate,
};
