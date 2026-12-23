const { db } = require("../models/matchStore");

const abusivePattern =
  /\b(?:fuck(?:ing|er|ed)?|shit(?:ty)?|bitch(?:es)?|asshole|bastard|cunt)\b/i;

function localCommentary(ball) {
  const delivery = `${ball.over}.${ball.ball}`;
  if (ball.wicket) return `WICKET! ${ball.batter} is out at ${delivery}.`;
  if (ball.extraType) {
    return `${ball.extraType} from ${ball.bowler}; ${ball.extras} extra run${ball.extras === 1 ? "" : "s"}.`;
  }
  if (ball.runs === 4) return `FOUR! ${ball.batter} finds the boundary at ${delivery}.`;
  if (ball.runs === 6) return `SIX! ${ball.batter} clears the rope at ${delivery}.`;
  return `${ball.batter} adds ${ball.runs} run${ball.runs === 1 ? "" : "s"} at ${delivery}.`;
}

async function groqCompletion(messages, timeoutMs = 2500) {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      messages,
      temperature: 0.2,
      max_tokens: 100,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Groq returned HTTP ${response.status}.`);
  }
  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Groq returned an empty response.");
  }
  return content.trim().replace(/[\r\n]+/g, " ").slice(0, 180);
}

async function generateCommentary(ball) {
  if (!process.env.GROQ_API_KEY) return null;
  return groqCompletion([
    {
      role: "system",
      content:
        "Write one short cricket commentary line using only the delivery facts in the user message. Do not infer match context, add statistics, or invent events. Return only the line.",
    },
    {
      role: "user",
      content: JSON.stringify({
        batter: ball.batter,
        bowler: ball.bowler,
        runs: ball.runs,
        extras: ball.extras,
        extraType: ball.extraType,
        wicket: ball.wicket,
        over: ball.over,
        ball: ball.ball,
      }),
    },
  ]);
}

async function moderateChat(text) {
  if (abusivePattern.test(text)) return "Message contains abusive language.";
  if (!process.env.GROQ_API_KEY) return null;

  try {
    const result = await groqCompletion(
      [
        {
          role: "system",
          content:
            'Classify whether this short cricket fan chat message contains harassment, threats, hate speech, or explicit abuse. Return only JSON: {"blocked":true|false}.',
        },
        { role: "user", content: text },
      ],
      1800,
    );
    const decision = JSON.parse(result);
    return decision.blocked === true ? "Message was blocked by automated moderation." : null;
  } catch (error) {
    console.error("AI chat moderation unavailable:", error.message);
    throw Object.assign(new Error("AI moderation is unavailable. Please retry shortly."), {
      statusCode: 503,
    });
  }
}

function answerFromMatchData(matchId, question) {
  const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId);
  if (!match) return null;
  const normalized = question.toLowerCase();
  const score = db
    .prepare(
      `SELECT COALESCE(SUM(runs + extras), 0) AS runs,
        COALESCE(SUM(wicket), 0) AS wickets,
        COALESCE(SUM(CASE WHEN extra_type IN ('wide', 'no-ball') THEN 0 ELSE 1 END), 0) AS legal_balls
       FROM balls WHERE match_id = ? AND innings = ?`,
    )
    .get(matchId, match.innings);
  const overs = `${Math.floor(score.legal_balls / 6)}.${score.legal_balls % 6}`;
  const runRate = score.legal_balls
    ? ((score.runs * 6) / score.legal_balls).toFixed(2)
    : "0.00";

  if (/top scor|most run|leading batter/.test(normalized)) {
    const top = db
      .prepare(
        `SELECT batter AS name, SUM(runs) AS runs
         FROM balls WHERE match_id = ? AND innings = ?
         GROUP BY batter ORDER BY runs DESC, name ASC LIMIT 1`,
      )
      .get(matchId, match.innings);
    return top
      ? `${top.name} leads the current innings with ${top.runs} batter runs.`
      : "There are no batter runs recorded in the current innings yet.";
  }
  if (/run rate|scoring rate/.test(normalized)) {
    return `The current run rate is ${runRate} runs per over.`;
  }
  if (/\b(over|overs)\b/.test(normalized)) {
    return `The current innings is at ${overs} overs (${score.legal_balls} legal balls).`;
  }
  if (/\b(wicket|wickets|out)\b/.test(normalized)) {
    return `${match.innings === 1 ? match.home_team : match.away_team} have lost ${score.wickets} wicket${score.wickets === 1 ? "" : "s"} in innings ${match.innings}.`;
  }
  if (/\b(score|runs|how many)\b/.test(normalized)) {
    return `${match.innings === 1 ? match.home_team : match.away_team} are ${score.runs}/${score.wickets} after ${overs} overs.`;
  }
  if (/last ball|last delivery|just happened|latest ball/.test(normalized)) {
    const last = db
      .prepare(
        "SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(matchId);
    return last
      ? last.commentary
      : "No delivery has been recorded yet, so there is no latest-ball update.";
  }
  if (/who is batting|batting team/.test(normalized)) {
    return `${match.innings === 1 ? match.home_team : match.away_team} are batting in innings ${match.innings}.`;
  }

  return "I can answer questions about the current score, overs, wickets, run rate, top scorer, batting team, or latest delivery. I won't guess beyond the stored match data.";
}

module.exports = {
  answerFromMatchData,
  generateCommentary,
  localCommentary,
  moderateChat,
};
