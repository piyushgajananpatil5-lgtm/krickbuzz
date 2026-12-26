# Krikbuzz Live architecture

## Runtime

```mermaid
flowchart LR
  Browser[React mobile-first client] -->|HTTP /api| API[Express API]
  Browser -->|WebSocket /ws?matchId=demo&since=seq| Hub[WebSocket hub]
  Simulator[2-second ball simulator] --> Store[(SQLite on persistent disk)]
  API --> Store
  Hub --> Store
  Store -->|ordered ball replay| Hub
  Hub -->|ball, chat, commentary events| Browser
  API -. optional async calls .-> Groq[Groq API]
```

In production the Express service also serves the built Vite app, so the browser and API share an origin. The Vite development server proxies `/api` and `/ws` to port 4000.

## Data model

- `users`: UUID, unique email, bcrypt hash, server-managed `fan`/`admin` role.
- `matches`: stable `demo` id, teams, active cycle/innings and the latest completed result.
- `balls`: unique per-match ascending `seq`, cycle/innings/over/legal ball, batter/bowler, batter runs, extras, wicket, commentary and post-delivery score snapshot.
- `batting_state`: each active innings' striker, non-striker and next batter, so the simulator preserves strike rotation and dismissals.
- `predictions`: one row per `(match_id, user_id, cycle, innings, over_number)`, bucket and nullable awarded points.
- `chat_messages`: persisted message, author, visible/blocked state and moderation reason.
- `chat_rate_events`: atomic per-user message timestamps used to enforce the rolling chat cap across concurrent requests.

Foreign keys and indexes are enabled. Ball insertion, score snapshots, prediction settlement and innings/cycle transitions run in one SQLite transaction. Score and run rate are derived from persisted deliveries; wides and no-balls do not advance legal-ball counts, while byes and leg-byes do.

## Reconnect and fan-out

1. A client opens `/ws?matchId=demo&since=<last-seq>`.
2. The server synchronously reads and sends every stored ball with `seq > since`, in ascending order.
3. It registers the socket as a live subscriber before yielding to the event loop. A simulator tick therefore cannot slip between replay and subscription.
4. Each new ball is committed before it is broadcast. The client ignores already-seen sequence numbers and reconnects from its last persisted cursor.

The hub broadcasts each event to every connected socket for that match. A heartbeat cleans up dead sockets and a slow-client buffer limit prevents unbounded queue growth.

## Product rules

- **Auth:** fan self-registration always creates a `fan`. An admin is provisioned from server environment values. Every protected request looks up the current role from the database; a JWT role claim is not trusted.
- **Scorecard:** each innings ends at 20 overs, 10 wickets or a successful chase. A completed first innings sets the chase target; the match result is stored before the demo starts another cycle, while ball sequence numbers continue increasing.
- **Predictions:** only the next not-yet-started over is accepted. A cycle-aware unique constraint prevents duplicate picks. On the sixth legal ball or an earlier innings end, the server totals runs including extras and awards 10 for an exact bucket, 3 for an adjacent bucket and 0 otherwise. The leaderboard exposes accuracy, exact/close calls, streaks and recent form.
- **Chat:** messages are validated, checked by the local abuse filter and (optionally) Groq moderation, then admitted through an atomic 5-per-10-second counter before persistence and broadcast. Admin hide actions update storage and notify connected clients.
- **Ask the match:** supported intents query stored scorecard data, including the active target and chase requirement. The endpoint is available without an account and refuses unsupported questions rather than asking a model to guess.
- **Commentary:** a grounded local line is available immediately. Optional Groq commentary receives only delivery facts and updates the stored line asynchronously.

## Trade-offs and scaling

- **SQLite over a managed database:** straightforward local setup and durable single-node persistence, but the service must remain single-instance and attach durable storage.
- **No Redis:** a single process shares its in-memory WebSocket subscriber sets. Multiple instances would require Redis pub/sub plus a shared relational database and coordinated simulator leadership.
- **Seeded demo teams and a synthetic simulator:** keep the project self-contained and always live; scores are illustrative, not sourced from a real fixture.
- **Rule-based Q&A:** narrower than open-ended chat, but numeric answers remain auditable and data-grounded.
- **Optional Groq:** avoids making the live scoreboard depend on an external model. Commentary falls back to a delivery-only template; configured moderation fails closed with `503` if the provider cannot screen a message.
