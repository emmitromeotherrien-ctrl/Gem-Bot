// Clans and clan wars. The buttons and menus are in clan-panel.js.
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const store = require('./database');
const { db, GemError } = store;

const BASE_SLOTS = 10;
const MAX_SLOTS = 25;
const SLOT_PRICE = 500e6; // 1st extra slot; each one after costs this much more
const PLACES = ['🥇', '🥈', '🥉'];

db.exec(`
CREATE TABLE IF NOT EXISTS clans (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, owner TEXT NOT NULL, extra INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS clan_members (user TEXT PRIMARY KEY, clan INTEGER NOT NULL, joined INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS clan_invites (clan INTEGER NOT NULL, user TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (clan, user));
CREATE TABLE IF NOT EXISTS clan_applications (clan INTEGER NOT NULL, user TEXT NOT NULL, PRIMARY KEY (clan, user));
CREATE TABLE IF NOT EXISTS clan_wars (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, message TEXT, ends INTEGER NOT NULL, prizes TEXT NOT NULL, results TEXT, announced INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS war_scores (war INTEGER NOT NULL, clan INTEGER NOT NULL, user TEXT NOT NULL, start INTEGER NOT NULL, adjust INTEGER NOT NULL DEFAULT 0, frozen INTEGER, PRIMARY KEY (war, clan, user));
`);
// columns added for icons and join settings (skipped if they are already there)
for (const column of ["icon TEXT NOT NULL DEFAULT '🛡️'", "mode TEXT NOT NULL DEFAULT 'apply'", 'mingems INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE clans ADD COLUMN ${column}`); }
  catch (error) { if (!/duplicate column/i.test(error.message)) throw error; }
}

const together = db.transaction((work) => work());
const clanById = (id) => db.prepare('SELECT * FROM clans WHERE id = ?').get(Number(id));
const clanOf = (user) => db.prepare('SELECT c.* FROM clans c JOIN clan_members m ON m.clan = c.id WHERE m.user = ?').get(user);
const membersOf = (clan) => db.prepare('SELECT user FROM clan_members WHERE clan = ? ORDER BY joined, user').all(clan).map((row) => row.user);
const slots = (clan) => BASE_SLOTS + clan.extra;
const slotPrice = (clan) => SLOT_PRICE * (clan.extra + 1);
const runningWar = () => db.prepare('SELECT * FROM clan_wars WHERE results IS NULL').get();

const ranking = () => db.prepare(`
  SELECT c.*, COUNT(m.user) AS members, TOTAL(u.balance) AS gems
  FROM clans c JOIN clan_members m ON m.clan = c.id LEFT JOIN users u ON u.id = m.user
  GROUP BY c.id ORDER BY gems DESC, c.id
`).all();

const warRanking = (war) => db.prepare(`
  SELECT c.id, c.icon || ' ' || c.name AS name, TOTAL(COALESCE(s.frozen, u.balance - s.start + s.adjust)) AS score
  FROM war_scores s JOIN clans c ON c.id = s.clan JOIN users u ON u.id = s.user
  WHERE s.war = ? GROUP BY c.id ORDER BY score DESC, c.id
`).all(war);

function enterWar(user, clan) {
  const war = runningWar();
  if (!war) return;
  const balance = store.user(user).balance;
  db.prepare(`INSERT INTO war_scores (war, clan, user, start) VALUES (?, ?, ?, ?)
    ON CONFLICT (war, clan, user) DO UPDATE SET start = ? + adjust - COALESCE(frozen, 0), frozen = NULL`)
    .run(war.id, clan, user, balance, balance);
}

// Leaving a clan locks in what the member gained or lost for it, so nobody can be kicked to erase losses.
function leaveWar(user, clan) {
  const war = runningWar();
  if (!war) return;
  db.prepare('UPDATE war_scores SET frozen = ? - start + adjust WHERE war = ? AND clan = ? AND user = ? AND frozen IS NULL')
    .run(store.user(user).balance, war.id, clan, user);
}

function join(user, clan) {
  db.prepare('INSERT INTO clan_members VALUES (?, ?, ?)').run(user, clan, Date.now());
  for (const table of ['clan_invites', 'clan_applications']) db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(user);
  enterWar(user, clan);
}

const remove = (user, clan) => together(() => {
  leaveWar(user, clan);
  db.prepare('DELETE FROM clan_members WHERE user = ? AND clan = ?').run(user, clan);
});

const disband = (clan) => together(() => {
  const war = runningWar();
  if (war) db.prepare('DELETE FROM war_scores WHERE war = ? AND clan = ?').run(war.id, clan);
  for (const table of ['clan_members', 'clan_invites', 'clan_applications']) db.prepare(`DELETE FROM ${table} WHERE clan = ?`).run(clan);
  db.prepare('DELETE FROM clans WHERE id = ?').run(clan);
});

function buySlot(key, user, clan, price) {
  together(() => {
    store.adjust(key, user, -price);
    db.prepare('UPDATE clans SET extra = extra + 1 WHERE id = ?').run(clan);
    // buying a slot does not lower your clan's war score
    const war = runningWar();
    if (war) db.prepare('UPDATE war_scores SET adjust = adjust + ? WHERE war = ? AND clan = ? AND user = ?').run(price, war.id, clan, user);
  });
}

function parseDuration(input) {
  const match = /^(\d+)\s*([mhd])$/i.exec(input.trim());
  const ms = match ? Number(match[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2].toLowerCase()] : 0;
  if (ms < 60_000 || ms > 30 * 86_400_000) throw new GemError('Use a duration like 30m, 12h or 3d (30 days at most).');
  return ms;
}

function timeLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

const warCommand = new SlashCommandBuilder().setName('clanwar').setDescription('Admin: run clan wars')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((s) => {
    s.setName('start').setDescription('Start a clan war in the clan wars channel');
    for (const [name, description] of [['duration', 'Examples: 30m, 12h, 3d'], ['first', '1st place prize, e.g. 3b'], ['second', 'Optional: 2nd place prize'], ['third', 'Optional: 3rd place prize']]) {
      s.addStringOption((o) => o.setName(name).setDescription(description).setRequired(name === 'duration' || name === 'first').setMaxLength(24));
    }
    return s;
  })
  .addSubcommand((s) => s.setName('cancel').setDescription('Cancel the war without prizes'));

module.exports = ({ embed, fmt, parseAmount }) => {
  const quiet = { parse: [] };
  const card = (title, text, components = []) => ({ embeds: [embed(title, text)], components, allowedMentions: quiet });

  async function textChannel(client, id) {
    const channel = await client.channels.fetch(id);
    if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error('Channel is not in your server.');
    return channel;
  }

  // Finds a channel by setting, or by its name with emojis and dashes ignored.
  async function findChannel(client, setting, ...tests) {
    const given = process.env[setting]?.trim();
    if (given) return given;
    const guild = await client.guilds.fetch(process.env.GUILD_ID);
    const texts = [...(await guild.channels.fetch()).values()].filter((c) => c?.type === 0)
      .map((c) => [c.name.toLowerCase().replace(/[^a-z]/g, ''), c.id]);
    for (const test of tests) {
      const found = texts.find(([name]) => test(name));
      if (found) return found[1];
    }
    throw new Error(`Channel not found. Set ${setting} to its ID.`);
  }
  const clanChannel = (client) => findChannel(client, 'CLAN_CHANNEL_ID', (n) => n === 'clans', (n) => n === 'clan', (n) => n.includes('clan') && !n.includes('war'));
  const warChannel = (client) => findChannel(client, 'CLAN_WARS_CHANNEL_ID', (n) => n.includes('clanwar'));

  function warBoard(war) {
    const prizes = JSON.parse(war.prizes);
    const over = war.results !== null;
    const list = over ? JSON.parse(war.results) : warRanking(war.id).slice(0, 10);
    const lines = list.map((c, n) => `${PLACES[n] ?? `**${n + 1}.**`} **${c.name}**: ${c.score < 0 ? '-' : '+'}${fmt(Math.abs(c.score))}`).join('\n');
    const time = over ? 'The war is over!' : `**Time left:** ${timeLeft(war.ends - Date.now())} (ends <t:${Math.ceil(war.ends / 1000)}:f>)`;
    return card('⚔️ Clan War', `The clans that gain the most gems win. Tips do not count.\n${time}\n\n` +
      `**Prizes** (split between the clan's members)\n${prizes.map((p, n) => `${PLACES[n]} ${fmt(p)}`).join('\n')}\n\n**Standings**\n${lines || 'No clan has placed yet.'}`);
  }

  async function handleCommand(i) {
    const action = i.options.getSubcommand();
    if (!i.memberPermissions?.has(PermissionFlagsBits.Administrator)) throw new GemError('Only administrators can use this command.');
    const war = runningWar();

    if (action === 'cancel') {
      if (!war) throw new GemError('No clan war is running.');
      together(() => {
        db.prepare('DELETE FROM war_scores WHERE war = ?').run(war.id);
        db.prepare('DELETE FROM clan_wars WHERE id = ?').run(war.id);
      });
      const channel = await textChannel(i.client, war.channel);
      await channel.send(card('⚔️ Clan War Cancelled', 'No prizes were paid.'));
      if (war.message) await channel.messages.delete(war.message).catch(() => null);
      return i.reply({ content: 'Clan war cancelled.', flags: MessageFlags.Ephemeral });
    }

    if (war) throw new GemError('A clan war is already running.');
    const ends = Date.now() + parseDuration(i.options.getString('duration'));
    const [first, second, third] = ['first', 'second', 'third'].map((name) => i.options.getString(name));
    if (third && !second) throw new GemError('Add a 2nd place prize before a 3rd.');
    const prizes = [first, second, third].filter(Boolean).map(parseAmount); // one prize for each paid place
    const channel = await textChannel(i.client, await warChannel(i.client));
    const id = together(() => {
      if (runningWar()) throw new GemError('A clan war is already running.');
      const added = db.prepare('INSERT INTO clan_wars (channel, ends, prizes) VALUES (?, ?, ?)').run(channel.id, ends, JSON.stringify(prizes));
      for (const m of db.prepare('SELECT user, clan FROM clan_members').all()) enterWar(m.user, m.clan);
      return Number(added.lastInsertRowid);
    });
    const message = await channel.send(warBoard(db.prepare('SELECT * FROM clan_wars WHERE id = ?').get(id)));
    db.prepare('UPDATE clan_wars SET message = ? WHERE id = ?').run(message.id, id);
    return i.reply({ content: `Clan war started in <#${channel.id}>.`, flags: MessageFlags.Ephemeral });
  }

  // Tips are cancelled out of war scores, so outsiders cannot feed a clan.
  function recordTip(from, to, amount) {
    const war = runningWar();
    if (!war) return;
    const shift = db.prepare('UPDATE war_scores SET adjust = adjust + ? WHERE war = ? AND user = ? AND frozen IS NULL');
    shift.run(amount, war.id, from);
    shift.run(-amount, war.id, to);
  }

  // Pays the top 3 clans that gained gems, splitting each prize between the current members.
  const endWar = (war) => together(() => {
    const prizes = JSON.parse(war.prizes);
    const top = warRanking(war.id).filter((c) => c.score > 0).slice(0, prizes.length).map((c, n) => {
      const members = membersOf(c.id);
      const share = Math.floor(prizes[n] / members.length);
      for (const user of members) {
        try { store.adjust(`war:${war.id}:${user}`, user, share); }
        catch (error) { if (!(error instanceof GemError)) throw error; }
      }
      return { name: c.name, score: c.score, members, share };
    });
    db.prepare('UPDATE clan_wars SET results = ? WHERE id = ?').run(JSON.stringify(top), war.id);
  });

  async function keep(channel, id, payload) {
    const old = id ? await channel.messages.fetch(id).catch(() => null) : null;
    if (old) { await old.edit(payload); return old.id; }
    return (await channel.send(payload)).id;
  }

  async function warTick(client) {
    const running = runningWar();
    if (running && Date.now() >= running.ends) endWar(running);
    for (const war of db.prepare('SELECT * FROM clan_wars WHERE announced = 0').all()) {
      const channel = await textChannel(client, war.channel);
      const message = await keep(channel, war.message, warBoard(war));
      db.prepare('UPDATE clan_wars SET message = ? WHERE id = ?').run(message, war.id);
      if (war.results === null) continue;
      const results = JSON.parse(war.results);
      const winners = results.flatMap((c) => c.members);
      const lines = results.map((c, n) => `${PLACES[n]} **${c.name}**: each member got ${fmt(c.share)}`);
      await channel.send({
        content: winners.map((user) => `<@${user}>`).join(' ').slice(0, 2000) || undefined,
        embeds: [embed('🎊 Clan War Winners', lines.join('\n') || 'No clan gained gems, so no prizes were paid.')],
        allowedMentions: { users: winners.slice(0, 100) },
      });
      db.prepare('UPDATE clan_wars SET announced = 1 WHERE id = ?').run(war.id);
    }
  }

  const panel = require('./clan-panel')({
    card, fmt, parseAmount, textChannel, clanChannel, MAX_SLOTS, PLACES,
    db, store, GemError, together, clanById, clanOf, membersOf, slots, slotPrice, ranking, join, remove, disband, buySlot,
  });

  async function start(client) {
    const loop = async (name, work) => {
      try { await work(); } catch (error) { console.error(`${name} error:`, error.message); }
      setTimeout(() => loop(name, work), 10_000);
    };
    loop('Clan war', () => warTick(client));
    await panel.start(client);
    console.log('Clans ready.');
  }

  return { commands: [warCommand], handleCommand, handle: panel.handle, recordTip, start: (client) => start(client).catch((error) => console.error('Clan panel error:', error.message)) };
};
