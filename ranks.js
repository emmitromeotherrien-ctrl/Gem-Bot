
const store = require('./database');

const emojis = {};
const roles = {};

const RANKS = [
  ['member', 'Gem Member', 0, 0x9aa4b2, 'rank_member'],
  ['pro', 'Pro', 100e6, 0x2f6bff, 'rank_pro'],
  ['elite', 'Elite', 200e6, 0x8b3dff, 'rank_elite'],
  ['legend', 'Legend', 500e6, 0xff7a18, 'rank_legend'],
  ['master', 'Master', 1e9, 0xe0123f, 'rank_master'],
  ['mythic', 'Mythic', 2.5e9, 0x00a870, 'rank_mythic'],
  ['divine', 'Divine', 5e9, 0xe0a100, 'rank_divine'],
  ['celestial', 'Celestial', 10e9, 0x4d6bff, 'rank_celestial'],
  ['cosmic', 'Cosmic', 25e9, 0x8f5bff, 'rank_cosmic'],
  ['eternal', 'Eternal', 50e9, 0x006d77, 'rank_eternal'],
  ['immortal', 'Immortal', 100e9, 0xff3b3b, 'rank_immortal'],
  ['titan', 'Titan', 250e9, 0x7b93b5, 'rank_titan'],
  ['overlord', 'Overlord', 500e9, 0xff1744, 'rank_overlord'],
  ['gemgod', 'Gem God', 1e12, 0xff2bd6, 'rank_god']
].map(([key, name, from, color, emojiName]) => ({
  key,
  name,
  from,
  color,
  emojiName,
  fallback: '💠'
}));

function rankOf(balance) {
  return RANKS.findLast(rank => balance >= rank.from) || RANKS[0];
}

function badge(balance) {
  const rank = rankOf(balance);
  return emojis[rank.key] || rank.fallback;
}

function label(balance) {
  const rank = rankOf(balance);
  return `${badge(balance)} ${rank.name}`;
}

async function setup(guild) {
  await guild.roles.fetch();
  await guild.emojis.fetch();

  for (const rank of RANKS) {
    const emoji = guild.emojis.cache.find(
      item => item.name === rank.emojiName
    );

    if (emoji) {
      emojis[rank.key] = emoji.animated
        ? `<a:${emoji.name}:${emoji.id}>`
        : `<:${emoji.name}:${emoji.id}>`;
    } else {
      emojis[rank.key] = rank.fallback;
      console.warn(`Rank emoji missing: ${rank.emojiName}`);
    }
  }

  for (const rank of RANKS) {
    try {
      let role = guild.roles.cache.find(
        item => item.name === rank.name
      );

      if (!role) {
        role = await guild.roles.create({
          name: rank.name,
          color: rank.color,
          permissions: [],
          reason: 'Gem Bot rank setup'
        });
      } else if (role.editable && role.color !== rank.color) {
        await role.edit({
          color: rank.color,
          reason: 'Update Gem Bot rank color'
        });
      }

      roles[rank.key] = role;
    } catch (error) {
      console.error(`Could not set up ${rank.name}:`, error.message);
    }
  }
}

async function apply(member) {
  if (!member || member.user.bot) return;

  const balance = store.user(member.id).balance;
  const rank = rankOf(balance);
  const wanted = roles[rank.key];

  // Prefix the nickname with the current rank.
  try {
    const prefixes = RANKS
      .map(item => item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');

    const prefixRegex = new RegExp(
      `^(?:${prefixes}) \\| `,
      'i'
    );

    const currentName = member.nickname || member.user.username;
    const originalName = currentName.replace(prefixRegex, '');
    const nickname = `${rank.name} | ${originalName}`.slice(0, 32);

    if (member.manageable && member.nickname !== nickname) {
      await member.setNickname(nickname, 'Gem Bot rank update');
    }
  } catch (error) {
    console.error(
      `Nickname update failed for ${member.user.username}:`,
      error.message
    );
  }

  if (!wanted) {
    console.warn(`Rank role unavailable: ${rank.name}`);
    return;
  }

  try {
    const oldRoles = RANKS
      .map(item => roles[item.key])
      .filter(role =>
        role &&
        role.id !== wanted.id &&
        member.roles.cache.has(role.id)
      );

    if (oldRoles.length) {
      await member.roles.remove(oldRoles, 'Gem Bot rank update');
    }

    if (!member.roles.cache.has(wanted.id)) {
      await member.roles.add(wanted, 'Gem Bot rank update');
    }

    store.setMeta(`rank:${member.id}`, rank.key);
  } catch (error) {
    console.error(
      `Role update failed for ${member.user.username}:`,
      error.message
    );
  }
}

async function start(client) {
  const guild = await client.guilds.fetch(process.env.GUILD_ID);
  await setup(guild);

  let running = false;

  async function sync() {
    if (running) return;
    running = true;

    try {
      const members = store.db.prepare(
        'SELECT id, balance FROM users'
      ).all();

      for (const entry of members) {
        const wantedRank = rankOf(entry.balance).key;

        if (store.getMeta(`rank:${entry.id}`) === wantedRank) {
          continue;
        }

        try {
          const member = await guild.members.fetch(entry.id);
          await apply(member);
        } catch (error) {
          if (error.code === 10007 || error.code === 10013) {
            store.setMeta(`rank:${entry.id}`, wantedRank);
          } else {
            console.error('Rank sync failed:', error.message);
          }
        }
      }
    } finally {
      running = false;
      setTimeout(sync, 30_000);
    }
  }

  await sync();
  console.log('Rank roles and syncing are ready.');
}

module.exports = {
  RANKS,
  rankOf,
  badge,
  label,
  setup,
  apply,
  start
};
