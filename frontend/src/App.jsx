import { useCallback, useEffect, useRef, useState } from "react";
import "./styles.css";

const apiBase = (
  import.meta.env.VITE_API_URL ||
  (import.meta.env.PROD ? "https://krickbuzz.onrender.com" : "")
).replace(/\/$/, "");
const predictionBuckets = ["0-5", "6-10", "11+"];
const storedAuth = (() => {
  try {
    return JSON.parse(localStorage.getItem("krikbuzz:auth") || "null");
  } catch {
    return null;
  }
})();

async function api(path, options = {}) {
  const headers = { "content-type": "application/json", ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let result;
  try {
    result = await response.json();
  } catch {
    const error = new Error(`The server returned an invalid response (${response.status}).`);
    error.status = response.status;
    if (response.status === 401 && options.token) {
      window.dispatchEvent(new Event("krikbuzz:auth-expired"));
    }
    throw error;
  }
  if (!response.ok) {
    const error = new Error(result.error || `Request failed (${response.status}).`);
    error.status = response.status;
    if (response.status === 401 && options.token) {
      window.dispatchEvent(new Event("krikbuzz:auth-expired"));
    }
    throw error;
  }
  return result;
}

function socketAddress(matchId, since) {
  const url = new URL(apiBase || window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = new URLSearchParams({ matchId, since: String(since) }).toString();
  return url.toString();
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(value),
  );
}

function ballLabel(ball) {
  if (ball.wicket) return "W";
  if (ball.extraType === "wide") return "Wd";
  if (ball.extraType === "no-ball") return ball.runs ? `N${ball.runs}` : "Nb";
  if (ball.extraType === "bye") return `B${ball.extras}`;
  if (ball.extraType === "leg-bye") return `L${ball.extras}`;
  return String(ball.runs);
}

function App() {
  const [auth, setAuth] = useState(storedAuth);
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [connection, setConnection] = useState("connecting");
  const [activeTab, setActiveTab] = useState("live");
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const lastSeq = useRef(0);
  const token = auth?.token;

  const refreshMatch = useCallback(async () => {
    const result = await api("/api/matches");
    const demo = result.matches.find((item) => item.id === "demo");
    if (demo) setMatch(demo);
    return demo;
  }, []);

  useEffect(() => {
    const handleExpiredSession = () => {
      localStorage.removeItem("krikbuzz:auth");
      setAuth(null);
      setAuthNotice("Your saved session expired. Sign in again to predict or chat.");
    };
    window.addEventListener("krikbuzz:auth-expired", handleExpiredSession);
    return () => window.removeEventListener("krikbuzz:auth-expired", handleExpiredSession);
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    api("/api/auth/me", { token })
      .then((result) => {
        if (cancelled) return;
        const nextAuth = { token, user: result.user };
        localStorage.setItem("krikbuzz:auth", JSON.stringify(nextAuth));
        setAuth(nextAuth);
      })
      .catch((error) => {
        if (!cancelled && error.status !== 401) {
          setAuthNotice("Could not verify your saved account. Sign in again if protected actions fail.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    async function loadMatch() {
      setLoading(true);
      try {
        const result = await api("/api/matches");
        const demo = result.matches.find((item) => item.id === "demo");
        if (!demo) throw new Error("The demo match is not available.");
        const saved = Number(localStorage.getItem(`krikbuzz:lastSeq:${demo.id}`) || 0);
        const since = saved > 0 && saved <= demo.latestSeq ? saved : Math.max(0, demo.latestSeq - 30);
        const history = await api(`/api/matches/${demo.id}/balls?since=${since}`);
        if (cancelled) return;
        const newestBall = history.balls.at(-1);
        const initialMatch =
          newestBall && newestBall.seq > demo.latestSeq
            ? {
                ...demo,
                innings: newestBall.innings,
                latestSeq: newestBall.seq,
                score: newestBall.scoreAfter,
                inningsScores: {
                  ...demo.inningsScores,
                  [newestBall.innings]: newestBall.scoreAfter,
                },
              }
            : demo;
        setMatch(initialMatch);
        setBalls(history.balls.slice(-60));
        lastSeq.current =
          newestBall?.seq ?? (saved > 0 && saved <= demo.latestSeq ? saved : demo.latestSeq);
        localStorage.setItem(`krikbuzz:lastSeq:${demo.id}`, String(lastSeq.current));
        setPageError("");
      } catch (error) {
        if (!cancelled) setPageError(error.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadMatch();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!match) return undefined;
    let stopped = false;
    let retryTimer;
    let reconnectAttempt = 0;
    let connectionSocket;

    function connect() {
      if (stopped) return;
      connectionSocket = new WebSocket(socketAddress(match.id, lastSeq.current));
      connectionSocket.onopen = () => {
        reconnectAttempt = 0;
        setConnection("live");
      };
      connectionSocket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          setPageError("Received an unreadable live update.");
          return;
        }
        if (message.type === "ball") {
          if (!Number.isSafeInteger(message.seq) || message.seq <= lastSeq.current) return;
          lastSeq.current = message.seq;
          localStorage.setItem(`krikbuzz:lastSeq:${match.id}`, String(message.seq));
          setBalls((current) => [...current, message].slice(-60));
          setMatch((current) =>
            current
              ? {
                  ...current,
                  ...(message.matchState || {
                    cycle: message.cycle,
                    innings: message.innings,
                    latestSeq: message.seq,
                    score: message.scoreAfter,
                    inningsScores: {
                      ...(message.cycle === current.cycle ? current.inningsScores : {}),
                      [message.innings]: message.scoreAfter,
                    },
                  }),
                }
              : current,
          );
        } else if (message.type === "commentary") {
          setBalls((current) =>
            current.map((ball) =>
              ball.seq === message.seq ? { ...ball, commentary: message.commentary } : ball,
            ),
          );
        } else if (message.type === "chat") {
          window.dispatchEvent(new CustomEvent("krikbuzz:chat", { detail: message.message }));
        } else if (message.type === "chat_removed") {
          window.dispatchEvent(new CustomEvent("krikbuzz:chat-removed", { detail: message.messageId }));
        }
      };
      connectionSocket.onclose = () => {
        if (stopped) return;
        setConnection("reconnecting");
        reconnectAttempt += 1;
        retryTimer = window.setTimeout(connect, Math.min(1000 * 2 ** reconnectAttempt, 10_000));
      };
      connectionSocket.onerror = () => connectionSocket.close();
    }

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retryTimer);
      connectionSocket?.close();
    };
  }, [match?.id]);

  const handleAuth = (result) => {
    const nextAuth = { token: result.token, user: result.user };
    localStorage.setItem("krikbuzz:auth", JSON.stringify(nextAuth));
    setAuth(nextAuth);
    setAuthNotice("");
    setActiveTab("live");
  };

  const logout = () => {
    localStorage.removeItem("krikbuzz:auth");
    setAuth(null);
    setActiveTab("live");
  };

  const navItems = [
    ["live", "Match centre"],
    ["chat", "Fan chat"],
    ["ask", "Ask the match"],
    ["leaderboard", "Leaderboard"],
    ...(auth?.user.role === "admin" ? [["admin", "Admin desk"]] : []),
  ];

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true">K</span>
          <span className="brand-copy">
            <strong>krikbuzz</strong>
            <small>LIVE MATCH CENTRE</small>
          </span>
        </a>
        <div className="topbar-right">
          <span className={`connection-pill ${connection === "live" ? "is-live" : ""}`}>
            <span className="connection-dot" />
            {connection === "live" ? "LIVE UPDATES" : connection.toUpperCase()}
          </span>
          {auth ? (
            <>
              <span className="user-chip">
                <span className="avatar">{auth.user.name.slice(0, 1).toUpperCase()}</span>
                <span>{auth.user.name}</span>
                <span className="role-label">{auth.user.role}</span>
              </span>
              <button className="text-button" onClick={logout}>Sign out</button>
            </>
          ) : (
            <a className="topbar-signin" href="#sign-in">Sign in</a>
          )}
        </div>
      </header>

      <main id="top" className="page-wrap">
        <div className="page-heading">
          <div>
            <div className="eyebrow"><span className="live-dot" /> INDIA AI OPEN · ROUND 2</div>
            <h1>Every ball. Every fan.</h1>
            <p>A live cricket room built for the moments that matter.</p>
          </div>
          <div className="match-meta"><span className="tiny-cricket">✦</span> DEMO MATCH <span>·</span> ALWAYS LIVE</div>
        </div>

        <Scoreboard match={match} balls={balls} loading={loading} />

        {authNotice && (
          <div className="notice notice-error" role="status">
            <span>{authNotice}</span>
            <a className="topbar-signin" href="#sign-in">Sign in</a>
          </div>
        )}
        {pageError && (
          <div className="notice notice-error" role="alert">
            <span>{pageError}</span>
            <button className="text-button" onClick={() => refreshMatch().catch((error) => setPageError(error.message))}>
              Retry
            </button>
          </div>
        )}

        <div className="section-bar">
          <nav className="section-tabs" aria-label="Match centre sections">
            {navItems.map(([key, label]) => (
              <button
                key={key}
                className={`section-tab ${activeTab === key ? "active" : ""}`}
                aria-current={activeTab === key ? "page" : undefined}
                onClick={() => setActiveTab(key)}
              >
                {label}
                {key === "chat" && <span className="tab-live-dot" aria-label="Live" />}
              </button>
            ))}
          </nav>
          {auth && <span className="welcome-note">Welcome to the stands, {auth.user.name.split(" ")[0]}.</span>}
        </div>

        <div className="dashboard-grid">
          <section className="primary-panel" aria-live="polite">
            {activeTab === "live" && <LiveFeed balls={balls} />}
            {activeTab === "chat" && <ChatPanel auth={auth} token={token} />}
            {activeTab === "ask" && <AskPanel />}
            {activeTab === "leaderboard" && <Leaderboard full />}
            {activeTab === "admin" && auth?.user.role === "admin" && (
              <AdminPanel token={token} onSimulate={() => refreshMatch().catch((error) => setPageError(error.message))} />
            )}
          </section>
          <aside className="side-column">
            <PredictionPanel auth={auth} token={token} match={match} balls={balls} />
            <Leaderboard onViewAll={() => setActiveTab("leaderboard")} />
            {auth?.user.role === "admin" && activeTab !== "admin" && (
              <button className="admin-shortcut" onClick={() => setActiveTab("admin")}>
                <span>⚙</span> Open admin moderation desk <span aria-hidden="true">→</span>
              </button>
            )}
            {!auth && <AuthPanel onAuthenticated={handleAuth} />}
          </aside>
        </div>

        <footer className="footer">
          <span>KRICKBUZZ LIVE <span className="footer-separator">/</span> INDIA AI OPEN ROUND 2</span>
          <span>Built for fans, powered by every ball.</span>
        </footer>
      </main>
    </div>
  );
}

function Scoreboard({ match, balls, loading }) {
  const recentBalls = balls.slice(-12).reverse();
  const score = match?.score;
  const target =
    match?.innings === 2 ? (match.inningsScores?.[1]?.runs ?? 0) + 1 : null;
  const runsNeeded = target === null ? null : Math.max(0, target - (score?.runs ?? 0));
  const ballsRemaining = score ? Math.max(0, 120 - score.legalBalls) : 120;
  const homeScore = match?.innings === 1 ? score : match?.inningsScores?.[1];
  const awayScore = match?.innings === 2 ? score : match?.inningsScores?.[2];
  const homeHasBatted = Boolean(match && (match.innings === 1 || homeScore?.legalBalls > 0));
  const awayHasBatted = Boolean(match && (match.innings === 2 || awayScore?.legalBalls > 0));
  return (
    <section className="scoreboard" aria-label="Live score">
      <div className="scoreboard-head">
        <div><span className="live-label"><span className="live-dot" /> LIVE</span>        <span className="match-name">{match?.homeTeam || "INDIA"} vs {match?.awayTeam || "AUSTRALIA"}</span></div>
        <span className="innings-tag">CYCLE {match?.cycle || 1} · INNINGS {match?.innings || 1}</span>
      </div>
      <div className="scoreboard-main" aria-live="polite" aria-atomic="true">
        <div className="team-score">
          <span className="team-flag india-flag" aria-label="India flag"><i /><i /><i /></span>
          <span className="team-name">{match?.homeTeam || "INDIA"}</span>
          <strong>{homeHasBatted ? `${homeScore?.runs ?? 0}/${homeScore?.wickets ?? 0}` : "—"}</strong>
          <small>{homeHasBatted ? `${homeScore?.overs ?? "0.0"} OVERS` : "YET TO BAT"}</small>
        </div>
        <div className="versus-mark"><span>VS</span><i /></div>
        <div className="team-score team-score-away">
          <span className="team-flag aus-flag" aria-label="Australia flag"><i /><i /></span>
          <span className="team-name">{match?.awayTeam || "AUSTRALIA"}</span>
          <strong>{awayHasBatted ? `${awayScore?.runs ?? 0}/${awayScore?.wickets ?? 0}` : "—"}</strong>
          <small>{awayHasBatted ? `${awayScore?.overs ?? "0.0"} OVERS` : "YET TO BAT"}</small>
        </div>
        <div className="score-stats">
          <span className="stats-label">CURRENT RUN RATE</span>
          <strong>{score?.runRate?.toFixed?.(2) ?? "0.00"}</strong>
          <small>RUNS / OVER</small>
          {target && (
            <small className="chase-note">
              TARGET {target} · NEED {runsNeeded} · {ballsRemaining} BALLS LEFT
            </small>
          )}
        </div>
      </div>
      {match?.lastResult && (
        <div className="scoreboard-result" role="status">
          <span>PREVIOUS CYCLE</span>{match.lastResult}
        </div>
      )}
      <div className="scoreboard-foot">
        <div className="recent-balls">
          <span className="recent-label">LAST BALLS</span>
          {loading && balls.length === 0 ? (
            <span className="muted-small">Loading live score…</span>
          ) : recentBalls.length ? (
            recentBalls.map((ball) => (
              <span
                key={ball.seq}
                className={`ball-chip ${ball.wicket ? "ball-wicket" : ""} ${ball.runs === 4 || ball.runs === 6 ? "ball-boundary" : ""}`}
                title={`${ball.commentary} · ${formatTime(ball.createdAt)}`}
              >
                {ballLabel(ball)}
              </span>
            ))
          ) : (
            <span className="muted-small">Waiting for the first delivery</span>
          )}
        </div>
        <div className="scoreboard-seq"><span className="pulse-dot" /> BALL {String(match?.latestSeq ?? 0).padStart(3, "0")}</div>
      </div>
    </section>
  );
}

function LiveFeed({ balls }) {
  const recent = [...balls].reverse();
  return (
    <div className="panel-card feed-card">
      <PanelHeading kicker="BALL BY BALL" title="The live feed" trailing={<span className="feed-count">{balls.length} UPDATES</span>} />
      {recent.length === 0 ? (
        <EmptyState title="The first ball is nearly here" message="The simulator sends a delivery every few seconds. Stay in the room." />
      ) : (
        <ol className="feed-list" aria-label="Ball-by-ball commentary">
          {recent.map((ball) => (
            <li className={`feed-item ${ball.wicket ? "feed-item-wicket" : ""}`} key={ball.seq}>
              <span className="feed-over">{ball.over}.{ball.ball}</span>
              <span               className={`feed-outcome ${ball.wicket ? "outcome-wicket" : ""} ${ball.runs === 4 || ball.runs === 6 ? "outcome-boundary" : ""}`}>{ballLabel(ball)}</span>
              <div className="feed-copy">
                <strong>{ball.commentary || "Commentary is on the way…"}</strong>
                <span>{ball.batter} <span>·</span> {ball.bowler}</span>
              </div>
              <time dateTime={ball.createdAt}>{formatTime(ball.createdAt)}</time>
            </li>
          ))}
        </ol>
      )}
      <div className="feed-footnote"><span className="pulse-dot" /> New deliveries appear here automatically</div>
    </div>
  );
}

function PredictionPanel({ auth, token, match, balls }) {
  const over = Math.floor((match?.score.legalBalls || 0) / 6) + 1;
  const started = balls.some(
    (ball) => ball.cycle === match?.cycle && ball.innings === match?.innings && ball.over === over,
  );
  const [bucket, setBucket] = useState("");
  const [prediction, setPrediction] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPrediction(null);
    setMessage("");
    setBucket("");
  }, [match?.cycle, match?.innings, over]);

  async function submitPrediction(event) {
    event.preventDefault();
    if (!bucket || !match) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await api(`/api/matches/${match.id}/predictions`, {
        method: "POST",
        token,
        body: { innings: match.innings, over, bucket },
      });
      setPrediction(result.prediction);
      setMessage("Prediction locked in. Good luck!");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card prediction-card">
      <PanelHeading kicker="READ THE GAME" title="Predict the over" trailing={<span className="points-badge">+10 PTS</span>} />
      <p className="panel-description">How many runs will come in over {over}? Pick your call before the first ball.</p>
      {auth ? (
        <form onSubmit={submitPrediction}>
          <div className="bucket-options" role="group" aria-label={`Runs in over ${over}`}>
            {predictionBuckets.map((item) => (
              <button
                className={`bucket-button ${bucket === item ? "selected" : ""}`}
                type="button"
                key={item}
                aria-pressed={bucket === item}
                disabled={Boolean(prediction) || started}
                onClick={() => setBucket(item)}
              >
                <strong>{item}</strong><small>RUNS</small>
              </button>
            ))}
          </div>
          <button className="button-primary prediction-submit" disabled={!bucket || busy || started || Boolean(prediction)}>
            {prediction ? "Prediction locked" : started ? "Over in progress" : busy ? "Locking in…" : "Lock my prediction"}
            {!prediction && !started && <span aria-hidden="true">→</span>}
          </button>
          {message && <p className={`form-feedback ${message.includes("locked") ? "success-text" : ""}`} role="status">{message}</p>}
        </form>
      ) : (
        <div className="login-nudge"><span>↗</span> Sign in to make your call.</div>
      )}
      <div className="points-note"><span>✦</span> Exact bucket earns 10 pts · adjacent bucket earns 3</div>
    </section>
  );
}

