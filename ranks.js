
const store = require('./database');

const emojis = {};
const roles = {};

const RANKS = [
  ['member', 'Gem Member', 0, 0x9aa4b2, 0xe2e8f0, 'rank_member'],
  ['pro', 'Pro', 100e6, 0x2f6bff, 0x35e0ff, 'rank_pro'],
  ['elite', 'Elite', 200e6, 0x8b3dff, 0xff63d8, 'rank_elite'],
  ['legend', 'Legend', 500e6, 0xff7a18, 0xffe14d, 'rank_legend'],
  ['master', 'Master', 1e9, 0xe0123f, 0xff4fd8, 'rank_master'],
  ['mythic', 'Mythic', 2.5e9, 0x00a870, 0x7dffcf, 'rank_mythic'],
  ['divine', 'Divine', 5e9, 0xe0a100, 0xfff3a6, 'rank_divine'],
  ['celestial', 'Celestial', 10e9, 0x4d6bff, 0x35e0ff, 'rank_celestial'],
  ['cosmic', 'Cosmic', 25e9, 0x8f5bff, 0xe0aaff, 'rank_cosmic'],
  ['eternal', 'Eternal', 50e9, 0x006d77, 0x00f5d4, 'rank_eternal'],
  ['immortal', 'Immortal', 100e9, 0xff3b3b, 0xff9500, 'rank_immortal'],
  ['titan', 'Titan', 250e9, 0x7b93b5, 0xd6ecff, 'rank_titan'],
  ['overlord', 'Overlord', 500e9, 0xff1744, 0xb14cff, 'rank_overlord'],
  ['gemgod', 'Gem God', 1e12, 0xff2bd6, 0x2bffef, 'rank_god']
].map(([key, name, from, start, end, emojiName]) => ({
  key,
  name,
  from,
  colors: [start, end],
  emojiName,
  fallback: '💠'
}));

const rankOf = (balance) =>
  RANKS.findLast(rank => balance >= rank.from);

const badge = (balance) => {
  const rank = rankOf(balance);
  return emojis[rank.key] || rank.fallback;
};

const label = (balance) => {
  const rank = rankOf(balance);
  return `${badge(balance)} ${rank.name}`;
};

async function setup(guild) {
  await guild.roles.fetch();
  await guild.emojis.fetch();

  // Find your custom emojis using their exact names.
  for (const rank of RANKS) {
    const emoji = guild.emojis.cache.find(
      e => e.name === rank.emojiName
    );

    if (emoji) {
      emojis[rank.key] = emoji.animated
        ? `<a:${emoji.name}:${emoji.id}>`
        : `<:${emoji.name}:${emoji.id}>`;
    } else {
      emojis[rank.key] = rank.fallback;
      console.warn(`Missing server emoji: ${rank.emojiName}`);
    }
  }

  const gradient = guild.features.includes('ENHANCED_ROLE_COLORS');

  for (const rank of RANKS) {
    try {
      const style = {
        colors: gradient
          ? {
              primaryColor: rank.colors[0],
              secondaryColor: rank.colors[1]
            }
          : {
              primaryColor: rank.colors[0]
            }
      };

      let role = guild.roles.cache.find(
        r => r.name === rank.name
      );

      if (!role) {
        role = await guild.roles.create({
          name: rank.name,
          ...style,
          permissions: []
        });
      } else if (role.editable) {
        await role.edit(style);
      }

      roles[rank.key] = role;

    } catch (error) {
      console.error(`Rank role ${rank.name} failed:`, error.message);
    }
  }
}

async function apply(member) {
  if (member.user.bot) return;

  const rank = rankOf(store.user(member.id).balance);

  // Put the rank in the member's server nickname.
  try {
    const prefixes = RANKS
      .map(r => r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');

    const prefixRegex = new RegExp(`^(?:${prefixes}) \\| `, 'i');

    const currentName = member.nickname || member.user.username;
    const originalName = currentName.replace(prefixRegex, '');
    const nickname = `${rank.name} | ${originalName}`.slice(0, 32);

    if (member.manageable && member.nickname !== nickname) {
      await member.setNickname(nickname);
    }
  } catch (error) {
    console.error(`Nickname update failed for ${member.user.username}:`, error.message);
  }

  // Give the correct rank role.
  const wanted = roles[rank.key];
  if (!wanted) return;

  try {
    const old = Object.values(roles).filter(
      r => r.id !== wanted.id && member.roles.cache.has(r.id)
    );

    if (old.length) await member.roles.remove(old);

    if (!member.roles.cache.has(wanted.id)) {
      await member.roles.add(wanted);
    }

    store.setMeta(`rank:${member.id}`, rank.key);
  } catch (error) {
    console.error(`Rank update failed for ${member.user.username}:`, error.message);
  }
}

async function start(client) {
  const guild = await client.guilds.fetch(process.env.GUILD_ID);
  await setup(guild);

  const sync = async () => {
    const changed = store.db
      .prepare('SELECT id, balance FROM users')
      .all()
      .filter(u => store.getMeta(`rank:${u.id}`) !== rankOf(u.balance).key)
      .slice(0, 20);

    for (const { id, balance } of changed) {
      try {
        const member = await guild.members.fetch({
          user: id,
          force: true
        });

        await apply(member);
      } catch (error) {
        if (error.code === 10007) {
          store.setMeta(`rank:${id}`, rankOf(balance).key);
        } else {
          console.error('Rank update failed:', error.message);
        }
      }
    }

    setTimeout(sync, 30_000);
  };

  await sync();
  console.log('Ranks running.');
}

module.exports = {
  RANKS,
  rankOf,
  badge,
  label,
  start,
  apply
};
