const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const configuredPath =
  process.env.DATABASE_FILE || path.join(__dirname, "..", "data", "krikbuzz.sqlite");

if (configuredPath !== ":memory:") {
  fs.mkdirSync(path.dirname(path.resolve(configuredPath)), { recursive: true });
}

const db = new Database(configuredPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'live',
    innings INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS balls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL REFERENCES matches(id),
    seq INTEGER NOT NULL,
    innings INTEGER NOT NULL,
    over_number INTEGER NOT NULL,
    ball_number INTEGER NOT NULL,
    batter TEXT NOT NULL,
    bowler TEXT NOT NULL,
    runs INTEGER NOT NULL,
    extras INTEGER NOT NULL DEFAULT 0,
    extra_type TEXT,
    wicket INTEGER NOT NULL DEFAULT 0,
    commentary TEXT NOT NULL,
    total_runs INTEGER NOT NULL,
    wickets INTEGER NOT NULL,
    legal_balls INTEGER NOT NULL,
    run_rate REAL NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (match_id, seq)
  );

  CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL REFERENCES matches(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    innings INTEGER NOT NULL,
    over_number INTEGER NOT NULL,
    bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
    points INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE (match_id, user_id, innings, over_number)
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL REFERENCES matches(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'blocked')),
    moderation_reason TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_rate_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at_ms INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS balls_match_seq ON balls(match_id, seq);
  CREATE INDEX IF NOT EXISTS balls_innings_over ON balls(match_id, innings, over_number);
  CREATE INDEX IF NOT EXISTS chat_match_created ON chat_messages(match_id, created_at);
  CREATE INDEX IF NOT EXISTS predictions_leaderboard ON predictions(match_id, points);
  CREATE INDEX IF NOT EXISTS chat_rate_user_time ON chat_rate_events(user_id, created_at_ms);
`);

db.prepare(`
  INSERT OR IGNORE INTO matches (id, home_team, away_team, status, innings, updated_at)
  VALUES ('demo', 'INDIA', 'AUSTRALIA', 'live', 1, ?)
`).run(new Date().toISOString());

module.exports = db;