function Leaderboard({ full = false, onViewAll }) {
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    api("/api/matches/demo/leaderboard")
      .then((result) => {
        setEntries(result.leaderboard);
        setError("");
      })
      .catch((requestError) => setError(requestError.message));
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const visibleEntries = full ? entries : entries.slice(0, 5);
  return (
    <section className="panel-card leaderboard-card">
      <PanelHeading kicker="THE STANDS" title="Fan leaderboard" trailing={<span className="trophy-mark">✦</span>} />
      {error ? (
        <p className="inline-error" role="alert">{error}</p>
      ) : visibleEntries.length === 0 ? (
        <EmptyState title="Your name could be here" message="Make a prediction to join the leaderboard." compact />
      ) : (
        <ol className={`leaderboard-list ${full ? "leaderboard-list-full" : ""}`}>
          {visibleEntries.map((entry) => (
            <li key={entry.userId}>
              <span className={`rank-number ${entry.rank <= 3 ? "rank-top" : ""}`}>{String(entry.rank).padStart(2, "0")}</span>
              <span className="leader-avatar">{entry.name.slice(0, 1).toUpperCase()}</span>
              <span className="leader-copy">
                <span className="leader-name">{entry.name}</span>
                <small>{entry.scoredPredictions} PREDICTIONS · {entry.accuracy}% ACCURACY</small>
                <span className="leader-details">
                  <span><strong>{entry.exactHits}</strong> exact</span>
                  <span><strong>{entry.closeCalls}</strong> close</span>
                  <span><strong>{entry.currentStreak}</strong> streak</span>
                  <span className="leader-form" aria-label={`Recent form: ${entry.form.join(", ")}`}>
                    {entry.form.map((result, index) => (
                      <i key={`${result}-${index}`} className={`form-${result}`} title={result} />
                    ))}
                  </span>
                </span>
              </span>
              <strong className="leader-points">{entry.points}<small>PTS</small></strong>
            </li>
          ))}
        </ol>
      )}
      {entries.length > 5 && !full && <button className="leaderboard-link" onClick={onViewAll}>Full leaderboard <span>→</span></button>}
    </section>
  );
}

