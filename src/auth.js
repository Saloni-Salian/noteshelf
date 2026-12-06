const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { LibraryError } = require('./library');

const COOKIE = 'session';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email };
}

function register(db, { name, email, password }, now = Date.now()) {
  name = String(name || '').trim();
  email = String(email || '').trim().toLowerCase();
  password = String(password || '');
  if (!name) throw new LibraryError(400, 'Name is required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new LibraryError(400, 'Enter a valid email');
  if (password.length < 8) throw new LibraryError(400, 'Password must be at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    throw new LibraryError(409, 'An account with that email already exists');
  }
  const hash = bcrypt.hashSync(password, 10);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(name, email, hash, now);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
}

function login(db, { email, password }) {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
    throw new LibraryError(401, 'Incorrect email or password');
  }
  return user;
}

function startSession(db, res, userId, now = Date.now()) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    now + config.SESSION_MS
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: config.SESSION_MS,
  });
}

function endSession(db, req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(COOKIE);
}

// Attaches req.user when a valid session cookie is present.
function loadUser(db) {
  return (req, _res, next) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      const row = db
        .prepare(
          `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token = ? AND s.expires_at > ?`
        )
        .get(token, Date.now());
      if (row) req.user = row;
    }
    next();
  };
}

function requireUser(req, _res, next) {
  if (!req.user) return next(new LibraryError(401, 'Please sign in'));
  next();
}

module.exports = { register, login, startSession, endSession, loadUser, requireUser, publicUser };
