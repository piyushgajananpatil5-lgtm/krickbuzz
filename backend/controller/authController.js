const bcrypt = require("bcryptjs");
const { randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { db, stamp } = require("../models/matchStore");

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function issueToken(user) {
  return jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: "7d" });
}

async function signup(req, res) {
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (name.length < 2 || name.length > 50) {
    return res.status(400).json({ error: "Name must be between 2 and 50 characters." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: "Password must be between 8 and 128 characters." });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = { id: randomUUID(), name, email, role: "fan" };
  try {
    db.prepare(
      "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'fan', ?)",
    ).run(user.id, name, email, passwordHash, stamp());
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    throw error;
  }

  return res.status(201).json({ token: issueToken(user), user });
}

async function login(req, res) {
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const record = db.prepare("SELECT * FROM users WHERE email = ?").get(email);

  if (!record || !(await bcrypt.compare(password, record.password_hash))) {
    return res.status(401).json({ error: "Email or password is incorrect." });
  }

  const user = publicUser(record);
  return res.json({ token: issueToken(user), user });
}

async function bootstrapAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!email || !password || password.length < 12) {
    throw new Error("Set both ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters.");
  }

  const hash = await bcrypt.hash(password, 12);
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    db.prepare("UPDATE users SET role = 'admin', password_hash = ? WHERE id = ?").run(
      hash,
      existing.id,
    );
    return;
  }

  db.prepare(
    "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)",
  ).run(randomUUID(), "Match admin", email, hash, stamp());
}

module.exports = { bootstrapAdmin, login, signup };
