// Database setup. Tables are created automatically on first start.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite'); // built into Node.js, nothing to install

const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, 'gembot.db'));
db.exec('PRAGMA journal_mode = WAL');

// Runs all the database changes together, or none of them if something fails.
let depth = 0;
db.transaction = (fn) => (...args) => {
  const name = `tx${++depth}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn(...args);
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
    throw error;
  } finally {
    depth--;
  }
};
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  last_daily INTEGER NOT NULL DEFAULT 0,
  last_chat INTEGER NOT NULL DEFAULT 0,
  last_game INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS processed (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS giveaways (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, slots INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS claims (giveaway TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY (giveaway, user));
CREATE TABLE IF NOT EXISTS wagers (game TEXT NOT NULL, user TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (game, user));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const MAX = Number.MAX_SAFE_INTEGER;

class GemError extends Error {}

function user(id) {
  db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function change(id, delta) {
  const next = user(id).balance + delta;
  if (next < 0) throw new GemError('Not enough gems for that.');
  if (next > MAX) throw new GemError('That would exceed the maximum balance.');
  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(next, id);
  return next;
}

// Stops the same Discord interaction from being applied twice.
function once(key) {
  if (db.prepare('INSERT OR IGNORE INTO processed (id) VALUES (?)').run(key).changes === 0) {
    throw new GemError('That action was already processed.');
  }
}

const adjust = db.transaction((key, id, delta) => { once(key); return change(id, delta); });

const tip = db.transaction((key, from, to, amount) => {
  once(key);
  if (from === to) throw new GemError('You cannot tip yourself.');
  const left = change(from, -amount);
  change(to, amount);
  return left;
});

// Returns { left } in milliseconds if still cooling down, otherwise { balance }.
const timedReward = db.transaction((column, id, amount, wait) => {
  const now = Date.now();
  const left = user(id)[column] + wait - now;
  if (left > 0) return { left };
  db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(now, id);
  return { left: 0, balance: change(id, amount) };
});

// Wagers are held in the database until a game ends, so a restart can refund them.
const stake = db.transaction((game, id, amount) => {
  change(id, -amount);
  db.prepare('INSERT INTO wagers VALUES (?, ?, ?)').run(game, id, amount);
});

const settle = db.transaction((game, winner, payout) => {
  if (db.prepare('DELETE FROM wagers WHERE game = ?').run(game).changes === 0) throw new GemError('This game already ended.');
  return change(winner, Math.min(payout, MAX - user(winner).balance));
});

const refund = db.transaction((game) => {
  for (const w of db.prepare('SELECT * FROM wagers WHERE game = ?').all(game)) change(w.user, Math.min(w.amount, MAX - user(w.user).balance));
  db.prepare('DELETE FROM wagers WHERE game = ?').run(game);
});

const refundAll = () => {
  for (const { game } of db.prepare('SELECT DISTINCT game FROM wagers').all()) refund(game);
};

const createGiveaway = (id, amount, slots) =>
  db.prepare('INSERT INTO giveaways (id, amount, slots) VALUES (?, ?, ?)').run(id, amount, slots);

const claim = db.transaction((giveaway, userId) => {
  const g = db.prepare('SELECT * FROM giveaways WHERE id = ?').get(giveaway);
  if (!g || g.claimed >= g.slots) throw new GemError('This giveaway has ended.');
  if (db.prepare('INSERT OR IGNORE INTO claims VALUES (?, ?)').run(giveaway, userId).changes === 0) {
    throw new GemError('You already claimed this giveaway.');
  }
  db.prepare('UPDATE giveaways SET claimed = claimed + 1 WHERE id = ?').run(giveaway);
  return { amount: g.amount, balance: change(userId, g.amount), remaining: g.slots - g.claimed - 1 };
});

const top = () => db.prepare('SELECT id, balance FROM users WHERE balance > 0 ORDER BY balance DESC, id LIMIT 10').all();
const getMeta = (key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value;
const setMeta = (key, value) => db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run(key, value);

module.exports = { stake, settle, refund, refundAll, db, GemError, MAX, user, adjust, tip, timedReward, createGiveaway, claim, top, getMeta, setMeta };
