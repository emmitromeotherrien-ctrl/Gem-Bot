// Keeps one message of game buttons at the bottom of each game channel.
const store = require('./database');
const { panelCard } = require('./banner');
const BUMP_AFTER = 4_000;

module.exports = ({ PANELS, channelOf, button, row }) => {
  let client = null;
  const waiting = new Set();
  const log = (error) => console.error('Panel error:', error.message);
  const channels = () => [...new Set(Object.keys(PANELS).map(channelOf))].filter(Boolean);

  // One card per channel: a banner, then each game with its buttons right under it.
  function layout(keys) {
    const one = keys.length === 1 ? keys[0] : null;
    const title = one ? PANELS[one][1].replace(/^[^A-Za-z]+/, '').toUpperCase() : 'GAME ROOM';
    const blocks = keys.flatMap((key) => {
      const [, name, about, buttons] = PANELS[key];
      // Discord allows 40 parts in a message, so dividers are left out of crowded channels
      return [...(keys.length <= 4 ? [null] : []), `### ${name}\n${about}`, row(...buttons())];
    });
    blocks.push(row(button('new:history', '📜 My History')), '-# Gem Hub • Gems have no cash value');
    return panelCard(one ?? 'games', title, one ? 'PRESS A BUTTON TO PLAY' : 'PICK A GAME AND PLAY', blocks);
  }

  async function post(id) {
    const keys = Object.keys(PANELS).filter((key) => channelOf(key) === id);
    const channel = await client.channels.fetch(id);
    if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error('Game channel is not in your server.');
    // messages from the last time, including the old one-panel-per-game ones
    const old = [`panel:ch:${id}`, ...keys.map((key) => `panel:${key}`)].map((name) => [name, store.getMeta(name)]).filter(([, saved]) => saved && saved !== '-');
    const message = await channel.send(layout(keys));
    for (const [name, saved] of old) {
      store.setMeta(name, '-');
      await channel.messages.delete(saved).catch(() => null);
    }
    store.setMeta(`panel:ch:${id}`, message.id);
  }

  // Moves a channel's panel back to the bottom shortly after something new appears.
  function bump(id) {
    if (!client || waiting.has(id) || !channels().includes(id)) return;
    waiting.add(id);
    setTimeout(async () => {
      waiting.delete(id);
      await post(id).catch(log);
    }, BUMP_AFTER);
  }

  async function postPanels(discord) {
    client = discord;
    for (const id of channels()) await post(id);
    client.on('messageCreate', (message) => { if (message.author.id !== client.user.id) bump(message.channelId); });
  }

  return { postPanels, bump };
};
