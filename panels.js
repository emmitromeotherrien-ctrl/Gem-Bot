// Keeps one message of game buttons at the bottom of each game channel.
const store = require('./database');
const BUMP_AFTER = 4_000;

module.exports = ({ PANELS, channelOf, view, button, row }) => {
  let client = null;
  const waiting = new Set();
  const log = (error) => console.error('Panel error:', error.message);
  const channels = () => [...new Set(Object.keys(PANELS).map(channelOf))].filter(Boolean);

  // Puts button groups into rows of up to five without splitting a group.
  function rows(groups) {
    const packed = [];
    for (const group of groups) {
      const last = packed.at(-1);
      if (last && last.length + group.length <= 5) last.push(...group);
      else packed.push([...group]);
    }
    return packed.map((items) => row(...items));
  }

  async function post(id) {
    const keys = Object.keys(PANELS).filter((key) => channelOf(key) === id);
    const channel = await client.channels.fetch(id);
    if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error('Game channel is not in your server.');
    const sections = keys.map((key) => PANELS[key]);
    const title = sections.length > 1 ? '🎰 Games' : sections[0][1];
    const text = sections.length > 1 ? sections.map(([, name, about]) => `**${name}**\n${about}`).join('\n\n') : sections[0][2];
    const groups = [...sections.map(([, , , buttons]) => buttons()), [button('new:history', '📜 My History')]];
    // messages from the last time, including the old one-panel-per-game ones
    const old = [`panel:ch:${id}`, ...keys.map((key) => `panel:${key}`)].map((name) => [name, store.getMeta(name)]).filter(([, saved]) => saved && saved !== '-');
    const message = await channel.send(view(title, text, rows(groups)));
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