function ChatPanel({ auth, token }) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api("/api/matches/demo/chat")
      .then((result) => {
        if (!cancelled) setMessages(result.messages);
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const addMessage = (event) => {
      setMessages((current) => [...current.filter((item) => item.id !== event.detail.id), event.detail].slice(-60));
    };
    const removeMessage = (event) => {
      setMessages((current) => current.filter((item) => item.id !== event.detail));
    };
    window.addEventListener("krikbuzz:chat", addMessage);
    window.addEventListener("krikbuzz:chat-removed", removeMessage);
    return () => {
      window.removeEventListener("krikbuzz:chat", addMessage);
      window.removeEventListener("krikbuzz:chat-removed", removeMessage);
    };
  }, []);

  async function sendMessage(event) {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/matches/demo/chat", {
        method: "POST",
        token,
        body: { text },
      });
      setMessages((current) => [...current.filter((item) => item.id !== result.message.id), result.message].slice(-60));
      setText("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card chat-card">
      <PanelHeading kicker="ALL FANS, ONE ROOM" title="Fan chat" trailing={<span className="chat-live"><i /> LIVE</span>} />
      <p className="panel-description">Celebrate the big hits and debate every decision. Keep it kind.</p>
      <div className="chat-messages" role="log" aria-label="Live fan chat" aria-live="polite">
        {messages.length ? messages.map((message) => (
          <article className="chat-message" key={message.id}>
            <span className="chat-avatar">{message.name.slice(0, 1).toUpperCase()}</span>
            <div><div className="chat-author">{message.name}<time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time></div><p>{message.text}</p></div>
          </article>
        )) : (
          <EmptyState title="The chat is warming up" message="Be the first fan to say something." compact />
        )}
      </div>
      {auth ? (
        <form className="chat-form" onSubmit={sendMessage}>
          <label className="sr-only" htmlFor="chat-message">Write a message to the fans</label>
          <input id="chat-message" value={text} onChange={(event) => setText(event.target.value)} maxLength={500} placeholder="Say something to the stands…" />
          <button className="button-primary" disabled={!text.trim() || busy} aria-label="Send chat message">{busy ? "…" : "Send"}</button>
        </form>
      ) : (
        <div className="login-nudge"><span>↗</span> Sign in to join the conversation.</div>
      )}
      {error && <p className="form-feedback error-text" role="alert">{error}</p>}
      <div className="chat-rules"><span>⌁</span> 5 messages per 10 seconds · abusive messages are blocked</div>
    </section>
  );
}

