Ranks · JS
// Balance ranks: roles, gradient colors and badge emojis.
const store = require('./database');
const badges = require('./badges');
 
// [key, name, gems needed, gradient start, gradient end]. Change the amounts here if you like.
const RANKS = [
  ['member', 'Gem Member', 0, 0x9aa4b2, 0xe2e8f0],
  ['pro', 'Pro', 100e6, 0x2f6bff, 0x35e0ff],
  ['elite', 'Elite', 200e6, 0x8b3dff, 0xff63d8],
  ['legend', 'Legend', 500e6, 0xff7a18, 0xffe14d],
  ['master', 'Master', 1e9, 0xe0123f, 0xff4fd8],
  ['mythic', 'Mythic', 2.5e9, 0x00a870, 0x7dffcf],
  ['divine', 'Divine', 5e9, 0xe0a100, 0xfff3a6],
  ['celestial', 'Celestial', 10e9, 0x4d6bff, 0x35e0ff],
  ['cosmic', 'Cosmic', 25e9, 0x8f5bff, 0xe0aaff],
  ['eternal', 'Eternal', 50e9, 0x006d77, 0x00f5d4],
  ['immortal', 'Immortal', 100e9, 0xff3b3b, 0xff9500],
  ['titan', 'Titan', 250e9, 0x7b93b5, 0xd6ecff],
  ['overlord', 'Overlord', 500e9, 0xff1744, 0xb14cff],
  ['gemgod', 'Gem God', 1e12, 0xff2bd6, 0x2bffef],
].map(([key, name, from, start, end]) => ({ key, name, from, colors: [start, end], fallback: '💠' }));
const emojis = {};
const roles = {};
 
const rankOf = (balance) => RANKS.findLast((r) => balance >= r.from);
const badge = (balance) => emojis[rankOf(balance).key] ?? rankOf(balance).fallback;
const label = (balance) => `${badge(balance)} ${rankOf(balance).name}`;
const image = (rank) => Buffer.from(badges[rank.key], 'base64');
 
async function setup(guild) {
  await guild.roles.fetch();
  await guild.emojis.fetch();
  const gradient = guild.features.includes('ENHANCED_ROLE_COLORS');
  const icons = guild.features.includes('ROLE_ICONS');
  for (const rank of RANKS) {
    try {
      const name = `rank_${rank.key}`;
      const emoji = guild.emojis.cache.find((e) => e.name === name)
        ?? await guild.emojis.create({ attachment: image(rank), name });
      emojis[rank.key] = `<:${name}:${emoji.id}>`;
    } catch (error) {
      console.error(`Rank emoji ${rank.name} failed (needs Create Expressions permission):`, error.message);
    }
    try {
      const style = {
        colors: gradient ? { primaryColor: rank.colors[0], secondaryColor: rank.colors[1] } : { primaryColor: rank.colors[0] },
        ...(icons ? { icon: image(rank) } : {}),
      };
      let role = guild.roles.cache.find((r) => r.name === rank.name);
      if (!role) role = await guild.roles.create({ name: rank.name, ...style, permissions: [] });
      else if (role.editable) await role.edit(style);
      roles[rank.key] = role;
    } catch (error) {
      console.error(`Rank role ${rank.name} failed (needs Manage Roles permission):`, error.message);
    }
  }
}
 
// Gives one member the role that matches their balance and removes the other rank roles.
async function apply(member) {
  if (member.user.bot) return;
  const rank = rankOf(store.user(member.id).balance);
  const wanted = roles[rank.key];
  if (!wanted) return;
  const old = Object.values(roles).filter((r) => r.id !== wanted.id && member.roles.cache.has(r.id));
  if (old.length) await member.roles.remove(old);
  if (!member.roles.cache.has(wanted.id)) await member.roles.add(wanted);
  store.setMeta(`rank:${member.id}`, rank.key);
}
 
// Every 30 seconds, updates anyone whose balance moved them to a new rank.
async function start(client) {
  const guild = await client.guilds.fetch(process.env.GUILD_ID);
  await setup(guild);
  const sync = async () => {
    const changed = store.db.prepare('SELECT id, balance FROM users').all()
      .filter((u) => store.getMeta(`rank:${u.id}`) !== rankOf(u.balance).key)
      .slice(0, 20);
    for (const { id, balance } of changed) {
      try {
        await apply(await guild.members.fetch({ user: id, force: true }));
      } catch (error) {
        if (error.code === 10007) store.setMeta(`rank:${id}`, rankOf(balance).key); // left the server
        else console.error('Rank update failed. Is the Gem Bot role above the rank roles?', error.message);
      }
    }
    setTimeout(sync, 30_000);
  };
  await sync();
  console.log('Ranks running.');
}
 
module.exports = { RANKS, rankOf, badge, label, start, apply };
 
