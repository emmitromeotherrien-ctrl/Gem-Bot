
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });

const db = new DatabaseSync(path.join(dir, 'gembot.db'));
db.exec('PRAGMA journal_mode = WAL');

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

CREATE TABLE IF NOT EXISTS processed (
  id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS giveaways (
  id TEXT PRIMARY KEY,
  amount INTEGER NOT NULL,
  slots INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS claims (
  giveaway TEXT NOT NULL,
  user TEXT NOT NULL,
  PRIMARY KEY (giveaway, user)
);

CREATE TABLE IF NOT EXISTS wagers (
  game TEXT NOT NULL,
  user TEXT NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (game, user)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invite_rewards (
  invitee TEXT PRIMARY KEY,
  inviter TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS invite_rewards_inviter
ON invite_rewards(inviter);
`);

const MAX = Number.MAX_SAFE_INTEGER;

class GemError extends Error {}

function user(id) {
  db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function change(id, delta) {
  const next = user(id).balance + delta;

  if (next < 0) {
    throw new GemError('Not enough gems for that.');
  }

  if (!Number.isSafeInteger(next) || next > MAX) {
    throw new GemError('That would exceed the maximum balance.');
  }

  db.prepare('UPDATE users SET balance = ? WHERE id = ?')
    .run(next, id);

  return next;
}

function once(key) {
  const result = db.prepare(
    'INSERT OR IGNORE INTO processed (id) VALUES (?)'
  ).run(key);

  if (result.changes === 0) {
    throw new GemError('That action was already processed.');
  }
}

const adjust = db.transaction((key, id, delta) => {
  once(key);
  return change(id, delta);
});

const tip = db.transaction((key, from, to, amount) => {
  once(key);

  if (from === to) {
    throw new GemError('You cannot tip yourself.');
  }

  const left = change(from, -amount);
  change(to, amount);

  return left;
});

const timedReward = db.transaction((column, id, amount, wait) => {
  const allowed = ['last_daily', 'last_chat'];

  if (!allowed.includes(column)) {
    throw new Error('Invalid reward timer.');
  }

  const now = Date.now();
  const left = user(id)[column] + wait - now;

  if (left > 0) {
    return { left };
  }

  db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`)
    .run(now, id);

  return {
    left: 0,
    balance: change(id, amount)
  };
});

const createGiveaway = (id, amount, slots) =>
  db.prepare(
    'INSERT INTO giveaways (id, amount, slots) VALUES (?, ?, ?)'
  ).run(id, amount, slots);

const claim = db.transaction((giveaway, userId) => {
  const g = db.prepare(
    'SELECT * FROM giveaways WHERE id = ?'
  ).get(giveaway);

  if (!g || g.claimed >= g.slots) {
    throw new GemError('This giveaway has ended.');
  }

  const inserted = db.prepare(
    'INSERT OR IGNORE INTO claims VALUES (?, ?)'
  ).run(giveaway, userId);

  if (inserted.changes === 0) {
    throw new GemError('You already claimed this giveaway.');
  }

  db.prepare(
    'UPDATE giveaways SET claimed = claimed + 1 WHERE id = ?'
  ).run(giveaway);

  return {
    amount: g.amount,
    balance: change(userId, g.amount),
    remaining: g.slots - g.claimed - 1
  };
});

const top = () => db.prepare(
  'SELECT id, balance FROM users WHERE balance > 0 ORDER BY balance DESC, id LIMIT 10'
).all();

const getMeta = (key) =>
  db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value;

const setMeta = (key, value) =>
  db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run(
    key,
    String(value)
  );

// One reward per invited Discord account.
const rewardInvite = db.transaction((inviter, invitee, amount) => {
  if (!inviter || !invitee || inviter === invitee) {
    return { awarded: false, reason: 'invalid' };
  }

  const result = db.prepare(`
    INSERT OR IGNORE INTO invite_rewards
    (invitee, inviter, amount, created_at)
    VALUES (?, ?, ?, ?)
  `).run(invitee, inviter, amount, Date.now());

  if (result.changes === 0) {
    return { awarded: false, reason: 'already_rewarded' };
  }

  const balance = change(inviter, amount);

  return {
    awarded: true,
    balance,
    amount
  };
});

function inviteStats(id) {
  const stats = db.prepare(`
    SELECT
      COUNT(*) AS count,
      COALESCE(SUM(amount), 0) AS earned
    FROM invite_rewards
    WHERE inviter = ?
  `).get(id);

  return {
    count: Number(stats.count),
    earned: Number(stats.earned)
  };
}

module.exports = {
  db,
  GemError,
  MAX,
  user,
  adjust,
  tip,
  timedReward,
  createGiveaway,
  claim,
  top,
  getMeta,
  setMeta,
  rewardInvite,
  inviteStats
};