function AskPanel() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function ask(event) {
    event.preventDefault();
    if (!question.trim()) return;
    setBusy(true);
    setError("");
    setAnswer("");
    try {
      const result = await api("/api/matches/demo/ask", {
        method: "POST",
        body: { question },
      });
      setAnswer(result.answer);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card ask-card">
      <PanelHeading kicker="MATCH DATA, NO GUESSES" title="Ask the match" trailing={<span className="ai-mark">AI</span>} />
      <p className="panel-description">Ask about the live score, overs, wickets, run rate, top scorer, target, result or latest delivery. Answers are grounded in the stored scorecard.</p>
      <div className="suggestion-row">
        {["Who is the top scorer?", "Who is winning?", "What happened on the last ball?"].map((suggestion) => (
          <button type="button" key={suggestion} onClick={() => setQuestion(suggestion)}>{suggestion}</button>
        ))}
      </div>
      <form className="ask-form" onSubmit={ask}>
        <label className="sr-only" htmlFor="match-question">Ask a question about the match</label>
        <textarea id="match-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={500} rows={3} placeholder="e.g. Who is leading the scoring?" />
        <button className="button-primary" disabled={!question.trim() || busy}>{busy ? "Checking match data…" : "Ask match"} <span aria-hidden="true">→</span></button>
      </form>
      {answer && <div className="answer-box" role="status"><span className="answer-label">MATCH ANSWER</span><p>{answer}</p><small>Answered from the stored match data · no unsupported stats</small></div>}
      {error && <p className="form-feedback error-text" role="alert">{error}</p>}
    </section>
  );
}

