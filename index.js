
const store = require('./database');

const emojis = {};
const roles = {};

const RANKS = [
  ['member', 'Gem Member', 0, 0x9aa4b2, 0xe2e8f0, 'Member'],
  ['pro', 'Pro', 100e6, 0x2f6bff, 0x35e0ff, 'Pro'],
  ['elite', 'Elite', 200e6, 0x8b3dff, 0xff63d8, 'Elite'],
  ['legend', 'Legend', 500e6, 0xff7a18, 0xffe14d, 'Legend'],
  ['master', 'Master', 1e9, 0xe0123f, 0xff4fd8, 'Master'],
  ['mythic', 'Mythic', 2.5e9, 0x00a870, 0x7dffcf, 'Mythic'],
  ['divine', 'Divine', 5e9, 0xe0a100, 0xfff3a6, 'Divine'],
  ['celestial', 'Celestial', 10e9, 0x4d6bff, 0x35e0ff, 'Celestial'],
  ['cosmic', 'Cosmic', 25e9, 0x8f5bff, 0xe0aaff, 'Cosmic'],
  ['eternal', 'Eternal', 50e9, 0x006d77, 0x00f5d4, 'Eternal'],
  ['immortal', 'Immortal', 100e9, 0xff3b3b, 0xff9500, 'Immortal'],
  ['titan', 'Titan', 250e9, 0x7b93b5, 0xd6ecff, 'Titan'],
  ['overlord', 'Overlord', 500e9, 0xff1744, 0xb14cff, 'Overlord'],
  ['gemgod', 'Gem God', 1e12, 0xff2bd6, 0x2bffef, 'GemGod'],
].map(([key, name, from, start, end, emojiName]) => ({
  key,
  name,
  from,
  colors: [start, end],
  emojiName,
  fallback: '💠'
}));

const rankOf = (balance) =>
  RANKS.findLast(rank => balance >= rank.from) || RANKS[0];

const badge = (balance) => {
  const rank = rankOf(balance);
  return emojis[rank.key] || rank.fallback;
};

const label = (balance) => {
  const rank = rankOf(balance);
  return `${badge(balance)} ${rank.name}`;
};

// Remove an old rank prefix without removing the player's original name.
function originalName(displayName) {
  const rankNames = RANKS
    .map(rank => rank.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');

  const prefix = new RegExp(`^(?:${rankNames})\\s*\\|\\s*`, 'i');

  return displayName.replace(prefix, '').trim();
}

// Automatically finds your custom emojis and creates rank roles.
async function setup(guild) {
  await guild.roles.fetch();
  await guild.emojis.fetch();

  for (const rank of RANKS) {
    const emoji = guild.emojis.cache.find(
      e => e.name.toLowerCase() === rank.emojiName.toLowerCase()
    );

    if (emoji) {
      emojis[rank.key] = emoji.animated
        ? `<a:${emoji.name}:${emoji.id}>`
        : `<:${emoji.name}:${emoji.id}>`;
    } else {
      emojis[rank.key] = rank.fallback;
      console.warn(`Missing rank emoji: ${rank.emojiName}`);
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
      console.error(
        `Rank role ${rank.name} failed:`,
        error.message
      );
    }
  }
}

// Updates both the member's rank role and server nickname.
async function apply(member) {
  if (member.user.bot) return;

  const balance = store.user(member.id).balance;
  const rank = rankOf(balance);
  const wanted = roles[rank.key];

  // Update rank role.
  if (wanted) {
    const old = Object.values(roles).filter(
      r => r.id !== wanted.id && member.roles.cache.has(r.id)
    );

    if (old.length) {
      await member.roles.remove(old);
    }

    if (!member.roles.cache.has(wanted.id)) {
      await member.roles.add(wanted);
    }
  }

  // Update server nickname.
  try {
    const currentName = member.nickname || member.user.username;
    const baseName = originalName(currentName);

    const newNickname = `${rank.name} | ${baseName}`.slice(0, 32);

    if (member.manageable && currentName !== newNickname) {
      await member.setNickname(
        newNickname,
        `Gem rank updated to ${rank.name}`
      );
    }
  } catch (error) {
    console.error(
      `Nickname update failed for ${member.user.tag}:`,
      error.message
    );
  }

  store.setMeta(`rank:${member.id}`, rank.key);
  store.setMeta(`ranknick:${member.id}`, rank.key);
}

// Automatically checks members every 30 seconds.
async function start(client) {
  const guild = await client.guilds.fetch(process.env.GUILD_ID);

  await setup(guild);

  const sync = async () => {
    try {
      const changed = store.db
        .prepare('SELECT id, balance FROM users')
        .all()
        .filter(u =>
          store.getMeta(`rank:${u.id}`) !== rankOf(u.balance).key ||
          store.getMeta(`ranknick:${u.id}`) !== rankOf(u.balance).key
        )
        .slice(0, 20);

      for (const { id } of changed) {
        try {
          const member = await guild.members.fetch({
            user: id,
            force: true
          });

          await apply(member);

        } catch (error) {
          if (error.code === 10007) {
            const balance = store.user(id).balance;
            const rank = rankOf(balance).key;

            store.setMeta(`rank:${id}`, rank);
            store.setMeta(`ranknick:${id}`, rank);
          } else {
            console.error(
              `Rank update failed for ${id}:`,
              error.message
            );
          }
        }
      }
    } catch (error) {
      console.error('Rank synchronization failed:', error.message);
    }

    setTimeout(sync, 30_000);
  };

  await sync();

  console.log('Ranks and automatic nicknames running.');
}

module.exports = {
  RANKS,
  rankOf,
  badge,
  label,
  start,
  apply
};
