const { db, getInningsScore, MAX_LEGAL_BALLS, MAX_WICKETS } = require("../models/matchStore");

const abusivePattern =
  /\b(?:fuck(?:ing|er|ed)?|shit(?:ty)?|bitch(?:es)?|asshole|bastard|cunt)\b/i;

function localCommentary(ball) {
  const delivery = `${ball.over}.${ball.ball}`;
  if (ball.wicket) return `WICKET! ${ball.batter} is out at ${delivery}.`;
  if (ball.extraType === "wide") {
    return `Wide from ${ball.bowler}; ${ball.extras} extra run${ball.extras === 1 ? "" : "s"}.`;
  }
  if (ball.extraType === "no-ball") {
    return `No-ball from ${ball.bowler}; ${ball.runs} off the bat and ${ball.extras} extra run${ball.extras === 1 ? "" : "s"}.`;
  }
  if (ball.extraType === "bye" || ball.extraType === "leg-bye") {
    return `${ball.extras} ${ball.extraType}${ball.extras === 1 ? "" : "s"} off ${ball.bowler}.`;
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
      model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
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
  const score = getInningsScore(matchId, match.cycle, match.innings);
  const overs = score.overs;
  const runRate = score.legal_balls
    ? ((score.runs * 6) / score.legal_balls).toFixed(2)
    : "0.00";

  if (/\bwho(?: is|'s) (?:currently )?(?:winning|ahead)\b|\bwho(?: is|'s) (?:currently )?leading\b(?!\s+(?:the )?(?:scorer|scoring|batter))|\bwhich team is (?:winning|ahead|leading)\b/.test(normalized)) {
    if (match.innings === 1) {
      const previousResult = match.last_result ? ` Previous cycle: ${match.last_result}` : "";
      return `No winner is decided in the current cycle. ${match.home_team} are batting first at ${score.runs}/${score.wickets} after ${overs} overs.${previousResult}`;
    }

    const firstInnings = getInningsScore(matchId, match.cycle, 1);
    const target = firstInnings.runs + 1;
    const runsNeeded = Math.max(0, target - score.runs);
    const ballsRemaining = Math.max(0, MAX_LEGAL_BALLS - score.legal_balls);
    const wicketsRemaining = Math.max(0, MAX_WICKETS - score.wickets);
    return `${match.away_team} are chasing ${target}. They need ${runsNeeded} run${runsNeeded === 1 ? "" : "s"} from ${ballsRemaining} legal balls with ${wicketsRemaining} wicket${wicketsRemaining === 1 ? "" : "s"} remaining. The match is still in progress.`;
  }

  if (/\b(target|runs needed to win|runs to win)\b/.test(normalized)) {
    if (match.innings === 1) {
      return `The target is not set yet. ${match.home_team} are still batting in the first innings.`;
    }
    const firstInnings = getInningsScore(matchId, match.cycle, 1);
    const target = firstInnings.runs + 1;
    const runsNeeded = Math.max(0, target - score.runs);
    return `${match.away_team} need ${runsNeeded} more run${runsNeeded === 1 ? "" : "s"} to reach the target of ${target}.`;
  }

  if (/top scor|most run|leading (?:the )?(?:batter|scorer|scoring)/.test(normalized)) {
    const top = db
      .prepare(
        `SELECT batter AS name, SUM(runs) AS runs
         FROM balls WHERE match_id = ? AND cycle = ? AND innings = ?
         GROUP BY batter ORDER BY runs DESC, name ASC LIMIT 1`,
      )
      .get(matchId, match.cycle, match.innings);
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
    const battingTeam = match.innings === 1 ? match.home_team : match.away_team;
    return `${battingTeam} are ${score.runs}/${score.wickets} after ${overs} overs.`;
  }
  if (/last ball|last delivery|just happened|latest ball/.test(normalized)) {
    const last = db
      .prepare(
        "SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(matchId, match.cycle);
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