function AdminPanel({ token, onSimulate }) {
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(() => {
    api("/api/admin/matches/demo/chat", { token })
      .then((result) => {
        setMessages(result.messages);
        setError("");
      })
      .catch((requestError) => setError(requestError.message));
  }, [token]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function hideMessage(messageId) {
    setError("");
    setNotice("");
    try {
      await api(`/api/admin/matches/demo/chat/${messageId}/block`, {
        method: "PATCH",
        token,
        body: { reason: "Hidden by a match admin." },
      });
      setNotice("Message hidden from the live chat.");
      refresh();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  return (
    <div className="panel-card admin-card">
      <PanelHeading kicker="MATCH OPERATIONS" title="Admin desk" trailing={<span className="role-label admin-role">ADMIN</span>} />
      <div className="admin-tools">
        <div><strong>Demo match controls</strong><p>Manually add a delivery to verify the live simulator and score feed.</p></div>
        <button className="button-primary" onClick={() => {
          api("/api/matches/demo/simulate", { method: "POST", token })
            .then(() => { setNotice("Delivery added to the live match."); onSimulate(); })
            .catch((requestError) => setError(requestError.message));
        }}>Simulate a ball <span aria-hidden="true">↗</span></button>
      </div>
      <div className="moderation-heading"><div><span className="eyebrow">COMMUNITY CARE</span><h3>Chat moderation</h3></div><button className="text-button" onClick={refresh}>Refresh</button></div>
      {error && <p className="form-feedback error-text" role="alert">{error}</p>}
      {notice && <p className="form-feedback success-text" role="status">{notice}</p>}
      {messages.length === 0 ? (
        <EmptyState title="No chat messages yet" message="Fan messages will show here for review." compact />
      ) : (
        <ul className="moderation-list">
          {messages.map((message) => (
            <li key={message.id}>
              <div><strong>{message.name}</strong><time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time><p>{message.text}</p>{message.moderationReason && <small>{message.moderationReason}</small>}</div>
              {message.status === "visible" ? <button className="button-danger" onClick={() => hideMessage(message.id)}>Hide</button> : <span className="blocked-tag">HIDDEN</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AuthPanel({ onAuthenticated }) {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api(`/api/auth/${mode === "signup" ? "signup" : "login"}`, {
        method: "POST",
        body: mode === "signup" ? { name, email, password } : { email, password },
      });
      onAuthenticated(result);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card auth-card" id="sign-in">
      <PanelHeading kicker={mode === "signup" ? "JOIN THE STANDS" : "YOUR MATCHDAY PASS"} title={mode === "signup" ? "Create your fan account" : "Welcome back"} />
      <p className="panel-description">Sign in to predict the next over, join the chat and climb the fan leaderboard.</p>
      <form className="auth-form" onSubmit={submit}>
        {mode === "signup" && (
          <label>Your name<input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" minLength={2} maxLength={50} required /></label>
        )}
        <label>Email address<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength={254} required /></label>
        <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={8} maxLength={128} required /></label>
        {error && <p className="form-feedback error-text" role="alert">{error}</p>}
        <button className="button-primary" disabled={busy}>{busy ? "One moment…" : mode === "signup" ? "Create account" : "Sign in"} <span aria-hidden="true">→</span></button>
      </form>
      <div className="auth-switch">
        {mode === "signup" ? "Already a fan?" : "New to Krikbuzz?"}
        <button className="text-button" onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setError(""); }}>
          {mode === "signup" ? "Sign in" : "Create an account"}
        </button>
      </div>
      <div className="auth-security"><span>◈</span> Secure, role-based match access</div>
    </section>
  );
}

function PanelHeading({ kicker, title, trailing }) {
  return (
    <div className="panel-heading">
      <div><span className="eyebrow">{kicker}</span><h2>{title}</h2></div>
      {trailing}
    </div>
  );
}

function EmptyState({ title, message, compact = false }) {
  return (
    <div className={`empty-state ${compact ? "empty-compact" : ""}`}>
      <span className="empty-icon" aria-hidden="true">✳</span>
      <strong>{title}</strong>
      <p>{message}</p>
    </div>
  );
}

export default App;
