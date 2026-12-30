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

  // General chat: GENERAL_CHANNEL_ID if set, otherwise the text channel named "general".
  async function findGeneral(client) {
    const given = process.env.GENERAL_CHANNEL_ID?.trim();
    if (given) return given;
    const guild = await client.guilds.fetch(process.env.GUILD_ID);
    const texts = [...(await guild.channels.fetch()).values()].filter((c) => c?.type === 0);
    const found = texts.find((c) => c.name.toLowerCase() === 'general') ?? texts.find((c) => c.name.toLowerCase().includes('general'));
    return found?.id ?? process.env.GIVEAWAY_CHANNEL_ID?.trim();
  }

  async function post(channel, previous) {
    const ends = Date.now() + EVERY;
    const message = await channel.send({ embeds: [embed('🎉 Gem Giveaway', `${fmt(POT)} pot\nSplit between up to **${WINNERS}** random winners.\n\nReact with 🎉 to enter. Ends <t:${Math.ceil(ends / 1000)}:R>.`)] });
    store.setMeta('giveaway', JSON.stringify({ id: message.id, ends, channel: channel.id, previous }));
    await message.react('🎉');
  }

  return function start(client) {
    // The invite race lives in race.js and starts alongside the giveaways.
    require('./race')({ embed, fmt })(client).catch((error) => console.error('Invite race failed:', error.message));
    let busy = false;
    const open = async (id) => {
      const channel = await client.channels.fetch(id);
      if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error('Channel is not in your server.');
      return channel;
    };
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const current = JSON.parse(store.getMeta('giveaway') ?? 'null');
        if (!current || Date.now() >= current.ends) {
          const general = await findGeneral(client);
          if (!general) throw new Error('No general channel found. Set GENERAL_CHANNEL_ID.');
          const channel = await open(general);
          if (current) {
            // a giveaway started before this update is still in the old channel
            const where = await open(current.channel ?? process.env.GIVEAWAY_CHANNEL_ID ?? general);
            await draw(where, current.id);
            if (current.previous) await where.messages.delete(current.previous).catch(() => null); // keeps general tidy
          }
          await post(channel, current?.channel === channel.id ? current.id : undefined);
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
