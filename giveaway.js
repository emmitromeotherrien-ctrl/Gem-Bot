const crypto = require('node:crypto');
const store = require('./database');

const POT = 25e6;
const WINNERS = 5;
const EVERY = 60_000;

module.exports = ({ embed, fmt }) => {
  async function reactors(message) {
    const reaction = message.reactions.cache.get('🎉');
    const ids = [];
    let after;
    while (reaction) {
      const page = await reaction.users.fetch({ limit: 100, after });
      ids.push(...[...page.values()].filter((u) => !u.bot).map((u) => u.id));
      if (page.size < 100) break;
      after = [...page.keys()].at(-1);
    }
    return ids;
  }

  async function draw(channel, id) {
    const message = await channel.messages.fetch({ message: id, force: true }).catch((error) => {
      if (error.code === 10008) return null; // message was deleted
      throw error;
    });
    if (!message) return;
    const pool = await reactors(message);
    const winners = [];
    while (pool.length && winners.length < WINNERS) winners.push(...pool.splice(crypto.randomInt(pool.length), 1));
    const share = Math.floor(POT / Math.max(1, winners.length)); // the whole pot is split between the winners
    for (const user of winners) {
      try { store.adjust(`giveaway:${id}:${user}`, user, share); }
      catch (error) { if (!(error instanceof store.GemError)) throw error; }
    }
    const text = winners.length ? `${winners.map((w) => `<@${w}>`).join(' ')}\n\nEach won ${fmt(share)}!` : 'Nobody entered this time.';
    await message.edit({ embeds: [embed('🎊 Giveaway Ended', text)], allowedMentions: { parse: [] } });
  }

  async function post(channel) {
    const ends = Date.now() + EVERY;
    const message = await channel.send({ embeds: [embed('🎉 Gem Giveaway', `${fmt(POT)} pot\nSplit between up to **${WINNERS}** random winners.\n\nReact with 🎉 to enter. Ends <t:${Math.ceil(ends / 1000)}:R>.`)] });
    store.setMeta('giveaway', JSON.stringify({ id: message.id, ends }));
    await message.react('🎉');
  }

  return function start(client) {
    // The invite race lives in race.js and starts alongside the giveaways.
    require('./race')({ embed, fmt })(client).catch((error) => console.error('Invite race failed:', error.message));
    const channelId = process.env.GIVEAWAY_CHANNEL_ID;
    if (!channelId) return console.log('Giveaways off: GIVEAWAY_CHANNEL_ID is not set.');
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const current = JSON.parse(store.getMeta('giveaway') ?? 'null');
        if (!current || Date.now() >= current.ends) {
          const channel = await client.channels.fetch(channelId);
          if (channel.guildId !== process.env.GUILD_ID) throw new Error('Channel is not in your server.');
          if (current) await draw(channel, current.id);
          await post(channel);
        }
      } catch (error) {
        console.error('Giveaway error:', error.message);
      }
      busy = false;
    };
    tick();
    setInterval(tick, 1_000);
    console.log('Giveaways running.');
  };
};
