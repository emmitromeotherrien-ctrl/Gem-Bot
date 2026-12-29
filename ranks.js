// Rank roles from gem balances, and gem rewards for inviting people.
const { Events } = require('discord.js');
const store = require('./database');

// ===== EDIT THIS =====
// name = role name and server emoji name (spaces, _ and capitals don't matter), min = gems needed
const RANKS = [
  { name: 'Gem Member', emoji: 'Member', min: 0, color: 0xa9b4c2 },
  { name: 'Pro', min: 100e6, color: 0x2f9bff },
  { name: 'Elite', min: 200e6, color: 0xb04cf0 },
  { name: 'Legend', min: 500e6, color: 0xffaa2b },
  { name: 'Master', min: 1e9, color: 0xec2a86 },
  { name: 'Mythic', min: 2.5e9, color: 0x2fc995 },
  { name: 'Divine', min: 5e9, color: 0xecc84e },
  { name: 'Celestial', min: 10e9, color: 0x40a8ff },
  { name: 'Cosmic', min: 25e9, color: 0xa978ff },
  { name: 'Eternal', min: 50e9, color: 0x00b8ab },
  { name: 'Immortal', min: 100e9, color: 0xff6a1f },
  { name: 'Titan', min: 250e9, color: 0xa8bfd8 },
  { name: 'Overlord', min: 500e9, color: 0xe0309c },
  { name: 'Gem God', min: 1e12, color: 0x9a80e0 },
];
const INVITE_REWARD = 75e6;
const MIN_ACCOUNT_AGE_DAYS = 7; // stops brand new alt accounts paying out; 0 turns it off
// =====================

// 'Gem God', 'gem_god' and 'GemGod' all count as the same name
const clean = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const same = (a, b) => clean(a) === clean(b);
const rankFor = (gems) => [...RANKS].sort((a, b) => b.min - a.min).find((r) => gems >= r.min);
const balanceOf = (id) => store.db.prepare('SELECT balance FROM users WHERE id = ?').get(id)?.balance ?? 0;

let guild;
// The rank emoji to show next to someone ('' if they have no rank).
function badge(id) {
  const rank = rankFor(balanceOf(id));
  const emoji = rank && guild?.emojis.cache.find((e) => same(e.name, rank.emoji ?? rank.name));
  return emoji ? `${emoji} ` : '';
}

async function syncRank(member) {
  if (member.user.bot) return;
  const target = rankFor(balanceOf(member.id));
  for (const rank of RANKS) {
    const role = member.guild.roles.cache.find((r) => same(r.name, rank.name));
    if (!role) continue;
    const has = member.roles.cache.has(role.id);
    if (rank === target && !has) await member.roles.add(role);
    if (rank !== target && has) await member.roles.remove(role);
  }
}
const trySync = (member) => syncRank(member).catch((error) => console.error('Rank role error:', error.message));

// ----- Invite tracking -----
let invites = null; // code -> { uses, max, inviter }
const snapshot = async () =>
  new Map((await guild.invites.fetch()).map((i) => [i.code, { uses: i.uses, max: i.maxUses, inviter: i.inviterId }]));

async function findInviter() {
  const now = await snapshot();
  const before = invites;
  if (!before) { invites = now; return null; }
  let used = [...now].filter(([code, i]) => i.uses > (before.get(code)?.uses ?? 0)).map(([code]) => code);
  // A limited invite disappears from Discord on its last use
  if (!used.length) used = [...before].filter(([code, i]) => !now.has(code) && i.max && i.uses === i.max - 1).map(([code]) => code);
  if (used.length !== 1) { invites = now; return null; } // can't tell who invited, so nobody is paid
  const [code] = used;
  const old = before.get(code);
  const inviter = (now.get(code) ?? old).inviter;
  // Count one use per join, so people joining at the same moment are all counted
  if (now.has(code)) before.set(code, { ...now.get(code), uses: (old?.uses ?? 0) + 1 });
  else before.delete(code);
  return inviter;
}

async function joined(member, fmt) {
  const inviterId = await findInviter();
  await trySync(member); // rejoiners get their rank back
  if (!inviterId || member.user.bot || inviterId === member.id) return;
  if (Date.now() - member.user.createdTimestamp < MIN_ACCOUNT_AGE_DAYS * 86_400_000) return;
  try {
    // Keyed by the new member, so leaving and rejoining never pays twice
    store.adjust(`invite:${member.id}`, inviterId, INVITE_REWARD);
  } catch (error) {
    if (error instanceof store.GemError) return;
    throw error;
  }
  const inviter = await guild.members.fetch(inviterId).catch(() => null);
  if (inviter) await trySync(inviter);
  await guild.systemChannel?.send({ content: `<@${inviterId}> got ${fmt(INVITE_REWARD)} for inviting <@${member.id}>!`, allowedMentions: { users: [inviterId] } });
}

async function start(client, fmt) {
  guild = await client.guilds.fetch(process.env.GUILD_ID);
  invites = await snapshot().catch((error) => { console.error('Invite tracking needs the Manage Server permission:', error.message); return null; });

  client.on(Events.InviteCreate, (i) => {
    if (i.guild.id === guild.id) invites?.set(i.code, { uses: i.uses ?? 0, max: i.maxUses, inviter: i.inviterId });
  });
  let queue = Promise.resolve(); // handle joins one at a time
  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id !== guild.id) return;
    queue = queue.then(() => joined(member, fmt)).catch((error) => console.error('Invite reward error:', error.message));
  });

  // Balances change from games, tips and chat, so re-check everyone's rank every 30 seconds
  await guild.members.fetch();
  // Makes any rank role that doesn't exist yet
  await guild.roles.fetch();
  for (const rank of [...RANKS].reverse()) {
    if (guild.roles.cache.find((r) => same(r.name, rank.name))) continue;
    await guild.roles.create({ name: rank.name, colors: { primaryColor: rank.color } })
      .catch((error) => console.error(`Could not create the ${rank.name} role:`, error.message));
  }
  const refresh = async () => {
    for (const member of guild.members.cache.values()) await trySync(member);
    setTimeout(refresh, 30_000);
  };
  refresh();
  console.log('Ranks and invite rewards running.');
}

module.exports = { start, badge };
