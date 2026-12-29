// Connects games.js to the bot without changing anything else in index.js.
const { Events, MessageFlags } = require('discord.js');
const store = require('./database');

module.exports = (client, helpers) => {
  const games = require('./games')(helpers);

  client.once(Events.ClientReady, () => {
    store.refundAll(); // return wagers from games interrupted by a restart
    // short wait so the gem icon loads first
    setTimeout(() => games.postPanels(client)
      .then(() => console.log('Game panels ready.'))
      .catch((error) => console.error('Game error: panels failed, check the three game channel IDs.', error.message)), 5000);
  });

  client.on(Events.InteractionCreate, async (i) => {
    if (i.guildId !== process.env.GUILD_ID || !(i.isButton() || i.isModalSubmit())) return;
    if (!/^(new|make|tile|cash):/.test(i.customId)) return; // not a game button
    try {
      await games.handle(i);
    } catch (error) {
      if (!(error instanceof store.GemError)) console.error('Game error:', error);
      const message = {
        embeds: [helpers.embed('⚠️ Oops', error instanceof store.GemError ? error.message : 'Something went wrong. Please try again.')],
        flags: MessageFlags.Ephemeral,
      };
      await (i.replied || i.deferred ? i.followUp(message) : i.reply(message)).catch(() => null);
    }
  });
};
